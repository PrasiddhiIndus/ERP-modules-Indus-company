-- Enquiry Master Target Date L1:
--   ≤ 7 working days after Assigned On → no L1 (auto or manual)
--   > 7 working days after Assigned On → L1 required
-- Working days = Mon–Sat (Sundays skipped), same as projects.add_working_days.

create or replace function projects.count_working_days_after(p_start date, p_end date)
returns integer
language plpgsql
immutable
as $$
declare
  d date := p_start;
  n integer := 0;
begin
  if p_start is null or p_end is null then
    return null;
  end if;
  if p_end <= p_start then
    return 0;
  end if;
  while d < p_end loop
    d := d + 1;
    if extract(dow from d)::int <> 0 then
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;

revoke all on function projects.count_working_days_after(date, date) from public;
grant execute on function projects.count_working_days_after(date, date) to authenticated, service_role;

comment on function projects.count_working_days_after(date, date) is
  'Working days after start until end (Sundays skipped). Matches enquiry Target Date span checks.';

-- ---------------------------------------------------------------------------
-- Add Enquiry insert: keep Target Date when ≤7 working days; clamp >7 to auto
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
  v_target_date date;
  v_span integer;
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

  if v_assigned is null then
    -- No Assigned On → no auto Target Date; hold any manual target for L1.
    if v_target is not null then
      new.data := new.data || jsonb_build_object('target_date', null);
    end if;
    return new;
  end if;

  begin
    v_assigned_date := v_assigned::date;
  exception when others then
    new.data := new.data || jsonb_build_object('target_date', null);
    return new;
  end;

  v_auto := projects.add_working_days(v_assigned_date, 7);
  if v_auto is null then
    return new;
  end if;

  if v_target is null then
    new.data := new.data || jsonb_build_object('target_date', to_char(v_auto, 'YYYY-MM-DD'));
    return new;
  end if;

  begin
    v_target_date := v_target::date;
  exception when others then
    new.data := new.data || jsonb_build_object('target_date', to_char(v_auto, 'YYYY-MM-DD'));
    return new;
  end;

  v_span := projects.count_working_days_after(v_assigned_date, v_target_date);
  if v_span is null or v_span > 7 then
    -- Beyond 7 working days: live row keeps calculated date; UI sends override for L1.
    new.data := new.data || jsonb_build_object('target_date', to_char(v_auto, 'YYYY-MM-DD'));
  else
    -- ≤7 working days: keep the proposed Target Date (auto or earlier).
    new.data := new.data || jsonb_build_object('target_date', to_char(v_target_date, 'YYYY-MM-DD'));
  end if;

  return new;
end;
$$;

comment on function projects.enquiries_strip_dates_pending_l1() is
  'Before insert (non-admin): strip completed_on; allow Target Date ≤7 working days; clamp >7 to auto (L1 via request).';

-- ---------------------------------------------------------------------------
-- Edit: progress path may apply Target Date when ≤7 working days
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
  v_old_target text;
  v_new_target text;
  v_old_completed text;
  v_new_completed text;
  v_assigned text;
  v_assigned_date date;
  v_target_date date;
  v_span integer;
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

  v_old_target := nullif(btrim(coalesce(v_enquiry.data->>'target_date', '')), '');
  v_new_target := nullif(btrim(coalesce(v_data->>'target_date', '')), '');
  if v_old_target is distinct from v_new_target then
    v_assigned := nullif(btrim(coalesce(v_data->>'assigned_on_date', '')), '');
    if v_assigned is null or v_new_target is null then
      raise exception 'Target Date changes must be sent for L1 approval.';
    end if;
    begin
      v_assigned_date := v_assigned::date;
      v_target_date := v_new_target::date;
    exception
      when invalid_datetime_format or datetime_field_overflow then
        raise exception 'Target Date is not a valid date.';
    end;
    v_span := projects.count_working_days_after(v_assigned_date, v_target_date);
    if v_span is null or v_span > 7 then
      raise exception 'Target Date more than 7 working days after Assigned On must be sent for L1 approval.';
    end if;
  end if;

  v_old_completed := nullif(btrim(coalesce(v_enquiry.data->>'completed_on', '')), '');
  v_new_completed := nullif(btrim(coalesce(v_data->>'completed_on', '')), '');
  if v_old_completed is distinct from v_new_completed then
    raise exception 'Completed Date changes must be sent for L1 approval.';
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
-- Edit: completed path may change Target Date when ≤7 working days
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
  v_old_target text;
  v_new_target text;
  v_old_completed text;
  v_new_completed text;
  v_target_date date;
  v_completed_date date;
  v_early boolean := false;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_assigned text;
  v_assigned_date date;
  v_span integer;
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

  v_old_target := nullif(btrim(coalesce(v_enquiry.data->>'target_date', '')), '');
  v_new_target := nullif(btrim(coalesce(v_data->>'target_date', '')), '');
  if v_old_target is distinct from v_new_target then
    v_assigned := nullif(btrim(coalesce(v_data->>'assigned_on_date', '')), '');
    if v_assigned is null or v_new_target is null then
      raise exception 'Target Date changes must be sent for L1 approval.';
    end if;
    begin
      v_assigned_date := v_assigned::date;
      v_target_date := v_new_target::date;
    exception
      when invalid_datetime_format or datetime_field_overflow then
        raise exception 'Target Date is not a valid date.';
    end;
    v_span := projects.count_working_days_after(v_assigned_date, v_target_date);
    if v_span is null or v_span > 7 then
      raise exception 'Target Date more than 7 working days after Assigned On must be sent for L1 approval.';
    end if;
  elsif v_old_target is not null then
    v_data := jsonb_set(v_data, '{target_date}', v_enquiry.data->'target_date');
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

  -- Strictly earlier than Target Date (same day is not early).
  v_early := v_target_date is not null
    and v_completed_date is not null
    and v_completed_date < v_target_date;

  if v_old_completed is distinct from v_new_completed then
    if not v_early then
      raise exception 'Completed Date changes must be sent for L1 approval.';
    end if;
  elsif v_old_completed is not null then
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

notify pgrst, 'reload schema';
