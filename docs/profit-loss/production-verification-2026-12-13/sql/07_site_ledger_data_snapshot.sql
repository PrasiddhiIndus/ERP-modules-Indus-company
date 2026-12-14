with t as (
  select c.relname, exists (select 1 from information_schema.columns where table_schema = 'finance' and table_name = c.relname and column_name = 'updated_at') has_upd
  from pg_class c where c.relnamespace = 'finance'::regnamespace and c.relkind = 'r' and c.relname not like 'pnl\_%'
)
select jsonb_agg(jsonb_build_object('table', relname,
  'rows', (xpath('/row/n/text()', query_to_xml(format('select count(*) n from finance.%I', relname), false, true, '')))[1]::text::bigint,
  'md5', (xpath('/row/h/text()', query_to_xml(format('select md5(coalesce(string_agg(x::text, ''|'' order by x::text), '''')) h from finance.%I x', relname), false, true, '')))[1]::text,
  'changed_since_pnl', case when has_upd then (xpath('/row/n/text()', query_to_xml(format('select count(*) n from finance.%I where updated_at >= %L', relname, '2026-12-13 07:56:17+00'), false, true, '')))[1]::text::bigint end,
  'max_updated_at', case when has_upd then (xpath('/row/m/text()', query_to_xml(format('select max(updated_at) m from finance.%I', relname), false, true, '')))[1]::text end
) order by relname) v from t
