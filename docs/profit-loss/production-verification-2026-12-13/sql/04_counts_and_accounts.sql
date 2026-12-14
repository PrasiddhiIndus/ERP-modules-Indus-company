select jsonb_build_object(
  'pnl_rows', (select jsonb_object_agg(t, n) from (
     select 'sites' t, count(*) n from finance.pnl_sites union all select 'site_access', count(*) from finance.pnl_site_access
     union all select 'access_grants', count(*) from finance.pnl_access_grants union all select 'contracts', count(*) from finance.pnl_contracts
     union all select 'contract_components', count(*) from finance.pnl_contract_components union all select 'budget_versions', count(*) from finance.pnl_budget_versions
     union all select 'amortization_schedules', count(*) from finance.pnl_amortization_schedules union all select 'monthly_figures', count(*) from finance.pnl_monthly_figures
     union all select 'revenue_lines', count(*) from finance.pnl_revenue_lines union all select 'expense_lines', count(*) from finance.pnl_expense_lines
     union all select 'audit_log', count(*) from finance.pnl_audit_log union all select 'request_log', count(*) from finance.pnl_request_log
     union all select 'client_errors', count(*) from finance.pnl_client_errors union all select 'component_library', count(*) from finance.pnl_component_library) x),
  'audit_log_seq_last', (select last_value from finance.pnl_audit_log_id_seq),
  'profiles', jsonb_build_object(
     'total', (select count(*) from public.profiles),
     'super_admin', (select count(*) from public.profiles where public.normalize_erp_role(role) = 'super_admin'),
     'super_admin_pro', (select count(*) from public.profiles where public.normalize_erp_role(role) = 'super_admin_pro'),
     'admin_or_hod', (select count(*) from public.profiles where public.normalize_erp_role(role) = 'admin'),
     'with_finance_pnl_key', (select count(*) from public.profiles p where exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(p.allowed_sub_modules)) s(v) where lower(btrim(v)) = 'finance.pnl' or lower(btrim(v)) like 'finance.pnl.%')),
     'with_finance_module_not_admin', (select count(*) from public.profiles p where public.normalize_erp_role(role) not in ('super_admin','super_admin_pro','admin') and exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p)->'allowed_modules')) m(v) where public.normalize_erp_module_key(v) = 'finance')),
     'with_finance_pl_key_not_admin', (select count(*) from public.profiles p where public.normalize_erp_role(role) not in ('super_admin','super_admin_pro','admin') and exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(p.allowed_sub_modules)) s(v) where lower(btrim(v)) like 'finance.pl%' and lower(btrim(v)) not like 'finance.pnl%'))),
  'auth_uid_def', (select pg_get_functiondef('auth.uid()'::regprocedure))
) v
