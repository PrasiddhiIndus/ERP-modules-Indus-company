/**
 * Client-side checks that mirror the backend's rules, so a form can show the problem next to the
 * field before anything is sent. The backend checks everything again; these never replace it.
 *
 * Money: at most 2 decimals, 0 or more, below 10^16 (numeric(18,2)). Amounts are sent as JSON
 * numbers parsed from what the user typed; the backend stores them as exact numeric(18,2).
 */

import { REIMB_LABELS } from "./liveModel";

const MONEY_RE = /^\d{1,16}(\.\d{1,2})?$/;

/** Returns an error message, or "" when the value is a valid amount. Empty counts as 0. */
export function moneyError(raw, { label = "Amount", allowEmpty = true, allowNegative = false } = {}) {
  let s = String(raw ?? "").trim();
  if (!s) return allowEmpty ? "" : `${label} is required.`;
  if (s.startsWith("-") && !allowNegative) return `${label} must be 0 or more.`;
  if (allowNegative && s.startsWith("-")) s = s.slice(1);
  if (!/^\d*\.?\d*$/.test(s)) return `${label} must be a number.`;
  if (!MONEY_RE.test(s.startsWith(".") ? `0${s}` : s)) {
    return /\.\d{3,}$/.test(s) ? `${label} can have at most 2 decimals.` : `${label} is too large.`;
  }
  return "";
}

/**
 * Expense / estimate lines only (migration 20261214190000): a negative amount is a recovery or reversal and needs a
 * remark, exactly as the database requires. Every other amount stays 0 or more.
 */
export function expenseAmountError(raw, remarks, label) {
  const e = moneyError(raw, { label, allowNegative: true });
  if (e) return e;
  return String(raw ?? "").trim().startsWith("-") && Number(raw) !== 0 && !String(remarks ?? "").trim()
    ? `A negative ${label.toLowerCase()} (a recovery or reversal) needs a remark.` : "";
}

/** Parse a validated amount ("" → 0). Throws on an invalid value so it can never be sent by mistake. */
export function toMoney(raw, label = "Amount") {
  const err = moneyError(raw, { label });
  if (err) throw new Error(err);
  const s = String(raw ?? "").trim();
  return s ? Number(s) : 0;
}

/** Percentage 0–100 with at most 2 decimals. */
export function percentError(raw, label = "Percentage") {
  const err = moneyError(raw, { label, allowEmpty: false });
  if (err) return err;
  return Number(raw) > 100 ? `${label} must be at most 100.` : "";
}

export function marginsError(target, warning) {
  const e = percentError(target, "Target margin") || percentError(warning, "Warning margin");
  if (e) return e;
  return Number(warning) >= Number(target) ? "Warning margin must be below the target margin." : "";
}

/** Site code rule of finance.pnl_sites.code. */
export function siteCodeError(code) {
  const s = String(code ?? "").trim();
  if (!s) return "Site code is required.";
  return /^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$/.test(s) ? "" : "Use up to 40 letters, digits, or _ . / - (starting with a letter or digit).";
}

export function textError(raw, { label, required = false, max }) {
  const s = String(raw ?? "").trim();
  if (required && !s) return `${label} is required.`;
  if (max && s.length > max) return `${label} can be at most ${max} characters.`;
  return "";
}

/** "YYYY-MM" month checks. */
export const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ""));
export function windowError(start, end) {
  if (!isMonth(start)) return "Choose the start month.";
  if (!isMonth(end)) return "Choose the end month.";
  return end < start ? "The end month must not be before the start month." : "";
}

/** Backend reimbursement codes and their screen labels (one table: liveModel.REIMB_LABELS). */
export const REIMBURSEMENT_TYPES = Object.entries(REIMB_LABELS).map(([code, label]) => ({ code, label }));
export const reimbursementCode = (labelOrCode) =>
  (REIMBURSEMENT_TYPES.find((t) => t.code === labelOrCode || t.label === labelOrCode) || { code: "other" }).code;

/**
 * Payload for finance.pnl_save_monthly_figures from the screen's month form.
 * fig: { saleRevenue, creditNote, reimbursements: [{ type, label, amount }], actuals: { compId: amount }, remarks: { compId: text }, notes }
 * expenseIds: child components to send (every child shown on the form; 0 with no remarks removes a line).
 * Returns { payload, errors } — errors keyed by field; payload is null when there are errors.
 */
export function monthlyFiguresPayload(fig, expenseIds) {
  const errors = {};
  const money = (key, raw, label) => {
    const e = moneyError(raw, { label });
    if (e) errors[key] = e;
    return e ? 0 : Number(String(raw ?? "").trim() || 0);
  };
  const payload = {
    sale_revenue: money("sale_revenue", fig.saleRevenue, "Sale revenue"),
    credit_note: money("credit_note", fig.creditNote, "Credit note"),
    reimbursements: (fig.reimbursements || []).map((r, i) => {
      const type = reimbursementCode(r.type);
      const label = String(r.label ?? "").trim();
      if (type === "other" && !label) errors[`reimbursements.${i}.label`] = "Describe the “Other” reimbursement.";
      const le = textError(label, { label: "Description", max: 120 });
      if (le) errors[`reimbursements.${i}.label`] = le;
      return { type, amount: money(`reimbursements.${i}.amount`, r.amount, "Reimbursement"), ...(label ? { label } : {}) };
    }),
    expenses: expenseIds.map((id) => {
      const remarks = String(fig.remarks?.[id] ?? "").trim();
      const re = textError(remarks, { label: "Remarks", max: 500 });
      if (re) errors[`expenses.${id}.remarks`] = re;
      const ae = expenseAmountError(fig.actuals?.[id], remarks, "Expense");
      if (ae) errors[`expenses.${id}`] = ae;
      return { component_id: id, amount: ae ? 0 : Number(String(fig.actuals?.[id] ?? "").trim() || 0), ...(remarks ? { remarks } : {}) };
    }),
  };
  const ne = textError(fig.notes, { label: "Notes", max: 2000 });
  if (ne) errors.notes = ne;
  if (fig.notes != null) payload.notes = String(fig.notes).trim() || null;
  return Object.keys(errors).length ? { payload: null, errors } : { payload, errors };
}

/**
 * Payload for finance.pnl_save_budget_draft. draft: { effectiveFrom, notes, revenue: {sale, reimbursement, credit_note},
 * expenses: { compId: { amount, remarks } } }; expenseIds: every child component of the contract.
 */
export function budgetDraftPayload(draft, expenseIds) {
  const errors = {};
  const money = (key, raw, label) => {
    const e = moneyError(raw, { label });
    if (e) errors[key] = e;
    return e ? 0 : Number(String(raw ?? "").trim() || 0);
  };
  if (!isMonth(draft.effectiveFrom)) errors.effective_from_month = "Choose the month this estimate takes effect.";
  const payload = {
    effective_from_month: draft.effectiveFrom,
    notes: String(draft.notes ?? "").trim() || null,
    revenue: {
      sale: money("revenue.sale", draft.revenue?.sale, "Estimated sale"),
      reimbursement: money("revenue.reimbursement", draft.revenue?.reimbursement, "Estimated reimbursement"),
      credit_note: money("revenue.credit_note", draft.revenue?.credit_note, "Estimated credit note"),
    },
    expenses: expenseIds.map((id) => {
      const line = draft.expenses?.[id] || {};
      const remarks = String(line.remarks ?? "").trim();
      const re = textError(remarks, { label: "Remarks", max: 500 });
      if (re) errors[`expenses.${id}.remarks`] = re;
      const ae = expenseAmountError(line.amount, remarks, "Monthly estimate");
      if (ae) errors[`expenses.${id}`] = ae;
      return { component_id: id, monthly_amount: ae ? 0 : Number(String(line.amount ?? "").trim() || 0), ...(remarks ? { remarks } : {}) };
    }),
  };
  const ne = textError(draft.notes, { label: "Notes", max: 2000 });
  if (ne) errors.notes = ne;
  return Object.keys(errors).length ? { payload: null, errors } : { payload, errors };
}
