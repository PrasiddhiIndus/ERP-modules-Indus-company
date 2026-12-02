-- Conference Rooms: soft-delete room RPC (idempotent if already in base migration).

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

REVOKE ALL ON FUNCTION public.cr_delete_room(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cr_delete_room(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
