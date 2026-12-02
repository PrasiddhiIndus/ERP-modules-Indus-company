-- My Tickets: filter by Software / Hardware support_type so each section
-- only lists tickets for the currently selected support type.

DROP FUNCTION IF EXISTS public.it_list_my_tickets(text, text);
DROP FUNCTION IF EXISTS public.it_list_my_tickets(text, text, text);

CREATE OR REPLACE FUNCTION public.it_list_my_tickets(
  p_search text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_support_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_like text;
  v_type text := lower(btrim(coalesce(p_support_type, '')));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF v_type <> '' AND v_type NOT IN ('software', 'hardware') THEN
    RAISE EXCEPTION 'support_type must be software or hardware';
  END IF;

  IF NULLIF(btrim(coalesce(p_search, '')), '') IS NOT NULL THEN
    v_like := '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  RETURN COALESCE(
    (
      SELECT jsonb_agg(row_to_json(x)::jsonb ORDER BY x.created_at DESC)
      FROM (
        SELECT
          t.id,
          t.ticket_no,
          t.title,
          t.description,
          t.category_id,
          t.subcategory_id,
          t.requester_id,
          t.requester_employee_code,
          t.requester_department,
          t.requester_display_name,
          t.assignee_display_name,
          t.erp_module_key,
          t.erp_module_label,
          t.erp_submodule_key,
          t.erp_submodule_label,
          t.support_type,
          t.impact,
          t.priority,
          t.status,
          t.assignee_id,
          t.created_at,
          t.updated_at,
          t.resolved_at,
          t.closed_at,
          CASE
            WHEN t.requester_id = v_uid THEN 'requester'
            ELSE 'cc'
          END AS viewer_role,
          (
            SELECT jsonb_build_object('id', c.id, 'name', c.name, 'support_type', c.support_type)
            FROM public.it_ticket_categories c
            WHERE c.id = t.category_id
          ) AS category
        FROM public.it_tickets t
        WHERE t.deleted_at IS NULL
          AND (
            t.requester_id = v_uid
            OR EXISTS (
              SELECT 1 FROM public.it_ticket_cc cc
              WHERE cc.ticket_id = t.id AND cc.user_id = v_uid
            )
          )
          AND (
            v_type = ''
            OR lower(btrim(coalesce(t.support_type, 'software'))) = v_type
          )
          AND (
            NULLIF(btrim(coalesce(p_status, '')), '') IS NULL
            OR t.status = btrim(p_status)
          )
          AND (
            v_like IS NULL
            OR t.title ILIKE v_like ESCAPE '\'
            OR t.ticket_no ILIKE v_like ESCAPE '\'
            OR coalesce(t.erp_module_label, '') ILIKE v_like ESCAPE '\'
            OR coalesce(t.erp_submodule_label, '') ILIKE v_like ESCAPE '\'
          )
      ) x
    ),
    '[]'::jsonb
  );
END;
$$;

COMMENT ON FUNCTION public.it_list_my_tickets(text, text, text) IS
  'Tickets raised by or CC’d to the current user, optionally filtered by support_type (software|hardware).';

GRANT EXECUTE ON FUNCTION public.it_list_my_tickets(text, text, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
