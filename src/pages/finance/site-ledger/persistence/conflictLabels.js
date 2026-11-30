/**
 * Business wording for conflict / draft panels: head labels instead of internal keys, money
 * instead of raw numbers, and reimbursements summarised instead of shown as JSON.
 */

const FIELD_LABELS = {
  reimbursements: "Reimbursements",
  creditNoteRemark: "Credit note remark",
  reimbursementType: "Reimbursement type",
  esicBill: "Reimbursement",
};

const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

export function formatMoney(n) {
  return money.format(Number(n) || 0);
}

function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/,/g, "").trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * @param {string} key  record field key (head code, "reimbursements", …)
 * @param {unknown} value
 * @param {(key: string) => string} [labelFor] head label resolver
 * @returns {{ label: string, value: string }}
 */
export function describeConflictField(key, value, labelFor = (k) => k) {
  const label = FIELD_LABELS[key] && key !== "esicBill" ? FIELD_LABELS[key] : (labelFor(key) || FIELD_LABELS[key] || key);
  if (key === "reimbursements") {
    const items = Array.isArray(value) ? value.filter((it) => it && (it.type || it.amount)) : [];
    if (!items.length) return { label, value: "—" };
    const total = items.reduce((s, it) => s + (toNumber(it.amount) || 0), 0);
    return { label, value: `${items.length} ${items.length === 1 ? "item" : "items"} · ${formatMoney(total)}` };
  }
  if (value === undefined || value === null || value === "") return { label, value: "—" };
  const n = toNumber(value);
  if (n != null && key !== "creditNoteRemark") return { label, value: formatMoney(n) };
  if (typeof value === "object") return { label, value: "changed" };
  return { label, value: String(value) };
}
