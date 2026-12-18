-- =============================================================================
-- Exit Organization (resignation) — employee request → L1 HOD approval.
--
-- Scope:
--   • indus_one.exit_requests        one row per resignation (draft → pending → approved / withdrawn)
--   • indus_one.exit_request_events  append-only history of every step (who, when, date changes)
--   • Employee RPCs: save_my_exit_request, delete_my_exit_request, get_my_exit_requests,
--                    mark_my_exit_decisions_seen
--   • HOD RPCs:      get_hod_exit_queue, hod_decide_exit_request
--   • In-app notifications via indus_one.push_notification (HOD on submit / withdraw,
--     employee on decision).
-- Tables are RLS-locked; all access goes through the SECURITY DEFINER RPCs below.
-- Employment status in Employee Master is NOT changed by this workflow.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS indus_one.exit_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  employee_master_id bigint,
  employee_code text NOT NULL,
  employee_name text,
  department text,
  designation text,
  employment_status text,
  confirmation_status text NOT NULL,
  notice_months smallint NOT NULL CHECK (notice_months IN (1, 3)),
  l1_manager_code text,
  hod_name text,
  resignation_date date NOT NULL,
  reason text,
  reason_remark text,
  proposed_last_working_day date,
  expected_last_working_day date,
  early_release text NOT NULL DEFAULT '' CHECK (early_release IN ('', 'yes', 'no')),
  early_release_reason text,
  handover_status text,
  remarks text,
  declaration_accepted boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'withdrawn')),
  submitted_at timestamptz,
  decided_at timestamptz,
  decided_by_code text,
  decided_by_name text,
  early_release_decision text
    CHECK (early_release_decision IS NULL OR early_release_decision IN ('accepted', 'declined', 'not_requested')),
  final_last_working_day date,
  last_working_day_changed boolean NOT NULL DEFAULT false,
  hod_note text,
  employee_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT exit_requests_lwd_after_resignation
    CHECK (proposed_last_working_day IS NULL OR proposed_last_working_day >= resignation_date),
  CONSTRAINT exit_requests_final_after_resignation
    CHECK (final_last_working_day IS NULL OR final_last_working_day >= resignation_date)
);

-- One open resignation per employee (draft, pending, or approved).
CREATE UNIQUE INDEX IF NOT EXISTS uq_exit_requests_one_active
  ON indus_one.exit_requests (user_id)
  WHERE status IN ('draft', 'pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_exit_requests_user_created
  ON indus_one.exit_requests (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_exit_requests_l1_status
  ON indus_one.exit_requests (lower(btrim(l1_manager_code)), status, submitted_at DESC);

CREATE TABLE IF NOT EXISTS indus_one.exit_request_events (
  id bigserial PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES indus_one.exit_requests(id) ON DELETE CASCADE,
  event text NOT NULL CHECK (event IN (
    'draft_saved',
    'submitted',
    'approved',
    'early_release_accepted',
    'early_release_declined',
    'last_working_day_changed',
    'employee_seen',
    'withdrawn'
  )),
  actor_user_id uuid,
  actor_code text,
  actor_name text,
  from_date date,
  to_date date,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_exit_request_events_request
  ON indus_one.exit_request_events (request_id, created_at, id);

ALTER TABLE indus_one.exit_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE indus_one.exit_request_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON indus_one.exit_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON indus_one.exit_request_events FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Internal helpers
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.exit_request_json(p_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
  SELECT to_jsonb(r.*) || jsonb_build_object(
    'events',
    coalesce((
      SELECT jsonb_agg(to_jsonb(e.*) ORDER BY e.created_at, e.id)
      FROM indus_one.exit_request_events e
      WHERE e.request_id = r.id
    ), '[]'::jsonb)
  )
  FROM indus_one.exit_requests r
  WHERE r.id = p_id;
$$;

CREATE OR REPLACE FUNCTION indus_one.exit_request_effective_l1(p_req indus_one.exit_requests)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
  SELECT indus_one.leave_request_l1_code(
    p_req.l1_manager_code,
    indus_one.master_leave_l1_code(p_req.employee_master_id)
  );
$$;

CREATE OR REPLACE FUNCTION indus_one.exit_caller_name(p_caller_code text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_emp public.admin_ifsp_employee_master%ROWTYPE;
BEGIN
  v_emp := indus_one.resolve_employee_master_for_user(auth.uid());
  RETURN coalesce(
    nullif(btrim(v_emp.full_name), ''),
    nullif(btrim(indus_one.leave_request_submitter_name(auth.uid(), NULL::bigint, p_caller_code)), ''),
    p_caller_code
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- Employee: save draft / submit
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.save_my_exit_request(
  p_id uuid,
  p_submit boolean,
  p_resignation_date date,
  p_reason text,
  p_reason_remark text,
  p_proposed_last_working_day date,
  p_early_release text,
  p_early_release_reason text,
  p_handover_status text,
  p_remarks text,
  p_declaration boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_emp public.admin_ifsp_employee_master%ROWTYPE;
  v_code text;
  v_l1 text;
  v_hod_name text;
  v_employment_type text;
  v_notice smallint;
  v_confirmation text;
  v_expected date;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_reason_remark text := nullif(btrim(coalesce(p_reason_remark, '')), '');
  v_early text := lower(btrim(coalesce(p_early_release, '')));
  v_early_reason text := nullif(btrim(coalesce(p_early_release_reason, '')), '');
  v_handover text := nullif(btrim(coalesce(p_handover_status, '')), '');
  v_remarks text := nullif(btrim(coalesce(p_remarks, '')), '');
  v_resignation date := coalesce(p_resignation_date, current_date);
  v_current indus_one.exit_requests;
  v_blocker indus_one.exit_requests;
  v_prefix text;
  v_number text;
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  v_emp := indus_one.resolve_employee_master_for_user(v_uid);
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee profile not linked. Ask HR to link your login to Employee Master.';
  END IF;

  v_code := coalesce(
    indus_one.profile_employee_code(v_uid),
    indus_one.canonical_approver_code(nullif(btrim(v_emp.employee_code), '')),
    nullif(btrim(v_emp.employee_id::text), '')
  );
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'Employee code not set on your profile';
  END IF;

  SELECT c.l1_code INTO v_l1 FROM indus_one.approver_codes_for_user(v_uid) c;
  v_l1 := coalesce(
    indus_one.canonical_approver_code(v_l1),
    indus_one.canonical_approver_code(nullif(btrim(v_emp.l1_manager_code), ''))
  );
  v_hod_name := coalesce(nullif(btrim(v_emp.l1_manager_name), ''), v_l1);

  v_employment_type := btrim(coalesce(v_emp.employment_type, ''));
  IF v_employment_type = '' OR v_employment_type ~* '(probation|pending)' THEN
    v_notice := 1;
    v_confirmation := 'Pending Confirmation / Probation';
  ELSE
    v_notice := 3;
    v_confirmation := 'Confirmed';
  END IF;
  v_expected := (v_resignation + make_interval(months => v_notice))::date;

  IF v_early NOT IN ('', 'yes', 'no') THEN
    RAISE EXCEPTION 'Invalid early release value';
  END IF;

  IF p_id IS NOT NULL THEN
    SELECT * INTO v_current FROM indus_one.exit_requests WHERE id = p_id FOR UPDATE;
    IF FOUND THEN
      IF v_current.user_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'Not authorized to edit this application';
      END IF;
      IF v_current.status <> 'draft' THEN
        RAISE EXCEPTION 'This application can no longer be edited.';
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_blocker
  FROM indus_one.exit_requests
  WHERE user_id = v_uid
    AND status IN ('draft', 'pending', 'approved')
    AND id IS DISTINCT FROM v_current.id
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'You already have an active application (%).', v_blocker.request_number;
  END IF;

  IF p_proposed_last_working_day IS NOT NULL AND p_proposed_last_working_day < v_resignation THEN
    RAISE EXCEPTION 'Proposed last working day cannot be before the resignation date.';
  END IF;

  IF coalesce(p_submit, false) THEN
    IF v_reason IS NULL OR v_reason NOT IN (
      'Personal Reasons', 'Better Career Opportunity', 'Higher Studies', 'Relocation',
      'Health Reasons', 'Retirement', 'Other'
    ) THEN
      RAISE EXCEPTION 'Select a reason for resignation.';
    END IF;
    IF v_reason_remark IS NULL THEN
      RAISE EXCEPTION 'Write a remark about your reason for resignation.';
    END IF;
    IF p_proposed_last_working_day IS NULL THEN
      RAISE EXCEPTION 'Enter the proposed last working day.';
    END IF;
    IF v_early NOT IN ('yes', 'no') THEN
      RAISE EXCEPTION 'Select whether an early release is required.';
    END IF;
    IF v_early <> 'yes' AND p_proposed_last_working_day < v_expected THEN
      RAISE EXCEPTION 'This date is inside the notice period. Choose Early Release and give a reason, or pick % or later.',
        to_char(v_expected, 'DD-MM-YYYY');
    END IF;
    IF v_early = 'yes' AND v_early_reason IS NULL THEN
      RAISE EXCEPTION 'Write a remark about why you need an early release.';
    END IF;
    IF v_handover IS NULL OR v_handover NOT IN ('Not started', 'In progress', 'Completed') THEN
      RAISE EXCEPTION 'Select the work handover status.';
    END IF;
    IF NOT coalesce(p_declaration, false) THEN
      RAISE EXCEPTION 'Confirm the declaration before you submit.';
    END IF;
    IF v_l1 IS NULL THEN
      RAISE EXCEPTION 'No HOD is assigned to you. Ask HR to set your L1 manager in Employee Master.';
    END IF;
  END IF;

  IF v_current.id IS NULL THEN
    v_prefix := 'EXO-' || to_char(current_date, 'YYYYMMDD') || '-'
      || coalesce(nullif(upper(right(regexp_replace(v_code, '[^a-zA-Z0-9]', '', 'g'), 4)), ''), 'EMP');
    SELECT v_prefix || '-' || lpad((count(*) + 1)::text, 2, '0')
    INTO v_number
    FROM indus_one.exit_requests
    WHERE request_number LIKE v_prefix || '-%';

    INSERT INTO indus_one.exit_requests (
      id, request_number, user_id, employee_master_id, employee_code, employee_name,
      department, designation, employment_status, confirmation_status, notice_months,
      l1_manager_code, hod_name, resignation_date, reason, reason_remark,
      proposed_last_working_day, expected_last_working_day, early_release, early_release_reason,
      handover_status, remarks, declaration_accepted, status, submitted_at
    ) VALUES (
      coalesce(p_id, gen_random_uuid()), v_number, v_uid, v_emp.id, v_code,
      nullif(btrim(v_emp.full_name), ''),
      nullif(btrim(v_emp.department), ''), nullif(btrim(v_emp.designation), ''),
      nullif(btrim(v_emp.status), ''), v_confirmation, v_notice,
      v_l1, v_hod_name, v_resignation, v_reason, CASE WHEN v_reason IS NULL THEN NULL ELSE v_reason_remark END,
      p_proposed_last_working_day, v_expected, v_early,
      CASE WHEN v_early = 'yes' THEN v_early_reason END,
      v_handover, v_remarks, coalesce(p_declaration, false),
      CASE WHEN coalesce(p_submit, false) THEN 'pending' ELSE 'draft' END,
      CASE WHEN coalesce(p_submit, false) THEN now() END
    )
    RETURNING id INTO v_id;
  ELSE
    UPDATE indus_one.exit_requests SET
      employee_master_id = v_emp.id,
      employee_code = v_code,
      employee_name = nullif(btrim(v_emp.full_name), ''),
      department = nullif(btrim(v_emp.department), ''),
      designation = nullif(btrim(v_emp.designation), ''),
      employment_status = nullif(btrim(v_emp.status), ''),
      confirmation_status = v_confirmation,
      notice_months = v_notice,
      l1_manager_code = v_l1,
      hod_name = v_hod_name,
      resignation_date = v_resignation,
      reason = v_reason,
      reason_remark = CASE WHEN v_reason IS NULL THEN NULL ELSE v_reason_remark END,
      proposed_last_working_day = p_proposed_last_working_day,
      expected_last_working_day = v_expected,
      early_release = v_early,
      early_release_reason = CASE WHEN v_early = 'yes' THEN v_early_reason END,
      handover_status = v_handover,
      remarks = v_remarks,
      declaration_accepted = coalesce(p_declaration, false),
      status = CASE WHEN coalesce(p_submit, false) THEN 'pending' ELSE 'draft' END,
      submitted_at = CASE WHEN coalesce(p_submit, false) THEN now() END,
      updated_at = now()
    WHERE id = v_current.id
    RETURNING id INTO v_id;
  END IF;

  INSERT INTO indus_one.exit_request_events (request_id, event, actor_user_id, actor_code, actor_name, to_date)
  VALUES (
    v_id,
    CASE WHEN coalesce(p_submit, false) THEN 'submitted' ELSE 'draft_saved' END,
    v_uid, v_code, nullif(btrim(v_emp.full_name), ''), p_proposed_last_working_day
  );

  IF coalesce(p_submit, false) THEN
    PERFORM indus_one.push_notification(
      v_l1,
      'Resignation for your approval',
      format(
        '%s (%s) submitted a resignation. Requested last working day: %s%s.',
        coalesce(nullif(btrim(v_emp.full_name), ''), v_code),
        v_code,
        to_char(p_proposed_last_working_day, 'DD-MM-YYYY'),
        CASE WHEN v_early = 'yes' THEN ' (early release requested)' ELSE '' END
      ),
      'approval',
      'high',
      '/indus-one/exit-approvals',
      jsonb_build_object('kind', 'exit_request', 'request_id', v_id)
    );
  END IF;

  RETURN indus_one.exit_request_json(v_id);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'You already have an active resignation application.';
END;
$$;

-- -----------------------------------------------------------------------------
-- Employee: delete draft / withdraw pending
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.delete_my_exit_request(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_req indus_one.exit_requests;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_req FROM indus_one.exit_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('id', p_id, 'deleted', true);
  END IF;
  IF v_req.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Not authorized to remove this application';
  END IF;

  IF v_req.status = 'draft' THEN
    DELETE FROM indus_one.exit_requests WHERE id = p_id;
    RETURN jsonb_build_object('id', p_id, 'deleted', true);
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'An approved resignation cannot be withdrawn here. Contact your HOD or HR.';
  END IF;

  UPDATE indus_one.exit_requests
  SET status = 'withdrawn', updated_at = now()
  WHERE id = p_id;

  INSERT INTO indus_one.exit_request_events (request_id, event, actor_user_id, actor_code, actor_name)
  VALUES (p_id, 'withdrawn', v_uid, v_req.employee_code, v_req.employee_name);

  PERFORM indus_one.push_notification(
    v_req.l1_manager_code,
    'Resignation withdrawn',
    format('%s (%s) withdrew resignation %s.', coalesce(v_req.employee_name, v_req.employee_code), v_req.employee_code, v_req.request_number),
    'approval',
    'normal',
    '/indus-one/exit-approvals',
    jsonb_build_object('kind', 'exit_request', 'request_id', p_id)
  );

  RETURN indus_one.exit_request_json(p_id) || jsonb_build_object('deleted', false);
END;
$$;

-- -----------------------------------------------------------------------------
-- Employee: list + mark HOD decisions as seen
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.get_my_exit_requests()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT coalesce(
    jsonb_agg(indus_one.exit_request_json(r.id) ORDER BY coalesce(r.submitted_at, r.updated_at) DESC),
    '[]'::jsonb
  )
  INTO v_out
  FROM indus_one.exit_requests r
  WHERE r.user_id = v_uid;

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION indus_one.mark_my_exit_decisions_seen()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 0;
  END IF;

  WITH seen AS (
    UPDATE indus_one.exit_requests
    SET employee_seen_at = now()
    WHERE user_id = v_uid
      AND decided_at IS NOT NULL
      AND employee_seen_at IS NULL
    RETURNING id, employee_code, employee_name
  ), logged AS (
    INSERT INTO indus_one.exit_request_events (request_id, event, actor_user_id, actor_code, actor_name)
    SELECT id, 'employee_seen', v_uid, employee_code, employee_name FROM seen
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM logged;

  RETURN coalesce(v_count, 0);
END;
$$;

-- -----------------------------------------------------------------------------
-- HOD: queue + decision
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.get_hod_exit_queue(p_queue text DEFAULT 'pending')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_caller text := indus_one.current_user_emp_code();
  v_queue text := lower(btrim(coalesce(p_queue, 'pending')));
  v_out jsonb;
BEGIN
  IF v_caller IS NULL OR btrim(v_caller) = '' THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT coalesce(
    jsonb_agg(
      indus_one.exit_request_json(r.id)
      ORDER BY CASE WHEN v_queue = 'history' THEN r.decided_at ELSE r.submitted_at END DESC NULLS LAST
    ),
    '[]'::jsonb
  )
  INTO v_out
  FROM indus_one.exit_requests r
  WHERE r.user_id IS DISTINCT FROM auth.uid()
    AND NOT public.emp_codes_match(r.employee_code, v_caller)
    AND CASE v_queue
      WHEN 'history' THEN r.status IN ('approved', 'rejected')
      ELSE r.status = 'pending'
    END
    AND public.emp_codes_match(indus_one.exit_request_effective_l1(r), v_caller);

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION indus_one.hod_decide_exit_request(
  p_id uuid,
  p_early_release_decision text,
  p_final_last_working_day date,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_caller text := indus_one.current_user_emp_code();
  v_is_admin boolean := public.current_user_can_access_module('admin');
  v_req indus_one.exit_requests;
  v_eff_l1 text;
  v_decision text := lower(btrim(coalesce(p_early_release_decision, '')));
  v_name text;
  v_changed boolean;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF NOT v_is_admin AND (v_caller IS NULL OR btrim(v_caller) = '') THEN
    RAISE EXCEPTION 'Employee master link required to approve resignations';
  END IF;

  SELECT * INTO v_req FROM indus_one.exit_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Resignation request not found';
  END IF;

  IF v_req.user_id = v_uid OR (v_caller IS NOT NULL AND public.emp_codes_match(v_req.employee_code, v_caller)) THEN
    RAISE EXCEPTION 'You cannot approve your own resignation';
  END IF;

  v_eff_l1 := indus_one.exit_request_effective_l1(v_req);
  IF NOT v_is_admin AND NOT (v_eff_l1 IS NOT NULL AND public.emp_codes_match(v_eff_l1, v_caller)) THEN
    RAISE EXCEPTION 'Only the employee''s HOD can approve this resignation';
  END IF;

  IF v_req.status <> 'pending' THEN
    IF v_req.status = 'approved' AND v_req.final_last_working_day = p_final_last_working_day THEN
      RETURN indus_one.exit_request_json(v_req.id) || jsonb_build_object('idempotent', true);
    END IF;
    RAISE EXCEPTION 'This request has already been decided.';
  END IF;

  IF v_req.early_release = 'yes' THEN
    IF v_decision NOT IN ('accepted', 'declined') THEN
      RAISE EXCEPTION 'Accept or decline the early release.';
    END IF;
  ELSE
    v_decision := 'not_requested';
  END IF;

  IF p_final_last_working_day IS NULL THEN
    RAISE EXCEPTION 'Choose the last working day.';
  END IF;
  IF p_final_last_working_day < v_req.resignation_date THEN
    RAISE EXCEPTION 'Last working day cannot be before the resignation date.';
  END IF;

  v_name := indus_one.exit_caller_name(v_caller);
  v_changed := p_final_last_working_day IS DISTINCT FROM v_req.proposed_last_working_day;

  UPDATE indus_one.exit_requests SET
    status = 'approved',
    decided_at = now(),
    decided_by_code = v_caller,
    decided_by_name = v_name,
    early_release_decision = v_decision,
    final_last_working_day = p_final_last_working_day,
    last_working_day_changed = v_changed,
    hod_note = v_note,
    employee_seen_at = NULL,
    l1_manager_code = coalesce(v_eff_l1, l1_manager_code),
    updated_at = now()
  WHERE id = p_id;

  INSERT INTO indus_one.exit_request_events (request_id, event, actor_user_id, actor_code, actor_name, from_date, to_date, note)
  VALUES (p_id, 'approved', v_uid, v_caller, v_name, v_req.proposed_last_working_day, p_final_last_working_day, v_note);

  IF v_decision IN ('accepted', 'declined') THEN
    INSERT INTO indus_one.exit_request_events (request_id, event, actor_user_id, actor_code, actor_name)
    VALUES (p_id, 'early_release_' || v_decision, v_uid, v_caller, v_name);
  END IF;

  IF v_changed THEN
    INSERT INTO indus_one.exit_request_events (request_id, event, actor_user_id, actor_code, actor_name, from_date, to_date)
    VALUES (p_id, 'last_working_day_changed', v_uid, v_caller, v_name, v_req.proposed_last_working_day, p_final_last_working_day);
  END IF;

  PERFORM indus_one.push_notification(
    v_req.employee_code,
    'Resignation approved',
    format(
      '%s approved your resignation. Last working day: %s%s.',
      v_name,
      to_char(p_final_last_working_day, 'DD-MM-YYYY'),
      CASE WHEN v_changed
        THEN format(' (changed from %s)', to_char(v_req.proposed_last_working_day, 'DD-MM-YYYY'))
        ELSE ''
      END
    ),
    'approval',
    'high',
    '/indus-one/exit-organization',
    jsonb_build_object('kind', 'exit_request', 'request_id', p_id)
  );

  RETURN indus_one.exit_request_json(p_id);
END;
$$;

REVOKE ALL ON FUNCTION indus_one.exit_request_json(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.exit_request_effective_l1(indus_one.exit_requests) FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.exit_caller_name(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.save_my_exit_request(uuid, boolean, date, text, text, date, text, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.delete_my_exit_request(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.get_my_exit_requests() FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.mark_my_exit_decisions_seen() FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.get_hod_exit_queue(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.hod_decide_exit_request(uuid, text, date, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION indus_one.save_my_exit_request(uuid, boolean, date, text, text, date, text, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION indus_one.delete_my_exit_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION indus_one.get_my_exit_requests() TO authenticated;
GRANT EXECUTE ON FUNCTION indus_one.mark_my_exit_decisions_seen() TO authenticated;
GRANT EXECUTE ON FUNCTION indus_one.get_hod_exit_queue(text) TO authenticated;
GRANT EXECUTE ON FUNCTION indus_one.hod_decide_exit_request(uuid, text, date, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
