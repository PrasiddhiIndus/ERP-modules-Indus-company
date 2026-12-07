-- READ-ONLY audit before moving Maintenance objects into the `maintenance` schema.
-- Run in the Supabase SQL editor (staging first, then production). It changes nothing.
-- Paste the results back for review before any migration is applied.

-- 1) Which legacy Maintenance tables exist, and how many rows each holds (exact count).
select t.table_name,
       (xpath('/row/c/text()',
              query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint
         as row_count
from information_schema.tables t
where t.table_schema = 'public'
  and t.table_type = 'BASE TABLE'
  and (t.table_name like 'maintenance\_%' or t.table_name like 'mm\_oc\_%')
order by t.table_name;

-- 2) Tables the app expects but that are missing.
select expected as missing_table
from unnest(array[
  'maintenance_enquiries', 'maintenance_enquiry_documents', 'maintenance_quotations',
  'maintenance_quotation_items', 'maintenance_quotation_revisions', 'maintenance_costing_sheets',
  'maintenance_clients', 'maintenance_contracts', 'maintenance_follow_ups', 'maintenance_site_visits',
  'maintenance_expo_seminars', 'maintenance_expo_visitors', 'maintenance_gst_documents',
  'maintenance_mail_templates', 'maintenance_notifications', 'maintenance_products'
]) as expected
where to_regclass('public.' || expected) is null;

-- 3) Columns of every existing legacy table (needed to recreate / verify definitions).
select table_name, ordinal_position, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name like 'maintenance\_%'
order by table_name, ordinal_position;

-- 4) Foreign keys INTO or OUT OF Maintenance tables (cross-module dependencies to preserve).
select con.conname,
       con.conrelid::regclass  as from_table,
       con.confrelid::regclass as to_table
from pg_constraint con
where con.contype = 'f'
  and (con.conrelid::regclass::text like '%maintenance\_%' or con.confrelid::regclass::text like '%maintenance\_%');

-- 5) Views / materialized views that depend on Maintenance tables.
select distinct v.oid::regclass as dependent_view, t.oid::regclass as maintenance_table
from pg_depend d
join pg_rewrite r on r.oid = d.objid
join pg_class v on v.oid = r.ev_class
join pg_class t on t.oid = d.refobjid
where t.relname like 'maintenance\_%' and v.oid <> t.oid;

-- 6) Functions whose name or body mentions Maintenance tables (excluding mm_oc_*).
select n.nspname as schema, p.proname as function, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema')
  and p.proname not like 'mm\_oc\_%'
  and (p.proname ilike '%maintenance%' or pg_get_functiondef(p.oid) ilike '%maintenance\_%')
  and p.prokind = 'f';

-- 7) Triggers and RLS policies on Maintenance tables.
select event_object_table as table_name, trigger_name, action_timing, event_manipulation, action_statement
from information_schema.triggers
where event_object_schema = 'public' and event_object_table like 'maintenance\_%';

select tablename, policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public' and tablename like 'maintenance\_%';

-- 8) Storage: files in the maintenance-documents bucket (bucket itself stays where it is).
select bucket_id, count(*) as objects
from storage.objects
where bucket_id = 'maintenance-documents'
group by bucket_id;

-- 9) Does a `maintenance` schema already exist?
select nspname from pg_namespace where nspname = 'maintenance';

-- 10) M&M PO/WO scope in billing.po_wo (source for maintenance.po_wo). Read-only.
-- 10a) Exact live column list of billing.po_wo (destination mirrors this).
select ordinal_position, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'billing' and table_name = 'po_wo'
order by ordinal_position;

-- 10b) Stored vertical values and row counts (confirms how M&M is spelled).
select vertical, count(*) from billing.po_wo group by vertical order by 2 desc;

-- 10c) Rows that would be copied (vertical M&M / MM), with child and invoice counts.
with mm as (
  select id from billing.po_wo
  where lower(replace(coalesce(vertical, ''), ' ', '')) in ('mm', 'm&m')
     or (btrim(coalesce(oc_number, '')) like 'IFSPL-%'
         and lower(split_part(btrim(oc_number), '-', 2)) in ('mm', 'm&m'))
)
select
  (select count(*) from mm)                                                         as mm_po_rows,
  (select count(*) from billing.po_rate_category r join mm on mm.id = r.po_id)      as rate_rows,
  (select count(*) from billing.po_contact_log c join mm on mm.id = c.po_id)        as contact_rows,
  (select count(*) from billing.invoice i join mm on mm.id = i.po_id)               as invoice_rows,
  (select count(*) from billing.add_on_invoice a join mm on mm.id = a.po_id)        as add_on_rows,
  (select count(*) from billing.billing_cycle_config b join mm on mm.id = b.po_id)  as cycle_config_rows,
  (select count(*) from billing.po_price_escalation_history h join mm on mm.id = h.po_id) as escalation_rows;

-- 10d) M&M rows whose module marker is not the Maintenance bag (would need a decision).
-- 10d-2) Rows where OC segment and vertical disagree about M&M (shown by OC segment):
select id, vertical, oc_number from billing.po_wo
where (lower(replace(coalesce(vertical, ''), ' ', '')) in ('mm', 'm&m'))
   <> (btrim(coalesce(oc_number, '')) like 'IFSPL-%' and lower(split_part(btrim(oc_number), '-', 2)) in ('mm', 'm&m'))
  and btrim(coalesce(oc_number, '')) like 'IFSPL-%';
select id, vertical, oc_number, po_wo_number
from billing.po_wo
where lower(replace(coalesce(vertical, ''), ' ', '')) in ('mm', 'm&m')
  and not (coalesce(to_jsonb(po_wo) -> 'update_history', '[]'::jsonb)::text like '%__COMMERCIAL_MODULE__:rm-mm-amc-iev%');

-- 10e) RLS policies and triggers on billing.po_wo (destination copies the access rule).
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'billing' and tablename = 'po_wo';
select trigger_name, action_timing, event_manipulation, action_statement
from information_schema.triggers where event_object_schema = 'billing' and event_object_table = 'po_wo';
