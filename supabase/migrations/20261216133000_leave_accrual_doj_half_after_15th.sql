-- Joining-month CL/SL proration for Active Probation and Active Contract.
--
-- Joining on or before the 15th: 1 CL + 1 SL for the joining month.
-- Joining after the 15th: 0.5 CL + 0.5 SL for the joining month.
-- Every later month: 1 CL + 1 SL.
-- Blank DOJ stays a full-month credit.
--
-- Eligibility unchanged: status exactly Active, non-blank employee code,
-- no department filter, Contract / Probation (including probahtion).
-- Contract credits still start November 2026. October 2026 is unchanged.
--
-- This migration updates functions only. Correct already-posted November 2026
-- joining-month credits with:
--   supabase/manual/20261216133000_leave_accrual_doj_half_correction.sql
--
-- Review only. Do not run ad-hoc against production outside the normal process.

CREATE OR REPLACE FUNCTION indus_one.monthly_leave_accrual_amount(
  p_date_of_joining date,
  p_accrual_month date
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_date_of_joining IS NULL THEN 1::numeric
    WHEN date_trunc('month', p_date_of_joining)::date
         IS DISTINCT FROM date_trunc('month', p_accrual_month)::date THEN 1::numeric
    WHEN EXTRACT(DAY FROM p_date_of_joining)::int <= 15 THEN 1::numeric
    ELSE 0.5::numeric
  END;
$$;

COMMENT ON FUNCTION indus_one.monthly_leave_accrual_amount(date, date) IS
  'Joining month after the 15th credits 0.5 CL/SL; otherwise 1.';

REVOKE ALL ON FUNCTION indus_one.monthly_leave_accrual_amount(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION indus_one.monthly_leave_accrual_amount(date, date)
  TO authenticated, service_role;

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
  v_join_amount numeric := 1;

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
    v_join_amount := indus_one.monthly_leave_accrual_amount(
      p_date_of_joining,
      make_date(p_year, v_doj_month, 1)
    );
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
    cl_entitlement := round(
      GREATEST(v_probation_months - 1, 0) * c_prob_cl
        + CASE WHEN v_probation_months > 0 THEN v_join_amount * c_prob_cl ELSE 0 END,
      2
    );
    sl_entitlement := round(
      GREATEST(v_probation_months - 1, 0) * c_prob_sl
        + CASE WHEN v_probation_months > 0 THEN v_join_amount * c_prob_sl ELSE 0 END,
      2
    );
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

    cl_entitlement := round(
      GREATEST(v_probation_months - 1, 0) * c_prob_cl
        + CASE WHEN v_probation_months > 0 THEN v_join_amount * c_prob_cl ELSE 0 END
        + (c_cl * v_annual_factor),
      2
    );
    sl_entitlement := round(
      GREATEST(v_probation_months - 1, 0) * c_prob_sl
        + CASE WHEN v_probation_months > 0 THEN v_join_amount * c_prob_sl ELSE 0 END
        + (c_sl * v_annual_factor),
      2
    );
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
      indus_one.monthly_leave_accrual_amount(m.date_of_joining, v_month),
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

COMMENT ON FUNCTION indus_one.run_probation_leave_month_start_accrual(date) IS
  'Idempotent monthly CL/SL for Active Probation and Active Contract. Joining after the 15th credits 0.5 for the joining month; later months credit 1. Contract credits start 2026-11-01.';

GRANT EXECUTE ON FUNCTION indus_one.run_probation_leave_month_start_accrual(date)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
