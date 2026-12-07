-- =============================================================================
-- LWP regularisation → salary arrears + distinct register mark_source
--
-- Govt-style flow:
--   LWP in month M shortens M's paid days (salary for M already short).
--   When L1 approves convert-LWP in Indus One, register mark becomes paid leave
--   with mark_source = lwp_regularisation (UI colour), and Admin Salary gets a
--   company-owes Unpaid/Paid credit for those days in the NEXT calendar month
--   (e.g. Nov LWP → Dec short → approve in Dec → Jan salary +days).
-- =============================================================================

BEGIN;

-- Track which leave request created the arrears (idempotent).
ALTER TABLE public.admin_salary_unpaid_paid
  ADD COLUMN IF NOT EXISTS source_leave_request_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS admin_salary_unpaid_paid_lwp_reg_uniq
  ON public.admin_salary_unpaid_paid (source_leave_request_id)
  WHERE source_leave_request_id IS NOT NULL;

COMMENT ON COLUMN public.admin_salary_unpaid_paid.source_leave_request_id IS
  'When set, this Unpaid/Paid row is the salary arrears for an approved LWP regularisation.';

-- ---------------------------------------------------------------------------
-- Approve: rewrite register with mark_source=lwp_regularisation + salary credit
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
  v_as_of date := (timezone('Asia/Kolkata', now()))::date;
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

  -- Distinct source so Daily Attendance Register can colour regularised days.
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

  -- Keep mark_source after recompose if it wiped it back to leave/blank.
  UPDATE public.admin_attendance_register r
  SET
    mark_source = 'lwp_regularisation',
    leave_request_id = p_req.id
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(v_reg_code)
    AND r.register_date = v_date
    AND coalesce(lower(btrim(r.mark_source)), '') IS DISTINCT FROM 'lwp_regularisation';

  -- ---------------------------------------------------------------------------
  -- Salary arrears: company owes employee for regularised days → NEXT month
  -- Day rate = latest structure take-home (else gross) ÷ calendar days in LWP month
  -- ---------------------------------------------------------------------------
  IF v_emp_id IS NOT NULL AND v_days > 0 THEN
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

    -- Hit the calendar month after approval (Asia/Kolkata).
    v_start_month := to_char(
      date_trunc('month', v_as_of::timestamp) + interval '1 month',
      'YYYY-MM'
    );

    IF v_amount > 0 AND NOT EXISTS (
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
        source_leave_request_id
      ) VALUES (
        v_emp_id,
        'company_owes',
        v_amount,
        v_amount,
        v_amount,
        1,
        1,
        v_start_month,
        v_start_month,
        'open',
        format(
          'LWP regularisation arrears: %s day(s) on %s → %s (day rate %s). Pays in %s salary.',
          trim(to_char(v_days, 'FM999999990.99')),
          v_date::text,
          upper(btrim(coalesce(p_req.leave_type_code, ''))),
          trim(to_char(v_day_rate, 'FM999999990.99')),
          v_start_month
        ),
        p_req.id
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'paid_leave_days', v_days,
    'lwp_days', 0,
    'salary_arrears_amount', v_amount,
    'salary_arrears_month', v_start_month,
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
  'Convert register LWP → paid leave (mark_source=lwp_regularisation) and create next-month salary arrears.';

COMMIT;
