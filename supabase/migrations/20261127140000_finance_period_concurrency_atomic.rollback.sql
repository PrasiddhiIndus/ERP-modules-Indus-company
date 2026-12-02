-- ROLLBACK for 20261127140000_finance_period_concurrency_atomic.sql
-- Run manually on staging if needed. Do NOT drop revision columns if clients already depend on them
-- unless you have confirmed no production traffic uses the new RPCs.
--
-- Safe rollback order (keeps historical financial amounts intact):

DROP FUNCTION IF EXISTS finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb);
DROP FUNCTION IF EXISTS finance.apply_site_structure_diff(uuid, bigint, uuid[], jsonb, boolean);

DROP TABLE IF EXISTS finance.period_save_requests;

-- Optional: keep revision columns (harmless defaults). Uncomment only if a full revert is required:
-- ALTER TABLE finance.period_entries DROP COLUMN IF EXISTS revision;
-- ALTER TABLE finance.sites DROP COLUMN IF EXISTS setup_revision;
