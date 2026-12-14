-- P&L: component lifecycle integrity (found by the concurrency / data-integrity audit, 2026-12-13).
--
-- 1. pnl_set_contract_component_status: restoring a parent restores the children that were retired
--    together with it. Before: retiring a parent retired its children, restoring it left them
--    retired, so the parent came back empty (children and their entry rows hidden).
-- 2. pnl_add_contract_component: re-adding a retired component restores it under its original
--    parent only. Before: it was moved to whichever parent it was re-added under, which moved its
--    saved figures, estimates and spreads to that parent in every report.
--
-- Replaces two functions only (same signatures, same grants). No table, data or policy changes.
-- Rollback: supabase/rollbacks/20261214180000_finance_pnl_component_lifecycle_down.sql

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
    -- A retired component comes back where it was: its saved figures, estimates and spreads belong
    -- to that parent, so it cannot be re-added under a different one.
    if v_existing.parent_id is distinct from v_parent.id then
      perform finance.pnl__fail('PL400',
        format('%s was used under %s. Add it there again (restore that parent first if it is retired) to keep its history together.',
               (select l.name from finance.pnl_component_library l where l.id = v_lib),
               coalesce((select l.name from finance.pnl_contract_components p
                           join finance.pnl_component_library l on l.id = p.library_component_id
                          where p.id = v_existing.parent_id), 'the top level')),
        jsonb_build_object('field', 'parent_id', 'parent_id', v_existing.parent_id));
    end if;
    update finance.pnl_contract_components
       set status = 'active', retired_at = null, retired_by = null, sort_order = v_sort
     where id = v_existing.id returning * into cc;
  else
    insert into finance.pnl_contract_components (contract_id, library_component_id, parent_id, sort_order)
    values (c.id, v_lib, v_parent.id, v_sort) returning * into cc;
  end if;

  return finance.pnl__finish_request(p_request_id, 'add_contract_component',
    jsonb_build_object('component', to_jsonb(cc), 'contract_version', finance.pnl__bump_contract(c.id)));
end;
$$;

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
    -- Restoring a parent also restores the children that were retired together with it (same
    -- retirement, same timestamp); children retired on their own before stay retired.
    if cc.parent_id is null and cc.status = 'retired' and cc.retired_at is not null then
      update finance.pnl_contract_components set status = 'active', retired_at = null, retired_by = null
       where contract_id = c.id and parent_id = cc.id and status = 'retired' and retired_at = cc.retired_at;
    end if;
  end if;

  return finance.pnl__finish_request(p_request_id, 'set_contract_component_status',
    jsonb_build_object('component', (select to_jsonb(x) from finance.pnl_contract_components x where x.id = cc.id),
                       'contract_version', finance.pnl__bump_contract(c.id)));
end;
$$;

select finance.pnl__apply_privileges();
