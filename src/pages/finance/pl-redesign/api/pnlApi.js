/**
 * P&L module API (Phase 3): one function per backend operation on finance.pnl_*.
 *
 * Reads use RLS-protected tables and views; writes use the finance.pnl_* RPCs (the only way to
 * change P&L data). Months are passed as "YYYY-MM". Every write takes `expectedVersion`
 * (the row_version the screen last read) for optimistic concurrency; a stale value raises a
 * PnlError of kind "conflict". Pass `{ requestId }` in `opts` to retry one user action safely.
 */
import { createPnlClient } from "./client";

const monthKey = (m) => (m ? String(m).slice(0, 7) : m);
const firstOfMonth = (m) => `${monthKey(m)}-01`;

export function createPnlApi(supabase, clientOptions) {
  const c = createPnlClient(supabase, clientOptions);

  const access = {
    /** Who the current user is to the P&L module. */
    async me() {
      const [hasAccess, isAdmin, canCreateSites, siteTypeScope] = await Promise.all([
        c.call("pnl_has_module_access"),
        c.call("pnl_is_administrator"),
        c.call("pnl_can_create_sites"),
        c.call("pnl_site_type_scope"),
      ]);
      return { hasAccess: !!hasAccess, isAdmin: !!isAdmin, canCreateSites: !!canCreateSites, siteTypeScope: siteTypeScope || null };
    },
    canEditSite: (siteId) => c.call("pnl_can_edit_site", { p_site_id: siteId }),
    /** Per-site access rows the current user may read (RLS: their own rows; administrators: all rows). */
    siteAccessRows: () => c.selectAll("pnl_site_access", "user_id,site_id,access_level", (q) => q.order("site_id", { ascending: true }).order("user_id", { ascending: true })),
    list: () => c.call("pnl_list_access"),
    setGrant: (userId, scope, note, opts) => c.write("pnl_set_access_grant", { p_user_id: userId, p_scope: scope, p_note: note ?? null }, opts),
    setSiteAccess: (userId, siteId, level, opts) =>
      c.write("pnl_set_site_access", { p_user_id: userId, p_site_id: siteId, p_access_level: level }, opts),
  };

  const settings = {
    async get() {
      const rows = await c.select("pnl_settings", "*", (q) => q.limit(1));
      return rows[0] || null;
    },
    update: (expectedVersion, data, opts) => c.write("pnl_update_settings", { p_expected_version: expectedVersion, p_data: data }, opts),
  };

  const sites = {
    list: () => c.selectAll("pnl_sites", "*", (q) => q.order("name", { ascending: true }).order("id", { ascending: true })),
    create: (data, opts) => c.write("pnl_create_site", { p_data: data }, opts),
    update: (siteId, expectedVersion, data, opts) =>
      c.write("pnl_update_site", { p_site_id: siteId, p_expected_version: expectedVersion, p_data: data }, opts),
    setActive: (siteId, expectedVersion, active, opts) =>
      c.write("pnl_set_site_active", { p_site_id: siteId, p_expected_version: expectedVersion, p_active: active }, opts),
  };

  const library = {
    list: () => c.selectAll("pnl_component_library", "*", (q) =>
      q.order("template_sort", { ascending: true }).order("name", { ascending: true }).order("id", { ascending: true })),
    create: (kind, name, defaultParentId, opts) =>
      c.write("pnl_create_library_component", { p_kind: kind, p_name: name, p_default_parent_id: defaultParentId ?? null }, opts),
    update: (componentId, expectedVersion, { name = null, isActive = null } = {}, opts) =>
      c.write("pnl_update_library_component",
        { p_component_id: componentId, p_expected_version: expectedVersion, p_name: name, p_is_active: isActive }, opts),
  };

  const contracts = {
    /** All contracts the user can see, or one site's when siteId is given. */
    list: (siteId) =>
      c.selectAll("pnl_contracts", "*", (q) => {
        const f = siteId ? q.eq("site_id", siteId) : q;
        return f.order("start_month", { ascending: false }).order("id", { ascending: true });
      }),
    create: (siteId, data, opts) => c.write("pnl_create_contract", { p_site_id: siteId, p_data: data }, opts),
    update: (contractId, expectedVersion, data, opts) =>
      c.write("pnl_update_contract", { p_contract_id: contractId, p_expected_version: expectedVersion, p_data: data }, opts),
    renew: (contractId, expectedVersion, data, opts) =>
      c.write("pnl_renew_contract", { p_contract_id: contractId, p_expected_version: expectedVersion, p_data: data }, opts),
  };

  const components = {
    /** A contract's component tree rows (parents and children), in display order. */
    list: (contractId) =>
      c.select("pnl_contract_components", "*", (q) =>
        q.eq("contract_id", contractId).order("sort_order", { ascending: true })),
    /** Every component row the user can see (all contracts), paged. */
    listAll: () => c.selectAll("pnl_contract_components", "*", (q) => q.order("id", { ascending: true })),
    /** data: { library_component_id } or { name } (new library entry), plus parent_id for a child. */
    add: (contractId, expectedVersion, data, opts) =>
      c.write("pnl_add_contract_component", { p_contract_id: contractId, p_expected_version: expectedVersion, p_data: data }, opts),
    reorder: (contractId, expectedVersion, orderedIds, opts) =>
      c.write("pnl_reorder_contract_components",
        { p_contract_id: contractId, p_expected_version: expectedVersion, p_ordered_ids: orderedIds }, opts),
    setStatus: (componentId, expectedVersion, status, opts) =>
      c.write("pnl_set_contract_component_status",
        { p_component_id: componentId, p_expected_version: expectedVersion, p_status: status }, opts),
  };

  const budgets = {
    /** Versions with their revenue and expense lines. */
    async list(contractId) {
      const versions = await c.select("pnl_budget_versions", "*", (q) =>
        q.eq("contract_id", contractId).order("version_no", { ascending: true }));
      if (!versions.length) return [];
      const ids = versions.map((v) => v.id);
      const [rev, exp] = await Promise.all([
        c.select("pnl_budget_revenue_lines", "*", (q) => q.in("budget_version_id", ids)),
        c.select("pnl_budget_expense_lines", "*", (q) => q.in("budget_version_id", ids)),
      ]);
      return versions.map((v) => ({
        ...v,
        revenue_lines: rev.filter((r) => r.budget_version_id === v.id),
        expense_lines: exp.filter((e) => e.budget_version_id === v.id),
      }));
    },
    /** Every budget version the user can see, with its lines (paged). */
    async listAll() {
      const [versions, rev, exp] = await Promise.all([
        c.selectAll("pnl_budget_versions", "*", (q) => q.order("id", { ascending: true })),
        c.selectAll("pnl_budget_revenue_lines", "*", (q) => q.order("id", { ascending: true })),
        c.selectAll("pnl_budget_expense_lines", "*", (q) => q.order("id", { ascending: true })),
      ]);
      return versions.map((v) => ({
        ...v,
        revenue_lines: rev.filter((r) => r.budget_version_id === v.id),
        expense_lines: exp.filter((e) => e.budget_version_id === v.id),
      }));
    },
    /** data: { effective_from_month, notes, revenue: { sale, reimbursement, credit_note }, expenses: [{ component_id, monthly_amount, remarks }] } */
    saveDraft: (contractId, expectedVersion, data, opts) =>
      c.write("pnl_save_budget_draft", { p_contract_id: contractId, p_expected_version: expectedVersion, p_data: data }, opts),
    publish: (versionId, expectedVersion, opts) =>
      c.write("pnl_publish_budget_version", { p_version_id: versionId, p_expected_version: expectedVersion }, opts),
    discardDraft: (versionId, expectedVersion, opts) =>
      c.write("pnl_discard_budget_draft", { p_version_id: versionId, p_expected_version: expectedVersion }, opts),
  };

  const amortization = {
    list: (contractId) =>
      c.select("pnl_amortization_schedules", "*", (q) => q.eq("contract_id", contractId).order("created_at", { ascending: true })),
    installments: (scheduleIds) =>
      scheduleIds.length
        ? c.select("pnl_amortization_installments", "*", (q) => q.in("schedule_id", scheduleIds).order("period_month", { ascending: true }))
        : Promise.resolve([]),
    /** Every schedule, its installments, and the installments that still count (paused / cancelled excluded). */
    async listAll() {
      const [schedules, installments, effective] = await Promise.all([
        c.selectAll("pnl_amortization_schedules", "*", (q) => q.order("id", { ascending: true })),
        c.selectAll("pnl_amortization_installments", "*", (q) => q.order("id", { ascending: true })),
        c.selectAll("pnl_amortization_effective", "*", (q) =>
          q.order("schedule_id", { ascending: true }).order("period_month", { ascending: true })),
      ]);
      return { schedules, installments, effective };
    },
    /** New schedule: scheduleId null, expectedVersion null. data: { component_id, description, total_amount, start_month, months, mode } */
    save: (contractId, scheduleId, expectedVersion, data, opts) =>
      c.write("pnl_save_amortization_schedule",
        { p_contract_id: contractId, p_schedule_id: scheduleId ?? null, p_expected_version: expectedVersion ?? null, p_data: data }, opts),
    setStatus: (scheduleId, expectedVersion, status, fromMonth, opts) =>
      c.write("pnl_set_amortization_status",
        { p_schedule_id: scheduleId, p_expected_version: expectedVersion, p_status: status, p_from_month: fromMonth ? monthKey(fromMonth) : null }, opts),
  };

  const figures = {
    /** The saved month (or null) with its revenue and expense lines. */
    async get(contractId, month) {
      const rows = await c.select("pnl_monthly_figures", "*", (q) =>
        q.eq("contract_id", contractId).eq("period_month", firstOfMonth(month)).limit(1));
      const mf = rows[0] || null;
      if (!mf) return null;
      const [revenue, expenses] = await Promise.all([
        c.select("pnl_revenue_lines", "*", (q) => q.eq("monthly_figure_id", mf.id).order("sort_order", { ascending: true })),
        c.select("pnl_expense_lines", "*", (q) => q.eq("monthly_figure_id", mf.id)),
      ]);
      return { ...mf, revenue_lines: revenue, expense_lines: expenses };
    },
    /** Every saved month the user can see, with its revenue and expense lines (paged). */
    async listAll() {
      const [months, revenue, expenses] = await Promise.all([
        c.selectAll("pnl_monthly_figures", "*", (q) => q.order("id", { ascending: true })),
        c.selectAll("pnl_revenue_lines", "*", (q) => q.order("id", { ascending: true })),
        c.selectAll("pnl_expense_lines", "*", (q) => q.order("id", { ascending: true })),
      ]);
      return { months, revenue, expenses };
    },
    /**
     * payload: { sale_revenue, credit_note, reimbursements: [{ type, amount, label }], expenses: [{ component_id, amount, remarks }], notes }
     * Keys left out are not changed. expectedVersion is 0 for a month never saved.
     */
    save: (contractId, month, expectedVersion, payload, opts) =>
      c.write("pnl_save_monthly_figures",
        { p_contract_id: contractId, p_period_month: monthKey(month), p_expected_version: expectedVersion, p_payload: payload }, opts),
    totals: (contractId, month) => c.call("pnl_month_totals", { p_contract_id: contractId, p_month: firstOfMonth(month) }),
    setStatus: (contractId, month, expectedVersion, status, reason, opts) =>
      c.write("pnl_set_month_status",
        { p_contract_id: contractId, p_period_month: monthKey(month), p_expected_version: expectedVersion, p_status: status, p_reason: reason ?? null }, opts),
  };

  const reports = {
    /** Month-by-month summary rows. filter: { contractId, siteId, siteIds, from, to } (months "YYYY-MM"). */
    monthSummary: ({ contractId, siteId, siteIds, from, to } = {}) =>
      c.selectAll("pnl_month_summary", "*", (q) => {
        let f = q;
        if (contractId) f = f.eq("contract_id", contractId);
        if (siteId) f = f.eq("site_id", siteId);
        if (siteIds) f = f.in("site_id", siteIds);
        if (from) f = f.gte("period_key", monthKey(from));
        if (to) f = f.lte("period_key", monthKey(to));
        return f.order("period_key", { ascending: true }).order("contract_id", { ascending: true });
      }),
    componentMonth: ({ contractId, siteId, from, to } = {}) =>
      c.selectAll("pnl_component_month", "*", (q) => {
        let f = q;
        if (contractId) f = f.eq("contract_id", contractId);
        if (siteId) f = f.eq("site_id", siteId);
        if (from) f = f.gte("period_key", monthKey(from));
        if (to) f = f.lte("period_key", monthKey(to));
        return f.order("period_key", { ascending: true }).order("parent_sort_order", { ascending: true }).order("sort_order", { ascending: true })
          .order("contract_id", { ascending: true }).order("component_id", { ascending: true });
      }),
  };

  return { access, settings, sites, library, contracts, components, budgets, amortization, figures, reports };
}
