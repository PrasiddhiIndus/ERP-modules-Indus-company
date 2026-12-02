-- Allow any leave types on consecutive days (CL + PL + SL + CO, etc.).
-- Does not change balance deduction, sandwich counting, punch rules,
-- birthday/anniversary checks, or approval workflows.

CREATE OR REPLACE FUNCTION public.admin_attendance_leave_types_compatible(
  p_a text,
  p_b text,
  p_on_date date DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  -- Any leave family may sit next to any other (including across WO / NH-PH bridges).
  SELECT true;
$$;

COMMENT ON FUNCTION public.admin_attendance_leave_types_compatible(text, text, date) IS
  'Consecutive leave merge: any leave types may combine. Punch / birthday / balance rules are enforced elsewhere.';

GRANT EXECUTE ON FUNCTION public.admin_attendance_leave_types_compatible(text, text, date)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
