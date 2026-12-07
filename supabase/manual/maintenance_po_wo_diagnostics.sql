-- READ-ONLY diagnostics: maintenance.po_wo not showing M&M POs, and what is left in public.
-- Run in the Supabase SQL editor on staging (then production). Nothing is changed:
-- section 6 runs inside a transaction that is rolled back.

-- 1) The view exists, has the expected options and definition.
select c.oid::regclass as view, c.reloptions, pg_get_viewdef(c.oid, true) as definition
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'maintenance' and c.relname = 'po_wo';
-- expect reloptions {security_invoker=on,security_barrier=on,check_option=cascaded}

-- 2) Schema exposed to the API? (Dashboard → Settings → API → Exposed schemas writes this.)
select rolname, rolconfig from pg_roles where rolname = 'authenticator';
-- expect pgrst.db_schemas=...,maintenance  (missing → every maintenance.* request fails with PGRST106)

-- 3) Grants.
select grantee, privilege_type from information_schema.role_table_grants
where table_schema = 'maintenance' and table_name = 'po_wo' order by grantee, privilege_type;
select has_schema_privilege('authenticated', 'maintenance', 'USAGE') as auth_usage_maintenance,
       has_schema_privilege('authenticated', 'billing', 'USAGE')     as auth_usage_billing,
       has_table_privilege('authenticated', 'billing.po_wo', 'SELECT') as auth_select_billing_po_wo;

-- 4) How M&M is stored (the view matches vertical M&M/MM, or an IFSPL-M&M-… OC number).
select vertical, split_part(btrim(coalesce(oc_number, '')), '-', 2) as oc_segment, count(*)
from billing.po_wo
group by 1, 2
order by 3 desc;

-- 5) View vs source (as postgres — no RLS): counts must be equal.
select
  (select count(*) from maintenance.po_wo) as view_rows,
  (select count(*) from billing.po_wo
    where lower(replace(coalesce(vertical, ''), ' ', '')) in ('mm', 'm&m')
       or (btrim(coalesce(oc_number, '')) like 'IFSPL-%'
           and lower(split_part(btrim(oc_number), '-', 2)) in ('mm', 'm&m'))) as source_rows;

-- 6) As a real Maintenance user (RLS applied). Replace the uuid with that user's auth id.
begin;
  set local role authenticated;
  select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'authenticated')::text, true);
  select (select count(*) from maintenance.po_wo) as visible_via_view,
         (select count(*) from billing.po_wo
           where lower(replace(coalesce(vertical, ''), ' ', '')) in ('mm', 'm&m')) as visible_in_billing;
rollback;

-- 7) RLS on the source (the view applies these to the caller).
select policyname, cmd, roles, qual from pg_policies where schemaname = 'billing' and tablename = 'po_wo';

-- 8) Maintenance-owned objects still in public (Issue 2 inventory).
select c.relname, c.relkind,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies,
       (select count(*) from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal) as triggers,
       c.reltuples::bigint as approx_rows
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname like 'maintenance\_%' and c.relkind in ('r', 'v', 'm', 'S')
order by c.relname;

select p.proname, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'maintenance\_%'
order by 1;

-- 9) Was the Enquiry Register migration (20261207120000, public.maintenance_enq_*) applied?
select to_regclass('public.maintenance_enq_records') as enquiry_register_records;

-- 10) Exact row counts of every public.maintenance_* table (must all be 0 before moving).
select t.table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint as rows
from information_schema.tables t
where t.table_schema = 'public' and t.table_type = 'BASE TABLE' and t.table_name like 'maintenance\_%'
order by 1;

-- 11) Realtime publication membership (the Maintenance dashboard subscribes to two tables).
select schemaname, tablename from pg_publication_tables
where pubname = 'supabase_realtime' and (tablename like 'maintenance%' or schemaname = 'maintenance');

-- 12) Storage policies that mention Maintenance tables (bucket itself stays).
select policyname, qual, with_check from pg_policies
where schemaname = 'storage' and (qual ilike '%maintenance%' or with_check ilike '%maintenance%');
