/**
 * Shapes rows read from finance.pnl_* (see api/readApi.js loadPnlSnapshot) into the state the
 * P&L screens render (S.sites / S.figures / S.library / S.settings), so every screen keeps using
 * calc.js. Pure function: no I/O, no invented values. Anything the backend does not store is left
 * empty and listed in docs/profit-loss (Phase 3 gaps), never filled with sample data.
 *
 * Mapping
 *   one backend contract  → one screen "site" record (id = contract id, siteGroup = site id,
 *                           version = contract number within its site, oldest = 1)
 *   contract components   → components (name from the library; retired ones stay visible while
 *                           they still carry figures, estimates or amortization, so totals match
 *                           the backend views exactly)
 *   budget versions       → per-month estimates of the version in force (pnl_month_summary.budget_version_id)
 *   amortization          → spreads; amounts per month come from pnl_amortization_effective
 *   monthly figures       → figures[contractId]["YYYY-MM"]
 */

const n = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const mk = (d) => (d ? String(d).slice(0, 7) : null);

/** "YYYY-MM" keys from start to end, inclusive. */
export function monthKeysBetween(startKey, endKey) {
  if (!startKey || !endKey) return [];
  let [y, m] = startKey.split("-").map(Number);
  const [ey, em] = endKey.split("-").map(Number);
  const out = [];
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (m === 12) { y += 1; m = 1; } else m += 1;
  }
  return out;
}

const lastDayOf = (key) => {
  const [y, m] = key.split("-").map(Number);
  return `${key}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

export const fyOfMonth = (key) => {
  const y = Number(key.slice(0, 4));
  const start = Number(key.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
};

export const SITE_TYPE_LABELS = { fire: "Fire", safety: "Safety", shutdown: "Shutdown", regular: "Regular" };
export const REIMB_LABELS = {
  pf: "PF", esic: "ESIC", mw_hike: "Impact of M.W. Hike on Salary", nh_ph: "NH/PH",
  gratuity: "Gratuity", bonus: "Bonus", arrears: "Arrears", other: "Other",
};
/** Screen statuses of a contract record (see recordStatus). */
export const SITE_STATUSES = ["Active", "On Hold", "Completed", "Terminated", "Draft"];
export const MONTH_STATUS_LABELS = { open: "Open", closed: "Closed" };

/** Screen status of one contract record (site status and contract status combined). */
export function recordStatus(site, contract) {
  if (contract.status === "draft") return "Draft";
  if (contract.status === "terminated") return "Terminated";
  if (contract.status === "completed" || site.status === "closed") return "Completed";
  if (site.status === "on_hold") return "On Hold";
  return "Active";
}

function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows || []) {
    const k = r[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

/** Financial years (e.g. "2026-27") covering every contract, plus the current one. */
export function fyListFor(contracts, today = new Date()) {
  const cur = fyOfMonth(`${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`);
  let lo = Number(cur.slice(0, 4));
  let hi = lo;
  for (const c of contracts || []) {
    lo = Math.min(lo, Number(fyOfMonth(mk(c.start_month)).slice(0, 4)));
    hi = Math.max(hi, Number(fyOfMonth(mk(c.end_month)).slice(0, 4)));
  }
  const out = [];
  for (let y = lo; y <= hi; y += 1) out.push(`${y}-${String((y + 1) % 100).padStart(2, "0")}`);
  return out;
}

export function accessUser(access) {
  const scope = Array.isArray(access?.siteTypeScope) && access.siteTypeScope.length
    ? `${access.siteTypeScope.map((t) => SITE_TYPE_LABELS[t] || t).join(", ")} sites only`
    : access?.isAdmin ? "All sites" : "Sites shared with you";
  return {
    role: access?.isAdmin ? "P&L administrator" : access?.hasAccess ? "P&L user" : "No P&L access",
    scope,
    hasAccess: !!access?.hasAccess,
    isAdmin: !!access?.isAdmin,
    canCreateSites: !!access?.canCreateSites,
    siteTypeScope: access?.siteTypeScope || null,
  };
}

/**
 * @param {object} raw  result of loadPnlSnapshot
 * @returns {{ sites, figures, library, settings, user, fyList, live }}
 */
export function toViewModel(raw, { today = new Date() } = {}) {
  const user = accessUser(raw.access);
  if (!raw.access?.hasAccess) {
    return { sites: [], figures: {}, library: [], settings: { margins: { target: 12, warning: 8 } }, user, fyList: fyListFor([], today), live: { noAccess: true, loadedAt: raw.loadedAt || null, sitesWithoutContract: [] } };
  }

  const libById = new Map((raw.library || []).map((l) => [l.id, l]));
  const siteById = new Map((raw.sites || []).map((s) => [s.id, s]));
  const compsByContract = groupBy(raw.components, "contract_id");
  const versionsByContract = groupBy(raw.budgets, "contract_id");
  const schedulesByContract = groupBy(raw.amortization?.schedules, "contract_id");
  const installmentsBySchedule = groupBy(raw.amortization?.installments, "schedule_id");
  const effectiveBySchedule = groupBy(raw.amortization?.effective, "schedule_id");
  const summaryByContract = groupBy(raw.monthSummary, "contract_id");
  const monthsByContract = groupBy(raw.figures?.months, "contract_id");
  const revenueByMonth = groupBy(raw.figures?.revenue, "monthly_figure_id");
  const expenseByMonth = groupBy(raw.figures?.expenses, "monthly_figure_id");
  const versionById = new Map((raw.budgets || []).map((v) => [v.id, v]));

  /* contract number within its site: oldest = 1 */
  const contractsBySite = groupBy(raw.contracts, "site_id");
  const versionOf = new Map();
  for (const list of contractsBySite.values()) {
    [...list]
      .sort((a, b) => String(a.start_month).localeCompare(String(b.start_month)) || String(a.id).localeCompare(String(b.id)))
      .forEach((c, i) => versionOf.set(c.id, i + 1));
  }

  const figures = {};
  const records = [];

  for (const c of raw.contracts || []) {
    const site = siteById.get(c.site_id);
    if (!site) continue; // contract of a site the user cannot see (RLS) — not shown
    const startKey = mk(c.start_month);
    const endKey = mk(c.end_month);
    const window = monthKeysBetween(startKey, endKey);
    const inWindow = new Set(window);

    /* per-month estimates: the published version in force each month (as the backend view decides) */
    const summary = new Map((summaryByContract.get(c.id) || []).map((r) => [r.period_key, r]));
    const monthEst = {};
    const estByComp = new Map();
    let estimatedRevenue = 0;
    for (const key of window) {
      const r = summary.get(key);
      const revenue = n(r?.estimated_revenue);
      monthEst[key] = { revenue, expense: n(r?.estimated_expenses) };
      estimatedRevenue += revenue;
      const v = r?.budget_version_id ? versionById.get(r.budget_version_id) : null;
      for (const line of v?.expense_lines || []) {
        if (!estByComp.has(line.contract_component_id)) estByComp.set(line.contract_component_id, {});
        const m = estByComp.get(line.contract_component_id);
        m[key] = n(m[key]) + n(line.monthly_amount);
      }
    }

    /* figures */
    const figs = {};
    const compHasActual = new Set();
    for (const mf of monthsByContract.get(c.id) || []) {
      const key = mk(mf.period_month);
      const rev = revenueByMonth.get(mf.id) || [];
      const actuals = {};
      for (const e of expenseByMonth.get(mf.id) || []) {
        actuals[e.contract_component_id] = n(actuals[e.contract_component_id]) + n(e.amount);
        if (n(e.amount) !== 0) compHasActual.add(e.contract_component_id);
      }
      figs[key] = {
        id: mf.id,
        saleRevenue: rev.filter((l) => l.line_type === "sale").reduce((s, l) => s + n(l.amount), 0),
        creditNote: rev.filter((l) => l.line_type === "credit_note").reduce((s, l) => s + n(l.amount), 0),
        reimbursements: rev
          .filter((l) => l.line_type === "reimbursement")
          .sort((a, b) => n(a.sort_order) - n(b.sort_order))
          .map((l) => ({ id: l.id, type: REIMB_LABELS[l.reimbursement_type] || l.reimbursement_type || "Other", label: l.label || null, amount: n(l.amount) })),
        actuals,
        remarks: Object.fromEntries((expenseByMonth.get(mf.id) || []).filter((e) => e.remarks).map((e) => [e.contract_component_id, e.remarks])),
        revision: n(mf.row_version),
        status: mf.status,
        statusReason: mf.status_reason || null,
        notes: mf.notes || null,
        savedAt: mf.saved_at || null,
        savedByName: mf.saved_by_name || null,
      };
    }
    figures[c.id] = figs;

    /* spreads */
    const compHasAmort = new Set();
    const spreads = (schedulesByContract.get(c.id) || [])
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .map((sc) => {
        const byMonth = {};
        for (const e of effectiveBySchedule.get(sc.id) || []) byMonth[mk(e.period_month)] = n(byMonth[mk(e.period_month)]) + n(e.amount);
        const planned = {};
        for (const i of installmentsBySchedule.get(sc.id) || []) planned[mk(i.period_month)] = n(i.amount);
        if (Object.values(byMonth).some((v) => v !== 0)) compHasAmort.add(sc.contract_component_id);
        return {
          id: sc.id,
          expenseHead: sc.description,
          componentId: sc.contract_component_id,
          totalAmount: n(sc.total_amount),
          startMonth: mk(sc.start_month),
          months: n(sc.months),
          mode: sc.mode,
          status: sc.status,
          stoppedFromMonth: mk(sc.stopped_from_month),
          active: sc.status === "active",
          notes: "",
          byMonth,
          planned,
          rowVersion: n(sc.row_version),
          budgetTotal: Object.entries(byMonth).filter(([k]) => inWindow.has(k)).reduce((s, [, v]) => s + v, 0),
        };
      });

    /* components */
    const rows = compsByContract.get(c.id) || [];
    const latestPublished = (versionsByContract.get(c.id) || [])
      .filter((v) => v.status === "published")
      .sort((a, b) => n(b.version_no) - n(a.version_no))[0];
    const remarksOf = new Map((latestPublished?.expense_lines || []).filter((l) => l.remarks).map((l) => [l.contract_component_id, l.remarks]));
    const hasData = (id) => compHasActual.has(id) || compHasAmort.has(id) || Object.values(estByComp.get(id) || {}).some((v) => v !== 0);
    const components = rows.map((cc) => {
      const lib = libById.get(cc.library_component_id);
      const est = estByComp.get(cc.id) || {};
      const retired = cc.status === "retired";
      return {
        id: cc.id,
        name: lib?.name || "(unknown component)",
        libId: cc.library_component_id,
        parentId: cc.parent_id || null,
        order: n(cc.sort_order),
        estimate: Object.values(est).reduce((s, v) => s + v, 0),
        estByMonth: est,
        remarks: remarksOf.get(cc.id) || "",
        retired,
        removed: false,
        rowVersion: n(cc.row_version),
      };
    });
    /* a retired component stays in the tree while it (or a child) still carries amounts */
    const kidsOf = (id) => components.filter((x) => x.parentId === id);
    const keep = (comp) => !comp.retired || hasData(comp.id) || kidsOf(comp.id).some(keep);
    for (const comp of components) comp.removed = !keep(comp);

    /* the open budget draft (at most one per contract), with its lines keyed by component */
    const draftRow = (versionsByContract.get(c.id) || []).find((v) => v.status === "draft");
    const revOf = (v, t) => (v?.revenue_lines || []).filter((l) => l.line_type === t).reduce((s, l) => s + n(l.monthly_amount), 0);
    const budgetDraft = draftRow ? {
      id: draftRow.id,
      rowVersion: n(draftRow.row_version),
      versionNo: n(draftRow.version_no),
      effectiveFrom: mk(draftRow.effective_from_month),
      notes: draftRow.notes || "",
      revenue: { sale: revOf(draftRow, "sale"), reimbursement: revOf(draftRow, "reimbursement"), credit_note: revOf(draftRow, "credit_note") },
      hasRevenue: (draftRow.revenue_lines || []).length > 0,
      expenses: Object.fromEntries((draftRow.expense_lines || []).map((l) => [l.contract_component_id, { amount: n(l.monthly_amount), remarks: l.remarks || "" }])),
    } : null;
    const published = latestPublished ? {
      id: latestPublished.id,
      versionNo: n(latestPublished.version_no),
      effectiveFrom: mk(latestPublished.effective_from_month),
      revenue: { sale: revOf(latestPublished, "sale"), reimbursement: revOf(latestPublished, "reimbursement"), credit_note: revOf(latestPublished, "credit_note") },
      expenses: Object.fromEntries((latestPublished.expense_lines || []).map((l) => [l.contract_component_id, { amount: n(l.monthly_amount), remarks: l.remarks || "" }])),
    } : null;
    const closedMonths = Object.entries(figs).filter(([, f]) => f.status === "closed").map(([k]) => k).sort();

    /* budget history */
    const months = Math.max(1, window.length);
    const budgetHistory = (versionsByContract.get(c.id) || [])
      .sort((a, b) => n(a.version_no) - n(b.version_no))
      .map((v) => {
        const line = (t) => (v.revenue_lines || []).filter((l) => l.line_type === t).reduce((s, l) => s + n(l.monthly_amount), 0);
        return {
          version: n(v.version_no),
          status: v.status,
          createdAt: v.published_at || v.created_at,
          effectiveFrom: mk(v.effective_from_month),
          monthlyExpense: (v.expense_lines || []).reduce((s, l) => s + n(l.monthly_amount), 0),
          monthlyRevenue: line("sale") + line("reimbursement") - line("credit_note"),
          notes: v.notes || "",
        };
      });

    records.push({
      id: c.id,
      live: true,
      siteId: site.id,
      siteGroup: site.id,
      version: versionOf.get(c.id) || 1,
      name: site.name,
      code: site.code,
      client: site.client_name || "",
      location: site.location || "",
      siteType: SITE_TYPE_LABELS[site.site_type] || site.site_type,
      siteTypeKey: site.site_type,
      status: recordStatus(site, c),
      contractStatus: c.status,
      contractNo: c.contract_no,
      contractDate: c.start_month,
      contractStart: c.start_month,
      contractEnd: lastDayOf(endKey),
      contractValue: n(c.contract_value),
      estimatedRevenue,
      monthEst,
      months,
      active: site.is_active !== false,
      budgetVersion: latestPublished ? n(latestPublished.version_no) : 0,
      budgetHistory,
      spreads,
      components,
      rowVersion: n(c.row_version),
      siteRowVersion: n(site.row_version),
      siteStatusKey: site.status,
      siteRemarks: site.remarks || "",
      contractValueRaw: c.contract_value,
      contractNotes: c.notes || "",
      startMonth: startKey,
      endMonth: endKey,
      renewedFromId: c.renewed_from_id || null,
      budgetDraft,
      published,
      lastClosedMonth: closedMonths[closedMonths.length - 1] || null,
      canEdit: raw.canEdit ? !!raw.canEdit[site.id] : false,
    });
  }

  records.sort((a, b) => a.name.localeCompare(b.name) || a.version - b.version);

  const withContract = new Set((raw.contracts || []).map((c) => c.site_id));
  const settingsRow = raw.settings || {};
  return {
    sites: records,
    figures,
    library: (raw.library || []).map((l) => ({
      id: l.id, name: l.name, kind: l.kind, active: l.is_active !== false,
      defaultParentName: l.default_parent_id ? libById.get(l.default_parent_id)?.name || null : null,
      defaultParentId: l.default_parent_id || null,
      templateSort: l.template_sort,
      rowVersion: n(l.row_version),
    })),
    settings: { margins: { target: n(settingsRow.target_margin_pct ?? 12), warning: n(settingsRow.warning_margin_pct ?? 8) }, rowVersion: n(settingsRow.row_version) },
    user,
    fyList: fyListFor(raw.contracts, today),
    live: {
      loadedAt: raw.loadedAt || null,
      sitesWithoutContract: (raw.sites || []).filter((s) => !withContract.has(s.id)).map((s) => ({
        id: s.id, name: s.name, code: s.code, rowVersion: n(s.row_version), canEdit: raw.canEdit ? !!raw.canEdit[s.id] : false,
      })),
      siteRows: (raw.sites || []).map((s) => ({
        id: s.id, code: s.code, name: s.name, client: s.client_name || "", siteTypeKey: s.site_type, location: s.location || "",
        statusKey: s.status, active: s.is_active !== false, remarks: s.remarks || "", rowVersion: n(s.row_version),
        canEdit: raw.canEdit ? !!raw.canEdit[s.id] : false,
      })),
      access: raw.accessList || null,
    },
  };
}

/** Freeze the loaded data so any screen code that tries to change it fails instead of drifting from the database. */
export function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}
