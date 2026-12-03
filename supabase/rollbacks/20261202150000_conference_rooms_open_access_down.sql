-- Rollback open Conference Rooms access (restore grant-gated helpers).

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
      AND (
        public.normalize_erp_role(p.role) IN ('super_admin', 'super_admin_pro')
        OR public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules') ? 'conferenceRooms.admin'
      )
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
  SELECT public.current_user_can_manage_conference_rooms()
    OR EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND auth.uid() IS NOT NULL
        AND COALESCE(p.is_active, true)
        AND (
          public.normalize_erp_role(p.role) IN ('super_admin', 'super_admin_pro')
          OR public.jsonb_text_array(to_jsonb(p) -> 'allowed_modules') ? 'conferenceRooms'
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules')) AS s(value)
            WHERE s.value = 'conferenceRooms.booking'
               OR s.value = 'conferenceRooms.admin'
               OR s.value LIKE 'conferenceRooms.%'
          )
        )
    );
$$;

COMMENT ON FUNCTION public.current_user_can_use_conference_rooms() IS
  'True when caller may open Conference Rooms (book / view). Super Admin always; otherwise conferenceRooms module or conferenceRooms.* sub-module.';
COMMENT ON FUNCTION public.current_user_can_manage_conference_rooms() IS
  'True when caller may manage rooms and all bookings. Super Admin always; otherwise conferenceRooms.admin.';
