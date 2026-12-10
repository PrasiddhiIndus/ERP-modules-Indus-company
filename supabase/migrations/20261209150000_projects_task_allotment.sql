-- =============================================================================
-- Projects → Task Allotment (backend for /app/projects/dashboard/task-allotment)
--
-- New, self-contained objects only. No existing Projects table, policy, function or
-- permission is changed.
--
-- Reuses existing ERP data instead of copying it:
--   * Employees      → public.admin_ifsp_employee_master (active, department Projects).
--                      Assignees are stored by employee_code with a name/designation
--                      snapshot so letters stay readable if the master changes later.
--   * Users ↔ staff  → public.profiles.employee_code
--   * Clients/sites  → suggestions from projects.enquiries (client_name, location);
--                      a task may optionally link to an enquiry (enquiry_id).
--   * Access         → same rule as the sidebar page (Project Dashboard access):
--                      Admin / Super Admin, team Projects, allowed_modules "projects",
--                      or allowed_sub_modules "projects.dashboard".
--   * Managers       → Admin / Super Admin, role Manager, or Projects Department L1
--                      (public.current_user_is_projects_department_l1(), when installed).
--
-- New tables (all in schema projects):
--   task_allotments           one row per allotted task (= one allotment letter)
--   task_allotment_assignees  employees on a task + their acknowledgement
--   task_allotment_events     append-only history (create, edits, status, comments,
--                             acknowledgements, approvals, deletion)
--
-- Writes go only through SECURITY DEFINER RPCs (validation + workflow rules live in
-- the database). App users get SELECT on the tables through RLS, nothing else.
--
-- Workflow
--   Not Started → Work in Progress → Completed
--   * Completed by an assignee needs approval (approval_status = 'pending').
--   * Approvers: the allotter (created_by), an assignee's L1 manager (Employee Master),
--     Projects managers / L1, Admin / Super Admin. An assignee cannot approve their own work
--     (Admins excepted).
--   * Approve → approval_status 'approved' (task locked for edits).
--     Reject  → back to Work in Progress, approval_status 'rejected', closure date cleared.
--   * Completed by an approver who is not an assignee is approved immediately.
--
-- Rollback: supabase/rollbacks/20261209150000_projects_task_allotment_down.sql
-- Apply on staging first. Nothing in this file deletes or rewrites existing data.
-- =============================================================================

do $$
begin
  if to_regclass('public.profiles') is null then
    raise exception 'public.profiles is required.';
  end if;
  if to_regclass('public.admin_ifsp_employee_master') is null then
    raise exception 'public.admin_ifsp_employee_master (Employee Master) is required.';
  end if;
  if to_regclass('projects.enquiries') is null then
    raise exception 'projects.enquiries is required (Enquiry Master migrations).';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create sequence if not exists projects.task_allotment_letter_seq;

create table if not exists projects.task_allotments (
  id               uuid primary key default gen_random_uuid(),
  letter_no        text not null unique,
  enquiry_id       uuid references projects.enquiries (id) on delete set null,
  client_name      text not null,
  site_location    text not null,
  task_type        text not null,
  description      text not null,
  priority         text not null default 'Medium',
  received_date    date not null,
  assigned_date    date not null,
  target_date      date not null,
  status           text not null default 'Not Started',
  closure_date     date,
  approval_status  text not null default 'none',
  approval_note    text,
  decided_by       uuid,
  decided_by_name  text,
  decided_at       timestamptz,
  latest_comment   text,
  created_by       uuid default auth.uid(),
  created_by_name  text,
  created_at       timestamptz not null default now(),
  updated_by       uuid,
  updated_by_name  text,
  updated_at       timestamptz not null default now(),
  constraint task_allotments_client_len   check (char_length(btrim(client_name)) between 1 and 200),
  constraint task_allotments_site_len     check (char_length(btrim(site_location)) between 1 and 200),
  constraint task_allotments_type_len     check (char_length(btrim(task_type)) between 1 and 120),
  constraint task_allotments_desc_len     check (char_length(btrim(description)) between 1 and 2000),
  constraint task_allotments_comment_len  check (latest_comment is null or char_length(latest_comment) <= 1000),
  constraint task_allotments_priority_chk check (priority in ('High', 'Medium', 'Low')),
  constraint task_allotments_status_chk   check (status in ('Not Started', 'Work in Progress', 'Completed')),
  constraint task_allotments_approval_chk check (approval_status in ('none', 'pending', 'approved', 'rejected')),
  constraint task_allotments_dates_chk    check (assigned_date >= received_date and target_date >= assigned_date),
  constraint task_allotments_closure_chk  check ((status = 'Completed') = (closure_date is not null)),
  constraint task_allotments_closure_after_assign check (closure_date is null or closure_date >= assigned_date),
  constraint task_allotments_approval_state_chk check (
    (status = 'Completed' and approval_status in ('pending', 'approved'))
    or (status <> 'Completed' and approval_status in ('none', 'rejected'))
  )
);

comment on table projects.task_allotments is
  'Projects → Task Allotment: one row per allotted task / allotment letter. Written only via projects.*task_allotment* RPCs.';

create index if not exists task_allotments_target_idx   on projects.task_allotments (target_date);
create index if not exists task_allotments_status_idx   on projects.task_allotments (status, approval_status);
create index if not exists task_allotments_created_idx  on projects.task_allotments (created_at desc);
create index if not exists task_allotments_enquiry_idx  on projects.task_allotments (enquiry_id) where enquiry_id is not null;

create table if not exists projects.task_allotment_assignees (
  task_id          uuid not null references projects.task_allotments (id) on delete cascade,
  employee_code    text not null,
  employee_name    text not null,
  designation      text,
  acknowledged_at  timestamptz,
  acknowledged_by  uuid,
  primary key (task_id, employee_code)
);

comment on table projects.task_allotment_assignees is
  'Employees (Employee Master code + snapshot) on a Task Allotment, with letter acknowledgement.';

create index if not exists task_allotment_assignees_code_idx
  on projects.task_allotment_assignees (lower(employee_code));

create table if not exists projects.task_allotment_events (
  id          bigint generated always as identity primary key,
  task_id     uuid not null,   -- no FK: history outlives a deleted task
  letter_no   text,
  kind        text not null,
  message     text not null,
  actor_id    uuid default auth.uid(),
  actor_name  text,
  created_at  timestamptz not null default now(),
  constraint task_allotment_events_kind_chk check (
    kind in ('created', 'updated', 'status', 'comment', 'acknowledged', 'approved', 'rejected', 'deleted')
  )
);

comment on table projects.task_allotment_events is
  'Append-only history for Task Allotment (kept after a task is deleted). Written only by the RPCs.';

create index if not exists task_allotment_events_task_idx
  on projects.task_allotment_events (task_id, created_at desc, id desc);

create or replace function projects.task_allotment_events_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Task Allotment history cannot be changed or deleted.' using errcode = '42501';
end;
$$;

drop trigger if exists task_allotment_events_immutable on projects.task_allotment_events;
create trigger task_allotment_events_immutable
  before update or delete on projects.task_allotment_events
  for each row execute function projects.task_allotment_events_immutable();

-- ---------------------------------------------------------------------------
-- 2. Access helpers
-- ---------------------------------------------------------------------------
create or replace function projects.task_allotment_norm(p text)
returns text
language sql
immutable
as $$
  select nullif(lower(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g'))), '');
$$;

-- Same rule as the sidebar entry (canSub("projects.dashboard")).
create or replace function projects.task_allotment_can_access()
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
    where auth.uid() is not null
      and p.id = auth.uid()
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

create or replace function projects.task_allotment_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (
    select 1 from public.profiles p
    where auth.uid() is not null and p.id = auth.uid() and coalesce(p.is_active, true)
      and replace(lower(btrim(coalesce(p.role::text, ''))), ' ', '_')
        in ('admin', 'hod', 'super_admin', 'superadmin', 'super_admin_pro', 'superadmin_pro')
  );
$$;

create or replace function projects.task_allotment_my_code()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_norm(p.employee_code::text)
  from public.profiles p
  where p.id = auth.uid() and coalesce(p.is_active, true);
$$;

create or replace function projects.task_allotment_actor_name()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select coalesce(
    (select nullif(btrim(em.full_name), '')
       from public.admin_ifsp_employee_master em
      where projects.task_allotment_norm(em.employee_code::text) = projects.task_allotment_my_code()
      limit 1),
    (select coalesce(nullif(btrim(p.username), ''), p.email::text) from public.profiles p where p.id = auth.uid()),
    'Unknown user'
  );
$$;

-- Managers can allot tasks, edit any task and approve completions.
create or replace function projects.task_allotment_is_manager()
returns boolean
language plpgsql
stable
security definer
set search_path = public, projects, pg_temp
set row_security = off
as $$
declare
  v_l1 boolean := false;
begin
  if not projects.task_allotment_can_access() then
    return false;
  end if;
  if projects.task_allotment_is_admin() then
    return true;
  end if;
  if exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and replace(lower(btrim(coalesce(p.role::text, ''))), ' ', '_') = 'manager'
  ) then
    return true;
  end if;
  -- Reuse the Projects Department L1 mapping when that migration is installed.
  if to_regprocedure('public.current_user_is_projects_department_l1()') is not null then
    execute 'select public.current_user_is_projects_department_l1()' into v_l1;
  end if;
  return coalesce(v_l1, false);
end;
$$;

create or replace function projects.task_allotment_is_assignee(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_my_code() is not null
    and exists (
      select 1 from projects.task_allotment_assignees a
      where a.task_id = p_task_id
        and projects.task_allotment_norm(a.employee_code) = projects.task_allotment_my_code()
    );
$$;

-- May approve / reject the completion of this task.
create or replace function projects.task_allotment_can_decide(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_access()
    and (
      projects.task_allotment_is_admin()
      or (
        not projects.task_allotment_is_assignee(p_task_id)
        and (
          projects.task_allotment_is_manager()
          or exists (select 1 from projects.task_allotments t where t.id = p_task_id and t.created_by = auth.uid())
          or (
            projects.task_allotment_my_code() is not null
            and exists (
              select 1
              from projects.task_allotment_assignees a
              join public.admin_ifsp_employee_master em
                on projects.task_allotment_norm(em.employee_code::text) = projects.task_allotment_norm(a.employee_code)
              where a.task_id = p_task_id
                and projects.task_allotment_norm(em.l1_manager_code::text) = projects.task_allotment_my_code()
            )
          )
        )
      )
    );
$$;

-- May edit task details / delete.
create or replace function projects.task_allotment_can_edit(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_access()
    and (
      projects.task_allotment_is_manager()
      or exists (select 1 from projects.task_allotments t where t.id = p_task_id and t.created_by = auth.uid())
    );
$$;

-- May update status / comments.
create or replace function projects.task_allotment_can_work(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_edit(p_task_id)
      or (projects.task_allotment_can_access() and projects.task_allotment_is_assignee(p_task_id));
$$;

create or replace function projects.task_allotment_log(p_task_id uuid, p_letter text, p_kind text, p_message text)
returns void
language sql
security definer
set search_path = projects, public, pg_temp
as $$
  insert into projects.task_allotment_events (task_id, letter_no, kind, message, actor_id, actor_name)
  values (p_task_id, p_letter, p_kind, left(p_message, 2000), auth.uid(), projects.task_allotment_actor_name());
$$;

-- ---------------------------------------------------------------------------
-- 3. RLS: read-only for users with Task Allotment access
-- ---------------------------------------------------------------------------
alter table projects.task_allotments enable row level security;
alter table projects.task_allotment_assignees enable row level security;
alter table projects.task_allotment_events enable row level security;

drop policy if exists task_allotments_select on projects.task_allotments;
create policy task_allotments_select on projects.task_allotments
  for select to authenticated using ((select projects.task_allotment_can_access()));

drop policy if exists task_allotment_assignees_select on projects.task_allotment_assignees;
create policy task_allotment_assignees_select on projects.task_allotment_assignees
  for select to authenticated using ((select projects.task_allotment_can_access()));

drop policy if exists task_allotment_events_select on projects.task_allotment_events;
create policy task_allotment_events_select on projects.task_allotment_events
  for select to authenticated using ((select projects.task_allotment_can_access()));

revoke all on projects.task_allotments, projects.task_allotment_assignees, projects.task_allotment_events from anon, authenticated;
grant select on projects.task_allotments, projects.task_allotment_assignees, projects.task_allotment_events to authenticated;
grant all on projects.task_allotments, projects.task_allotment_assignees to service_role;
grant select, insert on projects.task_allotment_events to service_role;
revoke all on sequence projects.task_allotment_letter_seq from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Read RPCs (reference data)
-- ---------------------------------------------------------------------------
create or replace function projects.task_allotment_context()
returns jsonb
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select jsonb_build_object(
    'user_id', auth.uid(),
    'can_access', projects.task_allotment_can_access(),
    'is_manager', projects.task_allotment_is_manager(),
    'is_admin', projects.task_allotment_is_admin(),
    'employee_code', projects.task_allotment_my_code(),
    'display_name', projects.task_allotment_actor_name()
  );
$$;

-- Active Projects-department employees (the people tasks can be allotted to).
create or replace function projects.task_allotment_employees()
returns table (employee_code text, full_name text, designation text, l1_manager_code text)
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select distinct on (projects.task_allotment_norm(em.employee_code::text))
    btrim(em.employee_code::text),
    btrim(em.full_name)::text,
    nullif(btrim(coalesce(em.designation::text, '')), ''),
    nullif(btrim(coalesce(em.l1_manager_code::text, '')), '')
  from public.admin_ifsp_employee_master em
  where projects.task_allotment_can_access()
    and projects.task_allotment_norm(em.department::text) in ('projects', 'project')
    and coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active'
    and projects.task_allotment_norm(em.employee_code::text) is not null
    and coalesce(btrim(em.full_name), '') <> ''
  order by projects.task_allotment_norm(em.employee_code::text), em.full_name;
$$;

-- Client / site suggestions (Enquiry Master + earlier tasks) and recent enquiries to link.
create or replace function projects.task_allotment_lookups()
returns jsonb
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select case when not projects.task_allotment_can_access() then
    jsonb_build_object('clients', '[]'::jsonb, 'sites', '[]'::jsonb, 'enquiries', '[]'::jsonb)
  else jsonb_build_object(
    'clients', coalesce((
      select jsonb_agg(v order by lower(v)) from (
        select distinct on (lower(v)) v from (
          select btrim(e.data ->> 'client_name') as v from projects.enquiries e
          union all
          select btrim(t.client_name) from projects.task_allotments t
        ) x where coalesce(v, '') <> '' order by lower(v), v
      ) c), '[]'::jsonb),
    'sites', coalesce((
      select jsonb_agg(v order by lower(v)) from (
        select distinct on (lower(v)) v from (
          select btrim(e.data ->> 'location') as v from projects.enquiries e
          union all
          select btrim(t.site_location) from projects.task_allotments t
        ) x where coalesce(v, '') <> '' order by lower(v), v
      ) s), '[]'::jsonb),
    'enquiries', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id, 'serial_number', q.serial_number,
               'client_name', q.client_name, 'location', q.location) order by q.serial_number desc nulls last)
      from (
        select e.id, e.serial_number,
               nullif(btrim(e.data ->> 'client_name'), '') as client_name,
               nullif(btrim(e.data ->> 'location'), '') as location
        from projects.enquiries e
        order by e.serial_number desc nulls last
        limit 500
      ) q), '[]'::jsonb)
  ) end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Write RPCs
-- ---------------------------------------------------------------------------

-- Validates a task payload; returns the cleaned values. Internal (not granted).
create or replace function projects.task_allotment_clean(p jsonb)
returns jsonb
language plpgsql
stable
set search_path = projects, public, pg_temp
as $$
declare
  v_client text := btrim(coalesce(p ->> 'client_name', ''));
  v_site   text := btrim(coalesce(p ->> 'site_location', ''));
  v_type   text := btrim(coalesce(p ->> 'task_type', ''));
  v_desc   text := btrim(coalesce(p ->> 'description', ''));
  v_prio   text := btrim(coalesce(p ->> 'priority', 'Medium'));
  v_recv   date;
  v_asg    date;
  v_tgt    date;
  v_enq    uuid;
begin
  if v_client = '' then raise exception 'Client name is required.' using errcode = '22023'; end if;
  if v_site = '' then raise exception 'Site location is required.' using errcode = '22023'; end if;
  if v_type = '' then raise exception 'Task type is required.' using errcode = '22023'; end if;
  if v_desc = '' then raise exception 'Task description is required.' using errcode = '22023'; end if;
  if char_length(v_client) > 200 or char_length(v_site) > 200 then
    raise exception 'Client and site must be 200 characters or fewer.' using errcode = '22023';
  end if;
  if char_length(v_type) > 120 then raise exception 'Task type is too long.' using errcode = '22023'; end if;
  if char_length(v_desc) > 2000 then
    raise exception 'Task description must be 2000 characters or fewer.' using errcode = '22023';
  end if;
  if v_prio not in ('High', 'Medium', 'Low') then
    raise exception 'Priority must be High, Medium or Low.' using errcode = '22023';
  end if;

  begin
    v_recv := nullif(p ->> 'received_date', '')::date;
    v_asg  := nullif(p ->> 'assigned_date', '')::date;
    v_tgt  := nullif(p ->> 'target_date', '')::date;
  exception when others then
    raise exception 'Dates must be valid (YYYY-MM-DD).' using errcode = '22023';
  end;
  if v_recv is null or v_asg is null or v_tgt is null then
    raise exception 'Received, assigned and target dates are required.' using errcode = '22023';
  end if;
  if v_asg < v_recv then
    raise exception 'Assigned date cannot be before the received date.' using errcode = '22023';
  end if;
  if v_tgt < v_asg then
    raise exception 'Target date cannot be before the assigned date.' using errcode = '22023';
  end if;

  if nullif(p ->> 'enquiry_id', '') is not null then
    begin
      v_enq := (p ->> 'enquiry_id')::uuid;
    exception when others then
      raise exception 'Linked enquiry is not valid.' using errcode = '22023';
    end;
    if not exists (select 1 from projects.enquiries e where e.id = v_enq) then
      raise exception 'Linked enquiry no longer exists.' using errcode = '22023';
    end if;
  end if;

  return jsonb_build_object(
    'client_name', v_client, 'site_location', v_site, 'task_type', v_type,
    'description', v_desc, 'priority', v_prio,
    'received_date', v_recv, 'assigned_date', v_asg, 'target_date', v_tgt,
    'enquiry_id', v_enq
  );
end;
$$;

-- Resolves employee codes against Employee Master (active Projects staff). Internal.
create or replace function projects.task_allotment_resolve_assignees(p_codes jsonb)
returns table (employee_code text, employee_name text, designation text)
language plpgsql
stable
security definer
set search_path = public, projects, pg_temp
set row_security = off
as $$
declare
  v_codes text[];
  v_missing text;
begin
  if p_codes is null or jsonb_typeof(p_codes) <> 'array' or jsonb_array_length(p_codes) = 0 then
    raise exception 'Select at least one employee.' using errcode = '22023';
  end if;
  select array_agg(distinct projects.task_allotment_norm(c))
    into v_codes
  from jsonb_array_elements_text(p_codes) c
  where projects.task_allotment_norm(c) is not null;

  if v_codes is null or cardinality(v_codes) = 0 then
    raise exception 'Select at least one employee.' using errcode = '22023';
  end if;
  if cardinality(v_codes) > 20 then
    raise exception 'A task can have at most 20 employees.' using errcode = '22023';
  end if;

  select c into v_missing
  from unnest(v_codes) c
  where not exists (
    select 1 from public.admin_ifsp_employee_master em
    where projects.task_allotment_norm(em.employee_code::text) = c
      and projects.task_allotment_norm(em.department::text) in ('projects', 'project')
      and coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active'
  )
  limit 1;
  if v_missing is not null then
    raise exception 'Employee % is not an active Projects employee.', upper(v_missing) using errcode = '22023';
  end if;

  return query
  select distinct on (projects.task_allotment_norm(em.employee_code::text))
    btrim(em.employee_code::text),
    btrim(em.full_name)::text,
    nullif(btrim(coalesce(em.designation::text, '')), '')
  from public.admin_ifsp_employee_master em
  where projects.task_allotment_norm(em.employee_code::text) = any (v_codes)
    and projects.task_allotment_norm(em.department::text) in ('projects', 'project')
    and coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active'
  order by projects.task_allotment_norm(em.employee_code::text), em.full_name;
end;
$$;

create or replace function projects.create_task_allotment(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v jsonb;
  v_id uuid;
  v_letter text;
  v_names text;
begin
  if not projects.task_allotment_is_manager() then
    raise exception 'Only Projects managers can allot tasks.' using errcode = '42501';
  end if;
  v := projects.task_allotment_clean(p);

  v_letter := 'TAL/' || to_char((v ->> 'assigned_date')::date, 'YYYY') || '/'
              || lpad(nextval('projects.task_allotment_letter_seq')::text, 4, '0');

  insert into projects.task_allotments (
    letter_no, enquiry_id, client_name, site_location, task_type, description, priority,
    received_date, assigned_date, target_date, created_by, created_by_name, updated_by, updated_by_name
  ) values (
    v_letter, nullif(v ->> 'enquiry_id', '')::uuid, v ->> 'client_name', v ->> 'site_location',
    v ->> 'task_type', v ->> 'description', v ->> 'priority',
    (v ->> 'received_date')::date, (v ->> 'assigned_date')::date, (v ->> 'target_date')::date,
    auth.uid(), projects.task_allotment_actor_name(), auth.uid(), projects.task_allotment_actor_name()
  )
  returning id into v_id;

  insert into projects.task_allotment_assignees (task_id, employee_code, employee_name, designation)
  select v_id, r.employee_code, r.employee_name, r.designation
  from projects.task_allotment_resolve_assignees(p -> 'assignees') r;

  select string_agg(employee_name, ', ' order by employee_name) into v_names
  from projects.task_allotment_assignees where task_id = v_id;

  perform projects.task_allotment_log(v_id, v_letter, 'created', 'Task allotted to ' || v_names);
  return v_id;
end;
$$;

create or replace function projects.update_task_allotment(p_id uuid, p jsonb, p_expected_updated_at timestamptz default null)
returns timestamptz
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v jsonb;
  v_changes text[] := '{}';
  v_old_names text;
  v_new_names text;
  v_now timestamptz := clock_timestamp();
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found then raise exception 'This task no longer exists.' using errcode = 'P0002'; end if;
  if not projects.task_allotment_can_edit(p_id) then
    raise exception 'Only the person who allotted this task or a Projects manager can edit it.' using errcode = '42501';
  end if;
  if t.approval_status = 'approved' then
    raise exception 'This task is completed and approved, so it can no longer be edited.' using errcode = 'P0001';
  end if;
  if p_expected_updated_at is not null and t.updated_at <> p_expected_updated_at then
    raise exception 'This task was changed by someone else. Reload it and try again.' using errcode = '40001';
  end if;

  v := projects.task_allotment_clean(p);
  if t.status = 'Completed' and t.closure_date < (v ->> 'assigned_date')::date then
    raise exception 'Assigned date cannot be after the closure date.' using errcode = '22023';
  end if;

  if t.client_name   is distinct from v ->> 'client_name'   then v_changes := v_changes || 'client'; end if;
  if t.site_location is distinct from v ->> 'site_location' then v_changes := v_changes || 'site'; end if;
  if t.task_type     is distinct from v ->> 'task_type'     then v_changes := v_changes || 'task type'; end if;
  if t.description   is distinct from v ->> 'description'   then v_changes := v_changes || 'description'; end if;
  if t.priority      is distinct from v ->> 'priority'      then v_changes := v_changes || ('priority → ' || (v ->> 'priority')); end if;
  if t.received_date is distinct from (v ->> 'received_date')::date then v_changes := v_changes || 'received date'; end if;
  if t.assigned_date is distinct from (v ->> 'assigned_date')::date then v_changes := v_changes || 'assigned date'; end if;
  if t.target_date   is distinct from (v ->> 'target_date')::date then
    v_changes := v_changes || ('target date → ' || to_char((v ->> 'target_date')::date, 'DD Mon YYYY'));
  end if;
  if t.enquiry_id    is distinct from nullif(v ->> 'enquiry_id', '')::uuid then v_changes := v_changes || 'linked enquiry'; end if;

  update projects.task_allotments set
    client_name = v ->> 'client_name', site_location = v ->> 'site_location',
    task_type = v ->> 'task_type', description = v ->> 'description', priority = v ->> 'priority',
    received_date = (v ->> 'received_date')::date, assigned_date = (v ->> 'assigned_date')::date,
    target_date = (v ->> 'target_date')::date, enquiry_id = nullif(v ->> 'enquiry_id', '')::uuid,
    updated_by = auth.uid(), updated_by_name = projects.task_allotment_actor_name(), updated_at = v_now
  where id = p_id;

  -- Assignees: keep acknowledgement for people who stay on the task.
  if p ? 'assignees' then
    select string_agg(employee_name, ', ' order by employee_name) into v_old_names
    from projects.task_allotment_assignees where task_id = p_id;

    delete from projects.task_allotment_assignees a
    where a.task_id = p_id
      and not exists (select 1 from projects.task_allotment_resolve_assignees(p -> 'assignees') n
                      where projects.task_allotment_norm(n.employee_code) = projects.task_allotment_norm(a.employee_code));

    insert into projects.task_allotment_assignees (task_id, employee_code, employee_name, designation)
    select p_id, n.employee_code, n.employee_name, n.designation
    from projects.task_allotment_resolve_assignees(p -> 'assignees') n
    where not exists (select 1 from projects.task_allotment_assignees a
                      where a.task_id = p_id
                        and projects.task_allotment_norm(a.employee_code) = projects.task_allotment_norm(n.employee_code));

    select string_agg(employee_name, ', ' order by employee_name) into v_new_names
    from projects.task_allotment_assignees where task_id = p_id;
    if v_old_names is distinct from v_new_names then
      v_changes := v_changes || ('assigned to ' || v_new_names);
    end if;
  end if;

  if cardinality(v_changes) > 0 then
    perform projects.task_allotment_log(p_id, t.letter_no, 'updated', 'Edited: ' || array_to_string(v_changes, ', '));
  end if;
  return v_now;
end;
$$;

create or replace function projects.set_task_allotment_status(p_id uuid, p_status text, p_note text default null)
returns text
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v_status text := btrim(coalesce(p_status, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_approval text;
  v_closure date;
  v_msg text;
begin
  if v_status not in ('Not Started', 'Work in Progress', 'Completed') then
    raise exception 'Unknown status "%".', p_status using errcode = '22023';
  end if;
  select * into t from projects.task_allotments where id = p_id for update;
  if not found then raise exception 'This task no longer exists.' using errcode = 'P0002'; end if;
  if not projects.task_allotment_can_work(p_id) then
    raise exception 'Only the assigned employees, the allotter or a Projects manager can update this task.'
      using errcode = '42501';
  end if;
  if t.status = v_status then
    return t.approval_status;
  end if;
  if t.approval_status = 'approved' and not projects.task_allotment_can_decide(p_id) then
    raise exception 'This task is approved as completed. Only an approver can reopen it.' using errcode = '42501';
  end if;

  if v_status = 'Completed' then
    v_closure := greatest(current_date, t.assigned_date);
    v_approval := case when projects.task_allotment_can_decide(p_id) then 'approved' else 'pending' end;
  else
    v_closure := null;
    v_approval := 'none';
  end if;

  update projects.task_allotments set
    status = v_status,
    closure_date = v_closure,
    approval_status = v_approval,
    approval_note = case when v_approval = 'approved' then v_note else null end,
    decided_by = case when v_approval = 'approved' then auth.uid() else null end,
    decided_by_name = case when v_approval = 'approved' then projects.task_allotment_actor_name() else null end,
    decided_at = case when v_approval = 'approved' then now() else null end,
    updated_by = auth.uid(), updated_by_name = projects.task_allotment_actor_name(), updated_at = clock_timestamp()
  where id = p_id;

  -- Working on a task implies the letter was received.
  update projects.task_allotment_assignees
     set acknowledged_at = now(), acknowledged_by = auth.uid()
   where task_id = p_id and acknowledged_at is null
     and projects.task_allotment_norm(employee_code) = projects.task_allotment_my_code();

  v_msg := 'Status changed from ' || t.status || ' to ' || v_status;
  if v_approval = 'pending' then v_msg := v_msg || ' (sent for approval)'; end if;
  if v_approval = 'approved' then v_msg := v_msg || ' (approved)'; end if;
  if v_note is not null then v_msg := v_msg || ' — ' || v_note; end if;
  perform projects.task_allotment_log(p_id, t.letter_no, 'status', v_msg);
  return v_approval;
end;
$$;

create or replace function projects.comment_task_allotment(p_id uuid, p_comment text)
returns void
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v text := nullif(btrim(coalesce(p_comment, '')), '');
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found then raise exception 'This task no longer exists.' using errcode = 'P0002'; end if;
  if not projects.task_allotment_can_work(p_id) then
    raise exception 'Only the assigned employees, the allotter or a Projects manager can comment on this task.'
      using errcode = '42501';
  end if;
  if v is not null and char_length(v) > 1000 then
    raise exception 'Comments must be 1000 characters or fewer.' using errcode = '22023';
  end if;
  if t.latest_comment is not distinct from v then
    return;
  end if;
  update projects.task_allotments
     set latest_comment = v, updated_by = auth.uid(),
         updated_by_name = projects.task_allotment_actor_name(), updated_at = clock_timestamp()
   where id = p_id;
  perform projects.task_allotment_log(p_id, t.letter_no, 'comment', coalesce(v, 'Comment cleared'));
end;
$$;

-- p_employee_code null = the signed-in employee; a code = record on their behalf (allotter / manager).
create or replace function projects.acknowledge_task_allotment(p_id uuid, p_employee_code text default null)
returns void
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v_code text := projects.task_allotment_norm(coalesce(p_employee_code, projects.task_allotment_my_code()));
  v_name text;
  v_self boolean := p_employee_code is null
                    or projects.task_allotment_norm(p_employee_code) = projects.task_allotment_my_code();
begin
  select * into t from projects.task_allotments where id = p_id;
  if not found then raise exception 'This task no longer exists.' using errcode = 'P0002'; end if;
  if not projects.task_allotment_can_access() then
    raise exception 'No access to Task Allotment.' using errcode = '42501';
  end if;
  if v_code is null then
    raise exception 'Your login is not linked to an employee code.' using errcode = '22023';
  end if;
  if not v_self and not projects.task_allotment_can_edit(p_id) then
    raise exception 'Only the allotter or a Projects manager can record acknowledgement for someone else.'
      using errcode = '42501';
  end if;

  update projects.task_allotment_assignees
     set acknowledged_at = now(), acknowledged_by = auth.uid()
   where task_id = p_id and projects.task_allotment_norm(employee_code) = v_code and acknowledged_at is null
  returning employee_name into v_name;

  if v_name is null then
    if not exists (select 1 from projects.task_allotment_assignees
                   where task_id = p_id and projects.task_allotment_norm(employee_code) = v_code) then
      raise exception 'This employee is not assigned to the task.' using errcode = '22023';
    end if;
    return; -- already acknowledged
  end if;

  perform projects.task_allotment_log(
    p_id, t.letter_no, 'acknowledged',
    case when v_self then v_name || ' acknowledged the letter'
         else 'Acknowledgement recorded for ' || v_name end
  );
end;
$$;

create or replace function projects.decide_task_allotment_completion(p_id uuid, p_approve boolean, p_note text default null)
returns text
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found then raise exception 'This task no longer exists.' using errcode = 'P0002'; end if;
  if not projects.task_allotment_can_decide(p_id) then
    raise exception 'You cannot approve this task. Approvers are the allotter, the assignee''s L1 manager and Projects managers (not the assignee).'
      using errcode = '42501';
  end if;
  if t.status <> 'Completed' or t.approval_status <> 'pending' then
    raise exception 'This task is not waiting for approval.' using errcode = 'P0001';
  end if;
  if not p_approve and v_note is null then
    raise exception 'Give a reason when rejecting.' using errcode = '22023';
  end if;

  if p_approve then
    update projects.task_allotments set
      approval_status = 'approved', approval_note = v_note,
      decided_by = auth.uid(), decided_by_name = projects.task_allotment_actor_name(), decided_at = now(),
      updated_by = auth.uid(), updated_by_name = projects.task_allotment_actor_name(), updated_at = clock_timestamp()
    where id = p_id;
    perform projects.task_allotment_log(p_id, t.letter_no, 'approved',
      'Completion approved' || coalesce(' — ' || v_note, ''));
    return 'approved';
  end if;

  update projects.task_allotments set
    status = 'Work in Progress', closure_date = null,
    approval_status = 'rejected', approval_note = v_note,
    decided_by = auth.uid(), decided_by_name = projects.task_allotment_actor_name(), decided_at = now(),
    updated_by = auth.uid(), updated_by_name = projects.task_allotment_actor_name(), updated_at = clock_timestamp()
  where id = p_id;
  perform projects.task_allotment_log(p_id, t.letter_no, 'rejected',
    'Completion rejected, back to Work in Progress — ' || v_note);
  return 'rejected';
end;
$$;

create or replace function projects.delete_task_allotment(p_id uuid, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found then raise exception 'This task no longer exists.' using errcode = 'P0002'; end if;
  if not projects.task_allotment_can_edit(p_id) then
    raise exception 'Only the person who allotted this task or a Projects manager can delete it.' using errcode = '42501';
  end if;
  if t.approval_status = 'approved' and not projects.task_allotment_is_admin() then
    raise exception 'Approved tasks can only be deleted by an Admin.' using errcode = '42501';
  end if;
  perform projects.task_allotment_log(p_id, t.letter_no, 'deleted',
    'Task deleted (' || t.client_name || ' — ' || t.task_type || ')' || coalesce(' — ' || v_reason, ''));
  delete from projects.task_allotments where id = p_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Function grants
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'projects.task_allotment_norm(text)',
    'projects.task_allotment_can_access()',
    'projects.task_allotment_is_admin()',
    'projects.task_allotment_my_code()',
    'projects.task_allotment_actor_name()',
    'projects.task_allotment_is_manager()',
    'projects.task_allotment_is_assignee(uuid)',
    'projects.task_allotment_can_decide(uuid)',
    'projects.task_allotment_can_edit(uuid)',
    'projects.task_allotment_can_work(uuid)',
    'projects.task_allotment_log(uuid, text, text, text)',
    'projects.task_allotment_context()',
    'projects.task_allotment_employees()',
    'projects.task_allotment_lookups()',
    'projects.task_allotment_clean(jsonb)',
    'projects.task_allotment_resolve_assignees(jsonb)',
    'projects.create_task_allotment(jsonb)',
    'projects.update_task_allotment(uuid, jsonb, timestamptz)',
    'projects.set_task_allotment_status(uuid, text, text)',
    'projects.comment_task_allotment(uuid, text)',
    'projects.acknowledge_task_allotment(uuid, text)',
    'projects.decide_task_allotment_completion(uuid, boolean, text)',
    'projects.delete_task_allotment(uuid, text)',
    'projects.task_allotment_events_immutable()'
  ]
  loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;

  -- Callable by the app (each checks access itself). Internal helpers stay private.
  foreach f in array array[
    'projects.task_allotment_norm(text)',
    'projects.task_allotment_can_access()',
    'projects.task_allotment_is_admin()',
    'projects.task_allotment_my_code()',
    'projects.task_allotment_actor_name()',
    'projects.task_allotment_is_manager()',
    'projects.task_allotment_is_assignee(uuid)',
    'projects.task_allotment_can_decide(uuid)',
    'projects.task_allotment_can_edit(uuid)',
    'projects.task_allotment_can_work(uuid)',
    'projects.task_allotment_context()',
    'projects.task_allotment_employees()',
    'projects.task_allotment_lookups()',
    'projects.create_task_allotment(jsonb)',
    'projects.update_task_allotment(uuid, jsonb, timestamptz)',
    'projects.set_task_allotment_status(uuid, text, text)',
    'projects.comment_task_allotment(uuid, text)',
    'projects.acknowledge_task_allotment(uuid, text)',
    'projects.decide_task_allotment_completion(uuid, boolean, text)',
    'projects.delete_task_allotment(uuid, text)'
  ]
  loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
