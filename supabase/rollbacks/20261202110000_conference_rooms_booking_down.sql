-- Rollback: Conference Rooms booking module

DROP FUNCTION IF EXISTS public.cr_list_free_rooms_for_slot(date, time, time, uuid, integer);
DROP FUNCTION IF EXISTS public.cr_mark_notifications_read();
DROP FUNCTION IF EXISTS public.cr_count_unread_notifications();
DROP FUNCTION IF EXISTS public.cr_list_notifications();
DROP FUNCTION IF EXISTS public.cr_resolve_extension(uuid, text, uuid, time);
DROP FUNCTION IF EXISTS public.cr_extend_booking(uuid, integer);
DROP FUNCTION IF EXISTS public.cr_cancel_booking(uuid);
DROP FUNCTION IF EXISTS public.cr_update_booking(uuid, uuid, date, time, time, text, text, uuid[]);
DROP FUNCTION IF EXISTS public.cr_create_booking(uuid, date, time, time, text, text, uuid[]);
DROP FUNCTION IF EXISTS public.cr_list_all_bookings();
DROP FUNCTION IF EXISTS public.cr_list_my_bookings();
DROP FUNCTION IF EXISTS public.cr_list_bookings(date, date);
DROP FUNCTION IF EXISTS public.cr_list_bookable_employees();
DROP FUNCTION IF EXISTS public.cr_set_room_status(uuid, text);
DROP FUNCTION IF EXISTS public.cr_upsert_room(uuid, text, integer, text, jsonb, text);
DROP FUNCTION IF EXISTS public.cr_list_rooms();
DROP FUNCTION IF EXISTS public.cr_get_my_identity();
DROP FUNCTION IF EXISTS public.cr_booking_json(uuid);
DROP FUNCTION IF EXISTS public.cr_replace_participants(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.cr_find_overlap(uuid, date, time, time, uuid);
DROP FUNCTION IF EXISTS public.cr_log_history(uuid, text, text, text, text);
DROP FUNCTION IF EXISTS public.cr_insert_notification(uuid, uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.cr_profile_identity(uuid);
DROP FUNCTION IF EXISTS public.cr_times_overlap(time, time, time, time);
DROP FUNCTION IF EXISTS public.current_user_can_use_conference_rooms();
DROP FUNCTION IF EXISTS public.current_user_can_manage_conference_rooms();

ALTER TABLE IF EXISTS public.cr_bookings DROP CONSTRAINT IF EXISTS cr_bookings_pending_extension_fk;

DROP TABLE IF EXISTS public.cr_booking_history CASCADE;
DROP TABLE IF EXISTS public.cr_notifications CASCADE;
DROP TABLE IF EXISTS public.cr_extension_requests CASCADE;
DROP TABLE IF EXISTS public.cr_booking_participants CASCADE;
DROP TABLE IF EXISTS public.cr_bookings CASCADE;
DROP TABLE IF EXISTS public.cr_rooms CASCADE;

NOTIFY pgrst, 'reload schema';
