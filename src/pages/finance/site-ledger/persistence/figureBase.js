/**
 * Which database copy (and revision) Enter Figures edits are based on.
 *
 * F1: a save must send the revision the user's edits were made on — never a newer revision that a
 * background reload brought into `records` while the form had unsaved edits, or the save would pass
 * the database revision check and overwrite the newer figures.
 * F2: a draft may be resumed as-is only when the month is still at the revision the draft was made
 * on; otherwise it is reviewed against the latest (like a save conflict).
 */

/**
 * R1: "keep what is on screen, don't reload it" is set for ONE month (after a save, Resume,
 * Discard…). It may only skip the reload of that same month; a navigation to another site or
 * month always loads that month (otherwise the old month's figures would stay on screen and be
 * saved into the new month).
 * @param {{ suppressKey: string|null, loadKey: string, previousLoadKey: string|null }} input
 */
export function shouldSkipFormReload({ suppressKey, loadKey, previousLoadKey }) {
  return !!suppressKey && suppressKey === loadKey && previousLoadKey === loadKey;
}

const NON_AMOUNT_FIELDS = new Set([
  "reimbursements", "reimbursementType", "reimbursementOtherLabel", "creditNoteRemark", "esicBill",
]);

function isInvalidAmount(v) {
  if (v === undefined || v === null) return false;
  if (typeof v === "number") return !Number.isFinite(v);
  if (typeof v !== "string") return false;
  const t = v.replace(/,/g, "").trim();
  if (t === "") return false;
  return !Number.isFinite(Number(t));
}

/**
 * Amount fields on the entry form that are not valid numbers (blank is fine = zero / no value).
 * Saves are refused while any exist — an invalid entry is never saved as 0.
 * @returns {string[]} field keys ("reimbursements" when a reimbursement line is invalid)
 */
export function invalidAmountFields(form) {
  const bad = [];
  for (const [k, v] of Object.entries(form || {})) {
    if (k.startsWith("_") || NON_AMOUNT_FIELDS.has(k)) continue;
    if (isInvalidAmount(v)) bad.push(k);
  }
  if (Array.isArray(form?.reimbursements)
      && form.reimbursements.some((it) => it?.type && isInvalidAmount(it.amount))) {
    bad.push("reimbursements");
  }
  return bad;
}

function stableFingerprint(value) {
  const norm = (v) => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      return Object.keys(v).sort().filter((k) => !k.startsWith("_")).reduce((o, k) => { o[k] = norm(v[k]); return o; }, {});
    }
    return v;
  };
  return JSON.stringify(norm(value ?? null));
}

/**
 * In-flight Save: the user may keep typing while a save is running. After the save succeeds the
 * screen is "saved" only if nothing changed since the save started; otherwise the newer edits stay
 * unsaved (dirty) and the saved version just becomes their new base.
 * @param {{ coordinatorDirty?: boolean, formAtStart: object, formNow: object }} input
 */
export function stillDirtyAfterSave({ coordinatorDirty = false, formAtStart, formNow }) {
  return !!coordinatorDirty || stableFingerprint(formAtStart) !== stableFingerprint(formNow);
}

const META_KEYS = new Set([
  "reimbursements", "reimbursementType", "reimbursementOtherLabel", "creditNoteRemark", "esicBill",
]);

function nonZero(v) {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) && n !== 0;
}

/**
 * Does saving `next` over `base` empty a whole part of the month? The database refuses that
 * unless the user confirmed it, so the page asks first.
 * @param {object} base  record the edits are based on
 * @param {object} next  record about to be saved
 * @param {string[]} revenueKeys revenue head codes
 * @returns {Array<'revenue'|'expense'|'reimbursements'>}
 */
export function detectClearing(base, next, revenueKeys) {
  const rev = new Set(revenueKeys || []);
  const has = (rec, pick) => Object.entries(rec || {}).some(([k, v]) => !k.startsWith("_") && !META_KEYS.has(k) && pick(k) && nonZero(v));
  const out = [];
  if (has(base, (k) => rev.has(k)) && !has(next, (k) => rev.has(k))) out.push("revenue");
  if (has(base, (k) => !rev.has(k)) && !has(next, (k) => !rev.has(k))) out.push("expense");
  const reimb = (rec) => (Array.isArray(rec?.reimbursements) ? rec.reimbursements.filter((it) => it?.type).length : 0);
  if (reimb(base) > 0 && reimb(next) === 0) out.push("reimbursements");
  return out;
}

/**
 * A record arrived for the month on screen (load, navigation, or background reload).
 * @param {{ navigated: boolean, hasUnsaved: boolean, pinnedRevision: number|null,
 *           incomingRevision: number|null, ownRevision?: number|null }} input
 * @returns {{ fresh: boolean, remoteRevision: number|null }}
 *   fresh — replace the form and pin the incoming copy;
 *   remoteRevision — newer data arrived under unsaved edits (show "updated elsewhere").
 */
export function decideFormReload({
  navigated, hasUnsaved, pinnedRevision, incomingRevision, ownRevision = null,
}) {
  if (navigated || !hasUnsaved || pinnedRevision == null) {
    return { fresh: true, remoteRevision: null };
  }
  const incoming = Number(incomingRevision ?? 0);
  if (incoming > Number(pinnedRevision) && incoming !== Number(ownRevision ?? NaN)) {
    return { fresh: false, remoteRevision: incoming };
  }
  return { fresh: false, remoteRevision: null };
}

/**
 * The revision a draft was made on: its working copy carries `_revision` (the pinned base when it
 * was edited); older drafts may only have the coordinator's `sourceRevision`.
 */
export function draftBaseRevision(draftRow) {
  const working = draftRow?.payload?.working || draftRow?.payload || null;
  if (working && working._revision != null && working._revision !== "") return Number(working._revision);
  if (draftRow?.sourceRevision != null && draftRow.sourceRevision !== "") return Number(draftRow.sourceRevision);
  return null;
}

/**
 * @param {{ draftRow: object|null, currentRevision: number }} input
 * @returns {{ mode: 'none'|'resume'|'review', draftRevision: number|null, working: object|null }}
 */
export function decideDraftResume({ draftRow, currentRevision }) {
  const working = draftRow?.payload?.working || draftRow?.payload || null;
  if (!working) return { mode: "none", draftRevision: null, working: null };
  const draftRevision = draftBaseRevision(draftRow);
  const current = Number(currentRevision ?? 0);
  // Unknown base → treat as stale: never put an unverifiable draft back over current figures.
  if (draftRevision == null || draftRevision !== current) {
    return { mode: "review", draftRevision, working };
  }
  return { mode: "resume", draftRevision, working };
}
