-- P&L: signed expense recoveries (approved 13 Dec 2026; docs/profit-loss/SITE_LEDGER_TO_PNL_MIGRATION_PLAN.md §7 E1/E2).
-- An actual or estimated expense line may be negative ONLY when it carries a remark: a recovery from salaries
-- or a reversal, which reduces that cost. Every other amount rule is unchanged. Re-runnable.
-- Changes: two check constraints, and the amount checks in pnl_save_monthly_figures / pnl_save_budget_draft
-- (bodies otherwise identical to 20261214140000). No table, data, policy or grant change; Site Ledger untouched.

alter table finance.pnl_expense_lines drop constraint if exists pnl_expense_lines_amount_check;
alter table finance.pnl_expense_lines drop constraint if exists pnl_expense_lines_amount_signed_check;
alter table finance.pnl_expense_lines add constraint pnl_expense_lines_amount_signed_check
  check (amount >= 0 or nullif(btrim(remarks), '') is not null);

alter table finance.pnl_budget_expense_lines drop constraint if exists pnl_budget_expense_lines_monthly_amount_check;
alter table finance.pnl_budget_expense_lines drop constraint if exists pnl_budget_expense_lines_monthly_amount_signed_check;
alter table finance.pnl_budget_expense_lines add constraint pnl_budget_expense_lines_monthly_amount_signed_check
  check (monthly_amount >= 0 or nullif(btrim(remarks), '') is not null);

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
      v_amt := finance.pnl__money(e -> 'amount', 'Expense amount', true);
      v_remarks := finance.pnl__text(e ->> 'remarks', 'Remarks', false, 500);
      if v_amt < 0 and v_remarks is null then
        perform finance.pnl__fail('PL400', 'A negative amount (a recovery or reversal) needs a remark.', jsonb_build_object('field', 'expenses', 'component_id', v_comp));
      end if;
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
      v_amt := finance.pnl__money(e -> 'monthly_amount', 'Estimate', true);
      v_remarks := finance.pnl__text(e ->> 'remarks', 'Remarks', false, 500);
      if v_amt < 0 and v_remarks is null then
        perform finance.pnl__fail('PL400', 'A negative amount (a recovery or reversal) needs a remark.', jsonb_build_object('field', 'expenses', 'component_id', v_comp));
      end if;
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

select finance.pnl__apply_privileges();
