select jsonb_build_object(
  'tables', (select count(*) from pg_class where relnamespace = 'finance'::regnamespace and relkind = 'r' and relname not like 'pnl\_%'),
  'views', (select count(*) from pg_class where relnamespace = 'finance'::regnamespace and relkind = 'v' and relname not like 'pnl\_%'),
  'functions', (select count(*) from pg_proc where pronamespace = 'finance'::regnamespace and proname not like 'pnl\_%'),
  'policies', (select count(*) from pg_policies where schemaname = 'finance' and tablename not like 'pnl\_%'),
  'triggers', (select count(*) from pg_trigger tg join pg_class c on c.oid = tg.tgrelid where not tg.tgisinternal and c.relnamespace = 'finance'::regnamespace and c.relname not like 'pnl\_%'),
  'catalog_md5', md5(
     coalesce((select string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by table_name, column_name) from information_schema.columns where table_schema = 'finance' and table_name not like 'pnl\_%'), '') ||
     coalesce((select string_agg(p.oid::regprocedure::text || md5(replace(p.prosrc, chr(13), '')) || coalesce(array_to_string(p.proconfig, ';'), '') || p.prosecdef::text, ',' order by p.oid::regprocedure::text) from pg_proc p where pronamespace = 'finance'::regnamespace and proname not like 'pnl\_%'), '') ||
     coalesce((select string_agg(tablename || policyname || cmd || coalesce(qual, '') || coalesce(with_check, ''), ',' order by tablename, policyname) from pg_policies where schemaname = 'finance' and tablename not like 'pnl\_%'), '') ||
     coalesce((select string_agg(c.relname || ':' || coalesce(array_to_string(c.relacl, ';'), ''), ',' order by c.relname) from pg_class c where c.relnamespace = 'finance'::regnamespace and c.relname not like 'pnl\_%' and c.relkind in ('r','v','S')), '')),
  'grants_authenticated_on_site_ledger', (select jsonb_object_agg(privilege_type, n) from (select privilege_type, count(*) n from information_schema.role_table_grants
      where table_schema = 'finance' and table_name not like 'pnl\_%' and grantee = 'authenticated' group by 1) x),
  'finance_default_acl', (select coalesce(jsonb_agg(d.defaclobjtype::text || ':' || array_to_string(d.defaclacl, ';')), '[]') from pg_default_acl d where d.defaclnamespace = 'finance'::regnamespace)
) v
