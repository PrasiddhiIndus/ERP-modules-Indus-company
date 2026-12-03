-- Conference Rooms: open booking to all active authenticated users;
-- room management / all-bookings admin remains Super Admin only.
-- Rollback: restore prior helpers from 20261202110000_conference_rooms_booking.sql

CREATE OR REPLACE FUNCTION public.current_user_can_manage_conference_rooms()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND auth.uid() IS NOT NULL
      AND COALESCE(p.is_active, true)
      AND public.normalize_erp_role(p.role) IN ('super_admin', 'super_admin_pro')
  );
$$;

CREATE OR REPLACE FUNCTION public.current_user_can_use_conference_rooms()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND auth.uid() IS NOT NULL
      AND COALESCE(p.is_active, true)
  );
$$;

COMMENT ON FUNCTION public.current_user_can_use_conference_rooms() IS
  'True for any active authenticated profile — Dashboard, Book a room, My bookings.';
COMMENT ON FUNCTION public.current_user_can_manage_conference_rooms() IS
  'True for Super Admin / Super Admin Pro only — Rooms & admin.';
