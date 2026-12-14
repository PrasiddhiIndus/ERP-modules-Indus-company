-- Rollback of 20261214110000_finance_pnl_sites_contracts_components.sql
-- Drops only the finance.pnl_* objects that migration created. No Site Ledger object is touched.
-- Full rollback: run the P&L down files from 20261214160000 back to 20261214100000.
-- WARNING: dropping tables deletes P&L data. Export it first (see supabase/manual/finance_pnl_runbook.md).

-- audit triggers this migration added to the foundation tables
drop trigger if exists pnl_settings_audit on finance.pnl_settings;
drop trigger if exists pnl_access_grants_audit on finance.pnl_access_grants;

drop table if exists finance.pnl_contract_components;
drop table if exists finance.pnl_contracts;
drop table if exists finance.pnl_component_library;
drop table if exists finance.pnl_site_access;
drop table if exists finance.pnl_sites;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text sig from pg_proc p
           where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%'
             and p.proname = any (array['pnl_can_view_site', 'pnl_can_edit_site', 'pnl_can_create_sites', 'pnl__contracts_no_overlap', 'pnl_can_view_contract', 'pnl_can_edit_contract', 'pnl__contract_components_check', 'pnl__audit_row'])
  loop
    execute 'drop function if exists ' || r.sig;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
