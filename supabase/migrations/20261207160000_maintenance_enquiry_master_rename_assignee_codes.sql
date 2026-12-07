-- Maintenance — Enquiry Register → Enquiry Master (permissions + assignee employee codes)
--
-- What this does:
--   1. Renames User Management / RLS access keys from enquiry-register → enquiry-master
--      (page grant + View/Edit levels), preserving every existing grant.
--   2. Stores Assigned To Person as Employee Master employee_code (display remains the name
--      in the app). Remaps existing dropdown options and enquiry_register.data values where
--      the stored text matches an active Maintenance-department employee name.
--   3. Does NOT drop maintenance.enquiries / enquiry_documents — Quotation Tracker, Follow-up
--      Planner, Costing Sheets and related pages still FK those rows. The legacy Enquiry Master
--      *page* is removed in the app; its table stays for those workflows and audit history.
--
-- Does not touch: Billing, Finance, Projects enquiry tables, or other Maintenance modules.
-- Idempotent. Rollback: supabase/rollbacks/20261207160000_maintenance_enquiry_master_rename_assignee_codes_down.sql

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('maintenance.enquiry_register') is null
     or to_regprocedure('maintenance.enquiry_register_view_only()') is null then
    raise exception 'Run 20261207120000_maintenance_enquiry_register.sql first.';
  end if;
  if to_regclass('public.admin_ifsp_employee_master') is null then
    raise exception 'public.admin_ifsp_employee_master is required for assignee employee codes.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) Access keys: enquiry-register → enquiry-master (profiles.allowed_sub_modules)
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  subs jsonb;
  next_subs jsonb;
  v text;
  seen text[];
begin
  for r in
    select id, allowed_sub_modules
    from public.profiles
    where jsonb_typeof(allowed_sub_modules) = 'array'
      and (
        allowed_sub_modules ? 'maintenance.enquiry-register'
        or allowed_sub_modules ? 'maintenance.enquiry-register.view'
        or allowed_sub_modules ? 'maintenance.enquiry-register.edit'
      )
  loop
    next_subs := '[]'::jsonb;
    seen := array[]::text[];
    for v in
      select jsonb_array_elements_text(r.allowed_sub_modules)
    loop
      v := case v
        when 'maintenance.enquiry-register' then 'maintenance.enquiry-master'
        when 'maintenance.enquiry-register.view' then 'maintenance.enquiry-master.view'
        when 'maintenance.enquiry-register.edit' then 'maintenance.enquiry-master.edit'
        else v
      end;
      if not (v = any (seen)) then
        seen := array_append(seen, v);
        next_subs := next_subs || jsonb_build_array(v);
      end if;
    end loop;
    update public.profiles
    set allowed_sub_modules = next_subs
    where id = r.id
      and allowed_sub_modules is distinct from next_subs;
  end loop;
end $$;

-- View-only helper accepts the new keys (and legacy keys until every client is updated).
create or replace function maintenance.enquiry_register_view_only()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and public.normalize_erp_role(p.role) not in ('super_admin', 'super_admin_pro')
        and jsonb_typeof(p.allowed_sub_modules) = 'array'
        and (
          (
            p.allowed_sub_modules ? 'maintenance.enquiry-master.view'
            and not (p.allowed_sub_modules ? 'maintenance.enquiry-master.edit')
          )
          or (
            p.allowed_sub_modules ? 'maintenance.enquiry-register.view'
            and not (p.allowed_sub_modules ? 'maintenance.enquiry-register.edit')
            and not (p.allowed_sub_modules ? 'maintenance.enquiry-master.edit')
          )
        )
    )
$$;

comment on function maintenance.enquiry_register_view_only() is
  'True when the caller has View-only Maintenance Enquiry Master access (maintenance.enquiry-master.view without .edit). Legacy enquiry-register.* keys still count until fully migrated.';

-- ---------------------------------------------------------------------------
-- 2) Assigned To Person: store Employee Master employee_code
-- ---------------------------------------------------------------------------
comment on function maintenance.enquiry_assignee_names() is
  'Active Maintenance-department employees (name, code) for Maintenance Enquiry Master Assigned Person. App stores employee_code; UI displays full_name.';

-- Dropdown options: name → employee_code (one row per matched name; prefer lowest code on ties).
with matched as (
  select distinct on (o.id)
    o.id as option_id,
    nullif(btrim(em.employee_code::text), '') as employee_code
  from maintenance.enquiry_register_dropdown_options o
  join maintenance.enquiry_register_dropdown_kinds k on k.id = o.kind_id
  join public.admin_ifsp_employee_master em
    on lower(btrim(em.full_name)) = lower(btrim(o.value))
  where k.kind_key = 'assigned_to_person'
    and lower(btrim(coalesce(em.department, ''))) ~ 'maint'
    and lower(btrim(coalesce(em.status, 'active'))) = 'active'
    and coalesce(btrim(em.full_name), '') <> ''
    and nullif(btrim(em.employee_code::text), '') is not null
    -- Skip rows that already look like an employee code present in master.
    and not exists (
      select 1
      from public.admin_ifsp_employee_master em2
      where nullif(btrim(em2.employee_code::text), '') is not null
        and (
          btrim(em2.employee_code::text) = btrim(o.value)
          or (
            btrim(o.value) ~ '^\d+$'
            and btrim(em2.employee_code::text) ~ '^\d+$'
            and btrim(em2.employee_code::text)::bigint = btrim(o.value)::bigint
          )
        )
    )
  order by o.id, em.employee_code
)
update maintenance.enquiry_register_dropdown_options o
set value = m.employee_code
from matched m
where o.id = m.option_id
  and m.employee_code is not null
  and o.value is distinct from m.employee_code;

-- Drop duplicate assignee options that collapse onto the same employee_code after remap.
delete from maintenance.enquiry_register_dropdown_options o
using maintenance.enquiry_register_dropdown_kinds k
where o.kind_id = k.id
  and k.kind_key = 'assigned_to_person'
  and o.ctid not in (
    select distinct on (o2.kind_id, lower(btrim(o2.value))) o2.ctid
    from maintenance.enquiry_register_dropdown_options o2
    where o2.kind_id = k.id
    order by o2.kind_id, lower(btrim(o2.value)), o2.sort_order, o2.id
  );

-- Enquiry records: assigned_to_person name → employee_code (preserve unmatched / already-coded values).
with matched as (
  select distinct on (r.id)
    r.id as enquiry_id,
    nullif(btrim(em.employee_code::text), '') as employee_code
  from maintenance.enquiry_register r
  join public.admin_ifsp_employee_master em
    on lower(btrim(em.full_name)) = lower(btrim(coalesce(r.data->>'assigned_to_person', '')))
  where coalesce(btrim(r.data->>'assigned_to_person'), '') <> ''
    and lower(btrim(coalesce(em.department, ''))) ~ 'maint'
    and lower(btrim(coalesce(em.status, 'active'))) = 'active'
    and coalesce(btrim(em.full_name), '') <> ''
    and nullif(btrim(em.employee_code::text), '') is not null
    and not exists (
      select 1
      from public.admin_ifsp_employee_master em2
      where nullif(btrim(em2.employee_code::text), '') is not null
        and (
          btrim(em2.employee_code::text) = btrim(r.data->>'assigned_to_person')
          or (
            btrim(r.data->>'assigned_to_person') ~ '^\d+$'
            and btrim(em2.employee_code::text) ~ '^\d+$'
            and btrim(em2.employee_code::text)::bigint = btrim(r.data->>'assigned_to_person')::bigint
          )
        )
    )
  order by r.id, em.employee_code
)
update maintenance.enquiry_register r
set data = jsonb_set(r.data, '{assigned_to_person}', to_jsonb(m.employee_code), true)
from matched m
where r.id = m.enquiry_id
  and m.employee_code is not null;

-- Field label stays user-facing; hint clarifies code is stored.
update maintenance.enquiry_register_field_definitions
set
  label = 'Assigned Person',
  entry_hint = coalesce(nullif(btrim(entry_hint), ''), 'Employee Master — stores employee code, shows name')
where field_key = 'assigned_to_person';

update maintenance.enquiry_register_dropdown_kinds
set label = 'Assigned Person'
where kind_key = 'assigned_to_person';

comment on table maintenance.enquiry_register is
  'Maintenance Enquiry Master records (values in data jsonb, keyed by enquiry_register_field_definitions.field_key). assigned_to_person stores Employee Master employee_code. Separate from projects.enquiries and from maintenance.enquiries (legacy rows still used by quotations / follow-ups).';

comment on table maintenance.enquiries is
  'Legacy Maintenance enquiry rows retained for Quotation Tracker, Follow-up Planner, Costing Sheets and related FKs. The Enquiry Master UI is maintenance.enquiry_register; do not drop this table while those FKs exist.';

notify pgrst, 'reload schema';
