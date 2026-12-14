/**
 * Form state for the P&L editors, kept apart from the screens so the save rules can be tested.
 *
 * Two rules protect other users' work (concurrency / data-integrity audit, 13 Dec 2026):
 *  1. A form remembers the version it was opened at, and saves with that version — never with the
 *     version of whatever data happens to be loaded when Save is clicked. A change made by someone
 *     else after the form opened is then a conflict, not a silent overwrite.
 *  2. Monthly figures send only the fields this user changed. After a conflict, "Keep my entries"
 *     lays those changes over the latest saved month, so fields the user did not touch keep the
 *     other user's values (and the screen shows them before the next Save).
 */
import { reimbursementCode } from "./validation.js";

const str = (v) => (v === null || v === undefined || Number(v) === 0 ? "" : String(v));
const num = (v) => {
  const n = Number(String(v ?? "").trim() || 0);
  return Number.isFinite(n) ? n : String(v);
};
const txt = (v) => String(v ?? "").trim();
let lineSeq = 0;

/* ── Monthly figures ── */

/** Form (strings, as typed) of a saved month from the screen model (or of an empty month). */
export function monthFormOf(fig) {
  return {
    saleRevenue: str(fig?.saleRevenue),
    creditNote: str(fig?.creditNote),
    reimbursements: (fig?.reimbursements || []).map((r) => ({
      key: `r${++lineSeq}`, type: reimbursementCode(r.type), label: r.label || "", amount: str(r.amount),
    })),
    actuals: Object.fromEntries(Object.entries(fig?.actuals || {}).map(([k, v]) => [k, str(v)])),
    remarks: { ...(fig?.remarks || {}) },
    notes: fig?.notes || "",
  };
}

/** A new month draft: the saved month, its revision, and an untouched copy to compare against. */
export function newMonthDraft(saved) {
  return { revision: saved?.revision || 0, base: monthFormOf(saved), form: monthFormOf(saved) };
}

const reimbKey = (list) => JSON.stringify((list || []).map((r) => [reimbursementCode(r.type), txt(r.label), num(r.amount)]));

/** What the user changed: { sale, credit, reimbursements, notes, expenses: [component ids] }. */
export function monthChanges(base, form) {
  const ids = new Set([...Object.keys(base.actuals || {}), ...Object.keys(form.actuals || {}),
    ...Object.keys(base.remarks || {}), ...Object.keys(form.remarks || {})]);
  return {
    sale: num(base.saleRevenue) !== num(form.saleRevenue),
    credit: num(base.creditNote) !== num(form.creditNote),
    reimbursements: reimbKey(base.reimbursements) !== reimbKey(form.reimbursements),
    notes: txt(base.notes) !== txt(form.notes),
    expenses: [...ids].filter((id) => num(base.actuals?.[id]) !== num(form.actuals?.[id]) || txt(base.remarks?.[id]) !== txt(form.remarks?.[id])),
  };
}

export const hasMonthChanges = (c) => c.sale || c.credit || c.reimbursements || c.notes || c.expenses.length > 0;

/**
 * What actions.saveMonth needs: the form, the ids of lines already saved (a retired item may
 * still take a value where the month has a line for it), and the changed fields only.
 */
export function monthSavePayload(draft) {
  const savedLineIds = [...new Set(Object.keys(draft.base.actuals || {}).concat(Object.keys(draft.base.remarks || {})))];
  return { fig: { ...draft.form, savedLineIds, changes: monthChanges(draft.base, draft.form) } };
}

/** "Keep my entries": the latest saved month with this user's changes on top, at the latest revision. */
export function rebaseMonthDraft(draft, latest) {
  const c = monthChanges(draft.base, draft.form);
  const base = monthFormOf(latest);
  const form = monthFormOf(latest);
  if (c.sale) form.saleRevenue = draft.form.saleRevenue;
  if (c.credit) form.creditNote = draft.form.creditNote;
  if (c.reimbursements) form.reimbursements = draft.form.reimbursements.map((r) => ({ ...r }));
  if (c.notes) form.notes = draft.form.notes;
  for (const id of c.expenses) {
    form.actuals[id] = draft.form.actuals?.[id] ?? "";
    form.remarks[id] = draft.form.remarks?.[id] ?? "";
  }
  return { revision: latest?.revision || 0, base, form };
}

/** Narrow a full monthly payload to the changed fields (keys left out are not changed by the RPC). */
export function onlyChanged(payload, changes) {
  if (!changes) return payload;
  const out = {};
  if (changes.sale) out.sale_revenue = payload.sale_revenue;
  if (changes.credit) out.credit_note = payload.credit_note;
  if (changes.reimbursements) out.reimbursements = payload.reimbursements;
  if (changes.notes && "notes" in payload) out.notes = payload.notes;
  if (changes.expenses.length) {
    const want = new Set(changes.expenses);
    const ex = payload.expenses.filter((e) => want.has(e.component_id));
    if (ex.length) out.expenses = ex;
  }
  return out;
}

/* ── Budget estimate editor ── */

const activeChildren = (site) => site.components.filter((c) => c.parentId && !c.retired);

/** Default effective month of a new estimate (as the Site Setup screen has always chosen it). */
export const nextMonth = (key) => {
  let [y, m] = key.split("-").map(Number);
  if (m === 12) { y += 1; m = 1; } else m += 1;
  return `${y}-${String(m).padStart(2, "0")}`;
};
const nowMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** First month a new estimate may take effect: the contract start (first version), else this month, after the last closed month. */
export function defaultEffectiveFrom(site) {
  if (!site.published) return site.startMonth;
  let m = nowMonth();
  if (m < site.startMonth) m = site.startMonth;
  if (m > site.endMonth) m = site.endMonth;
  if (site.lastClosedMonth && m <= site.lastClosedMonth) m = nextMonth(site.lastClosedMonth);
  return m;
}

/**
 * Budget form, pre-filled from the draft (or the version in force), remembering which draft and
 * which version of it the form was opened at (baseDraftId / baseVersion; 0 = no draft yet).
 */
export function budgetFormOf(site) {
  const src = site.budgetDraft || site.published;
  const exp = {};
  for (const c of activeChildren(site)) {
    const line = src?.expenses?.[c.id];
    exp[c.id] = { amount: str(line?.amount), remarks: line?.remarks || "" };
  }
  return {
    baseDraftId: site.budgetDraft?.id || null,
    baseVersion: site.budgetDraft?.rowVersion || 0,
    effectiveFrom: site.budgetDraft?.effectiveFrom || defaultEffectiveFrom(site),
    notes: site.budgetDraft?.notes || "",
    revenue: {
      sale: str(src?.revenue?.sale), reimbursement: str(src?.revenue?.reimbursement), credit_note: str(src?.revenue?.credit_note),
    },
    expenses: exp,
  };
}

/** The form after a successful draft save: same values, now based on the saved version. */
export const budgetFormSaved = (form, version) => ({ ...form, baseDraftId: version.id, baseVersion: version.row_version });

/* ── Margins ── */

export const marginsFormOf = (settings) => ({
  rowVersion: settings.rowVersion,
  target: String(settings.margins?.target ?? settings.target ?? ""),
  warning: String(settings.margins?.warning ?? settings.warning ?? ""),
});

/**
 * A Monthly Figures draft kept from before (unsavedStore) checked against the latest data:
 * { draft } to show again (laid over the latest saved month if it changed meanwhile), or
 * { reason } when it can no longer be entered. Nothing here saves anything.
 */
export function restoredMonthDraft(stored, site, saved) {
  if (!stored?.base || !stored?.form) return { reason: null };
  if (!hasMonthChanges(monthChanges(stored.base, stored.form))) return { reason: null };
  if (!site) return { reason: "the site is no longer available to you" };
  if (!site.canEdit) return { reason: "you can no longer edit this site" };
  if (stored.month < site.startMonth || stored.month > site.endMonth) return { reason: "the month is outside the contract period" };
  if (saved?.status === "closed") return { reason: "the month has been closed" };
  const ids = { siteId: stored.siteId, month: stored.month };
  if ((saved?.revision || 0) === (stored.revision || 0)) return { draft: { ...ids, revision: stored.revision || 0, base: stored.base, form: stored.form, rebased: false } };
  return { draft: { ...ids, ...rebaseMonthDraft(stored, saved), rebased: true } };
}
