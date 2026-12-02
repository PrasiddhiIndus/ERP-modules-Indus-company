-- Conference Rooms booking (Internal Utilities).
-- Tables: cr_rooms, cr_bookings, cr_booking_participants, cr_extension_requests,
--         cr_notifications, cr_booking_history
-- Access mirrors JS: conferenceRooms module / conferenceRooms.booking / conferenceRooms.admin
-- Overlap prevention: advisory lock per room+date + exclusive time check inside RPCs.
-- No maintenance feature.
-- Rollback: supabase/rollbacks/20261202110000_conference_rooms_booking_down.sql

-- ---------------------------------------------------------------------------
-- Access helpers
-- ---------------------------------------------------------------------------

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

REVOKE ALL ON FUNCTION public.current_user_can_use_conference_rooms() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_user_can_manage_conference_rooms() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_can_use_conference_rooms() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_user_can_manage_conference_rooms() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.cr_rooms (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  capacity    integer NOT NULL CHECK (capacity BETWEEN 2 AND 200),
  location    text NOT NULL DEFAULT 'Unassigned',
  facilities  jsonb NOT NULL DEFAULT '[]'::jsonb,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES public.profiles(id),
  deleted_at  timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cr_rooms_name_live
  ON public.cr_rooms (lower(btrim(name)))
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_cr_rooms_status_live
  ON public.cr_rooms (status)
  WHERE deleted_at IS NULL;

COMMENT ON TABLE public.cr_rooms IS 'Conference rooms master (active/inactive). Soft-deleted via deleted_at.';

CREATE TABLE IF NOT EXISTS public.cr_bookings (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id                  uuid NOT NULL REFERENCES public.cr_rooms(id) ON DELETE RESTRICT,
  booking_date             date NOT NULL,
  start_time               time NOT NULL,
  end_time                 time NOT NULL,
  title                    text NOT NULL CHECK (btrim(title) <> ''),
  purpose                  text,
  organiser_id             uuid NOT NULL REFERENCES public.profiles(id),
  organiser_employee_code  text,
  organiser_display_name   text,
  organiser_department     text,
  status                   text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'cancelled')),
  original_end_time        time,
  extension_minutes        integer NOT NULL DEFAULT 0 CHECK (extension_minutes >= 0),
  pending_extension_id     uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid REFERENCES public.profiles(id),
  cancelled_at             timestamptz,
  cancelled_by             uuid REFERENCES public.profiles(id),
  CONSTRAINT cr_bookings_time_ok CHECK (end_time > start_time)
);

CREATE INDEX IF NOT EXISTS idx_cr_bookings_room_date_live
  ON public.cr_bookings (room_id, booking_date, start_time)
  WHERE status = 'ok';

CREATE INDEX IF NOT EXISTS idx_cr_bookings_organiser
  ON public.cr_bookings (organiser_id, booking_date DESC);

CREATE INDEX IF NOT EXISTS idx_cr_bookings_date
  ON public.cr_bookings (booking_date);

COMMENT ON TABLE public.cr_bookings IS 'Conference room bookings. Overlaps blocked in RPCs via advisory lock.';

CREATE TABLE IF NOT EXISTS public.cr_booking_participants (
  booking_id    uuid NOT NULL REFERENCES public.cr_bookings(id) ON DELETE CASCADE,
  profile_id    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  employee_code text,
  display_name  text,
  department    text,
  designation   text,
  PRIMARY KEY (booking_id, profile_id)
);

CREATE INDEX IF NOT EXISTS idx_cr_booking_participants_profile
  ON public.cr_booking_participants (profile_id);

CREATE TABLE IF NOT EXISTS public.cr_extension_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id          uuid NOT NULL REFERENCES public.cr_bookings(id) ON DELETE CASCADE,
  requested_by        uuid NOT NULL REFERENCES public.profiles(id),
  mins                integer NOT NULL CHECK (mins >= 5 AND mins <= 180 AND mins % 5 = 0),
  new_end_time        time NOT NULL,
  conflict_booking_id uuid REFERENCES public.cr_bookings(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'applied', 'declined', 'cancelled')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  resolved_at         timestamptz,
  resolved_by         uuid REFERENCES public.profiles(id)
);

CREATE INDEX IF NOT EXISTS idx_cr_extension_requests_pending
  ON public.cr_extension_requests (conflict_booking_id, status)
  WHERE status = 'pending';

ALTER TABLE public.cr_bookings
  DROP CONSTRAINT IF EXISTS cr_bookings_pending_extension_fk;
ALTER TABLE public.cr_bookings
  ADD CONSTRAINT cr_bookings_pending_extension_fk
  FOREIGN KEY (pending_extension_id) REFERENCES public.cr_extension_requests(id)
  ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.cr_notifications (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  booking_id            uuid REFERENCES public.cr_bookings(id) ON DELETE SET NULL,
  extension_request_id  uuid REFERENCES public.cr_extension_requests(id) ON DELETE SET NULL,
  type                  text NOT NULL DEFAULT 'info',
  title                 text NOT NULL,
  body                  text,
  is_read               boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz
);

CREATE INDEX IF NOT EXISTS idx_cr_notifications_user_unread
  ON public.cr_notifications (user_id, created_at DESC)
  WHERE deleted_at IS NULL AND is_read = false;

CREATE TABLE IF NOT EXISTS public.cr_booking_history (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid NOT NULL REFERENCES public.cr_bookings(id) ON DELETE CASCADE,
  event_type  text NOT NULL,
  from_value  text,
  to_value    text,
  actor_id    uuid REFERENCES public.profiles(id),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cr_booking_history_booking
  ON public.cr_booking_history (booking_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

ALTER TABLE public.cr_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_booking_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_extension_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_booking_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cr_rooms_select ON public.cr_rooms;
CREATE POLICY cr_rooms_select ON public.cr_rooms
  FOR SELECT TO authenticated
  USING (public.current_user_can_use_conference_rooms() AND deleted_at IS NULL);

DROP POLICY IF EXISTS cr_rooms_write ON public.cr_rooms;
CREATE POLICY cr_rooms_write ON public.cr_rooms
  FOR ALL TO authenticated
  USING (public.current_user_can_manage_conference_rooms())
  WITH CHECK (public.current_user_can_manage_conference_rooms());

DROP POLICY IF EXISTS cr_bookings_select ON public.cr_bookings;
CREATE POLICY cr_bookings_select ON public.cr_bookings
  FOR SELECT TO authenticated
  USING (
    public.current_user_can_use_conference_rooms()
    AND (
      public.current_user_can_manage_conference_rooms()
      OR organiser_id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.cr_booking_participants p
        WHERE p.booking_id = cr_bookings.id AND p.profile_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS cr_bookings_insert ON public.cr_bookings;
CREATE POLICY cr_bookings_insert ON public.cr_bookings
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_user_can_use_conference_rooms()
    AND organiser_id = auth.uid()
  );

DROP POLICY IF EXISTS cr_bookings_update ON public.cr_bookings;
CREATE POLICY cr_bookings_update ON public.cr_bookings
  FOR UPDATE TO authenticated
  USING (
    public.current_user_can_use_conference_rooms()
    AND (
      public.current_user_can_manage_conference_rooms()
      OR organiser_id = auth.uid()
    )
  )
  WITH CHECK (
    public.current_user_can_use_conference_rooms()
    AND (
      public.current_user_can_manage_conference_rooms()
      OR organiser_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS cr_participants_select ON public.cr_booking_participants;
CREATE POLICY cr_participants_select ON public.cr_booking_participants
  FOR SELECT TO authenticated
  USING (
    public.current_user_can_use_conference_rooms()
    AND EXISTS (
      SELECT 1 FROM public.cr_bookings b
      WHERE b.id = booking_id
        AND (
          public.current_user_can_manage_conference_rooms()
          OR b.organiser_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.cr_booking_participants p2
            WHERE p2.booking_id = b.id AND p2.profile_id = auth.uid()
          )
        )
    )
  );

DROP POLICY IF EXISTS cr_extension_select ON public.cr_extension_requests;
CREATE POLICY cr_extension_select ON public.cr_extension_requests
  FOR SELECT TO authenticated
  USING (
    public.current_user_can_use_conference_rooms()
    AND (
      requested_by = auth.uid()
      OR public.current_user_can_manage_conference_rooms()
      OR EXISTS (
        SELECT 1 FROM public.cr_bookings b
        WHERE b.id = conflict_booking_id AND b.organiser_id = auth.uid()
      )
      OR EXISTS (
        SELECT 1 FROM public.cr_bookings b
        WHERE b.id = booking_id AND b.organiser_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS cr_notifications_select ON public.cr_notifications;
CREATE POLICY cr_notifications_select ON public.cr_notifications
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND deleted_at IS NULL);

DROP POLICY IF EXISTS cr_notifications_update ON public.cr_notifications;
CREATE POLICY cr_notifications_update ON public.cr_notifications
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS cr_history_select ON public.cr_booking_history;
CREATE POLICY cr_history_select ON public.cr_booking_history
  FOR SELECT TO authenticated
  USING (
    public.current_user_can_use_conference_rooms()
    AND EXISTS (
      SELECT 1 FROM public.cr_bookings b
      WHERE b.id = booking_id
        AND (
          public.current_user_can_manage_conference_rooms()
          OR b.organiser_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.cr_booking_participants p
            WHERE p.booking_id = b.id AND p.profile_id = auth.uid()
          )
        )
    )
  );

GRANT SELECT ON public.cr_rooms TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.cr_bookings TO authenticated;
GRANT SELECT ON public.cr_booking_participants TO authenticated;
GRANT SELECT ON public.cr_extension_requests TO authenticated;
GRANT SELECT, UPDATE ON public.cr_notifications TO authenticated;
GRANT SELECT ON public.cr_booking_history TO authenticated;

REVOKE ALL ON public.cr_rooms FROM anon;
REVOKE ALL ON public.cr_bookings FROM anon;
REVOKE ALL ON public.cr_booking_participants FROM anon;
REVOKE ALL ON public.cr_extension_requests FROM anon;
REVOKE ALL ON public.cr_notifications FROM anon;
REVOKE ALL ON public.cr_booking_history FROM anon;

-- Managers need full room write via RLS policy (ALL) — grant table privileges
GRANT INSERT, UPDATE, DELETE ON public.cr_rooms TO authenticated;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cr_times_overlap(a_start time, a_end time, b_start time, b_end time)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT a_start < b_end AND a_end > b_start;
$$;

CREATE OR REPLACE FUNCTION public.cr_profile_identity(p_uid uuid)
RETURNS TABLE (
  profile_id uuid,
  employee_code text,
  display_name text,
  department text,
  designation text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT
    p.id,
    btrim(coalesce(em.employee_code, p.employee_code, '')),
    coalesce(
      nullif(btrim(coalesce(em.full_name, '')), ''),
      nullif(btrim(coalesce(p.username, '')), ''),
      nullif(split_part(coalesce(p.email, ''), '@', 1), ''),
      'Employee'
    ),
    btrim(coalesce(em.department, '')),
    btrim(coalesce(em.designation, ''))
  FROM public.profiles p
  LEFT JOIN public.admin_ifsp_employee_master em
    ON p.employee_code IS NOT NULL
   AND lower(btrim(em.employee_code)) = lower(btrim(p.employee_code))
  WHERE p.id = p_uid
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.cr_insert_notification(
  p_user_id uuid,
  p_booking_id uuid,
  p_extension_request_id uuid,
  p_type text,
  p_title text,
  p_body text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.cr_notifications n
    WHERE n.user_id = p_user_id
      AND n.booking_id IS NOT DISTINCT FROM p_booking_id
      AND n.extension_request_id IS NOT DISTINCT FROM p_extension_request_id
      AND n.type = coalesce(p_type, 'info')
      AND n.title = coalesce(p_title, '')
      AND n.deleted_at IS NULL
      AND n.created_at > now() - interval '90 seconds'
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.cr_notifications (user_id, booking_id, extension_request_id, type, title, body)
  VALUES (
    p_user_id,
    p_booking_id,
    p_extension_request_id,
    coalesce(nullif(btrim(p_type), ''), 'info'),
    left(coalesce(p_title, 'Conference room update'), 200),
    CASE WHEN p_body IS NULL THEN NULL ELSE left(p_body, 500) END
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_log_history(
  p_booking_id uuid,
  p_event_type text,
  p_from text DEFAULT NULL,
  p_to text DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  INSERT INTO public.cr_booking_history (booking_id, event_type, from_value, to_value, actor_id, note)
  VALUES (p_booking_id, p_event_type, p_from, p_to, auth.uid(), p_note);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_find_overlap(
  p_room_id uuid,
  p_date date,
  p_start time,
  p_end time,
  p_exclude_id uuid DEFAULT NULL
)
RETURNS public.cr_bookings
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_row public.cr_bookings;
BEGIN
  SELECT b.* INTO v_row
  FROM public.cr_bookings b
  WHERE b.room_id = p_room_id
    AND b.booking_date = p_date
    AND b.status = 'ok'
    AND (p_exclude_id IS NULL OR b.id IS DISTINCT FROM p_exclude_id)
    AND public.cr_times_overlap(p_start, p_end, b.start_time, b.end_time)
  ORDER BY b.start_time
  LIMIT 1;
  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_replace_participants(
  p_booking_id uuid,
  p_participant_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_pid uuid;
  v_ident record;
BEGIN
  DELETE FROM public.cr_booking_participants WHERE booking_id = p_booking_id;
  IF p_participant_ids IS NULL THEN
    RETURN;
  END IF;
  FOREACH v_pid IN ARRAY p_participant_ids LOOP
    IF v_pid IS NULL THEN
      CONTINUE;
    END IF;
    SELECT * INTO v_ident FROM public.cr_profile_identity(v_pid);
    IF v_ident.profile_id IS NULL THEN
      CONTINUE;
    END IF;
    INSERT INTO public.cr_booking_participants (
      booking_id, profile_id, employee_code, display_name, department, designation
    ) VALUES (
      p_booking_id,
      v_ident.profile_id,
      v_ident.employee_code,
      v_ident.display_name,
      v_ident.department,
      v_ident.designation
    )
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_booking_json(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_json jsonb;
BEGIN
  SELECT jsonb_build_object(
    'id', b.id,
    'room_id', b.room_id,
    'booking_date', b.booking_date,
    'start_time', to_char(b.start_time, 'HH24:MI'),
    'end_time', to_char(b.end_time, 'HH24:MI'),
    'title', b.title,
    'purpose', coalesce(b.purpose, ''),
    'organiser_id', b.organiser_id,
    'organiser_employee_code', b.organiser_employee_code,
    'organiser_display_name', b.organiser_display_name,
    'organiser_department', b.organiser_department,
    'status', b.status,
    'original_end_time', CASE WHEN b.original_end_time IS NULL THEN NULL ELSE to_char(b.original_end_time, 'HH24:MI') END,
    'extension_minutes', b.extension_minutes,
    'pending_extension_id', b.pending_extension_id,
    'created_at', b.created_at,
    'updated_at', b.updated_at,
    'participants', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'profile_id', p.profile_id,
        'employee_code', p.employee_code,
        'display_name', p.display_name,
        'department', p.department,
        'designation', p.designation
      ) ORDER BY p.display_name)
      FROM public.cr_booking_participants p
      WHERE p.booking_id = b.id
    ), '[]'::jsonb)
  )
  INTO v_json
  FROM public.cr_bookings b
  WHERE b.id = p_id;

  RETURN v_json;
END;
$$;

-- ---------------------------------------------------------------------------
-- Public RPCs
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cr_get_my_identity()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_ident record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;
  SELECT * INTO v_ident FROM public.cr_profile_identity(auth.uid());
  RETURN jsonb_build_object(
    'profile_id', v_ident.profile_id,
    'employee_code', v_ident.employee_code,
    'display_name', v_ident.display_name,
    'department', v_ident.department,
    'designation', v_ident.designation,
    'can_manage', public.current_user_can_manage_conference_rooms()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_list_rooms()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  IF NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', r.id,
      'name', r.name,
      'capacity', r.capacity,
      'location', r.location,
      'facilities', r.facilities,
      'status', r.status,
      'sort_order', r.sort_order
    ) ORDER BY r.sort_order, r.name)
    FROM public.cr_rooms r
    WHERE r.deleted_at IS NULL
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_upsert_room(
  p_id uuid,
  p_name text,
  p_capacity integer,
  p_location text,
  p_facilities jsonb,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_id uuid;
  v_status text := lower(btrim(coalesce(p_status, 'active')));
  v_name text := btrim(coalesce(p_name, ''));
  v_loc text := nullif(btrim(coalesce(p_location, '')), '');
  v_fac jsonb := coalesce(p_facilities, '[]'::jsonb);
BEGIN
  IF NOT public.current_user_can_manage_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have permission to manage conference rooms';
  END IF;
  IF v_name = '' THEN
    RAISE EXCEPTION 'Room name is required';
  END IF;
  IF p_capacity IS NULL OR p_capacity < 2 OR p_capacity > 200 THEN
    RAISE EXCEPTION 'Capacity must be between 2 and 200 seats';
  END IF;
  IF v_status NOT IN ('active', 'inactive') THEN
    RAISE EXCEPTION 'Invalid room status';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.cr_rooms (name, capacity, location, facilities, status, created_by)
    VALUES (v_name, p_capacity, coalesce(v_loc, 'Unassigned'), v_fac, v_status, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.cr_rooms
    SET name = v_name,
        capacity = p_capacity,
        location = coalesce(v_loc, 'Unassigned'),
        facilities = v_fac,
        status = v_status,
        updated_at = now()
    WHERE id = p_id AND deleted_at IS NULL
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'Room not found';
    END IF;
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'id', r.id, 'name', r.name, 'capacity', r.capacity, 'location', r.location,
      'facilities', r.facilities, 'status', r.status, 'sort_order', r.sort_order
    )
    FROM public.cr_rooms r WHERE r.id = v_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_set_room_status(p_id uuid, p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  RETURN public.cr_upsert_room(
    p_id,
    (SELECT name FROM public.cr_rooms WHERE id = p_id),
    (SELECT capacity FROM public.cr_rooms WHERE id = p_id),
    (SELECT location FROM public.cr_rooms WHERE id = p_id),
    (SELECT facilities FROM public.cr_rooms WHERE id = p_id),
    p_status
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_delete_room(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_room public.cr_rooms;
  v_future integer := 0;
BEGIN
  IF NOT public.current_user_can_manage_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have permission to manage conference rooms';
  END IF;

  SELECT * INTO v_room
  FROM public.cr_rooms
  WHERE id = p_id AND deleted_at IS NULL;

  IF v_room.id IS NULL THEN
    RAISE EXCEPTION 'Room not found';
  END IF;

  SELECT count(*)::integer INTO v_future
  FROM public.cr_bookings b
  WHERE b.room_id = p_id
    AND b.status = 'ok'
    AND (
      b.booking_date > (timezone('Asia/Kolkata', now()))::date
      OR (
        b.booking_date = (timezone('Asia/Kolkata', now()))::date
        AND b.end_time > (timezone('Asia/Kolkata', now()))::time
      )
    );

  IF v_future > 0 THEN
    RAISE EXCEPTION
      'This room has % upcoming booking(s). Cancel or finish them before deleting.',
      v_future;
  END IF;

  UPDATE public.cr_rooms
  SET deleted_at = now(),
      status = 'inactive',
      updated_at = now()
  WHERE id = p_id AND deleted_at IS NULL;

  RETURN jsonb_build_object(
    'id', v_room.id,
    'name', v_room.name,
    'deleted', true
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_list_bookable_employees()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  IF NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;

  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'profile_id', x.profile_id,
      'employee_code', x.employee_code,
      'display_name', x.display_name,
      'department', x.department,
      'designation', x.designation
    ) ORDER BY x.department, x.display_name)
    FROM (
      SELECT
        p.id AS profile_id,
        btrim(coalesce(em.employee_code, p.employee_code, '')) AS employee_code,
        coalesce(
          nullif(btrim(coalesce(em.full_name, '')), ''),
          nullif(btrim(coalesce(p.username, '')), ''),
          nullif(split_part(coalesce(p.email, ''), '@', 1), ''),
          'Employee'
        ) AS display_name,
        btrim(coalesce(em.department, 'Unassigned')) AS department,
        btrim(coalesce(em.designation, '')) AS designation
      FROM public.profiles p
      INNER JOIN public.admin_ifsp_employee_master em
        ON p.employee_code IS NOT NULL
       AND lower(btrim(em.employee_code)) = lower(btrim(p.employee_code))
      WHERE coalesce(p.is_active, true) = true
        AND em.status = 'Active'
    ) x
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_list_bookings(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  IF NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Invalid date range';
  END IF;

  -- Calendar visibility: all active bookings in range for users with module access
  -- (availability overview). Personal details still shown; module is internal.
  RETURN coalesce((
    SELECT jsonb_agg(public.cr_booking_json(b.id) ORDER BY b.booking_date, b.start_time)
    FROM public.cr_bookings b
    WHERE b.booking_date BETWEEN p_from AND p_to
      AND b.status = 'ok'
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_list_my_bookings()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;

  RETURN coalesce((
    SELECT jsonb_agg(public.cr_booking_json(b.id) ORDER BY b.booking_date DESC, b.start_time DESC)
    FROM public.cr_bookings b
    WHERE b.organiser_id = v_uid
       OR EXISTS (
         SELECT 1 FROM public.cr_booking_participants p
         WHERE p.booking_id = b.id AND p.profile_id = v_uid
       )
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_list_all_bookings()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  IF NOT public.current_user_can_manage_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have permission to manage conference rooms';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(public.cr_booking_json(b.id) ORDER BY b.booking_date DESC, b.start_time DESC)
    FROM public.cr_bookings b
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_create_booking(
  p_room_id uuid,
  p_date date,
  p_start time,
  p_end time,
  p_title text,
  p_purpose text,
  p_participant_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ident record;
  v_room public.cr_rooms;
  v_clash public.cr_bookings;
  v_id uuid;
  v_need int;
  v_title text := btrim(coalesce(p_title, ''));
  v_pid uuid;
BEGIN
  IF v_uid IS NULL OR NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;
  IF v_title = '' THEN
    RAISE EXCEPTION 'Add a meeting title';
  END IF;
  IF p_date IS NULL OR p_date < (timezone('Asia/Kolkata', now()))::date THEN
    RAISE EXCEPTION 'Meetings cannot be booked in the past';
  END IF;
  IF p_end <= p_start THEN
    RAISE EXCEPTION 'End time must be after start time';
  END IF;
  IF (p_end - p_start) < interval '15 minutes' THEN
    RAISE EXCEPTION 'Minimum meeting length is 15 minutes';
  END IF;
  IF p_participant_ids IS NULL OR coalesce(cardinality(p_participant_ids), 0) < 1 THEN
    RAISE EXCEPTION 'Select at least one participant';
  END IF;

  SELECT * INTO v_room FROM public.cr_rooms WHERE id = p_room_id AND deleted_at IS NULL;
  IF v_room.id IS NULL THEN
    RAISE EXCEPTION 'Room not found';
  END IF;
  IF v_room.status <> 'active' THEN
    RAISE EXCEPTION '% is not bookable right now', v_room.name;
  END IF;

  v_need := cardinality(p_participant_ids) + 1;
  IF v_room.capacity < v_need THEN
    RAISE EXCEPTION '% seats %, but this meeting needs %', v_room.name, v_room.capacity, v_need;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('cr_booking:' || p_room_id::text || ':' || p_date::text));

  v_clash := public.cr_find_overlap(p_room_id, p_date, p_start, p_end, NULL);
  IF v_clash.id IS NOT NULL THEN
    RAISE EXCEPTION 'Conflict: Booked %–% · %',
      to_char(v_clash.start_time, 'HH24:MI'),
      to_char(v_clash.end_time, 'HH24:MI'),
      v_clash.title;
  END IF;

  SELECT * INTO v_ident FROM public.cr_profile_identity(v_uid);

  INSERT INTO public.cr_bookings (
    room_id, booking_date, start_time, end_time, title, purpose,
    organiser_id, organiser_employee_code, organiser_display_name, organiser_department,
    status, created_by
  ) VALUES (
    p_room_id, p_date, p_start, p_end, v_title, nullif(btrim(coalesce(p_purpose, '')), ''),
    v_uid, v_ident.employee_code, v_ident.display_name, v_ident.department,
    'ok', v_uid
  )
  RETURNING id INTO v_id;

  PERFORM public.cr_replace_participants(v_id, p_participant_ids);
  PERFORM public.cr_log_history(v_id, 'created', NULL, v_title, 'Booking created');

  FOREACH v_pid IN ARRAY p_participant_ids LOOP
    IF v_pid IS DISTINCT FROM v_uid THEN
      PERFORM public.cr_insert_notification(
        v_pid, v_id, NULL, 'booking_invite',
        'Meeting invitation',
        format('You are invited to “%s” on %s %s–%s.', v_title, p_date, to_char(p_start, 'HH24:MI'), to_char(p_end, 'HH24:MI'))
      );
    END IF;
  END LOOP;

  RETURN public.cr_booking_json(v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_update_booking(
  p_id uuid,
  p_room_id uuid,
  p_date date,
  p_start time,
  p_end time,
  p_title text,
  p_purpose text,
  p_participant_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_b public.cr_bookings;
  v_room public.cr_rooms;
  v_clash public.cr_bookings;
  v_title text := btrim(coalesce(p_title, ''));
  v_need int;
  v_today date := (timezone('Asia/Kolkata', now()))::date;
  v_now time := (timezone('Asia/Kolkata', now()))::time;
BEGIN
  IF v_uid IS NULL OR NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;

  SELECT * INTO v_b FROM public.cr_bookings WHERE id = p_id;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;
  IF v_b.status <> 'ok' THEN
    RAISE EXCEPTION 'Cancelled bookings cannot be edited';
  END IF;
  IF v_b.organiser_id IS DISTINCT FROM v_uid AND NOT public.current_user_can_manage_conference_rooms() THEN
    RAISE EXCEPTION 'Only the organiser or a room admin can edit this booking';
  END IF;
  IF v_b.booking_date < v_today OR (v_b.booking_date = v_today AND v_b.end_time <= v_now) THEN
    RAISE EXCEPTION 'Completed meetings cannot be edited';
  END IF;
  IF v_title = '' THEN
    RAISE EXCEPTION 'Add a meeting title';
  END IF;
  IF p_end <= p_start THEN
    RAISE EXCEPTION 'End time must be after start time';
  END IF;
  IF p_participant_ids IS NULL OR coalesce(cardinality(p_participant_ids), 0) < 1 THEN
    RAISE EXCEPTION 'Select at least one participant';
  END IF;

  SELECT * INTO v_room FROM public.cr_rooms WHERE id = p_room_id AND deleted_at IS NULL;
  IF v_room.id IS NULL OR v_room.status <> 'active' THEN
    RAISE EXCEPTION 'Room is not bookable';
  END IF;
  v_need := cardinality(p_participant_ids) + 1;
  IF v_room.capacity < v_need THEN
    RAISE EXCEPTION '% seats %, but this meeting needs %', v_room.name, v_room.capacity, v_need;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('cr_booking:' || p_room_id::text || ':' || p_date::text));
  v_clash := public.cr_find_overlap(p_room_id, p_date, p_start, p_end, p_id);
  IF v_clash.id IS NOT NULL THEN
    RAISE EXCEPTION 'Conflict: Booked %–% · %',
      to_char(v_clash.start_time, 'HH24:MI'),
      to_char(v_clash.end_time, 'HH24:MI'),
      v_clash.title;
  END IF;

  UPDATE public.cr_bookings
  SET room_id = p_room_id,
      booking_date = p_date,
      start_time = p_start,
      end_time = p_end,
      title = v_title,
      purpose = nullif(btrim(coalesce(p_purpose, '')), ''),
      updated_at = now(),
      original_end_time = NULL,
      extension_minutes = 0
  WHERE id = p_id;

  PERFORM public.cr_replace_participants(p_id, p_participant_ids);
  PERFORM public.cr_log_history(p_id, 'updated', v_b.title, v_title, 'Booking updated');

  RETURN public.cr_booking_json(p_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_cancel_booking(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_b public.cr_bookings;
  v_today date := (timezone('Asia/Kolkata', now()))::date;
  v_now time := (timezone('Asia/Kolkata', now()))::time;
BEGIN
  IF v_uid IS NULL OR NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;
  SELECT * INTO v_b FROM public.cr_bookings WHERE id = p_id;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;
  IF v_b.status = 'cancelled' THEN
    RETURN public.cr_booking_json(p_id);
  END IF;
  IF v_b.organiser_id IS DISTINCT FROM v_uid AND NOT public.current_user_can_manage_conference_rooms() THEN
    RAISE EXCEPTION 'Only the organiser or a room admin can cancel this booking';
  END IF;
  IF v_b.booking_date < v_today OR (v_b.booking_date = v_today AND v_b.end_time <= v_now) THEN
    RAISE EXCEPTION 'Completed meetings cannot be cancelled';
  END IF;

  UPDATE public.cr_bookings
  SET status = 'cancelled',
      cancelled_at = now(),
      cancelled_by = v_uid,
      pending_extension_id = NULL,
      updated_at = now()
  WHERE id = p_id;

  UPDATE public.cr_extension_requests
  SET status = 'cancelled', resolved_at = now(), resolved_by = v_uid
  WHERE booking_id = p_id AND status = 'pending';

  PERFORM public.cr_log_history(p_id, 'cancelled', 'ok', 'cancelled', 'Booking cancelled');

  INSERT INTO public.cr_notifications (user_id, booking_id, type, title, body)
  SELECT p.profile_id, p_id, 'booking_cancelled', 'Meeting cancelled',
         format('“%s” on %s was cancelled.', v_b.title, v_b.booking_date)
  FROM public.cr_booking_participants p
  WHERE p.booking_id = p_id;

  RETURN public.cr_booking_json(p_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_extend_booking(p_id uuid, p_mins integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_b public.cr_bookings;
  v_clash public.cr_bookings;
  v_new_end time;
  v_today date := (timezone('Asia/Kolkata', now()))::date;
  v_now time := (timezone('Asia/Kolkata', now()))::time;
  v_req_id uuid;
  v_ident record;
BEGIN
  IF v_uid IS NULL OR NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;
  IF p_mins IS NULL OR p_mins < 5 OR p_mins > 180 OR p_mins % 5 <> 0 THEN
    RAISE EXCEPTION 'Extension must be 5–180 minutes in 5-minute steps';
  END IF;

  SELECT * INTO v_b FROM public.cr_bookings WHERE id = p_id FOR UPDATE;
  IF v_b.id IS NULL OR v_b.status <> 'ok' THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;
  IF v_b.organiser_id IS DISTINCT FROM v_uid AND NOT public.current_user_can_manage_conference_rooms() THEN
    RAISE EXCEPTION 'Only the organiser or a room admin can extend this meeting';
  END IF;
  IF v_b.booking_date IS DISTINCT FROM v_today OR v_b.start_time > v_now OR v_b.end_time <= v_now THEN
    RAISE EXCEPTION 'Only an in-progress meeting can be extended';
  END IF;
  IF v_b.pending_extension_id IS NOT NULL THEN
    RAISE EXCEPTION 'An extension request is already waiting for approval';
  END IF;

  v_new_end := v_b.end_time + make_interval(mins => p_mins);
  IF v_new_end > time '20:00' THEN
    RAISE EXCEPTION 'Extension would run past 20:00';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('cr_booking:' || v_b.room_id::text || ':' || v_b.booking_date::text));

  v_clash := public.cr_find_overlap(v_b.room_id, v_b.booking_date, v_b.end_time, v_new_end, v_b.id);
  IF v_clash.id IS NOT NULL THEN
    -- Create pending extension request + notify conflict organiser
    INSERT INTO public.cr_extension_requests (
      booking_id, requested_by, mins, new_end_time, conflict_booking_id, status
    ) VALUES (
      v_b.id, v_uid, p_mins, v_new_end, v_clash.id, 'pending'
    )
    RETURNING id INTO v_req_id;

    UPDATE public.cr_bookings SET pending_extension_id = v_req_id, updated_at = now() WHERE id = v_b.id;

    SELECT * INTO v_ident FROM public.cr_profile_identity(v_uid);

    PERFORM public.cr_insert_notification(
      v_clash.organiser_id, v_clash.id, v_req_id, 'extension_request',
      'Extension request affects your meeting',
      format(
        '%s asked to extend “%s” by %s min (to %s). Your “%s” at %s is affected. Choose how to proceed.',
        coalesce(v_ident.display_name, 'A colleague'),
        v_b.title, p_mins, to_char(v_new_end, 'HH24:MI'),
        v_clash.title, to_char(v_clash.start_time, 'HH24:MI')
      )
    );
    PERFORM public.cr_insert_notification(
      v_b.organiser_id, v_b.id, v_req_id, 'extension_pending',
      'Extension request sent',
      format('Waiting for %s about “%s” at %s.', v_clash.organiser_display_name, v_clash.title, to_char(v_clash.start_time, 'HH24:MI'))
    );

    RETURN jsonb_build_object(
      'ok', false,
      'conflict', true,
      'extension_request_id', v_req_id,
      'new_end_time', to_char(v_new_end, 'HH24:MI'),
      'mins', p_mins,
      'conflict_booking', public.cr_booking_json(v_clash.id),
      'message', 'Extension needs approval from the next meeting organiser'
    );
  END IF;

  UPDATE public.cr_bookings
  SET original_end_time = coalesce(original_end_time, end_time),
      end_time = v_new_end,
      extension_minutes = extension_minutes + p_mins,
      updated_at = now()
  WHERE id = v_b.id;

  PERFORM public.cr_log_history(
    v_b.id, 'extended',
    to_char(v_b.end_time, 'HH24:MI'),
    to_char(v_new_end, 'HH24:MI'),
    format('+%s min', p_mins)
  );

  INSERT INTO public.cr_notifications (user_id, booking_id, type, title, body)
  SELECT p.profile_id, v_b.id, 'meeting_extended', 'Meeting extended',
         format('“%s” now runs until %s.', v_b.title, to_char(v_new_end, 'HH24:MI'))
  FROM public.cr_booking_participants p
  WHERE p.booking_id = v_b.id;

  RETURN jsonb_build_object(
    'ok', true,
    'conflict', false,
    'booking', public.cr_booking_json(v_b.id),
    'new_end_time', to_char(v_new_end, 'HH24:MI'),
    'mins', p_mins
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_resolve_extension(
  p_request_id uuid,
  p_action text,
  p_room_id uuid DEFAULT NULL,
  p_new_start time DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q public.cr_extension_requests;
  v_b public.cr_bookings;
  v_nb public.cr_bookings;
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_dur interval;
  v_new_end time;
  v_clash public.cr_bookings;
  v_room_name text;
BEGIN
  IF v_uid IS NULL OR NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;

  SELECT * INTO v_q FROM public.cr_extension_requests WHERE id = p_request_id FOR UPDATE;
  IF v_q.id IS NULL OR v_q.status <> 'pending' THEN
    RAISE EXCEPTION 'Extension request is no longer pending';
  END IF;

  SELECT * INTO v_b FROM public.cr_bookings WHERE id = v_q.booking_id FOR UPDATE;
  SELECT * INTO v_nb FROM public.cr_bookings WHERE id = v_q.conflict_booking_id FOR UPDATE;

  IF v_nb.id IS NULL OR v_nb.organiser_id IS DISTINCT FROM v_uid THEN
    IF v_action <> 'contact' THEN
      RAISE EXCEPTION 'Only the affected meeting organiser can resolve this request';
    END IF;
  END IF;

  IF v_action = 'contact' THEN
    IF v_nb.organiser_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'Only the affected meeting organiser can send a message';
    END IF;
    PERFORM public.cr_insert_notification(
      v_b.organiser_id, v_b.id, v_q.id, 'extension_contact',
      format('Message from %s', v_nb.organiser_display_name),
      format('%s asked to talk about “%s” before approving your extension.', v_nb.organiser_display_name, v_nb.title)
    );
    RETURN jsonb_build_object('ok', true, 'action', 'contact');
  END IF;

  IF v_action = 'keep' THEN
    UPDATE public.cr_extension_requests
    SET status = 'declined', resolved_at = now(), resolved_by = v_uid
    WHERE id = v_q.id;
    UPDATE public.cr_bookings SET pending_extension_id = NULL, updated_at = now() WHERE id = v_b.id;
    PERFORM public.cr_insert_notification(
      v_b.organiser_id, v_b.id, v_q.id, 'extension_declined',
      'Extension declined',
      format('%s is keeping “%s” at %s. “%s” stays until %s.',
        v_nb.organiser_display_name, v_nb.title, to_char(v_nb.start_time, 'HH24:MI'),
        v_b.title, to_char(v_b.end_time, 'HH24:MI'))
    );
    RETURN jsonb_build_object('ok', true, 'action', 'keep');
  END IF;

  IF v_action = 'room' THEN
    IF p_room_id IS NULL THEN
      RAISE EXCEPTION 'Choose a room';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.cr_rooms r
      WHERE r.id = p_room_id AND r.deleted_at IS NULL AND r.status = 'active'
        AND r.capacity >= (
          SELECT count(*) + 1 FROM public.cr_booking_participants WHERE booking_id = v_nb.id
        )
    ) THEN
      RAISE EXCEPTION 'That room is not available';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('cr_booking:' || p_room_id::text || ':' || v_nb.booking_date::text));
    v_clash := public.cr_find_overlap(p_room_id, v_nb.booking_date, v_nb.start_time, v_nb.end_time, v_nb.id);
    IF v_clash.id IS NOT NULL THEN
      RAISE EXCEPTION 'That slot is no longer available';
    END IF;
    -- Ensure extension window free on original room after move
    v_clash := public.cr_find_overlap(v_b.room_id, v_b.booking_date, v_b.end_time, v_q.new_end_time, v_b.id);
    IF v_clash.id IS NOT NULL AND v_clash.id IS DISTINCT FROM v_nb.id THEN
      RAISE EXCEPTION 'Extension is still blocked';
    END IF;

    SELECT name INTO v_room_name FROM public.cr_rooms WHERE id = p_room_id;
    UPDATE public.cr_bookings SET room_id = p_room_id, updated_at = now() WHERE id = v_nb.id;
    PERFORM public.cr_log_history(v_nb.id, 'moved_room', NULL, v_room_name, 'Moved for extension approval');

  ELSIF v_action = 'time' THEN
    IF p_new_start IS NULL THEN
      RAISE EXCEPTION 'Choose a new start time';
    END IF;
    IF p_new_start < v_q.new_end_time THEN
      RAISE EXCEPTION 'That slot is no longer available';
    END IF;
    v_dur := v_nb.end_time - v_nb.start_time;
    v_new_end := p_new_start + v_dur;
    PERFORM pg_advisory_xact_lock(hashtext('cr_booking:' || v_nb.room_id::text || ':' || v_nb.booking_date::text));
    v_clash := public.cr_find_overlap(v_nb.room_id, v_nb.booking_date, p_new_start, v_new_end, v_nb.id);
    IF v_clash.id IS NOT NULL THEN
      RAISE EXCEPTION 'That slot is no longer available';
    END IF;
    UPDATE public.cr_bookings
    SET start_time = p_new_start, end_time = v_new_end, updated_at = now()
    WHERE id = v_nb.id;
    PERFORM public.cr_log_history(
      v_nb.id, 'rescheduled',
      to_char(v_nb.start_time, 'HH24:MI'),
      to_char(p_new_start, 'HH24:MI'),
      'Rescheduled for extension approval'
    );
  ELSE
    RAISE EXCEPTION 'Unknown action';
  END IF;

  -- Apply extension on original booking
  UPDATE public.cr_bookings
  SET original_end_time = coalesce(original_end_time, end_time),
      end_time = v_q.new_end_time,
      extension_minutes = extension_minutes + v_q.mins,
      pending_extension_id = NULL,
      updated_at = now()
  WHERE id = v_b.id;

  UPDATE public.cr_extension_requests
  SET status = 'applied', resolved_at = now(), resolved_by = v_uid
  WHERE id = v_q.id;

  PERFORM public.cr_log_history(
    v_b.id, 'extended',
    to_char(v_b.end_time, 'HH24:MI'),
    to_char(v_q.new_end_time, 'HH24:MI'),
    format('+%s min after conflict resolved', v_q.mins)
  );

  PERFORM public.cr_insert_notification(
    v_b.organiser_id, v_b.id, v_q.id, 'meeting_extended',
    'Meeting extended',
    format('“%s” now runs until %s.', v_b.title, to_char(v_q.new_end_time, 'HH24:MI'))
  );

  INSERT INTO public.cr_notifications (user_id, booking_id, extension_request_id, type, title, body)
  SELECT p.profile_id, v_nb.id, v_q.id, 'meeting_moved', 'Meeting moved',
         format('“%s” was updated so another meeting could extend.', v_nb.title)
  FROM public.cr_booking_participants p
  WHERE p.booking_id = v_nb.id;

  RETURN jsonb_build_object(
    'ok', true,
    'action', v_action,
    'booking', public.cr_booking_json(v_b.id),
    'conflict_booking', public.cr_booking_json(v_nb.id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_list_notifications()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', n.id,
      'booking_id', n.booking_id,
      'extension_request_id', n.extension_request_id,
      'type', n.type,
      'title', n.title,
      'body', n.body,
      'is_read', n.is_read,
      'created_at', n.created_at,
      'extension_request', CASE
        WHEN n.extension_request_id IS NULL THEN NULL
        ELSE (
          SELECT jsonb_build_object(
            'id', q.id,
            'booking_id', q.booking_id,
            'mins', q.mins,
            'new_end_time', to_char(q.new_end_time, 'HH24:MI'),
            'conflict_booking_id', q.conflict_booking_id,
            'status', q.status,
            'conflict_booking', CASE WHEN q.conflict_booking_id IS NULL THEN NULL ELSE public.cr_booking_json(q.conflict_booking_id) END,
            'booking', public.cr_booking_json(q.booking_id)
          )
          FROM public.cr_extension_requests q
          WHERE q.id = n.extension_request_id
        )
      END
    ) ORDER BY n.created_at DESC)
    FROM public.cr_notifications n
    WHERE n.user_id = auth.uid() AND n.deleted_at IS NULL
    LIMIT 50
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_count_unread_notifications()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT count(*)::integer
  FROM public.cr_notifications n
  WHERE n.user_id = auth.uid()
    AND n.deleted_at IS NULL
    AND n.is_read = false;
$$;

CREATE OR REPLACE FUNCTION public.cr_mark_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_n integer;
BEGIN
  UPDATE public.cr_notifications
  SET is_read = true
  WHERE user_id = auth.uid() AND deleted_at IS NULL AND is_read = false;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.cr_list_free_rooms_for_slot(
  p_date date,
  p_start time,
  p_end time,
  p_exclude_booking_id uuid,
  p_min_capacity integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
BEGIN
  IF NOT public.current_user_can_use_conference_rooms() THEN
    RAISE EXCEPTION 'You do not have access to Conference Rooms';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.name, 'capacity', r.capacity, 'location', r.location
    ) ORDER BY r.capacity, r.name)
    FROM public.cr_rooms r
    WHERE r.deleted_at IS NULL
      AND r.status = 'active'
      AND r.capacity >= coalesce(p_min_capacity, 1)
      AND NOT EXISTS (
        SELECT 1 FROM public.cr_bookings b
        WHERE b.room_id = r.id
          AND b.booking_date = p_date
          AND b.status = 'ok'
          AND (p_exclude_booking_id IS NULL OR b.id IS DISTINCT FROM p_exclude_booking_id)
          AND public.cr_times_overlap(p_start, p_end, b.start_time, b.end_time)
      )
  ), '[]'::jsonb);
END;
$$;

-- Grants for RPCs
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'cr_get_my_identity()',
    'cr_list_rooms()',
    'cr_upsert_room(uuid,text,integer,text,jsonb,text)',
    'cr_set_room_status(uuid,text)',
    'cr_delete_room(uuid)',
    'cr_list_bookable_employees()',
    'cr_list_bookings(date,date)',
    'cr_list_my_bookings()',
    'cr_list_all_bookings()',
    'cr_create_booking(uuid,date,time,time,text,text,uuid[])',
    'cr_update_booking(uuid,uuid,date,time,time,text,text,uuid[])',
    'cr_cancel_booking(uuid)',
    'cr_extend_booking(uuid,integer)',
    'cr_resolve_extension(uuid,text,uuid,time)',
    'cr_list_notifications()',
    'cr_count_unread_notifications()',
    'cr_mark_notifications_read()',
    'cr_list_free_rooms_for_slot(date,time,time,uuid,integer)',
    'cr_insert_notification(uuid,uuid,uuid,text,text,text)'
  ]
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', fn);
  END LOOP;
END $$;

-- Seed default rooms (idempotent by name)
INSERT INTO public.cr_rooms (name, capacity, location, facilities, status, sort_order)
SELECT v.name, v.capacity, v.location, v.facilities::jsonb, 'active', v.sort_order
FROM (VALUES
  ('Ahmedabad Board Room', 14, 'Block A · Level 3', '["Video conf","Projector","AC"]', 1),
  ('Vadodara Huddle', 6, 'Block A · Level 1', '["TV screen","Whiteboard"]', 2),
  ('Safety Training Hall', 24, 'Block B · Ground', '["Projector","Mic system","AC"]', 3),
  ('Client Lounge', 10, 'Block A · Level 2', '["Video conf","TV screen"]', 4),
  ('Quick Sync Corner', 4, 'Block B · Level 1', '["TV screen"]', 5)
) AS v(name, capacity, location, facilities, sort_order)
WHERE NOT EXISTS (
  SELECT 1 FROM public.cr_rooms r
  WHERE lower(btrim(r.name)) = lower(btrim(v.name)) AND r.deleted_at IS NULL
);

-- Realtime for live calendars / alerts
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'public.cr_rooms',
    'public.cr_bookings',
    'public.cr_notifications'
  ];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RETURN;
  END IF;
  FOREACH t IN ARRAY tables
  LOOP
    IF to_regclass(t) IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = split_part(t, '.', 1)
          AND tablename = split_part(t, '.', 2)
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE %s', t);
      END IF;
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
