-- Enquiry Master (Projects): Completed Date follows Current Status.
-- Marking Completed sets Completed Date to today (Asia/Kolkata) and the field is not user-editable.
-- Reopening a completed enquiry clears Completed Date.
-- Marking it Completed again sets a new Completed Date and, for non-managers, goes through L1.
-- Target Date L1, Regret / Order Lost L1, manager direct save, and field history stay as they are.

create or replace function projects.enquiry_completed_date_today()
returns text
language sql
stable
as $$
  select to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD');
$$;

revoke all on function projects.enquiry_completed_date_today() from public;
grant execute on function projects.enquiry_completed_date_today() to authenticated, service_role;

-- p_keep_proposed_date: approved L1 requests keep the date stamped when the request was sent,
-- as long as that date is not after today. Direct saves stamp today on a new completion.
create or replace function projects.enquiry_data_with_completed_date_rule(
  p_old jsonb,
  p_new jsonb,
  p_keep_proposed_date boolean default false
)
returns jsonb
language plpgsql
stable
as $$
declare
  v_data jsonb := coalesce(p_new, '{}'::jsonb);
  v_old_status text := projects.enquiry_status_lower(p_old);
  v_new_status text := projects.enquiry_status_lower(v_data);
  v_old_completed text := nullif(btrim(coalesce(p_old->>'completed_on', '')), '');
  v_new_completed text := nullif(btrim(coalesce(v_data->>'completed_on', '')), '');
  v_today text := projects.enquiry_completed_date_today();
  v_proposed_date date;
begin
  if v_new_status = 'completed' then
    if v_old_status = 'completed' and v_old_completed is not null then
      v_data := jsonb_set(v_data, '{completed_on}', to_jsonb(v_old_completed), true);
      return v_data;
    end if;

    if p_keep_proposed_date and v_new_completed is not null then
      begin
        v_proposed_date := v_new_completed::date;
      exception when others then
        v_proposed_date := null;
      end;
      if v_proposed_date is not null and v_proposed_date <= (projects.enquiry_completed_date_today())::date then
        v_data := jsonb_set(v_data, '{completed_on}', to_jsonb(to_char(v_proposed_date, 'YYYY-MM-DD')), true);
        return v_data;
      end if;
    end if;

    v_data := jsonb_set(v_data, '{completed_on}', to_jsonb(v_today), true);
    return v_data;
  end if;

  v_data := jsonb_set(v_data, '{completed_on}', 'null'::jsonb, true);
  return v_data;
end;
$$;

revoke all on function projects.enquiry_data_with_completed_date_rule(jsonb, jsonb, boolean) from public;
grant execute on function projects.enquiry_data_with_completed_date_rule(jsonb, jsonb, boolean) to authenticated, service_role;

create or replace function projects.enquiries_apply_completed_date_rule()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_keep boolean := coalesce(current_setting('projects.enquiry_edit_source', true), '') = 'approved_request';
begin
  new.data := projects.enquiry_data_with_completed_date_rule(old.data, new.data, v_keep);
  return new;
end;
$$;

revoke all on function projects.enquiries_apply_completed_date_rule() from public;

drop trigger if exists enquiries_apply_completed_date_rule on projects.enquiries;
create trigger enquiries_apply_completed_date_rule
  before update on projects.enquiries
  for each row
  execute function projects.enquiries_apply_completed_date_rule();

comment on function projects.enquiries_apply_completed_date_rule() is
  'Completed Date is set to today when status becomes Completed, kept while status stays Completed, and cleared for any other status.';

-- Non-manager L1 requests store the automatic Completed Date, not a typed date.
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

-- Progress save stays status/remarks only. Reopening a Completed enquiry clears
-- Completed Date, and that date change remains an L1 request.
create or replace function projects.apply_enquiry_progress(
  p_enquiry_id uuid,
  p_proposed_data jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_enquiry projects.enquiries%rowtype;
  v_data jsonb;
  v_status text;
  v_old_target text;
  v_new_target text;
  v_old_completed text;
  v_new_completed text;
begin
  if auth.uid() is null or not public.current_user_can_access_module('projects') then
    raise exception 'You do not have access to Enquiry Master.' using errcode = '42501';
  end if;

  select * into v_enquiry from projects.enquiries where id = p_enquiry_id for update;
  if not found then
    raise exception 'This enquiry no longer exists.';
  end if;

  if projects.enquiry_status_lower(v_enquiry.data) = 'completed' then
    raise exception 'Reopening a completed enquiry must be sent for L1 approval.';
  end if;

  v_data := coalesce(p_proposed_data, v_enquiry.data, '{}'::jsonb);
  v_status := projects.enquiry_status_lower(v_data);

  if v_status not in ('not started', 'work in progress') then
    raise exception 'Only Not Started or Work in Progress can be applied without L1 approval.';
  end if;

  v_old_target := nullif(btrim(coalesce(v_enquiry.data->>'target_date', '')), '');
  v_new_target := nullif(btrim(coalesce(v_data->>'target_date', '')), '');
  if v_old_target is distinct from v_new_target then
    raise exception 'Target Date changes must be sent for L1 approval.';
  end if;

  v_old_completed := nullif(btrim(coalesce(v_enquiry.data->>'completed_on', '')), '');
  v_new_completed := nullif(btrim(coalesce(v_data->>'completed_on', '')), '');
  if v_old_completed is distinct from v_new_completed then
    raise exception 'Completed Date changes must be sent for L1 approval.';
  end if;

  if nullif(btrim(coalesce(v_enquiry.data->>'enquiry_receipt_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{enquiry_receipt_date}', v_enquiry.data->'enquiry_receipt_date');
  end if;
  if nullif(btrim(coalesce(v_enquiry.data->>'assigned_on_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{assigned_on_date}', v_enquiry.data->'assigned_on_date');
  end if;

  if v_old_target is not null then
    v_data := jsonb_set(v_data, '{target_date}', v_enquiry.data->'target_date');
  end if;
  if v_old_completed is not null then
    v_data := jsonb_set(v_data, '{completed_on}', v_enquiry.data->'completed_on');
  end if;

  update projects.enquiries
     set data = v_data,
         updated_at = now()
   where id = p_enquiry_id
   returning * into v_enquiry;

  return jsonb_build_object(
    'id', v_enquiry.id,
    'serial_number', v_enquiry.serial_number,
    'status', v_status
  );
end;
$$;

revoke all on function projects.apply_enquiry_progress(uuid, jsonb) from public;
grant execute on function projects.apply_enquiry_progress(uuid, jsonb) to authenticated, service_role;

comment on function projects.apply_enquiry_progress(uuid, jsonb) is
  'Non-manager direct save for Not Started / Work in Progress status and remarks only. Reopening Completed, Target Date, and Completed Date require L1.';

notify pgrst, 'reload schema';
