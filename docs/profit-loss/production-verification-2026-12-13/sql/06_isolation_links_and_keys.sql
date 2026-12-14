select jsonb_build_object(
  'pnl_rows_after_smoke', (select jsonb_build_object('sites', (select count(*) from finance.pnl_sites), 'contracts', (select count(*) from finance.pnl_contracts),
       'monthly_figures', (select count(*) from finance.pnl_monthly_figures), 'access_grants', (select count(*) from finance.pnl_access_grants),
       'site_access', (select count(*) from finance.pnl_site_access), 'request_log', (select count(*) from finance.pnl_request_log),
       'audit_log', (select count(*) from finance.pnl_audit_log), 'audit_seq_last', (select last_value from finance.pnl_audit_log_id_seq))),
  'pnl_applied_at', (select min(occurred_at) from finance.pnl_audit_log),
  'schema_migrations_pnl', (select coalesce(jsonb_agg(version || ' ' || coalesce(name, '') order by version), '[]') from supabase_migrations.schema_migrations where version like '20261214%'),
  'schema_migrations_after_pnl', (select coalesce(jsonb_agg(version order by version), '[]') from supabase_migrations.schema_migrations where version > '20261214160000'),
  -- links between pnl objects and anything else
  'fk_pnl_to_non_pnl', (select coalesce(jsonb_agg(conname), '[]') from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_class r on r.oid = c.confrelid
        where c.contype = 'f' and t.relname like 'pnl\_%' and t.relnamespace = 'finance'::regnamespace and not (r.relname like 'pnl\_%' and r.relnamespace = 'finance'::regnamespace)),
  'fk_non_pnl_to_pnl', (select coalesce(jsonb_agg(conname), '[]') from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_class r on r.oid = c.confrelid
        where c.contype = 'f' and r.relname like 'pnl\_%' and r.relnamespace = 'finance'::regnamespace and not (t.relname like 'pnl\_%' and t.relnamespace = 'finance'::regnamespace)),
  'non_pnl_depending_on_pnl', (select coalesce(jsonb_agg(distinct d.classid::regclass::text || ':' || d.objid), '[]') from pg_depend d
        join pg_class r on r.oid = d.refobjid and d.refclassid = 'pg_class'::regclass
        where r.relname like 'pnl\_%' and r.relnamespace = 'finance'::regnamespace
          and not exists (select 1 from pg_class c2 where c2.oid = d.objid and c2.relname like 'pnl\_%')
          and not exists (select 1 from pg_rewrite rw join pg_class c3 on c3.oid = rw.ev_class where rw.oid = d.objid and c3.relname like 'pnl\_%')
          and not exists (select 1 from pg_constraint co join pg_class c4 on c4.oid = co.conrelid where co.oid = d.objid and c4.relname like 'pnl\_%')
          and not exists (select 1 from pg_trigger tg join pg_class c5 on c5.oid = tg.tgrelid where tg.oid = d.objid and c5.relname like 'pnl\_%')
          and not exists (select 1 from pg_policy po join pg_class c6 on c6.oid = po.polrelid where po.oid = d.objid and c6.relname like 'pnl\_%')
          and not exists (select 1 from pg_attrdef ad join pg_class c7 on c7.oid = ad.adrelid where ad.oid = d.objid and c7.relname like 'pnl\_%')
          and not exists (select 1 from pg_type ty where ty.oid = d.objid and ty.typrelid in (select oid from pg_class where relname like 'pnl\_%'))
          and d.classid <> 'pg_class'::regclass),
  'non_pnl_triggers_calling_pnl_fns', (select coalesce(jsonb_agg(tgname), '[]') from pg_trigger tg join pg_proc p on p.oid = tg.tgfoid join pg_class c on c.oid = tg.tgrelid
        where p.proname like 'pnl\_%' and c.relname not like 'pnl\_%'),
  'non_pnl_functions_mentioning_pnl', (select coalesce(jsonb_agg(n.nspname || '.' || p.proname), '[]') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname not like 'pnl\_%' and p.prosrc ~ 'pnl_'),
  'non_pnl_policies_mentioning_pnl', (select coalesce(jsonb_agg(schemaname || '.' || tablename || '.' || policyname), '[]') from pg_policies
        where tablename not like 'pnl\_%' and (coalesce(qual, '') || coalesce(with_check, '')) ~ 'pnl'),
  'event_triggers', (select coalesce(jsonb_agg(evtname || ':' || evtevent), '[]') from pg_event_trigger),
  -- key independence: how existing shared/Site Ledger helpers treat the new finance.pnl key
  'site_ledger_finance_admin_fn', (select pg_get_functiondef('finance.current_user_has_finance_admin()'::regprocedure)),
  'current_user_can_access_module_fn', (select pg_get_functiondef(p.oid) from pg_proc p where p.oid = 'public.current_user_can_access_module(text)'::regprocedure)
) v
