with f as (
  select p.oid, p.proname, p.prosecdef, coalesce(array_to_string(p.proconfig, ';'), '') cfg, replace(p.prosrc, chr(13), '') src,
         pg_get_userbyid(p.proowner) owner
  from pg_proc p where p.pronamespace = 'finance'::regnamespace and p.proname like 'pnl\_%'
),
sl as (  -- every non-pnl object in finance (Site Ledger and others)
  select c.relname n from pg_class c where c.relnamespace = 'finance'::regnamespace and c.relname not like 'pnl\_%' and c.relkind in ('r','v','m','p','S')
  union select p.proname from pg_proc p where p.pronamespace = 'finance'::regnamespace and p.proname not like 'pnl\_%'
)
select jsonb_build_object(
  'secdef_count', (select count(*) from f where prosecdef),
  'secdef_without_search_path', (select coalesce(jsonb_agg(proname), '[]') from f where prosecdef and cfg not like '%search_path=%'),
  'search_path_values', (select jsonb_agg(distinct cfg) from f where prosecdef),
  'owners', (select jsonb_agg(distinct owner) from f),
  'qualified_refs_to_non_pnl_finance', (select coalesce(jsonb_agg(distinct m[1]), '[]') from f, regexp_matches(src, 'finance\.([a-z_]+)', 'g') m where m[1] not like 'pnl\_%' and m[1] <> 'pnl'),
  'unqualified_refs_to_finance_objects', (select coalesce(jsonb_agg(distinct f.proname || ' -> ' || sl.n), '[]') from f join sl on f.src ~* ('(from|join|into|update|table)\s+' || sl.n || '\M')),
  'non_pnl_tables_referenced_in_pnl_policies', (select coalesce(jsonb_agg(distinct policyname), '[]') from pg_policies where schemaname = 'finance' and tablename like 'pnl\_%'
        and (coalesce(qual,'') ~ 'finance\.(?!pnl_)' )),
  'create_on_public', jsonb_build_object('authenticated', has_schema_privilege('authenticated', 'public', 'CREATE'), 'anon', has_schema_privilege('anon', 'public', 'CREATE')),
  'create_on_finance', jsonb_build_object('authenticated', has_schema_privilege('authenticated', 'finance', 'CREATE'), 'anon', has_schema_privilege('anon', 'finance', 'CREATE')),
  'profit_loss_schema_exists', exists (select 1 from pg_namespace where nspname = 'profit_loss'),
  'profit_loss_text_in_functions', (select count(*) from pg_proc where prosrc ilike '%profit_loss%'),
  'profit_loss_text_in_views', (select count(*) from pg_views where definition ilike '%profit_loss%'),
  'non_prefixed_objects_named_pnl', (select coalesce(jsonb_agg(relname), '[]') from pg_class where relnamespace = 'finance'::regnamespace and relname ilike '%pnl%' and relname not like 'pnl\_%'),
  'pnl_objects_outside_finance', (select coalesce(jsonb_agg(n.nspname || '.' || c.relname), '[]') from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relname like 'pnl\_%' and n.nspname <> 'finance'),
  'pnl_functions_outside_finance', (select coalesce(jsonb_agg(n.nspname || '.' || p.proname), '[]') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname like 'pnl\_%' and n.nspname <> 'finance')
) v
