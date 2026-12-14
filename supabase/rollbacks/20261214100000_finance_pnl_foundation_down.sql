-- Rollback of 20261214100000_finance_pnl_foundation.sql
-- Drops only the finance.pnl_* objects that migration created. No Site Ledger object is touched.
-- Full rollback: run the P&L down files from 20261214160000 back to 20261214100000.
-- WARNING: dropping tables deletes P&L data. Export it first (see supabase/manual/finance_pnl_runbook.md).

drop table if exists finance.pnl_client_errors;
drop table if exists finance.pnl_request_log;
drop table if exists finance.pnl_audit_log;
drop table if exists finance.pnl_access_grants;
drop table if exists finance.pnl_settings;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text sig from pg_proc p
           where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%'
             and p.proname = any (array['pnl_is_administrator', 'pnl_has_module_access', 'pnl_site_type_scope', 'pnl_current_actor_name', 'pnl__fail', 'pnl__money', 'pnl__month', 'pnl__touch', 'pnl__audit_immutable', 'pnl__audit_event', 'pnl__begin_request', 'pnl__finish_request', 'pnl_log_client_error', 'pnl__apply_privileges'])
  loop
    execute 'drop function if exists ' || r.sig;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
