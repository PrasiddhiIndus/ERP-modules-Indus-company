-- IT Support: activity notifications for raisers & assignees, view tracking, read-on-view.
-- Does not change ticket workflows, permissions, or unrelated modules.

-- ── Viewed / unviewed tracking ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.it_ticket_views (
  ticket_id      uuid NOT NULL REFERENCES public.it_tickets(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_viewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_it_ticket_views_user
  ON public.it_ticket_views (user_id, last_viewed_at DESC);

ALTER TABLE public.it_ticket_views ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS it_ticket_views_select ON public.it_ticket_views;
CREATE POLICY it_ticket_views_select ON public.it_ticket_views
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS it_ticket_views_insert ON public.it_ticket_views;
CREATE POLICY it_ticket_views_insert ON public.it_ticket_views
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS it_ticket_views_update ON public.it_ticket_views;
CREATE POLICY it_ticket_views_update ON public.it_ticket_views
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE ON public.it_ticket_views TO authenticated;

-- ── Helpers ──────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.it_status_label(p_status text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE lower(btrim(coalesce(p_status, '')))
    WHEN 'new' THEN 'New'
    WHEN 'open' THEN 'Open'
    WHEN 'in_progress' THEN 'In progress'
    WHEN 'on_hold' THEN 'On hold'
    WHEN 'resolved' THEN 'Resolved'
    WHEN 'closed' THEN 'Closed'
    WHEN 'reopened' THEN 'Reopened'
    ELSE initcap(replace(coalesce(p_status, 'updated'), '_', ' '))
  END;
$$;

CREATE OR REPLACE FUNCTION public.it_priority_label(p_priority text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE lower(btrim(coalesce(p_priority, '')))
    WHEN 'critical' THEN 'Critical'
    WHEN 'high' THEN 'High'
    WHEN 'medium' THEN 'Medium'
    WHEN 'low' THEN 'Low'
    ELSE initcap(coalesce(p_priority, 'updated'))
  END;
$$;

-- Insert one notification with short-window dedupe (avoids double fires from assign+status, SLA, etc.)
CREATE OR REPLACE FUNCTION public.it_insert_notification(
  p_user_id uuid,
  p_ticket_id uuid,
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
    SELECT 1
    FROM public.it_notifications n
    WHERE n.user_id = p_user_id
      AND n.ticket_id IS NOT DISTINCT FROM p_ticket_id
      AND n.type = coalesce(p_type, 'info')
      AND n.title = coalesce(p_title, '')
      AND n.deleted_at IS NULL
      AND n.created_at > now() - interval '90 seconds'
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.it_notifications (user_id, ticket_id, type, title, body)
  VALUES (
    p_user_id,
    p_ticket_id,
    coalesce(nullif(btrim(p_type), ''), 'info'),
    left(coalesce(p_title, 'Ticket update'), 200),
    CASE WHEN p_body IS NULL THEN NULL ELSE left(p_body, 400) END
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.it_insert_notification(uuid, uuid, text, text, text) TO authenticated, service_role;

-- Stakeholder recipients for a ticket (requester, assignee, optional CC), excluding actor.
CREATE OR REPLACE FUNCTION public.it_ticket_notify_recipients(
  p_ticket_id uuid,
  p_exclude_user_id uuid DEFAULT NULL,
  p_include_requester boolean DEFAULT true,
  p_include_assignee boolean DEFAULT true,
  p_include_cc boolean DEFAULT true
)
RETURNS TABLE (user_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT DISTINCT x.uid
  FROM (
    SELECT t.requester_id AS uid
    FROM public.it_tickets t
    WHERE t.id = p_ticket_id
      AND p_include_requester
      AND t.requester_id IS NOT NULL
    UNION ALL
    SELECT t.assignee_id
    FROM public.it_tickets t
    WHERE t.id = p_ticket_id
      AND p_include_assignee
      AND t.assignee_id IS NOT NULL
    UNION ALL
    SELECT c.user_id
    FROM public.it_ticket_cc c
    WHERE c.ticket_id = p_ticket_id
      AND p_include_cc
      AND c.user_id IS NOT NULL
  ) x(uid)
  WHERE x.uid IS NOT NULL
    AND x.uid IS DISTINCT FROM p_exclude_user_id;
$$;

GRANT EXECUTE ON FUNCTION public.it_ticket_notify_recipients(uuid, uuid, boolean, boolean, boolean)
  TO authenticated, service_role;

-- ── Ticket activity trigger (assign / status / priority) ─────────────────────

CREATE OR REPLACE FUNCTION public.it_tickets_activity_notify()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_skip_status boolean := false;
  v_title text;
  v_body text;
  v_type text;
  r uuid;
  v_assignee_name text;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Assignment / reassignment / unassign
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
    -- Tell the previous assignee they were removed (unless they made the change)
    IF OLD.assignee_id IS NOT NULL
       AND OLD.assignee_id IS DISTINCT FROM v_actor
       AND OLD.assignee_id IS DISTINCT FROM NEW.assignee_id THEN
      PERFORM public.it_insert_notification(
        OLD.assignee_id,
        NEW.id,
        'assigned',
        format(
          CASE WHEN NEW.assignee_id IS NULL THEN 'Unassigned: %s' ELSE 'Reassigned: %s' END,
          NEW.ticket_no
        ),
        left(coalesce(NEW.title, 'You are no longer assigned to this ticket.'), 200)
      );
    END IF;

    IF NEW.assignee_id IS NOT NULL THEN
      SELECT coalesce(nullif(btrim(p.username), ''), nullif(btrim(p.email), ''), 'Support')
      INTO v_assignee_name
      FROM public.profiles p
      WHERE p.id = NEW.assignee_id;

      IF NEW.assignee_id IS DISTINCT FROM v_actor THEN
        PERFORM public.it_insert_notification(
          NEW.assignee_id,
          NEW.id,
          'assigned',
          format('Assigned: %s', NEW.ticket_no),
          left(coalesce(NEW.title, 'A ticket was assigned to you.'), 200)
        );
      END IF;

      FOR r IN
        SELECT u.user_id
        FROM public.it_ticket_notify_recipients(
          NEW.id, v_actor,
          true,  -- requester
          false, -- assignee (already notified above)
          true   -- CC
        ) u
      LOOP
        IF r IS DISTINCT FROM NEW.assignee_id THEN
          PERFORM public.it_insert_notification(
            r,
            NEW.id,
            'assigned',
            format('Ticket %s assigned', NEW.ticket_no),
            left(
              format('Assigned to %s. %s', coalesce(v_assignee_name, 'support'), coalesce(NEW.title, '')),
              200
            )
          );
        END IF;
      END LOOP;
    ELSE
      -- Unassigned — requester + CC
      FOR r IN
        SELECT u.user_id
        FROM public.it_ticket_notify_recipients(NEW.id, v_actor, true, false, true) u
      LOOP
        PERFORM public.it_insert_notification(
          r,
          NEW.id,
          'assigned',
          format('Ticket %s unassigned', NEW.ticket_no),
          left(coalesce(NEW.title, 'The assignee was cleared.'), 200)
        );
      END LOOP;
    END IF;

    -- Assign often also flips new → open; avoid a second noisy status ping.
    IF OLD.status = 'new' AND NEW.status = 'open' THEN
      v_skip_status := true;
    END IF;
  END IF;

  -- Status changes (skip auto-close — SLA cron already notifies requester with a clear message)
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT v_skip_status THEN
    IF NEW.status = 'closed'
       AND coalesce(NEW.last_status_remark, '') ILIKE 'Auto-closed%' THEN
      NULL; -- keep SLA auto-close notification only
    ELSE
      v_type := CASE NEW.status
        WHEN 'resolved' THEN 'resolved'
        WHEN 'closed' THEN 'closed'
        WHEN 'reopened' THEN 'reopened'
        WHEN 'on_hold' THEN 'on_hold'
        ELSE 'status'
      END;

      v_title := CASE NEW.status
        WHEN 'resolved' THEN format('Ticket %s resolved', NEW.ticket_no)
        WHEN 'closed' THEN format('Ticket %s closed', NEW.ticket_no)
        WHEN 'reopened' THEN format('Ticket %s reopened', NEW.ticket_no)
        WHEN 'on_hold' THEN format('Ticket %s on hold', NEW.ticket_no)
        ELSE format('Ticket %s → %s', NEW.ticket_no, public.it_status_label(NEW.status))
      END;

      v_body := left(
        coalesce(
          nullif(btrim(NEW.last_status_remark), ''),
          format(
            'Status changed from %s to %s.',
            public.it_status_label(OLD.status),
            public.it_status_label(NEW.status)
          )
        ),
        200
      );

      FOR r IN
        SELECT u.user_id
        FROM public.it_ticket_notify_recipients(NEW.id, v_actor, true, true, true) u
      LOOP
        PERFORM public.it_insert_notification(r, NEW.id, v_type, v_title, v_body);
      END LOOP;
    END IF;
  END IF;

  -- Priority change — assignee + requester only (not CC) to limit noise
  IF NEW.priority IS DISTINCT FROM OLD.priority
     AND coalesce(nullif(btrim(NEW.priority), ''), '') <> '' THEN
    v_title := format('Priority updated on %s', NEW.ticket_no);
    v_body := left(
      format(
        'Priority set to %s%s.',
        public.it_priority_label(NEW.priority),
        CASE
          WHEN OLD.priority IS NOT NULL AND btrim(OLD.priority) <> ''
            THEN format(' (was %s)', public.it_priority_label(OLD.priority))
          ELSE ''
        END
      ),
      200
    );

    FOR r IN
      SELECT u.user_id
      FROM public.it_ticket_notify_recipients(NEW.id, v_actor, true, true, false) u
    LOOP
      PERFORM public.it_insert_notification(r, NEW.id, 'priority', v_title, v_body);
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_it_tickets_activity_notify ON public.it_tickets;
CREATE TRIGGER trg_it_tickets_activity_notify
  AFTER UPDATE OF assignee_id, status, priority, last_status_remark ON public.it_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.it_tickets_activity_notify();

-- ── Comment / reply notifications ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.it_ticket_comments_activity_notify()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_actor uuid := coalesce(NEW.author_id, auth.uid());
  v_ticket public.it_tickets%ROWTYPE;
  v_snippet text;
  v_title text;
  v_body text;
  r uuid;
BEGIN
  SELECT * INTO v_ticket
  FROM public.it_tickets t
  WHERE t.id = NEW.ticket_id
    AND t.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  v_snippet := left(
    btrim(
      regexp_replace(
        regexp_replace(coalesce(NEW.body, ''), '<[^>]+>', ' ', 'g'),
        '\s+',
        ' ',
        'g'
      )
    ),
    160
  );
  IF v_snippet = '' THEN
    v_snippet := 'New activity on this ticket.';
  END IF;

  IF NEW.is_internal THEN
    -- Internal notes: assignee only (not raiser / CC)
    IF v_ticket.assignee_id IS NOT NULL
       AND v_ticket.assignee_id IS DISTINCT FROM v_actor THEN
      PERFORM public.it_insert_notification(
        v_ticket.assignee_id,
        v_ticket.id,
        'internal_note',
        format('Internal note on %s', v_ticket.ticket_no),
        v_snippet
      );
    END IF;
    RETURN NEW;
  END IF;

  v_title := format('New reply on %s', v_ticket.ticket_no);
  v_body := v_snippet;

  FOR r IN
    SELECT u.user_id
    FROM public.it_ticket_notify_recipients(v_ticket.id, v_actor, true, true, true) u
  LOOP
    PERFORM public.it_insert_notification(r, v_ticket.id, 'comment', v_title, v_body);
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_it_ticket_comments_activity_notify ON public.it_ticket_comments;
CREATE TRIGGER trg_it_ticket_comments_activity_notify
  AFTER INSERT ON public.it_ticket_comments
  FOR EACH ROW
  EXECUTE FUNCTION public.it_ticket_comments_activity_notify();

-- ── Mark ticket viewed → upsert view + mark related notifications read ───────

CREATE OR REPLACE FUNCTION public.it_mark_ticket_viewed(p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_marked int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_ticket_id IS NULL THEN
    RAISE EXCEPTION 'Ticket is required';
  END IF;

  -- Caller must be able to see the ticket (requester, CC, assignee, or agent/admin)
  IF NOT EXISTS (
    SELECT 1
    FROM public.it_tickets t
    WHERE t.id = p_ticket_id
      AND t.deleted_at IS NULL
      AND (
        t.requester_id = v_uid
        OR t.assignee_id = v_uid
        OR EXISTS (
          SELECT 1 FROM public.it_ticket_cc c
          WHERE c.ticket_id = t.id AND c.user_id = v_uid
        )
        OR public.current_user_is_it_support_agent()
        OR public.current_user_is_it_support_admin()
        OR public.current_user_is_hardware_support_agent()
        OR public.current_user_can_access_hardware_ticket_detail()
        OR replace(lower(btrim(coalesce(
             (SELECT role FROM public.profiles WHERE id = v_uid), ''
           ))), ' ', '_') IN ('super_admin', 'super_admin_pro')
        OR EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id = v_uid
            AND (
              COALESCE(p.allowed_modules, '[]'::jsonb) ? 'itIs'
              OR COALESCE(p.allowed_modules, '[]'::jsonb) ? 'itis'
            )
        )
      )
  ) THEN
    RAISE EXCEPTION 'Ticket not found or access denied';
  END IF;

  INSERT INTO public.it_ticket_views (ticket_id, user_id, last_viewed_at)
  VALUES (p_ticket_id, v_uid, now())
  ON CONFLICT (ticket_id, user_id)
  DO UPDATE SET last_viewed_at = excluded.last_viewed_at;

  UPDATE public.it_notifications
  SET is_read = true
  WHERE user_id = v_uid
    AND ticket_id = p_ticket_id
    AND is_read = false
    AND deleted_at IS NULL;

  GET DIAGNOSTICS v_marked = ROW_COUNT;

  RETURN jsonb_build_object(
    'ok', true,
    'ticket_id', p_ticket_id,
    'marked_read', v_marked,
    'viewed_at', now()
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.it_mark_ticket_viewed(uuid) TO authenticated;

-- Accurate unread count (not limited by list page size)
CREATE OR REPLACE FUNCTION public.it_count_unread_notifications()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT coalesce(
    (
      SELECT count(*)::int
      FROM public.it_notifications n
      WHERE n.user_id = auth.uid()
        AND n.is_read = false
        AND n.deleted_at IS NULL
    ),
    0
  );
$$;

GRANT EXECUTE ON FUNCTION public.it_count_unread_notifications() TO authenticated;

-- Ticket ids with unread notifications (for list badges)
CREATE OR REPLACE FUNCTION public.it_list_unread_ticket_ids()
RETURNS TABLE (ticket_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
  SELECT DISTINCT n.ticket_id
  FROM public.it_notifications n
  WHERE n.user_id = auth.uid()
    AND n.is_read = false
    AND n.deleted_at IS NULL
    AND n.ticket_id IS NOT NULL;
$$;

GRANT EXECUTE ON FUNCTION public.it_list_unread_ticket_ids() TO authenticated;

-- Mark all notifications read for the current user
CREATE OR REPLACE FUNCTION public.it_mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_n int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  UPDATE public.it_notifications
  SET is_read = true
  WHERE user_id = v_uid
    AND is_read = false
    AND deleted_at IS NULL;

  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

GRANT EXECUTE ON FUNCTION public.it_mark_all_notifications_read() TO authenticated;
