-- Soft-delete an IT Support category within one support section only.
-- Blocks delete when any live ticket still references the category.
-- Does not modify ticket rows (only masters: category + its subcategories).
--
-- Rollback: supabase/rollbacks/20261130130000_it_support_soft_delete_category_down.sql

CREATE OR REPLACE FUNCTION public.it_soft_delete_category(
  p_category_id uuid,
  p_support_type text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET row_security = off
AS $$
DECLARE
  v_type text := lower(btrim(coalesce(p_support_type, '')));
  v_cat public.it_ticket_categories%ROWTYPE;
  v_ticket_count bigint := 0;
  v_sub_count int := 0;
  v_now timestamptz := now();
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_category_id IS NULL THEN
    RAISE EXCEPTION 'Category is required';
  END IF;

  IF v_type NOT IN ('software', 'hardware') THEN
    RAISE EXCEPTION 'support_type must be software or hardware';
  END IF;

  IF v_type = 'software' THEN
    IF NOT public.current_user_is_it_support_admin() THEN
      RAISE EXCEPTION 'You do not have permission to delete Software Support categories';
    END IF;
  ELSE
    IF NOT public.current_user_is_hardware_support_admin() THEN
      RAISE EXCEPTION 'You do not have permission to delete Hardware Support categories';
    END IF;
  END IF;

  SELECT * INTO v_cat
  FROM public.it_ticket_categories c
  WHERE c.id = p_category_id;

  IF v_cat.id IS NULL THEN
    RAISE EXCEPTION 'Category was not found';
  END IF;

  IF v_cat.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Category is already deleted';
  END IF;

  IF lower(btrim(coalesce(v_cat.support_type, ''))) IS DISTINCT FROM v_type THEN
    RAISE EXCEPTION 'This category belongs to a different support section';
  END IF;

  SELECT count(*)::bigint
    INTO v_ticket_count
  FROM public.it_tickets t
  WHERE t.deleted_at IS NULL
    AND t.category_id = p_category_id;

  IF v_ticket_count > 0 THEN
    RAISE EXCEPTION
      'Cannot delete "%" — % ticket(s) still use this category. Keep it, or deactivate it instead.',
      v_cat.name,
      v_ticket_count;
  END IF;

  UPDATE public.it_ticket_subcategories s
  SET
    deleted_at = coalesce(s.deleted_at, v_now),
    is_active = false,
    updated_at = v_now
  WHERE s.category_id = p_category_id
    AND s.deleted_at IS NULL;

  GET DIAGNOSTICS v_sub_count = ROW_COUNT;

  UPDATE public.it_ticket_categories c
  SET
    deleted_at = v_now,
    is_active = false,
    updated_at = v_now
  WHERE c.id = p_category_id
    AND c.support_type = v_type
    AND c.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Category could not be deleted';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'category_id', p_category_id,
    'support_type', v_type,
    'name', v_cat.name,
    'subcategories_removed', v_sub_count
  );
END;
$$;

COMMENT ON FUNCTION public.it_soft_delete_category(uuid, text) IS
  'Soft-delete a category (and its subcategories) for one support section; blocked when live tickets reference it. Never updates tickets.';

GRANT EXECUTE ON FUNCTION public.it_soft_delete_category(uuid, text) TO authenticated, service_role;
