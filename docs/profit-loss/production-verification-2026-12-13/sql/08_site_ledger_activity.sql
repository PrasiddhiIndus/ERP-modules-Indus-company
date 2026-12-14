select jsonb_build_object(
  'cols', (select jsonb_object_agg(table_name, cols) from (select table_name, jsonb_agg(column_name order by column_name) cols from information_schema.columns
      where table_schema = 'finance' and table_name in ('ledger_change_history','period_entry_snapshots','expense_entry_lines','revenue_entry_lines','budget_expense_lines','site_expense_structure','pl_occ_state')
        and (column_name like '%_at' or column_name in ('revision','version')) group by 1) x),
  'ledger_change_history_latest', (select max(to_jsonb(h) ->> 'created_at') from finance.ledger_change_history h),
  'period_entry_snapshots_latest', (select max(to_jsonb(s) ->> 'created_at') from finance.period_entry_snapshots s),
  'expense_entry_lines_latest', (select max(to_jsonb(e) ->> 'created_at') from finance.expense_entry_lines e),
  'revenue_entry_lines_latest', (select max(to_jsonb(e) ->> 'created_at') from finance.revenue_entry_lines e),
  'site_expense_structure_latest', (select max(to_jsonb(e) ->> 'created_at') from finance.site_expense_structure e),
  'pl_occ_state', (select jsonb_agg(to_jsonb(o) - 'id') from finance.pl_occ_state o)
) v
