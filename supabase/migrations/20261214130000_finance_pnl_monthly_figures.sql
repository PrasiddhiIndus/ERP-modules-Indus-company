-- =============================================================================
-- P&L module — 4/7 monthly figures
--
-- One monthly_figures row per contract-month (duplicates impossible), with its revenue lines
-- (sale, reimbursements, credit notes / deductions) and direct expense lines per child component.
-- Months are `open` or `closed`; closed months cannot be changed until an administrator reopens them.
--
-- Revenue  = sale + Σ reimbursements − credit notes / deductions      (Site Ledger rule)
-- Expenses = Σ direct child amounts + amortized installments of the month
--
-- Creates only finance.pnl_* objects; no Site Ledger object is changed. Requires 100000–120000.
-- Idempotent. Rollback: supabase/rollbacks/20261214130000_finance_pnl_monthly_figures_down.sql
-- =============================================================================

create table if not exists finance.pnl_monthly_figures (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references finance.pnl_contracts(id) on delete restrict,
  period_month date not null check (period_month = date_trunc('month', period_month)::date),
  status text not null default 'open' check (status in ('open', 'closed')),
  notes text check (notes is null or length(notes) <= 2000),
  saved_at timestamptz not null default now(),
  saved_by uuid default auth.uid(),
  saved_by_name text,
  closed_at timestamptz,
  closed_by uuid,
  status_reason text check (status_reason is null or length(status_reason) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  row_version integer not null default 1,
  unique (contract_id, period_month),
  constraint pnl_monthly_figures_closed_fields check ((status = 'closed') = (closed_at is not null))
);
create index if not exists pnl_monthly_figures_month_idx on finance.pnl_monthly_figures (period_month);

comment on table finance.pnl_monthly_figures is
  'One row per contract-month. row_version guards against overwriting someone else''s newer save.';

create table if not exists finance.pnl_revenue_lines (
  id uuid primary key default gen_random_uuid(),
  monthly_figure_id uuid not null references finance.pnl_monthly_figures(id) on delete restrict,
  line_type text not null check (line_type in ('sale', 'reimbursement', 'credit_note')),
  reimbursement_type text check (reimbursement_type in ('pf', 'esic', 'mw_hike', 'nh_ph', 'gratuity', 'bonus', 'arrears', 'other')),
  label text check (label is null or length(btrim(label)) between 1 and 120),
  amount numeric(18,2) not null check (amount >= 0),
  sort_order integer not null default 0 check (sort_order >= 0),
  constraint pnl_revenue_lines_type_fields check (
    (line_type = 'reimbursement') = (reimbursement_type is not null)
    and (reimbursement_type is distinct from 'other' or label is not null)
  )
);
create index if not exists pnl_revenue_lines_figure_idx on finance.pnl_revenue_lines (monthly_figure_id);
-- At most one sale line and one credit-note line per month.
create unique index if not exists pnl_revenue_lines_single_type on finance.pnl_revenue_lines (monthly_figure_id, line_type)
  where line_type in ('sale', 'credit_note');

comment on column finance.pnl_revenue_lines.amount is
  'Always entered as a positive number; credit notes / deductions are subtracted from revenue.';

create table if not exists finance.pnl_expense_lines (
  id uuid primary key default gen_random_uuid(),
  monthly_figure_id uuid not null references finance.pnl_monthly_figures(id) on delete restrict,
  contract_component_id uuid not null references finance.pnl_contract_components(id),
  amount numeric(18,2) not null check (amount >= 0),
  remarks text check (remarks is null or length(remarks) <= 500),
  unique (monthly_figure_id, contract_component_id)
);
create index if not exists pnl_expense_lines_component_idx on finance.pnl_expense_lines (contract_component_id);

-- Month must lie inside its contract.
create or replace function finance.pnl__monthly_figures_check()
returns trigger
language plpgsql
as $$
declare
  c finance.pnl_contracts%rowtype;
begin
  select * into c from finance.pnl_contracts where id = new.contract_id;
  if new.period_month < c.start_month or new.period_month > c.end_month then
    raise exception using errcode = 'PL400', message = 'This month is outside the contract period.',
      detail = jsonb_build_object('field', 'period_month')::text;
  end if;
  if tg_op = 'UPDATE' and (new.contract_id <> old.contract_id or new.period_month <> old.period_month) then
    raise exception using errcode = 'PL400', message = 'A saved month cannot be moved.';
  end if;
  return new;
end;
$$;

drop trigger if exists pnl_monthly_figures_check on finance.pnl_monthly_figures;
create trigger pnl_monthly_figures_check before insert or update on finance.pnl_monthly_figures
  for each row execute function finance.pnl__monthly_figures_check();

drop trigger if exists pnl_monthly_figures_touch on finance.pnl_monthly_figures;
create trigger pnl_monthly_figures_touch before update on finance.pnl_monthly_figures
  for each row execute function finance.pnl__touch();

-- Lines of a closed month are frozen; expense lines must point at a child of the same contract.
create or replace function finance.pnl__figure_lines_check()
returns trigger
language plpgsql
as $$
declare
  mf finance.pnl_monthly_figures%rowtype;
  cc finance.pnl_contract_components%rowtype;
begin
  select * into mf from finance.pnl_monthly_figures where id = coalesce(new.monthly_figure_id, old.monthly_figure_id);
  if mf.status = 'closed' then
    raise exception using errcode = 'PL423', message = 'This month is closed. Ask an administrator to reopen it.';
  end if;
  if tg_op <> 'DELETE' and tg_table_name = 'pnl_expense_lines' then
    select * into cc from finance.pnl_contract_components where id = new.contract_component_id;
    if cc.contract_id <> mf.contract_id or cc.parent_id is null then
      raise exception using errcode = 'PL400', message = 'Amounts are entered on child components of the same contract.';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.monthly_figure_id <> old.monthly_figure_id then
    raise exception using errcode = 'PL400', message = 'A line cannot move to another month.';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists pnl_revenue_lines_check on finance.pnl_revenue_lines;
create trigger pnl_revenue_lines_check before insert or update or delete on finance.pnl_revenue_lines
  for each row execute function finance.pnl__figure_lines_check();

drop trigger if exists pnl_expense_lines_check on finance.pnl_expense_lines;
create trigger pnl_expense_lines_check before insert or update or delete on finance.pnl_expense_lines
  for each row execute function finance.pnl__figure_lines_check();

-- Closed months also freeze budget publishing and spreads that touch them (checked in the RPCs, see 140000).
create or replace function finance.pnl__first_closed_month(p_contract_id uuid, p_from date, p_to date default null)
returns date
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select min(period_month) from finance.pnl_monthly_figures
  where contract_id = p_contract_id and status = 'closed'
    and period_month >= p_from and (p_to is null or period_month <= p_to)
$$;

do $$
declare
  t text;
begin
  foreach t in array array['pnl_monthly_figures', 'pnl_revenue_lines', 'pnl_expense_lines']
  loop
    execute format('drop trigger if exists %I on finance.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on finance.%I
                    for each row execute function finance.pnl__audit_row()', t || '_audit', t);
  end loop;
end;
$$;

select finance.pnl__apply_privileges();
