-- Rollback for 20261207130000_maintenance_po_wo_view.sql
-- Drops only the view. billing.po_wo and all billing data are untouched
-- (the view never held data). The app falls back to billing.po_wo when the view is missing.
-- The `maintenance` schema is kept: other Maintenance migrations use it.

drop view if exists maintenance.po_wo;

notify pgrst, 'reload schema';
