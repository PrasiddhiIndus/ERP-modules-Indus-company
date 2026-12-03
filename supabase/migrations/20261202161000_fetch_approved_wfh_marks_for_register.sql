-- =============================================================================
-- Read-only RPC: approved WFH ledger rows for ERP Daily Attendance Register.
--
-- Indus One portion engine keeps half-day WFH alone ledger-only (no register mark
-- until punch/leave recomposes P/WFH or WFH/{TYPE}). ERP needs this RPC because
-- indus_one.wfh_attendance_marks is RLS-locked (no SELECT for authenticated).
-- Does not change apply/approve/recompose behaviour.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fetch_approved_wfh_marks_for_register(
  p_from date,
  p_to date
)
RETURNS TABLE (
  employee_code text,
  register_date date,
  portion numeric,
  wfh_request_id uuid,
  applied_mark text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
  SELECT
    m.employee_code,
    m.register_date,
    coalesce(m.portion, 1)::numeric AS portion,
    m.wfh_request_id,
    m.applied_mark
  FROM indus_one.wfh_attendance_marks m
  JOIN indus_one.wfh_requests w
    ON w.id = m.wfh_request_id
  WHERE p_from IS NOT NULL
    AND p_to IS NOT NULL
    AND m.register_date >= p_from
    AND m.register_date <= p_to
    AND coalesce(m.reverted, false) = false
    AND lower(btrim(coalesce(w.status, ''))) = 'approved'
  ORDER BY m.employee_code, m.register_date, m.created_at DESC;
$$;

COMMENT ON FUNCTION public.fetch_approved_wfh_marks_for_register(date, date) IS
  'Approved WFH attendance ledger rows (portion + request id) for ERP register overlay.';

GRANT EXECUTE ON FUNCTION public.fetch_approved_wfh_marks_for_register(date, date)
  TO authenticated, service_role;

COMMIT;
