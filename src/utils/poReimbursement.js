/**
 * Commercial Manpower PO / Financials → Reimbursement (billing.po_wo.reimbursement_type, a text column).
 * Several options can be chosen. They are stored as comma-separated codes in the same column, in the order
 * of PO_REIMBURSEMENT_OPTIONS (e.g. "gratuity,bonus,other"); no database change is needed. A PO saved before
 * this change holds one code, which reads back as a one-item list, so existing POs load unchanged.
 * reimbursement_other keeps the free-text detail and is kept only while "Other" is selected.
 */
export const PO_REIMBURSEMENT_OTHER = 'other';

export const PO_REIMBURSEMENT_OPTIONS = [
  { value: 'gratuity', label: 'Gratuity' },
  { value: 'bonus', label: 'Bonus' },
  { value: 'nh_ph', label: 'NH/PH' },
  { value: 'arrears', label: 'Arrears' },
  { value: 'pf_esic', label: 'PF/ESIC' },
  { value: 'accommodation', label: 'Accommodation' },
  { value: 'transportation', label: 'Transportation' },
  { value: PO_REIMBURSEMENT_OTHER, label: 'Other' },
];

const ORDER = new Map(PO_REIMBURSEMENT_OPTIONS.map((o, i) => [o.value, i]));

/**
 * Stored value (comma-separated text, a legacy single code, or an array) → unique list of codes.
 * Unknown codes from older data are kept (after the known ones) so nothing saved is lost on edit.
 */
export function parsePoReimbursementTypes(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const code = String(p ?? '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out.sort((a, b) => (ORDER.has(a) ? ORDER.get(a) : 999) - (ORDER.has(b) ? ORDER.get(b) : 999));
}

/** List of codes → the text saved in reimbursement_type (null when nothing is selected). */
export function serializePoReimbursementTypes(list) {
  const codes = parsePoReimbursementTypes(list);
  return codes.length ? codes.join(',') : null;
}

/** True when "Other" is among the selected options (stored text or list). */
export function poReimbursementHasOther(raw) {
  return parsePoReimbursementTypes(raw).includes(PO_REIMBURSEMENT_OTHER);
}

/** Readable labels for display, e.g. ["Gratuity", "Bonus", "Other — Uniform"]. */
export function poReimbursementLabels(raw, otherText) {
  return parsePoReimbursementTypes(raw).map((code) => {
    if (code === PO_REIMBURSEMENT_OTHER) {
      const other = String(otherText ?? '').trim();
      return other ? `Other — ${other}` : 'Other';
    }
    return PO_REIMBURSEMENT_OPTIONS.find((o) => o.value === code)?.label || code;
  });
}

/** One-line display (View PO/WO): "Gratuity, Bonus, Other — Uniform". Empty when none. */
export function poReimbursementLabel(raw, otherText) {
  return poReimbursementLabels(raw, otherText).join(', ');
}

/** Adds or removes one option; returns the new list in option order. */
export function togglePoReimbursementType(list, code) {
  const current = parsePoReimbursementTypes(list);
  return current.includes(code)
    ? current.filter((c) => c !== code)
    : parsePoReimbursementTypes([...current, code]);
}
