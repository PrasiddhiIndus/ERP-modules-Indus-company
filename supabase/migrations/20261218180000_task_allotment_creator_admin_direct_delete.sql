-- Task Allotment deletion:
--   * The task creator archives their own task directly (no L1 request).
--   * Admin / Super Admin archive any live task directly.
--   * Any other L1 user still sends a deletion request; L1 approve / reject is unchanged.
-- Archive = deleted_at. Task rows, assignees, requests and the audit trail stay.

create or replace function projects.task_allotment_can_delete_directly(p_task_id uuid)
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
      or exists (
        select 1 from projects.task_allotments t
        where t.id = p_task_id and t.created_by = auth.uid()
      )
    );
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
  v_me text := projects.task_allotment_actor_name();
begin
  select * into t from projects.task_allotments where id = p_id for update;
  if not found or t.deleted_at is not null then
    raise exception 'This task no longer exists.' using errcode = 'P0002';
  end if;
  if not projects.task_allotment_can_delete_directly(p_id) then
    raise exception 'Deleting this task needs L1 approval. Use Request Deletion; the task stays until an L1 approves.'
      using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'Give a reason for deleting the task.' using errcode = '22023';
  end if;
  if char_length(v_reason) > 1000 then
    raise exception 'The reason must be 1000 characters or fewer.' using errcode = '22023';
  end if;
  if projects.task_allotment_has_pending_request(p_id) then
    raise exception 'This task already has a change request waiting for L1 approval.' using errcode = 'P0001';
  end if;

  update projects.task_allotments set
    deleted_at = clock_timestamp(), deleted_by = auth.uid(), deleted_by_name = v_me,
    updated_by = auth.uid(), updated_by_name = v_me, updated_at = clock_timestamp()
  where id = t.id;
  perform projects.task_allotment_log(t.id, t.letter_no, 'deleted',
    'Task deleted (' || t.client_name || ' — ' || t.task_type || ') — ' || v_reason);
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
  if projects.task_allotment_can_delete_directly(p_id) then
    raise exception 'You can delete this task directly. L1 approval is not required.' using errcode = '42501';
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

revoke all on function projects.task_allotment_can_delete_directly(uuid) from public;
grant execute on function projects.task_allotment_can_delete_directly(uuid) to service_role;
grant execute on function projects.delete_task_allotment(uuid, text) to authenticated, service_role;
grant execute on function projects.request_task_allotment_deletion(uuid, text, timestamptz) to authenticated, service_role;
