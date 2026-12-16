-- Read-only audit: Active Contract employees missing the required Nov/Dec 2026 credits.
-- Does not insert, update, or post balances.
-- October 2026 is excluded. Contract credits start November 2026.
-- November joiners need Nov+Dec; December joiners need Dec only.

WITH emp AS (
  SELECT
    upper(btrim(m.employee_code)) AS employee_code,
    m.full_name,
    m.department,
    m.employment_type,
    m.date_of_joining,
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
  SELECT
    e.*,
    gs.accrual_month::date AS accrual_month,
    lt.leave_type
  FROM emp e
  CROSS JOIN LATERAL generate_series(e.start_month, DATE '2026-12-01', interval '1 month') AS gs(accrual_month)
  CROSS JOIN (VALUES ('CL'::text), ('SL'::text)) AS lt(leave_type)
  WHERE e.start_month <= DATE '2026-12-01'
)
SELECT
  n.employee_code,
  n.full_name,
  n.department,
  n.employment_type,
  n.date_of_joining,
  n.accrual_month,
  n.leave_type
FROM needed n
LEFT JOIN indus_one.probation_leave_monthly_accruals a
  ON a.employee_code = n.employee_code
 AND a.leave_type = n.leave_type
 AND a.accrual_month = n.accrual_month
WHERE a.id IS NULL
ORDER BY n.employee_code, n.accrual_month, n.leave_type;
