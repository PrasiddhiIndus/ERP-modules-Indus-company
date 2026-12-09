-- Add Enquiry: manual Target Date override (≠ Assigned On + 7 working days)
-- is held for L1. Live insert keeps the auto-calculated Target Date.
-- Auto Target Date and all Edit-time L1 rules are unchanged.
-- Completed Date remains Edit-only for non-approvers (stripped on insert).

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
    -- Unparseable override → keep auto date on the live row.
    new.data := new.data || jsonb_build_object('target_date', to_char(v_auto, 'YYYY-MM-DD'));
    return new;
  end;

  -- Live row always keeps the calculated Target Date; overrides go through request_enquiry_edit.
  if v_target_date is distinct from v_auto then
    new.data := new.data || jsonb_build_object('target_date', to_char(v_auto, 'YYYY-MM-DD'));
  end if;

  return new;
end;
$$;

comment on function projects.enquiries_strip_dates_pending_l1() is
  'Before insert (non-admin): strip completed_on; keep auto Target Date from Assigned On; manual overrides wait for L1.';

notify pgrst, 'reload schema';
