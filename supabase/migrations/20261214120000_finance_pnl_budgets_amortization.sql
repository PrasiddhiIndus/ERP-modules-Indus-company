-- =============================================================================
-- P&L module — 3/7 budget versions and amortization
--
-- Budget rules (approved 2026-12-12):
--   * Estimates are MONTHLY amounts (same as Site Ledger).
--   * A contract can have several published versions; each month uses the latest published
--     version whose effective_from_month is on or before that month. The first published
--     version must start at the contract's first month, so every month has an estimate.
--   * Published versions are read-only; changes are made by publishing a new version.
-- Amortization rules (approved 2026-12-12):
--   * total ÷ months, rounded half-up to 2 decimals for every month except the last, which
--     takes the remainder, so installments always sum exactly to the total.
--   * `remaining` mode runs from the start month to the contract's last month.
--   * Pausing / cancelling takes effect from a chosen month; earlier months keep their amounts.
--
-- Creates only finance.pnl_* objects; no Site Ledger object is changed. Requires 100000 and 110000.
-- Idempotent. Rollback: supabase/rollbacks/20261214120000_finance_pnl_budgets_amortization_down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Budget versions
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_budget_versions (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references finance.pnl_contracts(id) on delete restrict,
  version_no integer not null check (version_no >= 1),
  status text not null default 'draft' check (status in ('draft', 'published', 'superseded')),
  effective_from_month date not null check (effective_from_month = date_trunc('month', effective_from_month)::date),
  estimated_revenue_note text check (estimated_revenue_note is null or length(estimated_revenue_note) <= 500),
  notes text check (notes is null or length(notes) <= 2000),
  published_at timestamptz,
  published_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1,
  unique (contract_id, version_no),
  constraint pnl_budget_versions_published_fields check ((status = 'draft') = (published_at is null))
);
-- One draft per contract; one published version per effective month.
create unique index if not exists pnl_budget_versions_one_draft on finance.pnl_budget_versions (contract_id) where status = 'draft';
create unique index if not exists pnl_budget_versions_one_per_month on finance.pnl_budget_versions (contract_id, effective_from_month)
  where status = 'published';
create index if not exists pnl_budget_versions_contract_idx on finance.pnl_budget_versions (contract_id, status, effective_from_month);

comment on table finance.pnl_budget_versions is
  'Estimate versions of a contract. Each month uses the latest published version effective on or before it.';

create table if not exists finance.pnl_budget_revenue_lines (
  id uuid primary key default gen_random_uuid(),
  budget_version_id uuid not null references finance.pnl_budget_versions(id) on delete cascade,
  line_type text not null check (line_type in ('sale', 'reimbursement', 'credit_note')),
  monthly_amount numeric(18,2) not null default 0 check (monthly_amount >= 0),
  unique (budget_version_id, line_type)
);

create table if not exists finance.pnl_budget_expense_lines (
  id uuid primary key default gen_random_uuid(),
  budget_version_id uuid not null references finance.pnl_budget_versions(id) on delete cascade,
  contract_component_id uuid not null references finance.pnl_contract_components(id),
  monthly_amount numeric(18,2) not null default 0 check (monthly_amount >= 0),
  remarks text check (remarks is null or length(remarks) <= 500),
  unique (budget_version_id, contract_component_id)
);
create index if not exists pnl_budget_expense_lines_component_idx on finance.pnl_budget_expense_lines (contract_component_id);

-- Version must lie inside the contract window.
create or replace function finance.pnl__budget_versions_check()
returns trigger
language plpgsql
as $$
declare
  c finance.pnl_contracts%rowtype;
begin
  select * into c from finance.pnl_contracts where id = new.contract_id;
  if new.effective_from_month < c.start_month or new.effective_from_month > c.end_month then
    raise exception using errcode = 'PL400', message = 'The version must take effect within the contract period.',
      detail = jsonb_build_object('field', 'effective_from_month')::text;
  end if;
  if tg_op = 'UPDATE' then
    if old.status <> 'draft' and (
         new.contract_id <> old.contract_id or new.version_no <> old.version_no
         or new.effective_from_month <> old.effective_from_month
         or new.notes is distinct from old.notes
         or not (old.status = 'published' and new.status in ('published', 'superseded')))
    then
      raise exception using errcode = 'PL400', message = 'A published budget version cannot be changed. Publish a new version instead.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists pnl_budget_versions_check on finance.pnl_budget_versions;
create trigger pnl_budget_versions_check before insert or update on finance.pnl_budget_versions
  for each row execute function finance.pnl__budget_versions_check();

drop trigger if exists pnl_budget_versions_touch on finance.pnl_budget_versions;
create trigger pnl_budget_versions_touch before update on finance.pnl_budget_versions
  for each row execute function finance.pnl__touch();

create or replace function finance.pnl__budget_versions_no_delete()
returns trigger
language plpgsql
as $$
begin
  if old.status <> 'draft' then
    raise exception using errcode = 'PL400', message = 'A published budget version cannot be deleted.';
  end if;
  return old;
end;
$$;

drop trigger if exists pnl_budget_versions_no_delete on finance.pnl_budget_versions;
create trigger pnl_budget_versions_no_delete before delete on finance.pnl_budget_versions
  for each row execute function finance.pnl__budget_versions_no_delete();

-- Lines may change only while their version is a draft; expense lines must point at a child of the same contract.
create or replace function finance.pnl__budget_lines_check()
returns trigger
language plpgsql
as $$
declare
  v_version_id uuid := coalesce(new.budget_version_id, old.budget_version_id);
  v finance.pnl_budget_versions%rowtype;
  cc finance.pnl_contract_components%rowtype;
begin
  select * into v from finance.pnl_budget_versions where id = v_version_id;
  if found and v.status <> 'draft' then
    raise exception using errcode = 'PL400', message = 'A published budget version cannot be changed. Publish a new version instead.';
  end if;
  if tg_op <> 'DELETE' and tg_table_name = 'pnl_budget_expense_lines' then
    select * into cc from finance.pnl_contract_components where id = new.contract_component_id;
    if cc.contract_id <> v.contract_id or cc.parent_id is null then
      raise exception using errcode = 'PL400', message = 'Estimates are entered on child components of the same contract.';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists pnl_budget_revenue_lines_check on finance.pnl_budget_revenue_lines;
create trigger pnl_budget_revenue_lines_check before insert or update or delete on finance.pnl_budget_revenue_lines
  for each row execute function finance.pnl__budget_lines_check();

drop trigger if exists pnl_budget_expense_lines_check on finance.pnl_budget_expense_lines;
create trigger pnl_budget_expense_lines_check before insert or update or delete on finance.pnl_budget_expense_lines
  for each row execute function finance.pnl__budget_lines_check();

-- The published version in force for a contract month (NULL if none).
create or replace function finance.pnl_budget_version_for_month(p_contract_id uuid, p_month date)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select bv.id
  from finance.pnl_budget_versions bv
  where bv.contract_id = p_contract_id
    and bv.status = 'published'
    and bv.effective_from_month <= p_month
    and finance.pnl_can_view_contract(p_contract_id)
  order by bv.effective_from_month desc, bv.version_no desc
  limit 1
$$;

-- ---------------------------------------------------------------------------
-- Amortization schedules (spreads)
-- ---------------------------------------------------------------------------
create table if not exists finance.pnl_amortization_schedules (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references finance.pnl_contracts(id) on delete restrict,
  contract_component_id uuid not null references finance.pnl_contract_components(id),
  description text not null check (length(btrim(description)) between 1 and 200),
  total_amount numeric(18,2) not null check (total_amount > 0),
  start_month date not null check (start_month = date_trunc('month', start_month)::date),
  months integer not null check (months between 1 and 180),
  mode text not null default 'fixed' check (mode in ('fixed', 'remaining')),
  status text not null default 'active' check (status in ('active', 'paused', 'cancelled')),
  stopped_from_month date check (stopped_from_month is null or stopped_from_month = date_trunc('month', stopped_from_month)::date),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1,
  constraint pnl_amortization_stop_fields check ((status = 'active') = (stopped_from_month is null))
);
create index if not exists pnl_amortization_schedules_contract_idx on finance.pnl_amortization_schedules (contract_id, status);
create index if not exists pnl_amortization_schedules_component_idx on finance.pnl_amortization_schedules (contract_component_id);

comment on table finance.pnl_amortization_schedules is
  'Costs spread over several months. Paused / cancelled schedules stop counting from stopped_from_month; earlier months are unchanged.';

create table if not exists finance.pnl_amortization_installments (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references finance.pnl_amortization_schedules(id) on delete cascade,
  period_month date not null check (period_month = date_trunc('month', period_month)::date),
  amount numeric(18,2) not null check (amount >= 0),
  unique (schedule_id, period_month)
);
create index if not exists pnl_amortization_installments_month_idx on finance.pnl_amortization_installments (period_month);

comment on table finance.pnl_amortization_installments is
  'Month-by-month amounts of a schedule, written by finance.pnl__build_installments; they sum exactly to the total.';

create or replace function finance.pnl__amortization_check()
returns trigger
language plpgsql
as $$
declare
  c finance.pnl_contracts%rowtype;
  cc finance.pnl_contract_components%rowtype;
  v_last date := (new.start_month + make_interval(months => new.months - 1))::date;
begin
  select * into c from finance.pnl_contracts where id = new.contract_id;
  select * into cc from finance.pnl_contract_components where id = new.contract_component_id;
  if cc.contract_id <> new.contract_id or cc.parent_id is null then
    raise exception using errcode = 'PL400', message = 'Spread costs are linked to a child component of the same contract.',
      detail = jsonb_build_object('field', 'contract_component_id')::text;
  end if;
  if new.start_month < c.start_month or v_last > c.end_month then
    raise exception using errcode = 'PL400', message = 'The spread must fall within the contract period.',
      detail = jsonb_build_object('field', 'start_month')::text;
  end if;
  if new.stopped_from_month is not null and (new.stopped_from_month < new.start_month or new.stopped_from_month > v_last) then
    raise exception using errcode = 'PL400', message = 'The stop month must fall within the spread.',
      detail = jsonb_build_object('field', 'stopped_from_month')::text;
  end if;
  return new;
end;
$$;

drop trigger if exists pnl_amortization_check on finance.pnl_amortization_schedules;
create trigger pnl_amortization_check before insert or update on finance.pnl_amortization_schedules
  for each row execute function finance.pnl__amortization_check();

drop trigger if exists pnl_amortization_touch on finance.pnl_amortization_schedules;
create trigger pnl_amortization_touch before update on finance.pnl_amortization_schedules
  for each row execute function finance.pnl__touch();

-- Rebuild the installments of one schedule: round(total / months, 2) each month, remainder in the last.
create or replace function finance.pnl__build_installments(p_schedule_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s finance.pnl_amortization_schedules%rowtype;
  v_each numeric(18,2);
begin
  select * into s from finance.pnl_amortization_schedules where id = p_schedule_id;
  if not found then
    return;
  end if;
  delete from finance.pnl_amortization_installments where schedule_id = p_schedule_id;
  v_each := round(s.total_amount / s.months, 2);
  insert into finance.pnl_amortization_installments (schedule_id, period_month, amount)
  select s.id,
         (s.start_month + make_interval(months => g.i))::date,
         case when g.i = s.months - 1 then s.total_amount - v_each * (s.months - 1) else v_each end
  from generate_series(0, s.months - 1) g(i);
  if exists (select 1 from finance.pnl_amortization_installments where schedule_id = p_schedule_id and amount < 0) then
    raise exception using errcode = 'PL400', message = 'The spread total is too small for this many months.';
  end if;
end;
$$;

-- Installments that count toward expenses (active, or before the stop month).
create or replace view finance.pnl_amortization_effective
with (security_invoker = true)
as
select s.contract_id,
       s.contract_component_id,
       s.id as schedule_id,
       i.period_month,
       i.amount
from finance.pnl_amortization_schedules s
join finance.pnl_amortization_installments i on i.schedule_id = s.id
where s.status = 'active' or i.period_month < s.stopped_from_month;

-- Audit triggers for the new tables.
do $$
declare
  t text;
begin
  foreach t in array array['pnl_budget_versions', 'pnl_budget_revenue_lines', 'pnl_budget_expense_lines', 'pnl_amortization_schedules']
  loop
    execute format('drop trigger if exists %I on finance.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on finance.%I
                    for each row execute function finance.pnl__audit_row()', t || '_audit', t);
  end loop;
end;
$$;

select finance.pnl__apply_privileges();
