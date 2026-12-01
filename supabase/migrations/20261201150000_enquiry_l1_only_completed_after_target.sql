-- Enquiry Master L1 for dates:
--   L1 ONLY when Completed Date > Target Date
--   Completed Date <= Target Date → apply directly (no L1)
--   Target Date-only changes never require L1
-- Preserves Regret L1 and other unrelated approval workflows.

-- ---------------------------------------------------------------------------
-- Add Enquiry insert: keep proposed Target Date; still strip Completed Date
-- ---------------------------------------------------------------------------
create or replace function projects.enquiries_strip_dates_pending_l1()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_assigned text;
  v_target text;
  v_auto date;
  v_assigned_date date;
begin
  if tg_op <> 'INSERT' then
    return new;
  end if;

  if projects.current_user_can_write_enquiry_dates_on_insert() then
    return new;
  end if;

  -- Completed Date is never written on create for non-admins (Edit Enquiry only).
  new.data := coalesce(new.data, '{}'::jsonb)
    || jsonb_build_object('completed_on', null);

  v_assigned := nullif(btrim(coalesce(new.data->>'assigned_on_date', '')), '');
  v_target := nullif(btrim(coalesce(new.data->>'target_date', '')), '');

  -- Auto-fill Target Date when Assigned On is set and Target Date is empty.
  if v_assigned is not null and v_target is null then
    begin
      v_assigned_date := v_assigned::date;
    exception when others then
      return new;
    end;
    v_auto := projects.add_working_days(v_assigned_date, 7);
    if v_auto is not null then
      new.data := new.data || jsonb_build_object('target_date', to_char(v_auto, 'YYYY-MM-DD'));
    end if;
  end if;

  -- Any explicit Target Date (auto or manual) is kept; no L1 for Target Date alone.
  return new;
end;
$$;

comment on function projects.enquiries_strip_dates_pending_l1() is
  'Before insert (non-admin): strip completed_on; auto-fill empty Target Date; keep manual Target Date (no L1).';

-- ---------------------------------------------------------------------------
-- Edit progress: Target Date may change freely; Completed Date still not applied here
-- ---------------------------------------------------------------------------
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

  if v_status not in ('not started', 'work in progress') then
    raise exception 'Only Not Started or Work in Progress can be applied without L1 approval.';
  end if;

  -- Keep locked receipt / assigned-on dates from the existing row.
  if nullif(btrim(coalesce(v_enquiry.data->>'enquiry_receipt_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{enquiry_receipt_date}', v_enquiry.data->'enquiry_receipt_date');
  end if;
  if nullif(btrim(coalesce(v_enquiry.data->>'assigned_on_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{assigned_on_date}', v_enquiry.data->'assigned_on_date');
  end if;

  -- Target Date changes are allowed without L1 on progress statuses.
  v_old_completed := nullif(btrim(coalesce(v_enquiry.data->>'completed_on', '')), '');
  v_new_completed := nullif(btrim(coalesce(v_data->>'completed_on', '')), '');
  if v_old_completed is distinct from v_new_completed then
    raise exception 'Completed Date changes must use Completed status (or L1 when after Target Date).';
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

-- ---------------------------------------------------------------------------
-- Edit completed: allow when Completed Date <= Target Date; L1 when later
-- ---------------------------------------------------------------------------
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
  v_old_completed text;
  v_new_completed text;
  v_target_date date;
  v_completed_date date;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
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
  if v_status <> 'completed' then
    raise exception 'Only Completed status can be applied without L1 approval.';
  end if;

  -- Keep locked receipt / assigned-on dates from the existing row.
  if nullif(btrim(coalesce(v_enquiry.data->>'enquiry_receipt_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{enquiry_receipt_date}', v_enquiry.data->'enquiry_receipt_date');
  end if;
  if nullif(btrim(coalesce(v_enquiry.data->>'assigned_on_date', '')), '') is not null then
    v_data := jsonb_set(v_data, '{assigned_on_date}', v_enquiry.data->'assigned_on_date');
  end if;

  v_old_completed := nullif(btrim(coalesce(v_enquiry.data->>'completed_on', '')), '');
  v_new_completed := nullif(btrim(coalesce(v_data->>'completed_on', '')), '');

  if v_new_completed is null then
    v_data := jsonb_set(
      v_data,
      '{completed_on}',
      to_jsonb(to_char(v_today, 'YYYY-MM-DD'))
    );
    v_new_completed := to_char(v_today, 'YYYY-MM-DD');
  end if;

  begin
    v_target_date := nullif(btrim(coalesce(v_data->>'target_date', '')), '')::date;
  exception
    when invalid_datetime_format or datetime_field_overflow then
      raise exception 'Target Date is not a valid date.';
  end;

  begin
    v_completed_date := nullif(v_new_completed, '')::date;
  exception
    when invalid_datetime_format or datetime_field_overflow then
      raise exception 'Completed date is not a valid date.';
  end;

  -- L1 only when Completed Date > Target Date (equal / earlier apply now).
  if v_target_date is not null
     and v_completed_date is not null
     and v_completed_date > v_target_date then
    raise exception 'Completed Date after Target Date must be sent for L1 approval.';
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

notify pgrst, 'reload schema';
