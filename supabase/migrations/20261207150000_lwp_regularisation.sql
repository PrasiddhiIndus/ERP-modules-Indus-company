-- =============================================================================
-- LWP Regularisation: convert Daily Attendance Register LWP → SL/CL/PL/C-off
-- in calendar month M+1, via admin_leave_requests + L1 approval.
-- DATA SAFETY: additive columns + RPCs; patches approval trigger branch only.
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1) Columns + pending uniqueness
-- ---------------------------------------------------------------------------

ALTER TABLE indus_one.admin_leave_requests
  ADD COLUMN IF NOT EXISTS request_kind text NOT NULL DEFAULT 'leave',
  ADD COLUMN IF NOT EXISTS regularises_register_date date,
  ADD COLUMN IF NOT EXISTS source_leave_request_id uuid
    REFERENCES indus_one.admin_leave_requests (id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_leave_requests_request_kind_check'
  ) THEN
    ALTER TABLE indus_one.admin_leave_requests
      ADD CONSTRAINT admin_leave_requests_request_kind_check
      CHECK (request_kind IN ('leave', 'lwp_regularisation'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS admin_leave_requests_lwp_reg_pending_uniq
  ON indus_one.admin_leave_requests (
    upper(btrim(employee_code)),
    regularises_register_date
  )
  WHERE request_kind = 'lwp_regularisation'
    AND regularises_register_date IS NOT NULL
    AND upper(coalesce(overall_status, 'PENDING')) = 'PENDING';

COMMENT ON COLUMN indus_one.admin_leave_requests.request_kind IS
  'leave = normal leave; lwp_regularisation = convert register LWP to paid leave';
COMMENT ON COLUMN indus_one.admin_leave_requests.regularises_register_date IS
  'Register date being converted (lwp_regularisation only)';

-- ---------------------------------------------------------------------------
-- 2) Shared SQL helpers (mirror client lwpRegularisation.ts)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_normalize_mark(p_mark text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT upper(regexp_replace(btrim(coalesce(p_mark, '')), '\s+', '', 'g'));
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_is_convertible_mark(p_mark text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    m = 'LWP'
    OR m ~ '^LWP/(SL|CL|PL)$'
    OR m IN ('P/LWP', 'WFH/LWP', 'P(OD)/LWP')
  FROM (SELECT indus_one.lwp_reg_normalize_mark(p_mark) AS m) s;
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_convertible_days(p_mark text)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN m = 'LWP' THEN 1::numeric
    WHEN m ~ '^LWP/(SL|CL|PL)$' THEN 0.5::numeric
    WHEN m IN ('P/LWP', 'WFH/LWP', 'P(OD)/LWP') THEN 0.5::numeric
    ELSE 0::numeric
  END
  FROM (SELECT indus_one.lwp_reg_normalize_mark(p_mark) AS m) s;
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_type_mark(p_leave_type_code text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN c IN ('C/O', 'CO', 'COMP', 'COMP OFF') THEN 'CO'
    ELSE c
  END
  FROM (SELECT upper(btrim(coalesce(p_leave_type_code, ''))) AS c) s;
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_rewrite_mark(p_mark text, p_leave_type_code text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_m text := indus_one.lwp_reg_normalize_mark(p_mark);
  v_t text := indus_one.lwp_reg_type_mark(p_leave_type_code);
  v_exist text;
BEGIN
  IF v_m = '' OR v_t = '' THEN
    RETURN NULL;
  END IF;
  IF v_m = 'LWP' THEN
    RETURN v_t;
  END IF;
  IF v_m = 'P/LWP' THEN
    RETURN 'P/' || v_t;
  END IF;
  IF v_m = 'WFH/LWP' THEN
    RETURN 'WFH/' || v_t;
  END IF;
  IF v_m = 'P(OD)/LWP' THEN
    RETURN 'P(OD)/' || v_t;
  END IF;
  IF v_m ~ '^LWP/(SL|CL|PL)$' THEN
    v_exist := substring(v_m from 5);
    IF v_exist = v_t THEN
      RETURN v_t;
    END IF;
    RETURN v_exist || '/' || v_t;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_in_apply_window(
  p_lwp_date date,
  p_as_of date DEFAULT (timezone('Asia/Kolkata', now()))::date
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    p_lwp_date IS NOT NULL
    AND p_as_of IS NOT NULL
    AND date_trunc('month', p_as_of::timestamp)::date
      = (date_trunc('month', p_lwp_date::timestamp) + interval '1 month')::date;
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_apply_by_label(p_lwp_date date)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT to_char(
    date_trunc('month', p_lwp_date::timestamp) + interval '1 month',
    'FMMonth YYYY'
  );
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_has_any_balance(p_employee_code text, p_year integer)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = indus_one, public
SET row_security = off
AS $$
DECLARE
  v_pl numeric := 0;
  v_sl numeric := 0;
  v_cl numeric := 0;
  v_co numeric := 0;
BEGIN
  SELECT
    coalesce(unused_pl, 0),
    coalesce(unused_sl, 0),
    coalesce(unused_cl, 0)
  INTO v_pl, v_sl, v_cl
  FROM indus_one.employee_leave_balances_yearly y
  WHERE indus_one.leave_attendance_norm_code(y.employee_code)
          = indus_one.leave_attendance_norm_code(p_employee_code)
    AND y.year = p_year
  LIMIT 1;

  BEGIN
    v_co := coalesce(indus_one.get_comp_off_available_balance(p_employee_code, NULL), 0);
  EXCEPTION WHEN OTHERS THEN
    v_co := 0;
  END;

  RETURN v_pl > 0 OR v_sl > 0 OR v_cl > 0 OR v_co > 0;
END;
$$;

CREATE OR REPLACE FUNCTION indus_one.lwp_reg_unused_for_type(
  p_employee_code text,
  p_year integer,
  p_leave_type_code text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = indus_one, public
SET row_security = off
AS $$
DECLARE
  v_code text := upper(btrim(coalesce(p_leave_type_code, '')));
  v_bal numeric := 0;
BEGIN
  IF v_code IN ('C/O', 'CO', 'COMP') THEN
    BEGIN
      RETURN coalesce(indus_one.get_comp_off_available_balance(p_employee_code, NULL), 0);
    EXCEPTION WHEN OTHERS THEN
      RETURN 0;
    END;
  END IF;

  SELECT CASE v_code
    WHEN 'PL' THEN coalesce(unused_pl, 0)
    WHEN 'SL' THEN coalesce(unused_sl, 0)
    WHEN 'CL' THEN coalesce(unused_cl, 0)
    ELSE 0
  END
  INTO v_bal
  FROM indus_one.employee_leave_balances_yearly y
  WHERE indus_one.leave_attendance_norm_code(y.employee_code)
          = indus_one.leave_attendance_norm_code(p_employee_code)
    AND y.year = p_year
  LIMIT 1;

  RETURN coalesce(v_bal, 0);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3) List eligible / status rows for logged-in employee
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.get_my_lwp_regularisation_days(
  p_lwp_month date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_codes text[];
  v_hr text;
  v_from date;
  v_to date;
  v_as_of date := (timezone('Asia/Kolkata', now()))::date;
  v_year integer;
  v_has_bal boolean;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  v_codes := indus_one.my_attendance_identity_codes();
  v_hr := v_codes[1];
  IF v_codes IS NULL OR cardinality(v_codes) = 0 OR v_hr IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  -- Default: previous calendar month (the currently open apply window for that LWP month).
  IF p_lwp_month IS NULL THEN
    v_from := (date_trunc('month', v_as_of::timestamp) - interval '1 month')::date;
  ELSE
    v_from := date_trunc('month', p_lwp_month::timestamp)::date;
  END IF;
  v_to := (v_from + interval '1 month' - interval '1 day')::date;
  v_year := EXTRACT(YEAR FROM v_as_of)::integer;
  v_has_bal := indus_one.lwp_reg_has_any_balance(v_hr, v_year);

  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.register_date DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      r.register_date::text AS register_date,
      r.mark AS mark,
      r.mark_source AS mark_source,
      r.leave_request_id AS source_leave_request_id,
      indus_one.lwp_reg_convertible_days(r.mark) AS days,
      indus_one.lwp_reg_apply_by_label(r.register_date) AS apply_by,
      indus_one.lwp_reg_in_apply_window(r.register_date, v_as_of) AS in_window,
      v_has_bal AS has_balance,
      req.id AS request_id,
      req.leave_type_code AS request_leave_type_code,
      lower(coalesce(req.status, '')) AS request_status,
      upper(coalesce(req.overall_status, '')) AS request_overall_status,
      CASE
        WHEN upper(coalesce(req.overall_status, '')) = 'PENDING'
          OR lower(coalesce(req.status, '')) = 'pending'
          THEN 'applied'
        WHEN upper(coalesce(req.overall_status, '')) = 'APPROVED'
          OR lower(coalesce(req.status, '')) = 'approved'
          THEN 'approved'
        WHEN (
          upper(coalesce(req.overall_status, '')) = 'REJECTED'
          OR lower(coalesce(req.status, '')) IN ('rejected', 'cancelled')
        ) AND NOT indus_one.lwp_reg_in_apply_window(r.register_date, v_as_of)
          THEN 'window_closed'
        WHEN (
          upper(coalesce(req.overall_status, '')) = 'REJECTED'
          OR lower(coalesce(req.status, '')) IN ('rejected', 'cancelled')
        ) AND NOT v_has_bal
          THEN 'no_balance'
        WHEN (
          upper(coalesce(req.overall_status, '')) = 'REJECTED'
          OR lower(coalesce(req.status, '')) IN ('rejected', 'cancelled')
        )
          THEN 'eligible'
        WHEN NOT indus_one.lwp_reg_in_apply_window(r.register_date, v_as_of)
          THEN 'window_closed'
        WHEN NOT v_has_bal
          THEN 'no_balance'
        ELSE 'eligible'
      END AS ui_status,
      CASE
        WHEN upper(coalesce(req.overall_status, '')) = 'PENDING'
          OR lower(coalesce(req.status, '')) = 'pending'
          THEN false
        WHEN upper(coalesce(req.overall_status, '')) = 'APPROVED'
          OR lower(coalesce(req.status, '')) = 'approved'
          THEN false
        WHEN NOT indus_one.lwp_reg_is_convertible_mark(r.mark)
          THEN false
        WHEN NOT indus_one.lwp_reg_in_apply_window(r.register_date, v_as_of)
          THEN false
        WHEN NOT v_has_bal
          THEN false
        ELSE true
      END AS can_apply
    FROM (
      SELECT DISTINCT ON (x.register_date)
        x.register_date,
        x.mark,
        x.mark_source,
        x.leave_request_id,
        x.employee_code
      FROM public.admin_attendance_register x
      WHERE x.register_date BETWEEN v_from AND v_to
        AND EXISTS (
          SELECT 1
          FROM unnest(v_codes) AS c(code)
          WHERE indus_one.leave_attendance_norm_code(x.employee_code)
                  = indus_one.leave_attendance_norm_code(c.code)
        )
        AND indus_one.lwp_reg_is_convertible_mark(x.mark)
      ORDER BY x.register_date,
        CASE WHEN indus_one.leave_attendance_norm_code(x.employee_code)
                  = indus_one.leave_attendance_norm_code(v_hr) THEN 0 ELSE 1 END,
        x.employee_code
    ) r
    LEFT JOIN LATERAL (
      SELECT q.*
      FROM indus_one.admin_leave_requests q
      WHERE q.request_kind = 'lwp_regularisation'
        AND q.regularises_register_date = r.register_date
        AND indus_one.leave_attendance_norm_code(q.employee_code)
              = indus_one.leave_attendance_norm_code(v_hr)
      ORDER BY
        CASE
          WHEN upper(coalesce(q.overall_status, '')) = 'PENDING' THEN 0
          WHEN upper(coalesce(q.overall_status, '')) = 'APPROVED' THEN 1
          ELSE 2
        END,
        q.submitted_at DESC NULLS LAST
      LIMIT 1
    ) req ON true
  ) t;

  RETURN v_rows;
END;
$$;

GRANT EXECUTE ON FUNCTION indus_one.get_my_lwp_regularisation_days(date) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4) Submit regularisation request
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.submit_my_lwp_regularisation(
  p_id uuid,
  p_register_date date,
  p_leave_type_code text,
  p_days numeric,
  p_reason text DEFAULT '',
  p_credit_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = indus_one, public
SET row_security = off
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_emp public.admin_ifsp_employee_master%ROWTYPE;
  v_emp_code text;
  v_codes text[];
  v_mark text;
  v_source_leave uuid;
  v_expected_days numeric;
  v_type text := upper(btrim(coalesce(p_leave_type_code, '')));
  v_as_of date := (timezone('Asia/Kolkata', now()))::date;
  v_year integer;
  v_unused numeric;
  v_l1 text;
  v_l2 text;
  v_label text;
  v_admin indus_one.admin_leave_requests%ROWTYPE;
  v_lms indus_one.leave_requests%ROWTYPE;
  v_ids uuid[];
  v_needed integer;
  v_id uuid;
  v_seq integer := 0;
  v_co boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_id IS NULL OR p_register_date IS NULL THEN
    RAISE EXCEPTION 'Request id and register date are required';
  END IF;
  IF v_type NOT IN ('SL', 'CL', 'PL', 'C/O', 'CO', 'COMP') THEN
    RAISE EXCEPTION 'Leave type must be SL, CL, PL, or C/O';
  END IF;
  IF v_type IN ('CO', 'COMP') THEN
    v_type := 'C/O';
  END IF;
  v_co := v_type = 'C/O';

  v_emp := indus_one.resolve_employee_master_for_user(v_user_id);
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION 'Employee profile not linked';
  END IF;

  v_emp_code := coalesce(
    indus_one.profile_employee_code(v_user_id),
    indus_one.canonical_approver_code(nullif(btrim(v_emp.employee_code), ''))
  );
  IF v_emp_code IS NULL THEN
    RAISE EXCEPTION 'Employee code not set on your profile';
  END IF;

  v_codes := indus_one.my_attendance_identity_codes();

  SELECT r.mark, r.leave_request_id
  INTO v_mark, v_source_leave
  FROM public.admin_attendance_register r
  WHERE r.register_date = p_register_date
    AND EXISTS (
      SELECT 1 FROM unnest(v_codes) AS c(code)
      WHERE indus_one.leave_attendance_norm_code(r.employee_code)
              = indus_one.leave_attendance_norm_code(c.code)
    )
    AND indus_one.lwp_reg_is_convertible_mark(r.mark)
  ORDER BY
    CASE WHEN indus_one.leave_attendance_norm_code(r.employee_code)
              = indus_one.leave_attendance_norm_code(v_emp_code) THEN 0 ELSE 1 END
  LIMIT 1;

  IF v_mark IS NULL THEN
    RAISE EXCEPTION 'No convertible LWP mark found for this date';
  END IF;

  IF NOT indus_one.lwp_reg_in_apply_window(p_register_date, v_as_of) THEN
    RAISE EXCEPTION 'Can only be applied in %', indus_one.lwp_reg_apply_by_label(p_register_date);
  END IF;

  v_expected_days := indus_one.lwp_reg_convertible_days(v_mark);
  IF round(coalesce(p_days, 0)::numeric, 2) IS DISTINCT FROM round(v_expected_days, 2) THEN
    RAISE EXCEPTION 'Days must be % for mark %', v_expected_days, v_mark;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM indus_one.admin_leave_requests q
    WHERE q.request_kind = 'lwp_regularisation'
      AND q.regularises_register_date = p_register_date
      AND indus_one.leave_attendance_norm_code(q.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp_code)
      AND upper(coalesce(q.overall_status, 'PENDING')) = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'A regularisation request is already pending for this date';
  END IF;

  v_year := EXTRACT(YEAR FROM v_as_of)::integer;
  v_unused := indus_one.lwp_reg_unused_for_type(v_emp_code, v_year, v_type);
  IF v_unused < v_expected_days THEN
    RAISE EXCEPTION 'Insufficient % balance for % day(s)', v_type, v_expected_days;
  END IF;

  SELECT c.l1_code, c.l2_code INTO v_l1, v_l2
  FROM indus_one.approver_codes_for_user(v_user_id) c;
  v_l1 := indus_one.canonical_approver_code(v_l1);
  v_l2 := indus_one.canonical_approver_code(v_l2);
  IF v_l1 IS NULL AND v_l2 IS NULL THEN
    RAISE EXCEPTION 'No approver assigned. Set L1 or L2 manager before applying.';
  END IF;

  SELECT coalesce(lt.label, v_type) INTO v_label
  FROM public.hr_leave_types lt
  WHERE upper(btrim(lt.code)) = v_type
  LIMIT 1;
  v_label := coalesce(v_label, v_type);

  -- C/O credits: use provided ids or FIFO auto-pick
  IF v_co THEN
    v_needed := ceil(v_expected_days)::integer;
    IF v_needed < 1 THEN
      v_needed := 1;
    END IF;

    IF p_credit_ids IS NOT NULL AND cardinality(p_credit_ids) > 0 THEN
      SELECT array_agg(DISTINCT x) INTO v_ids
      FROM unnest(p_credit_ids) AS x
      WHERE x IS NOT NULL;
      IF coalesce(cardinality(v_ids), 0) <> v_needed THEN
        RAISE EXCEPTION 'Select exactly % C/O credit(s) for this request', v_needed;
      END IF;
    ELSE
      SELECT array_agg(c.id ORDER BY c.expiry_date, c.earned_date)
      INTO v_ids
      FROM (
        SELECT c.id, c.expiry_date, c.earned_date
        FROM indus_one.comp_off_credits c
        WHERE indus_one.leave_attendance_norm_code(c.employee_code)
                = indus_one.leave_attendance_norm_code(v_emp_code)
          AND indus_one.comp_off_credit_is_selectable(c.id, v_emp_code, NULL)
          AND c.earned_date < p_register_date
        ORDER BY c.expiry_date, c.earned_date
        LIMIT v_needed
      ) c;
      IF coalesce(cardinality(v_ids), 0) <> v_needed THEN
        RAISE EXCEPTION 'Insufficient selectable C/O credits for this date';
      END IF;
    END IF;

    PERFORM 1 FROM indus_one.comp_off_credits c WHERE c.id = ANY (v_ids) FOR UPDATE;
    FOREACH v_id IN ARRAY v_ids LOOP
      IF NOT indus_one.comp_off_credit_is_selectable(v_id, v_emp_code, NULL) THEN
        RAISE EXCEPTION 'Selected C/O is already used, expired or unavailable';
      END IF;
    END LOOP;
  END IF;

  INSERT INTO indus_one.admin_leave_requests (
    id, employee_master_id, employee_code, user_id, leave_type_code,
    from_date, to_date, days, reason, status, l1_manager_code, l2_manager_code,
    request_kind, regularises_register_date, source_leave_request_id
  ) VALUES (
    p_id, v_emp.id, v_emp_code, v_user_id, v_type,
    p_register_date, p_register_date, v_expected_days,
    coalesce(nullif(btrim(p_reason), ''), 'LWP regularisation'),
    'pending', v_l1, v_l2,
    'lwp_regularisation', p_register_date, v_source_leave
  )
  RETURNING * INTO v_admin;

  INSERT INTO indus_one.leave_requests (
    id, employee_code, user_id, leave_type, leave_type_code,
    from_date, to_date, days, reason, status
  ) VALUES (
    p_id, v_emp_code, v_user_id, v_label, v_type,
    p_register_date, p_register_date, v_expected_days,
    coalesce(nullif(btrim(p_reason), ''), 'LWP regularisation'),
    'pending'
  )
  RETURNING * INTO v_lms;

  IF v_co AND v_ids IS NOT NULL THEN
    FOR v_id IN
      SELECT c.id FROM indus_one.comp_off_credits c
      WHERE c.id = ANY (v_ids)
      ORDER BY c.expiry_date, c.earned_date
    LOOP
      v_seq := v_seq + 1;
      INSERT INTO indus_one.leave_request_comp_off_selections (
        leave_request_id, credit_id, seq, employee_code
      ) VALUES (p_id, v_id, v_seq, upper(btrim(v_emp_code)));
    END LOOP;
  END IF;

  BEGIN
    PERFORM indus_one.dispatch_leave_submit_notifications(p_id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM indus_one.leave_workflow_log(
      'lwp_reg.notify_failed',
      p_id,
      jsonb_build_object('error', SQLERRM)
    );
  END;

  RETURN jsonb_build_object(
    'lms', to_jsonb(v_lms),
    'admin', to_jsonb(v_admin),
    'leave_type_code', v_type,
    'register_date', p_register_date,
    'mark', v_mark,
    'days', v_expected_days,
    'request_kind', 'lwp_regularisation',
    'comp_off_credit_ids', to_jsonb(coalesce(v_ids, ARRAY[]::uuid[]))
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'A regularisation request is already pending for this date';
END;
$$;

GRANT EXECUTE ON FUNCTION indus_one.submit_my_lwp_regularisation(
  uuid, date, text, numeric, text, uuid[]
) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5) On approve: rewrite mark + deduct balance (no paid/LWP split)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.admin_lwp_regularisation_on_approve(
  p_req indus_one.admin_leave_requests
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = indus_one, public
SET row_security = off
AS $$
DECLARE
  v_date date := coalesce(p_req.regularises_register_date, p_req.from_date);
  v_code text := p_req.employee_code;
  v_reg_code text;
  v_mark text;
  v_prev_source text;
  v_new_mark text;
  v_days numeric := coalesce(p_req.days, 0);
BEGIN
  IF coalesce(p_req.request_kind, 'leave') IS DISTINCT FROM 'lwp_regularisation' THEN
    RAISE EXCEPTION 'Not an LWP regularisation request';
  END IF;
  IF v_date IS NULL THEN
    RAISE EXCEPTION 'Missing regularisation register date';
  END IF;

  v_reg_code := coalesce(
    (
      SELECT m.employee_code
      FROM public.admin_ifsp_employee_master m
      WHERE public.emp_codes_match(m.employee_code, v_code)
         OR public.emp_codes_match(m.employee_id::text, v_code)
      ORDER BY CASE WHEN public.emp_codes_match(m.employee_code, v_code) THEN 0 ELSE 1 END
      LIMIT 1
    ),
    v_code
  );

  SELECT r.mark, r.mark_source
  INTO v_mark, v_prev_source
  FROM public.admin_attendance_register r
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(v_reg_code)
    AND r.register_date = v_date
  LIMIT 1;

  IF NOT indus_one.lwp_reg_is_convertible_mark(v_mark) THEN
    RAISE EXCEPTION 'Register mark is no longer LWP (%)', coalesce(v_mark, '');
  END IF;

  IF round(indus_one.lwp_reg_convertible_days(v_mark), 2) IS DISTINCT FROM round(v_days, 2) THEN
    -- Keep request days; still convert the current LWP portion
    v_days := indus_one.lwp_reg_convertible_days(v_mark);
  END IF;

  v_new_mark := indus_one.lwp_reg_rewrite_mark(v_mark, p_req.leave_type_code);
  IF v_new_mark IS NULL OR btrim(v_new_mark) = '' THEN
    RAISE EXCEPTION 'Could not rewrite mark % with type %', v_mark, p_req.leave_type_code;
  END IF;

  -- Ledger for safe revert
  INSERT INTO indus_one.admin_leave_attendance_marks (
    leave_request_id, employee_code, register_date,
    applied_mark, previous_mark, previous_mark_source, reverted
  ) VALUES (
    p_req.id, v_reg_code, v_date,
    v_new_mark, v_mark, v_prev_source, false
  )
  ON CONFLICT (leave_request_id, register_date) DO UPDATE
  SET applied_mark = excluded.applied_mark,
      previous_mark = excluded.previous_mark,
      previous_mark_source = excluded.previous_mark_source,
      reverted = false;

  UPDATE public.admin_attendance_register r
  SET
    mark = v_new_mark,
    mark_source = 'leave',
    leave_request_id = p_req.id
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(v_reg_code)
    AND r.register_date = v_date;

  IF NOT FOUND THEN
    INSERT INTO public.admin_attendance_register (
      employee_code, register_date, mark, mark_source, leave_request_id
    ) VALUES (
      v_reg_code, v_date, v_new_mark, 'leave', p_req.id
    );
  END IF;

  -- C/O: consume selected (or FIFO) credit. Pass NULL register id so
  -- selection lookup uses leave_request_comp_off_selections for this request.
  IF upper(btrim(coalesce(p_req.leave_type_code, ''))) IN ('C/O', 'CO', 'COMP') THEN
    PERFORM indus_one.comp_off_deduct_for_co_mark(v_reg_code, v_date, NULL);
  END IF;

  -- Recompose if half WFH/tour cohabits
  BEGIN
    PERFORM indus_one.admin_attendance_recompose_register_day(v_reg_code, v_date);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'paid_leave_days', v_days,
    'lwp_days', 0,
    'applied_day_marks', jsonb_build_array(
      jsonb_build_object(
        'date', v_date,
        'mark', v_new_mark,
        'paid_amount', v_days,
        'previous_mark', v_mark
      )
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION indus_one.admin_lwp_regularisation_on_approve(
  indus_one.admin_leave_requests
) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6) Approval trigger: branch for lwp_regularisation
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION indus_one.admin_leave_request_status_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = indus_one, public
AS $$
DECLARE
  v_old_effective text;
  v_new_effective text;
  v_split jsonb;
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  NEW.updated_at := now();

  IF NEW.overall_status IS DISTINCT FROM OLD.overall_status THEN
    NEW.status := indus_one.admin_leave_status_from_overall(NEW.overall_status);
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.overall_status IS NOT DISTINCT FROM OLD.overall_status THEN
    NEW.overall_status := CASE upper(NEW.status)
      WHEN 'APPROVED' THEN 'APPROVED'
      WHEN 'REJECTED' THEN 'REJECTED'
      WHEN 'CANCELLED' THEN 'REJECTED'
      ELSE 'PENDING'
    END;
  END IF;

  v_old_effective := coalesce(OLD.overall_status, upper(OLD.status));
  v_new_effective := coalesce(NEW.overall_status, upper(NEW.status));

  IF v_new_effective = 'APPROVED' AND v_old_effective IS DISTINCT FROM 'APPROVED' THEN
    NEW.decided_at := coalesce(NEW.decided_at, now());

    IF coalesce(NEW.request_kind, 'leave') = 'lwp_regularisation' THEN
      BEGIN
        v_split := indus_one.admin_lwp_regularisation_on_approve(NEW);
        NEW.paid_leave_days := (v_split ->> 'paid_leave_days')::numeric;
        NEW.lwp_days := 0;
        NEW.applied_day_marks := coalesce(v_split -> 'applied_day_marks', '[]'::jsonb);
      EXCEPTION WHEN OTHERS THEN
        PERFORM indus_one.leave_workflow_log(
          'lwp_reg.apply_failed',
          NEW.id,
          jsonb_build_object('error', SQLERRM)
        );
        RAISE;
      END;
      BEGIN
        PERFORM indus_one.admin_leave_apply_balance_deduction(NEW);
      EXCEPTION WHEN OTHERS THEN
        PERFORM indus_one.leave_workflow_log(
          'lwp_reg.balance_failed',
          NEW.id,
          jsonb_build_object('error', SQLERRM)
        );
        RAISE;
      END;
    ELSE
      BEGIN
        v_split := indus_one.admin_leave_apply_attendance(NEW);
        NEW.paid_leave_days := (v_split ->> 'paid_leave_days')::numeric;
        NEW.lwp_days := (v_split ->> 'lwp_days')::numeric;
        NEW.applied_day_marks := coalesce(v_split -> 'applied_day_marks', '[]'::jsonb);
      EXCEPTION WHEN OTHERS THEN
        PERFORM indus_one.leave_workflow_log(
          'approval.apply_attendance_failed',
          NEW.id,
          jsonb_build_object('error', SQLERRM)
        );
      END;
      BEGIN
        PERFORM indus_one.admin_leave_apply_balance_deduction(NEW);
      EXCEPTION WHEN OTHERS THEN
        PERFORM indus_one.leave_workflow_log(
          'approval.apply_balance_failed',
          NEW.id,
          jsonb_build_object('error', SQLERRM)
        );
      END;

      IF coalesce(NEW.lwp_days, 0) > 0 THEN
        BEGIN
          PERFORM indus_one.dispatch_leave_partial_lwp_notification(
            NEW.id,
            NEW.paid_leave_days,
            NEW.lwp_days,
            NEW.leave_type_code
          );
        EXCEPTION WHEN OTHERS THEN
          PERFORM indus_one.leave_workflow_log(
            'partial_lwp.notify_failed',
            NEW.id,
            jsonb_build_object('error', SQLERRM)
          );
        END;
      END IF;
    END IF;
  ELSIF v_new_effective IN ('REJECTED', 'CANCELLED')
    AND v_old_effective = 'APPROVED' THEN
    NEW.decided_at := coalesce(NEW.decided_at, now());
    BEGIN
      PERFORM indus_one.admin_leave_revert_attendance(NEW);
    EXCEPTION WHEN OTHERS THEN
      PERFORM indus_one.leave_workflow_log(
        'approval.revert_attendance_failed',
        NEW.id,
        jsonb_build_object('error', SQLERRM)
      );
    END;
    BEGIN
      PERFORM indus_one.admin_leave_restore_balance(NEW);
    EXCEPTION WHEN OTHERS THEN
      PERFORM indus_one.leave_workflow_log(
        'approval.restore_balance_failed',
        NEW.id,
        jsonb_build_object('error', SQLERRM)
      );
    END;
    NEW.paid_leave_days := NULL;
    NEW.lwp_days := 0;
    NEW.applied_day_marks := NULL;
  ELSIF upper(NEW.status) = 'cancelled' AND upper(OLD.status) = 'PENDING' THEN
    NEW.decided_at := coalesce(NEW.decided_at, now());
    NEW.overall_status := 'REJECTED';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
