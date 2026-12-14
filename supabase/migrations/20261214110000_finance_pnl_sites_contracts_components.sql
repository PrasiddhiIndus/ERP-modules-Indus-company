-- =============================================================================
-- P&L module — 2/7 sites, site access, component library, contracts, contract components
--
-- Creates only finance.pnl_* objects; no Site Ledger object is changed. Requires 20261214100000_finance_pnl_foundation.sql.
-- Idempotent. Rollback: supabase/rollbacks/20261214110000_finance_pnl_sites_contracts_components_down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Sites: a customer site, stable across its contracts. Never hard-deleted.
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_sites (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$'),
  name text not null check (length(btrim(name)) between 1 and 200),
  client_name text check (client_name is null or length(client_name) <= 200),
  site_type text not null default 'regular' check (site_type in ('fire', 'safety', 'shutdown', 'regular')),
  location text check (location is null or length(location) <= 200),
  status text not null default 'active' check (status in ('active', 'on_hold', 'closed')),
  is_active boolean not null default true,
  remarks text check (remarks is null or length(remarks) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1
);
create unique index if not exists pnl_sites_code_key on finance.pnl_sites (lower(code));
create index if not exists pnl_sites_name_idx on finance.pnl_sites (lower(name));
create index if not exists pnl_sites_type_idx on finance.pnl_sites (site_type);

comment on table finance.pnl_sites is 'P&L sites. Deactivate instead of deleting; history stays linked.';

-- ---------------------------------------------------------------------------
-- Per-site access
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_site_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  site_id uuid not null references finance.pnl_sites(id) on delete restrict,
  access_level text not null default 'view' check (access_level in ('view', 'edit')),
  granted_by uuid,
  granted_at timestamptz not null default now(),
  unique (user_id, site_id)
);
create index if not exists pnl_site_access_user_idx on finance.pnl_site_access (user_id);
create index if not exists pnl_site_access_site_idx on finance.pnl_site_access (site_id);

-- ---------------------------------------------------------------------------
-- Site level access helpers
-- ---------------------------------------------------------------------------
create or replace function finance.pnl_can_view_site(p_site_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select finance.pnl_is_administrator()
    or (
      finance.pnl_has_module_access()
      and (
        exists (select 1 from finance.pnl_access_grants g
                where g.user_id = auth.uid() and g.scope in ('all_sites_view', 'all_sites_edit'))
        or exists (select 1 from finance.pnl_site_access a
                   where a.user_id = auth.uid() and a.site_id = p_site_id)
      )
      and (
        finance.pnl_site_type_scope() is null
        or exists (select 1 from finance.pnl_sites s
                   where s.id = p_site_id and s.site_type = any (finance.pnl_site_type_scope()))
      )
    )
$$;

create or replace function finance.pnl_can_edit_site(p_site_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select finance.pnl_is_administrator()
    or (
      finance.pnl_has_module_access()
      and (
        exists (select 1 from finance.pnl_access_grants g
                where g.user_id = auth.uid() and g.scope = 'all_sites_edit')
        or exists (select 1 from finance.pnl_site_access a
                   where a.user_id = auth.uid() and a.site_id = p_site_id and a.access_level = 'edit')
      )
      and (
        finance.pnl_site_type_scope() is null
        or exists (select 1 from finance.pnl_sites s
                   where s.id = p_site_id and s.site_type = any (finance.pnl_site_type_scope()))
      )
    )
$$;

-- True when the caller may edit at least one site (or create sites: all_sites_edit / administrator).
create or replace function finance.pnl_can_create_sites()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select finance.pnl_is_administrator()
    or (finance.pnl_has_module_access()
        and exists (select 1 from finance.pnl_access_grants g where g.user_id = auth.uid() and g.scope = 'all_sites_edit'))
$$;

-- ---------------------------------------------------------------------------
-- Reusable component library (global)
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_component_library (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('parent', 'child')),
  name text not null check (length(btrim(name)) between 1 and 120),
  default_parent_id uuid references finance.pnl_component_library(id),
  template_sort integer check (template_sort is null or template_sort >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1,
  constraint pnl_component_library_parent_only_for_child check (kind = 'child' or default_parent_id is null)
);
create unique index if not exists pnl_component_library_name_key on finance.pnl_component_library (kind, lower(btrim(name)));

comment on table finance.pnl_component_library is
  'Reusable parent and child components shared by all sites. Renaming here renames the component everywhere.';
comment on column finance.pnl_component_library.template_sort is
  'Position in the default structure given to a new contract (NULL = not part of the default structure).';

-- ---------------------------------------------------------------------------
-- Contracts: one contract period of a site. A renewal is a new row.
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_contracts (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references finance.pnl_sites(id) on delete restrict,
  contract_no text not null check (length(btrim(contract_no)) between 1 and 60),
  start_month date not null,
  end_month date not null,
  contract_value numeric(18,2) not null default 0 check (contract_value >= 0),
  status text not null default 'active' check (status in ('draft', 'active', 'completed', 'terminated')),
  renewed_from_id uuid references finance.pnl_contracts(id),
  notes text check (notes is null or length(notes) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1,
  constraint pnl_contracts_start_is_month check (start_month = date_trunc('month', start_month)::date),
  constraint pnl_contracts_end_is_month check (end_month = date_trunc('month', end_month)::date),
  constraint pnl_contracts_window check (end_month >= start_month and end_month < (start_month + interval '15 years'))
);
create unique index if not exists pnl_contracts_site_no_key on finance.pnl_contracts (site_id, lower(btrim(contract_no)));
create index if not exists pnl_contracts_site_idx on finance.pnl_contracts (site_id, start_month);

comment on table finance.pnl_contracts is
  'Contract periods of a site. Structure, budgets, spreads and monthly figures belong to a contract.';

-- Two live (non-terminated) contracts of the same site may not overlap.
create or replace function finance.pnl__contracts_no_overlap()
returns trigger
language plpgsql
as $$
begin
  if new.status <> 'terminated' and exists (
    select 1 from finance.pnl_contracts c
    where c.site_id = new.site_id
      and c.id <> new.id
      and c.status <> 'terminated'
      and daterange(c.start_month, (c.end_month + interval '1 month')::date)
          && daterange(new.start_month, (new.end_month + interval '1 month')::date)
  ) then
    raise exception using errcode = 'PL400',
      message = 'This contract overlaps another contract of the same site.',
      detail = jsonb_build_object('field', 'start_month')::text;
  end if;
  return new;
end;
$$;

drop trigger if exists pnl_contracts_no_overlap on finance.pnl_contracts;
create trigger pnl_contracts_no_overlap before insert or update of site_id, start_month, end_month, status
  on finance.pnl_contracts for each row execute function finance.pnl__contracts_no_overlap();

drop trigger if exists pnl_contracts_touch on finance.pnl_contracts;
create trigger pnl_contracts_touch before update on finance.pnl_contracts
  for each row execute function finance.pnl__touch();

drop trigger if exists pnl_sites_touch on finance.pnl_sites;
create trigger pnl_sites_touch before update on finance.pnl_sites
  for each row execute function finance.pnl__touch();

drop trigger if exists pnl_component_library_touch on finance.pnl_component_library;
create trigger pnl_component_library_touch before update on finance.pnl_component_library
  for each row execute function finance.pnl__touch();

create or replace function finance.pnl_can_view_contract(p_contract_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (select 1 from finance.pnl_contracts c where c.id = p_contract_id and finance.pnl_can_view_site(c.site_id))
$$;

create or replace function finance.pnl_can_edit_contract(p_contract_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (select 1 from finance.pnl_contracts c where c.id = p_contract_id and finance.pnl_can_edit_site(c.site_id))
$$;

-- ---------------------------------------------------------------------------
-- Contract components: the site's parent → child hierarchy for one contract
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_contract_components (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references finance.pnl_contracts(id) on delete restrict,
  library_component_id uuid not null references finance.pnl_component_library(id),
  parent_id uuid references finance.pnl_contract_components(id),
  sort_order integer not null default 0 check (sort_order >= 0),
  status text not null default 'active' check (status in ('active', 'retired')),
  retired_at timestamptz,
  retired_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1,
  unique (contract_id, library_component_id),
  constraint pnl_contract_components_retired_fields check ((status = 'retired') = (retired_at is not null))
);
create index if not exists pnl_contract_components_contract_idx on finance.pnl_contract_components (contract_id, parent_id, sort_order);

comment on table finance.pnl_contract_components is
  'Component hierarchy of a contract. Parents have parent_id NULL; amounts are entered on children. Retire instead of delete.';

-- Hierarchy integrity: parents are library parents at the top level; children sit under an active parent of the same contract.
create or replace function finance.pnl__contract_components_check()
returns trigger
language plpgsql
as $$
declare
  v_kind text;
  p record;
begin
  select kind into v_kind from finance.pnl_component_library where id = new.library_component_id;
  if new.parent_id is null then
    if v_kind <> 'parent' then
      raise exception using errcode = 'PL400', message = 'Only parent components can be at the top level.';
    end if;
  else
    if v_kind <> 'child' then
      raise exception using errcode = 'PL400', message = 'Only child components can be placed under a parent.';
    end if;
    select * into p from finance.pnl_contract_components where id = new.parent_id;
    if not found or p.contract_id <> new.contract_id or p.parent_id is not null then
      raise exception using errcode = 'PL400', message = 'The parent must be a top-level component of the same contract.';
    end if;
    if new.status = 'active' and p.status <> 'active' then
      raise exception using errcode = 'PL400', message = 'Restore the parent component first.';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.contract_id <> old.contract_id then
    raise exception using errcode = 'PL400', message = 'A component cannot move to another contract.';
  end if;
  return new;
end;
$$;

drop trigger if exists pnl_contract_components_check on finance.pnl_contract_components;
create trigger pnl_contract_components_check before insert or update on finance.pnl_contract_components
  for each row execute function finance.pnl__contract_components_check();

drop trigger if exists pnl_contract_components_touch on finance.pnl_contract_components;
create trigger pnl_contract_components_touch before update on finance.pnl_contract_components
  for each row execute function finance.pnl__touch();

-- ---------------------------------------------------------------------------
-- Generic audit trigger: one audit_log row per changed row, with site / contract / month resolved
-- ---------------------------------------------------------------------------
create or replace function finance.pnl__audit_row()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(coalesce(new, old));
  v_before jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_after jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_site uuid;
  v_contract uuid;
  v_month date;
begin
  if tg_op = 'UPDATE' and v_before - array['updated_at', 'updated_by', 'row_version']
                        = v_after - array['updated_at', 'updated_by', 'row_version'] then
    return null; -- nothing but bookkeeping changed
  end if;

  if tg_table_name = 'pnl_sites' then
    v_site := (v_row ->> 'id')::uuid;
  elsif v_row ? 'site_id' then
    v_site := (v_row ->> 'site_id')::uuid;
  end if;

  if tg_table_name = 'pnl_contracts' then
    v_contract := (v_row ->> 'id')::uuid;
  elsif v_row ? 'contract_id' then
    v_contract := (v_row ->> 'contract_id')::uuid;
  elsif v_row ? 'budget_version_id' then
    select bv.contract_id into v_contract from finance.pnl_budget_versions bv where bv.id = (v_row ->> 'budget_version_id')::uuid;
  elsif v_row ? 'monthly_figure_id' then
    select mf.contract_id, mf.period_month into v_contract, v_month
    from finance.pnl_monthly_figures mf where mf.id = (v_row ->> 'monthly_figure_id')::uuid;
  end if;

  if v_row ? 'period_month' then
    v_month := (v_row ->> 'period_month')::date;
  end if;

  if v_site is null and v_contract is not null then
    select c.site_id into v_site from finance.pnl_contracts c where c.id = v_contract;
  end if;

  insert into finance.pnl_audit_log
    (actor_id, actor_name, action, entity, entity_id, site_id, contract_id, period_month, before_data, after_data, request_id)
  values
    (auth.uid(), finance.pnl_current_actor_name(), lower(tg_op), tg_table_name,
     case when tg_table_name = 'pnl_settings' then null else coalesce((v_row ->> 'id')::uuid, (v_row ->> 'user_id')::uuid) end,
     v_site, v_contract, v_month,
     v_before, v_after, nullif(current_setting('pnl.request_id', true), '')::uuid);
  return null;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['pnl_settings', 'pnl_access_grants', 'pnl_sites', 'pnl_site_access', 'pnl_component_library', 'pnl_contracts', 'pnl_contract_components']
  loop
    execute format('drop trigger if exists %I on finance.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on finance.%I
                    for each row execute function finance.pnl__audit_row()', t || '_audit', t);
  end loop;
end;
$$;

select finance.pnl__apply_privileges();
