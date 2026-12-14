-- Site Ledger / shared access helpers exactly as defined in PRODUCTION, captured read-only on 2026-12-13
-- (pg_get_functiondef). Test fixture only: loaded into PGlite to prove the P&L key does not make a user a
-- Site Ledger finance admin. Never applied to a real database.

CREATE OR REPLACE FUNCTION public.is_current_user_admin()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role IN ('super_admin', 'super_admin_pro', 'admin')
  );
$function$;

CREATE OR REPLACE FUNCTION public.profile_text_array(profile_row profiles, col text)
 RETURNS jsonb LANGUAGE sql STABLE
AS $function$
  SELECT CASE
    WHEN jsonb_typeof(to_jsonb(profile_row) -> col) = 'array' THEN to_jsonb(profile_row) -> col
    ELSE '[]'::jsonb
  END
$function$;

CREATE OR REPLACE FUNCTION public.current_user_can_access_module(module_key text)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off'
AS $function$
  WITH requested AS (SELECT public.normalize_erp_module_key(module_key) AS key)
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    CROSS JOIN requested r
    WHERE p.id = auth.uid()
      AND auth.uid() IS NOT NULL
      AND r.key <> ''
      AND (
        public.normalize_erp_role(p.role) IN ('super_admin', 'super_admin_pro')
        OR (public.normalize_erp_role(p.role) = 'admin' AND r.key NOT IN ('usermanagement', 'softwaresubscriptions'))
        OR public.normalize_erp_module_key(p.team) = r.key
        OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(public.profile_text_array(p, 'allowed_modules')) AS m(value)
                   WHERE public.normalize_erp_module_key(m.value) = r.key)
        OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(public.profile_text_array(p, 'allowed_sub_modules')) AS s(value)
                   WHERE public.normalize_erp_module_key(split_part(s.value, '.', 1)) = r.key)
      )
  );
$function$;

CREATE OR REPLACE FUNCTION finance.current_user_has_finance_admin()
 RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off'
AS $function$
BEGIN
  IF public.is_current_user_admin() THEN
    RETURN true;
  END IF;
  IF public.current_user_can_access_module('finance') THEN
    RETURN true;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid()
      AND (
        public.normalize_erp_role(p.role) = 'admin'
        OR lower(btrim(coalesce(p.team, ''))) IN ('finance', 'finance/accounts')
        OR (p.allowed_modules IS NOT NULL AND p.allowed_modules @> '"finance"'::jsonb)
      )
  ) THEN
    RETURN true;
  END IF;
  IF auth.uid() IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()) THEN
    RETURN true;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.role IS NULL AND p.team IS NULL
      AND (p.allowed_modules IS NULL OR p.allowed_modules = '[]'::jsonb)
  ) THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$function$;

GRANT EXECUTE ON FUNCTION finance.current_user_has_finance_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_can_access_module(text) TO authenticated;
