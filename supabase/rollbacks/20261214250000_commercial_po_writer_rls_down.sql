-- Rollback for 20261214250000_commercial_po_writer_rls.sql
-- Removes only what that migration added. Existing billing_access_* policies,
-- billing.current_user_has_billing_access(), grants and PO/WO rows are not touched.
-- After rollback, Commercial users outside billing.current_user_has_billing_access()
-- (e.g. team "Commercial MT", legacy Sales) are denied on Add PO/WO again.

DROP POLICY IF EXISTS commercial_po_writer_po_contact_log ON billing.po_contact_log;
DROP POLICY IF EXISTS commercial_po_writer_po_rate_category ON billing.po_rate_category;
DROP POLICY IF EXISTS commercial_po_writer_po_wo_update ON billing.po_wo;
DROP POLICY IF EXISTS commercial_po_writer_po_wo_insert ON billing.po_wo;
DROP POLICY IF EXISTS commercial_po_writer_po_wo_select ON billing.po_wo;

DROP FUNCTION IF EXISTS billing.commercial_po_writer_can_access_po(uuid);
DROP FUNCTION IF EXISTS billing.commercial_po_vertical_ok(text);
DROP FUNCTION IF EXISTS billing.current_user_is_commercial_po_writer();

NOTIFY pgrst, 'reload schema';
