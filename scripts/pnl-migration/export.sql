select jsonb_build_object(
 'sites', (select jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,'work_order_no',work_order_no,'start',contract_start_period,'end',contract_end_period,'sort',sort_order,
            'meta', substring(remarks from '@@siteMeta::(\{.*?\})(\s|$)')::jsonb - 'customHeads' - 'excludedHeadKeys') order by sort_order, code) from finance.sites),
 'parents', (select jsonb_agg(jsonb_build_object('id',id,'code',code,'label',label,'sort',sort_order) order by sort_order) from finance.expense_parent_heads),
 'children', (select jsonb_agg(jsonb_build_object('id',id,'code',code,'label',label,'parent',parent_head_id,'sort',sort_order) order by sort_order, code) from finance.expense_child_heads),
 'structure', (select jsonb_agg(jsonb_build_object('site',site_id,'parent',parent_head_id,'child',child_head_id,'sort',sort_order) order by site_id, sort_order) from finance.site_expense_structure),
 'rev_heads', (select jsonb_agg(jsonb_build_object('id',id,'code',code,'sign',sign)) from finance.revenue_heads),
 'budgets', (select jsonb_agg(jsonb_build_object('id',id,'site',site_id,'eff',effective_from,'note',note)) from finance.budget_versions),
 'budget_rev', (select jsonb_agg(jsonb_build_object('id',id,'bv',budget_version_id,'head',revenue_head_id,'amount',amount)) from finance.budget_revenue_lines),
 'budget_exp', (select jsonb_agg(jsonb_build_object('id',id,'bv',budget_version_id,'child',child_head_id,'amount',amount)) from finance.budget_expense_lines),
 'allocs', (select jsonb_agg(jsonb_build_object('id',id,'site',site_id,'child',child_head_id,'total',total_amount,'start',start_period,'months',months,'mode',spread_mode,'note',note)) from finance.cost_allocations),
 'periods', (select jsonb_agg(jsonb_build_object('id',id,'site',site_id,'pk',period_key,'notes',notes)) from finance.period_entries),
 'rev_lines', (select jsonb_agg(jsonb_build_object('id',id,'pe',period_entry_id,'head',revenue_head_id,'amount',amount)) from finance.revenue_entry_lines),
 'exp_lines', (select jsonb_agg(jsonb_build_object('id',id,'pe',period_entry_id,'child',child_head_id,'amount',amount)) from finance.expense_entry_lines where amount <> 0),
 'exp_zero_count', (select count(*) from finance.expense_entry_lines where amount = 0),
 'settings', (select setting_value from finance.settings where setting_key = 'margin_targets')
) v;
