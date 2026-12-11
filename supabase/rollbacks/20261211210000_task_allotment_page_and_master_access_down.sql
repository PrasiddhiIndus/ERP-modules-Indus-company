-- Rollback of 20261211210000_task_allotment_page_and_master_access.sql
-- Restores the function bodies from 20261211200000 (base access) and 20261210110000 /
-- 20261210100000 (Workload Master, gated by task_allotment_is_manager()). No data changes.
-- Users granted only projects.task-allotment lose Task Allotment again; users granted only
-- projects.task-allotment.master lose Workload Master editing (the profile keys stay stored).

create or replace function projects.task_allotment_base_access_for(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (
    select 1
    from public.profiles p
    where p_uid is not null
      and p.id = p_uid
      and coalesce(p.is_active, true)
      and (
        replace(lower(btrim(coalesce(p.role::text, ''))), ' ', '_')
          in ('admin', 'hod', 'super_admin', 'superadmin', 'super_admin_pro', 'superadmin_pro')
        or projects.task_allotment_norm(p.team::text) in ('projects', 'project')
        or exists (
          select 1
          from jsonb_array_elements_text(
            case when jsonb_typeof(p.allowed_modules) = 'array' then p.allowed_modules else '[]'::jsonb end
          ) m(v)
          where projects.task_allotment_norm(m.v) = 'projects'
        )
        or exists (
          select 1
          from jsonb_array_elements_text(
            case when jsonb_typeof(p.allowed_sub_modules) = 'array' then p.allowed_sub_modules else '[]'::jsonb end
          ) s(v)
          where projects.task_allotment_norm(s.v) = 'projects.dashboard'
             or projects.task_allotment_norm(s.v) like 'projects.dashboard.%'
        )
      )
  );
$$;

create or replace function projects.task_allotment_search_employees(
  p_query text default null,
  p_include_inactive boolean default false
)
returns table (
  employee_code text, full_name text, designation text, department text,
  employee_status text, is_member boolean
)
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  with q as (select '%' || coalesce(projects.task_allotment_norm(p_query), '') || '%' as pat)
  select * from (
    select distinct on (projects.task_allotment_norm(em.employee_code::text))
      btrim(em.employee_code::text) as employee_code,
      btrim(em.full_name)::text as full_name,
      nullif(btrim(coalesce(em.designation::text, '')), '') as designation,
      nullif(btrim(coalesce(em.department::text, '')), '') as department,
      nullif(btrim(coalesce(em.status::text, '')), '') as employee_status,
      exists (
        select 1 from projects.task_allotment_workload_members m
        where projects.task_allotment_norm(m.employee_code) = projects.task_allotment_norm(em.employee_code::text)
      ) as is_member
    from public.admin_ifsp_employee_master em, q
    where projects.task_allotment_is_manager()
      and projects.task_allotment_norm(em.employee_code::text) is not null
      and coalesce(btrim(em.full_name), '') <> ''
      -- Same Employee Master department mapping as task_allotment_employees()
      and projects.task_allotment_norm(em.department::text) in ('projects', 'project')
      and (p_include_inactive or coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active')
      and (
        coalesce(projects.task_allotment_norm(p_query), '') = ''
        or lower(coalesce(em.full_name, '')) like q.pat
        or lower(coalesce(em.employee_code::text, '')) like q.pat
        or lower(coalesce(em.designation::text, '')) like q.pat
        or lower(coalesce(em.department::text, '')) like q.pat
      )
    order by projects.task_allotment_norm(em.employee_code::text), em.full_name
  ) r
  order by lower(r.full_name)
  limit 100;
$$;

create or replace function projects.task_allotment_add_workload_members(p_codes jsonb)
returns integer
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_codes text[];
  v_missing text;
  v_added integer;
begin
  if not projects.task_allotment_is_manager() then
    raise exception 'Only Projects managers can change the Workload Master.' using errcode = '42501';
  end if;
  if p_codes is null or jsonb_typeof(p_codes) <> 'array' then
    raise exception 'Select at least one employee.' using errcode = '22023';
  end if;
  select array_agg(distinct projects.task_allotment_norm(c)) into v_codes
  from jsonb_array_elements_text(p_codes) c
  where projects.task_allotment_norm(c) is not null;
  if v_codes is null then
    raise exception 'Select at least one employee.' using errcode = '22023';
  end if;
  if cardinality(v_codes) > 200 then
    raise exception 'Add at most 200 employees at a time.' using errcode = '22023';
  end if;

  select c into v_missing from unnest(v_codes) c
  where not exists (
    select 1 from public.admin_ifsp_employee_master em
    where projects.task_allotment_norm(em.employee_code::text) = c
      and coalesce(btrim(em.full_name), '') <> ''
      and projects.task_allotment_norm(em.department::text) in ('projects', 'project')
  )
  limit 1;
  if v_missing is not null then
    raise exception 'Employee % is not an active Projects-department record in Employee Master.', upper(v_missing)
      using errcode = '22023';
  end if;

  insert into projects.task_allotment_workload_members (employee_code, employee_name, added_by, added_by_name)
  select distinct on (projects.task_allotment_norm(em.employee_code::text))
    btrim(em.employee_code::text), btrim(em.full_name), auth.uid(), projects.task_allotment_actor_name()
  from public.admin_ifsp_employee_master em
  where projects.task_allotment_norm(em.employee_code::text) = any (v_codes)
    and coalesce(btrim(em.full_name), '') <> ''
    and projects.task_allotment_norm(em.department::text) in ('projects', 'project')
  order by projects.task_allotment_norm(em.employee_code::text), em.full_name
  on conflict do nothing;
  get diagnostics v_added = row_count;
  return v_added;
end;
$$;

create or replace function projects.task_allotment_remove_workload_member(p_code text)
returns boolean
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_n integer;
begin
  if not projects.task_allotment_is_manager() then
    raise exception 'Only Projects managers can change the Workload Master.' using errcode = '42501';
  end if;
  delete from projects.task_allotment_workload_members
  where projects.task_allotment_norm(employee_code) = projects.task_allotment_norm(p_code);
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

drop function if exists projects.task_allotment_can_manage_master();
drop function if exists projects.task_allotment_has_master_grant();

notify pgrst, 'reload schema';
