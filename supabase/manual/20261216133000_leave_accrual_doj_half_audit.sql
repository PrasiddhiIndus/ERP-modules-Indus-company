-- Read-only audit for the 15th-day joining-month rule.
-- Does not insert, update, or post balances.

-- Migration-generated November 2026 contract joining-month rows that still
-- have amount = 1 even though DOJ is after the 15th.
SELECT
  upper(btrim(m.employee_code)) AS employee_code,
  m.full_name,
  m.date_of_joining,
  a.leave_type,
  a.accrual_month,
  a.amount,
  a.created_at,
  indus_one.monthly_leave_accrual_amount(m.date_of_joining, a.accrual_month) AS expected_amount
FROM indus_one.probation_leave_monthly_accruals a
JOIN public.admin_ifsp_employee_master m
  ON upper(btrim(m.employee_code)) = a.employee_code
WHERE a.employment_type_snapshot = 'contract'
  AND a.created_at >= TIMESTAMPTZ '2026-12-16 06:47:45+00'
  AND a.created_at <  TIMESTAMPTZ '2026-12-16 06:47:46+00'
  AND a.accrual_month = DATE '2026-11-01'
  AND m.date_of_joining IS NOT NULL
  AND date_trunc('month', m.date_of_joining)::date = a.accrual_month
  AND EXTRACT(DAY FROM m.date_of_joining)::int > 15
  AND a.amount IS DISTINCT FROM 0.5
ORDER BY 1, 4;

-- Current Nov/Dec credits for the 5 November and 4 December contract joiners.
SELECT
  upper(btrim(m.employee_code)) AS employee_code,
  m.full_name,
  m.date_of_joining,
  a.leave_type,
  a.accrual_month,
  a.amount,
  b.opening_cl,
  b.opening_sl,
  b.used_cl,
  b.used_sl
FROM public.admin_ifsp_employee_master m
LEFT JOIN indus_one.probation_leave_monthly_accruals a
  ON a.employee_code = upper(btrim(m.employee_code))
 AND a.accrual_month IN (DATE '2026-11-01', DATE '2026-12-01')
LEFT JOIN indus_one.employee_leave_balances_yearly b
  ON upper(btrim(b.employee_code)) = upper(btrim(m.employee_code))
 AND b.year = 2026
WHERE upper(btrim(m.employee_code)) IN (
  'A-00010', 'A-00011', 'A-00012', 'FTC-70', 'FTC-71',
  'A-00013', 'A-00014', 'FTC-72', 'FTC-73'
)
ORDER BY 1, a.accrual_month, a.leave_type;
