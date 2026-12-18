-- Enquiry Master Regret approval follows the Indus One reporting hierarchy.
-- IFSPL staff: Employee Master L1/L2 (same source synced to profiles for Indus One).
-- Site staff: profiles.l1_manager_code / l2_manager_code from People Management leads.
-- Codes are matched with public.norm_emp_code. Missing L1 blocks the request.
-- Approve / reject, notifications, field history, and Regret Reason storage stay as they are.

create or replace function projects.enquiry_indus_one_manager_codes(p_user_id uuid)
returns table (employee_code text, l1_manager_code text, l2_manager_code text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  v_emp text;
  v_profile_l1 text;
  v_profile_l2 text;
  v_master_l1 text;
  v_master_l2 text;
  v_has_master boolean := false;
begin
  select
    nullif(public.norm_emp_code(p.employee_code), ''),
    nullif(btrim(coalesce(p.l1_manager_code, '')), ''),
    nullif(btrim(coalesce(p.l2_manager_code, '')), '')
  into v_emp, v_profile_l1, v_profile_l2
  from public.profiles p
  where p.id = p_user_id;

  if v_emp is null then
    return;
  end if;

  select
    nullif(btrim(coalesce(m.l1_manager_code, '')), ''),
    nullif(btrim(coalesce(m.l2_manager_code, '')), '')
  into v_master_l1, v_master_l2
  from public.admin_ifsp_employee_master m
  where public.norm_emp_code(m.employee_code) = v_emp
  order by m.updated_at desc nulls last
  limit 1;
  v_has_master := found;

  employee_code := v_emp;
  if v_has_master then
    l1_manager_code := nullif(public.norm_emp_code(v_master_l1), '');
    l2_manager_code := nullif(public.norm_emp_code(v_master_l2), '');
  else
    -- Site employees are not on Employee Master; Indus One reads their profile L1/L2.
    l1_manager_code := nullif(public.norm_emp_code(v_profile_l1), '');
    l2_manager_code := nullif(public.norm_emp_code(v_profile_l2), '');
  end if;

  if l1_manager_code is not null and l1_manager_code = v_emp then
    l1_manager_code := null;
  end if;

  return next;
end;
$$;

revoke all on function projects.enquiry_indus_one_manager_codes(uuid) from public;
grant execute on function projects.enquiry_indus_one_manager_codes(uuid) to authenticated, service_role;

comment on function projects.enquiry_indus_one_manager_codes(uuid) is
  'Indus One reporting L1/L2 for a login: Employee Master for IFSPL staff, profile hierarchy for site staff.';

create or replace function projects.current_user_is_enquiry_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and public.normalize_erp_role(p.role) in ('admin', 'super_admin', 'super_admin_pro')
    )
    and public.current_user_can_access_module('projects')
$$;

revoke all on function projects.current_user_is_enquiry_admin() from public;
grant execute on function projects.current_user_is_enquiry_admin() to authenticated, service_role;

-- Keep L1 matching on the same normalized employee codes Indus One uses.
create or replace function projects.current_user_is_enquiry_edit_decider(p_requested_by uuid, p_l1_manager_code text default null)
returns boolean
language plpgsql
stable
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_my_code text := nullif(public.norm_emp_code(public.current_user_employee_code()), '');
  v_l1 text := nullif(public.norm_emp_code(p_l1_manager_code), '');
  v_role text;
begin
  if auth.uid() is null then
    return false;
  end if;

  select public.normalize_erp_role(p.role) into v_role
  from public.profiles p
  where p.id = auth.uid();

  if v_role in ('admin', 'super_admin', 'super_admin_pro') then
    return public.current_user_can_access_module('projects');
  end if;

  if v_my_code is null then
    return false;
  end if;

  if v_l1 is not null and v_l1 = v_my_code then
    return public.current_user_can_access_module('projects');
  end if;

  if v_l1 is null and p_requested_by is not null then
    return exists (
      select 1
      from projects.enquiry_indus_one_manager_codes(p_requested_by) m
      where nullif(public.norm_emp_code(m.l1_manager_code), '') = v_my_code
    )
    and public.current_user_can_access_module('projects');
  end if;

  return false;
end;
$$;

revoke all on function projects.current_user_is_enquiry_edit_decider(uuid, text) from public;
grant execute on function projects.current_user_is_enquiry_edit_decider(uuid, text) to authenticated, service_role;

-- Direct table writes cannot mark Regret unless an admin saves, or L1 has approved.
create or replace function projects.enquiries_guard_regret_l1()
returns trigger
language plpgsql
security definer
set search_path = projects, public, pg_temp
set row_security = off
as $$
declare
  v_new text := projects.enquiry_status_lower(new.data);
  v_old text := case when tg_op = 'UPDATE' then projects.enquiry_status_lower(old.data) else '' end;
  v_source text := coalesce(current_setting('projects.enquiry_edit_source', true), '');
begin
  if v_new = 'regret' and v_old is distinct from 'regret' then
    if v_source = 'approved_request' or projects.current_user_is_enquiry_admin() then
      return new;
    end if;
    raise exception 'Regret must be sent for L1 approval.';
  end if;
  return new;
end;
$$;

revoke all on function projects.enquiries_guard_regret_l1() from public;

drop trigger if exists enquiries_guard_regret_l1 on projects.enquiries;
create trigger enquiries_guard_regret_l1
  before insert or update on projects.enquiries
  for each row
  execute function projects.enquiries_guard_regret_l1();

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
  v_is_regret boolean;
begin
  if auth.uid() is null or not public.current_user_can_access_module('projects') then
    raise exception 'You do not have access to Enquiry Master.' using errcode = '42501';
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
  v_is_regret := projects.enquiry_status_lower(v_proposed) = 'regret';

  -- Managers still save other enquiry edits directly. Regret follows mapped L1,
  -- except for admin override.
  if projects.current_user_is_enquiry_admin() then
    raise exception 'Managers can save enquiry edits directly.' using errcode = 'P0001';
  end if;
  if projects.current_user_is_enquiry_approver() and not v_is_regret then
    raise exception 'Managers can save enquiry edits directly.' using errcode = 'P0001';
  end if;

  v_reason := coalesce(
    nullif(btrim(coalesce(p_reason, '')), ''),
    projects.enquiry_regret_reason(v_proposed)
  );

  if v_is_regret then
    if v_reason is null then
      raise exception 'Reason is required when Current Status is Regret.';
    end if;
    v_proposed := jsonb_set(v_proposed, '{regret_reason}', to_jsonb(v_reason), true);
  end if;

  v_changes := projects.enquiry_data_changes(v_enquiry.data, v_proposed);
  if jsonb_array_length(v_changes) = 0 then
    raise exception 'No field changes to send for approval.';
  end if;

  if v_is_regret then
    select m.l1_manager_code, m.l2_manager_code
      into v_l1, v_l2
    from projects.enquiry_indus_one_manager_codes(auth.uid()) m;
  else
    select m.l1_manager_code, m.l2_manager_code
      into v_l1, v_l2
    from projects.enquiry_employee_manager_codes(auth.uid()) m;
  end if;

  if nullif(btrim(coalesce(v_l1, '')), '') is null then
    raise exception
      'Your reporting manager is not set. Ask HR to set your L1 manager before sending for approval.';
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
  'L1 edit request. Regret uses the Indus One reporting L1 and requires a Reason. Missing L1 blocks the request.';

notify pgrst, 'reload schema';
