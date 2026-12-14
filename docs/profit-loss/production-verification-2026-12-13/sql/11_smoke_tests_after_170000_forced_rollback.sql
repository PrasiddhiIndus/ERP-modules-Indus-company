do $t$
declare
  sa uuid; sap uuid; hod uuid; finmod uuid; plonly uuid; ghost uuid := gen_random_uuid();
  r jsonb := '{}'; v jsonb; n int; site_f uuid; site_r uuid; ctr uuid; ctr_v int; bv jsonb; mv int; mv_may int;
  k_salary uuid; k_uniform uuid; sched jsonb; rid uuid; res1 jsonb; res2 jsonb; tag text := 'ZZSMOKE' || to_char(clock_timestamp(), 'HH24MISSUS');
begin
  select id into sa from public.profiles where public.normalize_erp_role(role) = 'super_admin' order by id limit 1;
  select id into sap from public.profiles where public.normalize_erp_role(role) = 'super_admin_pro' order by id limit 1;
  select id into hod from public.profiles where public.normalize_erp_role(role) = 'admin' order by id limit 1;
  select id into finmod from public.profiles p where public.normalize_erp_role(role) not in ('super_admin','super_admin_pro','admin')
    and exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p)->'allowed_modules')) m(x) where public.normalize_erp_module_key(x) = 'finance')
    order by id limit 1;
  select id into plonly from public.profiles p where public.normalize_erp_role(role) not in ('super_admin','super_admin_pro','admin')
    and exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(p.allowed_sub_modules)) s(x) where lower(btrim(x)) like 'finance.pl%' and lower(btrim(x)) not like 'finance.pnl%')
    and not exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p)->'allowed_modules')) m(x) where public.normalize_erp_module_key(x) = 'finance')
    order by id limit 1;
  r := r || jsonb_build_object('actors_found', jsonb_build_object('super_admin', sa is not null, 'super_admin_pro', sap is not null, 'admin_hod', hod is not null,
                                'finance_module_only', finmod is not null, 'finance_pl_only', plonly is not null));

  -- ===== A. setup as Super Admin (rolled back at the end) =====
  perform set_config('request.jwt.claim.sub', sa::text, true); perform set_config('request.jwt.claims', json_build_object('sub', sa, 'role', 'authenticated')::text, true);
  set local role authenticated;
  site_f := (finance.pnl_create_site(gen_random_uuid(), jsonb_build_object('code', tag || 'F', 'name', 'Smoke fire', 'site_type', 'fire')) -> 'site' ->> 'id')::uuid;
  site_r := (finance.pnl_create_site(gen_random_uuid(), jsonb_build_object('code', tag || 'R', 'name', 'Smoke regular', 'site_type', 'regular')) -> 'site' ->> 'id')::uuid;
  v := finance.pnl_create_contract(gen_random_uuid(), site_f, jsonb_build_object('contract_no', 'SMOKE-1', 'start_month', '2026-04', 'end_month', '2027-03', 'contract_value', 1200000));
  ctr := (v -> 'contract' ->> 'id')::uuid; ctr_v := (v -> 'contract' ->> 'row_version')::int;
  select cc.id into k_salary from finance.pnl_contract_components cc join finance.pnl_component_library l on l.id = cc.library_component_id where cc.contract_id = ctr and l.name = 'Gross Salary';
  select cc.id into k_uniform from finance.pnl_contract_components cc join finance.pnl_component_library l on l.id = cc.library_component_id where cc.contract_id = ctr and l.name = 'Uniform / PPE';
  bv := finance.pnl_save_budget_draft(gen_random_uuid(), ctr, 1, jsonb_build_object('revenue', jsonb_build_object('sale', 100000, 'reimbursement', 5000, 'credit_note', 1000),
          'expenses', jsonb_build_array(jsonb_build_object('component_id', k_salary, 'monthly_amount', 50000))));
  perform finance.pnl_publish_budget_version(gen_random_uuid(), (bv -> 'version' ->> 'id')::uuid, (bv -> 'version' ->> 'row_version')::int);
  v := finance.pnl_save_monthly_figures(gen_random_uuid(), ctr, '2026-04', 0, jsonb_build_object('sale_revenue', 100000, 'credit_note', 2000,
          'reimbursements', jsonb_build_array(jsonb_build_object('type', 'pf', 'amount', 3000)),
          'expenses', jsonb_build_array(jsonb_build_object('component_id', k_salary, 'amount', 55000.50))));
  mv := (v -> 'month' ->> 'row_version')::int;
  r := r || jsonb_build_object('A_save_totals', v -> 'totals');
  sched := finance.pnl_save_amortization_schedule(gen_random_uuid(), ctr, null, null, jsonb_build_object('component_id', k_uniform, 'description', 'Smoke spread',
          'total_amount', 1000, 'start_month', '2026-06', 'months', 3));
  reset role;
  r := r || jsonb_build_object('A_installments', (select jsonb_agg(amount::text order by period_month) from finance.pnl_amortization_installments where schedule_id = (sched -> 'schedule' ->> 'id')::uuid));

  -- ===== B. administrators read everything =====
  for v in select jsonb_build_object('who', w.who, 'id', w.id) from (values ('super_admin', sa), ('super_admin_pro', sap), ('admin_hod', hod)) w(who, id) loop
    perform set_config('request.jwt.claim.sub', v ->> 'id', true); perform set_config('request.jwt.claims', json_build_object('sub', v ->> 'id', 'role', 'authenticated')::text, true);
    set local role authenticated;
    r := r || jsonb_build_object('B_' || (v ->> 'who'), jsonb_build_object(
      'smoke_sites_visible', (select count(*) from finance.pnl_sites where code like tag || '%'),
      'contract_visible', (select count(*) from finance.pnl_contracts where id = ctr),
      'components_visible', (select count(*) from finance.pnl_contract_components where contract_id = ctr),
      'published_budget_visible', (select count(*) from finance.pnl_budget_versions where contract_id = ctr and status = 'published'),
      'summary_months', (select count(*) from finance.pnl_month_summary where contract_id = ctr),
      'april', (select jsonb_build_object('revenue', revenue, 'expenses', expenses, 'profit', profit, 'margin_pct', margin_pct, 'est_revenue', estimated_revenue,
                 'est_expenses', estimated_expenses, 'expense_variance', expense_variance, 'budget_version_no', budget_version_no)
                from finance.pnl_month_summary where contract_id = ctr and period_key = '2026-04'),
      'aug_amortized', (select amortized_expenses from finance.pnl_month_summary where contract_id = ctr and period_key = '2026-08'),
      'april_salary_component', (select jsonb_build_object('est', estimated_direct, 'direct', direct_expense) from finance.pnl_component_month where component_id = k_salary and period_key = '2026-04'),
      'june_uniform_component', (select jsonb_build_object('amortized', amortized_expense, 'parent', parent_name) from finance.pnl_component_month where component_id = k_uniform and period_key = '2026-06'),
      'audit_rows_for_smoke_site', (select count(*) from finance.pnl_audit_log where site_id = site_f)));
    reset role;
  end loop;

  -- ===== C/D/E. no P&L access =====
  for v in select jsonb_build_object('who', w.who, 'id', w.id) from (values ('finance_module_only', finmod), ('finance_pl_only', plonly), ('no_profile', ghost)) w(who, id) where w.id is not null loop
    perform set_config('request.jwt.claim.sub', v ->> 'id', true); perform set_config('request.jwt.claims', json_build_object('sub', v ->> 'id', 'role', 'authenticated')::text, true);
    set local role authenticated;
    r := r || jsonb_build_object('C_' || (v ->> 'who'), jsonb_build_object(
      'sites', (select count(*) from finance.pnl_sites), 'contracts', (select count(*) from finance.pnl_contracts),
      'summary_rows', (select count(*) from finance.pnl_month_summary), 'library_rows', (select count(*) from finance.pnl_component_library),
      'audit_rows', (select count(*) from finance.pnl_audit_log), 'settings_rows', (select count(*) from finance.pnl_settings),
      'has_module_access', finance.pnl_has_module_access()));
    begin perform finance.pnl_create_site(gen_random_uuid(), jsonb_build_object('code', tag || 'X', 'name', 'x'));
      r := jsonb_set(r, array['C_' || (v ->> 'who'), 'create_site'], '"NO ERROR"'); exception when others then r := jsonb_set(r, array['C_' || (v ->> 'who'), 'create_site'], to_jsonb(sqlstate)); end;
    begin perform finance.pnl_save_monthly_figures(gen_random_uuid(), ctr, '2026-05', 0, '{"sale_revenue": 1}');
      r := jsonb_set(r, array['C_' || (v ->> 'who'), 'save_figures'], '"NO ERROR"'); exception when others then r := jsonb_set(r, array['C_' || (v ->> 'who'), 'save_figures'], to_jsonb(sqlstate)); end;
    reset role;
  end loop;

  -- ===== P. population: which real profiles pass pnl_has_module_access (no P&L grants exist outside this block) =====
  declare pid uuid; prole text; ok boolean; adm int := 0; nonadm int := 0; adm_false int := 0; total int := 0;
  begin
    for pid, prole in select id, public.normalize_erp_role(role) from public.profiles loop
      perform set_config('request.jwt.claim.sub', pid::text, true); perform set_config('request.jwt.claims', json_build_object('sub', pid, 'role', 'authenticated')::text, true);
      set local role authenticated;
      ok := finance.pnl_has_module_access();
      reset role;
      total := total + 1;
      if prole in ('super_admin','super_admin_pro','admin') then
        if ok then adm := adm + 1; else adm_false := adm_false + 1; end if;
      elsif ok then nonadm := nonadm + 1; end if;
    end loop;
    r := r || jsonb_build_object('P_population', jsonb_build_object('profiles', total, 'admins_with_access', adm, 'admins_without_access', adm_false, 'non_admins_with_access', nonadm));
  end;

  -- ===== F. all-sites VIEW grant: reads, cannot write =====
  perform set_config('request.jwt.claim.sub', sa::text, true); perform set_config('request.jwt.claims', json_build_object('sub', sa, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform finance.pnl_set_access_grant(gen_random_uuid(), finmod, 'all_sites_view', 'smoke');
  perform finance.pnl_set_site_access(gen_random_uuid(), plonly, site_f, 'edit');
  reset role;
  perform set_config('request.jwt.claim.sub', finmod::text, true); perform set_config('request.jwt.claims', json_build_object('sub', finmod, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || jsonb_build_object('F_all_sites_view', jsonb_build_object('smoke_sites', (select count(*) from finance.pnl_sites where code like tag || '%'),
        'summary_months', (select count(*) from finance.pnl_month_summary where contract_id = ctr), 'can_edit_site', finance.pnl_can_edit_site(site_f)));
  begin perform finance.pnl_save_monthly_figures(gen_random_uuid(), ctr, '2026-05', 0, '{"sale_revenue": 1}'); r := jsonb_set(r, '{F_all_sites_view,save_figures}', '"NO ERROR"');
  exception when others then r := jsonb_set(r, '{F_all_sites_view,save_figures}', to_jsonb(sqlstate)); end;
  reset role;

  -- ===== G. site access row but no page key / grant: still nothing =====
  if plonly is not null then
    perform set_config('request.jwt.claim.sub', plonly::text, true); perform set_config('request.jwt.claims', json_build_object('sub', plonly, 'role', 'authenticated')::text, true);
    set local role authenticated;
    r := r || jsonb_build_object('G_site_row_without_key', jsonb_build_object('sites', (select count(*) from finance.pnl_sites), 'can_view_site', finance.pnl_can_view_site(site_f)));
    reset role;
  end if;

  -- ===== H. all-sites EDIT grant: writes, OCC, idempotency, month close/reopen =====
  perform set_config('request.jwt.claim.sub', sa::text, true); perform set_config('request.jwt.claims', json_build_object('sub', sa, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform finance.pnl_set_access_grant(gen_random_uuid(), finmod, 'all_sites_edit', 'smoke');
  reset role;
  perform set_config('request.jwt.claim.sub', finmod::text, true); perform set_config('request.jwt.claims', json_build_object('sub', finmod, 'role', 'authenticated')::text, true);
  set local role authenticated;
  rid := gen_random_uuid();
  res1 := finance.pnl_save_monthly_figures(rid, ctr, '2026-05', 0, '{"sale_revenue": 7}');
  res2 := finance.pnl_save_monthly_figures(rid, ctr, '2026-05', 0, '{"sale_revenue": 7}');
  r := r || jsonb_build_object('H_edit', jsonb_build_object('save_ok', res1 ? 'month', 'replay_flag', res2 -> 'replayed', 'same_version', (res1 -> 'month' -> 'row_version') = (res2 -> 'month' -> 'row_version'),
        'may_rows', (select count(*) from finance.pnl_monthly_figures where contract_id = ctr and period_month = '2026-05-01')));
  begin perform finance.pnl_save_monthly_figures(gen_random_uuid(), ctr, '2026-04', mv - 1, '{"sale_revenue": 1}'); r := jsonb_set(r, '{H_edit,stale_save}', '"NO ERROR"');
  exception when others then r := jsonb_set(r, '{H_edit,stale_save}', to_jsonb(sqlstate)); end;
  begin perform finance.pnl_save_monthly_figures(gen_random_uuid(), ctr, '2026-04', mv, '{"sale_revenue": 1.005}'); r := jsonb_set(r, '{H_edit,three_decimals}', '"NO ERROR"');
  exception when others then r := jsonb_set(r, '{H_edit,three_decimals}', to_jsonb(sqlstate)); end;
  begin perform finance.pnl_set_month_status(gen_random_uuid(), ctr, '2026-04', mv, 'closed', 'smoke'); r := jsonb_set(r, '{H_edit,close_by_non_admin}', '"NO ERROR"');
  exception when others then r := jsonb_set(r, '{H_edit,close_by_non_admin}', to_jsonb(sqlstate)); end;
  reset role;
  perform set_config('request.jwt.claim.sub', sa::text, true); perform set_config('request.jwt.claims', json_build_object('sub', sa, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v := finance.pnl_set_month_status(gen_random_uuid(), ctr, '2026-04', mv, 'closed', 'smoke close');
  mv := (v -> 'month' ->> 'row_version')::int;
  r := jsonb_set(r, '{H_edit,close_by_super_admin}', to_jsonb(v -> 'month' ->> 'status'));
  reset role;
  perform set_config('request.jwt.claim.sub', finmod::text, true); perform set_config('request.jwt.claims', json_build_object('sub', finmod, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform finance.pnl_save_monthly_figures(gen_random_uuid(), ctr, '2026-04', mv, '{"sale_revenue": 1}'); r := jsonb_set(r, '{H_edit,save_closed_month}', '"NO ERROR"');
  exception when others then r := jsonb_set(r, '{H_edit,save_closed_month}', to_jsonb(sqlstate)); end;
  reset role;
  perform set_config('request.jwt.claim.sub', sa::text, true); perform set_config('request.jwt.claims', json_build_object('sub', sa, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform finance.pnl_set_month_status(gen_random_uuid(), ctr, '2026-04', mv, 'open', null); r := jsonb_set(r, '{H_edit,reopen_without_reason}', '"NO ERROR"');
  exception when others then r := jsonb_set(r, '{H_edit,reopen_without_reason}', to_jsonb(sqlstate)); end;
  v := finance.pnl_set_month_status(gen_random_uuid(), ctr, '2026-04', mv, 'open', 'smoke reopen');
  r := jsonb_set(r, '{H_edit,reopen_with_reason}', to_jsonb(v -> 'month' ->> 'status'));

  -- ===== K. direct table writes and internal helpers are refused =====
  begin insert into finance.pnl_sites (code, name) values (tag || 'D', 'direct'); r := r || '{"K_direct_insert":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('K_direct_insert', sqlstate); end;
  begin update finance.pnl_monthly_figures set notes = 'x' where contract_id = ctr; r := r || '{"K_direct_update":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('K_direct_update', sqlstate); end;
  begin delete from finance.pnl_audit_log where site_id = site_f; r := r || '{"K_direct_delete_audit":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('K_direct_delete_audit', sqlstate); end;
  begin perform finance.pnl__money('1', 'x'); r := r || '{"K_internal_helper":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('K_internal_helper', sqlstate); end;
  begin perform finance.pnl__apply_privileges(); r := r || '{"K_apply_privileges":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('K_apply_privileges', sqlstate); end;
  reset role;
  begin update finance.pnl_audit_log set note = 'x' where site_id = site_f; r := r || '{"K_owner_update_audit":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('K_owner_update_audit', sqlstate); end;

  -- ===== L. anon =====
  set local role anon;
  begin perform count(*) from finance.pnl_sites; r := r || '{"L_anon_select":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('L_anon_select', sqlstate); end;
  begin perform finance.pnl_has_module_access(); r := r || '{"L_anon_rpc":"NO ERROR"}'; exception when others then r := r || jsonb_build_object('L_anon_rpc', sqlstate); end;
  reset role;

  raise exception using errcode = 'P0001', message = 'PNLSMOKE:' || r::text;  -- forces rollback of everything above
end;
$t$;
