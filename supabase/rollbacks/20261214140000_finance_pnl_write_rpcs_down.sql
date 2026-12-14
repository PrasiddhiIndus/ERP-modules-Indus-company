-- Rollback of 20261214140000_finance_pnl_write_rpcs.sql
-- Drops only the finance.pnl_* objects that migration created. No Site Ledger object is touched.
-- Full rollback: run the P&L down files from 20261214160000 back to 20261214100000.
-- WARNING: dropping tables deletes P&L data. Export it first (see supabase/manual/finance_pnl_runbook.md).


do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text sig from pg_proc p
           where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%'
             and p.proname = any (array['pnl__require', 'pnl__text', 'pnl__choice', 'pnl__check_version', 'pnl__check_window', 'pnl__contract_for_update', 'pnl__bump_contract', 'pnl__can_edit_any_site', 'pnl_month_totals', 'pnl_create_site', 'pnl_update_site', 'pnl_set_site_active', 'pnl_set_site_access', 'pnl_set_access_grant', 'pnl__library_component', 'pnl_create_library_component', 'pnl_update_library_component', 'pnl__apply_default_structure', 'pnl_create_contract', 'pnl_update_contract', 'pnl_renew_contract', 'pnl_add_contract_component', 'pnl_reorder_contract_components', 'pnl_set_contract_component_status', 'pnl_save_budget_draft', 'pnl_publish_budget_version', 'pnl_discard_budget_draft', 'pnl_save_amortization_schedule', 'pnl_set_amortization_status', 'pnl_save_monthly_figures', 'pnl_set_month_status', 'pnl_update_settings'])
  loop
    execute 'drop function if exists ' || r.sig;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
