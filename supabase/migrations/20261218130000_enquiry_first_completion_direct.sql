-- Enquiry Master (Projects): first completion submits directly and stamps Completed Date as today.
-- A completion after the enquiry was previously Completed goes to L1.
-- Reopening clears Completed Date only when that reopen is saved.
-- Target Date L1, Regret / Order Lost L1, manager save, and field history stay as they are.

create or replace function projects.enquiry_has_prior_completion(p_enquiry_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_data jsonb;
begin
  select data into v_data from projects.enquiries where id = p_enquiry_id;
  if not found then
    return false;
  end if;

  if projects.enquiry_status_lower(v_data) = 'completed'
     or nullif(btrim(coalesce(v_data->>'completed_on', '')), '') is not null then
    return true;
  end if;

  return exists (
    select 1
      from projects.enquiry_field_change_history h
     where h.enquiry_id = p_enquiry_id
       and (
         (
           h.field_key = 'current_status'
           and (
             lower(btrim(coalesce(h.old_value, ''))) = 'completed'
             or lower(btrim(coalesce(h.new_value, ''))) = 'completed'
           )
         )
         or (
           h.field_key = 'completed_on'
           and (
             nullif(btrim(coalesce(h.old_value, '')), '') is not null
             or nullif(btrim(coalesce(h.new_value, '')), '') is not null
           )
         )
       )
  );
end;
$$;

revoke all on function projects.enquiry_has_prior_completion(uuid) from public;
grant execute on function projects.enquiry_has_prior_completion(uuid) to authenticated, service_role;

-- First completion may stamp today. Re-completion is rejected here so the client must use L1.
create or replace function projects.apply_enquiry_completed(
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
  v_old_status text;
  v_old_target text;
  v_new_target text;
  v_old_completed text;
begin
  if auth.uid() is null or not public.current_user_can_access_module('projects') then
    raise exception 'You do not have access to Enquiry Master.' using errcode = '42501';
  end if;

  select * into v_enquiry from projects.enquiries where id = p_enquiry_id for update;
  if not found then
    raise exception 'This enquiry no longer exists.';
  end if;

  v_data := coalesce(p_proposed_data, v_enquiry.data, '{}'::jsonb);
  v_status := projects.enquiry_status_lower(v_data);
  v_old_status := projects.enquiry_status_lower(v_enquiry.data);

  if v_status = 'regret' then
    raise exception 'Regret must be sent for L1 approval.';
  end if;
  if v_status = 'order lost' then
    raise exception 'Order Lost must be sent for L1 approval.';
  end if;
  if v_status <> 'completed' then
    raise exception 'Only Completed status can be applied without L1 approval.';
  end if;

  if v_old_status <> 'completed' and projects.enquiry_has_prior_completion(p_enquiry_id) then
    raise exception 'Completing this enquiry again must be sent for L1 approval.';
  end if;

  v_old_target := nullif(btrim(coalesce(v_enquiry.data->>'target_date', '')), '');
  v_new_target := nullif(btrim(coalesce(v_data->>'target_date', '')), '');
  if v_old_target is distinct from v_new_target then
    raise exception 'Target Date changes must be sent for L1 approval.';
  end if;

  -- Completed Date is automatic. Ignore any client-supplied date.
  v_data := projects.enquiry_data_with_completed_date_rule(v_enquiry.data, v_data, false);

  if nullif(btrim(coalesce(v_enquiry.data->>'enquiry_receipt_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{enquiry_receipt_date}', v_enquiry.data->'enquiry_receipt_date');
  end if;
  if nullif(btrim(coalesce(v_enquiry.data->>'assigned_on_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{assigned_on_date}', v_enquiry.data->'assigned_on_date');
  end if;
  if v_old_target is not null then
    v_data := jsonb_set(v_data, '{target_date}', v_enquiry.data->'target_date');
  end if;

  v_old_completed := nullif(btrim(coalesce(v_enquiry.data->>'completed_on', '')), '');
  if v_old_status = 'completed' and v_old_completed is not null then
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
    'status', 'completed'
  );
end;
$$;

revoke all on function projects.apply_enquiry_completed(uuid, jsonb) from public;
grant execute on function projects.apply_enquiry_completed(uuid, jsonb) to authenticated, service_role;

comment on function projects.apply_enquiry_completed(uuid, jsonb) is
  'Non-manager first completion, or remarks on an already Completed enquiry. Completed Date is stamped today. Re-completion and Target Date changes require L1.';

-- Reopen saves directly for Not Started / Work in Progress and clears Completed Date.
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
  v_reopening boolean;
begin
  if auth.uid() is null or not public.current_user_can_access_module('projects') then
    raise exception 'You do not have access to Enquiry Master.' using errcode = '42501';
  end if;

  select * into v_enquiry from projects.enquiries where id = p_enquiry_id for update;
  if not found then
    raise exception 'This enquiry no longer exists.';
  end if;

  v_data := coalesce(p_proposed_data, v_enquiry.data, '{}'::jsonb);
  v_status := projects.enquiry_status_lower(v_data);
  v_reopening := projects.enquiry_status_lower(v_enquiry.data) = 'completed';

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
  if not v_reopening and v_old_completed is distinct from v_new_completed then
    raise exception 'Completed Date changes must be sent for L1 approval.';
  end if;

  -- Clear Completed Date only as part of this saved reopen.
  v_data := projects.enquiry_data_with_completed_date_rule(v_enquiry.data, v_data, false);

  if nullif(btrim(coalesce(v_enquiry.data->>'enquiry_receipt_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{enquiry_receipt_date}', v_enquiry.data->'enquiry_receipt_date');
  end if;
  if nullif(btrim(coalesce(v_enquiry.data->>'assigned_on_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{assigned_on_date}', v_enquiry.data->'assigned_on_date');
  end if;
  if v_old_target is not null then
    v_data := jsonb_set(v_data, '{target_date}', v_enquiry.data->'target_date');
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
  'Non-manager save for Not Started / Work in Progress. Reopening Completed clears Completed Date on save. Target Date changes require L1.';

notify pgrst, 'reload schema';
