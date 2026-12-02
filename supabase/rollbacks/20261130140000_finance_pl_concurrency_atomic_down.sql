-- Rollback of 20261130140000_finance_pl_concurrency_atomic.sql
--
-- Roll back 20261130141000 (retire legacy writes) FIRST, and deploy the frontend with the
-- atomic/explicit flags OFF, before running this.
--
-- Removes the new RPCs and the revision triggers. KEEPS (by default) every row of recovery data
-- and the revision columns, so nothing recorded since the migration is lost:
--   finance.figure_change_history, finance.period_entry_snapshots, finance.period_save_requests,
--   period_entries.revision, sites.setup_revision, budget_versions.revision.
-- Re-applying 20261130140000 later is safe: it reads finance.pl_occ_state.rolled_back_at and advances every revision
-- counter once, so browsers that loaded data while rolled back cannot pass the revision check.
-- To drop those as well, run the commented block at the end — only after exporting them.

-- Safeguard: refuse while migration B (retire legacy writes) is in force. Without A and without the
-- legacy grants, no browser could save anything. Roll back 20261130141000 first.
DO $$
BEGIN
  IF NOT has_function_privilege('authenticated', 'finance.replace_period_entry_lines(uuid, jsonb, jsonb)', 'EXECUTE')
     OR NOT has_table_privilege('authenticated', 'finance.expense_entry_lines', 'DELETE')
     OR NOT has_table_privilege('authenticated', 'finance.sites', 'UPDATE') THEN
    RAISE EXCEPTION 'Migration 20261130141000 (retire legacy writes) is still in force. Run supabase/rollbacks/20261130141000_finance_pl_retire_legacy_writes_down.sql first, then this rollback.';
  END IF;
END
$$;

DROP FUNCTION IF EXISTS finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb, boolean);
DROP FUNCTION IF EXISTS finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb);
DROP FUNCTION IF EXISTS finance.restore_period_entry_snapshot(bigint, bigint, text);
DROP FUNCTION IF EXISTS finance.apply_site_setup_batch(text, jsonb, uuid[], uuid[]);
DROP FUNCTION IF EXISTS finance.apply_site_setup_batch(text, jsonb);
DROP FUNCTION IF EXISTS finance.retire_expense_parent_head(uuid, uuid);
DROP FUNCTION IF EXISTS finance._apply_site_setup_change(jsonb, uuid);
DROP FUNCTION IF EXISTS finance.delete_site_atomic(uuid, bigint, text);
DROP FUNCTION IF EXISTS finance.retire_expense_child_head(uuid, integer);
DROP FUNCTION IF EXISTS finance.purge_period_save_requests(interval);

DROP TRIGGER IF EXISTS trg_period_entries_revision ON finance.period_entries;
DROP TRIGGER IF EXISTS trg_revenue_entry_lines_revision ON finance.revenue_entry_lines;
DROP TRIGGER IF EXISTS trg_expense_entry_lines_revision ON finance.expense_entry_lines;
DROP TRIGGER IF EXISTS trg_sites_setup_revision ON finance.sites;
DROP TRIGGER IF EXISTS trg_budget_versions_revision ON finance.budget_versions;
DROP TRIGGER IF EXISTS trg_period_entries_remember ON finance.period_entries;
DROP TRIGGER IF EXISTS trg_budget_versions_remember ON finance.budget_versions;
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'site_expense_structure', 'cost_allocations', 'budget_versions',
    'budget_revenue_lines', 'budget_expense_lines'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_setup_revision ON finance.%I', tbl, tbl);
  END LOOP;
  FOREACH tbl IN ARRAY ARRAY[
    'period_entries', 'revenue_entry_lines', 'expense_entry_lines',
    'budget_revenue_lines', 'budget_expense_lines'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS figure_change_history ON finance.%I', tbl);
  END LOOP;
END
$$;

DROP FUNCTION IF EXISTS finance.period_entries_revision_guard();
DROP FUNCTION IF EXISTS finance.period_lines_touch_parent();
DROP FUNCTION IF EXISTS finance.sites_setup_revision_guard();
DROP FUNCTION IF EXISTS finance.setup_rows_touch_site();
DROP FUNCTION IF EXISTS finance.budget_versions_revision_guard();
DROP FUNCTION IF EXISTS finance.remember_deleted_parent();
DROP FUNCTION IF EXISTS finance.figure_change_history_capture();
DROP FUNCTION IF EXISTS finance._period_server_snapshot(uuid);
DROP FUNCTION IF EXISTS finance._validate_lines(jsonb, text, text);
DROP FUNCTION IF EXISTS finance._lines_map(jsonb, text);
DROP FUNCTION IF EXISTS finance._result(boolean, text, text, jsonb);
DROP FUNCTION IF EXISTS finance._notes_core(text);
DROP FUNCTION IF EXISTS finance._current_request_id();
DROP FUNCTION IF EXISTS finance._in_atomic_save();
-- finance._period_lines_json is kept: harmless, and handy for reading snapshots.

-- ledger_change_history_capture: back to the 2026-11-23 no-op check (ignores updated_at only).
CREATE OR REPLACE FUNCTION finance.ledger_change_history_capture()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public, auth
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_email text;
  v_old   jsonb;
  v_new   jsonb;
  v_row   jsonb;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := to_jsonb(NEW); END IF;
  IF TG_OP = 'UPDATE' AND (v_old - 'updated_at') = (v_new - 'updated_at') THEN
    RETURN NULL;
  END IF;
  IF v_uid IS NOT NULL THEN
    v_email := nullif(auth.jwt() ->> 'email', '');
  END IF;
  v_row := coalesce(v_new, v_old);
  INSERT INTO finance.ledger_change_history (
    table_name, operation, row_id, site_id,
    actor_user_id, actor_email, actor_kind, old_row, new_row
  ) VALUES (
    TG_TABLE_NAME, TG_OP, nullif(v_row ->> 'id', '')::uuid,
    CASE WHEN TG_TABLE_NAME = 'sites' THEN nullif(v_row ->> 'id', '')::uuid
         ELSE nullif(v_row ->> 'site_id', '')::uuid END,
    v_uid, v_email, CASE WHEN v_uid IS NULL THEN 'system' ELSE 'user' END, v_old, v_new
  );
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION finance.ledger_change_history_capture() FROM public, anon, authenticated;

-- Marker for a later re-apply of 20261130140000 (it then advances every revision counter once).
CREATE TABLE IF NOT EXISTS finance.pl_occ_state (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1), installed_at timestamptz, rolled_back_at timestamptz
);
INSERT INTO finance.pl_occ_state (id, rolled_back_at) VALUES (1, now())
ON CONFLICT (id) DO UPDATE SET rolled_back_at = now();

-- Optional, destructive (export first):
-- DROP TABLE IF EXISTS finance.period_save_requests;
-- DROP TABLE IF EXISTS finance.period_entry_snapshots;
-- DROP TABLE IF EXISTS finance.figure_change_history;
-- ALTER TABLE finance.period_entries DROP CONSTRAINT IF EXISTS period_entries_revision_positive;
-- ALTER TABLE finance.period_entries DROP COLUMN IF EXISTS revision;
-- ALTER TABLE finance.sites DROP CONSTRAINT IF EXISTS sites_setup_revision_positive;
-- ALTER TABLE finance.sites DROP COLUMN IF EXISTS setup_revision;
-- ALTER TABLE finance.budget_versions DROP CONSTRAINT IF EXISTS budget_versions_revision_positive;
-- ALTER TABLE finance.budget_versions DROP COLUMN IF EXISTS revision;

NOTIFY pgrst, 'reload schema';
