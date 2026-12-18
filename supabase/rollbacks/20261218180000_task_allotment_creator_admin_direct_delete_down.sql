-- Restore Task Allotment deletion to L1 approval for every caller.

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

drop function if exists projects.task_allotment_can_delete_directly(uuid);
