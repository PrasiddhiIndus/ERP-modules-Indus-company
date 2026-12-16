-- REVIEW ONLY. Restores the three corrected November 2026 joining-month
-- contract credits from 0.5 back to 1 and adds 0.5 back to opening CL/SL.
-- Does not change used_* or leave history.

BEGIN;

DROP TABLE IF EXISTS tmp_doj_half_restore;
CREATE TEMP TABLE tmp_doj_half_restore AS
SELECT
  a.id,
  a.employee_code,
  a.leave_type,
  extract(year FROM a.accrual_month)::int AS yr
FROM indus_one.probation_leave_monthly_accruals a
JOIN public.admin_ifsp_employee_master m
  ON upper(btrim(m.employee_code)) = a.employee_code
WHERE a.amount = 0.5
  AND a.posted_to_balance
  AND a.employment_type_snapshot = 'contract'
  AND a.created_at >= TIMESTAMPTZ '2026-12-16 06:47:45+00'
  AND a.created_at <  TIMESTAMPTZ '2026-12-16 06:47:46+00'
  AND a.accrual_month = DATE '2026-11-01'
  AND m.date_of_joining IS NOT NULL
  AND date_trunc('month', m.date_of_joining)::date = a.accrual_month
  AND EXTRACT(DAY FROM m.date_of_joining)::int > 15;

UPDATE indus_one.probation_leave_monthly_accruals a
SET amount = 1
FROM tmp_doj_half_restore r
WHERE a.id = r.id
  AND a.amount = 0.5;

UPDATE indus_one.employee_leave_balances_yearly b
SET
  opening_cl = coalesce(b.opening_cl, 0) + coalesce(x.cl_delta, 0),
  opening_sl = coalesce(b.opening_sl, 0) + coalesce(x.sl_delta, 0),
  unused_cl = GREATEST(
    0,
    coalesce(b.opening_cl, 0) + coalesce(x.cl_delta, 0) - coalesce(b.used_cl, 0)
  ),
  unused_sl = GREATEST(
    0,
    coalesce(b.opening_sl, 0) + coalesce(x.sl_delta, 0) - coalesce(b.used_sl, 0)
  ),
  processed_at = now()
FROM (
  SELECT
    employee_code,
    yr,
    sum(CASE WHEN leave_type = 'CL' THEN 0.5 ELSE 0 END) AS cl_delta,
    sum(CASE WHEN leave_type = 'SL' THEN 0.5 ELSE 0 END) AS sl_delta
  FROM tmp_doj_half_restore
  GROUP BY employee_code, yr
) x
WHERE b.year = x.yr
  AND public.norm_emp_code(b.employee_code) = public.norm_emp_code(x.employee_code);

DROP TABLE IF EXISTS tmp_doj_half_restore;

COMMIT;
