/**
 * Petty Cash data layer: overhead categories, vendors, Payment By people, vouchers, and R2 attachments.
 *
 * One in-memory store is shared by every Petty Cash screen, so a change made in the
 * Overhead / Vendor / Payment By Master shows up straight away in Daily Expense Entry (same tab),
 * and each screen also reloads when it mounts or the window regains focus.
 */
import { useEffect, useSyncExternalStore } from "react";
import { actorLabel, fetchActivityActors } from "../../../lib/activityLogView";
import { supabase } from "../../../lib/supabase";
import { deletePettyCashR2Object, uploadPettyCashFileToR2 } from "../../../lib/pettyCashR2";

const EMPTY = Object.freeze({
  overheads: [],
  vendors: [],
  paymentByPeople: [],
  usage: {},
  loading: true,
  loaded: false,
  error: null,
});

let state = EMPTY;
const listeners = new Set();
let inflight = null;

function setState(patch) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getSnapshot = () => state;

/** Turn a Postgres / PostgREST error into a sentence for the user. */
export function pettyCashErrorMessage(error, fallback = "Something went wrong. Please try again.") {
  if (!error) return fallback;
  const code = error.code || "";
  const msg = String(error.message || "");
  if (code === "P0001" && msg) return msg;
  if (code === "23505") {
    if (msg.includes("uq_overhead_category_name")) return "An overhead category with this name already exists.";
    if (msg.includes("uq_petty_cash_vendor_name")) return "A vendor with this name already exists.";
    if (msg.includes("uq_petty_cash_payment_by_name")) return "A person with this Payment By name already exists.";
    if (msg.includes("uq_petty_cash_payment_by_employee_master")) {
      return "This employee is already in Payment By Master.";
    }
    return "This record already exists.";
  }
  if (code === "23503") return "This record is still in use and cannot be removed.";
  if (code === "42501" || /row-level security|permission denied/i.test(msg)) {
    return "You do not have permission to make this change.";
  }
  return msg || fallback;
}

async function fetchAll() {
  const [oh, vd, pb, us] = await Promise.all([
    supabase.from("overhead_category").select("id, name, code, created_at").order("name"),
    supabase.from("petty_cash_vendor").select("id, name, contact_num, is_active, created_at").order("name"),
    supabase
      .from("petty_cash_payment_by")
      .select("id, name, employee_master_id, is_active, created_at")
      .order("name"),
    supabase.from("overhead_category_usage").select("overhead_category_id, voucher_count, spent_this_month"),
  ]);
  const err = oh.error || vd.error || pb.error || us.error;
  if (err) throw err;
  const usage = {};
  for (const row of us.data || []) {
    usage[row.overhead_category_id] = {
      vouchers: Number(row.voucher_count) || 0,
      spentThisMonth: Number(row.spent_this_month) || 0,
    };
  }
  return {
    overheads: oh.data || [],
    vendors: vd.data || [],
    paymentByPeople: pb.data || [],
    usage,
  };
}

/** Reload masters + usage. Concurrent callers share one request. */
export function refreshPettyCashMasters() {
  if (inflight) return inflight;
  if (!state.loaded) setState({ loading: true });
  inflight = fetchAll()
    .then((data) => setState({ ...data, loading: false, loaded: true, error: null }))
    .catch((error) => {
      setState({ loading: false, error: pettyCashErrorMessage(error, "Could not load petty cash masters.") });
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Subscribe a component to the shared masters; loads on mount and when the window regains focus. */
export function usePettyCashMasters() {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    refreshPettyCashMasters();
    const onFocus = () => refreshPettyCashMasters();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  return snap;
}

async function run(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(pettyCashErrorMessage(error));
  await refreshPettyCashMasters();
  return data;
}

const cleanName = (name) => String(name || "").replace(/\s+/g, " ").trim();

/** Trim contact number; empty becomes null so the column stays optional. */
export function cleanContactNum(value) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s || null;
}

export function createOverheadCategory(name) {
  return run(supabase.from("overhead_category").insert({ name: cleanName(name) }).select().single());
}

export function updateOverheadCategory(id, name) {
  return run(supabase.from("overhead_category").update({ name: cleanName(name) }).eq("id", id).select().single());
}

export function deleteOverheadCategory(id) {
  return run(supabase.from("overhead_category").delete().eq("id", id));
}

/** Next overhead code shown read-only in the Add modal; the database assigns the real one. */
export function previewNextOverheadCode(overheads) {
  const max = (overheads || []).reduce((m, o) => {
    const n = /^OH-(\d+)$/.exec(String(o.code || ""));
    return n ? Math.max(m, Number(n[1])) : m;
  }, 0);
  return `OH-${String(max + 1).padStart(3, "0")}`;
}

// ---------------------------------------------------------------------------
// Vendors (Overhead & Vendor Master → Paid To dropdown)
// ---------------------------------------------------------------------------

/** Payload for insert / update of petty_cash_vendor (keeps contact_num optional). */
export function vendorWritePayload({ name, contactNum, isActive } = {}) {
  const row = {};
  if (name !== undefined) row.name = cleanName(name);
  if (contactNum !== undefined) row.contact_num = cleanContactNum(contactNum);
  if (isActive !== undefined) row.is_active = Boolean(isActive);
  return row;
}

export function createVendor({ name, contactNum } = {}) {
  return run(
    supabase
      .from("petty_cash_vendor")
      .insert(vendorWritePayload({ name, contactNum, isActive: true }))
      .select()
      .single()
  );
}

export function updateVendor(id, { name, contactNum, isActive } = {}) {
  return run(
    supabase
      .from("petty_cash_vendor")
      .update(vendorWritePayload({ name, contactNum, isActive }))
      .eq("id", id)
      .select()
      .single()
  );
}

export function deleteVendor(id) {
  return run(supabase.from("petty_cash_vendor").delete().eq("id", id));
}

/** Active vendors for Daily Expense Entry (name is copied onto voucher.paid_to). */
export function activeVendors(vendors) {
  return (vendors || []).filter((v) => v.is_active !== false);
}

// ---------------------------------------------------------------------------
// Payment By people (Payment By Master → Payment By dropdown)
// Employee Master names or custom text; name only is shown / stored on vouchers.
// ---------------------------------------------------------------------------

/** Optional Employee Master id. Custom Payment By names store null (not 0). */
export function paymentByEmployeeMasterId(employeeMasterId) {
  if (employeeMasterId == null || employeeMasterId === "") return null;
  const n = Number(employeeMasterId);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

/** Payload for insert / update of petty_cash_payment_by. */
export function paymentByWritePayload({ name, employeeMasterId, isActive } = {}) {
  const row = {};
  if (name !== undefined) row.name = cleanName(name);
  if (employeeMasterId !== undefined) {
    row.employee_master_id = paymentByEmployeeMasterId(employeeMasterId);
  }
  if (isActive !== undefined) row.is_active = Boolean(isActive);
  return row;
}

/**
 * Typeahead against Employee Master. Returns display names only (+ id for linking).
 * Suggestions appear only after the user types (callers pass term length ≥ 2).
 */
export async function searchEmployeeNamesForPaymentBy(term, { excludeEmployeeMasterIds = [] } = {}) {
  const q = String(term || "").trim();
  if (q.length < 2) return [];
  const safe = q.replace(/[%(),]/g, " ").trim();
  if (!safe) return [];

  const excluded = new Set(
    (excludeEmployeeMasterIds || []).map((id) => String(id)).filter(Boolean)
  );

  const { data, error } = await supabase
    .from("admin_ifsp_employee_master")
    .select("id, full_name, status")
    .ilike("full_name", `%${safe}%`)
    .order("full_name", { ascending: true })
    .limit(25);

  if (error) throw new Error(pettyCashErrorMessage(error, "Could not search Employee Master."));

  return (data || [])
    .map((row) => ({
      employeeMasterId: row.id,
      name: cleanName(row.full_name),
      status: String(row.status || "").trim(),
    }))
    .filter((row) => {
      if (!row.employeeMasterId || !row.name) return false;
      if (excluded.has(String(row.employeeMasterId))) return false;
      const status = row.status.toLowerCase();
      // Prefer active employees; still allow blank status for older rows.
      if (status && status !== "active") return false;
      return true;
    })
    .map(({ employeeMasterId, name }) => ({ employeeMasterId, name }))
    .slice(0, 15);
}

/** Add a Payment By person — Employee Master selection or any custom name. */
export function createPaymentByPerson({ name, employeeMasterId } = {}) {
  const clean = cleanName(name);
  if (!clean) throw new Error("Payment By name is required.");
  const payload = paymentByWritePayload({
    name: clean,
    employeeMasterId: paymentByEmployeeMasterId(employeeMasterId),
    isActive: true,
  });
  return run(supabase.from("petty_cash_payment_by").insert(payload).select().single());
}

/** Update display name, optional Employee Master link, and active flag. */
export function updatePaymentByPerson(id, { name, employeeMasterId, isActive } = {}) {
  const payload = paymentByWritePayload({ name, employeeMasterId, isActive });
  if (payload.name !== undefined && !payload.name) {
    throw new Error("Payment By name is required.");
  }
  return run(
    supabase
      .from("petty_cash_payment_by")
      .update(payload)
      .eq("id", id)
      .select()
      .single()
  );
}

export function deletePaymentByPerson(id) {
  return run(supabase.from("petty_cash_payment_by").delete().eq("id", id));
}

/** Active people for Daily Expense Entry (name is copied onto voucher.payment_by). */
export function activePaymentByPeople(people) {
  return (people || []).filter((p) => p.is_active !== false);
}

/**
 * Options for Payment By: active people from Payment By Master, plus a legacy name
 * already on the voucher so edit/history never breaks when a person was deactivated
 * or removed. Never sourced from Vendor Master. Names only — no employee codes.
 */
export function paymentBySelectOptions(people, selectedName = "") {
  const list = activePaymentByPeople(people).map((p) => ({ id: p.id, name: p.name }));
  const selected = String(selectedName || "").trim();
  if (selected && !list.some((p) => p.name === selected)) {
    list.unshift({ id: `legacy:${selected}`, name: selected });
  }
  return list;
}

// ---------------------------------------------------------------------------
// Vouchers (Daily Expense Entry)
// ---------------------------------------------------------------------------

/** Hard-coded Payment Mode options — unchanged original field (not from Payment By Master). */
export const PAYMENT_MODES = ["Cash", "UPI", "Bank", "Other"];

const VOUCHER_SELECT =
  "id, voucher_no, expense_date, payment_mode, payment_by, overhead_category_id, expense_category_name, description, amount, paid_to, remarks, attachments, created_at, created_by";

/**
 * Map each voucher's created_by (auth user id) → display name via profiles + Employee Master.
 * Sets `added_by_name` on each row for the Expense Register details view.
 */
export async function enrichVouchersWithAddedBy(vouchers) {
  const rows = Array.isArray(vouchers) ? vouchers : [];
  if (!rows.length) return rows;
  const ids = [...new Set(rows.map((v) => v?.created_by).filter(Boolean))];
  if (!ids.length) {
    return rows.map((v) => ({ ...v, added_by_name: v?.added_by_name || null }));
  }
  const actors = await fetchActivityActors(ids);
  return rows.map((v) => {
    if (!v?.created_by) return { ...v, added_by_name: v?.added_by_name || null };
    const { who } = actorLabel({ user_id: v.created_by }, actors);
    const name = String(who || "").trim();
    const added_by_name =
      !name || name === "Unknown user" || name === "Someone" ? null : name;
    return { ...v, added_by_name };
  });
}

export async function listRecentVouchers(limit = 25) {
  const { data, error } = await supabase
    .from("petty_cash_voucher")
    .select(VOUCHER_SELECT)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(pettyCashErrorMessage(error, "Could not load vouchers."));
  return enrichVouchersWithAddedBy(data || []);
}

/** YYYY-MM-DD only. Event objects and other values must not be sent as expense_date filters. */
export function isoExpenseDateBound(value) {
  if (value == null || value === "") return "";
  if (typeof value === "object") {
    return isoExpenseDateBound(value.target?.value ?? value.currentTarget?.value ?? "");
  }
  const iso = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : "";
}

/** Vouchers whose expense date falls in [fromIso, toIso] (inclusive), read in pages of 1000. */
export async function listVouchersBetween(fromIso, toIso, maxRows = 20000) {
  const PAGE = 1000;
  const out = [];
  const from = isoExpenseDateBound(fromIso);
  const to = isoExpenseDateBound(toIso);
  for (let start = 0; start < maxRows; start += PAGE) {
    const { data, error } = await supabase
      .from("petty_cash_voucher")
      .select("id, expense_date, payment_mode, payment_by, overhead_category_id, expense_category_name, amount")
      .gte("expense_date", from)
      .lte("expense_date", to)
      .order("expense_date", { ascending: true })
      .order("id", { ascending: true })
      .range(start, start + PAGE - 1);
    if (error) throw new Error(pettyCashErrorMessage(error, "Could not load expenses."));
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/**
 * Full voucher rows for Daily Expense Entry (searchable list).
 * Date range is inclusive on expense_date; newest first.
 */
export async function listExpenseEntries({ fromIso, toIso, maxRows = 20000 } = {}) {
  const PAGE = 1000;
  const out = [];
  const from = isoExpenseDateBound(fromIso);
  const to = isoExpenseDateBound(toIso);
  for (let start = 0; start < maxRows; start += PAGE) {
    let q = supabase
      .from("petty_cash_voucher")
      .select(VOUCHER_SELECT)
      .order("expense_date", { ascending: false })
      .order("created_at", { ascending: false })
      .range(start, start + PAGE - 1);
    if (from) q = q.gte("expense_date", from);
    if (to) q = q.lte("expense_date", to);
    const { data, error } = await q;
    if (error) throw new Error(pettyCashErrorMessage(error, "Could not load expenses."));
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return enrichVouchersWithAddedBy(out);
}

async function uploadVoucherFiles(voucherId, files) {
  const attachments = [];
  const failures = [];
  if (!files?.length) return { attachments, failures };

  // Parallel uploads — same validation/upload path, less wall-clock time.
  const settled = await Promise.all(
    files.map(async (file) => {
      try {
        const uploaded = await uploadPettyCashFileToR2({ file, voucherId });
        return {
          ok: true,
          att: {
            objectKey: uploaded.objectKey,
            fileName: uploaded.fileName || file.name,
            contentType: uploaded.contentType || file.type || null,
          },
        };
      } catch (uploadErr) {
        console.warn("Petty cash attachment upload failed:", uploadErr?.message || uploadErr);
        return { ok: false, name: file.name || "file" };
      }
    })
  );
  for (const r of settled) {
    if (r.ok) attachments.push(r.att);
    else failures.push(r.name);
  }
  return { attachments, failures };
}

function attachmentObjectKey(att) {
  const raw = typeof att === "string" ? att : att?.objectKey;
  return String(raw || "")
    .trim()
    .replace(/^\/+/, "");
}

/**
 * Create a voucher, then upload optional files to Cloudflare R2 and persist attachment metadata.
 * @param {{ expenseDate, paymentMode, paymentBy, overheadCategoryId, expenseCategoryName, description, amount, paidTo, remarks, files?: File[] }} input
 */
export async function createVoucher(input) {
  const paymentBy = String(input.paymentBy || "").trim();
  const { data, error } = await supabase
    .from("petty_cash_voucher")
    .insert({
      expense_date: input.expenseDate,
      payment_mode: input.paymentMode,
      payment_by: paymentBy || null,
      overhead_category_id: input.overheadCategoryId,
      expense_category_name: cleanName(input.expenseCategoryName),
      description: String(input.description || "").trim(),
      amount: Number(input.amount),
      paid_to: String(input.paidTo || "").trim(),
      remarks: String(input.remarks || "").trim() || null,
      attachments: [],
    })
    .select("id, voucher_no")
    .single();
  if (error) throw new Error(pettyCashErrorMessage(error, "Could not save the expense."));

  const files = Array.isArray(input.files) ? input.files.filter(Boolean) : [];
  if (files.length && data?.id) {
    const { attachments, failures } = await uploadVoucherFiles(data.id, files);
    if (attachments.length) {
      const { error: attErr } = await supabase
        .from("petty_cash_voucher")
        .update({ attachments })
        .eq("id", data.id);
      if (attErr) {
        throw new Error(
          pettyCashErrorMessage(attErr, "Expense saved, but attachment details could not be stored.")
        );
      }
    }
    if (failures.length) {
      data.attachmentWarning = `Expense saved, but ${failures.length} file${failures.length === 1 ? "" : "s"} could not be uploaded (${failures.join(", ")}).`;
    }
  }

  // Usage stats can refresh in the background — do not block the save UX.
  void refreshPettyCashMasters();
  return data;
}

/**
 * Update an existing voucher (master managers only — enforced by RLS).
 * voucher_no / created_by / created_at stay fixed in the database.
 * New files are appended to attachments; existing attachment metadata is kept.
 * Removals use removeVoucherAttachment — field-only saves do not rewrite attachments.
 */
export async function updateVoucher(id, input) {
  const voucherId = Number(id);
  if (!Number.isFinite(voucherId)) throw new Error("Invalid expense.");

  const files = Array.isArray(input.files) ? input.files.filter(Boolean) : [];
  let attachments = null;
  const failures = [];

  // Only rewrite attachments when appending new uploads. Load the live list from
  // the DB so a Remove that just landed is not overwritten by stale client state.
  if (files.length) {
    const { data: existing, error: loadErr } = await supabase
      .from("petty_cash_voucher")
      .select("attachments")
      .eq("id", voucherId)
      .maybeSingle();
    if (loadErr) throw new Error(pettyCashErrorMessage(loadErr, "Could not load the expense."));
    if (!existing) throw new Error("Expense not found.");
    attachments = Array.isArray(existing.attachments) ? [...existing.attachments] : [];
    const uploaded = await uploadVoucherFiles(voucherId, files);
    attachments.push(...uploaded.attachments);
    failures.push(...uploaded.failures);
  }

  const paymentBy = String(input.paymentBy || "").trim();
  const patch = {
    expense_date: input.expenseDate,
    payment_mode: input.paymentMode,
    payment_by: paymentBy || null,
    overhead_category_id: input.overheadCategoryId,
    expense_category_name: cleanName(input.expenseCategoryName),
    description: String(input.description || "").trim(),
    amount: Number(input.amount),
    paid_to: String(input.paidTo || "").trim(),
    remarks: String(input.remarks || "").trim() || null,
  };
  // One DB write for fields (+ attachments only when new files were uploaded).
  if (attachments) patch.attachments = attachments;

  const { data, error } = await supabase
    .from("petty_cash_voucher")
    .update(patch)
    .eq("id", voucherId)
    .select(VOUCHER_SELECT)
    .single();
  if (error) throw new Error(pettyCashErrorMessage(error, "Could not update the expense."));

  const [enriched] = await enrichVouchersWithAddedBy([data]);
  if (failures.length) {
    enriched.attachmentWarning = `Expense updated, but ${failures.length} file${failures.length === 1 ? "" : "s"} could not be uploaded (${failures.join(", ")}).`;
  }

  void refreshPettyCashMasters();
  return enriched;
}

/**
 * Remove one attachment from a voucher. Updates the expense row first, then best-effort
 * deletes the R2 object so a storage failure never leaves the register pointing at a missing file
 * incorrectly — and never touches other vouchers' attachment arrays.
 */
export async function removeVoucherAttachment(voucherId, objectKey) {
  const id = Number(voucherId);
  const key = attachmentObjectKey(objectKey);
  if (!Number.isFinite(id)) throw new Error("Invalid expense.");
  if (!key) throw new Error("Invalid attachment.");

  const { data: existing, error: loadErr } = await supabase
    .from("petty_cash_voucher")
    .select(VOUCHER_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (loadErr) throw new Error(pettyCashErrorMessage(loadErr, "Could not load the expense."));
  if (!existing) throw new Error("Expense not found.");

  const prev = Array.isArray(existing.attachments) ? existing.attachments : [];
  const next = prev.filter((att) => attachmentObjectKey(att) !== key);
  if (next.length === prev.length) throw new Error("That attachment is not on this expense.");

  const { data, error } = await supabase
    .from("petty_cash_voucher")
    .update({ attachments: next })
    .eq("id", id)
    .select(VOUCHER_SELECT)
    .single();
  if (error) throw new Error(pettyCashErrorMessage(error, "Could not remove the attachment."));

  try {
    await deletePettyCashR2Object(key);
  } catch (err) {
    console.warn("Petty cash R2 delete after attachment remove failed:", err?.message || err);
  }

  const [enriched] = await enrichVouchersWithAddedBy([data]);
  return enriched;
}

export const formatInr = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;


export const formatDate = (value) => {
  if (!value) return "—";
  const d = new Date(String(value).length <= 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

/** Today's date in India (YYYY-MM-DD). */
export function todayIst() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}
