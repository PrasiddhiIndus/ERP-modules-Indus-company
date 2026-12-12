-- Rollback for 20261211200000_task_allotment_access_approvals_audit.sql
-- Run BEFORE the rollbacks of 20261210*/20261209150000 if those are also being removed.
--
-- Restores the Task Allotment functions exactly as 20261209150000 defined them and drops
-- the tab-access, change-request and audit objects.
-- Data notes:
--   * Tasks archived through an approved deletion request keep deleted_at (the deleted_*
--     columns are left in place). The previous app version does not filter on it, so those
--     tasks would show again. Review them first:
--       select id, letter_no, deleted_at, deleted_by_name from projects.task_allotments where deleted_at is not null;
--   * Change requests, grants, tab policy and the audit trail are DROPPED. Back them up
--     first if needed, e.g.
--       create table public.task_allotment_audit_backup as table projects.task_allotment_audit;
--       create table public.task_allotment_change_requests_backup as table projects.task_allotment_change_requests;

drop trigger if exists task_allotment_audit_tasks on projects.task_allotments;
drop trigger if exists task_allotment_block_hard_delete on projects.task_allotments;
drop trigger if exists task_allotment_audit_assignees on projects.task_allotment_assignees;

drop function if exists projects.task_allotment_revoke_access(uuid, text);
drop function if exists projects.task_allotment_grant_access(jsonb, text);
drop function if exists projects.task_allotment_set_tab_mode(text, text);
drop function if exists projects.task_allotment_search_users(text);
drop function if exists projects.task_allotment_access_overview();
drop function if exists projects.task_allotment_require_admin();
drop function if exists projects.cancel_task_allotment_request(uuid);
drop function if exists projects.decide_task_allotment_request(uuid, boolean, text);
drop function if exists projects.request_task_allotment_deletion(uuid, text, timestamptz);
drop function if exists projects.request_task_allotment_status_change(uuid, text, text, timestamptz);
drop function if exists projects.task_allotment_resolve_workload_assignees(jsonb, uuid);

drop table if exists projects.task_allotment_change_requests;
drop table if exists projects.task_allotment_user_grants;
drop table if exists projects.task_allotment_tab_policy;
drop table if exists projects.task_allotment_audit;

-- ---------------------------------------------------------------------------
-- Original definitions (verbatim from 20261209150000_projects_task_allotment.sql)
-- ---------------------------------------------------------------------------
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

drop function if exists projects.task_allotment_audit_tasks_trg();
drop function if exists projects.task_allotment_audit_assignees_trg();
drop function if exists projects.task_allotment_audit_requests_trg();
drop function if exists projects.task_allotment_audit_grants_trg();
drop function if exists projects.task_allotment_audit_tab_policy_trg();
drop function if exists projects.task_allotment_audit_immutable();
drop function if exists projects.task_allotment_block_hard_delete();
drop function if exists projects.task_allotment_requests_guard();
drop function if exists projects.task_allotment_audit_write(uuid, text, text, text, text, text, uuid, text);
drop function if exists projects.task_allotment_audit_actor();
drop function if exists projects.task_allotment_user_label(uuid);
drop function if exists projects.task_allotment_can_decide_request(uuid);
drop function if exists projects.task_allotment_has_pending_request(uuid);
drop function if exists projects.task_allotment_task_live(uuid);
drop function if exists projects.task_allotment_is_l1();
drop function if exists projects.task_allotment_is_department_l1();
drop function if exists projects.task_allotment_can_view_tab(text);
drop function if exists projects.task_allotment_base_access();
drop function if exists projects.task_allotment_base_access_for(uuid);
drop index if exists projects.task_allotments_live_idx;
-- Columns deleted_at / deleted_by / deleted_by_name are kept on purpose (data). To remove:
--   alter table projects.task_allotments drop column deleted_at, drop column deleted_by, drop column deleted_by_name;

notify pgrst, 'reload schema';
