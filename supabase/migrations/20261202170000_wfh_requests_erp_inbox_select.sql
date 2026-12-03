-- =============================================================================
-- ERP Leave/WFH Approvals inbox: read-only SELECT on indus_one.wfh_requests.
--
-- Same pattern as leave (20260729100000) and tour (20260624140000).
-- Table privileges are separate from RLS — without GRANT, service_role API and
-- authenticated fallback both fail with "permission denied for table wfh_requests".
-- Does not change approve/reject workflow (Indus One remains the approval engine).
-- =============================================================================

BEGIN;

DO $migrate$
BEGIN
  IF to_regclass('indus_one.wfh_requests') IS NULL THEN
    RAISE NOTICE 'indus_one.wfh_requests missing — skip WFH inbox SELECT grants';
    RETURN;
  END IF;

  EXECUTE 'GRANT USAGE ON SCHEMA indus_one TO authenticated, service_role';
  EXECUTE 'GRANT SELECT ON indus_one.wfh_requests TO authenticated, service_role';

  EXECUTE 'ALTER TABLE indus_one.wfh_requests ENABLE ROW LEVEL SECURITY';

  EXECUTE 'DROP POLICY IF EXISTS wfh_requests_select_erp ON indus_one.wfh_requests';
  EXECUTE $pol$
    CREATE POLICY wfh_requests_select_erp ON indus_one.wfh_requests
      FOR SELECT TO authenticated
      USING (
        user_id = auth.uid()
        OR public.current_user_has_admin_module_access()
        OR public.current_user_can_access_module('admin')
        OR (SELECT coalesce(indus_one.current_user_is_manager(), false))
      )
  $pol$;
END;
$migrate$;

NOTIFY pgrst, 'reload schema';

COMMIT;
