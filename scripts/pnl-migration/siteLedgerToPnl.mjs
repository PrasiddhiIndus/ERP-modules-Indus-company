/**
 * One-way migration Site Ledger (finance.*) → new P&L (finance.pnl_*). See
 * docs/profit-loss/SITE_LEDGER_TO_PNL_MIGRATION_PLAN.md.
 *
 * - Source: a JSON export made with SELECT only (scripts/pnl-migration/export.sql). Site Ledger is never written.
 * - Target: written only through the P&L's own RPCs (`call`), as one signed-in P&L administrator, so RLS,
 *   permission, validation, version and audit rules all apply.
 * - Idempotent: every request id is derived from the Site Ledger row it comes from, so a re-run replays the
 *   stored result instead of creating anything twice (pnl_request_log keeps source → target).
 * - Resolutions approved 13 Dec 2026 (plan §7): D1 RPCs; D3 repeated head names kept apart ("Name (2)"); D6 months
 *   open; E1/E2 negative expense / estimate lines kept as recoveries with a remark (needs migration 20261214190000);
 *   E3 every expense head migrated; E4 end = last saved month when Site Ledger has none, contracts widened to cover
 *   saved months and spreads (reason kept in the contract notes); E6 source ids and full values kept in remarks /
 *   notes, plus a source → target mapping; E7 the reimbursement breakdown kept in the month notes JSON is migrated
 *   line by line.
 */
import { createHash } from "node:crypto";

export const rid = (key) => {
  const h = createHash("md5").update(`pnl-sl-migration:v1:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const ym = (v) => {
  if (!v) return null;
  const m = String(v).match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : null;
};
const addMonths = (k, n) => {
  const [y, m] = k.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};
const siteCode = (s) => String(s.code).trim().slice(0, 40);
const money = (x) => Math.round(Number(x) * 100) / 100;
const REIMB = { reimbPf: "pf", reimbEsic: "esic", reimbMwHike: "mw_hike", reimbNhPh: "nh_ph", reimbGratuity: "gratuity", reimbBonus: "bonus", reimbArrears: "arrears" };
const BREAKDOWN_TYPE = { pf: "pf", esic: "esic", mwHike: "mw_hike", nhPh: "nh_ph", gratuity: "gratuity", bonus: "bonus", arrears: "arrears", other: "other" };
const RECOVERY = "Recovery / reversal (Site Ledger)";
/** Site Ledger keeps JSON in period notes: { audit:{updatedBy,updatedAt}, reimbursements:[{type,label,amount}], creditNoteRemark }. */
const parseNotes = (raw) => {
  if (!raw) return { text: null, json: null };
  try { const j = JSON.parse(raw); return j && typeof j === "object" && !Array.isArray(j) ? { text: null, json: j } : { text: String(raw), json: null }; } catch { return { text: String(raw), json: null }; }
};

/**
 * @param src   export JSON
 * @param call  (fn, args[]) => result of finance.<fn>(...args), as the signed-in administrator
 * @param read  named SELECTs the same user may run (RLS applies):
 *   siteCodes() → [{code}], library() → [{id, kind, name}], draftOf(contractId) → {id, row_version} | null,
 *   settingsVersion() → integer
 */
export async function migrate(src, { call, read, log = () => {} }) {
  const excluded = [];
  const mapping = [];
  const mapped = (table, sourceId, targetId) => mapping.push({ table, source_id: sourceId, target_id: targetId });
  const exclude = (kind, id, reason, amount = null) => excluded.push({ kind, id, reason, amount });
  const revHead = Object.fromEntries(src.rev_heads.map((h) => [h.id, h]));
  const childById = Object.fromEntries(src.children.map((c) => [c.id, c]));
  const parentById = Object.fromEntries(src.parents.map((p) => [p.id, p]));
  const sourceCodes = new Set(src.sites.map((s) => siteCode(s).toLowerCase()));

  // Pre-flight: the new P&L may only contain this migration's own sites.
  const foreign = (await read.siteCodes()).filter((r) => !sourceCodes.has(r.code.toLowerCase()));
  if (foreign.length) throw new Error(`The new P&L already has ${foreign.length} site(s) not from Site Ledger; stopping.`);


  // Library: parents and used children matched by name to the existing library, else created; repeated names kept apart.
  const lib = await read.library();
  const byName = (kind) => new Map(lib.filter((l) => l.kind === kind).map((l) => [l.name.trim().toLowerCase(), l.id]));
  const parentLib = {};
  const parentNames = byName("parent");
  for (const p of src.parents) {
    const key = p.label.trim().toLowerCase();
    if (parentNames.has(key)) parentLib[p.id] = parentNames.get(key), mapped("expense_parent_heads", p.id, parentNames.get(key));
    else {
      const r = await call("pnl_create_library_component", [rid(`parent:${p.id}`), "parent", p.label.trim(), null]);
      parentLib[p.id] = r.component.id;
      parentNames.set(key, r.component.id);
      mapped("expense_parent_heads", p.id, r.component.id);
    }
  }
  const childNames = byName("child");
  const claimed = new Set();
  const childLib = {};
  for (const c of src.children) {
    const base = c.label.trim();
    let name = base;
    for (let n = 2; claimed.has(name.toLowerCase()); n += 1) name = `${base} (${n})`;
    claimed.add(name.toLowerCase());
    if (childNames.has(name.toLowerCase())) childLib[c.id] = childNames.get(name.toLowerCase());
    else {
      const r = await call("pnl_create_library_component", [rid(`child:${c.id}`), "child", name, parentLib[c.parent] || null]);
      childLib[c.id] = r.component.id;
      childNames.set(name.toLowerCase(), r.component.id);
    }
    mapped("expense_child_heads", c.id, childLib[c.id]);
  }

  const out = { sites: {}, excluded };
  // Resume order: incomplete existing sites first (e.g. Nayara), then not-yet-migrated, then complete (replay).
  const existingCodes = new Set((await read.siteCodes()).map((r) => String(r.code).trim().toLowerCase()));
  const monthCountByCode = read.monthCountByCode ? await read.monthCountByCode() : {};
  const orderedSites = [...src.sites].sort((a, b) => {
    const ca = siteCode(a).toLowerCase();
    const cb = siteCode(b).toLowerCase();
    const rank = (c) => {
      if (!existingCodes.has(c)) return 1; // new
      if ((monthCountByCode[c] || 0) === 0) return 0; // incomplete existing
      return 2; // complete replay
    };
    const d = rank(ca) - rank(cb);
    return d !== 0 ? d : ca.localeCompare(cb);
  });
  for (const s of orderedSites) {
    const periods = src.periods.filter((p) => p.site === s.id).sort((a, b) => a.pk.localeCompare(b.pk));
    const allocs = src.allocs.filter((a) => a.site === s.id);
    const meta = s.meta || {};
    // E4: contract dates
    const slStart = ym(s.start);
    const slEnd = ym(s.end);
    const need = [...periods.map((p) => p.pk), ...allocs.flatMap((a) => [ym(a.start), a.mode === "fixed" ? addMonths(ym(a.start), a.months - 1) : ym(a.start)])].filter(Boolean).sort();
    const reasons = [];
    let start = slStart || need[0];
    let end = slEnd || periods[periods.length - 1]?.pk || need[need.length - 1] || start;
    if (!slStart) reasons.push(`no start date in Site Ledger; set to ${start}, the first saved month or spread`);
    if (!slEnd) reasons.push(`no end date in Site Ledger; set to ${end}, the last saved month`);
    if (need.length && need[0] < start) { reasons.push(`start moved from ${start} to ${need[0]} to cover saved months / spreads`); start = need[0]; }
    if (need.length && need[need.length - 1] > end) { reasons.push(`end moved from ${end} to ${need[need.length - 1]} to cover saved months / spreads`); end = need[need.length - 1]; }
    const datesFrom = slStart && slEnd ? "site_ledger" : "last_saved_month";
    const widened = reasons.some((r) => r.includes("moved"));
    if (!start || !end) { exclude("site", s.id, "no contract dates and no figures"); continue; }

    const longCode = String(s.code).trim().length > 40;
    if (longCode) exclude("site_code_shortened", s.id, "longer than 40 characters; full code kept in site remarks");
    const site = (await call("pnl_create_site", [rid(`site:${s.id}`), {
      code: siteCode(s), name: s.name, site_type: meta.siteType || "regular",
      remarks: `Migrated from Site Ledger. Site Ledger site id ${s.id}.${longCode ? ` Full code: ${String(s.code).trim()}.` : ""}`,
    }])).site;
    const fullNo = String(s.work_order_no || meta.ocNumber || s.code).trim();
    if (fullNo.length > 60) exclude("contract_no_shortened", s.id, "longer than 60 characters; full number kept in contract notes");
    const contract = (await call("pnl_create_contract", [rid(`contract:${s.id}`), site.id, {
      contract_no: fullNo.slice(0, 60), start_month: start, end_month: end, status: "active",
      use_default_structure: false,
      notes: [`Migrated from Site Ledger site id ${s.id}.`, reasons.length ? `Dates: ${reasons.join("; ")}.` : "Dates as in Site Ledger.",
        fullNo.length > 60 ? `Full work order / OC no.: ${fullNo}.` : ""].filter(Boolean).join(" ").slice(0, 2000),
    }])).contract;
    let cver = contract.row_version;
    mapped("sites", s.id, site.id);
    mapped("sites→contract", s.id, contract.id);

    // Components: the site's structure, then heads used by its figures/budget/spreads but missing from it.
    const rows = src.structure.filter((x) => x.site === s.id).sort((a, b) => a.sort - b.sort);
    const inStruct = new Set(rows.map((r) => r.child));
    const budget = src.budgets.find((b) => b.site === s.id);
    const extra = new Set([
      ...src.exp_lines.filter((l) => periods.some((p) => p.id === l.pe)).map((l) => l.child),
      ...(budget ? src.budget_exp.filter((l) => l.bv === budget.id).map((l) => l.child) : []),
      ...allocs.map((a) => a.child),
    ].filter((c) => !inStruct.has(c)));
    const pairs = [...rows.map((r) => ({ parent: r.parent, child: r.child })), ...[...extra].map((c) => ({ parent: childById[c]?.parent, child: c, added: true }))];
    const cc = {};
    const pcc = {};
    for (const p of pairs) {
      if (!parentById[p.parent]) { exclude("structure", `${s.id}:${p.child}`, "parent head missing"); continue; }
      if (!pcc[p.parent]) {
        const r = await call("pnl_add_contract_component", [rid(`cc-parent:${s.id}:${p.parent}`), contract.id, cver, { library_component_id: parentLib[p.parent] }]);
        pcc[p.parent] = r.component.id;
        cver = r.contract_version;
      }
      if (cc[p.child]) continue;
      const r = await call("pnl_add_contract_component", [rid(`cc-child:${s.id}:${p.child}`), contract.id, cver, { library_component_id: childLib[p.child], parent_id: pcc[p.parent] }]);
      cc[p.child] = r.component.id;
      cver = r.contract_version;
    }

    // Budget: one published version for the whole contract (D4: negative lines left out).
    if (budget) {
      const revenue = {};
      for (const l of src.budget_rev.filter((x) => x.bv === budget.id)) {
        const code = revHead[l.head]?.code;
        const type = code === "saleRevenue" ? "sale" : code === "creditNote" ? "credit_note" : REIMB[code] || code === "esicBill" ? "reimbursement" : null;
        if (!type) { exclude("budget_revenue_line", l.id, `unknown revenue head ${code}`, l.amount); continue; }
        if (Number(l.amount) < 0) { exclude("budget_revenue_line", l.id, "negative amount", l.amount); continue; }
        revenue[type] = money((revenue[type] || 0) + Number(l.amount));
      }
      const expenses = [];
      for (const l of src.budget_exp.filter((x) => x.bv === budget.id)) {
        if (Number(l.amount) === 0) continue;
        expenses.push({ component_id: cc[l.child], monthly_amount: money(l.amount), ...(Number(l.amount) < 0 ? { remarks: RECOVERY } : {}) });
      }
      const draft = await read.draftOf(contract.id);
      const v = (await call("pnl_save_budget_draft", [rid(`budget:${budget.id}`), contract.id, draft ? draft.row_version : 0, {
        effective_from_month: start, revenue, expenses, notes: `Site Ledger budget, effective from ${budget.eff}${budget.note ? ` — ${budget.note}` : ""}`.slice(0, 2000),
      }])).version;
      await call("pnl_publish_budget_version", [rid(`budget-publish:${budget.id}`), v.id, v.row_version]);
      mapped("budget_versions", budget.id, v.id);
    }

    for (const a of allocs) {
      const sched = await call("pnl_save_amortization_schedule", [rid(`alloc:${a.id}`), contract.id, null, null, {
        component_id: cc[a.child], description: (a.note || "Site Ledger spread").slice(0, 200), total_amount: money(a.total),
        start_month: ym(a.start), months: a.months, mode: a.mode,
      }]);
      mapped("cost_allocations", a.id, sched.schedule.id);
    }

    for (const p of periods) {
      const payload = { reimbursements: [], expenses: [] };
      const { text, json } = parseNotes(p.notes);
      const breakdown = (Array.isArray(json?.reimbursements) ? json.reimbursements : []).filter((r) => Number(r.amount) !== 0);
      const bSum = money(breakdown.reduce((x, r) => x + Number(r.amount), 0));
      const bOk = breakdown.length && breakdown.every((r) => Number(r.amount) > 0 && BREAKDOWN_TYPE[r.type]);
      let reimbLine = null;
      for (const l of src.rev_lines.filter((x) => x.pe === p.id)) {
        const code = revHead[l.head]?.code;
        if (Number(l.amount) < 0) { exclude("revenue_line", l.id, "negative amount", l.amount); continue; }
        if (code === "saleRevenue") payload.sale_revenue = money((payload.sale_revenue || 0) + Number(l.amount));
        else if (code === "creditNote") payload.credit_note = money((payload.credit_note || 0) + Number(l.amount));
        else if (REIMB[code]) payload.reimbursements.push({ type: REIMB[code], amount: money(l.amount) });
        else if (code === "esicBill") reimbLine = l;
        else exclude("revenue_line", l.id, `unknown revenue head ${code}`, l.amount);
      }
      // E7: the single "Reimbursement" line is replaced by its breakdown when the breakdown adds up to it exactly.
      if (reimbLine && bOk && bSum === money(reimbLine.amount)) {
        for (const r of breakdown) {
          const type = BREAKDOWN_TYPE[r.type];
          const label = String(r.label || "").trim() || (type === "other" ? "Other (no label in Site Ledger)" : "");
          payload.reimbursements.push({ type, amount: money(r.amount), ...(label ? { label: label.slice(0, 120) } : {}) });
        }
      } else if (reimbLine) {
        if (breakdown.length) exclude("reimbursement_breakdown_mismatch", p.id, `breakdown ${bSum} ≠ line ${reimbLine.amount}; kept as one line`, reimbLine.amount);
        payload.reimbursements.push({ type: "other", label: "Reimbursement (no breakdown in Site Ledger)", amount: money(reimbLine.amount) });
      } else if (Array.isArray(json?.reimbursements) && json.reimbursements.length) {
        if (bSum !== 0) exclude("reimbursement_breakdown_without_line", p.id, `breakdown of ${bSum} has no revenue line in Site Ledger`, bSum);
        else exclude("empty_reimbursement_breakdown", p.id, "breakdown adds up to 0 and has no revenue line; nothing to migrate", 0);
      }
      for (const l of src.exp_lines.filter((x) => x.pe === p.id)) {
        payload.expenses.push({ component_id: cc[l.child], amount: money(l.amount), ...(Number(l.amount) < 0 ? { remarks: RECOVERY } : {}) });
      }
      // E6: notes = source id + the user's own text + credit-note remark + last Site Ledger update (not raw JSON).
      const audit = json?.audit;
      payload.notes = [
        `Site Ledger period id ${p.id}.`,
        text,
        json?.creditNoteRemark ? `Credit note remark: ${json.creditNoteRemark}` : null,
        audit?.updatedAt ? `Last updated in Site Ledger${audit.updatedBy ? ` by ${audit.updatedBy}` : ""} at ${audit.updatedAt}.` : null,
      ].filter(Boolean).join("\n").slice(0, 2000);
      const saved = await call("pnl_save_monthly_figures", [rid(`month:${p.id}`), contract.id, p.pk, 0, payload]);
      mapped("period_entries", p.id, saved.month.id);
    }
    out.sites[s.id] = { siteId: site.id, contractId: contract.id, start, end, datesFrom, widened: !!widened };
    const msg = `site ${s.code}: ${periods.length} months (${Object.keys(out.sites).length}/${src.sites.length})`;
    log(msg);
    try { process.stdout.write(`${msg}\n`); } catch { /* ignore */ }
  }

  // Margin targets (approved: Site Ledger 12% / 6%). Always apply when present so a resume corrects 12/8 defaults.
  if (src.settings && src.settings.target_margin != null) {
    const target = Number(src.settings.target_margin);
    const warn = Number(src.settings.warn_margin);
    if (!(target > warn && warn >= 0)) throw new Error(`Invalid margin settings in export: target=${target} warn=${warn}`);
    await call("pnl_update_settings", [rid("settings:margin_targets"), await read.settingsVersion(), { target_margin_pct: target, warning_margin_pct: warn }]);
    log(`settings: target ${target}% / warn ${warn}%`);
  }
  out.mapping = mapping;
  return out;
}
