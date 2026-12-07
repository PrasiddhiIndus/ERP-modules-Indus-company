-- Maintenance — maintenance.po_wo (live view over billing.po_wo, M&M rows only)
--
-- Decision (2026-12-07): no copy. billing.po_wo stays the single source of truth for every
-- Commercial vertical; Maintenance → M&M PO Entry reads and writes its rows through this view.
-- Invoices, rate categories, contact log, cycle tracker, approvals (PoApprovalBell), dashboards
-- and every other module keep using billing.* exactly as before.
--
-- Safety
--   * No row in billing.* is inserted, updated, deleted or copied by this migration.
--   * security_invoker = on → billing.po_wo RLS (vertical access) and grants apply to the caller,
--     so the view can never show or change more than the user could through billing.po_wo.
--   * security_barrier = on → the M&M filter is applied before any user-supplied predicate.
--   * WITH CASCADED CHECK OPTION → rows written through the view must stay M&M; the view cannot
--     create or move a PO into another vertical.
--   * Only authenticated / service_role are granted; anon gets nothing.
--   * Idempotent: safe to run again (create schema if not exists / create or replace view).
--
-- Rollback: supabase/rollbacks/20261207130000_maintenance_po_wo_view_down.sql
--   drops the view only. The app falls back to billing.po_wo when the view is missing.

create schema if not exists maintenance;

comment on schema maintenance is
  'Maintenance module database objects. Shared ERP data stays in public / billing and is referenced, never copied.';

revoke all on schema maintenance from public, anon;
grant usage on schema maintenance to authenticated, service_role;

-- Future Maintenance objects: never readable by anon by default.
alter default privileges in schema maintenance revoke all on tables from public, anon;
alter default privileges in schema maintenance revoke all on functions from public, anon;
alter default privileges in schema maintenance revoke all on sequences from public, anon;

create or replace view maintenance.po_wo
with (security_invoker = on, security_barrier = on)
as
select *
from billing.po_wo
-- Same rule as M&M PO Entry (POEntryRm poDepartmentLabel): an IFSPL OC number's segment decides
-- the department; otherwise the vertical column does.
where lower(replace(coalesce(vertical, ''), ' ', '')) in ('mm', 'm&m')
   or (
     btrim(coalesce(oc_number, '')) like 'IFSPL-%'
     and lower(split_part(btrim(oc_number), '-', 2)) in ('mm', 'm&m')
   )
with cascaded check option;

comment on view maintenance.po_wo is
  'M&M PO/WO rows of billing.po_wo (live, updatable, no copy). Used by Maintenance → M&M PO Entry. Billing RLS applies (security_invoker).';

revoke all on maintenance.po_wo from public, anon;
grant select, insert, update, delete on maintenance.po_wo to authenticated;
grant all on maintenance.po_wo to service_role;

-- No index is added to billing.po_wo: the source table is left exactly as it is.

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Validation (read-only; run after applying, results must match)
-- ---------------------------------------------------------------------------
-- M&M predicate used below (same as the view):
--   lower(replace(coalesce(vertical,''),' ','')) in ('mm','m&m')
--   or (btrim(coalesce(oc_number,'')) like 'IFSPL-%' and lower(split_part(btrim(oc_number),'-',2)) in ('mm','m&m'))
-- 1) Same M&M rows in view and source (as service role / SQL editor):
--    select (select count(*) from maintenance.po_wo) as view_rows,
--           (select count(*) from billing.po_wo where <M&M predicate>) as source_rows;
-- 2) View ids = source M&M ids, both directions (expect 0 and 0):
--    select count(*) from billing.po_wo b where <M&M predicate>
--       and not exists (select 1 from maintenance.po_wo v where v.id = b.id);
--    select count(*) from maintenance.po_wo v
--       where not exists (select 1 from billing.po_wo b where b.id = v.id);
-- 3) No duplicate ids:
--    select id, count(*) from maintenance.po_wo group by id having count(*) > 1;    -- expect none
-- 4) Child links resolve (rates / contacts stay in billing, keyed by the same id):
--    select count(*) from billing.po_rate_category r
--      left join maintenance.po_wo p on p.id = r.po_id
--     where p.id is null and r.po_id in (select id from billing.po_wo where <M&M predicate>);  -- expect 0
-- 5) Check option blocks other verticals (expect an error, nothing written):
--    begin;
--    update maintenance.po_wo set vertical = 'R&M', oc_number = 'IFSPL-R&M-TEST'
--     where id = (select id from maintenance.po_wo limit 1);
--    rollback;
