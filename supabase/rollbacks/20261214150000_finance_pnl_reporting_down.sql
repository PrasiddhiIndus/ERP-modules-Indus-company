-- Rollback of 20261214150000_finance_pnl_reporting.sql
-- Drops only the finance.pnl_* objects that migration created. No Site Ledger object is touched.
-- Full rollback: run the P&L down files from 20261214160000 back to 20261214100000.
-- WARNING: dropping tables deletes P&L data. Export it first (see supabase/manual/finance_pnl_runbook.md).

drop view if exists finance.pnl_component_month;
drop view if exists finance.pnl_month_summary;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text sig from pg_proc p
           where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%'
             and p.proname = any (array['pnl_list_access'])
  loop
    execute 'drop function if exists ' || r.sig;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
