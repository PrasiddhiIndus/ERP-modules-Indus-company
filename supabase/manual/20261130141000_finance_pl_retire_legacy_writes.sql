-- Finance → P&L (Site Ledger) — retire every write path that bypasses revision checks.
--
-- LOCATION: supabase/manual/ on purpose. `supabase db push` / `migration up` only apply files in
-- supabase/migrations/, so this file can never be applied by accident together with migration A.
-- `npm run check:pnl-migrations` (CI) fails if it is moved into supabase/migrations/ before the
-- build is configured with the atomic flags ON.
--
-- APPLY MANUALLY, ONLY AFTER:
--   1. supabase/migrations/20261130140000_finance_pl_concurrency_atomic.sql is applied and verified, and
--   2. the frontend built with VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true is live for every user.
-- From this point the browser can change figures, budgets and site setup ONLY through
-- save_period_entry_atomic / apply_site_setup_batch / delete_site_atomic / retire_expense_child_head,
-- which all check revisions. A tab still running an old bundle gets a permission error (and is
-- told to reload) instead of silently overwriting newer data.
--
-- Nothing is deleted or rewritten. service_role (server jobs, SQL editor) keeps full access, and
-- its writes still bump revisions and are recorded in figure_change_history / ledger_change_history.
-- Rollback: supabase/rollbacks/20261130141000_finance_pl_retire_legacy_writes_down.sql

DO $$
BEGIN
  IF to_regprocedure('finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb, boolean)') IS NULL
     OR to_regprocedure('finance.apply_site_setup_batch(text, jsonb, uuid[], uuid[])') IS NULL
     OR to_regprocedure('finance.delete_site_atomic(uuid, bigint, text)') IS NULL
     OR to_regprocedure('finance.retire_expense_child_head(uuid, integer)') IS NULL
     OR to_regprocedure('finance.retire_expense_parent_head(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261130140000_finance_pl_concurrency_atomic.sql first.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM finance.pl_occ_state WHERE id = 1 AND rolled_back_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Migration A was rolled back. Re-apply 20261130140000_finance_pl_concurrency_atomic.sql before retiring legacy writes.';
  END IF;
END
$$;

-- Legacy destructive RPCs (delete-all + insert, no revision check).
REVOKE EXECUTE ON FUNCTION finance.replace_period_entry_lines(uuid, jsonb, jsonb) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION finance.replace_budget_lines(uuid, jsonb, jsonb)       FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION finance.replace_site_structure(uuid, jsonb)            FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION finance.replace_period_entry_lines(uuid, jsonb, jsonb) TO service_role;
GRANT  EXECUTE ON FUNCTION finance.replace_budget_lines(uuid, jsonb, jsonb)       TO service_role;
GRANT  EXECUTE ON FUNCTION finance.replace_site_structure(uuid, jsonb)            TO service_role;

-- Direct table writes from the browser (reads stay as they are, still filtered by RLS).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  finance.period_entries,
  finance.revenue_entry_lines,
  finance.expense_entry_lines,
  finance.budget_versions,
  finance.budget_revenue_lines,
  finance.budget_expense_lines,
  finance.site_expense_structure,
  finance.cost_allocations,
  finance.sites
FROM anon, authenticated;

-- Cost heads (shared library): creating and renaming stay as they are (admin-only RLS); removing a
-- child head goes through retire_expense_child_head, which never deletes figures.
REVOKE DELETE, TRUNCATE ON finance.expense_child_heads FROM anon, authenticated;

-- Make sure reads are still allowed.
GRANT SELECT ON
  finance.sites,
  finance.period_entries,
  finance.revenue_entry_lines,
  finance.expense_entry_lines,
  finance.budget_versions,
  finance.budget_revenue_lines,
  finance.budget_expense_lines,
  finance.site_expense_structure,
  finance.cost_allocations,
  finance.expense_child_heads
TO authenticated;

NOTIFY pgrst, 'reload schema';
