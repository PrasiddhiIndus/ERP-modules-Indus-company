-- =============================================================================
-- Admin Salary — calendar-day LWP proration + arrear_lines settle path
--
-- Additive only:
--   * month line fields for go-live proration (lwp_days, paid_days, basis, …)
--   * Unpaid/Paid fields so LWP-reg expands to "Arrears of <Component>"
--   * DB helpers + finalize RPC that re-checks cumulative regularised days
--     ≤ deducted LWP (does not trust the JS/frontend figure alone)
--
-- Does NOT change how joiner/exit months are paid (present/working path stays).
-- Does NOT apply Option A to historical rows until Salary Processing re-runs them.
-- DATA SAFETY: new columns nullable/defaulted; existing slips unchanged.
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1) Processed month lines — store what was deducted
-- ---------------------------------------------------------------------------

ALTER TABLE public.admin_salary_month_lines
  ADD COLUMN IF NOT EXISTS lwp_days numeric(8,2),
  ADD COLUMN IF NOT EXISTS paid_days numeric(8,2),
  ADD COLUMN IF NOT EXISTS month_days_calendar integer,
  ADD COLUMN IF NOT EXISTS proration_basis text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_salary_month_lines_proration_basis_chk'
  ) THEN
    ALTER TABLE public.admin_salary_month_lines
      ADD CONSTRAINT admin_salary_month_lines_proration_basis_chk
      CHECK (
        proration_basis IS NULL
        OR proration_basis IN ('working_days', 'calendar_days')
      );
  END IF;
END $$;

COMMENT ON COLUMN public.admin_salary_month_lines.lwp_days IS
  'LWP days deducted in this pay month (active service days only). Null on pre-go-live rows.';
COMMENT ON COLUMN public.admin_salary_month_lines.paid_days IS
  'Days paid after LWP (calendar basis: calendar − lwp; working basis: present_days).';
COMMENT ON COLUMN public.admin_salary_month_lines.month_days_calendar IS
  'Calendar days in the pay month (denominator when proration_basis = calendar_days).';
COMMENT ON COLUMN public.admin_salary_month_lines.proration_basis IS
  'working_days = legacy present/total; calendar_days = Option A calendar − LWP.';

-- ---------------------------------------------------------------------------
-- 2) Unpaid/Paid — LWP-reg arrear expansion (reuse existing table)
-- ---------------------------------------------------------------------------

ALTER TABLE public.admin_salary_unpaid_paid
  ADD COLUMN IF NOT EXISTS settle_via text NOT NULL DEFAULT 'lump',
  ADD COLUMN IF NOT EXISTS lwp_days numeric(8,2),
  ADD COLUMN IF NOT EXISTS original_month text,
  ADD COLUMN IF NOT EXISTS proration_basis text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_salary_unpaid_paid_settle_via_chk'
  ) THEN
    ALTER TABLE public.admin_salary_unpaid_paid
      ADD CONSTRAINT admin_salary_unpaid_paid_settle_via_chk
      CHECK (settle_via IN ('lump', 'arrear_lines'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_salary_unpaid_paid_original_month_chk'
  ) THEN
    ALTER TABLE public.admin_salary_unpaid_paid
      ADD CONSTRAINT admin_salary_unpaid_paid_original_month_chk
      CHECK (original_month IS NULL OR original_month ~ '^\d{4}-\d{2}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_salary_unpaid_paid_proration_basis_chk'
  ) THEN
    ALTER TABLE public.admin_salary_unpaid_paid
      ADD CONSTRAINT admin_salary_unpaid_paid_proration_basis_chk
      CHECK (
        proration_basis IS NULL
        OR proration_basis IN ('working_days', 'calendar_days')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_admin_salary_unpaid_paid_lwp_orig
  ON public.admin_salary_unpaid_paid (employee_master_id, original_month)
  WHERE settle_via = 'arrear_lines' AND original_month IS NOT NULL;

COMMENT ON COLUMN public.admin_salary_unpaid_paid.settle_via IS
  'lump = signed Unpaid/Paid credit; arrear_lines = expand to Arrears of <Component>.';
COMMENT ON COLUMN public.admin_salary_unpaid_paid.lwp_days IS
  'Days being repaid as LWP regularisation arrears.';
COMMENT ON COLUMN public.admin_salary_unpaid_paid.original_month IS
  'YYYY-MM of the salary month that deducted the LWP (rates + divisor source).';
COMMENT ON COLUMN public.admin_salary_unpaid_paid.proration_basis IS
  'Copied from the original month line when known (else resolved at pay time).';

-- ---------------------------------------------------------------------------
-- 3) Helpers — deducted LWP + cumulative regularised days (server-side)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_salary_deducted_lwp_days(
  p_employee_master_id bigint,
  p_original_month text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_month text := left(btrim(coalesce(p_original_month, '')), 7);
  v_lwp numeric;
  v_present numeric;
  v_total numeric;
  v_basis text;
  v_doj date;
  v_dol date;
BEGIN
  IF p_employee_master_id IS NULL OR v_month !~ '^\d{4}-\d{2}$' THEN
    RETURN NULL;
  END IF;

  SELECT
    l.lwp_days,
    l.present_days,
    l.total_days,
    l.proration_basis,
    coalesce(l.date_of_joining, m.date_of_joining),
    m.date_of_leaving
  INTO v_lwp, v_present, v_total, v_basis, v_doj, v_dol
  FROM public.admin_salary_month_lines l
  JOIN public.admin_salary_month_runs r ON r.id = l.run_id
  LEFT JOIN public.admin_ifsp_employee_master m ON m.id = l.employee_master_id
  WHERE l.employee_master_id = p_employee_master_id
    AND r.month_key = v_month
    AND lower(coalesce(r.status, '')) IS DISTINCT FROM 'superseded'
  ORDER BY
    CASE WHEN coalesce(r.is_locked, false) THEN 0 ELSE 1 END,
    CASE WHEN lower(coalesce(r.status, '')) = 'processed' THEN 0 ELSE 1 END,
    r.updated_at DESC NULLS LAST
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Explicit stored LWP (go-live / re-processed lines) wins, including 0.
  IF v_lwp IS NOT NULL THEN
    RETURN greatest(0, round(v_lwp, 2));
  END IF;

  -- Joiner / exit month: working − present mixes inactive days — do not guess.
  IF v_doj IS NOT NULL AND to_char(v_doj, 'YYYY-MM') = v_month THEN
    RETURN NULL;
  END IF;
  IF v_dol IS NOT NULL AND to_char(v_dol, 'YYYY-MM') = v_month THEN
    RETURN NULL;
  END IF;

  -- Legacy full-service month: shortfall = working − present (paid leave / NH count
  -- in present; full LWP and normal WO do not). Self-check of earned ₹ is done in JS;
  -- here we only expose the day ceiling when numbers exist.
  IF v_present IS NULL OR v_total IS NULL OR v_total <= 0 THEN
    RETURN NULL;
  END IF;

  RETURN greatest(0, round(v_total::numeric - v_present::numeric, 2));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_salary_regularised_lwp_days_sum(
  p_employee_master_id bigint,
  p_original_month text,
  p_exclude_unpaid_paid_id uuid DEFAULT NULL
)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT coalesce(sum(coalesce(u.lwp_days, 0)), 0)::numeric
  FROM public.admin_salary_unpaid_paid u
  WHERE u.employee_master_id = p_employee_master_id
    AND u.original_month = left(btrim(coalesce(p_original_month, '')), 7)
    AND u.settle_via = 'arrear_lines'
    AND lower(coalesce(u.status, '')) IS DISTINCT FROM 'cancelled'
    AND (p_exclude_unpaid_paid_id IS NULL OR u.id IS DISTINCT FROM p_exclude_unpaid_paid_id);
$$;

COMMENT ON FUNCTION public.admin_salary_deducted_lwp_days(bigint, text) IS
  'LWP days deducted on the processed salary line for emp + YYYY-MM (null if unknown / unsafe).';
COMMENT ON FUNCTION public.admin_salary_regularised_lwp_days_sum(bigint, text, uuid) IS
  'Sum of LWP-reg arrear_lines days already booked for emp + original month.';

GRANT EXECUTE ON FUNCTION public.admin_salary_deducted_lwp_days(bigint, text)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_salary_regularised_lwp_days_sum(bigint, text, uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4) Finalize RPC — cumulative cap enforced in the database
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_salary_finalize_lwp_reg_arrears(
  p_unpaid_paid_id uuid,
  p_claimed_days numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_row public.admin_salary_unpaid_paid%ROWTYPE;
  v_claimed numeric;
  v_deducted numeric;
  v_already numeric;
  v_remaining numeric;
BEGIN
  IF p_unpaid_paid_id IS NULL THEN
    RAISE EXCEPTION 'unpaid_paid id is required';
  END IF;

  SELECT * INTO v_row
  FROM public.admin_salary_unpaid_paid
  WHERE id = p_unpaid_paid_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unpaid/Paid row not found';
  END IF;

  IF coalesce(v_row.settle_via, 'lump') IS DISTINCT FROM 'arrear_lines' THEN
    RAISE EXCEPTION 'Not an LWP regularisation arrear_lines row';
  END IF;

  IF lower(coalesce(v_row.status, '')) IN ('closed', 'cancelled') THEN
    RAISE EXCEPTION 'This regularisation arrears row is already %', v_row.status;
  END IF;

  IF v_row.original_month IS NULL OR v_row.original_month !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'original_month is missing on the Unpaid/Paid row';
  END IF;

  v_claimed := round(coalesce(p_claimed_days, v_row.lwp_days, 0)::numeric, 2);
  IF v_claimed <= 0 THEN
    RAISE EXCEPTION 'Claimed regularisation days must be greater than zero';
  END IF;

  -- Frontend may send a wrong figure — row.lwp_days is the booked claim; claimed must match.
  IF p_claimed_days IS NOT NULL
     AND round(p_claimed_days::numeric, 2) IS DISTINCT FROM round(coalesce(v_row.lwp_days, 0)::numeric, 2) THEN
    RAISE EXCEPTION
      'Claimed days (%) do not match the booked Unpaid/Paid LWP days (%)',
      round(p_claimed_days::numeric, 2),
      round(coalesce(v_row.lwp_days, 0)::numeric, 2);
  END IF;

  v_deducted := public.admin_salary_deducted_lwp_days(
    v_row.employee_master_id,
    v_row.original_month
  );
  IF v_deducted IS NULL THEN
    RAISE EXCEPTION
      'Cannot finalize: deducted LWP for % is not stored (or cannot be derived safely for a joiner/exit month)',
      v_row.original_month;
  END IF;

  v_already := public.admin_salary_regularised_lwp_days_sum(
    v_row.employee_master_id,
    v_row.original_month,
    v_row.id
  );
  v_remaining := round(greatest(0, v_deducted - v_already), 2);

  IF v_claimed > v_remaining + 0.001 THEN
    RAISE EXCEPTION
      'Cannot finalize: claimed % day(s) but only % LWP day(s) remain of % deducted in % (already regularised %)',
      v_claimed, v_remaining, v_deducted, v_row.original_month, v_already;
  END IF;

  -- Stamp last touch; settlement closure stays with Salary Processing.
  UPDATE public.admin_salary_unpaid_paid
  SET updated_at = now()
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'ok', true,
    'unpaid_paid_id', v_row.id,
    'employee_master_id', v_row.employee_master_id,
    'original_month', v_row.original_month,
    'claimed_days', v_claimed,
    'deducted_lwp_days', v_deducted,
    'already_regularised_days', v_already,
    'remaining_after', round(v_remaining - v_claimed, 2),
    'settle_via', v_row.settle_via,
    'status', v_row.status
  );
END;
$$;

COMMENT ON FUNCTION public.admin_salary_finalize_lwp_reg_arrears(uuid, numeric) IS
  'Server-side guard: cumulative regularised days for original_month ≤ deducted LWP on the salary line.';

GRANT EXECUTE ON FUNCTION public.admin_salary_finalize_lwp_reg_arrears(uuid, numeric)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5) Approve path — write arrear_lines fields + cumulative check before insert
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
  v_emp_id bigint;
  v_monthly numeric := 0;
  v_month_days integer;
  v_day_rate numeric := 0;
  v_amount numeric := 0;
  v_start_month text;
  v_original_month text;
  v_as_of date := (timezone('Asia/Kolkata', now()))::date;
  v_deducted numeric;
  v_already numeric;
  v_remaining numeric;
  v_basis text;
BEGIN
  IF coalesce(p_req.request_kind, 'leave') IS DISTINCT FROM 'lwp_regularisation' THEN
    RAISE EXCEPTION 'Not an LWP regularisation request';
  END IF;
  IF v_date IS NULL THEN
    RAISE EXCEPTION 'Missing regularisation register date';
  END IF;

  SELECT m.id, m.employee_code
  INTO v_emp_id, v_reg_code
  FROM public.admin_ifsp_employee_master m
  WHERE public.emp_codes_match(m.employee_code, v_code)
     OR public.emp_codes_match(m.employee_id::text, v_code)
  ORDER BY CASE WHEN public.emp_codes_match(m.employee_code, v_code) THEN 0 ELSE 1 END
  LIMIT 1;

  v_reg_code := coalesce(v_reg_code, v_code);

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
    v_days := indus_one.lwp_reg_convertible_days(v_mark);
  END IF;

  v_new_mark := indus_one.lwp_reg_rewrite_mark(v_mark, p_req.leave_type_code);
  IF v_new_mark IS NULL OR btrim(v_new_mark) = '' THEN
    RAISE EXCEPTION 'Could not rewrite mark % with type %', v_mark, p_req.leave_type_code;
  END IF;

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
    mark_source = 'lwp_regularisation',
    leave_request_id = p_req.id
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(v_reg_code)
    AND r.register_date = v_date;

  IF NOT FOUND THEN
    INSERT INTO public.admin_attendance_register (
      employee_code, register_date, mark, mark_source, leave_request_id
    ) VALUES (
      v_reg_code, v_date, v_new_mark, 'lwp_regularisation', p_req.id
    );
  END IF;

  IF upper(btrim(coalesce(p_req.leave_type_code, ''))) IN ('C/O', 'CO', 'COMP') THEN
    PERFORM indus_one.comp_off_deduct_for_co_mark(v_reg_code, v_date, NULL);
  END IF;

  BEGIN
    PERFORM indus_one.admin_attendance_recompose_register_day(v_reg_code, v_date);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  UPDATE public.admin_attendance_register r
  SET
    mark_source = 'lwp_regularisation',
    leave_request_id = p_req.id
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(v_reg_code)
    AND r.register_date = v_date
    AND coalesce(lower(btrim(r.mark_source)), '') IS DISTINCT FROM 'lwp_regularisation';

  v_original_month := to_char(date_trunc('month', v_date::timestamp), 'YYYY-MM');
  v_start_month := to_char(
    date_trunc('month', v_as_of::timestamp) + interval '1 month',
    'YYYY-MM'
  );

  -- ---------------------------------------------------------------------------
  -- Salary arrears ledger: settle_via = arrear_lines (component expansion at pay)
  -- Cumulative days ≤ deducted LWP when the original month line is known.
  -- ---------------------------------------------------------------------------
  IF v_emp_id IS NOT NULL AND v_days > 0 THEN
    v_deducted := public.admin_salary_deducted_lwp_days(v_emp_id, v_original_month);
    IF v_deducted IS NOT NULL THEN
      v_already := public.admin_salary_regularised_lwp_days_sum(v_emp_id, v_original_month, NULL);
      v_remaining := round(greatest(0, v_deducted - v_already), 2);
      IF round(v_days, 2) > v_remaining + 0.001 THEN
        RAISE EXCEPTION
          'Cannot book LWP regularisation arrears: % day(s) requested but only % of % deducted LWP remain for %',
          round(v_days, 2), v_remaining, v_deducted, v_original_month;
      END IF;
    END IF;

    SELECT l.proration_basis
    INTO v_basis
    FROM public.admin_salary_month_lines l
    JOIN public.admin_salary_month_runs r ON r.id = l.run_id
    WHERE l.employee_master_id = v_emp_id
      AND r.month_key = v_original_month
      AND lower(coalesce(r.status, '')) IS DISTINCT FROM 'superseded'
    ORDER BY
      CASE WHEN coalesce(r.is_locked, false) THEN 0 ELSE 1 END,
      r.updated_at DESC NULLS LAST
    LIMIT 1;

    -- Provisional ₹ for ledger visibility (component split happens at pay time).
    SELECT coalesce(
      nullif(s.take_home_monthly, 0),
      nullif(s.gross_monthly, 0),
      0
    )
    INTO v_monthly
    FROM public.admin_salary_structures s
    WHERE s.employee_master_id = v_emp_id
    ORDER BY s.wef_date DESC NULLS LAST, s.updated_at DESC NULLS LAST, s.created_at DESC NULLS LAST
    LIMIT 1;

    v_month_days := EXTRACT(
      DAY FROM (date_trunc('month', v_date::timestamp) + interval '1 month - 1 day')
    )::integer;
    IF v_month_days IS NULL OR v_month_days < 1 THEN
      v_month_days := 30;
    END IF;

    v_day_rate := round(coalesce(v_monthly, 0) / v_month_days, 2);
    v_amount := round(v_day_rate * v_days, 2);

    IF NOT EXISTS (
      SELECT 1
      FROM public.admin_salary_unpaid_paid u
      WHERE u.source_leave_request_id = p_req.id
    ) THEN
      INSERT INTO public.admin_salary_unpaid_paid (
        employee_master_id,
        kind,
        amount,
        balance_outstanding,
        monthly_amount,
        months,
        months_remaining,
        start_month,
        end_month,
        status,
        remarks,
        source_leave_request_id,
        settle_via,
        lwp_days,
        original_month,
        proration_basis
      ) VALUES (
        v_emp_id,
        'company_owes',
        greatest(v_amount, 0),
        greatest(v_amount, 0),
        greatest(v_amount, 0),
        1,
        1,
        v_start_month,
        v_start_month,
        'open',
        format(
          'LWP regularisation arrears: %s day(s) on %s → %s. Pays as component arrears in %s (original month %s).',
          trim(to_char(v_days, 'FM999999990.99')),
          v_date::text,
          upper(btrim(coalesce(p_req.leave_type_code, ''))),
          v_start_month,
          v_original_month
        ),
        p_req.id,
        'arrear_lines',
        round(v_days, 2),
        v_original_month,
        v_basis
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'paid_leave_days', v_days,
    'lwp_days', 0,
    'salary_arrears_amount', v_amount,
    'salary_arrears_month', v_start_month,
    'original_month', v_original_month,
    'settle_via', 'arrear_lines',
    'applied_day_marks', jsonb_build_array(
      jsonb_build_object(
        'date', v_date,
        'mark', v_new_mark,
        'mark_source', 'lwp_regularisation',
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

COMMENT ON FUNCTION indus_one.admin_lwp_regularisation_on_approve(indus_one.admin_leave_requests) IS
  'Convert register LWP → paid leave (mark_source=lwp_regularisation) and book next-month arrear_lines Unpaid/Paid with cumulative LWP cap.';

COMMIT;
