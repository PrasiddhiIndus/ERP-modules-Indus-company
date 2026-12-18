-- Enquiry Master deletion requests follow the Indus One reporting hierarchy.
-- The mapped L1 sees the pending request with other enquiry approvals and can approve or reject.
-- The enquiry is deleted only after approval. Rejection leaves the enquiry unchanged.
-- Manager / Admin direct delete, view-only rules, and request audit fields stay as they are.

alter table projects.enquiry_deletion_requests
  add column if not exists l1_manager_code text,
  add column if not exists l2_manager_code text;

comment on column projects.enquiry_deletion_requests.l1_manager_code is
  'Requester L1 from the Indus One reporting hierarchy at request time.';
comment on column projects.enquiry_deletion_requests.l2_manager_code is
  'Requester L2 from the Indus One reporting hierarchy at request time.';

create index if not exists enquiry_deletion_requests_l1_pending_idx
  on projects.enquiry_deletion_requests (l1_manager_code, requested_at)
  where status = 'pending';

drop policy if exists "enquiry_deletion_requests_select" on projects.enquiry_deletion_requests;
create policy "enquiry_deletion_requests_select" on projects.enquiry_deletion_requests
  for select to authenticated
  using (
    requested_by = auth.uid()
    or projects.current_user_is_enquiry_edit_decider(requested_by, l1_manager_code)
  );

create or replace function projects.request_enquiry_deletion(p_enquiry_id uuid, p_reason text default null)
returns bigint
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_enquiry projects.enquiries%rowtype;
  v_id bigint;
  v_l1 text;
  v_l2 text;
begin
  if auth.uid() is null or not public.current_user_can_access_module('projects') then
    raise exception 'You do not have access to Enquiry Master.' using errcode = '42501';
  end if;

  select * into v_enquiry from projects.enquiries where id = p_enquiry_id;
  if not found then
    raise exception 'This enquiry no longer exists.';
  end if;

  select id into v_id from projects.enquiry_deletion_requests
   where enquiry_id = p_enquiry_id and status = 'pending';
  if found then
    return v_id;
  end if;

  select m.l1_manager_code, m.l2_manager_code
    into v_l1, v_l2
  from projects.enquiry_indus_one_manager_codes(auth.uid()) m;

  if nullif(btrim(coalesce(v_l1, '')), '') is null then
    raise exception
      'Your reporting manager is not set. Ask HR to set your L1 manager before requesting deletion.';
  end if;

  insert into projects.enquiry_deletion_requests (
    enquiry_id, enquiry_serial, enquiry_client, reason,
    requested_by, requested_by_name, l1_manager_code, l2_manager_code
  ) values (
    p_enquiry_id,
    v_enquiry.serial_number,
    nullif(btrim(v_enquiry.data->>'client_name'), ''),
    nullif(btrim(p_reason), ''),
    auth.uid(),
    projects.current_user_display_name(),
    v_l1,
    v_l2
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function projects.request_enquiry_deletion(uuid, text) from public;
grant execute on function projects.request_enquiry_deletion(uuid, text) to authenticated, service_role;

create or replace function projects.decide_enquiry_deletion(p_request_id bigint, p_approve boolean, p_note text default null)
returns text
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_req projects.enquiry_deletion_requests%rowtype;
begin
  select * into v_req from projects.enquiry_deletion_requests where id = p_request_id for update;
  if not found then
    raise exception 'This deletion request no longer exists.';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This deletion request was already %.', v_req.status;
  end if;

  if not projects.current_user_is_enquiry_edit_decider(v_req.requested_by, v_req.l1_manager_code) then
    raise exception 'Only this employee''s L1 manager can approve or reject enquiry deletions.'
      using errcode = '42501';
  end if;

  update projects.enquiry_deletion_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(),
         decided_by_name = projects.current_user_display_name(),
         decided_at = now(),
         decision_note = nullif(btrim(p_note), '')
   where id = p_request_id;

  if p_approve and v_req.enquiry_id is not null then
    delete from projects.enquiries where id = v_req.enquiry_id;
  end if;

  return case when p_approve then 'approved' else 'rejected' end;
end;
$$;

revoke all on function projects.decide_enquiry_deletion(bigint, boolean, text) from public;
grant execute on function projects.decide_enquiry_deletion(bigint, boolean, text) to authenticated, service_role;

comment on function projects.request_enquiry_deletion(uuid, text) is
  'Raises an enquiry deletion request for the requester''s Indus One L1. Missing L1 blocks the request.';
comment on function projects.decide_enquiry_deletion(bigint, boolean, text) is
  'Mapped L1 (or admin override) approves deletion or rejects it and keeps the enquiry.';

notify pgrst, 'reload schema';
