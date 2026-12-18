-- Rollback first-completion direct save.
-- Restores apply_enquiry_completed from 20261211180000 and apply_enquiry_progress
-- from 20261218120000.

drop function if exists projects.enquiry_has_prior_completion(uuid);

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

  v_data := coalesce(p_proposed_data, v_enquiry.data, '{}'::jsonb);
  v_status := projects.enquiry_status_lower(v_data);

  if v_status = 'regret' then
    raise exception 'Regret must be sent for L1 approval.';
  end if;
  if v_status = 'order lost' then
    raise exception 'Order Lost must be sent for L1 approval.';
  end if;
  if v_status <> 'completed' then
    raise exception 'Only Completed status can be applied without L1 approval.';
  end if;

  v_old_target := nullif(btrim(coalesce(v_enquiry.data->>'target_date', '')), '');
  v_new_target := nullif(btrim(coalesce(v_data->>'target_date', '')), '');
  if v_old_target is distinct from v_new_target then
    raise exception 'Target Date changes must be sent for L1 approval.';
  end if;

  v_old_completed := nullif(btrim(coalesce(v_enquiry.data->>'completed_on', '')), '');
  v_new_completed := nullif(btrim(coalesce(v_data->>'completed_on', '')), '');

  if v_old_completed is null and v_new_completed is null then
    raise exception 'Completed Date must be sent for L1 approval.';
  end if;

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
    'status', 'completed'
  );
end;
$$;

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

notify pgrst, 'reload schema';
