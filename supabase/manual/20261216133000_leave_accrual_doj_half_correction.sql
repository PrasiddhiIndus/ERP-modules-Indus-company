-- REVIEW / MANUAL PRODUCTION EXECUTION ONLY.
-- Run after:
--   supabase/migrations/20261216133000_leave_accrual_doj_half_after_15th.sql
--
-- Corrects only migration-generated November 2026 joining-month credits.
-- Production contract backfill rows were created at 2026-12-16 06:47:45+00
-- with employment_type_snapshot = 'contract' and amount = 1.
--
-- Employees whose joining-month credit must become 0.5:
--   A-00012  DOJ 2026-11-27
--   FTC-70   DOJ 2026-11-16
--   FTC-71   DOJ 2026-11-18
--
-- Leaves unchanged:
--   October 2026 rows
--   December 2026 credits
--   November/December credits for joiners on or before the 15th
--   Probation credits created before the contract backfill
--   used_*, leave requests, and transaction history
--   opening balances except the 0.5 already posted by those specific ledger rows
--
-- Preview first:
--   supabase/manual/20261216133000_leave_accrual_doj_half_audit.sql

BEGIN;

DROP TABLE IF EXISTS tmp_doj_half_correction;
CREATE TEMP TABLE tmp_doj_half_correction AS
SELECT
  a.id,
  a.employee_code,
  a.leave_type,
  a.accrual_month,
  a.amount AS old_amount,
  extract(year FROM a.accrual_month)::int AS yr
FROM indus_one.probation_leave_monthly_accruals a
JOIN public.admin_ifsp_employee_master m
  ON upper(btrim(m.employee_code)) = a.employee_code
WHERE a.amount = 1
  AND a.posted_to_balance
  AND a.employment_type_snapshot = 'contract'
  AND a.created_at >= TIMESTAMPTZ '2026-12-16 06:47:45+00'
  AND a.created_at <  TIMESTAMPTZ '2026-12-16 06:47:46+00'
  AND a.accrual_month = DATE '2026-11-01'
  AND coalesce(m.status, '') = 'Active'
  AND indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract'
  AND m.date_of_joining IS NOT NULL
  AND date_trunc('month', m.date_of_joining)::date = a.accrual_month
  AND EXTRACT(DAY FROM m.date_of_joining)::int > 15;

UPDATE indus_one.probation_leave_monthly_accruals a
SET amount = 0.5
FROM tmp_doj_half_correction c
WHERE a.id = c.id
  AND a.amount = 1;

UPDATE indus_one.employee_leave_balances_yearly b
SET
  opening_cl = coalesce(b.opening_cl, 0) - coalesce(x.cl_delta, 0),
  opening_sl = coalesce(b.opening_sl, 0) - coalesce(x.sl_delta, 0),
  unused_cl = GREATEST(
    0,
    coalesce(b.opening_cl, 0) - coalesce(x.cl_delta, 0) - coalesce(b.used_cl, 0)
  ),
  unused_sl = GREATEST(
    0,
    coalesce(b.opening_sl, 0) - coalesce(x.sl_delta, 0) - coalesce(b.used_sl, 0)
  ),
  processed_at = now()
FROM (
  SELECT
    employee_code,
    yr,
    sum(CASE WHEN leave_type = 'CL' THEN 0.5 ELSE 0 END) AS cl_delta,
    sum(CASE WHEN leave_type = 'SL' THEN 0.5 ELSE 0 END) AS sl_delta
  FROM tmp_doj_half_correction
  GROUP BY employee_code, yr
) x
WHERE b.year = x.yr
  AND public.norm_emp_code(b.employee_code) = public.norm_emp_code(x.employee_code);

SELECT
  employee_code,
  leave_type,
  accrual_month,
  old_amount,
  0.5 AS new_amount
FROM tmp_doj_half_correction
ORDER BY employee_code, leave_type;

DROP TABLE IF EXISTS tmp_doj_half_correction;

COMMIT;

-- After commit, run:
--   supabase/manual/20261216133000_leave_accrual_doj_half_postcheck.sql
