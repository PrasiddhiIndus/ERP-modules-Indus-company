-- relations
select coalesce(jsonb_agg(x order by x.name), '[]') as v from (
  select c.relname as name, c.relkind::text as kind, c.relrowsecurity as rls, c.relforcerowsecurity as force_rls,
         coalesce(array_to_string(c.reloptions, ','), '') as options
  from pg_class c where c.relnamespace = 'finance'::regnamespace and c.relname like 'pnl\_%' and c.relkind in ('r','v','S','m','p')) x;
-- columns
select coalesce(jsonb_agg(x order by x.t, x.c), '[]') as v from (
  select table_name t, column_name c, data_type || coalesce('(' || numeric_precision || ',' || numeric_scale || ')', '') as type,
         is_nullable n, coalesce(column_default, '') d, is_identity i
  from information_schema.columns where table_schema = 'finance' and table_name like 'pnl\_%') x;
-- indexes
select coalesce(jsonb_agg(x order by x.name), '[]') as v from (
  select i.relname as name, t.relname as tbl, pg_get_indexdef(i.oid) as def
  from pg_index ix join pg_class i on i.oid = ix.indexrelid join pg_class t on t.oid = ix.indrelid
  where t.relnamespace = 'finance'::regnamespace and t.relname like 'pnl\_%') x;
-- constraints
select coalesce(jsonb_agg(x order by x.tbl, x.name), '[]') as v from (
  select t.relname as tbl, co.conname as name, co.contype::text as type, pg_get_constraintdef(co.oid) as def
  from pg_constraint co join pg_class t on t.oid = co.conrelid
  where t.relnamespace = 'finance'::regnamespace and t.relname like 'pnl\_%') x;
-- triggers
select coalesce(jsonb_agg(x order by x.tbl, x.name), '[]') as v from (
  select t.relname as tbl, tg.tgname as name, tg.tgenabled::text as enabled, p.proname as fn, tg.tgtype as type
  from pg_trigger tg join pg_class t on t.oid = tg.tgrelid join pg_proc p on p.oid = tg.tgfoid
  where not tg.tgisinternal and t.relnamespace = 'finance'::regnamespace and t.relname like 'pnl\_%') x;
-- functions
select coalesce(jsonb_agg(x order by x.sig), '[]') as v from (
  select p.oid::regprocedure::text as sig, p.prosecdef as secdef, p.provolatile::text as vol,
         coalesce(array_to_string(p.proconfig, ';'), '') as config, md5(p.prosrc) as src_md5,
         pg_get_function_result(p.oid) as result
  from pg_proc p where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%') x;
-- function execute privileges
select coalesce(jsonb_agg(x order by x.fn, x.grantee), '[]') as v from (
  select p.proname as fn, coalesce(r.rolname, 'PUBLIC') as grantee
  from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  left join pg_roles r on r.oid = a.grantee
  where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%' and a.privilege_type = 'EXECUTE'
    and coalesce(r.rolname, 'PUBLIC') in ('PUBLIC', 'anon', 'authenticated', 'service_role')) x;
-- table privileges
select coalesce(jsonb_agg(x order by x.tbl, x.grantee, x.priv), '[]') as v from (
  select c.relname as tbl, coalesce(r.rolname, 'PUBLIC') as grantee, a.privilege_type as priv
  from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  left join pg_roles r on r.oid = a.grantee
  where c.relnamespace = 'finance'::regnamespace and c.relname like 'pnl\_%' and c.relkind in ('r','v','S')
    and coalesce(r.rolname, 'PUBLIC') in ('PUBLIC', 'anon', 'authenticated', 'service_role')) x;
-- policies
select coalesce(jsonb_agg(x order by x.tbl, x.name), '[]') as v from (
  select tablename as tbl, policyname as name, cmd, permissive, roles::text as roles, coalesce(qual, '') as qual, coalesce(with_check, '') as with_check
  from pg_policies where schemaname = 'finance' and tablename like 'pnl\_%') x;
-- view definitions
select coalesce(jsonb_agg(x order by x.name), '[]') as v from (
  select c.relname as name, md5(pg_get_viewdef(c.oid)) as def_md5
  from pg_class c where c.relnamespace = 'finance'::regnamespace and c.relname like 'pnl\_%' and c.relkind = 'v') x;
-- data: library + settings
select jsonb_build_object(
  'library', (select jsonb_agg(jsonb_build_object('kind', kind, 'name', name, 'template_sort', template_sort,
               'parent', (select p.name from finance.pnl_component_library p where p.id = l.default_parent_id)) order by kind, name)
              from finance.pnl_component_library l),
  'settings', (select jsonb_agg(jsonb_build_object('target', target_margin_pct, 'warning', warning_margin_pct, 'currency', currency_code)) from finance.pnl_settings)) as v;
