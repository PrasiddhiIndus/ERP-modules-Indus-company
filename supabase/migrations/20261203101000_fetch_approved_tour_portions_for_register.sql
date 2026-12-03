-- =============================================================================
-- Read-only RPC: approved Tour ledger portions for ERP Daily Attendance Register.
--
-- Indus One half-day tour alone stays ledger-only (register mark NULL until
-- punch/leave/WFH recomposes P/P(OD), P(OD)/{TYPE}, or P(OD)/WFH).
-- Does not change apply/approve/recompose behaviour.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fetch_approved_tour_portions_for_register(
  p_from date,
  p_to date
)
RETURNS TABLE (
  employee_code text,
  register_date date,
  portion numeric,
  tour_request_id uuid,
  applied_mark text,
  location text,
  reason text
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
    m.tour_request_id,
    m.applied_mark,
    public.tour_register_location_text(
      coalesce(ar.location, tr.location),
      tr.destination
    ) AS location,
    public.tour_register_reason_text(
      coalesce(ar.reason, tr.reason),
      tr.purpose,
      coalesce(ar.remarks, tr.remarks)
    ) AS reason
  FROM indus_one.admin_tour_attendance_marks m
  LEFT JOIN indus_one.admin_tour_requests ar ON ar.id = m.tour_request_id
  LEFT JOIN indus_one.tour_requests tr ON tr.id = m.tour_request_id
  WHERE p_from IS NOT NULL
    AND p_to IS NOT NULL
    AND m.register_date >= p_from
    AND m.register_date <= p_to
    AND coalesce(m.reverted, false) = false
    AND (
      lower(btrim(coalesce(ar.status, ''))) = 'approved'
      OR lower(btrim(coalesce(tr.status, ''))) = 'approved'
    )
  ORDER BY m.employee_code, m.register_date, m.created_at DESC;
$$;

COMMENT ON FUNCTION public.fetch_approved_tour_portions_for_register(date, date) IS
  'Approved tour attendance ledger rows (portion + request id) for ERP register overlay.';

GRANT EXECUTE ON FUNCTION public.fetch_approved_tour_portions_for_register(date, date)
  TO authenticated, service_role;

COMMIT;
