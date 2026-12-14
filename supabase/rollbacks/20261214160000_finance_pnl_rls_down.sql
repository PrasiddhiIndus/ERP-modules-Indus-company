-- Rollback of 20261214160000_finance_pnl_rls.sql
-- Drops only the finance.pnl_* objects that migration created. No Site Ledger object is touched.
-- Full rollback: run the P&L down files from 20261214160000 back to 20261214100000.
-- WARNING: dropping tables deletes P&L data. Export it first (see supabase/manual/finance_pnl_runbook.md).

do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
           where schemaname = 'finance' and tablename like 'pnl\_%' and policyname like 'pnl\_%'
  loop
    execute format('drop policy %I on finance.%I', p.policyname, p.tablename);
  end loop;
end;
$$;


notify pgrst, 'reload schema';
