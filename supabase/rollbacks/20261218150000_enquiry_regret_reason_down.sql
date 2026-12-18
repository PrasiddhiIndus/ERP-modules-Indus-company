-- Rollback: drop Regret Reason enforcement. Restore request_enquiry_edit from
-- 20261218120000_enquiry_completed_date_from_status.sql. Field definition can remain unused.

drop trigger if exists enquiries_require_regret_reason on projects.enquiries;
drop function if exists projects.enquiries_require_regret_reason();
drop function if exists projects.enquiry_regret_reason(jsonb);

create or replace function projects.request_enquiry_edit(
  p_enquiry_id uuid,
  p_proposed_data jsonb,
  p_reason text default null
)
returns bigint
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_enquiry projects.enquiries%rowtype;
  v_proposed jsonb;
  v_changes jsonb;
  v_id bigint;
  v_l1 text;
  v_l2 text;
begin
  if auth.uid() is null or not public.current_user_can_access_module('projects') then
    raise exception 'You do not have access to Enquiry Master.' using errcode = '42501';
  end if;

  if projects.current_user_is_enquiry_approver() then
    raise exception 'Managers can save enquiry edits directly.' using errcode = 'P0001';
  end if;

  select * into v_enquiry from projects.enquiries where id = p_enquiry_id;
  if not found then
    raise exception 'This enquiry no longer exists.';
  end if;

  v_proposed := projects.enquiry_data_with_completed_date_rule(
    v_enquiry.data,
    coalesce(p_proposed_data, '{}'::jsonb),
    false
  );

  v_changes := projects.enquiry_data_changes(v_enquiry.data, v_proposed);
  if jsonb_array_length(v_changes) = 0 then
    raise exception 'No field changes to send for approval.';
  end if;

  select m.l1_manager_code, m.l2_manager_code
    into v_l1, v_l2
  from projects.enquiry_employee_manager_codes(auth.uid()) m;

  if nullif(btrim(coalesce(v_l1, '')), '') is null then
    raise exception
      'Your reporting manager is not set in Employee Master. Ask HR to set your L1 manager before sending for approval.';
  end if;

  select id into v_id from projects.enquiry_edit_requests
   where enquiry_id = p_enquiry_id and status = 'pending';
  if found then
    update projects.enquiry_edit_requests
       set proposed_data = v_proposed,
           changes = v_changes,
           reason = nullif(btrim(p_reason), ''),
           requested_by = auth.uid(),
           requested_by_name = projects.current_user_display_name(),
           requested_at = now(),
           l1_manager_code = v_l1,
           l2_manager_code = v_l2
     where id = v_id;
    return v_id;
  end if;

  insert into projects.enquiry_edit_requests (
    enquiry_id, enquiry_serial, enquiry_client, proposed_data, changes,
    reason, requested_by, requested_by_name, l1_manager_code, l2_manager_code
  ) values (
    p_enquiry_id,
    v_enquiry.serial_number,
    nullif(btrim(v_enquiry.data->>'client_name'), ''),
    v_proposed,
    v_changes,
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

revoke all on function projects.request_enquiry_edit(uuid, jsonb, text) from public;
grant execute on function projects.request_enquiry_edit(uuid, jsonb, text) to authenticated, service_role;

notify pgrst, 'reload schema';
