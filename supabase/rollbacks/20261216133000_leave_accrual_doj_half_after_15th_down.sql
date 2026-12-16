-- Rollback the 15th-day joining-month rule.
-- Restores +1 CL/+1 SL for every eligible month, including the joining month.
-- Does not reverse posted 0.5 corrections. Use the correction rollback SQL
-- if those ledger/opening adjustments must be restored.

CREATE OR REPLACE FUNCTION indus_one.compute_leave_entitlements(
  p_employment_type text,
  p_date_of_joining date,
  p_confirmation_date date,
  p_year int
)
RETURNS TABLE (
  pl_entitlement numeric,
  cl_entitlement numeric,
  sl_entitlement numeric,
  sbel_entitlement numeric,
  spla_entitlement numeric,
  splb_entitlement numeric,
  splm_entitlement numeric,
  paternity_entitlement numeric,
  probation_months int,
  annual_months int
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_type text := indus_one.normalize_employment_type_for_leave(p_employment_type);
  v_doj_month int := 1;
  v_conf_month int;
  v_probation_months int := 0;
  v_annual_months int := 0;
  v_annual_factor numeric := 0;

  c_pl constant numeric := 18;
  c_cl constant numeric := 8;
  c_sl constant numeric := 8;
  c_sbel constant numeric := 2;
  c_spla constant numeric := 0.5;
  c_splb constant numeric := 0.5;
  c_splm constant numeric := 3;
  c_paternity constant numeric := 3;
  c_prob_cl constant numeric := 1;
  c_prob_sl constant numeric := 1;
BEGIN
  IF p_date_of_joining IS NOT NULL
     AND EXTRACT(YEAR FROM p_date_of_joining)::int = p_year THEN
    v_doj_month := EXTRACT(MONTH FROM p_date_of_joining)::int;
  END IF;

  pl_entitlement := 0;
  cl_entitlement := 0;
  sl_entitlement := 0;
  sbel_entitlement := 0;
  spla_entitlement := 0;
  splb_entitlement := 0;
  splm_entitlement := 0;
  paternity_entitlement := 0;
  probation_months := 0;
  annual_months := 0;

  IF indus_one.is_monthly_leave_accrual_employment_type(v_type) THEN
    v_probation_months := indus_one.count_calendar_months_in_year(p_year, v_doj_month, 12);
    probation_months := v_probation_months;
    cl_entitlement := round(v_probation_months * c_prob_cl, 2);
    sl_entitlement := round(v_probation_months * c_prob_sl, 2);
    RETURN NEXT;
    RETURN;
  END IF;

  IF NOT indus_one.is_annual_leave_employment_type(v_type) THEN
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_confirmation_date IS NOT NULL
     AND EXTRACT(YEAR FROM p_confirmation_date)::int = p_year THEN
    v_conf_month := EXTRACT(MONTH FROM p_confirmation_date)::int;
    v_probation_months := indus_one.count_calendar_months_in_year(
      p_year,
      v_doj_month,
      GREATEST(v_conf_month - 1, 0)
    );
    v_annual_months := indus_one.count_calendar_months_in_year(p_year, v_conf_month, 12);
    probation_months := v_probation_months;
    annual_months := v_annual_months;
    v_annual_factor := v_annual_months::numeric / 12.0;

    cl_entitlement := round((v_probation_months * c_prob_cl) + (c_cl * v_annual_factor), 2);
    sl_entitlement := round((v_probation_months * c_prob_sl) + (c_sl * v_annual_factor), 2);
    pl_entitlement := round(c_pl * v_annual_factor, 2);
    sbel_entitlement := round(c_sbel * v_annual_factor, 2);
    spla_entitlement := round(c_spla * v_annual_factor, 2);
    splb_entitlement := round(c_splb * v_annual_factor, 2);
    splm_entitlement := round(c_splm * v_annual_factor, 2);
    paternity_entitlement := round(c_paternity * v_annual_factor, 2);
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_date_of_joining IS NOT NULL
     AND EXTRACT(YEAR FROM p_date_of_joining)::int = p_year THEN
    v_annual_months := indus_one.count_calendar_months_in_year(p_year, v_doj_month, 12);
  ELSE
    v_annual_months := 12;
  END IF;

  annual_months := v_annual_months;
  v_annual_factor := v_annual_months::numeric / 12.0;

  pl_entitlement := round(c_pl * v_annual_factor, 2);
  cl_entitlement := round(c_cl * v_annual_factor, 2);
  sl_entitlement := round(c_sl * v_annual_factor, 2);
  sbel_entitlement := round(c_sbel * v_annual_factor, 2);
  spla_entitlement := round(c_spla * v_annual_factor, 2);
  splb_entitlement := round(c_splb * v_annual_factor, 2);
  splm_entitlement := round(c_splm * v_annual_factor, 2);
  paternity_entitlement := round(c_paternity * v_annual_factor, 2);

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION indus_one.run_probation_leave_month_start_accrual(
  p_as_of date DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, indus_one
AS $$
DECLARE
  v_as_of date := coalesce(p_as_of, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  v_end_month date := date_trunc('month', v_as_of)::date;
  v_month date;
  v_cutoff date;
  v_contract_start constant date := DATE '2026-11-01';
  v_loop_start date;
  v_inserted int := 0;
  v_n int := 0;
BEGIN
  SELECT s.first_eligible_month
  INTO v_cutoff
  FROM indus_one.probation_leave_accrual_settings s
  WHERE s.id = 1;

  IF v_cutoff IS NULL THEN
    PERFORM indus_one.post_probation_leave_accruals_to_balance();
    RETURN 0;
  END IF;

  v_loop_start := LEAST(v_cutoff, v_contract_start);
  IF v_end_month < v_loop_start THEN
    PERFORM indus_one.post_probation_leave_accruals_to_balance();
    RETURN 0;
  END IF;

  v_month := v_loop_start;
  WHILE v_month <= v_end_month LOOP
    INSERT INTO indus_one.probation_leave_monthly_accruals (
      employee_code, leave_type, accrual_month, amount, employment_type_snapshot
    )
    SELECT
      upper(btrim(m.employee_code)),
      lt.leave_type,
      v_month,
      1,
      m.employment_type
    FROM public.admin_ifsp_employee_master m
    CROSS JOIN (VALUES ('CL'::text), ('SL'::text)) AS lt(leave_type)
    WHERE coalesce(m.status, '') = 'Active'
      AND btrim(coalesce(m.employee_code, '')) <> ''
      AND indus_one.is_monthly_leave_accrual_employment_type(m.employment_type)
      AND (
        m.date_of_joining IS NULL
        OR date_trunc('month', m.date_of_joining)::date <= v_month
      )
      AND (
        (
          indus_one.is_probation_employment_type(m.employment_type)
          AND v_month >= v_cutoff
        )
        OR (
          indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract'
          AND v_month >= v_contract_start
        )
      )
    ON CONFLICT (employee_code, leave_type, accrual_month) DO NOTHING;

    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_inserted := v_inserted + v_n;
    v_month := (v_month + interval '1 month')::date;
  END LOOP;

  PERFORM indus_one.post_probation_leave_accruals_to_balance();
  RETURN v_inserted;
END;
$$;

DROP FUNCTION IF EXISTS indus_one.monthly_leave_accrual_amount(date, date);

NOTIFY pgrst, 'reload schema';
