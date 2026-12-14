-- =============================================================================
-- P&L module — 7/7 row level security for finance.pnl_* tables
--
-- Reads only: every policy is FOR SELECT. There are no INSERT / UPDATE / DELETE policies and
-- authenticated has no write privileges on pnl_ tables, so changes are possible only through
-- the finance.pnl_* write functions (which check rights themselves).
-- Site Ledger tables and policies in `finance` are not touched.
--
-- Creates only finance.pnl_* policies. Requires 100000–150000.
-- Idempotent. Rollback: supabase/rollbacks/20261214160000_finance_pnl_rls_down.sql
-- =============================================================================

select finance.pnl__apply_privileges(); -- RLS enabled on every pnl_ table

do $$
declare
  p record;
begin
  -- drop our own earlier policies (re-run safety); only tables named pnl_ are touched
  for p in select policyname, tablename from pg_policies where schemaname = 'finance' and tablename like 'pnl\_%'
  loop
    execute format('drop policy %I on finance.%I', p.policyname, p.tablename);
  end loop;
end;
$$;

create policy pnl_settings_read on finance.pnl_settings
  for select to authenticated using (finance.pnl_has_module_access());

create policy pnl_component_library_read on finance.pnl_component_library
  for select to authenticated using (finance.pnl_has_module_access());

create policy pnl_access_grants_read on finance.pnl_access_grants
  for select to authenticated using (user_id = auth.uid() or finance.pnl_is_administrator());

create policy pnl_site_access_read on finance.pnl_site_access
  for select to authenticated using (user_id = auth.uid() or finance.pnl_is_administrator());

create policy pnl_sites_read on finance.pnl_sites
  for select to authenticated using (finance.pnl_can_view_site(id));

create policy pnl_contracts_read on finance.pnl_contracts
  for select to authenticated using (finance.pnl_can_view_site(site_id));

create policy pnl_contract_components_read on finance.pnl_contract_components
  for select to authenticated using (finance.pnl_can_view_contract(contract_id));

create policy pnl_budget_versions_read on finance.pnl_budget_versions
  for select to authenticated using (finance.pnl_can_view_contract(contract_id));

create policy pnl_budget_revenue_lines_read on finance.pnl_budget_revenue_lines
  for select to authenticated using (exists (
    select 1 from finance.pnl_budget_versions v where v.id = budget_version_id and finance.pnl_can_view_contract(v.contract_id)));

create policy pnl_budget_expense_lines_read on finance.pnl_budget_expense_lines
  for select to authenticated using (exists (
    select 1 from finance.pnl_budget_versions v where v.id = budget_version_id and finance.pnl_can_view_contract(v.contract_id)));

create policy pnl_amortization_schedules_read on finance.pnl_amortization_schedules
  for select to authenticated using (finance.pnl_can_view_contract(contract_id));

create policy pnl_amortization_installments_read on finance.pnl_amortization_installments
  for select to authenticated using (exists (
    select 1 from finance.pnl_amortization_schedules s where s.id = schedule_id and finance.pnl_can_view_contract(s.contract_id)));

create policy pnl_monthly_figures_read on finance.pnl_monthly_figures
  for select to authenticated using (finance.pnl_can_view_contract(contract_id));

create policy pnl_revenue_lines_read on finance.pnl_revenue_lines
  for select to authenticated using (exists (
    select 1 from finance.pnl_monthly_figures m where m.id = monthly_figure_id and finance.pnl_can_view_contract(m.contract_id)));

create policy pnl_expense_lines_read on finance.pnl_expense_lines
  for select to authenticated using (exists (
    select 1 from finance.pnl_monthly_figures m where m.id = monthly_figure_id and finance.pnl_can_view_contract(m.contract_id)));

create policy pnl_audit_log_read on finance.pnl_audit_log
  for select to authenticated using (
    finance.pnl_is_administrator() or (site_id is not null and finance.pnl_can_view_site(site_id)));

create policy pnl_request_log_read on finance.pnl_request_log
  for select to authenticated using (user_id = auth.uid());

create policy pnl_client_errors_read on finance.pnl_client_errors
  for select to authenticated using (finance.pnl_is_administrator());

notify pgrst, 'reload schema';
