-- Rollback: IT Support activity notifications / view tracking

DROP TRIGGER IF EXISTS trg_it_ticket_comments_activity_notify ON public.it_ticket_comments;
DROP TRIGGER IF EXISTS trg_it_tickets_activity_notify ON public.it_tickets;

DROP FUNCTION IF EXISTS public.it_mark_all_notifications_read();
DROP FUNCTION IF EXISTS public.it_list_unread_ticket_ids();
DROP FUNCTION IF EXISTS public.it_count_unread_notifications();
DROP FUNCTION IF EXISTS public.it_mark_ticket_viewed(uuid);
DROP FUNCTION IF EXISTS public.it_ticket_comments_activity_notify();
DROP FUNCTION IF EXISTS public.it_tickets_activity_notify();
DROP FUNCTION IF EXISTS public.it_ticket_notify_recipients(uuid, uuid, boolean, boolean, boolean);
DROP FUNCTION IF EXISTS public.it_insert_notification(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.it_priority_label(text);
DROP FUNCTION IF EXISTS public.it_status_label(text);

DROP POLICY IF EXISTS it_ticket_views_select ON public.it_ticket_views;
DROP POLICY IF EXISTS it_ticket_views_insert ON public.it_ticket_views;
DROP POLICY IF EXISTS it_ticket_views_update ON public.it_ticket_views;
DROP TABLE IF EXISTS public.it_ticket_views;
