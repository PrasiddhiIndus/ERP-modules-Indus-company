-- =============================================================================
-- Projects → Task Allotment: tab access, L1-only allotment, change approvals, audit trail
--
-- Requires 20261209150000_projects_task_allotment.sql,
--          20261210100000_projects_task_allotment_workload_master.sql and
--          20261210110000_task_allotment_workload_search_projects_only.sql.
-- Rollback: supabase/rollbacks/20261211200000_task_allotment_access_approvals_audit_down.sql
-- Apply on staging first. Nothing here deletes or rewrites existing task data.
--
-- 1. Tab access (Dashboard / Task Register / Employee View)
--      projects.task_allotment_tab_policy   one row per tab: mode 'all' (everyone with
--                                           Task Allotment access, the default = today's
--                                           behaviour) or 'selected' (only granted users).
--      projects.task_allotment_user_grants  per-user grants: tab:dashboard, tab:register,
--                                           tab:employees and l1 (Task Allotment L1).
--      Admin / Super Admin always see every tab and manage the lists.
--      Enforced in the database: task_allotment_can_access() now also needs one visible
--      tab (drives every RLS policy), and every write RPC needs the Task Register tab.
--
-- 2. L1-only allotment
--      task_allotment_is_l1() = Admin / Super Admin, Projects Department L1 (existing
--      Employee Master mapping, public.current_user_is_projects_department_l1()), or an
--      explicit 'l1' grant. task_allotment_is_manager() now means exactly this, so plain
--      role "manager" no longer allots unless it is L1 (see the report / grant 'l1').
--      Only L1 can create, edit, reassign or ask to delete tasks; others are view-only,
--      except assignees, who keep updating status / comments on their own tasks.
--
-- 3. Assignees only from the Employee Workload Master
--      task_allotment_employees() and the assignee check read task_allotment_workload_members
--      (+ active Employee Master row) instead of every Projects employee. People already
--      on a task stay on it when it is edited.
--
-- 4. Change requests (projects.task_allotment_change_requests)
--      * A Completed task's status can only change through an L1-approved request.
--      * Deletion is a request; approval soft-deletes (deleted_at), rejection keeps the task.
--      * One pending request per task; while it is pending the task cannot be edited,
--        re-statused, completion-decided or deleted (row lock + partial unique index).
--      * Requesters cannot approve their own request (Admin / Super Admin excepted).
--
-- 5. Audit trail (projects.task_allotment_audit, append-only)
--      Written by triggers on tasks, assignees, requests and the access tables: who, which
--      field, old and new value, request id, note, time. No app role can insert, update
--      or delete; a trigger also blocks UPDATE / DELETE / TRUNCATE for the owner.
-- =============================================================================

do $$
begin
  if to_regprocedure('projects.task_allotment_is_manager()') is null then
    raise exception 'Run 20261209150000_projects_task_allotment.sql first.';
  end if;
  if to_regclass('projects.task_allotment_workload_members') is null then
    raise exception 'Run 20261210100000_projects_task_allotment_workload_master.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
alter table projects.task_allotments
  add column if not exists deleted_at      timestamptz,
  add column if not exists deleted_by      uuid,
  add column if not exists deleted_by_name text;

create index if not exists task_allotments_live_idx
  on projects.task_allotments (created_at desc) where deleted_at is null;

create table if not exists projects.task_allotment_tab_policy (
  tab              text primary key,
  mode             text not null default 'all',
  updated_by       uuid,
  updated_by_name  text,
  updated_at       timestamptz not null default now(),
  constraint task_allotment_tab_policy_tab_chk  check (tab in ('dashboard', 'register', 'employees')),
  constraint task_allotment_tab_policy_mode_chk check (mode in ('all', 'selected'))
);

comment on table projects.task_allotment_tab_policy is
  'Task Allotment tab visibility: all = everyone with Task Allotment access; selected = only users granted the tab.';

insert into projects.task_allotment_tab_policy (tab, mode, updated_by_name)
values ('dashboard', 'all', 'Initial setup'), ('register', 'all', 'Initial setup'), ('employees', 'all', 'Initial setup')
on conflict (tab) do nothing;

create table if not exists projects.task_allotment_user_grants (
  user_id          uuid not null,
  grant_key        text not null,
  granted_by       uuid,
  granted_by_name  text,
  granted_at       timestamptz not null default now(),
  primary key (user_id, grant_key),
  constraint task_allotment_user_grants_key_chk
    check (grant_key in ('tab:dashboard', 'tab:register', 'tab:employees', 'l1'))
);

comment on table projects.task_allotment_user_grants is
  'Task Allotment per-user grants: tab:<tab> (used when the tab is in selected mode) and l1 (may allot and approve).';

create table if not exists projects.task_allotment_change_requests (
  id                uuid primary key default gen_random_uuid(),
  task_id           uuid not null references projects.task_allotments (id) on delete restrict,
  letter_no         text,
  kind              text not null,
  from_status       text,
  to_status         text,
  reason            text not null,
  task_updated_at   timestamptz,
  status            text not null default 'pending',
  requested_by      uuid default auth.uid(),
  requested_by_name text,
  requested_at      timestamptz not null default clock_timestamp(),
  decided_by        uuid,
  decided_by_name   text,
  decided_at        timestamptz,
  decision_note     text,
  constraint task_allotment_cr_kind_chk   check (kind in ('status_change', 'deletion')),
  constraint task_allotment_cr_status_chk check (status in ('pending', 'approved', 'rejected', 'cancelled', 'superseded')),
  constraint task_allotment_cr_to_chk     check (
    (kind = 'status_change' and to_status in ('Not Started', 'Work in Progress'))
    or (kind = 'deletion' and to_status is null)
  ),
  constraint task_allotment_cr_reason_len check (char_length(btrim(reason)) between 1 and 1000),
  constraint task_allotment_cr_note_len   check (decision_note is null or char_length(decision_note) <= 1000)
);

comment on table projects.task_allotment_change_requests is
  'Task Allotment changes waiting for L1 approval (status change of a Completed task, deletion). Written only via RPCs.';

create unique index if not exists task_allotment_cr_one_pending
  on projects.task_allotment_change_requests (task_id) where status = 'pending';
create index if not exists task_allotment_cr_task_idx
  on projects.task_allotment_change_requests (task_id, requested_at desc);
create index if not exists task_allotment_cr_pending_idx
  on projects.task_allotment_change_requests (requested_at) where status = 'pending';

create table if not exists projects.task_allotment_audit (
  id          bigint generated always as identity primary key,
  task_id     uuid,          -- null for access changes; no FK: survives anything
  letter_no   text,
  action      text not null,
  field       text,
  old_value   text,
  new_value   text,
  request_id  uuid,
  note        text,
  actor_id    uuid,
  actor_name  text,
  created_at  timestamptz not null default clock_timestamp(),
  constraint task_allotment_audit_action_chk check (action in (
    'created', 'updated', 'assignee_added', 'assignee_removed', 'acknowledged',
    'request_submitted', 'request_approved', 'request_rejected', 'request_cancelled', 'request_superseded',
    'deleted', 'access_granted', 'access_revoked', 'tab_mode_changed'
  ))
);

comment on table projects.task_allotment_audit is
  'Task Allotment audit trail (field-level, append-only). Written only by triggers; cannot be changed or deleted.';

create index if not exists task_allotment_audit_task_idx
  on projects.task_allotment_audit (task_id, created_at desc, id desc);
create index if not exists task_allotment_audit_access_idx
  on projects.task_allotment_audit (created_at desc) where task_id is null;

create or replace function projects.task_allotment_audit_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Task Allotment audit history cannot be changed or deleted.' using errcode = '42501';
end;
$$;

drop trigger if exists task_allotment_audit_immutable on projects.task_allotment_audit;
create trigger task_allotment_audit_immutable
  before update or delete on projects.task_allotment_audit
  for each row execute function projects.task_allotment_audit_immutable();

drop trigger if exists task_allotment_audit_no_truncate on projects.task_allotment_audit;
create trigger task_allotment_audit_no_truncate
  before truncate on projects.task_allotment_audit
  for each statement execute function projects.task_allotment_audit_immutable();

-- ---------------------------------------------------------------------------
-- 2. Access helpers
-- ---------------------------------------------------------------------------

-- The original Task Allotment access rule (Project Dashboard access), for any user.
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

create or replace function projects.task_allotment_base_access()
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_base_access_for(auth.uid());
$$;

-- May this user see a tab? Admin / Super Admin: always.
create or replace function projects.task_allotment_can_view_tab(p_tab text)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_base_access()
    and p_tab in ('dashboard', 'register', 'employees')
    and (
      projects.task_allotment_is_admin()
      or coalesce((select tp.mode from projects.task_allotment_tab_policy tp where tp.tab = p_tab), 'all') = 'all'
      or exists (
        select 1 from projects.task_allotment_user_grants g
        where g.user_id = auth.uid() and g.grant_key = 'tab:' || p_tab
      )
    );
$$;

-- Task Allotment access = Project Dashboard access AND at least one visible tab.
-- Every RLS policy of the module goes through this function.
create or replace function projects.task_allotment_can_access()
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_base_access()
    and (
      projects.task_allotment_is_admin()
      or projects.task_allotment_can_view_tab('dashboard')
      or projects.task_allotment_can_view_tab('register')
      or projects.task_allotment_can_view_tab('employees')
    );
$$;

-- Projects Department L1 from the existing Employee Master mapping (when installed).
create or replace function projects.task_allotment_is_department_l1()
returns boolean
language plpgsql
stable
security definer
set search_path = public, projects, pg_temp
set row_security = off
as $$
declare
  v boolean := false;
begin
  if to_regprocedure('public.current_user_is_projects_department_l1()') is not null then
    execute 'select public.current_user_is_projects_department_l1()' into v;
  end if;
  return coalesce(v, false);
end;
$$;

-- L1-authorised for Task Allotment: may allot / assign / edit and approve requests.
create or replace function projects.task_allotment_is_l1()
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_base_access()
    and (
      projects.task_allotment_is_admin()
      or projects.task_allotment_is_department_l1()
      or exists (select 1 from projects.task_allotment_user_grants g where g.user_id = auth.uid() and g.grant_key = 'l1')
    );
$$;

-- "Manager" across the module (Workload Master, completion approval) now means L1.
create or replace function projects.task_allotment_is_manager()
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_access() and projects.task_allotment_is_l1();
$$;

create or replace function projects.task_allotment_task_live(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select exists (select 1 from projects.task_allotments t where t.id = p_task_id and t.deleted_at is null);
$$;

create or replace function projects.task_allotment_has_pending_request(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select exists (
    select 1 from projects.task_allotment_change_requests r
    where r.task_id = p_task_id and r.status = 'pending'
  );
$$;

-- Edit details / reassign / request deletion: L1 with the Task Register tab.
create or replace function projects.task_allotment_can_edit(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_view_tab('register')
    and projects.task_allotment_is_l1()
    and projects.task_allotment_task_live(p_task_id);
$$;

-- Status / comments: L1, or an assignee of the task (Task Register tab needed).
create or replace function projects.task_allotment_can_work(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_view_tab('register')
    and projects.task_allotment_task_live(p_task_id)
    and (projects.task_allotment_is_l1() or projects.task_allotment_is_assignee(p_task_id));
$$;

-- Approve / return a completion (unchanged rule, now L1 + Task Register tab + live task).
create or replace function projects.task_allotment_can_decide(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_view_tab('register')
    and projects.task_allotment_task_live(p_task_id)
    and (
      projects.task_allotment_is_admin()
      or (
        not projects.task_allotment_is_assignee(p_task_id)
        and (
          projects.task_allotment_is_l1()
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

-- Approve / reject a change request: L1 with the Task Register tab, not the requester and
-- not an assignee of the task (Admin / Super Admin excepted).
create or replace function projects.task_allotment_can_decide_request(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select projects.task_allotment_can_view_tab('register')
    and projects.task_allotment_is_l1()
    and exists (
      select 1 from projects.task_allotment_change_requests r
      where r.id = p_request_id
        and (
          projects.task_allotment_is_admin()
          or (
            r.requested_by is distinct from auth.uid()
            and not projects.task_allotment_is_assignee(r.task_id)
          )
        )
    );
$$;

create or replace function projects.task_allotment_user_label(p_uid uuid)
returns text
language sql
stable
security definer
set search_path = public, projects, pg_temp
set row_security = off
as $$
  select coalesce(
    (select nullif(btrim(em.full_name), '')
       from public.profiles p
       join public.admin_ifsp_employee_master em
         on projects.task_allotment_norm(em.employee_code::text) = projects.task_allotment_norm(p.employee_code::text)
      where p.id = p_uid
      limit 1),
    (select coalesce(nullif(btrim(p.username), ''), p.email::text) from public.profiles p where p.id = p_uid),
    'Unknown user'
  );
$$;

create or replace function projects.task_allotment_audit_actor()
returns text
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select case when auth.uid() is null then 'System (database)' else projects.task_allotment_actor_name() end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Audit triggers
-- ---------------------------------------------------------------------------
create or replace function projects.task_allotment_audit_write(
  p_task_id uuid, p_letter text, p_action text, p_field text,
  p_old text, p_new text, p_request uuid, p_note text
)
returns void
language sql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  insert into projects.task_allotment_audit
    (task_id, letter_no, action, field, old_value, new_value, request_id, note, actor_id, actor_name)
  values
    (p_task_id, p_letter, p_action, p_field, left(p_old, 2000), left(p_new, 2000), p_request, left(p_note, 1000),
     auth.uid(), projects.task_allotment_audit_actor());
$$;

create or replace function projects.task_allotment_audit_tasks_trg()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_req uuid := nullif(current_setting('task_allotment.request_id', true), '')::uuid;
  v_old jsonb;
  v_new jsonb;
  f text;
begin
  if tg_op = 'INSERT' then
    perform projects.task_allotment_audit_write(new.id, new.letter_no, 'created', null, null,
      new.client_name || ' · ' || new.task_type, null, null);
    return new;
  end if;

  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  foreach f in array array[
    'client_name', 'site_location', 'task_type', 'description', 'priority',
    'received_date', 'assigned_date', 'target_date', 'enquiry_id',
    'status', 'closure_date', 'approval_status', 'approval_note', 'latest_comment'
  ]
  loop
    if v_old -> f is distinct from v_new -> f then
      perform projects.task_allotment_audit_write(new.id, new.letter_no, 'updated', f,
        v_old ->> f, v_new ->> f, v_req, null);
    end if;
  end loop;

  if old.deleted_at is null and new.deleted_at is not null then
    perform projects.task_allotment_audit_write(new.id, new.letter_no, 'deleted', 'deleted_at',
      null, new.deleted_at::text, v_req, null);
  end if;
  return new;
end;
$$;

drop trigger if exists task_allotment_audit_tasks on projects.task_allotments;
create trigger task_allotment_audit_tasks
  after insert or update on projects.task_allotments
  for each row execute function projects.task_allotment_audit_tasks_trg();

-- Tasks are never hard-deleted any more (deletion = approved request → deleted_at).
create or replace function projects.task_allotment_block_hard_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Task Allotment tasks cannot be deleted directly. Request deletion; an L1 approval archives the task.'
    using errcode = '42501';
end;
$$;

drop trigger if exists task_allotment_block_hard_delete on projects.task_allotments;
create trigger task_allotment_block_hard_delete
  before delete on projects.task_allotments
  for each row execute function projects.task_allotment_block_hard_delete();

create or replace function projects.task_allotment_audit_assignees_trg()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_letter text;
begin
  select letter_no into v_letter from projects.task_allotments
   where id = coalesce(new.task_id, old.task_id);
  if tg_op = 'INSERT' then
    perform projects.task_allotment_audit_write(new.task_id, v_letter, 'assignee_added', 'assignees',
      null, new.employee_name, null, null);
    return new;
  elsif tg_op = 'DELETE' then
    perform projects.task_allotment_audit_write(old.task_id, v_letter, 'assignee_removed', 'assignees',
      old.employee_name, null, null, null);
    return old;
  end if;
  if old.acknowledged_at is null and new.acknowledged_at is not null then
    perform projects.task_allotment_audit_write(new.task_id, v_letter, 'acknowledged', 'acknowledged_at',
      null, new.employee_name, null, null);
  end if;
  return new;
end;
$$;

drop trigger if exists task_allotment_audit_assignees on projects.task_allotment_assignees;
create trigger task_allotment_audit_assignees
  after insert or update or delete on projects.task_allotment_assignees
  for each row execute function projects.task_allotment_audit_assignees_trg();

create or replace function projects.task_allotment_requests_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Task Allotment change requests cannot be deleted.' using errcode = '42501';
  end if;
  if old.status <> 'pending' then
    raise exception 'This request was already decided and cannot be changed.' using errcode = '42501';
  end if;
  if new.task_id is distinct from old.task_id or new.kind is distinct from old.kind
     or new.from_status is distinct from old.from_status or new.to_status is distinct from old.to_status
     or new.reason is distinct from old.reason or new.requested_by is distinct from old.requested_by
     or new.requested_at is distinct from old.requested_at or new.task_updated_at is distinct from old.task_updated_at then
    raise exception 'A submitted request cannot be altered.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists task_allotment_requests_guard on projects.task_allotment_change_requests;
create trigger task_allotment_requests_guard
  before update or delete on projects.task_allotment_change_requests
  for each row execute function projects.task_allotment_requests_guard();

create or replace function projects.task_allotment_audit_requests_trg()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_field text := case when new.kind = 'deletion' then 'deletion' else 'status' end;
begin
  if tg_op = 'INSERT' then
    perform projects.task_allotment_audit_write(new.task_id, new.letter_no, 'request_submitted', v_field,
      new.from_status, coalesce(new.to_status, 'Deleted'), new.id, new.reason);
  elsif old.status = 'pending' and new.status <> 'pending' then
    perform projects.task_allotment_audit_write(new.task_id, new.letter_no, 'request_' || new.status, v_field,
      new.from_status, coalesce(new.to_status, 'Deleted'), new.id, new.decision_note);
  end if;
  return new;
end;
$$;

drop trigger if exists task_allotment_audit_requests on projects.task_allotment_change_requests;
create trigger task_allotment_audit_requests
  after insert or update on projects.task_allotment_change_requests
  for each row execute function projects.task_allotment_audit_requests_trg();

create or replace function projects.task_allotment_audit_grants_trg()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
begin
  if tg_op = 'INSERT' then
    perform projects.task_allotment_audit_write(null, null, 'access_granted', new.grant_key,
      null, projects.task_allotment_user_label(new.user_id), null, new.user_id::text);
    return new;
  end if;
  perform projects.task_allotment_audit_write(null, null, 'access_revoked', old.grant_key,
    projects.task_allotment_user_label(old.user_id), null, null, old.user_id::text);
  return old;
end;
$$;

drop trigger if exists task_allotment_audit_grants on projects.task_allotment_user_grants;
create trigger task_allotment_audit_grants
  after insert or delete on projects.task_allotment_user_grants
  for each row execute function projects.task_allotment_audit_grants_trg();

create or replace function projects.task_allotment_audit_tab_policy_trg()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
begin
  if old.mode is distinct from new.mode then
    perform projects.task_allotment_audit_write(null, null, 'tab_mode_changed', 'tab:' || new.tab,
      old.mode, new.mode, null, null);
  end if;
  return new;
end;
$$;

drop trigger if exists task_allotment_audit_tab_policy on projects.task_allotment_tab_policy;
create trigger task_allotment_audit_tab_policy
  after update on projects.task_allotment_tab_policy
  for each row execute function projects.task_allotment_audit_tab_policy_trg();

-- ---------------------------------------------------------------------------
-- 4. RLS (read-only for app users; every write goes through RPCs)
-- ---------------------------------------------------------------------------
alter table projects.task_allotment_tab_policy enable row level security;
alter table projects.task_allotment_user_grants enable row level security;
alter table projects.task_allotment_change_requests enable row level security;
alter table projects.task_allotment_audit enable row level security;

drop policy if exists task_allotment_tab_policy_select on projects.task_allotment_tab_policy;
create policy task_allotment_tab_policy_select on projects.task_allotment_tab_policy
  for select to authenticated using ((select projects.task_allotment_base_access()));

drop policy if exists task_allotment_user_grants_select on projects.task_allotment_user_grants;
create policy task_allotment_user_grants_select on projects.task_allotment_user_grants
  for select to authenticated using (user_id = (select auth.uid()) or (select projects.task_allotment_is_admin()));

drop policy if exists task_allotment_change_requests_select on projects.task_allotment_change_requests;
create policy task_allotment_change_requests_select on projects.task_allotment_change_requests
  for select to authenticated using ((select projects.task_allotment_can_access()));

drop policy if exists task_allotment_audit_select on projects.task_allotment_audit;
create policy task_allotment_audit_select on projects.task_allotment_audit
  for select to authenticated using (
    (task_id is not null and (select projects.task_allotment_can_access()))
    or (select projects.task_allotment_is_admin())
  );

revoke all on projects.task_allotment_tab_policy, projects.task_allotment_user_grants,
              projects.task_allotment_change_requests, projects.task_allotment_audit
  from anon, authenticated;
grant select on projects.task_allotment_tab_policy, projects.task_allotment_user_grants,
                projects.task_allotment_change_requests, projects.task_allotment_audit
  to authenticated;
grant all on projects.task_allotment_tab_policy, projects.task_allotment_user_grants,
             projects.task_allotment_change_requests to service_role;
grant select, insert on projects.task_allotment_audit to service_role;

-- ---------------------------------------------------------------------------
-- 5. Read RPCs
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
    'is_l1', projects.task_allotment_can_access() and projects.task_allotment_is_l1(),
    'is_admin', projects.task_allotment_is_admin(),
    'can_manage_access', projects.task_allotment_base_access() and projects.task_allotment_is_admin(),
    'tabs', jsonb_build_object(
      'dashboard', projects.task_allotment_can_view_tab('dashboard'),
      'register', projects.task_allotment_can_view_tab('register'),
      'employees', projects.task_allotment_can_view_tab('employees')
    ),
    'employee_code', projects.task_allotment_my_code(),
    'display_name', projects.task_allotment_actor_name()
  );
$$;

-- Assignable people = Employee Workload Master members with an active Employee Master row.
-- (Same signature as before; no longer lists every Projects employee.)
create or replace function projects.task_allotment_employees()
returns table (employee_code text, full_name text, designation text, l1_manager_code text)
language sql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
  select distinct on (projects.task_allotment_norm(m.employee_code))
    btrim(m.employee_code),
    coalesce(nullif(btrim(em.full_name), ''), m.employee_name)::text,
    nullif(btrim(coalesce(em.designation::text, '')), ''),
    nullif(btrim(coalesce(em.l1_manager_code::text, '')), '')
  from projects.task_allotment_workload_members m
  join public.admin_ifsp_employee_master em
    on projects.task_allotment_norm(em.employee_code::text) = projects.task_allotment_norm(m.employee_code)
  where projects.task_allotment_can_access()
    and coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active'
  order by projects.task_allotment_norm(m.employee_code), em.full_name;
$$;

-- ---------------------------------------------------------------------------
-- 6. Assignee resolution (Workload Master only; people already on p_task_id may stay)
-- ---------------------------------------------------------------------------
create or replace function projects.task_allotment_resolve_workload_assignees(p_codes jsonb, p_task_id uuid default null)
returns table (employee_code text, employee_name text, designation text)
language plpgsql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_codes text[];
  v_missing text;
  v_label text;
begin
  if p_codes is null or jsonb_typeof(p_codes) <> 'array' or jsonb_array_length(p_codes) = 0 then
    raise exception 'Select at least one employee.' using errcode = '22023';
  end if;
  select array_agg(distinct projects.task_allotment_norm(c)) into v_codes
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
          select 1 from projects.task_allotment_assignees a
          where p_task_id is not null and a.task_id = p_task_id and projects.task_allotment_norm(a.employee_code) = c
        )
    and not exists (
          select 1
          from projects.task_allotment_workload_members m
          join public.admin_ifsp_employee_master em
            on projects.task_allotment_norm(em.employee_code::text) = projects.task_allotment_norm(m.employee_code)
          where projects.task_allotment_norm(m.employee_code) = c
            and coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active'
        )
  limit 1;
  if v_missing is not null then
    select coalesce(
      (select btrim(em.full_name) from public.admin_ifsp_employee_master em
        where projects.task_allotment_norm(em.employee_code::text) = v_missing limit 1),
      'An employee') into v_label;
    raise exception '% is not an active member of the Employee Workload Master.', v_label using errcode = '22023';
  end if;

  return query
  select distinct on (x.k) x.code, x.name, x.desig
  from (
    -- already on the task: keep the stored snapshot
    select projects.task_allotment_norm(a.employee_code) as k, a.employee_code as code,
           a.employee_name as name, a.designation as desig, 0 as pri
    from projects.task_allotment_assignees a
    where p_task_id is not null and a.task_id = p_task_id
      and projects.task_allotment_norm(a.employee_code) = any (v_codes)
    union all
    select projects.task_allotment_norm(em.employee_code::text), btrim(em.employee_code::text),
           btrim(em.full_name)::text, nullif(btrim(coalesce(em.designation::text, '')), ''), 1
    from projects.task_allotment_workload_members m
    join public.admin_ifsp_employee_master em
      on projects.task_allotment_norm(em.employee_code::text) = projects.task_allotment_norm(m.employee_code)
    where projects.task_allotment_norm(m.employee_code) = any (v_codes)
      and coalesce(projects.task_allotment_norm(em.status::text), 'active') = 'active'
  ) x
  order by x.k, x.pri, x.name;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Write RPCs (redefined)
-- ---------------------------------------------------------------------------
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
  if not (projects.task_allotment_can_view_tab('register') and projects.task_allotment_is_l1()) then
    raise exception 'Only L1-authorised users with Task Register access can allot tasks.' using errcode = '42501';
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
  from projects.task_allotment_resolve_workload_assignees(p -> 'assignees', null) r;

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
  v_resolved jsonb;
  v_now timestamptz := clock_timestamp();
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found or t.deleted_at is not null then
    raise exception 'This task no longer exists.' using errcode = 'P0002';
  end if;
  if not projects.task_allotment_can_edit(p_id) then
    raise exception 'Only L1-authorised users can edit or reassign tasks.' using errcode = '42501';
  end if;
  if projects.task_allotment_has_pending_request(p_id) then
    raise exception 'This task has a change request waiting for L1 approval. Decide or withdraw it first.' using errcode = 'P0001';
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

  if p ? 'assignees' then
    select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_resolved
    from projects.task_allotment_resolve_workload_assignees(p -> 'assignees', p_id) r;

    select string_agg(employee_name, ', ' order by employee_name) into v_old_names
    from projects.task_allotment_assignees where task_id = p_id;

    delete from projects.task_allotment_assignees a
    where a.task_id = p_id
      and not exists (select 1 from jsonb_to_recordset(v_resolved) n(employee_code text, employee_name text, designation text)
                      where projects.task_allotment_norm(n.employee_code) = projects.task_allotment_norm(a.employee_code));

    insert into projects.task_allotment_assignees (task_id, employee_code, employee_name, designation)
    select p_id, n.employee_code, n.employee_name, n.designation
    from jsonb_to_recordset(v_resolved) n(employee_code text, employee_name text, designation text)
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

-- Direct status changes for open tasks. Once a task is Completed, any change needs an
-- L1-approved request (request_task_allotment_status_change).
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
  if not found or t.deleted_at is not null then
    raise exception 'This task no longer exists.' using errcode = 'P0002';
  end if;
  if not projects.task_allotment_can_work(p_id) then
    raise exception 'Only the assigned employees or an L1-authorised user can update this task.' using errcode = '42501';
  end if;
  if t.status = v_status then
    return t.approval_status;
  end if;
  if projects.task_allotment_has_pending_request(p_id) then
    raise exception 'This task has a change request waiting for L1 approval. Decide or withdraw it first.' using errcode = 'P0001';
  end if;
  if t.status = 'Completed' then
    raise exception 'This task is Completed. Changing its status needs L1 approval: submit a status change request.'
      using errcode = 'P0001';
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
  if not found or t.deleted_at is not null then
    raise exception 'This task no longer exists.' using errcode = 'P0002';
  end if;
  if not projects.task_allotment_can_decide(p_id) then
    raise exception 'You cannot approve this task. Approvers are L1-authorised users, the allotter and the assignee''s L1 manager (not the assignee).'
      using errcode = '42501';
  end if;
  if projects.task_allotment_has_pending_request(p_id) then
    raise exception 'This task has a change request waiting for L1 approval. Decide or withdraw it first.' using errcode = 'P0001';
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

-- Direct deletion is gone: callers must use request_task_allotment_deletion.
create or replace function projects.delete_task_allotment(p_id uuid, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
begin
  raise exception 'Deleting a task needs L1 approval. Use Request Deletion; the task stays until an L1 approves.'
    using errcode = '42501';
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Change requests
-- ---------------------------------------------------------------------------
create or replace function projects.request_task_allotment_status_change(
  p_id uuid, p_status text, p_reason text, p_expected_updated_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v_status text := btrim(coalesce(p_status, ''));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_id uuid;
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found or t.deleted_at is not null then
    raise exception 'This task no longer exists.' using errcode = 'P0002';
  end if;
  if not projects.task_allotment_can_work(p_id) then
    raise exception 'Only the assigned employees or an L1-authorised user can request a status change.' using errcode = '42501';
  end if;
  if t.status <> 'Completed' then
    raise exception 'Only Completed tasks need a change request. Update the status directly.' using errcode = 'P0001';
  end if;
  if v_status not in ('Not Started', 'Work in Progress') then
    raise exception 'A Completed task can be moved to Not Started or Work in Progress.' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'Give a reason for the change.' using errcode = '22023';
  end if;
  if char_length(v_reason) > 1000 then
    raise exception 'The reason must be 1000 characters or fewer.' using errcode = '22023';
  end if;
  if p_expected_updated_at is not null and t.updated_at <> p_expected_updated_at then
    raise exception 'This task was changed by someone else. Reload it and try again.' using errcode = '40001';
  end if;
  if projects.task_allotment_has_pending_request(p_id) then
    raise exception 'This task already has a change request waiting for L1 approval.' using errcode = 'P0001';
  end if;

  insert into projects.task_allotment_change_requests
    (task_id, letter_no, kind, from_status, to_status, reason, task_updated_at, requested_by, requested_by_name)
  values
    (p_id, t.letter_no, 'status_change', t.status, v_status, v_reason, t.updated_at, auth.uid(), projects.task_allotment_actor_name())
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function projects.request_task_allotment_deletion(
  p_id uuid, p_reason text, p_expected_updated_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  t projects.task_allotments%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_id uuid;
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found or t.deleted_at is not null then
    raise exception 'This task no longer exists.' using errcode = 'P0002';
  end if;
  if not projects.task_allotment_can_edit(p_id) then
    raise exception 'Only L1-authorised users can request deletion of a task.' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'Give a reason for deleting the task.' using errcode = '22023';
  end if;
  if char_length(v_reason) > 1000 then
    raise exception 'The reason must be 1000 characters or fewer.' using errcode = '22023';
  end if;
  if p_expected_updated_at is not null and t.updated_at <> p_expected_updated_at then
    raise exception 'This task was changed by someone else. Reload it and try again.' using errcode = '40001';
  end if;
  if projects.task_allotment_has_pending_request(p_id) then
    raise exception 'This task already has a change request waiting for L1 approval.' using errcode = 'P0001';
  end if;

  insert into projects.task_allotment_change_requests
    (task_id, letter_no, kind, from_status, to_status, reason, task_updated_at, requested_by, requested_by_name)
  values
    (p_id, t.letter_no, 'deletion', t.status, null, v_reason, t.updated_at, auth.uid(), projects.task_allotment_actor_name())
  returning id into v_id;
  return v_id;
end;
$$;

-- Approve → apply the change; reject → keep the task exactly as it is.
-- Returns 'approved', 'rejected' or 'superseded' (the task moved on; nothing applied).
create or replace function projects.decide_task_allotment_request(p_request_id uuid, p_approve boolean, p_note text default null)
returns text
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  r projects.task_allotment_change_requests%rowtype;
  t projects.task_allotments%rowtype;
  v_task uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_me text := projects.task_allotment_actor_name();
begin
  select task_id into v_task from projects.task_allotment_change_requests where id = p_request_id;
  if not found then
    raise exception 'This request no longer exists.' using errcode = 'P0002';
  end if;
  -- Same lock order as every other write: task first, then the request.
  select * into t from projects.task_allotments where id = v_task for update;
  select * into r from projects.task_allotment_change_requests where id = p_request_id for update;

  if r.status <> 'pending' then
    raise exception 'This request was already %.', r.status using errcode = 'P0001';
  end if;
  if not projects.task_allotment_can_decide_request(p_request_id) then
    raise exception 'Only an L1-authorised user other than the requester (and not an assignee) can decide this request.'
      using errcode = '42501';
  end if;
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'The note must be 1000 characters or fewer.' using errcode = '22023';
  end if;
  if not p_approve and v_note is null then
    raise exception 'Give a reason when rejecting.' using errcode = '22023';
  end if;

  if not p_approve then
    update projects.task_allotment_change_requests
       set status = 'rejected', decided_by = auth.uid(), decided_by_name = v_me,
           decided_at = clock_timestamp(), decision_note = v_note
     where id = p_request_id;
    perform projects.task_allotment_log(t.id, t.letter_no, 'comment',
      case when r.kind = 'deletion' then 'Deletion request rejected — ' else 'Status change request rejected — ' end || v_note);
    return 'rejected';
  end if;

  -- The task must still be in the state the request was made against.
  if t.deleted_at is not null or (r.kind = 'status_change' and t.status is distinct from r.from_status) then
    update projects.task_allotment_change_requests
       set status = 'superseded', decided_by = auth.uid(), decided_by_name = v_me,
           decided_at = clock_timestamp(), decision_note = coalesce(v_note, 'Task changed after the request; nothing applied.')
     where id = p_request_id;
    return 'superseded';
  end if;

  perform set_config('task_allotment.request_id', p_request_id::text, true);

  if r.kind = 'status_change' then
    update projects.task_allotments set
      status = r.to_status, closure_date = null,
      approval_status = 'none', approval_note = null,
      updated_by = auth.uid(), updated_by_name = v_me, updated_at = clock_timestamp()
    where id = t.id;
    perform projects.task_allotment_log(t.id, t.letter_no, 'status',
      'Status changed from ' || r.from_status || ' to ' || r.to_status || ' (L1 approved request by '
      || coalesce(r.requested_by_name, 'unknown') || ')' || coalesce(' — ' || v_note, ''));
  else
    update projects.task_allotments set
      deleted_at = clock_timestamp(), deleted_by = auth.uid(), deleted_by_name = v_me,
      updated_by = auth.uid(), updated_by_name = v_me, updated_at = clock_timestamp()
    where id = t.id;
    perform projects.task_allotment_log(t.id, t.letter_no, 'deleted',
      'Task deleted (' || t.client_name || ' — ' || t.task_type || ') after L1 approval — ' || r.reason);
  end if;

  update projects.task_allotment_change_requests
     set status = 'approved', decided_by = auth.uid(), decided_by_name = v_me,
         decided_at = clock_timestamp(), decision_note = v_note
   where id = p_request_id;

  perform set_config('task_allotment.request_id', '', true);
  return 'approved';
end;
$$;

-- The requester (or an Admin) can withdraw a pending request.
create or replace function projects.cancel_task_allotment_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  r projects.task_allotment_change_requests%rowtype;
  v_task uuid;
begin
  select task_id into v_task from projects.task_allotment_change_requests where id = p_request_id;
  if not found then
    raise exception 'This request no longer exists.' using errcode = 'P0002';
  end if;
  perform 1 from projects.task_allotments where id = v_task for update;
  select * into r from projects.task_allotment_change_requests where id = p_request_id for update;
  if r.status <> 'pending' then
    raise exception 'This request was already %.', r.status using errcode = 'P0001';
  end if;
  if not projects.task_allotment_can_access()
     or not (r.requested_by = auth.uid() or projects.task_allotment_is_admin()) then
    raise exception 'Only the requester or an Admin can withdraw this request.' using errcode = '42501';
  end if;
  update projects.task_allotment_change_requests
     set status = 'cancelled', decided_by = auth.uid(), decided_by_name = projects.task_allotment_actor_name(),
         decided_at = clock_timestamp(), decision_note = 'Withdrawn'
   where id = p_request_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Tab access administration (Admin / Super Admin)
-- ---------------------------------------------------------------------------
create or replace function projects.task_allotment_require_admin()
returns void
language plpgsql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
begin
  if not projects.task_allotment_is_admin() then
    raise exception 'Only an Admin or Super Admin can manage Task Allotment access.' using errcode = '42501';
  end if;
end;
$$;

create or replace function projects.task_allotment_access_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_l1 uuid[] := '{}';
begin
  perform projects.task_allotment_require_admin();
  if to_regprocedure('projects.projects_department_l1_user_ids()') is not null then
    execute 'select coalesce(array_agg(u), ''{}'') from projects.projects_department_l1_user_ids() u' into v_l1;
  end if;

  return jsonb_build_object(
    'policies', coalesce((
      select jsonb_agg(jsonb_build_object('tab', tp.tab, 'mode', tp.mode,
               'updated_by_name', tp.updated_by_name, 'updated_at', tp.updated_at) order by tp.tab)
      from projects.task_allotment_tab_policy tp), '[]'::jsonb),
    'grants', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', g.user_id, 'grant_key', g.grant_key,
               'name', projects.task_allotment_user_label(g.user_id),
               'email', p.email, 'role', p.role, 'team', p.team,
               'is_active', coalesce(p.is_active, true),
               'has_base_access', projects.task_allotment_base_access_for(g.user_id),
               'granted_by_name', g.granted_by_name, 'granted_at', g.granted_at)
             order by g.grant_key, lower(projects.task_allotment_user_label(g.user_id)))
      from projects.task_allotment_user_grants g
      left join public.profiles p on p.id = g.user_id), '[]'::jsonb),
    'department_l1', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', u, 'name', projects.task_allotment_user_label(u))
             order by lower(projects.task_allotment_user_label(u)))
      from unnest(v_l1) u), '[]'::jsonb),
    'recent', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.id desc)
      from (select id, action, field, old_value, new_value, actor_name, created_at
              from projects.task_allotment_audit
             where task_id is null
             order by id desc limit 50) a), '[]'::jsonb)
  );
end;
$$;

-- Active users matching a name / email, for granting access. Admin only.
create or replace function projects.task_allotment_search_users(p_query text default null)
returns table (user_id uuid, name text, email text, role text, team text, has_base_access boolean)
language plpgsql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_pat text := '%' || coalesce(projects.task_allotment_norm(p_query), '') || '%';
begin
  perform projects.task_allotment_require_admin();
  return query
  select p.id, projects.task_allotment_user_label(p.id), p.email::text, p.role::text, p.team::text,
         projects.task_allotment_base_access_for(p.id)
  from public.profiles p
  where coalesce(p.is_active, true)
    and (
      lower(coalesce(p.username, '')) like v_pat
      or lower(coalesce(p.email::text, '')) like v_pat
      or lower(projects.task_allotment_user_label(p.id)) like v_pat
    )
  order by projects.task_allotment_base_access_for(p.id) desc, lower(projects.task_allotment_user_label(p.id))
  limit 50;
end;
$$;

create or replace function projects.task_allotment_set_tab_mode(p_tab text, p_mode text)
returns void
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
begin
  perform projects.task_allotment_require_admin();
  if p_tab not in ('dashboard', 'register', 'employees') then
    raise exception 'Unknown tab "%".', p_tab using errcode = '22023';
  end if;
  if p_mode not in ('all', 'selected') then
    raise exception 'Mode must be all or selected.' using errcode = '22023';
  end if;
  insert into projects.task_allotment_tab_policy (tab, mode, updated_by, updated_by_name, updated_at)
  values (p_tab, p_mode, auth.uid(), projects.task_allotment_actor_name(), now())
  on conflict (tab) do update
    set mode = excluded.mode, updated_by = excluded.updated_by,
        updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at
    where projects.task_allotment_tab_policy.mode is distinct from excluded.mode;
end;
$$;

create or replace function projects.task_allotment_grant_access(p_user_ids jsonb, p_grant_key text)
returns integer
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_ids uuid[];
  v_bad uuid;
  v_n integer;
begin
  perform projects.task_allotment_require_admin();
  if p_grant_key not in ('tab:dashboard', 'tab:register', 'tab:employees', 'l1') then
    raise exception 'Unknown access "%".', p_grant_key using errcode = '22023';
  end if;
  if p_user_ids is null or jsonb_typeof(p_user_ids) <> 'array' or jsonb_array_length(p_user_ids) = 0 then
    raise exception 'Select at least one user.' using errcode = '22023';
  end if;
  begin
    select array_agg(distinct x::uuid) into v_ids from jsonb_array_elements_text(p_user_ids) x;
  exception when others then
    raise exception 'User list is not valid.' using errcode = '22023';
  end;
  if cardinality(v_ids) > 200 then
    raise exception 'Grant at most 200 users at a time.' using errcode = '22023';
  end if;
  select u into v_bad from unnest(v_ids) u where not projects.task_allotment_base_access_for(u) limit 1;
  if v_bad is not null then
    raise exception '% has no Project Dashboard access. Grant it in User Management first.',
      projects.task_allotment_user_label(v_bad) using errcode = '22023';
  end if;

  insert into projects.task_allotment_user_grants (user_id, grant_key, granted_by, granted_by_name)
  select u, p_grant_key, auth.uid(), projects.task_allotment_actor_name() from unnest(v_ids) u
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create or replace function projects.task_allotment_revoke_access(p_user_id uuid, p_grant_key text)
returns boolean
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_n integer;
begin
  perform projects.task_allotment_require_admin();
  delete from projects.task_allotment_user_grants where user_id = p_user_id and grant_key = p_grant_key;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Function grants
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'projects.task_allotment_base_access_for(uuid)',
    'projects.task_allotment_base_access()',
    'projects.task_allotment_can_view_tab(text)',
    'projects.task_allotment_is_department_l1()',
    'projects.task_allotment_is_l1()',
    'projects.task_allotment_task_live(uuid)',
    'projects.task_allotment_has_pending_request(uuid)',
    'projects.task_allotment_can_decide_request(uuid)',
    'projects.task_allotment_user_label(uuid)',
    'projects.task_allotment_audit_actor()',
    'projects.task_allotment_audit_write(uuid, text, text, text, text, text, uuid, text)',
    'projects.task_allotment_audit_tasks_trg()',
    'projects.task_allotment_audit_assignees_trg()',
    'projects.task_allotment_audit_requests_trg()',
    'projects.task_allotment_audit_grants_trg()',
    'projects.task_allotment_audit_tab_policy_trg()',
    'projects.task_allotment_audit_immutable()',
    'projects.task_allotment_block_hard_delete()',
    'projects.task_allotment_requests_guard()',
    'projects.task_allotment_resolve_workload_assignees(jsonb, uuid)',
    'projects.request_task_allotment_status_change(uuid, text, text, timestamptz)',
    'projects.request_task_allotment_deletion(uuid, text, timestamptz)',
    'projects.decide_task_allotment_request(uuid, boolean, text)',
    'projects.cancel_task_allotment_request(uuid)',
    'projects.task_allotment_require_admin()',
    'projects.task_allotment_access_overview()',
    'projects.task_allotment_search_users(text)',
    'projects.task_allotment_set_tab_mode(text, text)',
    'projects.task_allotment_grant_access(jsonb, text)',
    'projects.task_allotment_revoke_access(uuid, text)'
  ]
  loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;

  -- Callable by the app; each checks access itself. Internal helpers stay private.
  foreach f in array array[
    'projects.task_allotment_base_access()',
    'projects.task_allotment_can_view_tab(text)',
    'projects.task_allotment_is_l1()',
    'projects.task_allotment_has_pending_request(uuid)',
    'projects.task_allotment_can_decide_request(uuid)',
    'projects.request_task_allotment_status_change(uuid, text, text, timestamptz)',
    'projects.request_task_allotment_deletion(uuid, text, timestamptz)',
    'projects.decide_task_allotment_request(uuid, boolean, text)',
    'projects.cancel_task_allotment_request(uuid)',
    'projects.task_allotment_access_overview()',
    'projects.task_allotment_search_users(text)',
    'projects.task_allotment_set_tab_mode(text, text)',
    'projects.task_allotment_grant_access(jsonb, text)',
    'projects.task_allotment_revoke_access(uuid, text)'
  ]
  loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
