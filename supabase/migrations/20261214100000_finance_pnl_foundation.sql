-- =============================================================================
-- P&L module — 1/7 schema foundation
--
-- Creates, inside the existing `finance` schema, the pnl_ objects every other P&L file uses:
-- privilege handling, module-level access helpers, settings, the immutable audit log, the idempotency
-- log, the client error log and shared trigger / validation helpers.
--
-- Independence: this module never reads, writes or references any Site Ledger object in `finance`
-- (only finance.pnl_* objects, all created by these files). Shared ERP objects are only *called*, never changed:
--   public.profiles, public.normalize_erp_role(text), public.normalize_erp_module_key(text),
--   public.jsonb_text_array(jsonb), auth.uid().
--
-- Order: 100000 foundation · 110000 sites/contracts/components · 120000 budgets/amortization
--        130000 monthly figures · 140000 write RPCs · 150000 reporting · 160000 RLS
-- Idempotent. Rollback: supabase/rollbacks/20261214100000_finance_pnl_foundation_down.sql
-- Runbook: supabase/manual/finance_pnl_runbook.md
-- =============================================================================

-- No new schema: every object lives in the existing `finance` schema with the `pnl_` prefix.
-- Callable functions are named finance.pnl_*; internal helpers finance.pnl__* (not callable by users).
-- finance has default privileges granting ALL on new tables to authenticated, so every file ends with
-- finance.pnl__apply_privileges(), which (for pnl_ objects only) revokes those writes, enables RLS and
-- grants SELECT / EXECUTE as intended. It never touches any other finance object.

-- ---------------------------------------------------------------------------
-- Error codes raised by this module (SQLSTATE):
--   PL400 invalid input · PL403 not allowed · PL404 not found · PL409 changed by someone else
--   PL423 month is closed
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Settings (single row)
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_settings (
  id smallint primary key default 1 check (id = 1),
  target_margin_pct numeric(6,3) not null default 12,
  warning_margin_pct numeric(6,3) not null default 8,
  currency_code char(3) not null default 'INR',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1,
  constraint pnl_settings_margin_order check (
    warning_margin_pct >= 0 and target_margin_pct > warning_margin_pct and target_margin_pct <= 100
  )
);
insert into finance.pnl_settings (id) values (1) on conflict (id) do nothing;

comment on table finance.pnl_settings is 'P&L settings: margin target / warning thresholds. One row.';

-- ---------------------------------------------------------------------------
-- Module-wide grants (not tied to one site)
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_access_grants (
  user_id uuid primary key,
  scope text not null check (scope in ('all_sites_view', 'all_sites_edit', 'administer')),
  note text check (note is null or length(note) <= 500),
  granted_by uuid,
  granted_at timestamptz not null default now()
);

comment on table finance.pnl_access_grants is
  'Module-wide P&L grants: all_sites_view, all_sites_edit, or administer (same rights as Super Admin inside P&L).';

-- ---------------------------------------------------------------------------
-- Access helpers (module level; site level helpers are in 110000)
-- ---------------------------------------------------------------------------

-- Super Admin, Super Admin Pro, Admin (incl. HOD), or an `administer` grant.
create or replace function finance.pnl_is_administrator()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null and (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and public.normalize_erp_role(p.role) in ('super_admin', 'super_admin_pro', 'admin')
    )
    or exists (
      select 1 from finance.pnl_access_grants g
      where g.user_id = auth.uid() and g.scope = 'administer'
    )
  )
$$;

comment on function finance.pnl_is_administrator() is
  'True for Super Admin, Super Admin Pro, Admin, or a P&L administer grant. No fallback for users without a profile.';

-- P&L page access: administrator, the finance.pnl page key (or a finance.pnl.* scope key),
-- the whole Finance module, or any module-wide grant. Site visibility is decided separately.
create or replace function finance.pnl_has_module_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null and (
    finance.pnl_is_administrator()
    or exists (select 1 from finance.pnl_access_grants g where g.user_id = auth.uid())
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and (
          exists (
            select 1
            from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules')) s(v)
            where lower(btrim(s.v)) = 'finance.pnl' or lower(btrim(s.v)) like 'finance.pnl.%'
          )
          or exists (
            select 1
            from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_modules')) m(v)
            where public.normalize_erp_module_key(m.v) = 'finance'
          )
        )
    )
  )
$$;

-- Site types the caller is limited to (finance.pnl.fire / .safety keys), or NULL for no limit.
create or replace function finance.pnl_site_type_scope()
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select case
    when finance.pnl_is_administrator() then null
    else (
      select nullif(array_agg(distinct x.t order by x.t), '{}')
      from public.profiles p
      cross join lateral jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules')) s(v)
      cross join lateral (
        select case lower(btrim(s.v))
          when 'finance.pnl.fire' then 'fire'
          when 'finance.pnl.safety' then 'safety'
        end as t
      ) x
      where p.id = auth.uid() and x.t is not null
    )
  end
$$;

-- Display name of the caller for audit rows.
create or replace function finance.pnl_current_actor_name()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select coalesce(
    nullif(btrim(to_jsonb(p) ->> 'full_name'), ''),
    nullif(btrim(to_jsonb(p) ->> 'username'), ''),
    nullif(btrim(to_jsonb(p) ->> 'email'), ''),
    p.id::text
  )
  from public.profiles p where p.id = auth.uid()
$$;

-- ---------------------------------------------------------------------------
-- Error helper
-- ---------------------------------------------------------------------------
create or replace function finance.pnl__fail(p_code text, p_message text, p_detail jsonb default null)
returns void
language plpgsql
as $$
begin
  raise exception using errcode = p_code, message = p_message, detail = coalesce(p_detail::text, '');
end;
$$;

-- Money from JSON: numeric, at most 2 decimals, >= 0 unless p_allow_negative. Raises PL400 with the field name.
create or replace function finance.pnl__money(p_value jsonb, p_field text, p_allow_negative boolean default false)
returns numeric(18,2)
language plpgsql
immutable
as $$
declare
  v numeric;
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return 0;
  end if;
  begin
    v := (p_value #>> '{}')::numeric;
  exception when others then
    perform finance.pnl__fail('PL400', format('%s must be a number.', p_field), jsonb_build_object('field', p_field));
  end;
  if v <> round(v, 2) then
    perform finance.pnl__fail('PL400', format('%s can have at most 2 decimals.', p_field), jsonb_build_object('field', p_field));
  end if;
  if v < 0 and not p_allow_negative then
    perform finance.pnl__fail('PL400', format('%s must be 0 or more.', p_field), jsonb_build_object('field', p_field));
  end if;
  if abs(v) >= 1e16 then
    perform finance.pnl__fail('PL400', format('%s is too large.', p_field), jsonb_build_object('field', p_field));
  end if;
  return v;
end;
$$;

-- First day of a month from 'YYYY-MM' or 'YYYY-MM-DD'. Raises PL400 otherwise.
create or replace function finance.pnl__month(p_value text, p_field text)
returns date
language plpgsql
immutable
as $$
declare
  d date;
begin
  if p_value is null or btrim(p_value) = '' then
    perform finance.pnl__fail('PL400', format('%s is required.', p_field), jsonb_build_object('field', p_field));
  end if;
  begin
    if p_value ~ '^\d{4}-\d{2}$' then
      d := to_date(p_value || '-01', 'YYYY-MM-DD');
    else
      d := p_value::date;
    end if;
  exception when others then
    perform finance.pnl__fail('PL400', format('%s is not a valid month.', p_field), jsonb_build_object('field', p_field));
  end;
  if d <> date_trunc('month', d)::date then
    perform finance.pnl__fail('PL400', format('%s must be the first day of a month.', p_field), jsonb_build_object('field', p_field));
  end if;
  if d < date '2000-01-01' or d > date '2099-12-01' then
    perform finance.pnl__fail('PL400', format('%s is out of range.', p_field), jsonb_build_object('field', p_field));
  end if;
  return d;
end;
$$;

-- ---------------------------------------------------------------------------
-- Row bookkeeping: updated_at / updated_by / row_version on every UPDATE
-- ---------------------------------------------------------------------------
create or replace function finance.pnl__touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  new.row_version := old.row_version + 1;
  return new;
end;
$$;

drop trigger if exists pnl_settings_touch on finance.pnl_settings;
create trigger pnl_settings_touch before update on finance.pnl_settings
  for each row execute function finance.pnl__touch();

-- ---------------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_audit_log (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_id uuid,
  actor_name text,
  action text not null check (length(action) between 1 and 40),
  entity text not null,
  entity_id uuid,
  site_id uuid,
  contract_id uuid,
  period_month date,
  before_data jsonb,
  after_data jsonb,
  request_id uuid,
  note text
);

create index if not exists pnl_audit_log_site_time_idx on finance.pnl_audit_log (site_id, occurred_at desc);
create index if not exists pnl_audit_log_entity_idx on finance.pnl_audit_log (entity, entity_id);
create index if not exists pnl_audit_log_contract_month_idx on finance.pnl_audit_log (contract_id, period_month);

comment on table finance.pnl_audit_log is
  'Immutable history of every P&L change. Written only by triggers and RPCs; UPDATE and DELETE are blocked.';

create or replace function finance.pnl__audit_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception using errcode = 'PL403', message = 'Audit history cannot be changed or deleted.';
end;
$$;

drop trigger if exists pnl_audit_log_immutable on finance.pnl_audit_log;
create trigger pnl_audit_log_immutable before update or delete on finance.pnl_audit_log
  for each row execute function finance.pnl__audit_immutable();

drop trigger if exists pnl_audit_log_no_truncate on finance.pnl_audit_log;
create trigger pnl_audit_log_no_truncate before truncate on finance.pnl_audit_log
  for each statement execute function finance.pnl__audit_immutable();

-- Business events written by RPCs (publish, close month, …).
create or replace function finance.pnl__audit_event(
  p_action text, p_entity text, p_entity_id uuid, p_site_id uuid, p_contract_id uuid,
  p_period_month date, p_before jsonb, p_after jsonb, p_note text default null
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into finance.pnl_audit_log
    (actor_id, actor_name, action, entity, entity_id, site_id, contract_id, period_month, before_data, after_data, request_id, note)
  values
    (auth.uid(), finance.pnl_current_actor_name(), p_action, p_entity, p_entity_id, p_site_id, p_contract_id,
     p_period_month, p_before, p_after, nullif(current_setting('pnl.request_id', true), '')::uuid, p_note)
$$;

-- ---------------------------------------------------------------------------
-- Idempotency log: a retried request returns the first result and writes nothing
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_request_log (
  request_id uuid primary key,
  user_id uuid not null,
  operation text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists pnl_request_log_created_idx on finance.pnl_request_log (created_at);

comment on table finance.pnl_request_log is
  'Results of write RPCs by request id, so a retried request is answered without writing twice. Rows older than 30 days may be purged.';

-- Starts a write: serialises on the request id, returns the stored result when the request already ran.
create or replace function finance.pnl__begin_request(p_request_id uuid, p_operation text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r finance.pnl_request_log%rowtype;
begin
  if auth.uid() is null then
    perform finance.pnl__fail('PL403', 'Sign in to continue.');
  end if;
  if p_request_id is null then
    perform finance.pnl__fail('PL400', 'A request id is required.', jsonb_build_object('field', 'request_id'));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('finance.pnl:' || p_request_id::text, 0));
  perform set_config('pnl.request_id', p_request_id::text, true);
  select * into r from finance.pnl_request_log where request_id = p_request_id;
  if found then
    if r.user_id <> auth.uid() or r.operation <> p_operation then
      perform finance.pnl__fail('PL400', 'This request id was already used for a different change.');
    end if;
    return r.result || jsonb_build_object('replayed', true);
  end if;
  return null;
end;
$$;

create or replace function finance.pnl__finish_request(p_request_id uuid, p_operation text, p_result jsonb)
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into finance.pnl_request_log (request_id, user_id, operation, result)
  values (p_request_id, auth.uid(), p_operation, p_result);
  select p_result || jsonb_build_object('replayed', false);
$$;

-- ---------------------------------------------------------------------------
-- Client error log (failed saves, unexpected calculation errors)
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_client_errors (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  user_id uuid,
  operation text not null check (length(operation) between 1 and 80),
  error_code text not null check (length(error_code) between 1 and 40),
  message text check (message is null or length(message) <= 1000),
  request_id uuid,
  context jsonb check (context is null or pg_column_size(context) <= 8000)
);
create index if not exists pnl_client_errors_time_idx on finance.pnl_client_errors (occurred_at desc);

comment on table finance.pnl_client_errors is
  'Failed P&L saves and unexpected calculation errors reported by the browser. No amounts or credentials are stored.';

create or replace function finance.pnl_log_client_error(
  p_operation text, p_error_code text, p_message text default null, p_request_id uuid default null, p_context jsonb default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not finance.pnl_has_module_access() then
    return; -- silently ignore callers without access (no information leak, no error loop)
  end if;
  insert into finance.pnl_client_errors (user_id, operation, error_code, message, request_id, context)
  values (auth.uid(), left(coalesce(p_operation, 'unknown'), 80), left(coalesce(p_error_code, 'unknown'), 40),
          left(p_message, 1000), p_request_id,
          case when p_context is null or pg_column_size(p_context) > 8000 then null else p_context end);
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: helpers used by RLS policies are callable by authenticated users;
-- internal helpers (prefixed _) are not.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Privileges for pnl_ objects only (re-run at the end of every P&L migration)
--   tables / views : no writes for anon / authenticated (writes go through the RPCs), SELECT for
--                    authenticated under RLS (no policy = no rows until 20261214160000), RLS enabled
--   functions      : finance.pnl_*  -> EXECUTE for authenticated
--                    finance.pnl__* -> internal, no EXECUTE for anon / authenticated
-- ---------------------------------------------------------------------------
create or replace function finance.pnl__apply_privileges()
returns void
language plpgsql
set search_path = public, pg_temp
as $$
declare
  r record;
begin
  for r in
    select c.relname, c.relkind
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'finance' and c.relname like 'pnl\_%' and c.relkind in ('r', 'p', 'v')
  loop
    execute format('revoke all on table finance.%I from public, anon, authenticated', r.relname);
    execute format('grant select on table finance.%I to authenticated', r.relname);
    execute format('grant all on table finance.%I to service_role', r.relname);
    if r.relkind in ('r', 'p') then
      execute format('alter table finance.%I enable row level security', r.relname);
    end if;
  end loop;

  for r in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'finance' and c.relname like 'pnl\_%' and c.relkind = 'S'
  loop
    execute format('revoke all on sequence finance.%I from public, anon, authenticated', r.relname);
    execute format('grant all on sequence finance.%I to service_role', r.relname);
  end loop;

  for r in
    select p.oid::regprocedure::text as sig, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'finance' and p.proname like 'pnl\_%'
  loop
    execute format('revoke execute on function %s from public, anon', r.sig);
    if r.proname like 'pnl\_\_%' then
      execute format('revoke execute on function %s from authenticated', r.sig);
    else
      execute format('grant execute on function %s to authenticated', r.sig);
    end if;
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end;
$$;

select finance.pnl__apply_privileges();
