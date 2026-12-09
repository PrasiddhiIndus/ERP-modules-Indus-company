/**
 * P&L Redesign prototype — calculation model.
 *
 * Pure functions over the prototype's local mock state (S). Ported from the
 * redesign reference so every view (Dashboard, Workspace, Enter Figures, Reports)
 * shares one formula stack. Not used by, and does not change, the live P&L.
 */
import { FY_LIST, MONTH_LABELS } from "./mockData";

export const num = (v) => {
  const n = parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
};
export const inr = (n) => "₹" + Math.abs(Math.round(num(n))).toLocaleString("en-IN");
export const inrSigned = (n) => (num(n) < 0 ? "-" : "") + inr(n);
export const fmtPct = (n) => (num(n) >= 0 ? "" : "-") + Math.abs(num(n)).toFixed(1) + "%";

/* ───────── months ───────── */
export function fyMonths(fy) {
  const y0 = parseInt(fy.slice(0, 4), 10);
  return MONTH_LABELS.map((label, i) => {
    const m = ((3 + i) % 12) + 1;
    const y = y0 + (i >= 9 ? 1 : 0);
    return { key: `${y}-${String(m).padStart(2, "0")}`, label: `${label} ${y}` };
  });
}
export function monthLabel(key) {
  for (const fy of FY_LIST) {
    const found = fyMonths(fy).find((m) => m.key === key);
    if (found) return found.label;
  }
  const [y, m] = String(key || "").split("-").map(Number);
  if (y && m) return `${MONTH_LABELS[(m + 8) % 12]} ${y}`;
  return key;
}
function nextMonth(y, m) {
  return m === 12 ? [y + 1, 1] : [y, m + 1];
}
const startKeyOf = (site) => (site.contractStart || site.contractDate || "2025-04-01").slice(0, 7);

/* ───────── tree ───────── */
export const activeComps = (site) => site.components.filter((c) => !c.removed);
export const childrenOf = (site, parentId) =>
  activeComps(site)
    .filter((c) => (c.parentId || null) === (parentId || null))
    .sort((a, b) => a.order - b.order);
export const hasChildren = (site, id) => activeComps(site).some((c) => c.parentId === id);
export const leafComponents = (site) => {
  const list = activeComps(site);
  return list.filter((c) => !list.some((x) => x.parentId === c.id));
};
export const getSite = (S, id) => S.sites.find((s) => s.id === id);
export const getSiteGroupVersions = (S, group) => S.sites.filter((s) => (s.siteGroup || s.id) === group);

export function flattenTree(site) {
  const list = activeComps(site);
  const out = [];
  (function walk(parentId, depth) {
    list
      .filter((c) => (c.parentId || null) === parentId)
      .sort((a, b) => a.order - b.order)
      .forEach((c) => {
        out.push({ comp: c, depth });
        walk(c.id, depth + 1);
      });
  })(null, 0);
  return out;
}
export function visibleTree(site, collapsed) {
  const out = [];
  const stack = [];
  for (const item of flattenTree(site)) {
    while (stack.length && stack[stack.length - 1] >= item.depth) stack.pop();
    if (stack.length) continue;
    out.push(item);
    if (hasChildren(site, item.comp.id) && collapsed[item.comp.id]) stack.push(item.depth);
  }
  return out;
}
export function componentHasFigures(S, siteId, compId) {
  return Object.values(S.figures[siteId] || {}).some((f) => f.actuals && num(f.actuals[compId]) !== 0);
}

/* ───────── contract ───────── */
export function contractMonths(site) {
  const start = site.contractStart || site.contractDate || "2025-04-01";
  const end = site.contractEnd || "2026-03-31";
  const [sy, sm] = start.slice(0, 7).split("-").map(Number);
  const [ey, em] = end.slice(0, 7).split("-").map(Number);
  return Math.max(1, (ey - sy) * 12 + (em - sm) + 1);
}

/* ───────── spreads ───────── */
export const spreadMonthlyAmount = (sp) => (sp.months > 0 ? num(sp.totalAmount) / sp.months : 0);
export function spreadMonthsList(sp) {
  const [y0, m0] = sp.startMonth.split("-").map(Number);
  const out = [];
  for (let i = 0; i < sp.months; i++) {
    const m = m0 + i;
    const y = y0 + Math.floor((m - 1) / 12);
    out.push(`${y}-${String(((m - 1) % 12) + 1).padStart(2, "0")}`);
  }
  return out;
}
export const spreadCoversMonth = (sp, mk) => spreadMonthsList(sp).includes(mk);
const linkedSpreads = (site, compId) => (site.spreads || []).filter((sp) => sp.componentId === compId);
const componentSpreadTotal = (site, compId) => linkedSpreads(site, compId).reduce((s, sp) => s + num(sp.totalAmount), 0);
const componentAmortizedForMonth = (site, compId, mk) =>
  linkedSpreads(site, compId)
    .filter((sp) => sp.active && spreadCoversMonth(sp, mk))
    .reduce((s, sp) => s + spreadMonthlyAmount(sp), 0);

/* ───────── component roll-ups (parents = Σ children, no double counting) ───────── */
export function compEstimate(site, comp) {
  const kids = childrenOf(site, comp.id);
  return kids.length ? kids.reduce((s, k) => s + compEstimate(site, k), 0) : num(comp.estimate);
}
export function compSpreadTotal(site, comp) {
  const kids = childrenOf(site, comp.id);
  return kids.length ? kids.reduce((s, k) => s + compSpreadTotal(site, k), 0) : componentSpreadTotal(site, comp.id);
}
export function compActual(site, fig, comp) {
  const kids = childrenOf(site, comp.id);
  return kids.length ? kids.reduce((s, k) => s + compActual(site, fig, k), 0) : num((fig.actuals || {})[comp.id]);
}
export function compAmortized(site, comp, mk) {
  const kids = childrenOf(site, comp.id);
  return kids.length ? kids.reduce((s, k) => s + compAmortized(site, k, mk), 0) : componentAmortizedForMonth(site, comp.id, mk);
}

/* ───────── site roll-ups ───────── */
export const siteDirectBudget = (site) => childrenOf(site, null).reduce((s, c) => s + compEstimate(site, c), 0);
export const siteSpreadBudget = (site) => childrenOf(site, null).reduce((s, c) => s + compSpreadTotal(site, c), 0);
export const siteBudget = (site) => siteDirectBudget(site) + siteSpreadBudget(site);
export const directActual = (site, fig) => childrenOf(site, null).reduce((s, c) => s + compActual(site, fig, c), 0);
export const amortizedActual = (site, mk) => childrenOf(site, null).reduce((s, c) => s + compAmortized(site, c, mk), 0);

/* ───────── figures ───────── */
export const emptyFig = () => ({ saleRevenue: 0, creditNote: 0, reimbursements: [], actuals: {}, revision: 0, savedAt: null });
/** Ensure the figure record for a site/month exists on a draft state and return it. */
export function ensureFig(d, siteId, month) {
  if (!d.figures[siteId]) d.figures[siteId] = {};
  if (!d.figures[siteId][month]) d.figures[siteId][month] = emptyFig();
  const f = d.figures[siteId][month];
  if (!Array.isArray(f.reimbursements)) f.reimbursements = [];
  if (!f.actuals) f.actuals = {};
  return f;
}
export const figFor = (S, siteId, mk) => (S.figures[siteId] && S.figures[siteId][mk]) || emptyFig();
export const totalReimbursements = (fig) => (fig.reimbursements || []).reduce((s, r) => s + num(r.amount), 0);
export const totalRevenue = (fig) => num(fig.saleRevenue) + totalReimbursements(fig) - num(fig.creditNote);

/* ───────── cumulative (contract-to-date) ───────── */
export function cumulativeDirectActual(S, site, mk) {
  const startKey = startKeyOf(site);
  const figs = S.figures[site.id] || {};
  return Object.keys(figs)
    .filter((k) => k >= startKey && k <= mk)
    .reduce((t, k) => t + directActual(site, figs[k]), 0);
}
export function cumulativeAmortizedActual(site, mk) {
  let [y, m] = startKeyOf(site).split("-").map(Number);
  const [ey, em] = mk.split("-").map(Number);
  let total = 0;
  while (y < ey || (y === ey && m <= em)) {
    total += amortizedActual(site, `${y}-${String(m).padStart(2, "0")}`);
    [y, m] = nextMonth(y, m);
  }
  return total;
}
export function cumulativeDirectForComp(S, site, compId, mk) {
  const startKey = startKeyOf(site);
  const figs = S.figures[site.id] || {};
  return Object.keys(figs)
    .filter((k) => k >= startKey && k <= mk)
    .reduce((t, k) => t + num((figs[k].actuals || {})[compId]), 0);
}
export function cumulativeActualForComp(S, site, comp, mk) {
  const kids = childrenOf(site, comp.id);
  if (kids.length) return kids.reduce((s, k) => s + cumulativeActualForComp(S, site, k, mk), 0);
  return cumulativeDirectForComp(S, site, comp.id, mk);
}
export function cumulativeAmortForComp(site, comp, mk) {
  let [y, m] = startKeyOf(site).split("-").map(Number);
  const [ey, em] = mk.split("-").map(Number);
  let total = 0;
  while (y < ey || (y === ey && m <= em)) {
    total += compAmortized(site, comp, `${y}-${String(m).padStart(2, "0")}`);
    [y, m] = nextMonth(y, m);
  }
  return total;
}

/* ───────── unified summary ───────── */
export function financialSummary(S, site, fig, mk) {
  const revenue = totalRevenue(fig);
  const direct = directActual(site, fig);
  const amort = amortizedActual(site, mk);
  const totalExp = direct + amort;
  const directBudget = siteDirectBudget(site);
  const spreadBudget = siteSpreadBudget(site);
  const totalBudget = directBudget + spreadBudget;
  const ctdDirect = cumulativeDirectActual(S, site, mk);
  const ctdAmort = cumulativeAmortizedActual(site, mk);
  const ctdTotal = ctdDirect + ctdAmort;
  const profit = revenue - totalExp;
  const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
  const estRev = num(site.estimatedRevenue);
  const estProfit = estRev - totalBudget;
  const estMargin = estRev > 0 ? (estProfit / estRev) * 100 : 0;
  const monthlyEst = totalBudget / Math.max(1, contractMonths(site));
  return {
    revenue, direct, amort, totalExp,
    directBudget, spreadBudget, totalBudget,
    ctdDirect, ctdAmort, ctdTotal,
    profit, margin,
    contractVariance: totalBudget - ctdTotal,
    estRev, estProfit, estMargin,
    monthlyEst,
    monthlyVariance: monthlyEst - totalExp,
  };
}

export function marginStatus(settings, margin) {
  const { target, warning } = settings.margins;
  if (margin >= target) return { cls: "ok", label: "On Target" };
  if (margin >= warning) return { cls: "warn", label: "Warning" };
  return { cls: "bad", label: "Below Warning" };
}
