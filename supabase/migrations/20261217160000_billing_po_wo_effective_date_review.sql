-- Review only. Do not apply from this change set automatically.
-- Live billing.po_wo is missing po_effective_date. PO Entry sends that column on save,
-- PostgREST answers PGRST204, and the save retries without the column. Until this
-- column exists, PO Effective Date cannot be stored.
-- Additive only. Existing rows stay null.

ALTER TABLE billing.po_wo
  ADD COLUMN IF NOT EXISTS po_effective_date date;

COMMENT ON COLUMN billing.po_wo.po_effective_date IS
  'Date from which commercial terms / base pricing become effective (distinct from po_date and start_date).';
