-- Rollback for 20261207170000_maintenance_enquiry_assignee_mm_departments.sql
-- Restores the narrower ~ 'maint' department filter (excludes M&M).
-- Does not reverse any name→employee_code remaps already applied.

create or replace function maintenance.enquiry_assignee_names()
returns table (full_name text, employee_code text)
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select distinct on (lower(btrim(em.full_name)))
    btrim(em.full_name)::text,
    nullif(btrim(em.employee_code::text), '')::text
  from public.admin_ifsp_employee_master em
  where maintenance.can_access()
    and lower(btrim(coalesce(em.department, ''))) ~ 'maint'
    and lower(btrim(coalesce(em.status, 'active'))) = 'active'
    and coalesce(btrim(em.full_name), '') <> ''
  order by lower(btrim(em.full_name)), em.employee_code
$$;

comment on function maintenance.enquiry_assignee_names() is
  'Active Maintenance-department employees (name, code) for the Maintenance Enquiry Register Assigned To Person list.';

revoke all on function maintenance.enquiry_assignee_names() from public, anon;
grant execute on function maintenance.enquiry_assignee_names() to authenticated, service_role;

notify pgrst, 'reload schema';
