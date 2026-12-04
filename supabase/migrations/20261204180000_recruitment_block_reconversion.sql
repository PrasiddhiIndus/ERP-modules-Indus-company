-- Recruitment: somebody who is already in Employee Master cannot be converted again.
--
-- Cause: linking a candidate to an existing employee (automatically, or "Same person, link" in Onboarding) saved the
-- link but left the candidate in Offer Accepted ... Joined. The screens and the conversion functions only looked at
-- that stage, so the candidate was still offered for conversion.
--
-- * One rule, admin_recruitment_converted_employee, decides who is already an employee: the confirmed link and the
--   Employee Master record itself. Both conversion functions use it after locking the candidate.
-- * Linking to an existing employee now completes the conversion, and a completed candidate cannot be moved back.
-- * admin_recruitment_conversion_status gives the screens the same answer with the current employee code.
-- * Candidates already in this state are completed once (end of this file). Employee records are not changed and
--   existing history is kept; one timeline entry is added per candidate, and an opening not counted yet is counted.
--
-- Requires 20261204160000_recruitment_join_convert_then_appointment.sql. Safe to run again.

-- The employee this candidate already is, or NULL. A stored id that was only guessed from a name does not count, and
-- neither does an onboarding draft.
CREATE OR REPLACE FUNCTION public.admin_recruitment_converted_employee(p_candidate public.admin_recruitment_candidates)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id
  FROM public.admin_ifsp_employee_master e
  WHERE e.id = p_candidate.employee_master_id
    AND coalesce(e.status, '') NOT IN ('Onboarding', 'Onboarding Cancelled')
    AND (
      p_candidate.stage = 'employee_created'
      OR (
        public.admin_recruitment_is_onboarding(p_candidate.stage, p_candidate.outcome)
        AND (
          p_candidate.converted_at IS NOT NULL
          OR EXISTS (
            SELECT 1 FROM public.admin_recruitment_events v
            WHERE v.candidate_id = p_candidate.id
              AND v.action IN ('onboarding_linked', 'onboarding_started')
              AND v.details ->> 'employeeMasterId' = e.id::text
          )
        )
      )
    )
$$;

-- Completes the recruitment side for somebody who is already an employee. Returns false when there is nothing to do.
CREATE OR REPLACE FUNCTION public.admin_recruitment_complete_linked(p_candidate_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_r public.admin_recruitment_requisitions%rowtype;
  v_emp record;
BEGIN
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND OR NOT public.admin_recruitment_is_onboarding(v_c.stage, v_c.outcome) THEN
    RETURN false;
  END IF;
  SELECT id, employee_id, employee_code, date_of_joining INTO v_emp
  FROM public.admin_ifsp_employee_master WHERE id = public.admin_recruitment_converted_employee(v_c);
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.admin_recruitment_candidates SET
    stage = 'employee_created',
    employee_system_id = v_emp.employee_id,
    employee_code = v_emp.employee_code,
    actual_joining_date = coalesce(actual_joining_date, v_emp.date_of_joining),
    converted_at = coalesce(converted_at, now()),
    converted_by = CASE WHEN converted_at IS NULL THEN auth.uid() ELSE converted_by END,
    converted_by_name = CASE WHEN converted_at IS NULL THEN public.admin_recruitment_actor_name(auth.uid()) ELSE converted_by_name END,
    version = version + 1
  WHERE id = p_candidate_id;
  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'conversion', p_candidate_id, 'employee_linked', v_c.stage, 'employee_created',
    'Already in Employee Master as ' || coalesce(v_emp.employee_code, v_emp.employee_id, v_emp.id::text) || ' (no employee data changed)',
    jsonb_build_object('employeeMasterId', v_emp.id, 'alreadyEmployee', true)
  );

  -- Joined candidates were counted when they joined.
  IF v_c.stage <> 'joined' AND v_c.requisition_id IS NOT NULL THEN
    UPDATE public.admin_recruitment_requisitions
    SET filled_count = filled_count + 1, version = version + 1
    WHERE id = v_c.requisition_id
    RETURNING * INTO v_r;
    IF v_r.status = 'open' AND v_r.filled_count >= v_r.openings THEN
      UPDATE public.admin_recruitment_requisitions
      SET status = 'filled', closed_at = now(), version = version + 1
      WHERE id = v_r.id;
      PERFORM public.admin_recruitment_log(
        NULL, v_r.id, 'requisition', v_r.id, 'filled', 'open', 'filled',
        'All ' || v_r.openings || ' opening(s) filled', '{}'::jsonb
      );
      PERFORM public.admin_recruitment_sync_intake(v_r.id, NULL);
    END IF;
  END IF;
  RETURN true;
END;
$$;

-- What the conversion functions answer for somebody already converted. NULL when they are not.
CREATE OR REPLACE FUNCTION public.admin_recruitment_already_converted(p_candidate_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_out jsonb;
BEGIN
  PERFORM public.admin_recruitment_complete_linked(p_candidate_id);
  SELECT jsonb_build_object(
    'status', 'converted', 'alreadyConverted', true,
    'linked', EXISTS (
      SELECT 1 FROM public.admin_recruitment_events v WHERE v.candidate_id = c.id AND v.action = 'employee_linked'
    ),
    'employeeMasterId', c.employee_master_id,
    'employeeId', coalesce(e.employee_id, c.employee_system_id),
    'employeeCode', coalesce(public.admin_recruitment_clean(e.employee_code), c.employee_code)
  ) INTO v_out
  FROM public.admin_recruitment_candidates c
  LEFT JOIN public.admin_ifsp_employee_master e ON e.id = c.employee_master_id
  WHERE c.id = p_candidate_id AND c.stage = 'employee_created';
  RETURN v_out;
END;
$$;

-- For the recruitment screens: everybody already converted, with the code as it is in Employee Master now.
-- Recruitment users may not be able to read Employee Master themselves.
CREATE OR REPLACE FUNCTION public.admin_recruitment_conversion_status(p_candidate_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.admin_recruitment_require('view');
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'candidateId', c.id,
      'employeeMasterId', e.id,
      'employeeId', coalesce(e.employee_id, c.employee_system_id),
      'employeeCode', coalesce(public.admin_recruitment_clean(e.employee_code), c.employee_code)
    )), '[]'::jsonb)
    FROM public.admin_recruitment_candidates c
    LEFT JOIN public.admin_ifsp_employee_master e ON e.id = c.employee_master_id
    WHERE (p_candidate_id IS NULL OR c.id = p_candidate_id)
      AND (
        c.stage = 'employee_created'
        OR (
          public.admin_recruitment_is_onboarding(c.stage, c.outcome)
          AND public.admin_recruitment_converted_employee(c) IS NOT NULL
        )
      )
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Existing functions, with the check added
-- ---------------------------------------------------------------------------

-- Conversion is final: a step that was under way when the link was made cannot move the candidate back.
CREATE OR REPLACE FUNCTION public.admin_recruitment_set_stage(
  p_candidate_id uuid,
  p_to text,
  p_summary text,
  p_details jsonb DEFAULT '{}'::jsonb,
  p_actor_kind text DEFAULT NULL,
  p_actor_name text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from text;
  v_req uuid;
BEGIN
  SELECT stage, requisition_id INTO v_from, v_req
  FROM public.admin_recruitment_candidates WHERE id = p_candidate_id;
  IF v_from IS NULL OR v_from = p_to OR v_from = 'employee_created' THEN
    RETURN;
  END IF;
  UPDATE public.admin_recruitment_candidates
  SET stage = p_to, version = version + 1
  WHERE id = p_candidate_id;
  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_req, 'candidate', p_candidate_id, 'stage_changed', v_from, p_to,
    p_summary, p_details, p_actor_kind, p_actor_name
  );
END;
$$;

-- Linking to an existing employee completes the conversion.
CREATE OR REPLACE FUNCTION public.admin_recruitment_apply_link(p_candidate_id uuid, p_employee_id bigint, p_automatic boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_draft bigint;
  v_emp record;
BEGIN
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  SELECT id INTO v_draft FROM public.admin_ifsp_employee_master
  WHERE id = v_c.employee_master_id AND status IN ('Onboarding', 'Onboarding Cancelled');
  SELECT employee_id, employee_code INTO v_emp FROM public.admin_ifsp_employee_master WHERE id = p_employee_id;

  PERFORM public.admin_recruitment_release_guessed_links(p_employee_id, p_candidate_id);
  UPDATE public.admin_recruitment_candidates
  SET employee_master_id = p_employee_id, version = version + 1
  WHERE id = p_candidate_id AND employee_master_id IS DISTINCT FROM p_employee_id;
  -- The event is what makes the link trusted, so it comes before the documents are brought over.
  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'onboarding', p_candidate_id, 'onboarding_linked', NULL, NULL,
    'Linked to existing employee ' || coalesce(v_emp.employee_code, v_emp.employee_id, p_employee_id::text) || ' (no employee data changed)',
    jsonb_build_object('employeeMasterId', p_employee_id, 'supersededDraftId', v_draft, 'automatic', p_automatic)
  );
  PERFORM public.admin_recruitment_supersede_draft(v_draft, p_employee_id);
  PERFORM public.admin_recruitment_pull_documents(p_candidate_id);
  PERFORM public.admin_recruitment_complete_linked(p_candidate_id);
END;
$$;

-- Also completes a link whose completion was missed, whenever the candidate is synchronised.
CREATE OR REPLACE FUNCTION public.admin_recruitment_sync_employee(
  p_candidate_id uuid,
  p_refresh_offer boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_o public.admin_recruitment_offers%rowtype;
  v_r public.admin_recruitment_requisitions%rowtype;
  v_e public.admin_ifsp_employee_master%rowtype;
  v_matches jsonb;
  v_doj date;
  v_email text;
  v_id bigint;
  v_known bigint;
  v_revived boolean := false;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;
  IF v_c.stage = 'employee_created' THEN
    IF v_c.employee_master_id IS NULL THEN
      v_known := public.admin_recruitment_resolve_employee(v_c);
      IF v_known IS NOT NULL THEN
        PERFORM public.admin_recruitment_apply_link(v_c.id, v_known, true);
        v_c.employee_master_id := v_known;
      END IF;
    END IF;
    RETURN jsonb_build_object('status', 'converted', 'employeeMasterId', v_c.employee_master_id);
  END IF;
  SELECT * INTO v_e FROM public.admin_ifsp_employee_master
  WHERE id = public.admin_recruitment_linked_employee(v_c) FOR UPDATE;

  -- Closed, or moved back before acceptance: keep the draft, take it out of onboarding.
  IF NOT public.admin_recruitment_is_onboarding(v_c.stage, v_c.outcome) THEN
    IF v_e.status = 'Onboarding' THEN
      PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
      UPDATE public.admin_ifsp_employee_master SET
        status = 'Onboarding Cancelled',
        status_reason = coalesce('Recruitment closed: ' || replace(v_c.outcome, '_', ' '), 'Recruitment moved back before offer acceptance'),
        status_changed_at = now(),
        updated_at = now()
      WHERE id = v_e.id;
      PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
      PERFORM public.admin_recruitment_log(
        v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_cancelled', NULL, NULL,
        'Onboarding stopped — the Employee Master draft was cancelled, not deleted',
        jsonb_build_object('employeeMasterId', v_e.id)
      );
    END IF;
    RETURN jsonb_build_object('status', 'not_onboarding');
  END IF;

  SELECT * INTO v_o FROM public.admin_recruitment_offers
  WHERE candidate_id = p_candidate_id AND status = 'accepted'
  ORDER BY responded_at DESC NULLS LAST LIMIT 1;
  SELECT * INTO v_r FROM public.admin_recruitment_requisitions WHERE id = v_c.requisition_id;
  v_doj := coalesce(v_c.actual_joining_date, v_c.expected_joining_date, v_o.joining_date);

  -- Linked to somebody who is already an employee: that record is theirs, leave it alone.
  v_known := public.admin_recruitment_converted_employee(v_c);
  IF v_known IS NOT NULL THEN
    PERFORM public.admin_recruitment_complete_linked(v_c.id);
    PERFORM public.admin_recruitment_pull_documents(v_c.id);
    RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', v_known);
  END IF;

  -- Already in Employee Master under an employee code: link that record instead of keeping a second one.
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_recruitment:employee_conversion', 0));
  v_known := public.admin_recruitment_resolve_employee(v_c);
  IF v_known IS NOT NULL THEN
    PERFORM public.admin_recruitment_apply_link(v_c.id, v_known, true);
    RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', v_known);
  END IF;

  -- Candidate numbers are unique, so a draft that lost its link can be recognised and reused.
  IF v_e.id IS NULL THEN
    SELECT * INTO v_e FROM public.admin_ifsp_employee_master e
    WHERE e.employee_id = v_c.candidate_no AND e.status IN ('Onboarding', 'Onboarding Cancelled')
      AND NOT EXISTS (SELECT 1 FROM public.admin_recruitment_candidates x WHERE x.employee_master_id = e.id)
    ORDER BY e.id DESC LIMIT 1 FOR UPDATE;
    IF v_e.id IS NOT NULL THEN
      UPDATE public.admin_recruitment_candidates SET employee_master_id = v_e.id WHERE id = v_c.id;
    END IF;
  END IF;

  IF v_e.id IS NOT NULL THEN
    v_revived := v_e.status = 'Onboarding Cancelled';
    PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
    UPDATE public.admin_ifsp_employee_master e SET
      status = 'Onboarding',
      status_reason = CASE WHEN v_revived THEN NULL ELSE e.status_reason END,
      status_changed_at = CASE WHEN v_revived THEN now() ELSE e.status_changed_at END,
      full_name = s.full_name,
      personal_no = s.personal_no,
      email_id = s.email_id,
      gender = s.gender,
      date_of_birth = s.date_of_birth,
      qualification = s.qualification,
      educational_qualification = s.qualification,
      other_experience = s.other_experience,
      years_of_experience = s.years_of_experience,
      date_of_joining = s.date_of_joining,
      designation = s.designation,
      department = s.department,
      location = s.location,
      updated_at = now()
    FROM (
      SELECT
        coalesce(public.admin_recruitment_clean(v_c.full_name), v_e.full_name) AS full_name,
        coalesce(v_c.phone, v_e.personal_no) AS personal_no,
        coalesce(v_c.email, v_e.email_id) AS email_id,
        coalesce(v_c.gender, v_e.gender) AS gender,
        coalesce(v_c.date_of_birth, v_e.date_of_birth) AS date_of_birth,
        coalesce(v_c.qualification, v_e.educational_qualification, v_e.qualification) AS qualification,
        coalesce(v_e.other_experience, v_c.experience_years) AS other_experience,
        coalesce(v_e.years_of_experience, v_c.experience_years) AS years_of_experience,
        coalesce(v_doj, v_e.date_of_joining) AS date_of_joining,
        CASE WHEN p_refresh_offer OR v_revived OR lower(btrim(v_e.designation)) IN ('', 'pending')
             THEN coalesce(public.admin_recruitment_clean(v_o.designation), public.admin_recruitment_clean(v_r.designation), v_e.designation)
             ELSE v_e.designation END AS designation,
        CASE WHEN p_refresh_offer OR v_revived OR btrim(v_e.department) = ''
             THEN coalesce(public.admin_recruitment_clean(v_o.department), public.admin_recruitment_clean(v_r.department), v_e.department)
             ELSE v_e.department END AS department,
        CASE WHEN p_refresh_offer OR v_revived OR btrim(coalesce(v_e.location, '')) = ''
             THEN coalesce(public.admin_recruitment_clean(v_o.location), public.admin_recruitment_clean(v_r.location), v_e.location)
             ELSE v_e.location END AS location
    ) s
    WHERE e.id = v_e.id
      AND (v_revived OR (
        e.full_name, e.personal_no, e.email_id, e.gender, e.date_of_birth, e.educational_qualification,
        e.other_experience, e.years_of_experience, e.date_of_joining, e.designation, e.department, e.location
      ) IS DISTINCT FROM (
        s.full_name, s.personal_no, s.email_id, s.gender, s.date_of_birth, s.qualification,
        s.other_experience, s.years_of_experience, s.date_of_joining, s.designation, s.department, s.location
      ));
    PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
    IF v_revived THEN
      PERFORM public.admin_recruitment_log(
        v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_resumed', NULL, NULL,
        'Onboarding resumed on the same Employee Master draft', jsonb_build_object('employeeMasterId', v_e.id)
      );
    END IF;
    PERFORM public.admin_recruitment_pull_documents(v_c.id);
    -- An earlier problem is over: say so, or Onboarding would keep showing it.
    IF (SELECT action FROM public.admin_recruitment_events
        WHERE candidate_id = v_c.id AND entity_type = 'onboarding' ORDER BY id DESC LIMIT 1)
       IN ('onboarding_needs_review', 'onboarding_needs_joining_date', 'onboarding_sync_failed') THEN
      PERFORM public.admin_recruitment_log(
        v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_synced', NULL, NULL,
        'Employee Master draft is up to date again', jsonb_build_object('employeeMasterId', v_e.id)
      );
    END IF;
    RETURN jsonb_build_object('status', 'draft', 'created', false, 'employeeMasterId', v_e.id);
  END IF;

  v_matches := public.admin_recruitment_employee_matches(p_candidate_id);
  IF jsonb_array_length(v_matches) > 0 THEN
    PERFORM public.admin_recruitment_log_onboarding_issue(
      v_c.id, 'onboarding_needs_review',
      'Onboarding needs review — this person may already be in Employee Master',
      jsonb_build_object('matches', v_matches)
    );
    RETURN jsonb_build_object('status', 'duplicate', 'matches', v_matches);
  END IF;

  IF v_doj IS NULL THEN
    PERFORM public.admin_recruitment_log_onboarding_issue(
      v_c.id, 'onboarding_needs_joining_date',
      'Set the expected joining date to create the Employee Master draft'
    );
    RETURN jsonb_build_object('status', 'needs_joining_date');
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = auth.uid();
  INSERT INTO public.admin_ifsp_employee_master (
    employee_id, employment_type, employee_code, full_name, designation, date_of_joining,
    personal_no, email_id, gender, date_of_birth, location, qualification, educational_qualification,
    other_experience, years_of_experience, department, status, created_by, updated_by
  ) VALUES (
    v_c.candidate_no, NULL, NULL, v_c.full_name,
    coalesce(public.admin_recruitment_clean(v_o.designation), public.admin_recruitment_clean(v_r.designation), 'Pending'),
    v_doj, v_c.phone, v_c.email, v_c.gender, v_c.date_of_birth,
    coalesce(public.admin_recruitment_clean(v_o.location), public.admin_recruitment_clean(v_r.location)),
    v_c.qualification, v_c.qualification, v_c.experience_years, v_c.experience_years,
    coalesce(public.admin_recruitment_clean(v_o.department), public.admin_recruitment_clean(v_r.department), ''),
    'Onboarding', coalesce(v_email, ''), coalesce(v_email, '')
  )
  RETURNING id INTO v_id;
  UPDATE public.admin_recruitment_candidates SET employee_master_id = v_id WHERE id = v_c.id;
  PERFORM public.admin_recruitment_pull_documents(v_c.id);
  PERFORM public.admin_recruitment_log(
    v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_started', NULL, NULL,
    'Employee Master draft created for onboarding', jsonb_build_object('employeeMasterId', v_id)
  );
  RETURN jsonb_build_object('status', 'draft', 'created', true, 'employeeMasterId', v_id);
END;
$$;

-- Checked after the candidate is locked, so a repeated or simultaneous request gets the same employee back.
CREATE OR REPLACE FUNCTION public.admin_recruitment_convert_to_employee(
  p_candidate_id uuid,
  p_employee_code text DEFAULT NULL,
  p_link_employee_id bigint DEFAULT NULL,
  p_employment_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_d public.admin_ifsp_employee_master%rowtype;
  v_a public.admin_ifsp_employee_master%rowtype;
  v_matches jsonb;
  v_missing jsonb;
  v_emp record;
  v_code text;
  v_done jsonb;
  v_asked text := public.admin_recruitment_clean(p_employee_code);
  v_sys_id text;
  v_seq integer;
  v_type text;
  v_email text;
  v_year integer := extract(year FROM current_date)::integer;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  PERFORM public.admin_recruitment_require('conversion');

  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;

  v_done := public.admin_recruitment_already_converted(p_candidate_id);
  IF v_done IS NOT NULL THEN
    RETURN v_done;
  END IF;
  IF v_c.outcome IS NOT NULL THEN
    RAISE EXCEPTION 'This candidate is closed (%).', replace(v_c.outcome, '_', ' ');
  END IF;
  IF v_c.stage <> 'joined' THEN
    RAISE EXCEPTION 'Only candidates marked as Joined can be converted to employees.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('admin_recruitment:employee_conversion', 0));

  -- Creates the draft for people who joined before drafts existed, or whose sync had failed.
  IF p_link_employee_id IS NULL THEN
    PERFORM public.admin_recruitment_sync_employee(p_candidate_id);
    SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id;
    -- The sync may have found that they are already an employee.
    v_done := public.admin_recruitment_already_converted(p_candidate_id);
    IF v_done IS NOT NULL THEN
      RETURN v_done;
    END IF;
  END IF;
  IF v_c.employee_master_id IS NOT NULL THEN
    SELECT * INTO v_d FROM public.admin_ifsp_employee_master
    WHERE id = v_c.employee_master_id AND status = 'Onboarding' FOR UPDATE;
  END IF;

  v_matches := public.admin_recruitment_employee_matches(p_candidate_id);

  IF p_link_employee_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_matches) m WHERE (m ->> 'id')::bigint = p_link_employee_id) THEN
      RAISE EXCEPTION 'The selected employee does not match this candidate.';
    END IF;
    PERFORM public.admin_recruitment_release_guessed_links(p_link_employee_id, p_candidate_id);
    IF EXISTS (SELECT 1 FROM public.admin_recruitment_candidates WHERE employee_master_id = p_link_employee_id AND id <> p_candidate_id) THEN
      RAISE EXCEPTION 'That employee is already linked to another recruitment record.';
    END IF;
    SELECT id, employee_id, employee_code INTO v_emp FROM public.admin_ifsp_employee_master WHERE id = p_link_employee_id;

    PERFORM public.admin_recruitment_supersede_draft(v_d.id, v_emp.id);
    UPDATE public.admin_recruitment_candidates SET
      stage = 'employee_created',
      employee_master_id = v_emp.id,
      employee_system_id = v_emp.employee_id,
      employee_code = v_emp.employee_code,
      converted_at = now(),
      converted_by = auth.uid(),
      converted_by_name = public.admin_recruitment_actor_name(auth.uid()),
      version = version + 1
    WHERE id = p_candidate_id;
    PERFORM public.admin_recruitment_pull_documents(p_candidate_id);
    PERFORM public.admin_recruitment_log(
      p_candidate_id, v_c.requisition_id, 'conversion', p_candidate_id, 'employee_linked', 'joined', 'employee_created',
      'Linked to existing employee ' || coalesce(v_emp.employee_code, v_emp.employee_id, v_emp.id::text) || ' (no employee data changed)',
      jsonb_build_object('employeeMasterId', v_emp.id, 'supersededDraftId', v_d.id)
    );
    RETURN jsonb_build_object(
      'status', 'converted', 'linked', true,
      'employeeMasterId', v_emp.id, 'employeeId', v_emp.employee_id, 'employeeCode', v_emp.employee_code
    );
  END IF;

  IF jsonb_array_length(v_matches) > 0 THEN
    RETURN jsonb_build_object('status', 'duplicate', 'matches', v_matches);
  END IF;
  IF v_d.id IS NULL THEN
    RAISE EXCEPTION 'The onboarding record could not be prepared. Open Onboarding and try again.';
  END IF;

  -- Employment type must be chosen explicitly, here or earlier in Onboarding.
  v_type := replace(lower(btrim(coalesce(public.admin_recruitment_clean(p_employment_type), v_d.employment_type, ''))), ' ', '_');
  IF v_type <> '' AND v_type NOT IN ('permanent', 'consultant', 'voucher', 'probation', 'contract', 'pip', 'notice_period') THEN
    RAISE EXCEPTION 'Invalid employment type.';
  END IF;

  v_a := v_d;
  v_a.employment_type := v_type;
  v_a.date_of_joining := coalesce(v_c.actual_joining_date, v_d.date_of_joining);
  v_missing := public.admin_onboarding_missing_fields(v_a);
  IF jsonb_array_length(v_missing) > 0 THEN
    RETURN jsonb_build_object('status', 'incomplete', 'missing', v_missing, 'employeeMasterId', v_d.id);
  END IF;

  -- A code HR already reserved on the draft is kept; otherwise the shared allocator issues one.
  v_code := public.admin_recruitment_clean(v_d.employee_code);
  IF v_code IS NULL OR (v_asked IS NOT NULL AND lower(v_asked) <> lower(v_code)) THEN
    BEGIN
      v_code := public.hr_allocate_shared_employee_code(v_asked, NULL::uuid);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM ILIKE '%permission denied%' THEN
        RAISE EXCEPTION 'You do not have permission to allocate employee codes.' USING ERRCODE = '42501';
      END IF;
      RAISE;
    END;
  END IF;
  IF v_code IS NULL OR btrim(v_code) = '' THEN
    RAISE EXCEPTION 'Could not allocate an employee code. Enter one manually.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.admin_ifsp_employee_master e
    WHERE lower(btrim(coalesce(e.employee_code, ''))) = lower(v_code) AND e.id <> v_d.id
  ) THEN
    RAISE EXCEPTION 'Employee code % already exists in Employee Master.', v_code;
  END IF;

  IF v_d.employee_id ~ '^\d+$' THEN
    v_sys_id := v_d.employee_id;
  ELSE
    SELECT coalesce(max(
      CASE
        WHEN trim(coalesce(e.employee_id, '')) ~ '^\d+$' THEN trim(e.employee_id)::integer
        WHEN trim(coalesce(e.employee_id, '')) ~* '^IFSPL-EMP-(\d+)$' THEN substring(trim(e.employee_id) FROM '(?i)IFSPL-EMP-(\d+)')::integer
        ELSE 0
      END
    ), 0) + 1
      INTO v_seq
    FROM public.admin_ifsp_employee_master e;
    LOOP
      v_sys_id := lpad(v_seq::text, 5, '0');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.admin_ifsp_employee_master e WHERE e.employee_id = v_sys_id);
      v_seq := v_seq + 1;
      IF v_seq > 99999 THEN
        RAISE EXCEPTION 'Employee ID limit reached.';
      END IF;
    END LOOP;
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = auth.uid();

  PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
  UPDATE public.admin_ifsp_employee_master SET
    employee_id = v_sys_id,
    employee_code = v_code,
    employment_type = v_type,
    date_of_joining = v_a.date_of_joining,
    status = 'Active',
    status_reason = NULL,
    status_changed_by = coalesce(v_email, status_changed_by),
    status_changed_at = now(),
    updated_by = coalesce(v_email, updated_by),
    updated_at = now()
  WHERE id = v_d.id;

  -- The leave trigger only acts when the type or joining date changes. On a draft both can already
  -- be right, so give the new employee the entitlement an inserted row would have received.
  IF indus_one.normalize_employment_type_for_leave(v_d.employment_type) = indus_one.normalize_employment_type_for_leave(v_type)
     AND v_d.date_of_joining = v_a.date_of_joining THEN
    INSERT INTO indus_one.employee_employment_type_changes (
      employee_master_id, employee_code, old_employment_type, new_employment_type, confirmation_date, leave_recalculated_year
    ) VALUES (v_d.id, upper(btrim(v_code)), NULL, v_type, v_d.confirmation_date, v_year);
    PERFORM indus_one.recalculate_employee_leave_entitlements(upper(btrim(v_code)), v_year);
  END IF;

  UPDATE public.admin_recruitment_candidates SET
    stage = 'employee_created',
    employee_system_id = v_sys_id,
    employee_code = v_code,
    converted_at = now(),
    converted_by = auth.uid(),
    converted_by_name = public.admin_recruitment_actor_name(auth.uid()),
    version = version + 1
  WHERE id = p_candidate_id;
  PERFORM public.admin_recruitment_pull_documents(p_candidate_id);
  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);

  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'conversion', p_candidate_id, 'employee_created', 'joined', 'employee_created',
    'Employee activated in Employee Master — code ' || v_code || ', ID ' || v_sys_id || ', type ' || v_type,
    jsonb_build_object(
      'employeeMasterId', v_d.id,
      'employeeCode', v_code,
      'employeeId', v_sys_id,
      'employmentType', v_type
    )
  );

  RETURN jsonb_build_object(
    'status', 'converted', 'linked', false,
    'employeeMasterId', v_d.id, 'employeeId', v_sys_id, 'employeeCode', v_code,
    'employmentType', v_type
  );
END;
$$;

-- Same check first, and again after the steps that can themselves find the existing employee.
CREATE OR REPLACE FUNCTION public.admin_recruitment_join_and_convert(
  p_candidate_id uuid,
  p_joining_date date,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_r public.admin_recruitment_requisitions%rowtype;
  v_p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_link bigint := nullif(v_p ->> 'linkEmployeeId', '')::bigint;
  v_out jsonb;
BEGIN
  PERFORM public.admin_recruitment_require('conversion');

  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;

  -- Already joined or already an employee: only the conversion is left, or nothing at all.
  IF v_c.stage = 'employee_created' OR public.admin_recruitment_converted_employee(v_c) IS NOT NULL
     OR (v_c.outcome IS NULL AND v_c.stage = 'joined') THEN
    v_out := public.admin_recruitment_convert_to_employee(
      p_candidate_id, v_p ->> 'employeeCode', v_link, v_p ->> 'employmentType'
    );
    RETURN v_out || jsonb_build_object(
      'candidateVersion', (SELECT version FROM public.admin_recruitment_candidates WHERE id = p_candidate_id)
    );
  END IF;

  PERFORM public.admin_recruitment_assert_live(v_c);
  IF v_c.stage = 'offer' THEN
    RAISE EXCEPTION 'Record the candidate''s response to the offer first, or withdraw the offer.';
  END IF;
  IF v_c.stage NOT IN ('selected', 'offer_accepted', 'appointment', 'documents', 'ready_to_join') THEN
    RAISE EXCEPTION 'The candidate must be selected before joining (current stage: %).', replace(v_c.stage, '_', ' ');
  END IF;
  PERFORM public.admin_recruitment_require('joining');
  PERFORM public.admin_recruitment_check_version(p_expected_version, v_c.version);
  IF p_joining_date IS NULL THEN
    RAISE EXCEPTION 'Enter the date of joining.';
  END IF;

  IF v_c.stage = 'selected' THEN
    PERFORM public.admin_recruitment_require('offers');
    PERFORM public.admin_recruitment_skip_offer(
      p_candidate_id, (v_p - 'employmentType') || jsonb_build_object('joiningDate', p_joining_date),
      'joining and conversion next', 'converting to Employee Master'
    );
  END IF;

  IF v_c.expected_joining_date IS DISTINCT FROM p_joining_date THEN
    UPDATE public.admin_recruitment_candidates SET
      expected_joining_date = p_joining_date,
      joining_reminder_for = NULL,
      version = version + 1
    WHERE id = p_candidate_id;
    PERFORM public.admin_recruitment_log(
      p_candidate_id, v_c.requisition_id, 'joining', p_candidate_id, 'joining_planned', NULL, NULL,
      'Date of joining set to ' || to_char(p_joining_date, 'DD Mon YYYY'),
      jsonb_build_object('previous', v_c.expected_joining_date, 'expected', p_joining_date)
    );
  END IF;

  -- Saving the offer or the date can itself match them to an existing employee: then nothing is left to convert.
  v_out := public.admin_recruitment_already_converted(p_candidate_id);
  IF v_out IS NOT NULL THEN
    RETURN v_out || jsonb_build_object(
      'candidateVersion', (SELECT version FROM public.admin_recruitment_candidates WHERE id = p_candidate_id)
    );
  END IF;

  -- Everything in this block happens together with the conversion or not at all.
  BEGIN
    UPDATE public.admin_recruitment_candidates SET
      actual_joining_date = p_joining_date,
      version = version + 1
    WHERE id = p_candidate_id;
    PERFORM public.admin_recruitment_set_stage(
      p_candidate_id, 'joined',
      CASE WHEN p_joining_date > public.admin_recruitment_today() THEN 'Joining on ' ELSE 'Joined on ' END
        || to_char(p_joining_date, 'DD Mon YYYY'),
      jsonb_build_object('actualJoiningDate', p_joining_date)
    );
    v_out := public.admin_recruitment_convert_to_employee(
      p_candidate_id, v_p ->> 'employeeCode', v_link, v_p ->> 'employmentType'
    );
    IF v_out ->> 'status' IS DISTINCT FROM 'converted' THEN
      RAISE EXCEPTION 'not converted' USING ERRCODE = 'RC001';
    END IF;
    IF v_c.requisition_id IS NOT NULL THEN
      UPDATE public.admin_recruitment_requisitions
      SET filled_count = filled_count + 1, version = version + 1
      WHERE id = v_c.requisition_id
      RETURNING * INTO v_r;
      IF v_r.status = 'open' AND v_r.filled_count >= v_r.openings THEN
        UPDATE public.admin_recruitment_requisitions
        SET status = 'filled', closed_at = now(), version = version + 1
        WHERE id = v_r.id;
        PERFORM public.admin_recruitment_log(
          NULL, v_r.id, 'requisition', v_r.id, 'filled', 'open', 'filled',
          'All ' || v_r.openings || ' opening(s) filled', '{}'::jsonb
        );
        PERFORM public.admin_recruitment_sync_intake(v_r.id, NULL);
      END IF;
    END IF;
  EXCEPTION WHEN SQLSTATE 'RC001' THEN
    NULL; -- v_out says what is still needed
  END;

  RETURN v_out || jsonb_build_object(
    'candidateVersion', (SELECT version FROM public.admin_recruitment_candidates WHERE id = p_candidate_id)
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_recruitment_converted_employee(public.admin_recruitment_candidates) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_recruitment_complete_linked(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_recruitment_already_converted(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_recruitment_conversion_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_recruitment_conversion_status(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Candidates already linked to an employee but still waiting for conversion. One failure does not stop the others.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_done integer := 0;
BEGIN
  FOR v_c IN
    SELECT c.* FROM public.admin_recruitment_candidates c
    WHERE public.admin_recruitment_is_onboarding(c.stage, c.outcome)
      AND public.admin_recruitment_converted_employee(c) IS NOT NULL
    ORDER BY c.created_at
  LOOP
    BEGIN
      IF public.admin_recruitment_complete_linked(v_c.id) THEN
        v_done := v_done + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Candidate % not completed: %', v_c.candidate_no, SQLERRM;
    END;
  END LOOP;
  RAISE NOTICE 'Already in Employee Master: % candidate(s) completed.', v_done;
END;
$$;

NOTIFY pgrst, 'reload schema';
