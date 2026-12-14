/**
 * Source (Site Ledger export) vs target (new P&L rows) reconciliation, shared by the PGlite dry run
 * (tests/pnlSiteLedgerMigration.test.js) and the production runner (scripts/pnl-migration/run.mjs).
 * All money is compared in paise (integers).
 */
import { createHash } from "node:crypto";

export const TARGET_TABLES = {
  pnl_sites: "id,code",
  pnl_contracts: "id,site_id",
  pnl_monthly_figures: "id,contract_id,period_month",
  pnl_revenue_lines: "monthly_figure_id,line_type,amount",
  pnl_expense_lines: "monthly_figure_id,amount",
  pnl_amortization_schedules: "id,total_amount",
  pnl_amortization_installments: "amount",
  pnl_budget_revenue_lines: "monthly_amount",
  pnl_budget_expense_lines: "monthly_amount",
};

const paise = (v) => Math.round(Number(v) * 100);
const code40 = (c) => String(c).trim().slice(0, 40);
const sum = (rows, f) => rows.reduce((x, r) => x + paise(r[f]), 0);

export const exportHash = (text) => createHash("sha256").update(text).digest("hex");

/** The export as written by `supabase db query --linked -f scripts/pnl-migration/export.sql` ({rows:[{v}]}) or plain. */
export function parseExport(text) {
  const j = JSON.parse(String(text).replace(/^\uFEFF/, ""));
  const v = j && Array.isArray(j.rows) ? j.rows[0]?.v : j;
  return typeof v === "string" ? JSON.parse(v) : v;
}

/** Per "code|YYYY-MM": { sale, credit, reimb, exp } in paise. */
export function sourceTotals(src) {
  const head = Object.fromEntries(src.rev_heads.map((h) => [h.id, h.code]));
  const site = Object.fromEntries(src.sites.map((x) => [x.id, code40(x.code)]));
  const pe = Object.fromEntries(src.periods.map((p) => [p.id, `${site[p.site]}|${p.pk}`]));
  const t = {};
  const add = (k, f, v) => { t[k] ||= { sale: 0, credit: 0, reimb: 0, exp: 0 }; t[k][f] += paise(v); };
  for (const p of src.periods) add(pe[p.id], "sale", 0);
  for (const l of src.rev_lines) add(pe[l.pe], head[l.head] === "saleRevenue" ? "sale" : head[l.head] === "creditNote" ? "credit" : "reimb", l.amount);
  for (const l of src.exp_lines) add(pe[l.pe], "exp", l.amount);
  return t;
}

/** tables: { pnl_sites: [...], ... } with the columns of TARGET_TABLES. */
export function targetTotals(tables) {
  const code = Object.fromEntries(tables.pnl_sites.map((s) => [s.id, s.code]));
  const siteOf = Object.fromEntries(tables.pnl_contracts.map((c) => [c.id, c.site_id]));
  const key = Object.fromEntries(tables.pnl_monthly_figures.map((m) => [m.id, `${code[siteOf[m.contract_id]]}|${String(m.period_month).slice(0, 7)}`]));
  const t = {};
  const add = (k, f, v) => { t[k] ||= { sale: 0, credit: 0, reimb: 0, exp: 0 }; t[k][f] += paise(v); };
  for (const m of tables.pnl_monthly_figures) add(key[m.id], "sale", 0);
  for (const l of tables.pnl_revenue_lines) {
    const f = l.line_type === "sale" ? "sale" : l.line_type === "credit_note" ? "credit" : l.line_type === "reimbursement" ? "reimb" : null;
    if (f) add(key[l.monthly_figure_id], f, l.amount);
  }
  for (const l of tables.pnl_expense_lines) add(key[l.monthly_figure_id], "exp", l.amount);
  return t;
}

/** Full reconciliation. `excluded` = migrate()'s list; only these kinds are acceptable. */
export function reconcile(src, tables, excluded = []) {
  const s = sourceTotals(src);
  const t = targetTotals(tables);
  const diffs = [];
  for (const k of new Set([...Object.keys(s), ...Object.keys(t)])) {
    for (const f of ["sale", "credit", "reimb", "exp"]) {
      const a = s[k]?.[f] ?? null;
      const b = t[k]?.[f] ?? null;
      if (a !== b) diffs.push({ key: k, field: f, source: a, target: b });
    }
  }
  const tot = (o, f) => Object.values(o).reduce((x, v) => x + v[f], 0) / 100;
  const ACCEPTED = ["empty_reimbursement_breakdown", "contract_no_shortened", "site_code_shortened"];
  const budget = {
    source_revenue: sum(src.budget_rev.filter((l) => Number(l.amount) >= 0), "amount") / 100,
    target_revenue: sum(tables.pnl_budget_revenue_lines, "monthly_amount") / 100,
    source_expense: sum(src.budget_exp, "amount") / 100,
    target_expense: sum(tables.pnl_budget_expense_lines, "monthly_amount") / 100,
  };
  const spreads = { source: sum(src.allocs, "total") / 100, target: sum(tables.pnl_amortization_installments, "amount") / 100,
    source_count: src.allocs.length, target_count: tables.pnl_amortization_schedules.length };
  const counts = { sites: [src.sites.length, tables.pnl_sites.length], months: [src.periods.length, tables.pnl_monthly_figures.length] };
  const problems = [
    ...diffs.map((d) => `difference ${d.key} ${d.field}: source ${d.source} target ${d.target}`),
    ...(budget.source_revenue !== budget.target_revenue ? ["budget revenue differs"] : []),
    ...(budget.source_expense !== budget.target_expense ? ["budget expense differs"] : []),
    ...(spreads.source !== spreads.target || spreads.source_count !== spreads.target_count ? ["spreads differ"] : []),
    ...Object.entries(counts).filter(([, [a, b]]) => a !== b).map(([k, [a, b]]) => `${k}: source ${a} target ${b}`),
    ...excluded.filter((e) => !ACCEPTED.includes(e.kind)).map((e) => `excluded ${e.kind}: ${e.reason}`),
  ];
  return {
    ok: problems.length === 0,
    problems,
    counts,
    source: { sale: tot(s, "sale"), credit: tot(s, "credit"), reimb: tot(s, "reimb"), exp: tot(s, "exp"), zero_expense_lines_not_kept: src.exp_zero_count },
    target: { sale: tot(t, "sale"), credit: tot(t, "credit"), reimb: tot(t, "reimb"), exp: tot(t, "exp") },
    budget,
    spreads,
    excluded: excluded.reduce((o, e) => { o[`${e.kind}: ${e.reason}`] = (o[`${e.kind}: ${e.reason}`] || 0) + 1; return o; }, {}),
    differences: diffs,
  };
}
