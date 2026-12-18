-- Rollback: restore enquiry deletion request / decide functions and select policy
-- from 20261013180000_projects_enquiry_deletion_approval.sql.
-- L1 columns can remain unused.

drop policy if exists "enquiry_deletion_requests_select" on projects.enquiry_deletion_requests;
create policy "enquiry_deletion_requests_select" on projects.enquiry_deletion_requests
  for select to authenticated
  using (requested_by = auth.uid() or (select projects.current_user_is_enquiry_approver()));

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

  insert into projects.enquiry_deletion_requests
    (enquiry_id, enquiry_serial, enquiry_client, reason, requested_by, requested_by_name)
  values (
    p_enquiry_id,
    v_enquiry.serial_number,
    nullif(btrim(v_enquiry.data->>'client_name'), ''),
    nullif(btrim(p_reason), ''),
    auth.uid(),
    projects.current_user_display_name()
  )
  returning id into v_id;
  return v_id;
end;
$$;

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
  if not projects.current_user_is_enquiry_approver() then
    raise exception 'Only a manager can approve or reject enquiry deletions.' using errcode = '42501';
  end if;

  select * into v_req from projects.enquiry_deletion_requests where id = p_request_id for update;
  if not found then
    raise exception 'This deletion request no longer exists.';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This deletion request was already %.', v_req.status;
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

notify pgrst, 'reload schema';
