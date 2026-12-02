-- Rollback for 20261202140000_marketing_po_at_glance.sql.
-- Restores oc_dept_signature_file and the oc_mail_thread department CHECK to their earlier versions,
-- then drops every Marketing PO At Glance table and function.
-- WARNING: deletes every Marketing PO At Glance record, its sign-off assignment and its email-thread rows.

CREATE OR REPLACE FUNCTION public.oc_dept_signature_file(p_department text, p_oc_id uuid, p_slot text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid;
  v_slot text := upper(btrim(coalesce(p_slot, '')));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Please sign in.' USING ERRCODE = '42501';
  END IF;

  IF p_department = 'iev' THEN
    IF NOT public.oc_current_user_has_access() AND NOT public.finance_po_current_user_has_master_access() THEN
      RAISE EXCEPTION 'You do not have access to IEV PO At Glance.' USING ERRCODE = '42501';
    END IF;
    SELECT s.signed_user_id INTO v_user
      FROM public.oc_signoff s
     WHERE s.oc_id = p_oc_id AND s.slot = v_slot AND nullif(btrim(s.signed_by), '') IS NOT NULL;
  ELSIF p_department = 'maintenance' THEN
    IF NOT public.mm_oc_current_user_has_access() AND NOT public.finance_po_current_user_has_master_access() THEN
      RAISE EXCEPTION 'You do not have access to Maintenance PO At Glance.' USING ERRCODE = '42501';
    END IF;
    SELECT s.signed_user_id INTO v_user
      FROM public.mm_oc_signoff s
     WHERE s.oc_id = p_oc_id AND s.slot = v_slot AND nullif(btrim(s.signed_by), '') IS NOT NULL;
  ELSIF p_department = 'rm' THEN
    IF NOT public.rm_oc_current_user_has_access() AND NOT public.finance_po_current_user_has_master_access() THEN
      RAISE EXCEPTION 'You do not have access to R&M PO At Glance.' USING ERRCODE = '42501';
    END IF;
    SELECT s.signed_user_id INTO v_user
      FROM public.rm_oc_signoff s
     WHERE s.oc_id = p_oc_id AND s.slot = v_slot AND nullif(btrim(s.signed_by), '') IS NOT NULL;
  ELSE
    RAISE EXCEPTION 'Unknown department.' USING ERRCODE = '22023';
  END IF;

  -- Same lookup Projects uses (Indus One signature first, then the Employee Master signature document).
  RETURN public.pj_oc_user_signature(v_user);
END;
$$;

COMMENT ON FUNCTION public.oc_dept_signature_file(text, uuid, text) IS
  'PO At Glance (iev / maintenance / rm): signature file of the login that signed one saved sign-off box.';

REVOKE ALL ON FUNCTION public.oc_dept_signature_file(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.oc_dept_signature_file(text, uuid, text) TO authenticated, service_role;

DELETE FROM public.oc_mail_thread WHERE department = 'marketing';
ALTER TABLE public.oc_mail_thread DROP CONSTRAINT IF EXISTS oc_mail_thread_department_check;
ALTER TABLE public.oc_mail_thread ADD CONSTRAINT oc_mail_thread_department_check
  CHECK (department IN ('iev', 'maintenance', 'rm', 'commercial'));

DROP TABLE IF EXISTS public.mk_oc_signoff_assignees;
DROP TABLE IF EXISTS public.mk_oc_signoff;
DROP TABLE IF EXISTS public.mk_oc_contacts;
DROP TABLE IF EXISTS public.mk_oc_payment_milestones;
DROP TABLE IF EXISTS public.mk_oc_penalty;
DROP TABLE IF EXISTS public.mk_oc_fixed_conditions;
DROP TABLE IF EXISTS public.mk_oc_security_items;
DROP TABLE IF EXISTS public.mk_oc_master;

DROP FUNCTION IF EXISTS public.mk_oc_save(jsonb);
DROP FUNCTION IF EXISTS public.mk_oc_signoff_stamp();
DROP FUNCTION IF EXISTS public.mk_oc_master_guard();
DROP FUNCTION IF EXISTS public.mk_oc_assert_can_sign(text, uuid);
DROP FUNCTION IF EXISTS public.mk_oc_current_employee_name();
DROP FUNCTION IF EXISTS public.mk_oc_employee_options();
DROP FUNCTION IF EXISTS public.mk_oc_current_user_can_configure();
DROP FUNCTION IF EXISTS public.mk_oc_current_user_has_access();

NOTIFY pgrst, 'reload schema';
