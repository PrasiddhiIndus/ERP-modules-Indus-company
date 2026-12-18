-- Enquiry Master (Projects): Regret requires a Reason.
-- Reason is stored on the enquiry, included in L1 requests, and written to field history.
-- It is not a register column. Existing approval, date, and permission rules stay as they are.

insert into projects.enquiry_field_definitions (
  field_key, label, field_type, section, show_in_entry, show_in_database,
  read_only, required, sort_order, entry_hint, default_value
) values (
  'regret_reason', 'Reason', 'textarea', null, false, false,
  false, false, 135, 'Required when Current Status is Regret', null
)
on conflict (field_key) do update
  set label = excluded.label,
      field_type = excluded.field_type,
      show_in_entry = false,
      show_in_database = false,
      entry_hint = excluded.entry_hint;

create or replace function projects.enquiry_regret_reason(p_data jsonb)
returns text
language sql
immutable
as $$
  select nullif(btrim(coalesce(p_data->>'regret_reason', '')), '');
$$;

revoke all on function projects.enquiry_regret_reason(jsonb) from public;
grant execute on function projects.enquiry_regret_reason(jsonb) to authenticated, service_role;

create or replace function projects.enquiries_require_regret_reason()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
begin
  if projects.enquiry_status_lower(new.data) = 'regret'
     and projects.enquiry_regret_reason(new.data) is null then
    raise exception 'Reason is required when Current Status is Regret.';
  end if;
  return new;
end;
$$;

revoke all on function projects.enquiries_require_regret_reason() from public;

drop trigger if exists enquiries_require_regret_reason on projects.enquiries;
create trigger enquiries_require_regret_reason
  before insert or update on projects.enquiries
  for each row
  execute function projects.enquiries_require_regret_reason();

comment on function projects.enquiries_require_regret_reason() is
  'Regret cannot be saved on an enquiry without a Reason.';

-- Non-manager L1 requests must include the Regret Reason in proposed data and on the request.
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
  v_reason text;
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

  v_reason := coalesce(
    nullif(btrim(coalesce(p_reason, '')), ''),
    projects.enquiry_regret_reason(v_proposed)
  );

  if projects.enquiry_status_lower(v_proposed) = 'regret' then
    if v_reason is null then
      raise exception 'Reason is required when Current Status is Regret.';
    end if;
    v_proposed := jsonb_set(v_proposed, '{regret_reason}', to_jsonb(v_reason), true);
  end if;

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
           reason = v_reason,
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
    v_reason,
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

comment on function projects.request_enquiry_edit(uuid, jsonb, text) is
  'Non-manager L1 edit request. Regret requires a Reason, stored on the request and proposed enquiry data.';

notify pgrst, 'reload schema';
