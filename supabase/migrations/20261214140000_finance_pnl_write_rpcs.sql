-- =============================================================================
-- P&L module — 5/7 write functions (the only way to change P&L data)
--
-- Every function:
--   * checks the caller's rights in the database (site, administrator),
--   * takes p_request_id: a retried call returns the first result without writing twice,
--   * takes p_expected_version for anything that already exists: if someone else saved in
--     between, nothing is written and PL409 is raised with who saved and when,
--   * runs in one transaction (all or nothing) and is recorded in finance.pnl_audit_log.
--
-- Errors (SQLSTATE): PL400 invalid input · PL403 not allowed · PL404 not found ·
--                    PL409 changed by someone else · PL423 month is closed
--
-- Creates only finance.pnl_* objects; no Site Ledger object is changed. Requires 100000–130000.
-- Idempotent. Rollback: supabase/rollbacks/20261214140000_finance_pnl_write_rpcs_down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
create or replace function finance.pnl__require(p_ok boolean, p_message text default 'You do not have permission to do this.')
returns void
language plpgsql
as $$
begin
  if not coalesce(p_ok, false) then
    raise exception using errcode = 'PL403', message = p_message;
  end if;
end;
$$;

create or replace function finance.pnl__text(p_value text, p_field text, p_required boolean, p_max integer)
returns text
language plpgsql
immutable
as $$
declare
  v text := nullif(btrim(coalesce(p_value, '')), '');
begin
  if v is null and p_required then
    perform finance.pnl__fail('PL400', format('%s is required.', p_field), jsonb_build_object('field', p_field));
  end if;
  if v is not null and length(v) > p_max then
    perform finance.pnl__fail('PL400', format('%s can be at most %s characters.', p_field, p_max), jsonb_build_object('field', p_field));
  end if;
  return v;
end;
$$;

create or replace function finance.pnl__choice(p_value text, p_allowed text[], p_field text, p_default text default null)
returns text
language plpgsql
immutable
as $$
declare
  v text := coalesce(nullif(lower(btrim(coalesce(p_value, ''))), ''), p_default);
begin
  if v is null or not (v = any (p_allowed)) then
    perform finance.pnl__fail('PL400', format('%s must be one of: %s.', p_field, array_to_string(p_allowed, ', ')),
                              jsonb_build_object('field', p_field));
  end if;
  return v;
end;
$$;

-- Raises PL409 when the stored version differs from what the caller last read.
create or replace function finance.pnl__check_version(
  p_entity text, p_current integer, p_expected integer, p_changed_at timestamptz, p_changed_by uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  v_name text;
begin
  if p_expected is null or p_expected <> p_current then
    select coalesce(nullif(btrim(to_jsonb(p) ->> 'full_name'), ''), nullif(btrim(to_jsonb(p) ->> 'email'), ''), 'another user')
      into v_name from public.profiles p where p.id = p_changed_by;
    raise exception using errcode = 'PL409',
      message = format('This %s was changed by %s at %s. Reload to see the latest version.',
                       replace(p_entity, '_', ' '), coalesce(v_name, 'another user'),
                       to_char(p_changed_at at time zone 'Asia/Kolkata', 'DD Mon YYYY HH24:MI')),
      detail = jsonb_build_object('entity', p_entity, 'current_version', p_current, 'expected_version', p_expected,
                                  'changed_at', p_changed_at, 'changed_by', p_changed_by,
                                  'changed_by_name', coalesce(v_name, 'another user'))::text;
  end if;
end;
$$;

create or replace function finance.pnl__check_window(p_start date, p_end date)
returns void
language plpgsql
immutable
as $$
begin
  if p_end < p_start then
    perform finance.pnl__fail('PL400', 'End month must be on or after the start month.', jsonb_build_object('field', 'end_month'));
  end if;
  if p_end >= (p_start + interval '15 years')::date then
    perform finance.pnl__fail('PL400', 'A contract can run for at most 15 years.', jsonb_build_object('field', 'end_month'));
  end if;
end;
$$;

-- Loads a contract the caller can see (PL404 otherwise) and locks it.
create or replace function finance.pnl__contract_for_update(p_contract_id uuid)
returns finance.pnl_contracts
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c finance.pnl_contracts%rowtype;
begin
  select * into c from finance.pnl_contracts where id = p_contract_id for update;
  if not found or not finance.pnl_can_view_site(c.site_id) then
    perform finance.pnl__fail('PL404', 'Contract not found.');
  end if;
  return c;
end;
$$;

-- Structure changes bump the contract's version so two people cannot reshape it at the same time.
create or replace function finance.pnl__bump_contract(p_contract_id uuid)
returns integer
language sql
security definer
set search_path = public, pg_temp
as $$
  update finance.pnl_contracts set updated_at = now() where id = p_contract_id returning row_version
$$;

create or replace function finance.pnl__can_edit_any_site()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select finance.pnl_is_administrator()
    or (finance.pnl_has_module_access() and (
      exists (select 1 from finance.pnl_access_grants g where g.user_id = auth.uid() and g.scope = 'all_sites_edit')
      or exists (select 1 from finance.pnl_site_access a where a.user_id = auth.uid() and a.access_level = 'edit')))
$$;

-- Totals of one contract-month (business rules R1–R4).
create or replace function finance.pnl_month_totals(p_contract_id uuid, p_month date)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  with t as (
    select
      coalesce((select sum(case rl.line_type when 'credit_note' then -rl.amount else rl.amount end)
                from finance.pnl_revenue_lines rl join finance.pnl_monthly_figures mf on mf.id = rl.monthly_figure_id
                where mf.contract_id = p_contract_id and mf.period_month = p_month), 0)::numeric(18,2) as revenue,
      coalesce((select sum(el.amount)
                from finance.pnl_expense_lines el join finance.pnl_monthly_figures mf on mf.id = el.monthly_figure_id
                where mf.contract_id = p_contract_id and mf.period_month = p_month), 0)::numeric(18,2) as direct,
      coalesce((select sum(a.amount) from finance.pnl_amortization_effective a
                where a.contract_id = p_contract_id and a.period_month = p_month), 0)::numeric(18,2) as amortized
    where finance.pnl_can_view_contract(p_contract_id)
  )
  select jsonb_build_object(
    'revenue', revenue, 'direct', direct, 'amortized', amortized, 'expenses', direct + amortized,
    'profit', revenue - direct - amortized,
    'margin_pct', case when revenue > 0 then round((revenue - direct - amortized) / revenue * 100, 4) else 0 end)
  from t
$$;

-- ---------------------------------------------------------------------------
-- Sites
-- ---------------------------------------------------------------------------
create or replace function finance.pnl_create_site(p_request_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  s finance.pnl_sites%rowtype;
  v_code text;
  v_type text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'create_site');
  if v_prev is not null then return v_prev; end if;
  perform finance.pnl__require(finance.pnl_can_create_sites(), 'You do not have permission to add sites.');

  v_code := finance.pnl__text(p_data ->> 'code', 'Site code', true, 40);
  if v_code !~ '^[A-Za-z0-9][A-Za-z0-9_./-]*$' then
    perform finance.pnl__fail('PL400', 'Site code can use letters, numbers and _ . / - only.', jsonb_build_object('field', 'code'));
  end if;
  if exists (select 1 from finance.pnl_sites where lower(code) = lower(v_code)) then
    perform finance.pnl__fail('PL400', 'A site with this code already exists.', jsonb_build_object('field', 'code'));
  end if;
  v_type := finance.pnl__choice(p_data ->> 'site_type', array['fire', 'safety', 'shutdown', 'regular'], 'Site type', 'regular');
  if finance.pnl_site_type_scope() is not null and not (v_type = any (finance.pnl_site_type_scope())) then
    perform finance.pnl__fail('PL403', 'You can only add sites of your assigned type.');
  end if;

  insert into finance.pnl_sites (code, name, client_name, site_type, location, remarks)
  values (v_code,
          finance.pnl__text(p_data ->> 'name', 'Site name', true, 200),
          finance.pnl__text(p_data ->> 'client_name', 'Client name', false, 200),
          v_type,
          finance.pnl__text(p_data ->> 'location', 'Location', false, 200),
          finance.pnl__text(p_data ->> 'remarks', 'Remarks', false, 2000))
  returning * into s;

  return finance.pnl__finish_request(p_request_id, 'create_site', jsonb_build_object('site', to_jsonb(s)));
end;
$$;

create or replace function finance.pnl_update_site(p_request_id uuid, p_site_id uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  s finance.pnl_sites%rowtype;
  v_type text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'update_site');
  if v_prev is not null then return v_prev; end if;
  select * into s from finance.pnl_sites where id = p_site_id for update;
  if not found or not finance.pnl_can_view_site(p_site_id) then
    perform finance.pnl__fail('PL404', 'Site not found.');
  end if;
  perform finance.pnl__require(finance.pnl_can_edit_site(p_site_id));
  perform finance.pnl__check_version('site', s.row_version, p_expected_version, s.updated_at, coalesce(s.updated_by, s.created_by));

  v_type := finance.pnl__choice(coalesce(p_data ->> 'site_type', s.site_type), array['fire', 'safety', 'shutdown', 'regular'], 'Site type');
  if finance.pnl_site_type_scope() is not null and not (v_type = any (finance.pnl_site_type_scope())) then
    perform finance.pnl__fail('PL403', 'You can only use your assigned site type.');
  end if;

  update finance.pnl_sites set
    name = case when p_data ? 'name' then finance.pnl__text(p_data ->> 'name', 'Site name', true, 200) else name end,
    client_name = case when p_data ? 'client_name' then finance.pnl__text(p_data ->> 'client_name', 'Client name', false, 200) else client_name end,
    location = case when p_data ? 'location' then finance.pnl__text(p_data ->> 'location', 'Location', false, 200) else location end,
    remarks = case when p_data ? 'remarks' then finance.pnl__text(p_data ->> 'remarks', 'Remarks', false, 2000) else remarks end,
    status = case when p_data ? 'status' then finance.pnl__choice(p_data ->> 'status', array['active', 'on_hold', 'closed'], 'Status') else status end,
    site_type = v_type
  where id = p_site_id
  returning * into s;

  return finance.pnl__finish_request(p_request_id, 'update_site', jsonb_build_object('site', to_jsonb(s)));
end;
$$;

create or replace function finance.pnl_set_site_active(p_request_id uuid, p_site_id uuid, p_expected_version integer, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  s finance.pnl_sites%rowtype;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'set_site_active');
  if v_prev is not null then return v_prev; end if;
  select * into s from finance.pnl_sites where id = p_site_id for update;
  if not found or not finance.pnl_can_view_site(p_site_id) then
    perform finance.pnl__fail('PL404', 'Site not found.');
  end if;
  perform finance.pnl__require(finance.pnl_can_edit_site(p_site_id));
  perform finance.pnl__check_version('site', s.row_version, p_expected_version, s.updated_at, coalesce(s.updated_by, s.created_by));
  if p_active is null then
    perform finance.pnl__fail('PL400', 'Choose active or inactive.');
  end if;
  update finance.pnl_sites set is_active = p_active where id = p_site_id returning * into s;
  return finance.pnl__finish_request(p_request_id, 'set_site_active', jsonb_build_object('site', to_jsonb(s)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Access (administrators only)
-- ---------------------------------------------------------------------------
create or replace function finance.pnl_set_site_access(p_request_id uuid, p_user_id uuid, p_site_id uuid, p_access_level text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  v_level text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'set_site_access');
  if v_prev is not null then return v_prev; end if;
  perform finance.pnl__require(finance.pnl_is_administrator(), 'Only administrators can change P&L access.');
  if not exists (select 1 from public.profiles where id = p_user_id) then
    perform finance.pnl__fail('PL404', 'User not found.');
  end if;
  if not exists (select 1 from finance.pnl_sites where id = p_site_id) then
    perform finance.pnl__fail('PL404', 'Site not found.');
  end if;

  if p_access_level is null or btrim(p_access_level) in ('', 'none') then
    delete from finance.pnl_site_access where user_id = p_user_id and site_id = p_site_id;
    v_level := 'none';
  else
    v_level := finance.pnl__choice(p_access_level, array['view', 'edit'], 'Access level');
    insert into finance.pnl_site_access (user_id, site_id, access_level, granted_by)
    values (p_user_id, p_site_id, v_level, auth.uid())
    on conflict (user_id, site_id) do update set access_level = excluded.access_level, granted_by = excluded.granted_by, granted_at = now();
  end if;
  return finance.pnl__finish_request(p_request_id, 'set_site_access',
    jsonb_build_object('user_id', p_user_id, 'site_id', p_site_id, 'access_level', v_level));
end;
$$;

create or replace function finance.pnl_set_access_grant(p_request_id uuid, p_user_id uuid, p_scope text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  v_scope text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'set_access_grant');
  if v_prev is not null then return v_prev; end if;
  perform finance.pnl__require(finance.pnl_is_administrator(), 'Only administrators can change P&L access.');
  if not exists (select 1 from public.profiles where id = p_user_id) then
    perform finance.pnl__fail('PL404', 'User not found.');
  end if;
  if p_scope is null or btrim(p_scope) in ('', 'none') then
    delete from finance.pnl_access_grants where user_id = p_user_id;
    v_scope := 'none';
  else
    v_scope := finance.pnl__choice(p_scope, array['all_sites_view', 'all_sites_edit', 'administer'], 'Access');
    insert into finance.pnl_access_grants (user_id, scope, note, granted_by)
    values (p_user_id, v_scope, finance.pnl__text(p_note, 'Note', false, 500), auth.uid())
    on conflict (user_id) do update set scope = excluded.scope, note = excluded.note, granted_by = excluded.granted_by, granted_at = now();
  end if;
  return finance.pnl__finish_request(p_request_id, 'set_access_grant', jsonb_build_object('user_id', p_user_id, 'scope', v_scope));
end;
$$;

-- ---------------------------------------------------------------------------
-- Component library
-- ---------------------------------------------------------------------------
create or replace function finance.pnl__library_component(p_kind text, p_name text, p_default_parent_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_name text := finance.pnl__text(p_name, 'Component name', true, 120);
begin
  select id into v_id from finance.pnl_component_library where kind = p_kind and lower(btrim(name)) = lower(v_name);
  if v_id is null then
    insert into finance.pnl_component_library (kind, name, default_parent_id)
    values (p_kind, v_name, case when p_kind = 'child' then p_default_parent_id end)
    returning id into v_id;
  end if;
  return v_id;
end;
$$;

create or replace function finance.pnl_create_library_component(p_request_id uuid, p_kind text, p_name text, p_default_parent_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  v_kind text;
  v_id uuid;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'create_library_component');
  if v_prev is not null then return v_prev; end if;
  perform finance.pnl__require(finance.pnl__can_edit_any_site(), 'You do not have permission to add components.');
  v_kind := finance.pnl__choice(p_kind, array['parent', 'child'], 'Component type');
  if exists (select 1 from finance.pnl_component_library
             where kind = v_kind and lower(btrim(name)) = lower(btrim(coalesce(p_name, '')))) then
    perform finance.pnl__fail('PL400', 'A component with this name already exists.', jsonb_build_object('field', 'name'));
  end if;
  if p_default_parent_id is not null and not exists (
       select 1 from finance.pnl_component_library where id = p_default_parent_id and kind = 'parent') then
    perform finance.pnl__fail('PL400', 'Default parent must be a parent component.', jsonb_build_object('field', 'default_parent_id'));
  end if;
  v_id := finance.pnl__library_component(v_kind, p_name, p_default_parent_id);
  return finance.pnl__finish_request(p_request_id, 'create_library_component',
    jsonb_build_object('component', (select to_jsonb(l) from finance.pnl_component_library l where l.id = v_id)));
end;
$$;

-- Renaming changes the name on every site, so it is an administrator action.
create or replace function finance.pnl_update_library_component(
  p_request_id uuid, p_component_id uuid, p_expected_version integer, p_name text default null, p_is_active boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  l finance.pnl_component_library%rowtype;
  v_name text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'update_library_component');
  if v_prev is not null then return v_prev; end if;
  perform finance.pnl__require(finance.pnl_is_administrator(), 'Only administrators can rename or retire library components.');
  select * into l from finance.pnl_component_library where id = p_component_id for update;
  if not found then
    perform finance.pnl__fail('PL404', 'Component not found.');
  end if;
  perform finance.pnl__check_version('component', l.row_version, p_expected_version, l.updated_at, coalesce(l.updated_by, l.created_by));
  if p_name is not null then
    v_name := finance.pnl__text(p_name, 'Component name', true, 120);
    if exists (select 1 from finance.pnl_component_library
               where kind = l.kind and id <> l.id and lower(btrim(name)) = lower(v_name)) then
      perform finance.pnl__fail('PL400', 'A component with this name already exists.', jsonb_build_object('field', 'name'));
    end if;
  end if;
  update finance.pnl_component_library
     set name = coalesce(v_name, name), is_active = coalesce(p_is_active, is_active)
   where id = l.id returning * into l;
  return finance.pnl__finish_request(p_request_id, 'update_library_component', jsonb_build_object('component', to_jsonb(l)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Contracts
-- ---------------------------------------------------------------------------

-- Adds the default structure (library rows with template_sort) to a new contract.
create or replace function finance.pnl__apply_default_structure(p_contract_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p record;
  v_parent uuid;
begin
  for p in select * from finance.pnl_component_library
           where kind = 'parent' and is_active and template_sort is not null order by template_sort
  loop
    insert into finance.pnl_contract_components (contract_id, library_component_id, parent_id, sort_order)
    values (p_contract_id, p.id, null, p.template_sort)
    returning id into v_parent;
    insert into finance.pnl_contract_components (contract_id, library_component_id, parent_id, sort_order)
    select p_contract_id, c.id, v_parent, row_number() over (order by c.template_sort) - 1
    from finance.pnl_component_library c
    where c.kind = 'child' and c.is_active and c.template_sort is not null and c.default_parent_id = p.id;
  end loop;
end;
$$;

create or replace function finance.pnl_create_contract(p_request_id uuid, p_site_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  v_start date;
  v_end date;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'create_contract');
  if v_prev is not null then return v_prev; end if;
  if not exists (select 1 from finance.pnl_sites where id = p_site_id) or not finance.pnl_can_view_site(p_site_id) then
    perform finance.pnl__fail('PL404', 'Site not found.');
  end if;
  perform finance.pnl__require(finance.pnl_can_edit_site(p_site_id));
  v_start := finance.pnl__month(p_data ->> 'start_month', 'Start month');
  v_end := finance.pnl__month(p_data ->> 'end_month', 'End month');
  perform finance.pnl__check_window(v_start, v_end);

  insert into finance.pnl_contracts (site_id, contract_no, start_month, end_month, contract_value, status, notes)
  values (p_site_id,
          finance.pnl__text(p_data ->> 'contract_no', 'Contract number', true, 60),
          v_start,
          v_end,
          finance.pnl__money(p_data -> 'contract_value', 'Contract value'),
          finance.pnl__choice(p_data ->> 'status', array['draft', 'active'], 'Status', 'active'),
          finance.pnl__text(p_data ->> 'notes', 'Notes', false, 2000))
  returning * into c;

  if coalesce((p_data ->> 'use_default_structure')::boolean, true) then
    perform finance.pnl__apply_default_structure(c.id);
  end if;
  -- Every contract starts with an empty draft estimate effective from its first month.
  insert into finance.pnl_budget_versions (contract_id, version_no, effective_from_month)
  values (c.id, 1, c.start_month);

  select * into c from finance.pnl_contracts where id = c.id;
  return finance.pnl__finish_request(p_request_id, 'create_contract', jsonb_build_object('contract', to_jsonb(c)));
end;
$$;

create or replace function finance.pnl_update_contract(p_request_id uuid, p_contract_id uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  v_start date;
  v_end date;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'update_contract');
  if v_prev is not null then return v_prev; end if;
  c := finance.pnl__contract_for_update(p_contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  perform finance.pnl__check_version('contract', c.row_version, p_expected_version, c.updated_at, coalesce(c.updated_by, c.created_by));

  v_start := case when p_data ? 'start_month' then finance.pnl__month(p_data ->> 'start_month', 'Start month') else c.start_month end;
  v_end := case when p_data ? 'end_month' then finance.pnl__month(p_data ->> 'end_month', 'End month') else c.end_month end;
  perform finance.pnl__check_window(v_start, v_end);
  -- The start month can move only before anything is recorded against the contract.
  if v_start <> c.start_month and (
       exists (select 1 from finance.pnl_monthly_figures where contract_id = c.id)
       or exists (select 1 from finance.pnl_budget_versions where contract_id = c.id and status <> 'draft')
       or exists (select 1 from finance.pnl_amortization_schedules where contract_id = c.id)) then
    perform finance.pnl__fail('PL400', 'The start month cannot change once figures, published estimates or spread costs exist.',
                              jsonb_build_object('field', 'start_month'));
  end if;
  -- The end month may not cut off saved months, estimates or spreads.
  if v_end < c.end_month and (
       exists (select 1 from finance.pnl_monthly_figures where contract_id = c.id and period_month > v_end)
       or exists (select 1 from finance.pnl_budget_versions where contract_id = c.id and effective_from_month > v_end)
       or exists (select 1 from finance.pnl_amortization_schedules where contract_id = c.id
                  and (start_month + make_interval(months => months - 1))::date > v_end)) then
    perform finance.pnl__fail('PL400', 'Saved months, estimates or spread costs fall after the new end month. Adjust them first.',
                              jsonb_build_object('field', 'end_month'));
  end if;

  update finance.pnl_contracts set
    contract_no = case when p_data ? 'contract_no' then finance.pnl__text(p_data ->> 'contract_no', 'Contract number', true, 60) else contract_no end,
    start_month = v_start,
    end_month = v_end,
    contract_value = case when p_data ? 'contract_value' then finance.pnl__money(p_data -> 'contract_value', 'Contract value') else contract_value end,
    status = case when p_data ? 'status' then finance.pnl__choice(p_data ->> 'status', array['draft', 'active', 'completed', 'terminated'], 'Status') else status end,
    notes = case when p_data ? 'notes' then finance.pnl__text(p_data ->> 'notes', 'Notes', false, 2000) else notes end
  where id = c.id
  returning * into c;
  update finance.pnl_budget_versions set effective_from_month = c.start_month
   where contract_id = c.id and status = 'draft' and effective_from_month < c.start_month;

  return finance.pnl__finish_request(p_request_id, 'update_contract', jsonb_build_object('contract', to_jsonb(c)));
end;
$$;

-- Renewal: a new contract for the same site that copies the active structure and the latest estimate as a draft.
create or replace function finance.pnl_renew_contract(p_request_id uuid, p_contract_id uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  old_c finance.pnl_contracts%rowtype;
  c finance.pnl_contracts%rowtype;
  v_src_version uuid;
  v_new_version uuid;
  v_start date;
  v_end date;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'renew_contract');
  if v_prev is not null then return v_prev; end if;
  old_c := finance.pnl__contract_for_update(p_contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(old_c.site_id));
  perform finance.pnl__check_version('contract', old_c.row_version, p_expected_version, old_c.updated_at, coalesce(old_c.updated_by, old_c.created_by));

  v_start := case when nullif(btrim(coalesce(p_data ->> 'start_month', '')), '') is null
                  then (old_c.end_month + interval '1 month')::date
                  else finance.pnl__month(p_data ->> 'start_month', 'Start month') end;
  v_end := finance.pnl__month(p_data ->> 'end_month', 'End month');
  perform finance.pnl__check_window(v_start, v_end);

  insert into finance.pnl_contracts (site_id, contract_no, start_month, end_month, contract_value, status, renewed_from_id, notes)
  values (old_c.site_id,
          finance.pnl__text(p_data ->> 'contract_no', 'Contract number', true, 60),
          v_start,
          v_end,
          case when p_data ? 'contract_value' then finance.pnl__money(p_data -> 'contract_value', 'Contract value') else old_c.contract_value end,
          'active', old_c.id,
          finance.pnl__text(p_data ->> 'notes', 'Notes', false, 2000))
  returning * into c;

  -- Copy active parents, then their active children (same library components, same order).
  insert into finance.pnl_contract_components (contract_id, library_component_id, parent_id, sort_order)
  select c.id, cc.library_component_id, null, cc.sort_order
  from finance.pnl_contract_components cc
  where cc.contract_id = old_c.id and cc.parent_id is null and cc.status = 'active';

  insert into finance.pnl_contract_components (contract_id, library_component_id, parent_id, sort_order)
  select c.id, ch.library_component_id, np.id, ch.sort_order
  from finance.pnl_contract_components ch
  join finance.pnl_contract_components op on op.id = ch.parent_id
  join finance.pnl_contract_components np on np.contract_id = c.id and np.library_component_id = op.library_component_id
  where ch.contract_id = old_c.id and ch.status = 'active' and op.status = 'active';

  -- Latest published estimate of the old contract becomes the new contract's draft v1.
  select id into v_src_version from finance.pnl_budget_versions
   where contract_id = old_c.id and status = 'published'
   order by effective_from_month desc, version_no desc limit 1;
  insert into finance.pnl_budget_versions (contract_id, version_no, effective_from_month, notes)
  values (c.id, 1, c.start_month, case when v_src_version is not null then 'Copied from the previous contract' end)
  returning id into v_new_version;
  if v_src_version is not null then
    insert into finance.pnl_budget_revenue_lines (budget_version_id, line_type, monthly_amount)
    select v_new_version, line_type, monthly_amount from finance.pnl_budget_revenue_lines where budget_version_id = v_src_version;
    insert into finance.pnl_budget_expense_lines (budget_version_id, contract_component_id, monthly_amount, remarks)
    select v_new_version, ncc.id, bel.monthly_amount, bel.remarks
    from finance.pnl_budget_expense_lines bel
    join finance.pnl_contract_components occ on occ.id = bel.contract_component_id
    join finance.pnl_contract_components ncc on ncc.contract_id = c.id and ncc.library_component_id = occ.library_component_id
    where bel.budget_version_id = v_src_version;
  end if;

  if old_c.status = 'active' then
    update finance.pnl_contracts set status = 'completed' where id = old_c.id;
  end if;

  select * into c from finance.pnl_contracts where id = c.id;
  return finance.pnl__finish_request(p_request_id, 'renew_contract', jsonb_build_object('contract', to_jsonb(c)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Contract structure (versioned by the contract's row_version)
-- ---------------------------------------------------------------------------
create or replace function finance.pnl_add_contract_component(p_request_id uuid, p_contract_id uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  v_parent finance.pnl_contract_components%rowtype;
  v_kind text;
  v_lib uuid;
  v_existing finance.pnl_contract_components%rowtype;
  cc finance.pnl_contract_components%rowtype;
  v_sort integer;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'add_contract_component');
  if v_prev is not null then return v_prev; end if;
  c := finance.pnl__contract_for_update(p_contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  perform finance.pnl__check_version('contract', c.row_version, p_expected_version, c.updated_at, coalesce(c.updated_by, c.created_by));

  if nullif(p_data ->> 'parent_id', '') is not null then
    select * into v_parent from finance.pnl_contract_components
     where id = (p_data ->> 'parent_id')::uuid and contract_id = c.id and parent_id is null and status = 'active';
    if not found then
      perform finance.pnl__fail('PL400', 'Choose an active parent component of this contract.', jsonb_build_object('field', 'parent_id'));
    end if;
    v_kind := 'child';
  else
    v_kind := 'parent';
  end if;

  if nullif(p_data ->> 'library_component_id', '') is not null then
    select id into v_lib from finance.pnl_component_library
     where id = (p_data ->> 'library_component_id')::uuid and kind = v_kind and is_active;
    if v_lib is null then
      perform finance.pnl__fail('PL400', format('Choose an active %s component from the library.', v_kind),
                                jsonb_build_object('field', 'library_component_id'));
    end if;
  else
    v_lib := finance.pnl__library_component(v_kind, p_data ->> 'name',
               case when v_kind = 'child' then v_parent.library_component_id end);
  end if;

  select coalesce(max(sort_order) + 1, 0) into v_sort from finance.pnl_contract_components
   where contract_id = c.id and parent_id is not distinct from v_parent.id;

  select * into v_existing from finance.pnl_contract_components where contract_id = c.id and library_component_id = v_lib;
  if found then
    if v_existing.status = 'active' then
      perform finance.pnl__fail('PL400', 'This component is already part of the contract.', jsonb_build_object('field', 'name'));
    end if;
    update finance.pnl_contract_components
       set status = 'active', retired_at = null, retired_by = null, parent_id = v_parent.id, sort_order = v_sort
     where id = v_existing.id returning * into cc;
  else
    insert into finance.pnl_contract_components (contract_id, library_component_id, parent_id, sort_order)
    values (c.id, v_lib, v_parent.id, v_sort) returning * into cc;
  end if;

  return finance.pnl__finish_request(p_request_id, 'add_contract_component',
    jsonb_build_object('component', to_jsonb(cc), 'contract_version', finance.pnl__bump_contract(c.id)));
end;
$$;

-- p_ordered_ids: every component of one sibling group, in the new order.
create or replace function finance.pnl_reorder_contract_components(p_request_id uuid, p_contract_id uuid, p_expected_version integer, p_ordered_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  v_parents integer;
  v_group_size integer;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'reorder_contract_components');
  if v_prev is not null then return v_prev; end if;
  c := finance.pnl__contract_for_update(p_contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  perform finance.pnl__check_version('contract', c.row_version, p_expected_version, c.updated_at, coalesce(c.updated_by, c.created_by));

  if p_ordered_ids is null or cardinality(p_ordered_ids) = 0
     or cardinality(p_ordered_ids) <> (select count(distinct x) from unnest(p_ordered_ids) x) then
    perform finance.pnl__fail('PL400', 'Send each component of the group once.');
  end if;
  select count(distinct coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)) into v_parents
  from finance.pnl_contract_components where id = any (p_ordered_ids) and contract_id = c.id;
  if v_parents <> 1 or (select count(*) from finance.pnl_contract_components where id = any (p_ordered_ids) and contract_id = c.id)
                       <> cardinality(p_ordered_ids) then
    perform finance.pnl__fail('PL400', 'Components can only be reordered within the same parent.');
  end if;
  select count(*) into v_group_size from finance.pnl_contract_components g
   where g.contract_id = c.id
     and g.parent_id is not distinct from (select parent_id from finance.pnl_contract_components where id = p_ordered_ids[1]);
  if v_group_size <> cardinality(p_ordered_ids) then
    perform finance.pnl__fail('PL400', 'Send every component of the group, including retired ones.');
  end if;

  update finance.pnl_contract_components cc set sort_order = o.ord - 1
  from unnest(p_ordered_ids) with ordinality o(id, ord)
  where cc.id = o.id and cc.sort_order <> o.ord - 1;

  return finance.pnl__finish_request(p_request_id, 'reorder_contract_components',
    jsonb_build_object('contract_version', finance.pnl__bump_contract(c.id)));
end;
$$;

-- Retire keeps all history; a retired parent retires its children. Restore brings one component back.
create or replace function finance.pnl_set_contract_component_status(
  p_request_id uuid, p_component_id uuid, p_expected_version integer, p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  cc finance.pnl_contract_components%rowtype;
  c finance.pnl_contracts%rowtype;
  v_status text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'set_contract_component_status');
  if v_prev is not null then return v_prev; end if;
  select * into cc from finance.pnl_contract_components where id = p_component_id;
  if not found then
    perform finance.pnl__fail('PL404', 'Component not found.');
  end if;
  c := finance.pnl__contract_for_update(cc.contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  perform finance.pnl__check_version('contract', c.row_version, p_expected_version, c.updated_at, coalesce(c.updated_by, c.created_by));
  v_status := finance.pnl__choice(p_status, array['active', 'retired'], 'Status');

  if v_status = 'retired' then
    update finance.pnl_contract_components set status = 'retired', retired_at = now(), retired_by = auth.uid()
     where contract_id = c.id and status = 'active' and (id = cc.id or parent_id = cc.id);
  else
    update finance.pnl_contract_components set status = 'active', retired_at = null, retired_by = null
     where id = cc.id and status = 'retired';
  end if;

  return finance.pnl__finish_request(p_request_id, 'set_contract_component_status',
    jsonb_build_object('component', (select to_jsonb(x) from finance.pnl_contract_components x where x.id = cc.id),
                       'contract_version', finance.pnl__bump_contract(c.id)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Budgets
-- ---------------------------------------------------------------------------
-- p_data: { effective_from_month?, notes?, revenue?: {sale, reimbursement, credit_note},
--           expenses?: [{component_id, monthly_amount, remarks}] }
-- Keys left out are not changed; an expense line with 0 and no remarks is removed.
-- p_expected_version: the draft's row_version, or NULL / 0 to start a new draft.
create or replace function finance.pnl_save_budget_draft(p_request_id uuid, p_contract_id uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  bv finance.pnl_budget_versions%rowtype;
  v_type text;
  e jsonb;
  v_amt numeric(18,2);
  v_comp uuid;
  v_remarks text;
  v_seen uuid[] := '{}';
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'save_budget_draft');
  if v_prev is not null then return v_prev; end if;
  c := finance.pnl__contract_for_update(p_contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    perform finance.pnl__fail('PL400', 'Nothing to save.');
  end if;

  select * into bv from finance.pnl_budget_versions where contract_id = c.id and status = 'draft' for update;
  if found then
    perform finance.pnl__check_version('budget draft', bv.row_version, p_expected_version, bv.updated_at, coalesce(bv.updated_by, bv.created_by));
  else
    if coalesce(p_expected_version, 0) <> 0 then
      perform finance.pnl__fail('PL409', 'This draft was published or discarded by someone else. Reload to see the latest version.',
                                jsonb_build_object('entity', 'budget_draft'));
    end if;
    insert into finance.pnl_budget_versions (contract_id, version_no, effective_from_month)
    values (c.id, (select coalesce(max(version_no), 0) + 1 from finance.pnl_budget_versions where contract_id = c.id),
            coalesce((select max(effective_from_month) from finance.pnl_budget_versions where contract_id = c.id and status = 'published'),
                     c.start_month))
    returning * into bv;
  end if;

  update finance.pnl_budget_versions set
    effective_from_month = case when p_data ? 'effective_from_month'
                                then finance.pnl__month(p_data ->> 'effective_from_month', 'Effective from') else effective_from_month end,
    notes = case when p_data ? 'notes' then finance.pnl__text(p_data ->> 'notes', 'Notes', false, 2000) else notes end
  where id = bv.id
  returning * into bv;

  if p_data ? 'revenue' then
    foreach v_type in array array['sale', 'reimbursement', 'credit_note'] loop
      if (p_data -> 'revenue') ? v_type then
        v_amt := finance.pnl__money(p_data -> 'revenue' -> v_type, 'Estimated ' || replace(v_type, '_', ' '));
        insert into finance.pnl_budget_revenue_lines (budget_version_id, line_type, monthly_amount)
        values (bv.id, v_type, v_amt)
        on conflict (budget_version_id, line_type) do update set monthly_amount = excluded.monthly_amount
          where finance.pnl_budget_revenue_lines.monthly_amount <> excluded.monthly_amount;
      end if;
    end loop;
  end if;

  if p_data ? 'expenses' then
    if jsonb_typeof(p_data -> 'expenses') <> 'array' then
      perform finance.pnl__fail('PL400', 'Expenses must be a list.');
    end if;
    for e in select * from jsonb_array_elements(p_data -> 'expenses') loop
      v_comp := nullif(e ->> 'component_id', '')::uuid;
      if v_comp is null or v_comp = any (v_seen) then
        perform finance.pnl__fail('PL400', 'Each component can appear once.', jsonb_build_object('field', 'expenses'));
      end if;
      v_seen := v_seen || v_comp;
      v_amt := finance.pnl__money(e -> 'monthly_amount', 'Estimate');
      v_remarks := finance.pnl__text(e ->> 'remarks', 'Remarks', false, 500);
      if v_amt = 0 and v_remarks is null then
        delete from finance.pnl_budget_expense_lines where budget_version_id = bv.id and contract_component_id = v_comp;
      else
        insert into finance.pnl_budget_expense_lines (budget_version_id, contract_component_id, monthly_amount, remarks)
        values (bv.id, v_comp, v_amt, v_remarks)
        on conflict (budget_version_id, contract_component_id) do update
          set monthly_amount = excluded.monthly_amount, remarks = excluded.remarks
          where (finance.pnl_budget_expense_lines.monthly_amount, finance.pnl_budget_expense_lines.remarks)
                is distinct from (excluded.monthly_amount, excluded.remarks);
      end if;
    end loop;
  end if;

  -- Any line change counts as a change of the draft.
  update finance.pnl_budget_versions set updated_at = now() where id = bv.id returning * into bv;
  return finance.pnl__finish_request(p_request_id, 'save_budget_draft', jsonb_build_object('version', to_jsonb(bv)));
end;
$$;

create or replace function finance.pnl_publish_budget_version(p_request_id uuid, p_version_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  bv finance.pnl_budget_versions%rowtype;
  c finance.pnl_contracts%rowtype;
  v_closed date;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'publish_budget_version');
  if v_prev is not null then return v_prev; end if;
  select * into bv from finance.pnl_budget_versions where id = p_version_id;
  if not found then
    perform finance.pnl__fail('PL404', 'Budget version not found.');
  end if;
  c := finance.pnl__contract_for_update(bv.contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  select * into bv from finance.pnl_budget_versions where id = p_version_id for update;
  perform finance.pnl__check_version('budget draft', bv.row_version, p_expected_version, bv.updated_at, coalesce(bv.updated_by, bv.created_by));
  if bv.status <> 'draft' then
    perform finance.pnl__fail('PL400', 'Only a draft can be published.');
  end if;
  if not exists (select 1 from finance.pnl_budget_versions where contract_id = c.id and status = 'published')
     and bv.effective_from_month <> c.start_month then
    perform finance.pnl__fail('PL400', 'The first estimate must start in the contract''s first month.',
                              jsonb_build_object('field', 'effective_from_month'));
  end if;
  v_closed := finance.pnl__first_closed_month(c.id, bv.effective_from_month);
  if v_closed is not null then
    perform finance.pnl__fail('PL423', format('%s is closed. A new estimate can only take effect after the last closed month.',
                                              to_char(v_closed, 'Mon YYYY')),
                              jsonb_build_object('field', 'effective_from_month'));
  end if;

  update finance.pnl_budget_versions set status = 'superseded'
   where contract_id = c.id and status = 'published' and effective_from_month = bv.effective_from_month;
  update finance.pnl_budget_versions set status = 'published', published_at = now(), published_by = auth.uid()
   where id = bv.id returning * into bv;

  return finance.pnl__finish_request(p_request_id, 'publish_budget_version', jsonb_build_object('version', to_jsonb(bv)));
end;
$$;

create or replace function finance.pnl_discard_budget_draft(p_request_id uuid, p_version_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  bv finance.pnl_budget_versions%rowtype;
  c finance.pnl_contracts%rowtype;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'discard_budget_draft');
  if v_prev is not null then return v_prev; end if;
  select * into bv from finance.pnl_budget_versions where id = p_version_id;
  if not found then
    perform finance.pnl__fail('PL404', 'Budget version not found.');
  end if;
  c := finance.pnl__contract_for_update(bv.contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  select * into bv from finance.pnl_budget_versions where id = p_version_id for update;
  perform finance.pnl__check_version('budget draft', bv.row_version, p_expected_version, bv.updated_at, coalesce(bv.updated_by, bv.created_by));
  if bv.status <> 'draft' then
    perform finance.pnl__fail('PL400', 'Only a draft can be discarded.');
  end if;
  perform finance.pnl__audit_event('discard', 'pnl_budget_versions', bv.id, c.site_id, c.id, null, to_jsonb(bv), null);
  delete from finance.pnl_budget_versions where id = bv.id;
  return finance.pnl__finish_request(p_request_id, 'discard_budget_draft', jsonb_build_object('discarded', bv.id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Amortization (spreads)
-- ---------------------------------------------------------------------------
-- p_schedule_id NULL creates; otherwise updates (p_expected_version required).
-- p_data: { component_id, description, total_amount, start_month, months, mode: fixed | remaining }
create or replace function finance.pnl_save_amortization_schedule(
  p_request_id uuid, p_contract_id uuid, p_schedule_id uuid, p_expected_version integer, p_data jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  s finance.pnl_amortization_schedules%rowtype;
  v_mode text;
  v_start date;
  v_months integer;
  v_total numeric(18,2);
  v_comp uuid;
  v_closed date;
  v_money_changed boolean := true;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'save_amortization_schedule');
  if v_prev is not null then return v_prev; end if;
  c := finance.pnl__contract_for_update(p_contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));

  if p_schedule_id is not null then
    select * into s from finance.pnl_amortization_schedules where id = p_schedule_id and contract_id = c.id for update;
    if not found then
      perform finance.pnl__fail('PL404', 'Spread cost not found.');
    end if;
    perform finance.pnl__check_version('spread cost', s.row_version, p_expected_version, s.updated_at, coalesce(s.updated_by, s.created_by));
  end if;

  v_mode := finance.pnl__choice(coalesce(p_data ->> 'mode', s.mode), array['fixed', 'remaining'], 'Mode', 'fixed');
  v_start := case when p_data ? 'start_month' or s.id is null then finance.pnl__month(p_data ->> 'start_month', 'Start month') else s.start_month end;
  v_total := case when p_data ? 'total_amount' or s.id is null then finance.pnl__money(p_data -> 'total_amount', 'Total amount') else s.total_amount end;
  v_comp := coalesce(nullif(p_data ->> 'component_id', '')::uuid, s.contract_component_id);
  if v_total <= 0 then
    perform finance.pnl__fail('PL400', 'Total amount must be more than 0.', jsonb_build_object('field', 'total_amount'));
  end if;
  if v_mode = 'remaining' then
    v_months := ((extract(year from c.end_month) - extract(year from v_start)) * 12
                 + extract(month from c.end_month) - extract(month from v_start))::integer + 1;
  else
    begin
      v_months := coalesce((p_data ->> 'months')::integer, s.months);
    exception when others then
      perform finance.pnl__fail('PL400', 'Months must be a whole number.', jsonb_build_object('field', 'months'));
    end;
  end if;
  if v_months is null or v_months < 1 or v_months > 180 then
    perform finance.pnl__fail('PL400', 'Months must be between 1 and 180.', jsonb_build_object('field', 'months'));
  end if;
  if not exists (select 1 from finance.pnl_contract_components
                 where id = v_comp and contract_id = c.id and parent_id is not null and status = 'active') then
    perform finance.pnl__fail('PL400', 'Choose an active child component of this contract.', jsonb_build_object('field', 'component_id'));
  end if;

  if s.id is not null then
    v_money_changed := (v_start, v_months, v_total, v_comp) is distinct from (s.start_month, s.months, s.total_amount, s.contract_component_id);
  end if;
  if v_money_changed then
    v_closed := finance.pnl__first_closed_month(c.id, least(v_start, coalesce(s.start_month, v_start)));
    if v_closed is not null and v_closed <= greatest((v_start + make_interval(months => v_months - 1))::date,
                                                     coalesce((s.start_month + make_interval(months => s.months - 1))::date, v_start)) then
      perform finance.pnl__fail('PL423', format('%s is closed, so spread amounts falling in it cannot change.', to_char(v_closed, 'Mon YYYY')));
    end if;
  end if;

  if s.id is null then
    insert into finance.pnl_amortization_schedules (contract_id, contract_component_id, description, total_amount, start_month, months, mode)
    values (c.id, v_comp, finance.pnl__text(p_data ->> 'description', 'Description', true, 200), v_total, v_start, v_months, v_mode)
    returning * into s;
  else
    update finance.pnl_amortization_schedules set
      contract_component_id = v_comp,
      description = case when p_data ? 'description' then finance.pnl__text(p_data ->> 'description', 'Description', true, 200) else description end,
      total_amount = v_total, start_month = v_start, months = v_months, mode = v_mode
    where id = s.id returning * into s;
  end if;
  if v_money_changed then
    perform finance.pnl__build_installments(s.id);
  end if;

  return finance.pnl__finish_request(p_request_id, 'save_amortization_schedule', jsonb_build_object('schedule', to_jsonb(s)));
end;
$$;

-- Pause / cancel from a month (earlier months keep their amounts) or resume.
create or replace function finance.pnl_set_amortization_status(
  p_request_id uuid, p_schedule_id uuid, p_expected_version integer, p_status text, p_from_month text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  s finance.pnl_amortization_schedules%rowtype;
  c finance.pnl_contracts%rowtype;
  v_status text;
  v_from date;
  v_closed date;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'set_amortization_status');
  if v_prev is not null then return v_prev; end if;
  select * into s from finance.pnl_amortization_schedules where id = p_schedule_id;
  if not found then
    perform finance.pnl__fail('PL404', 'Spread cost not found.');
  end if;
  c := finance.pnl__contract_for_update(s.contract_id);
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id));
  select * into s from finance.pnl_amortization_schedules where id = p_schedule_id for update;
  perform finance.pnl__check_version('spread cost', s.row_version, p_expected_version, s.updated_at, coalesce(s.updated_by, s.created_by));
  v_status := finance.pnl__choice(p_status, array['active', 'paused', 'cancelled'], 'Status');

  if v_status = 'active' then
    v_from := s.stopped_from_month;
  else
    v_from := finance.pnl__month(p_from_month, 'From month');
  end if;
  if v_from is not null then
    v_closed := finance.pnl__first_closed_month(c.id, least(v_from, coalesce(s.stopped_from_month, v_from)),
                                                (s.start_month + make_interval(months => s.months - 1))::date);
    if v_closed is not null then
      perform finance.pnl__fail('PL423', format('%s is closed, so this spread cannot change from that month.', to_char(v_closed, 'Mon YYYY')));
    end if;
  end if;

  update finance.pnl_amortization_schedules
     set status = v_status, stopped_from_month = case when v_status = 'active' then null else v_from end
   where id = s.id returning * into s;
  return finance.pnl__finish_request(p_request_id, 'set_amortization_status', jsonb_build_object('schedule', to_jsonb(s)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Monthly figures
-- ---------------------------------------------------------------------------
-- p_payload keys (each optional; keys left out are not changed):
--   notes text
--   sale_revenue number            (0 removes the line)
--   credit_note number             (0 removes the line)
--   reimbursements [{type, label?, amount}]   replaces the month's reimbursement list
--   expenses [{component_id, amount, remarks?}]  upserts per component; 0 with no remarks removes it
-- p_expected_version: the month's row_version when it was loaded, or NULL / 0 for a month never saved.
create or replace function finance.pnl_save_monthly_figures(
  p_request_id uuid, p_contract_id uuid, p_period_month text, p_expected_version integer, p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  v_month date;
  mf finance.pnl_monthly_figures%rowtype;
  v_type text;
  v_amt numeric(18,2);
  r jsonb;
  e jsonb;
  i integer := 0;
  v_comp uuid;
  v_remarks text;
  v_seen uuid[] := '{}';
  v_rtype text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'save_monthly_figures');
  if v_prev is not null then return v_prev; end if;
  select * into c from finance.pnl_contracts where id = p_contract_id;
  if not found or not finance.pnl_can_view_site(c.site_id) then
    perform finance.pnl__fail('PL404', 'Contract not found.');
  end if;
  perform finance.pnl__require(finance.pnl_can_edit_site(c.site_id), 'You can view this site but not enter figures.');
  v_month := finance.pnl__month(p_period_month, 'Month');
  if v_month < c.start_month or v_month > c.end_month then
    perform finance.pnl__fail('PL400', 'This month is outside the contract period.', jsonb_build_object('field', 'period_month'));
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    perform finance.pnl__fail('PL400', 'Nothing to save.');
  end if;

  -- Serialise saves of the same month, then lock its row.
  perform pg_advisory_xact_lock(hashtextextended('finance.pnl:month:' || c.id::text || ':' || v_month::text, 0));
  select * into mf from finance.pnl_monthly_figures where contract_id = c.id and period_month = v_month for update;
  if found then
    if mf.status = 'closed' then
      perform finance.pnl__fail('PL423', 'This month is closed. Ask an administrator to reopen it.');
    end if;
    perform finance.pnl__check_version('month', mf.row_version, p_expected_version, mf.saved_at, mf.saved_by);
  else
    if coalesce(p_expected_version, 0) <> 0 then
      perform finance.pnl__fail('PL409', 'This month changed since you opened it. Reload to see the latest figures.',
                                jsonb_build_object('entity', 'month'));
    end if;
    insert into finance.pnl_monthly_figures (contract_id, period_month, saved_by_name)
    values (c.id, v_month, finance.pnl_current_actor_name())
    returning * into mf;
  end if;

  -- Revenue: single sale and credit-note lines.
  foreach v_type in array array['sale', 'credit_note'] loop
    if p_payload ? (case v_type when 'sale' then 'sale_revenue' else 'credit_note' end) then
      v_amt := finance.pnl__money(p_payload -> (case v_type when 'sale' then 'sale_revenue' else 'credit_note' end),
                                  case v_type when 'sale' then 'Sale revenue' else 'Credit note / deductions' end);
      if v_amt = 0 then
        delete from finance.pnl_revenue_lines where monthly_figure_id = mf.id and line_type = v_type;
      else
        update finance.pnl_revenue_lines set amount = v_amt
         where monthly_figure_id = mf.id and line_type = v_type and amount <> v_amt;
        if not exists (select 1 from finance.pnl_revenue_lines where monthly_figure_id = mf.id and line_type = v_type) then
          insert into finance.pnl_revenue_lines (monthly_figure_id, line_type, amount) values (mf.id, v_type, v_amt);
        end if;
      end if;
    end if;
  end loop;

  -- Reimbursements: the list sent is the month's complete list.
  if p_payload ? 'reimbursements' then
    if jsonb_typeof(p_payload -> 'reimbursements') <> 'array' then
      perform finance.pnl__fail('PL400', 'Reimbursements must be a list.');
    end if;
    delete from finance.pnl_revenue_lines where monthly_figure_id = mf.id and line_type = 'reimbursement';
    for r in select * from jsonb_array_elements(p_payload -> 'reimbursements') loop
      i := i + 1;
      v_rtype := finance.pnl__choice(r ->> 'type', array['pf', 'esic', 'mw_hike', 'nh_ph', 'gratuity', 'bonus', 'arrears', 'other'],
                                     format('Reimbursement %s type', i));
      v_amt := finance.pnl__money(r -> 'amount', format('Reimbursement %s amount', i));
      insert into finance.pnl_revenue_lines (monthly_figure_id, line_type, reimbursement_type, label, amount, sort_order)
      values (mf.id, 'reimbursement', v_rtype,
              finance.pnl__text(r ->> 'label', format('Reimbursement %s description', i), v_rtype = 'other', 120),
              v_amt, i - 1);
    end loop;
  end if;

  -- Direct expenses per child component.
  if p_payload ? 'expenses' then
    if jsonb_typeof(p_payload -> 'expenses') <> 'array' then
      perform finance.pnl__fail('PL400', 'Expenses must be a list.');
    end if;
    for e in select * from jsonb_array_elements(p_payload -> 'expenses') loop
      v_comp := nullif(e ->> 'component_id', '')::uuid;
      if v_comp is null or v_comp = any (v_seen) then
        perform finance.pnl__fail('PL400', 'Each component can appear once.', jsonb_build_object('field', 'expenses'));
      end if;
      v_seen := v_seen || v_comp;
      v_amt := finance.pnl__money(e -> 'amount', 'Expense amount');
      v_remarks := finance.pnl__text(e ->> 'remarks', 'Remarks', false, 500);
      if not exists (select 1 from finance.pnl_contract_components
                     where id = v_comp and contract_id = c.id and parent_id is not null
                       and (status = 'active' or exists (select 1 from finance.pnl_expense_lines x
                                                         where x.monthly_figure_id = mf.id and x.contract_component_id = v_comp))) then
        perform finance.pnl__fail('PL400', 'One of the components is not an active child component of this contract.',
                                  jsonb_build_object('field', 'expenses', 'component_id', v_comp));
      end if;
      if v_amt = 0 and v_remarks is null then
        delete from finance.pnl_expense_lines where monthly_figure_id = mf.id and contract_component_id = v_comp;
      else
        insert into finance.pnl_expense_lines (monthly_figure_id, contract_component_id, amount, remarks)
        values (mf.id, v_comp, v_amt, v_remarks)
        on conflict (monthly_figure_id, contract_component_id) do update
          set amount = excluded.amount, remarks = excluded.remarks
          where (finance.pnl_expense_lines.amount, finance.pnl_expense_lines.remarks)
                is distinct from (excluded.amount, excluded.remarks);
      end if;
    end loop;
  end if;

  update finance.pnl_monthly_figures set
    notes = case when p_payload ? 'notes' then finance.pnl__text(p_payload ->> 'notes', 'Notes', false, 2000) else notes end,
    saved_at = now(), saved_by = auth.uid(), saved_by_name = finance.pnl_current_actor_name()
  where id = mf.id
  returning * into mf;

  return finance.pnl__finish_request(p_request_id, 'save_monthly_figures',
    jsonb_build_object('month', to_jsonb(mf), 'totals', finance.pnl_month_totals(c.id, v_month)));
end;
$$;

-- Administrators close a month (creating an empty one if needed) or reopen it with a reason.
create or replace function finance.pnl_set_month_status(
  p_request_id uuid, p_contract_id uuid, p_period_month text, p_expected_version integer, p_status text, p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  c finance.pnl_contracts%rowtype;
  mf finance.pnl_monthly_figures%rowtype;
  v_month date;
  v_status text;
  v_reason text;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'set_month_status');
  if v_prev is not null then return v_prev; end if;
  perform finance.pnl__require(finance.pnl_is_administrator(), 'Only administrators can close or reopen months.');
  c := finance.pnl__contract_for_update(p_contract_id);
  v_month := finance.pnl__month(p_period_month, 'Month');
  v_status := finance.pnl__choice(p_status, array['open', 'closed'], 'Status');
  v_reason := finance.pnl__text(p_reason, 'Reason', v_status = 'open', 500);

  perform pg_advisory_xact_lock(hashtextextended('finance.pnl:month:' || c.id::text || ':' || v_month::text, 0));
  select * into mf from finance.pnl_monthly_figures where contract_id = c.id and period_month = v_month for update;
  if found then
    perform finance.pnl__check_version('month', mf.row_version, p_expected_version, mf.saved_at, mf.saved_by);
    if mf.status = v_status then
      perform finance.pnl__fail('PL400', format('This month is already %s.', v_status));
    end if;
    update finance.pnl_monthly_figures set
      status = v_status,
      closed_at = case when v_status = 'closed' then now() end,
      closed_by = case when v_status = 'closed' then auth.uid() end,
      status_reason = v_reason
    where id = mf.id returning * into mf;
  else
    if v_status = 'open' then
      perform finance.pnl__fail('PL400', 'This month is not closed.');
    end if;
    insert into finance.pnl_monthly_figures (contract_id, period_month, status, closed_at, closed_by, status_reason, saved_by_name)
    values (c.id, v_month, 'closed', now(), auth.uid(), v_reason, finance.pnl_current_actor_name())
    returning * into mf;
  end if;

  return finance.pnl__finish_request(p_request_id, 'set_month_status', jsonb_build_object('month', to_jsonb(mf)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
create or replace function finance.pnl_update_settings(p_request_id uuid, p_expected_version integer, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev jsonb;
  st finance.pnl_settings%rowtype;
  v_target numeric;
  v_warning numeric;
begin
  v_prev := finance.pnl__begin_request(p_request_id, 'update_settings');
  if v_prev is not null then return v_prev; end if;
  perform finance.pnl__require(finance.pnl_is_administrator(), 'Only administrators can change P&L settings.');
  select * into st from finance.pnl_settings where id = 1 for update;
  perform finance.pnl__check_version('settings', st.row_version, p_expected_version, st.updated_at, st.updated_by);
  v_target := coalesce(finance.pnl__money(p_data -> 'target_margin_pct', 'Target margin'), st.target_margin_pct);
  v_warning := coalesce(finance.pnl__money(p_data -> 'warning_margin_pct', 'Warning margin'), st.warning_margin_pct);
  if not (p_data ? 'target_margin_pct') then v_target := st.target_margin_pct; end if;
  if not (p_data ? 'warning_margin_pct') then v_warning := st.warning_margin_pct; end if;
  if v_target > 100 or v_warning >= v_target then
    perform finance.pnl__fail('PL400', 'Target margin must be above the warning margin and at most 100%.',
                              jsonb_build_object('field', 'target_margin_pct'));
  end if;
  update finance.pnl_settings set target_margin_pct = v_target, warning_margin_pct = v_warning where id = 1 returning * into st;
  return finance.pnl__finish_request(p_request_id, 'update_settings', jsonb_build_object('settings', to_jsonb(st)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Default component library (names from the established P&L structure). Re-running adds nothing new.
-- ---------------------------------------------------------------------------
insert into finance.pnl_component_library (kind, name, template_sort)
values ('parent', 'Salary Cost', 0), ('parent', 'Employee Benefit', 1), ('parent', 'Facilities & Site Keep-up', 2),
       ('parent', 'Uniform/PPE''s', 3), ('parent', 'Admin & Other Misc. Expenses', 4), ('parent', 'Fire Tender & Utility Vehicle', 5)
on conflict (kind, lower(btrim(name))) do nothing;

with src(parent_name, child_name, template_sort) as (
  values
    -- default structure for a new contract
    ('Salary Cost', 'Gross Salary', 0), ('Salary Cost', 'Overtime Payment', 1), ('Salary Cost', 'Voucher Payment', 2), ('Salary Cost', 'Bonus', 3),
    ('Employee Benefit', 'PF', 0), ('Employee Benefit', 'ESIC', 1), ('Employee Benefit', 'GMC/GPA/WC', 2),
    ('Employee Benefit', 'Operational Cost', 3), ('Employee Benefit', 'Medical Reimbursement/PME', 4),
    ('Facilities & Site Keep-up', 'House Rent', 0), ('Facilities & Site Keep-up', 'Vehicle Rent', 1),
    ('Facilities & Site Keep-up', 'Housekeeping & Furnishing Items', 2), ('Facilities & Site Keep-up', 'Repair & Maint. Equipments', 3),
    ('Uniform/PPE''s', 'Uniform / PPE', 0),
    ('Admin & Other Misc. Expenses', 'Communication Expenses', 0), ('Admin & Other Misc. Expenses', 'Travelling & Conveyance Expenses', 1),
    ('Admin & Other Misc. Expenses', 'Bank Charges/ BD/BG/Labour License Expense', 2),
    ('Fire Tender & Utility Vehicle', 'Fire Tender Rent', 0), ('Fire Tender & Utility Vehicle', 'Vehicle Repair & Maintenance', 1),
    ('Fire Tender & Utility Vehicle', 'FT/Vehicle EMI', 2),
    -- library only
    ('Salary Cost', 'National / Public Holiday Payment', null), ('Salary Cost', 'Gratuity', null),
    ('Employee Benefit', 'Provident Fund (PF)', null), ('Employee Benefit', 'ESI / WC', null), ('Employee Benefit', 'Insurance / Mediclaim', null),
    ('Employee Benefit', 'Medical Expense', null), ('Employee Benefit', 'Employee welfare / benefit', null),
    ('Facilities & Site Keep-up', 'Cook Salary', null), ('Facilities & Site Keep-up', 'Housekeeping salary & material', null),
    ('Fire Tender & Utility Vehicle', 'Vehicle rent (temporary)', null), ('Fire Tender & Utility Vehicle', 'Petrol & Diesel', null),
    ('Fire Tender & Utility Vehicle', 'Purchase / repair & maint.', null), ('Fire Tender & Utility Vehicle', 'Equipment / Tools purchase', null),
    ('Admin & Other Misc. Expenses', 'Labour Licence fees', null), ('Admin & Other Misc. Expenses', 'Indirect expenses', null),
    ('Admin & Other Misc. Expenses', 'Bank charges / BG', null), ('Admin & Other Misc. Expenses', 'Business Promotion', null)
)
insert into finance.pnl_component_library (kind, name, default_parent_id, template_sort)
select 'child', s.child_name, p.id, s.template_sort
from src s join finance.pnl_component_library p on p.kind = 'parent' and lower(btrim(p.name)) = lower(s.parent_name)
on conflict (kind, lower(btrim(name))) do nothing;

select finance.pnl__apply_privileges();
