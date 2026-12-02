-- IT Support: separate masters for Software Support vs Hardware Support.
-- Categories already have support_type; this adds the same split for SLA rules
-- and assignees, scopes uniqueness / SLA apply / agent lists, and tightens RLS
-- so edits in one section cannot rewrite the other.
--
-- Existing master rows are kept (tagged software) and cloned into hardware so
-- Hardware queues keep working with independent editable copies.
--
-- TICKET DATA SAFETY (this migration does NOT change ticket rows):
--   - No INSERT / UPDATE / DELETE on public.it_tickets
--   - No changes to ticket comments, attachments, history, CC, or notifications
--   - No backfill of ticket.support_type, category_id, assignee_id, SLA due dates, etc.
--   - it_apply_sla_for_ticket is only redefined (same as before: updates a ticket
--     only when that function is called later by the app, not during migrate)
--   - The enforce trigger is validate-only on future writes; it does not rewrite
--     existing tickets when this migration is applied
--
-- Rollback: supabase/rollbacks/20261130120000_it_support_separate_masters_by_type_down.sql

-- ---------------------------------------------------------------------------
-- Categories: uniqueness per support_type (same name allowed in both sections)
-- ---------------------------------------------------------------------------

DROP INDEX IF EXISTS public.uq_it_ticket_categories_name_live;

CREATE UNIQUE INDEX IF NOT EXISTS uq_it_ticket_categories_type_name_live
  ON public.it_ticket_categories (support_type, lower(btrim(name)))
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- SLA rules: support_type column + hardware clone of existing software rules
-- ---------------------------------------------------------------------------

ALTER TABLE public.it_sla_rules
  ADD COLUMN IF NOT EXISTS support_type text;

UPDATE public.it_sla_rules
SET support_type = 'software'
WHERE support_type IS NULL;

-- Drop global uniqueness before cloning hardware copies of the same priorities.
DROP INDEX IF EXISTS public.uq_it_sla_rules_priority_live;

INSERT INTO public.it_sla_rules (
  name, impact, priority, first_response_mins, resolution_mins, is_active, support_type
)
SELECT
  r.name,
  r.impact,
  r.priority,
  r.first_response_mins,
  r.resolution_mins,
  r.is_active,
  'hardware'
FROM public.it_sla_rules r
WHERE r.deleted_at IS NULL
  AND r.support_type = 'software'
  AND NOT EXISTS (
    SELECT 1
    FROM public.it_sla_rules h
    WHERE h.deleted_at IS NULL
      AND h.support_type = 'hardware'
      AND h.priority = r.priority
  );

ALTER TABLE public.it_sla_rules
  ALTER COLUMN support_type SET DEFAULT 'software',
  ALTER COLUMN support_type SET NOT NULL;

ALTER TABLE public.it_sla_rules
  DROP CONSTRAINT IF EXISTS it_sla_rules_support_type_check;
ALTER TABLE public.it_sla_rules
  ADD CONSTRAINT it_sla_rules_support_type_check
  CHECK (support_type IN ('software', 'hardware'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_it_sla_rules_type_priority_live
  ON public.it_sla_rules (support_type, priority)
  WHERE deleted_at IS NULL AND is_active = true;

CREATE INDEX IF NOT EXISTS idx_it_sla_rules_support_type_live
  ON public.it_sla_rules (support_type)
  WHERE deleted_at IS NULL;

COMMENT ON COLUMN public.it_sla_rules.support_type IS
  'SLA master scoped to Software Support or Hardware Support.';

-- ---------------------------------------------------------------------------
-- Assignees: support_type column + hardware clone of existing software rows
-- ---------------------------------------------------------------------------

ALTER TABLE public.it_support_assignees
  ADD COLUMN IF NOT EXISTS support_type text;

UPDATE public.it_support_assignees
SET support_type = 'software'
WHERE support_type IS NULL;

-- Drop global uniqueness before cloning hardware copies of the same profiles.
DROP INDEX IF EXISTS public.uq_it_support_assignees_profile_live;

INSERT INTO public.it_support_assignees (
  profile_id, display_name, employee_code, is_active, sort_order, support_type
)
SELECT
  a.profile_id,
  a.display_name,
  a.employee_code,
  a.is_active,
  a.sort_order,
  'hardware'
FROM public.it_support_assignees a
WHERE a.deleted_at IS NULL
  AND a.support_type = 'software'
  AND NOT EXISTS (
    SELECT 1
    FROM public.it_support_assignees h
    WHERE h.deleted_at IS NULL
      AND h.support_type = 'hardware'
      AND h.profile_id = a.profile_id
  );

ALTER TABLE public.it_support_assignees
  ALTER COLUMN support_type SET DEFAULT 'software',
  ALTER COLUMN support_type SET NOT NULL;

ALTER TABLE public.it_support_assignees
  DROP CONSTRAINT IF EXISTS it_support_assignees_support_type_check;
ALTER TABLE public.it_support_assignees
  ADD CONSTRAINT it_support_assignees_support_type_check
  CHECK (support_type IN ('software', 'hardware'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_it_support_assignees_type_profile_live
  ON public.it_support_assignees (support_type, profile_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_it_support_assignees_support_type_live
  ON public.it_support_assignees (support_type)
  WHERE deleted_at IS NULL;

COMMENT ON COLUMN public.it_support_assignees.support_type IS
  'Assignee master scoped to Software Support or Hardware Support.';

-- ---------------------------------------------------------------------------
-- Apply SLA using the ticket's support_type (fallback: software rules)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.it_apply_sla_for_ticket(p_ticket_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_t public.it_tickets%ROWTYPE;
  v_rule public.it_sla_rules%ROWTYPE;
  v_base timestamptz;
  v_type text;
BEGIN
  SELECT * INTO v_t FROM public.it_tickets WHERE id = p_ticket_id AND deleted_at IS NULL;
  IF v_t.id IS NULL OR v_t.priority IS NULL THEN
    RETURN;
  END IF;

  v_type := lower(btrim(coalesce(v_t.support_type, 'software')));
  IF v_type NOT IN ('software', 'hardware') THEN
    v_type := 'software';
  END IF;

  SELECT * INTO v_rule
  FROM public.it_sla_rules
  WHERE priority = v_t.priority
    AND support_type = v_type
    AND deleted_at IS NULL
    AND is_active = true
  ORDER BY created_at
  LIMIT 1;

  -- Safety net if hardware rules were never cloned
  IF v_rule.id IS NULL AND v_type = 'hardware' THEN
    SELECT * INTO v_rule
    FROM public.it_sla_rules
    WHERE priority = v_t.priority
      AND support_type = 'software'
      AND deleted_at IS NULL
      AND is_active = true
    ORDER BY created_at
    LIMIT 1;
  END IF;

  IF v_rule.id IS NULL THEN
    RETURN;
  END IF;

  v_base := coalesce(v_t.created_at, now());

  UPDATE public.it_tickets
  SET
    first_response_due_at = CASE
      WHEN first_responded_at IS NULL THEN v_base + make_interval(mins => v_rule.first_response_mins)
      ELSE first_response_due_at
    END,
    resolution_due_at = v_base
      + make_interval(mins => v_rule.resolution_mins)
      + make_interval(mins => coalesce(sla_paused_total_mins, 0)),
    updated_at = now()
  WHERE id = p_ticket_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.it_apply_sla_for_ticket(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Assignee picker: optional support_type filter
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.it_list_support_agents();
DROP FUNCTION IF EXISTS public.it_list_support_agents(text);

CREATE OR REPLACE FUNCTION public.it_list_support_agents(p_support_type text DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  username text,
  email text,
  employee_code text,
  role text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_type text := lower(btrim(coalesce(p_support_type, '')));
BEGIN
  IF NOT public.current_user_is_it_support_agent()
     AND NOT public.current_user_is_hardware_support_agent() THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;

  IF v_type <> '' AND v_type NOT IN ('software', 'hardware') THEN
    v_type := NULL;
  END IF;
  IF v_type = '' THEN
    v_type := NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.it_support_assignees a
    WHERE a.deleted_at IS NULL
      AND COALESCE(a.is_active, true) = true
      AND (v_type IS NULL OR a.support_type = v_type)
  ) THEN
    RETURN QUERY
    SELECT
      a.profile_id AS id,
      a.display_name AS username,
      p.email,
      a.employee_code,
      p.role
    FROM public.it_support_assignees a
    JOIN public.profiles p ON p.id = a.profile_id
    WHERE a.deleted_at IS NULL
      AND COALESCE(a.is_active, true) = true
      AND coalesce(p.is_active, true) = true
      AND (v_type IS NULL OR a.support_type = v_type)
    ORDER BY a.sort_order ASC NULLS LAST, a.display_name ASC NULLS LAST;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p.id, p.username, p.email, p.employee_code, p.role
  FROM public.profiles p
  WHERE coalesce(p.is_active, true) = true
    AND (
      replace(lower(btrim(coalesce(p.role, ''))), ' ', '_') IN ('super_admin', 'super_admin_pro')
      OR COALESCE(p.allowed_modules, '[]'::jsonb) ? 'itIs'
      OR COALESCE(p.allowed_modules, '[]'::jsonb) ? 'itis'
      OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(COALESCE(p.allowed_sub_modules, '[]'::jsonb)) s(val)
        WHERE
          CASE
            WHEN v_type = 'hardware' THEN
              lower(btrim(s.val)) = 'itis.hardware-support'
              OR lower(btrim(s.val)) LIKE 'itis.hardware-support.%'
            WHEN v_type = 'software' THEN
              lower(btrim(s.val)) IN ('itis.helpdesk-agent', 'itis.helpdesk-admin')
              OR lower(btrim(s.val)) LIKE 'itis.helpdesk-agent%'
              OR lower(btrim(s.val)) LIKE 'itis.helpdesk-admin%'
            ELSE
              lower(btrim(s.val)) IN ('itis.helpdesk-agent', 'itis.helpdesk-admin')
              OR lower(btrim(s.val)) LIKE 'itis.helpdesk-agent%'
              OR lower(btrim(s.val)) LIKE 'itis.helpdesk-admin%'
              OR lower(btrim(s.val)) = 'itis.hardware-support'
              OR lower(btrim(s.val)) LIKE 'itis.hardware-support.%'
          END
      )
    )
  ORDER BY p.username NULLS LAST, p.email;
END;
$$;

COMMENT ON FUNCTION public.it_list_support_agents(text) IS
  'Assigned-to options from it_support_assignees, optionally filtered by support_type.';

GRANT EXECUTE ON FUNCTION public.it_list_support_agents(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RLS: section admins may only write their own support_type rows
-- (Super Admin / full itIs still pass both admin helpers.)
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS it_ticket_categories_write ON public.it_ticket_categories;
CREATE POLICY it_ticket_categories_write ON public.it_ticket_categories
  FOR ALL TO authenticated
  USING (
    (
      support_type = 'software'
      AND public.current_user_is_it_support_admin()
    )
    OR (
      support_type = 'hardware'
      AND public.current_user_is_hardware_support_admin()
    )
  )
  WITH CHECK (
    (
      support_type = 'software'
      AND public.current_user_is_it_support_admin()
    )
    OR (
      support_type = 'hardware'
      AND public.current_user_is_hardware_support_admin()
    )
  );

DROP POLICY IF EXISTS it_ticket_subcategories_write ON public.it_ticket_subcategories;
CREATE POLICY it_ticket_subcategories_write ON public.it_ticket_subcategories
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.it_ticket_categories c
      WHERE c.id = it_ticket_subcategories.category_id
        AND (
          (
            c.support_type = 'software'
            AND public.current_user_is_it_support_admin()
          )
          OR (
            c.support_type = 'hardware'
            AND public.current_user_is_hardware_support_admin()
          )
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.it_ticket_categories c
      WHERE c.id = category_id
        AND (
          (
            c.support_type = 'software'
            AND public.current_user_is_it_support_admin()
          )
          OR (
            c.support_type = 'hardware'
            AND public.current_user_is_hardware_support_admin()
          )
        )
    )
  );

DROP POLICY IF EXISTS it_sla_rules_write ON public.it_sla_rules;
CREATE POLICY it_sla_rules_write ON public.it_sla_rules
  FOR ALL TO authenticated
  USING (
    (
      support_type = 'software'
      AND public.current_user_is_it_support_admin()
    )
    OR (
      support_type = 'hardware'
      AND public.current_user_is_hardware_support_admin()
    )
  )
  WITH CHECK (
    (
      support_type = 'software'
      AND public.current_user_is_it_support_admin()
    )
    OR (
      support_type = 'hardware'
      AND public.current_user_is_hardware_support_admin()
    )
  );

DROP POLICY IF EXISTS it_support_assignees_write ON public.it_support_assignees;
CREATE POLICY it_support_assignees_write ON public.it_support_assignees
  FOR ALL TO authenticated
  USING (
    (
      support_type = 'software'
      AND public.current_user_is_it_support_admin()
    )
    OR (
      support_type = 'hardware'
      AND public.current_user_is_hardware_support_admin()
    )
  )
  WITH CHECK (
    (
      support_type = 'software'
      AND public.current_user_is_it_support_admin()
    )
    OR (
      support_type = 'hardware'
      AND public.current_user_is_hardware_support_admin()
    )
  );

-- ---------------------------------------------------------------------------
-- Future-write guard only: reject cross-section category / subcategory.
-- Does not mutate ticket columns; does not run against existing rows on migrate.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.it_tickets_enforce_support_type_masters()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_cat_type text;
  v_sub_cat uuid;
BEGIN
  -- Validate only — never rewrite NEW.support_type or other ticket fields.
  IF NEW.support_type IS NULL OR NEW.support_type NOT IN ('software', 'hardware') THEN
    RAISE EXCEPTION 'support_type must be software or hardware';
  END IF;

  IF NEW.category_id IS NOT NULL THEN
    SELECT c.support_type INTO v_cat_type
    FROM public.it_ticket_categories c
    WHERE c.id = NEW.category_id
      AND c.deleted_at IS NULL;
    IF v_cat_type IS NULL THEN
      RAISE EXCEPTION 'Issue type was not found or is inactive';
    END IF;
    IF v_cat_type IS DISTINCT FROM NEW.support_type THEN
      RAISE EXCEPTION 'Issue type belongs to a different support section';
    END IF;
  END IF;

  IF NEW.subcategory_id IS NOT NULL THEN
    SELECT s.category_id INTO v_sub_cat
    FROM public.it_ticket_subcategories s
    WHERE s.id = NEW.subcategory_id
      AND s.deleted_at IS NULL;
    IF v_sub_cat IS NULL THEN
      RAISE EXCEPTION 'Subcategory was not found or is inactive';
    END IF;
    IF NEW.category_id IS NOT NULL AND v_sub_cat IS DISTINCT FROM NEW.category_id THEN
      RAISE EXCEPTION 'Subcategory does not belong to the selected issue type';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_it_tickets_enforce_support_type_masters ON public.it_tickets;
CREATE TRIGGER trg_it_tickets_enforce_support_type_masters
  BEFORE INSERT OR UPDATE OF category_id, subcategory_id, support_type
  ON public.it_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.it_tickets_enforce_support_type_masters();
