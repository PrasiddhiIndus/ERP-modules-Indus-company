-- Review only. Do not run the commented UPDATE statements until Commercial confirms
-- the correct Qty and SAC/HSN for each row. This file does not invent missing values.
-- SafeWorld PO24408 has no saved line-item payload in the PO row or in draft history,
-- so there is no correction SQL that can restore those lines.

-- 1) SafeWorld Systems PVT LTD: every matching PO/WO.
SELECT
  p.id,
  p.po_wo_number,
  p.legal_name,
  p.vertical,
  p.approval_status,
  p.created_at,
  p.updated_at,
  p.manpower_details,
  p.total_contract_value,
  p.monthly_value,
  p.service_description,
  p.sac_code,
  p.hsn_code,
  p.shipping_address,
  p.remarks,
  p.reimbursement_type,
  p.po_copy_files,
  p.scope_of_work_files,
  p.penalty_clause_files
FROM billing.po_wo p
WHERE p.legal_name ILIKE '%SafeWorld%'
   OR p.legal_name ILIKE '%Safe World%';

SELECT
  r.po_id,
  p.po_wo_number,
  r.sort_order,
  r.description,
  r.qty,
  r.rate,
  r.hsn_sac,
  r.material_code
FROM billing.po_rate_category r
JOIN billing.po_wo p ON p.id = r.po_id
WHERE p.legal_name ILIKE '%SafeWorld%'
   OR p.legal_name ILIKE '%Safe World%'
ORDER BY p.po_wo_number, r.sort_order;

-- 2) Rows where Qty holds a 6-digit SAC-like value and SAC/HSN is empty.
--    Confirmed case: CE Comfort Engineers, WO/E-DL-GJ--5/V-GJ-GJ-E-526.
--    The original quantities are not stored on the PO or in draft history.
SELECT
  p.po_wo_number,
  p.legal_name,
  p.vertical,
  p.approval_status,
  r.id AS rate_row_id,
  r.sort_order,
  r.description,
  r.qty,
  r.rate,
  r.hsn_sac,
  p.manpower_details
FROM billing.po_rate_category r
JOIN billing.po_wo p ON p.id = r.po_id
WHERE r.qty::text ~ '^99[0-9]{4}$'
  AND NULLIF(BTRIM(COALESCE(r.hsn_sac, '')), '') IS NULL
ORDER BY p.po_wo_number, r.sort_order;

-- 3) Optional correction AFTER Commercial supplies the real Qty for each Comfort line.
--    Fill the values below from the signed PO. Do not copy Qty into SAC/HSN automatically
--    and do not guess the missing quantities.
--
-- BEGIN;
-- UPDATE billing.po_rate_category
-- SET hsn_sac = '998599', qty = <confirmed_qty>
-- WHERE id = '2fba4486-0cab-42bd-89ee-1ca26e17f66f'; -- Rental of Machinery and Equipment
--
-- UPDATE billing.po_rate_category
-- SET hsn_sac = '998519', qty = <confirmed_qty>
-- WHERE id = '7a5ff8c2-297c-4ae7-9fc2-23f20b5883f4'; -- DCPO
--
-- UPDATE billing.po_rate_category
-- SET hsn_sac = '998519', qty = <confirmed_qty>
-- WHERE id = '20f62e9c-f84e-4180-8c26-55af9169faa8'; -- Firemen
--
-- UPDATE billing.po_wo
-- SET manpower_details = '<confirmed manpower_details json>'::jsonb
-- WHERE id = 'b93005ad-ac8f-489b-958d-8409a3b59633';
-- ROLLBACK; -- change to COMMIT only after the reviewed values are confirmed.

-- 4) Test drafts whose PO-copy pointer was cleared by a later save.
--    The file name remained, but path and storage were set to null.
--    These paths were read from the database immediately after the first save.
--    Review only. Do not run until the stored objects are confirmed to still exist.
SELECT id, po_wo_number, po_copy_files, updated_at
FROM billing.po_wo
WHERE po_wo_number IN ('TEST-E2E-FILE-1712', 'TEST-E2E-SAVE-1712');

-- BEGIN;
-- UPDATE billing.po_wo
-- SET po_copy_files = '[{"name":"e2e-keep.png","path":"commercial-po/ae765291-3665-47d1-8bad-00e06bc36e26/po-copy/1797502539805-e2e-keep.png","size":70,"type":"image/png","storage":"r2"}]'::jsonb
-- WHERE id = 'ae765291-3665-47d1-8bad-00e06bc36e26'
--   AND po_wo_number = 'TEST-E2E-FILE-1712';
--
-- UPDATE billing.po_wo
-- SET po_copy_files = '[{"name":"e2e-po-copy.png","path":"commercial-po/4ac8e867-088c-4c53-9d1e-d7f7795339cc/po-copy/1797502465550-e2e-po-copy.png","size":70,"type":"image/png","storage":"r2"}]'::jsonb
-- WHERE id = '4ac8e867-088c-4c53-9d1e-d7f7795339cc'
--   AND po_wo_number = 'TEST-E2E-SAVE-1712';
-- ROLLBACK; -- change to COMMIT only after the stored files are confirmed.

-- 5) PO Effective Date cannot be stored until billing.po_wo.po_effective_date exists.
--    See supabase/migrations/20261217160000_billing_po_wo_effective_date_review.sql.
--    Do not backfill dates. Existing rows have no stored effective date to restore.
