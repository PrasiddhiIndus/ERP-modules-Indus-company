-- Rollback of 20261130141000_finance_pl_retire_legacy_writes.sql
-- Restores the browser's direct write privileges and the legacy RPCs exactly as before.
-- Use together with a frontend built with the atomic/explicit flags OFF (legacy path).
-- No data is changed.

GRANT EXECUTE ON FUNCTION finance.replace_period_entry_lines(uuid, jsonb, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION finance.replace_budget_lines(uuid, jsonb, jsonb)       TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION finance.replace_site_structure(uuid, jsonb)            TO authenticated, service_role;

GRANT INSERT, UPDATE, DELETE, TRUNCATE ON
  finance.period_entries,
  finance.revenue_entry_lines,
  finance.expense_entry_lines,
  finance.budget_versions,
  finance.budget_revenue_lines,
  finance.budget_expense_lines,
  finance.site_expense_structure,
  finance.cost_allocations
TO authenticated;

GRANT INSERT, UPDATE, DELETE, TRUNCATE ON finance.sites TO authenticated;
GRANT DELETE, TRUNCATE ON finance.expense_child_heads TO authenticated;

NOTIFY pgrst, 'reload schema';
