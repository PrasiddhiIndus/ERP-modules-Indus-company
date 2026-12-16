-- REVIEW / MANUAL PRODUCTION EXECUTION ONLY.
-- Run after:
--   supabase/migrations/20261216120000_leave_monthly_accrual_probation_and_contract.sql
--   supabase/migrations/20261216133000_leave_accrual_doj_half_after_15th.sql
--
-- Production already received the 16 Dec 2026 contract backfill at amount = 1.
-- If those rows exist, do not re-insert them. Use the correction SQL instead:
--   supabase/manual/20261216133000_leave_accrual_doj_half_correction.sql
--
-- This backfill is only for environments that still lack the Nov/Dec 2026
-- contract credits. October 2026 is not credited.
-- Joining after the 15th credits 0.5 for the joining month.

BEGIN;

INSERT INTO indus_one.probation_leave_monthly_accruals (
  employee_code, leave_type, accrual_month, amount, employment_type_snapshot
)
SELECT
  upper(btrim(m.employee_code)),
  lt.leave_type,
  gs.accrual_month::date,
  indus_one.monthly_leave_accrual_amount(m.date_of_joining, gs.accrual_month::date),
  m.employment_type
FROM public.admin_ifsp_employee_master m
CROSS JOIN (VALUES ('CL'::text), ('SL'::text)) AS lt(leave_type)
CROSS JOIN generate_series(DATE '2026-11-01', DATE '2026-12-01', interval '1 month') AS gs(accrual_month)
WHERE coalesce(m.status, '') = 'Active'
  AND btrim(coalesce(m.employee_code, '')) <> ''
  AND indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract'
  AND (
    m.date_of_joining IS NULL
    OR date_trunc('month', m.date_of_joining)::date <= gs.accrual_month::date
  )
ON CONFLICT (employee_code, leave_type, accrual_month) DO NOTHING;

SELECT indus_one.post_probation_leave_accruals_to_balance() AS newly_posted_accrual_rows;

COMMIT;
