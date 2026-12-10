-- =============================================================================
-- Projects → Task Allotment → Workload Master
--
-- Lets Task Allotment managers choose which employees appear in Employee Workload
-- (dashboard chart + Employee View). It is a display list only:
--   * Task assignments, acknowledgements and history are not touched.
--   * Employee Master records are only read, never changed.
--   * Who can be assigned to a task is unchanged (still active Projects employees).
--
-- New: projects.task_allotment_workload_members (one row per enabled employee_code)
--      + RPCs to list / search / add / remove. Writes are RPC-only (managers);
--      reads are open to everyone with Task Allotment access.
-- Seed: current active Projects-department employees, so the view looks the same
--       as before until someone edits the list.
--
-- Requires 20261209150000_projects_task_allotment.sql.
-- Rollback: supabase/rollbacks/20261210100000_projects_task_allotment_workload_master_down.sql
-- =============================================================================

do $$
begin
  if to_regprocedure('projects.task_allotment_is_manager()') is null then
    raise exception 'Run 20261209150000_projects_task_allotment.sql first.';
  end if;
end $$;

create table if not exists projects.task_allotment_workload_members (
  employee_code  text primary key,
  employee_name  text not null,          -- snapshot for display if the master row later changes
  added_by       uuid default auth.uid(),
  added_by_name  text,
  added_at       timestamptz not null default now(),
  constraint task_allotment_workload_members_code_chk check (char_length(btrim(employee_code)) between 1 and 60)
);

comment on table projects.task_allotment_workload_members is
  'Task Allotment → Workload Master: employees shown in Employee Workload. Display configuration only.';

create unique index if not exists task_allotment_workload_members_norm_idx
  on projects.task_allotment_workload_members (projects.task_allotment_norm(employee_code));

alter table projects.task_allotment_workload_members enable row level security;

drop policy if exists task_allotment_workload_members_select on projects.task_allotment_workload_members;
create policy task_allotment_workload_members_select on projects.task_allotment_workload_members
  for select to authenticated using ((select projects.task_allotment_can_access()));

revoke all on projects.task_allotment_workload_members from anon, authenticated;
grant select on projects.task_allotment_workload_members to authenticated;
grant all on projects.task_allotment_workload_members to service_role;

-- Seed with today's default (active Projects employees). Safe to re-run.
insert into projects.task_allotment_workload_members (employee_code, employee_name, added_by, added_by_name)
select distinct on (projects.task_allotment_norm(em.employee_code::text))
  btrim(em.employee_code::text), btrim(em.full_name), null, 'Initial setup'
from public.admin_ifsp_employee_master em
where projects.task_allotment_norm(em.department::text) in ('projects', 'project')
  and coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active'
  and projects.task_allotment_norm(em.employee_code::text) is not null
  and coalesce(btrim(em.full_name), '') <> ''
order by projects.task_allotment_norm(em.employee_code::text), em.full_name
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Read: enabled employees with current Employee Master details
-- ---------------------------------------------------------------------------
create or replace function projects.task_allotment_workload_list()
returns table (
  employee_code text, full_name text, designation text, department text,
  employee_status text, in_master boolean, added_by_name text, added_at timestamptz
)
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select
    m.employee_code,
    coalesce(nullif(btrim(em.full_name), ''), m.employee_name),
    nullif(btrim(coalesce(em.designation::text, '')), ''),
    nullif(btrim(coalesce(em.department::text, '')), ''),
    nullif(btrim(coalesce(em.status::text, '')), ''),
    em.employee_code is not null,
    m.added_by_name,
    m.added_at
  from projects.task_allotment_workload_members m
  left join lateral (
    select e.* from public.admin_ifsp_employee_master e
    where projects.task_allotment_norm(e.employee_code::text) = projects.task_allotment_norm(m.employee_code)
    order by e.full_name
    limit 1
  ) em on true
  where projects.task_allotment_can_access()
  order by lower(coalesce(nullif(btrim(em.full_name), ''), m.employee_name));
$$;

-- ---------------------------------------------------------------------------
-- Search Employee Master (managers only). Projects staff first.
-- ---------------------------------------------------------------------------
create or replace function projects.task_allotment_search_employees(p_query text default null, p_include_inactive boolean default false)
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
      and (p_include_inactive or coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active')
      and (
        lower(coalesce(em.full_name, '')) like q.pat
        or lower(coalesce(em.employee_code::text, '')) like q.pat
        or lower(coalesce(em.designation::text, '')) like q.pat
        or lower(coalesce(em.department::text, '')) like q.pat
      )
    order by projects.task_allotment_norm(em.employee_code::text), em.full_name
  ) r
  order by
    (projects.task_allotment_norm(r.department) in ('projects', 'project')) desc nulls last,
    lower(r.full_name)
  limit 100;
$$;

-- ---------------------------------------------------------------------------
-- Write: add / remove (managers only)
-- ---------------------------------------------------------------------------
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
  )
  limit 1;
  if v_missing is not null then
    raise exception 'Employee % is not in Employee Master.', upper(v_missing) using errcode = '22023';
  end if;

  insert into projects.task_allotment_workload_members (employee_code, employee_name, added_by, added_by_name)
  select distinct on (projects.task_allotment_norm(em.employee_code::text))
    btrim(em.employee_code::text), btrim(em.full_name), auth.uid(), projects.task_allotment_actor_name()
  from public.admin_ifsp_employee_master em
  where projects.task_allotment_norm(em.employee_code::text) = any (v_codes)
    and coalesce(btrim(em.full_name), '') <> ''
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

revoke all on function projects.task_allotment_workload_list() from public;
revoke all on function projects.task_allotment_search_employees(text, boolean) from public;
revoke all on function projects.task_allotment_add_workload_members(jsonb) from public;
revoke all on function projects.task_allotment_remove_workload_member(text) from public;
grant execute on function projects.task_allotment_workload_list() to authenticated, service_role;
grant execute on function projects.task_allotment_search_employees(text, boolean) to authenticated, service_role;
grant execute on function projects.task_allotment_add_workload_members(jsonb) to authenticated, service_role;
grant execute on function projects.task_allotment_remove_workload_member(text) to authenticated, service_role;

notify pgrst, 'reload schema';
