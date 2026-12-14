-- Rollback of 20261214120000_finance_pnl_budgets_amortization.sql
-- Drops only the finance.pnl_* objects that migration created. No Site Ledger object is touched.
-- Full rollback: run the P&L down files from 20261214160000 back to 20261214100000.
-- WARNING: dropping tables deletes P&L data. Export it first (see supabase/manual/finance_pnl_runbook.md).

drop view if exists finance.pnl_amortization_effective;
drop table if exists finance.pnl_amortization_installments;
drop table if exists finance.pnl_amortization_schedules;
drop table if exists finance.pnl_budget_expense_lines;
drop table if exists finance.pnl_budget_revenue_lines;
drop table if exists finance.pnl_budget_versions;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text sig from pg_proc p
           where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%'
             and p.proname = any (array['pnl__budget_versions_check', 'pnl__budget_versions_no_delete', 'pnl__budget_lines_check', 'pnl_budget_version_for_month', 'pnl__amortization_check', 'pnl__build_installments'])
  loop
    execute 'drop function if exists ' || r.sig;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
