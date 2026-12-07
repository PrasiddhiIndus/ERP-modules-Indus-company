-- Maintenance schema — verification queries for Production
--
-- Section A: run BEFORE the migrations.  Read-only.
-- Section B: run AFTER the migrations.   Read-only.
-- Section C: RLS smoke test as a real user. Runs inside BEGIN … ROLLBACK: nothing is kept.
--
-- Run each numbered block on its own in the Supabase SQL editor and compare with "expect".
-- Runbook: supabase/manual/maintenance_schema_runbook.md

-- ============================================================================
-- A. PRE-MIGRATION CHECKS  (read-only)
-- ============================================================================

-- A1. Which of the five Maintenance migrations are already in place? (objects, not history rows)
select
  to_regnamespace('maintenance')                         is not null as schema_exists,
  to_regprocedure('maintenance.can_access()')            is not null as m115_foundation,
  to_regclass('maintenance.enquiry_register')            is not null as m120_enquiry_register,
  to_regclass('maintenance.po_wo')                       is not null as m130_po_wo_view,
  to_regclass('maintenance.quotations')                  is not null as m140_core_tables,
  exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'maintenance_documents_select')
                                                                     as m150_storage_policies;
-- expect on a fresh database: all false (m130 may be true if the po_wo view was applied earlier).

-- A1b. Migration history table, if the CLI is used to track versions (may not exist / may be empty).
select version, name
from supabase_migrations.schema_migrations
where version between '20261207115000' and '20261207150000'
order by version;

-- A2. ASSUMPTION CHECK — legacy public.maintenance_* tables: do they exist, and are they empty?
--     The core migration STOPS if any of these has rows (expect: no rows, or every count = 0).
select t.table_name,
       (xpath('/row/c/text()',
              query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint as row_count
from information_schema.tables t
where t.table_schema = 'public' and t.table_type = 'BASE TABLE' and t.table_name like 'maintenance\_%'
order by 1;

-- A3. Earlier draft of the Enquiry Register (public.maintenance_enq_*) must NOT be present.
select to_regclass('public.maintenance_enq_records') as earlier_register_draft;   -- expect: null

-- A4. Shared objects the migrations reference (all must be true).
select
  to_regclass('public.profiles')                                      is not null as profiles,
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'profiles'
            and column_name = 'allowed_sub_modules' and data_type = 'jsonb')        as profiles_allowed_sub_modules_jsonb,
  to_regprocedure('public.current_user_can_access_module(text)')      is not null as current_user_can_access_module,
  to_regprocedure('public.normalize_erp_role(text)')                  is not null as normalize_erp_role,
  to_regprocedure('public.set_updated_at()')                          is not null as set_updated_at,
  to_regclass('public.admin_ifsp_employee_master')                    is not null as employee_master,
  to_regclass('billing.po_wo')                                        is not null as billing_po_wo,
  to_regclass('public.marketing_products')                            is not null as marketing_products,
  exists (select 1 from pg_publication where pubname = 'supabase_realtime')       as realtime_publication;

-- A4b. Employee Master columns used by maintenance.enquiry_assignee_names() (expect 4 rows).
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'admin_ifsp_employee_master'
  and column_name in ('full_name', 'employee_code', 'department', 'status');

-- A5. Anything already inside the maintenance schema (name collisions). Expect: nothing, or only po_wo.
select c.relname, c.relkind
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'maintenance'
order by 1;
select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'maintenance' order by 1;

-- A6. Schemas exposed to the API. `maintenance` must be added in Dashboard → Settings → API →
--     Exposed schemas (writes pgrst.db_schemas). Before: probably absent. After step 6: present.
select rolname, rolconfig from pg_roles where rolname = 'authenticator';

-- A7. Storage buckets and existing policies that mention them.
select id, name, public, created_at from storage.buckets
where id in ('maintenance-documents', 'quotation-signatures');
select bucket_id, count(*) as objects from storage.objects
where bucket_id in ('maintenance-documents', 'quotation-signatures') group by 1;
select policyname, cmd, roles, qual, with_check from pg_policies
where schemaname = 'storage' and tablename = 'objects'
  and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%maintenance%';

-- A8. SNAPSHOT of data that must stay untouched. Save this output and compare with B10.
-- Whole-row fingerprints (no column names assumed): any changed value changes the md5.
select 'billing.po_wo' as object, count(*) as rows,
       md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as fingerprint
from billing.po_wo t
union all
select 'billing.po_rate_category', count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), ''))
from billing.po_rate_category t
union all
select 'public.marketing_products', count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), ''))
from public.marketing_products t;

select c.relname as mm_oc_table, c.reltuples::bigint as approx_rows
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname like 'mm\_oc\_%' and c.relkind = 'r'
order by 1;


-- ============================================================================
-- B. POST-MIGRATION CHECKS  (read-only)
-- ============================================================================

-- B1. Objects in the maintenance schema. Expect 22 tables ('r') + 1 view ('v' = po_wo).
select c.relkind, count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'maintenance' and c.relkind in ('r', 'v') group by 1 order by 1;

select c.relname, c.relkind, c.relrowsecurity as rls_on,
       (select count(*) from pg_policies p where p.schemaname = 'maintenance' and p.tablename = c.relname) as policies,
       (select count(*) from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal) as triggers
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'maintenance' and c.relkind in ('r', 'v')
order by 1;
-- expect: rls_on = true for every 'r' row; 4 policies on each core table;
--         core tables 1 trigger (<table>_stamp_audit); enquiry_register 6 triggers.

-- B2. Tables WITHOUT row level security (expect: no rows).
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'maintenance' and c.relkind = 'r' and not c.relrowsecurity;

-- B3. anon has no access anywhere in the schema (expect: all false, and no rows in the 2nd query).
select has_schema_privilege('anon', 'maintenance', 'USAGE')          as anon_usage,
       has_schema_privilege('authenticated', 'maintenance', 'USAGE') as authenticated_usage,
       has_schema_privilege('service_role', 'maintenance', 'USAGE')  as service_role_usage;
select table_name, privilege_type from information_schema.role_table_grants
where table_schema = 'maintenance' and grantee in ('anon', 'PUBLIC');

-- B4. authenticated grants per table (history + deletion requests: SELECT only).
select table_name, string_agg(privilege_type, ',' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'maintenance' and grantee = 'authenticated'
group by 1 order by 1;

-- B5. Functions: SECURITY DEFINER ones must pin search_path; anon must not execute any.
select p.proname, p.prosecdef as security_definer, p.proconfig,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'maintenance'
order by 1;
-- expect: anon_exec = false everywhere; every security_definer row has search_path in proconfig.

-- B6. Foreign keys (all stay inside maintenance or point to auth.users).
select conrelid::regclass as table_name, conname, confrelid::regclass as references
from pg_constraint
where contype = 'f' and connamespace = 'maintenance'::regnamespace
order by 1, 2;

-- B7. Enquiry Register seed data (expect 5 kinds, 26 options, 19 fields).
select (select count(*) from maintenance.enquiry_register_dropdown_kinds)    as kinds,
       (select count(*) from maintenance.enquiry_register_dropdown_options)  as options,
       (select count(*) from maintenance.enquiry_register_field_definitions) as fields;

-- B8. maintenance.po_wo: options, and same M&M rows as billing.po_wo (as postgres, no RLS).
select c.reloptions from pg_class c where c.oid = 'maintenance.po_wo'::regclass;
-- expect {security_invoker=on,security_barrier=on,check_option=cascaded}
select
  (select count(*) from maintenance.po_wo) as view_rows,
  (select count(*) from billing.po_wo
    where lower(replace(coalesce(vertical, ''), ' ', '')) in ('mm', 'm&m')
       or (btrim(coalesce(oc_number, '')) like 'IFSPL-%'
           and lower(split_part(btrim(oc_number), '-', 2)) in ('mm', 'm&m'))) as source_mm_rows;
-- expect view_rows = source_mm_rows
select vertical, split_part(btrim(coalesce(oc_number, '')), '-', 2) as oc_segment, count(*)
from maintenance.po_wo group by 1, 2 order by 3 desc;
-- expect only M&M / MM verticals or IFSPL-M&M-… OC numbers

-- B9. Realtime + storage.
select schemaname, tablename from pg_publication_tables
where pubname = 'supabase_realtime' and schemaname = 'maintenance' order by 2;
-- expect quotation_revisions, site_visits
select policyname, cmd from pg_policies
where schemaname = 'storage' and tablename = 'objects' and policyname like 'maintenance_documents_%' order by 1;
-- expect 4 rows (select, insert, update, delete)
select id, public from storage.buckets where id = 'maintenance-documents';

-- B10. Untouched data: rerun A8 and compare. Rows and fingerprints must be identical
--      (apart from normal business activity between the two runs).

-- B11. Legacy public.maintenance_* tables are unchanged: rerun A2 and compare.

-- B12. API exposure (after adding `maintenance` under Exposed schemas): rerun A6;
--      pgrst.db_schemas must contain maintenance.


-- ============================================================================
-- C. RLS SMOKE TEST as real users  (everything is rolled back)
-- ============================================================================
-- Replace the two UUIDs with real auth user ids:
--   :maintenance_user  — a user WITH Maintenance module access
--   :other_user        — a user WITHOUT Maintenance module access

-- C1. Maintenance user: can read, create and link records (expect counts 1 / 1 / 1, then rollback).
begin;
  set local role authenticated;
  select set_config('request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);

  select maintenance.can_access() as can_access;                     -- expect true

  insert into maintenance.clients (client_name) values ('RLS smoke test client');
  insert into maintenance.enquiries (enquiry_number, client_id)
    select 'ENQ/SMOKE/0001', id from maintenance.clients where client_name = 'RLS smoke test client';
  insert into maintenance.quotations (quotation_number, enquiry_id, client_id)
    select 'QT/SMOKE/0001', e.id, e.client_id from maintenance.enquiries e where e.enquiry_number = 'ENQ/SMOKE/0001';

  select (select count(*) from maintenance.clients    where client_name = 'RLS smoke test client') as clients,
         (select count(*) from maintenance.enquiries  where enquiry_number = 'ENQ/SMOKE/0001')     as enquiries,
         (select count(*) from maintenance.quotations where quotation_number = 'QT/SMOKE/0001')    as quotations;
  -- audit stamping: created_by must equal the JWT sub
  select created_by from maintenance.clients where client_name = 'RLS smoke test client';
  select count(*) as po_wo_visible from maintenance.po_wo;           -- M&M POs this user can see in Billing
rollback;

-- C2. User without Maintenance access: sees nothing, cannot write (expect 0 rows, then an RLS error).
begin;
  set local role authenticated;
  select set_config('request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-000000000002', 'role', 'authenticated')::text, true);
  select maintenance.can_access() as can_access;                     -- expect false
  select count(*) as visible_clients from maintenance.clients;       -- expect 0
  insert into maintenance.clients (client_name) values ('should fail'); -- expect: new row violates row-level security policy
rollback;

-- C3. anon: no schema access at all (expect: permission denied for schema maintenance).
begin;
  set local role anon;
  select count(*) from maintenance.clients;
rollback;
