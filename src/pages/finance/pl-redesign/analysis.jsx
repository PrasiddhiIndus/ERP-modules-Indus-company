/**
 * P&L screens — shared helpers for the analysis views
 * (Components, Contracts & Budgets, Expense Allocation, Budget vs Actual).
 *
 * Everything reads the screen state (S) through calc.js. S is built from finance.pnl_* reads
 * (liveModel.js); nothing here writes anywhere, and nothing touches Site Ledger.
 */
import React from "react";
import {
  allMonthsOf, amortizedActual, childrenOf, compActual, compAmortized, compMonthEstimate, directActual,
  figFor, inr, monthEstimates, monthLabel, monthsBetween, totalRevenue,
} from "./calc";

/** Every month from `from` to `to` inclusive, as { key, label }. */
export const monthsInRange = (from, to) => {
  const out = [];
  if (!from || !to || to < from) return out;
  let [y, m] = from.split("-").map(Number);
  for (let i = 0; i < monthsBetween(from, to); i += 1) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ key, label: monthLabel(key) });
    if (m === 12) { y += 1; m = 1; } else m += 1;
  }
  return out;
};
export const hasFigures = (S, siteId, mk) => !!(S.figures[siteId] && S.figures[siteId][mk]);

/**
 * Budget vs actual for one site over a range. Budget is counted only for months that have figures,
 * so a month with no entry never shows as "under budget".
 */
export function siteBva(S, site, months) {
  const reported = months.filter((m) => hasFigures(S, site.id, m.key));
  const act = { revenue: 0, direct: 0, amort: 0 };
  reported.forEach((m) => {
    const fig = figFor(S, site.id, m.key);
    act.revenue += totalRevenue(fig);
    act.direct += directActual(site, fig);
    act.amort += amortizedActual(site, m.key);
  });
  act.expense = act.direct + act.amort;
  act.profit = act.revenue - act.expense;
  act.margin = act.revenue > 0 ? (act.profit / act.revenue) * 100 : 0;
  const bud = reported.reduce((b, m) => {
    const e = monthEstimates(site, m.key);
    return { revenue: b.revenue + e.revenue, expense: b.expense + e.expense };
  }, { revenue: 0, expense: 0 });
  bud.profit = bud.revenue - bud.expense;
  bud.margin = bud.revenue > 0 ? (bud.profit / bud.revenue) * 100 : 0;
  return { reported, act, bud };
}

/** Component-level budget vs actual (parents roll up their children). */
export function compBva(S, site, comp, reported) {
  let budget = 0;
  let actual = 0;
  let amort = 0;
  reported.forEach((m) => {
    budget += compMonthEstimate(site, comp, m.key);
    actual += compActual(site, figFor(S, site.id, m.key), comp);
    const a = compAmortized(site, comp, m.key);
    amort += a;
    actual += a;
  });
  return { budget, actual, amort };
}

export const topParents = (site) => childrenOf(site, null);

/** Over/under status. lowerIsBetter for expenses. Within ±2% counts as on budget. */
export function budgetState(actual, budget, lowerIsBetter = false) {
  if (!budget) return { cls: "muted", label: "No budget" };
  const pct = ((actual - budget) / Math.abs(budget)) * 100;
  if (Math.abs(pct) <= 2) return { cls: "neutral", label: "On budget" };
  const above = actual > budget;
  if (lowerIsBetter) return above ? { cls: "bad", label: "Over budget" } : { cls: "ok", label: "Under budget" };
  return above ? { cls: "ok", label: "Above budget" } : { cls: "bad", label: "Below budget" };
}

export function BudgetPill({ actual, budget, lowerIsBetter }) {
  const st = budgetState(actual, budget, lowerIsBetter);
  return <span className={`plr-pill ${st.cls}`}>{st.label}</span>;
}

/** Signed variance (actual − budget) with %, coloured favourable / unfavourable. */
export function Variance({ actual, budget, lowerIsBetter = false }) {
  if (!budget) return <span className="muted">—</span>;
  const v = actual - budget;
  const pct = (v / Math.abs(budget)) * 100;
  const fav = lowerIsBetter ? v <= 0 : v >= 0;
  return (
    <span className={fav ? "pos" : "neg"} style={{ whiteSpace: "nowrap" }}>
      {v >= 0 ? "+" : "−"}{inr(v)} <span className="small">({pct >= 0 ? "+" : "−"}{Math.abs(pct).toFixed(1)}%)</span>
    </span>
  );
}

export function MonthRange({ S, from, to, onFrom, onTo }) {
  const ALL_MONTHS = allMonthsOf(S);
  return (
    <>
      <div className="plr-field">
        <label>From</label>
        <select className="plr-input" value={from} onChange={(e) => onFrom(e.target.value)}>
          {ALL_MONTHS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
        </select>
      </div>
      <div className="plr-field">
        <label>To</label>
        <select className="plr-input" value={to} onChange={(e) => onTo(e.target.value)}>
          {ALL_MONTHS.filter((m) => m.key >= from).map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
        </select>
      </div>
    </>
  );
}

const csvCell = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Download a CSV of what is on screen (local file only — nothing is sent anywhere). */
export function downloadCsv(name, rows) {
  const csv = [`# P&L (read-only testing) — exported ${new Date().toISOString()}`, ...rows.map((r) => r.map(csvCell).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pnl-${name}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Default analysis range: the months that have saved figures, else the selected financial year. */
export function defaultRange(S) {
  const keys = Object.values(S.figures || {}).flatMap((f) => Object.keys(f || {})).sort();
  if (keys.length) return { from: keys[0], to: keys[keys.length - 1] };
  const fy = allMonthsOf({ fyList: [S.ui.enterFigures.fy] });
  return { from: fy[0].key, to: fy[11].key };
}
