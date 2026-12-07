-- Maintenance Enquiry Master — Assigned Person: include M&M + Maintenance* employees
--
-- Root cause: enquiry_assignee_names() filtered department with ~ 'maint', which matches
-- "Maintenance" / "Maintenance-FTC" but not the Employee Master label "M&M" used by most
-- Maintenance staff. That left the Assigned Person list nearly empty (often one row).
--
-- This migration:
--   1. Replaces maintenance.enquiry_assignee_names() to match Maintenance, Maintenance-FTC,
--      and M&M (and spacing variants), keyed by employee_code when present.
--   2. Remaps any remaining name-valued Assigned Person dropdown options / enquiry values
--      for those departments to employee_code (idempotent; already-coded values kept).
--
-- Does not change RLS grants, access keys, or non-assignee enquiry behaviour.
-- Rollback: supabase/rollbacks/20261207170000_maintenance_enquiry_assignee_mm_departments_down.sql

do $$
begin
  if to_regprocedure('maintenance.enquiry_assignee_names()') is null then
    raise exception 'Run 20261207120000_maintenance_enquiry_register.sql first.';
  end if;
  if to_regclass('public.admin_ifsp_employee_master') is null then
    raise exception 'public.admin_ifsp_employee_master is required.';
  end if;
end $$;

create or replace function maintenance.enquiry_assignee_names()
returns table (full_name text, employee_code text)
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select distinct on (
    coalesce(
      nullif(btrim(em.employee_code::text), ''),
      lower(btrim(em.full_name))
    )
  )
    btrim(em.full_name)::text,
    nullif(btrim(em.employee_code::text), '')::text
  from public.admin_ifsp_employee_master em
  where maintenance.can_access()
    and (
      lower(btrim(coalesce(em.department, ''))) like '%maint%'
      or replace(lower(btrim(coalesce(em.department, ''))), ' ', '') in ('m&m', 'mm')
    )
    and lower(btrim(coalesce(em.status, 'active'))) = 'active'
    and coalesce(btrim(em.full_name), '') <> ''
  order by
    coalesce(
      nullif(btrim(em.employee_code::text), ''),
      lower(btrim(em.full_name))
    ),
    lower(btrim(em.full_name)),
    em.employee_code
$$;

comment on function maintenance.enquiry_assignee_names() is
  'Active Maintenance / Maintenance-FTC / M&M employees (name, code) for Enquiry Master Assigned Person. App stores employee_code; UI displays full_name.';

revoke all on function maintenance.enquiry_assignee_names() from public, anon;
grant execute on function maintenance.enquiry_assignee_names() to authenticated, service_role;

-- Remap leftover name-valued options → employee_code for the widened department set.
with matched as (
  select distinct on (o.id)
    o.id as option_id,
    nullif(btrim(em.employee_code::text), '') as employee_code
  from maintenance.enquiry_register_dropdown_options o
  join maintenance.enquiry_register_dropdown_kinds k on k.id = o.kind_id
  join public.admin_ifsp_employee_master em
    on lower(btrim(em.full_name)) = lower(btrim(o.value))
  where k.kind_key = 'assigned_to_person'
    and (
      lower(btrim(coalesce(em.department, ''))) like '%maint%'
      or replace(lower(btrim(coalesce(em.department, ''))), ' ', '') in ('m&m', 'mm')
    )
    and lower(btrim(coalesce(em.status, 'active'))) = 'active'
    and coalesce(btrim(em.full_name), '') <> ''
    and nullif(btrim(em.employee_code::text), '') is not null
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

with matched as (
  select distinct on (r.id)
    r.id as enquiry_id,
    nullif(btrim(em.employee_code::text), '') as employee_code
  from maintenance.enquiry_register r
  join public.admin_ifsp_employee_master em
    on lower(btrim(em.full_name)) = lower(btrim(coalesce(r.data->>'assigned_to_person', '')))
  where coalesce(btrim(r.data->>'assigned_to_person'), '') <> ''
    and (
      lower(btrim(coalesce(em.department, ''))) like '%maint%'
      or replace(lower(btrim(coalesce(em.department, ''))), ' ', '') in ('m&m', 'mm')
    )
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

notify pgrst, 'reload schema';
