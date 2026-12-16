-- Read-only checks after the 15th-day correction.
-- Expected:
--   A-00012, FTC-70, FTC-71 November CL/SL amount = 0.5
--   those three employees keep December amount = 1
--   A-00010 and A-00011 keep November and December amount = 1
--   December joiners keep December amount = 1
--   0 October 2026 contract accrual rows
--   used_cl / used_sl unchanged
--   no duplicate employee/type/month rows

SELECT
  a.employee_code,
  a.leave_type,
  a.accrual_month,
  a.amount
FROM indus_one.probation_leave_monthly_accruals a
WHERE a.employee_code IN (
  'A-00010', 'A-00011', 'A-00012', 'FTC-70', 'FTC-71',
  'A-00013', 'A-00014', 'FTC-72', 'FTC-73'
)
ORDER BY a.employee_code, a.accrual_month, a.leave_type;

SELECT count(*) AS october_2026_contract_accrual_rows
FROM indus_one.probation_leave_monthly_accruals a
JOIN public.admin_ifsp_employee_master m
  ON upper(btrim(m.employee_code)) = a.employee_code
WHERE a.accrual_month = DATE '2026-10-01'
  AND indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract';

SELECT employee_code, leave_type, accrual_month, count(*) AS n
FROM indus_one.probation_leave_monthly_accruals
GROUP BY 1, 2, 3
HAVING count(*) > 1;

SELECT
  employee_code,
  opening_cl,
  opening_sl,
  used_cl,
  used_sl,
  unused_cl,
  unused_sl
FROM indus_one.employee_leave_balances_yearly
WHERE year = 2026
  AND employee_code IN ('A-00012', 'FTC-70', 'FTC-71')
ORDER BY employee_code;
