-- Rollback: 20261130120000_it_support_separate_masters_by_type.sql
-- Restores shared masters (software+hardware writable by either admin).
-- Hardware-cloned SLA / assignee rows are soft-deleted; software originals kept.

-- Soft-delete hardware clones created by the forward migration
UPDATE public.it_sla_rules
SET deleted_at = coalesce(deleted_at, now()),
    is_active = false,
    updated_at = now()
WHERE support_type = 'hardware'
  AND deleted_at IS NULL;

UPDATE public.it_support_assignees
SET deleted_at = coalesce(deleted_at, now()),
    is_active = false,
    updated_at = now()
WHERE support_type = 'hardware'
  AND deleted_at IS NULL;

-- Restore prior unique indexes (global, not per type)
DROP INDEX IF EXISTS public.uq_it_ticket_categories_type_name_live;
CREATE UNIQUE INDEX IF NOT EXISTS uq_it_ticket_categories_name_live
  ON public.it_ticket_categories (lower(btrim(name)))
  WHERE deleted_at IS NULL;

DROP INDEX IF EXISTS public.uq_it_sla_rules_type_priority_live;
CREATE UNIQUE INDEX IF NOT EXISTS uq_it_sla_rules_priority_live
  ON public.it_sla_rules (priority)
  WHERE deleted_at IS NULL AND is_active = true;

DROP INDEX IF EXISTS public.uq_it_support_assignees_type_profile_live;
CREATE UNIQUE INDEX IF NOT EXISTS uq_it_support_assignees_profile_live
  ON public.it_support_assignees (profile_id)
  WHERE deleted_at IS NULL;

DROP INDEX IF EXISTS public.idx_it_sla_rules_support_type_live;
DROP INDEX IF EXISTS public.idx_it_support_assignees_support_type_live;

-- Restore prior SLA apply (no support_type filter)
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
BEGIN
  SELECT * INTO v_t FROM public.it_tickets WHERE id = p_ticket_id AND deleted_at IS NULL;
  IF v_t.id IS NULL OR v_t.priority IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_rule
  FROM public.it_sla_rules
  WHERE priority = v_t.priority
    AND deleted_at IS NULL
    AND is_active = true
  ORDER BY created_at
  LIMIT 1;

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

-- Restore zero-arg agent list (shared assignees)
DROP FUNCTION IF EXISTS public.it_list_support_agents(text);

CREATE OR REPLACE FUNCTION public.it_list_support_agents()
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
BEGIN
  IF NOT public.current_user_is_it_support_agent()
     AND NOT public.current_user_is_hardware_support_agent() THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.it_support_assignees a
    WHERE a.deleted_at IS NULL AND COALESCE(a.is_active, true) = true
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
        WHERE lower(btrim(s.val)) IN ('itis.helpdesk-agent', 'itis.helpdesk-admin')
           OR lower(btrim(s.val)) LIKE 'itis.helpdesk-agent%'
           OR lower(btrim(s.val)) LIKE 'itis.helpdesk-admin%'
           OR lower(btrim(s.val)) = 'itis.hardware-support'
           OR lower(btrim(s.val)) LIKE 'itis.hardware-support.%'
      )
    )
  ORDER BY p.username NULLS LAST, p.email;
END;
$$;

GRANT EXECUTE ON FUNCTION public.it_list_support_agents() TO authenticated, service_role;

-- Restore shared write policies (either section admin)
DROP POLICY IF EXISTS it_ticket_categories_write ON public.it_ticket_categories;
CREATE POLICY it_ticket_categories_write ON public.it_ticket_categories
  FOR ALL TO authenticated
  USING (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  )
  WITH CHECK (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  );

DROP POLICY IF EXISTS it_ticket_subcategories_write ON public.it_ticket_subcategories;
CREATE POLICY it_ticket_subcategories_write ON public.it_ticket_subcategories
  FOR ALL TO authenticated
  USING (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  )
  WITH CHECK (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  );

DROP POLICY IF EXISTS it_sla_rules_write ON public.it_sla_rules;
CREATE POLICY it_sla_rules_write ON public.it_sla_rules
  FOR ALL TO authenticated
  USING (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  )
  WITH CHECK (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  );

DROP POLICY IF EXISTS it_support_assignees_write ON public.it_support_assignees;
CREATE POLICY it_support_assignees_write ON public.it_support_assignees
  FOR ALL TO authenticated
  USING (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  )
  WITH CHECK (
    public.current_user_is_it_support_admin()
    OR public.current_user_is_hardware_support_admin()
  );

-- Columns retained (nullable restore would break NOT NULL); leave support_type in place.

DROP TRIGGER IF EXISTS trg_it_tickets_enforce_support_type_masters ON public.it_tickets;
DROP FUNCTION IF EXISTS public.it_tickets_enforce_support_type_masters();
