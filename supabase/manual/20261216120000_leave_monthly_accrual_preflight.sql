-- Read-only snapshot before backfill. Save the result and compare after posting.
-- Does not insert, update, or post balances.

SELECT
  upper(btrim(m.employee_code)) AS employee_code,
  m.full_name,
  m.employment_type,
  m.date_of_joining,
  m.status,
  b.opening_cl,
  b.opening_sl,
  b.used_cl,
  b.used_sl,
  b.unused_cl,
  b.unused_sl,
  b.cl_entitlement,
  b.sl_entitlement,
  b.pl_entitlement
FROM public.admin_ifsp_employee_master m
LEFT JOIN indus_one.employee_leave_balances_yearly b
  ON upper(btrim(b.employee_code)) = upper(btrim(m.employee_code))
 AND b.year = 2026
WHERE coalesce(m.status, '') = 'Active'
  AND btrim(coalesce(m.employee_code, '')) <> ''
ORDER BY 1;

SELECT
  accrual_month,
  count(*) AS accrual_rows,
  count(*) FILTER (WHERE posted_to_balance) AS posted_rows
FROM indus_one.probation_leave_monthly_accruals
WHERE accrual_month IN (DATE '2026-10-01', DATE '2026-11-01', DATE '2026-12-01')
GROUP BY accrual_month
ORDER BY accrual_month;
