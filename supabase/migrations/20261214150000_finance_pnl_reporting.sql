-- =============================================================================
-- P&L module — 6/7 reporting views and access listing
--
-- Views run with the caller's rights (security_invoker), so RLS limits every row to sites the
-- caller may see. The browser reads them with filters and paging (PostgREST range + count).
--
--   finance.pnl_month_summary   one row per contract-month in the contract window:
--                               actuals, estimates of the budget version in force, variance,
--                               contract-to-date running totals
--   finance.pnl_component_month one row per contract-month and child component:
--                               estimate, direct, amortized
--   finance.pnl_list_access()   administrators: users with their P&L grants and site access
--
-- Estimates per month (approved rules): estimated revenue = sale + reimbursement − credit note of
-- the version in force; estimated expenses = Σ child estimates of that version + the month's
-- amortized installments (spreads are planned costs, as in the demo's total budget).
--
-- Creates only finance.pnl_* objects; no Site Ledger object is changed. Requires 100000–140000.
-- Idempotent. Rollback: supabase/rollbacks/20261214150000_finance_pnl_reporting_down.sql
-- =============================================================================

drop view if exists finance.pnl_month_summary;
drop view if exists finance.pnl_component_month;

create view finance.pnl_month_summary
with (security_invoker = true)
as
with months as (
  select c.id as contract_id, c.site_id, c.contract_no, c.status as contract_status,
         (c.start_month + make_interval(months => g.i))::date as period_month
  from finance.pnl_contracts c
  cross join lateral generate_series(
    0, ((extract(year from c.end_month) - extract(year from c.start_month)) * 12
        + extract(month from c.end_month) - extract(month from c.start_month))::integer) g(i)
),
base as (
  select m.*,
         mf.id as monthly_figure_id, mf.status as month_status, mf.row_version as month_version,
         mf.saved_at, mf.saved_by_name,
         coalesce(rev.sale, 0)::numeric(18,2) as sale_revenue,
         coalesce(rev.reimbursement, 0)::numeric(18,2) as reimbursements,
         coalesce(rev.credit_note, 0)::numeric(18,2) as credit_notes,
         coalesce(exp.direct, 0)::numeric(18,2) as direct_expenses,
         coalesce(am.amortized, 0)::numeric(18,2) as amortized_expenses,
         bv.id as budget_version_id, bv.version_no as budget_version_no,
         coalesce(brl.sale, 0) + coalesce(brl.reimbursement, 0) - coalesce(brl.credit_note, 0) as estimated_revenue,
         coalesce(bel.direct, 0) as estimated_direct
  from months m
  left join finance.pnl_monthly_figures mf on mf.contract_id = m.contract_id and mf.period_month = m.period_month
  left join lateral (
    select sum(amount) filter (where line_type = 'sale') as sale,
           sum(amount) filter (where line_type = 'reimbursement') as reimbursement,
           sum(amount) filter (where line_type = 'credit_note') as credit_note
    from finance.pnl_revenue_lines where monthly_figure_id = mf.id
  ) rev on true
  left join lateral (
    select sum(amount) as direct from finance.pnl_expense_lines where monthly_figure_id = mf.id
  ) exp on true
  left join lateral (
    select sum(a.amount) as amortized from finance.pnl_amortization_effective a
    where a.contract_id = m.contract_id and a.period_month = m.period_month
  ) am on true
  left join lateral (
    select v.id, v.version_no from finance.pnl_budget_versions v
    where v.contract_id = m.contract_id and v.status = 'published' and v.effective_from_month <= m.period_month
    order by v.effective_from_month desc, v.version_no desc limit 1
  ) bv on true
  left join lateral (
    select sum(monthly_amount) filter (where line_type = 'sale') as sale,
           sum(monthly_amount) filter (where line_type = 'reimbursement') as reimbursement,
           sum(monthly_amount) filter (where line_type = 'credit_note') as credit_note
    from finance.pnl_budget_revenue_lines where budget_version_id = bv.id
  ) brl on true
  left join lateral (
    select sum(monthly_amount) as direct from finance.pnl_budget_expense_lines where budget_version_id = bv.id
  ) bel on true
),
calc as (
  select b.*,
         (b.sale_revenue + b.reimbursements - b.credit_notes)::numeric(18,2) as revenue,
         (b.direct_expenses + b.amortized_expenses)::numeric(18,2) as expenses,
         (b.estimated_direct + b.amortized_expenses)::numeric(18,2) as estimated_expenses
  from base b
)
select
  c.contract_id, c.site_id, c.contract_no, c.contract_status, c.period_month,
  to_char(c.period_month, 'YYYY-MM') as period_key,
  (case when extract(month from c.period_month) >= 4 then extract(year from c.period_month)
        else extract(year from c.period_month) - 1 end)::integer as fiscal_year_start,
  c.monthly_figure_id, c.month_status, c.month_version, c.saved_at, c.saved_by_name,
  (c.monthly_figure_id is not null) as has_figures,
  c.sale_revenue, c.reimbursements, c.credit_notes, c.revenue,
  c.direct_expenses, c.amortized_expenses, c.expenses,
  (c.revenue - c.expenses)::numeric(18,2) as profit,
  case when c.revenue > 0 then round((c.revenue - c.expenses) / c.revenue * 100, 4) else 0 end as margin_pct,
  c.budget_version_id, c.budget_version_no,
  c.estimated_revenue::numeric(18,2) as estimated_revenue,
  c.estimated_direct::numeric(18,2) as estimated_direct,
  c.estimated_expenses,
  (c.estimated_revenue - c.estimated_expenses)::numeric(18,2) as estimated_profit,
  (c.expenses - c.estimated_expenses)::numeric(18,2) as expense_variance,
  (c.revenue - c.estimated_revenue)::numeric(18,2) as revenue_variance,
  sum(c.revenue) over w as ctd_revenue,
  sum(c.direct_expenses) over w as ctd_direct_expenses,
  sum(c.amortized_expenses) over w as ctd_amortized_expenses,
  sum(c.expenses) over w as ctd_expenses,
  sum(c.estimated_expenses) over w as ctd_estimated_expenses
from calc c
window w as (partition by c.contract_id order by c.period_month rows between unbounded preceding and current row);

comment on view finance.pnl_month_summary is
  'P&L per contract-month: actuals, estimates (version in force), variance, contract-to-date. Rows limited by RLS.';

create view finance.pnl_component_month
with (security_invoker = true)
as
with months as (
  select c.id as contract_id, c.site_id, (c.start_month + make_interval(months => g.i))::date as period_month
  from finance.pnl_contracts c
  cross join lateral generate_series(
    0, ((extract(year from c.end_month) - extract(year from c.start_month)) * 12
        + extract(month from c.end_month) - extract(month from c.start_month))::integer) g(i)
)
select
  m.contract_id, m.site_id, m.period_month, to_char(m.period_month, 'YYYY-MM') as period_key,
  cc.id as component_id, cc.parent_id, cc.library_component_id, l.name as component_name,
  pl.name as parent_name, cc.status as component_status, cc.sort_order, pcc.sort_order as parent_sort_order,
  coalesce(bel.monthly_amount, 0)::numeric(18,2) as estimated_direct,
  coalesce(el.amount, 0)::numeric(18,2) as direct_expense,
  el.remarks as direct_remarks,
  coalesce(am.amount, 0)::numeric(18,2) as amortized_expense,
  (coalesce(el.amount, 0) + coalesce(am.amount, 0))::numeric(18,2) as total_expense
from months m
join finance.pnl_contract_components cc on cc.contract_id = m.contract_id and cc.parent_id is not null
join finance.pnl_contract_components pcc on pcc.id = cc.parent_id
join finance.pnl_component_library l on l.id = cc.library_component_id
join finance.pnl_component_library pl on pl.id = pcc.library_component_id
left join finance.pnl_monthly_figures mf on mf.contract_id = m.contract_id and mf.period_month = m.period_month
left join finance.pnl_expense_lines el on el.monthly_figure_id = mf.id and el.contract_component_id = cc.id
left join lateral (
  select sum(a.amount) as amount from finance.pnl_amortization_effective a
  where a.contract_component_id = cc.id and a.period_month = m.period_month
) am on true
left join lateral (
  select v.id from finance.pnl_budget_versions v
  where v.contract_id = m.contract_id and v.status = 'published' and v.effective_from_month <= m.period_month
  order by v.effective_from_month desc, v.version_no desc limit 1
) bv on true
left join finance.pnl_budget_expense_lines bel on bel.budget_version_id = bv.id and bel.contract_component_id = cc.id
-- retired components appear only in months where they still carry an amount or estimate
where cc.status = 'active' or el.id is not null or am.amount is not null or bel.id is not null;

comment on view finance.pnl_component_month is
  'P&L per contract-month and child component: estimate, direct, amortized. Rows limited by RLS.';

-- Administrators: who has which P&L access.
create or replace function finance.pnl_list_access()
returns table (
  user_id uuid, display_name text, email text, erp_role text,
  has_page_key boolean, grant_scope text, site_access jsonb
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  perform finance.pnl__require(finance.pnl_is_administrator(), 'Only administrators can view P&L access.');
  return query
  select p.id,
         coalesce(nullif(btrim(to_jsonb(p) ->> 'full_name'), ''), nullif(btrim(to_jsonb(p) ->> 'username'), ''), p.id::text),
         to_jsonb(p) ->> 'email',
         p.role,
         exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules')) s(v)
                 where lower(btrim(s.v)) = 'finance.pnl' or lower(btrim(s.v)) like 'finance.pnl.%'),
         g.scope,
         coalesce((select jsonb_agg(jsonb_build_object('site_id', a.site_id, 'access_level', a.access_level) order by a.granted_at)
                   from finance.pnl_site_access a where a.user_id = p.id), '[]'::jsonb)
  from public.profiles p
  left join finance.pnl_access_grants g on g.user_id = p.id
  order by 2;
end;
$$;

select finance.pnl__apply_privileges();
