-- Read-only checks after the Nov/Dec 2026 contract backfill.
-- Expected:
--   0 October 2026 contract accrual rows
--   5 November joiners have Nov+Dec CL/SL
--   4 December joiners have Dec CL/SL only
--   remaining 45 Active Contract employees have Nov+Dec CL/SL
--   used_cl / used_sl unchanged versus the preflight snapshot
--   no duplicate employee/type/month rows

-- October 2026 contract credits must stay absent.
SELECT count(*) AS october_2026_contract_accrual_rows
FROM indus_one.probation_leave_monthly_accruals a
JOIN public.admin_ifsp_employee_master m
  ON upper(btrim(m.employee_code)) = a.employee_code
WHERE a.accrual_month = DATE '2026-10-01'
  AND indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract';

-- Missing required Nov/Dec credits (should return 0 rows).
WITH emp AS (
  SELECT
    upper(btrim(m.employee_code)) AS employee_code,
    GREATEST(
      DATE '2026-11-01',
      coalesce(date_trunc('month', m.date_of_joining)::date, DATE '2026-11-01')
    ) AS start_month
  FROM public.admin_ifsp_employee_master m
  WHERE coalesce(m.status, '') = 'Active'
    AND btrim(coalesce(m.employee_code, '')) <> ''
    AND indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract'
),
needed AS (
  SELECT e.employee_code, gs.accrual_month::date AS accrual_month, lt.leave_type
  FROM emp e
  CROSS JOIN LATERAL generate_series(e.start_month, DATE '2026-12-01', interval '1 month') AS gs(accrual_month)
  CROSS JOIN (VALUES ('CL'::text), ('SL'::text)) AS lt(leave_type)
)
SELECT n.*
FROM needed n
LEFT JOIN indus_one.probation_leave_monthly_accruals a
  ON a.employee_code = n.employee_code
 AND a.leave_type = n.leave_type
 AND a.accrual_month = n.accrual_month
WHERE a.id IS NULL
ORDER BY 1, 2, 3;

SELECT employee_code, leave_type, accrual_month, count(*) AS n
FROM indus_one.probation_leave_monthly_accruals
GROUP BY 1, 2, 3
HAVING count(*) > 1;

SELECT count(*) AS unposted_rows
FROM indus_one.probation_leave_monthly_accruals
WHERE NOT posted_to_balance;
