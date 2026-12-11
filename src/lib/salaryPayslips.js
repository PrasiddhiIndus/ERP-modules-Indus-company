/**
 * Admin Salary payslips — generated from processed month lines.
 * Written to admin_salary_payslips (and month-line JSON). localStorage is a cache.
 */

import { supabase } from "./supabase";
import { salaryFiguresHidden } from "../pages/adminOperations/salaryAdmin/salaryPrivacy";
import { resolveStatutoryIdsForEmployee } from "./employeeStatutoryIds";
import { lwpArrearsFromPreviousLine, round2 as roundPaise } from "./salaryLwpCalc";

const PAYSLIP_KEY = "admin_salary_payslips_v1";
export const PAYSLIPS_TABLE = "admin_salary_payslips";

const MONTH_NAMES = [
  "",
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function monthLabel(year, month) {
  return `${MONTH_NAMES[Number(month)] || month} ${year}`;
}

function readAll() {
  try {
    const raw = localStorage.getItem(PAYSLIP_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(rows) {
  try {
    localStorage.setItem(PAYSLIP_KEY, JSON.stringify(rows));
  } catch (err) {
    console.warn("Payslips: could not persist", err);
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function shiftMonthKey(monthKey, delta) {
  const m = String(monthKey || "").slice(0, 7).match(/^(\d{4})-(\d{2})$/);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function isArrearEarningLabel(label) {
  const s = String(label || "").trim();
  return /^(arr\.?\s+|arrears?\s+of\s+)/i.test(s) || /-adj$/i.test(s);
}

/**
 * Previous month had LWP → this slip shows Prev. adj. days and paise arrears.
 * Previous month LWP 0 → slip is unchanged (original layout).
 * Current month LWP stays a day count; its money waits until the following month.
 */
export function applyPreviousLwpArrears(slip, previousLine) {
  if (!slip) return slip;
  const built = lwpArrearsFromPreviousLine(previousLine);
  if (!built) return slip;
  const keep = (slip.extra_earnings || []).filter((row) => !isArrearEarningLabel(row?.label));
  const earnAdd = roundPaise(built.earnings.reduce((sum, row) => sum + num(row.amount), 0));
  const dedAdd = roundPaise(num(built.pfArrear) + num(built.esicArrear));
  return {
    ...slip,
    prev_adj_days: built.prevAdjDays,
    extra_earnings: [...keep, ...built.earnings],
    ...(built.pfArrear ? { pf_arrear: built.pfArrear } : {}),
    ...(built.esicArrear ? { esic_arrear: built.esicArrear } : {}),
    gross_wages: roundPaise(num(slip.gross_wages) + earnAdd),
    total_ded: roundPaise(num(slip.total_ded) + dedAdd),
    net_salary: roundPaise(num(slip.net_salary) + earnAdd - dedAdd),
    bank_amount: roundPaise(num(slip.bank_amount != null ? slip.bank_amount : slip.net_salary) + earnAdd - dedAdd),
  };
}

function overlayComputedArrears(slip, computed) {
  if (!slip || !computed || !num(computed.prev_adj_days)) return slip;
  return {
    ...slip,
    prev_adj_days: computed.prev_adj_days,
    extra_earnings: computed.extra_earnings,
    pf_arrear: computed.pf_arrear,
    esic_arrear: computed.esic_arrear,
    gross_wages: computed.gross_wages,
    total_ded: computed.total_ded,
    net_salary: computed.net_salary,
    bank_amount: computed.bank_amount,
  };
}

function round0(v) {
  return Math.round(num(v));
}

async function fetchMasterStatutoryByIds(ids = []) {
  const unique = [...new Set((ids || []).map(String).filter(Boolean))];
  const map = new Map();
  if (!unique.length) return map;
  const chunk = 200;
  for (let i = 0; i < unique.length; i += chunk) {
    const slice = unique.slice(i, i + chunk);
    const { data, error } = await supabase
      .from("admin_ifsp_employee_master")
      .select("id, employee_code, uan_no, esic_no")
      .in("id", slice);
    if (error) {
      console.warn("Payslips: employee UAN/ESIC refresh skipped", error);
      continue;
    }
    for (const row of data || []) {
      map.set(String(row.id), {
        employee_code: row.employee_code || "",
        uan_no: row.uan_no || "",
        esic_no: row.esic_no || "",
      });
    }
  }
  return map;
}

export function payslipId(monthKey, employeeMasterId) {
  return `ps_${monthKey}_${employeeMasterId}`;
}

/** Calendar day (YYYY-MM-DD) in local time — the day Process salary was clicked. */
export function todayProcessDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Employee-specific CTC components on a processed line → [{ label, amount, full? }] for this month. */
function extraLines(line, key) {
  const list = Array.isArray(line?.computed_json?.[key]) ? line.computed_json[key] : [];
  return list
    .map((c) => {
      const amount = num(c?.earned ?? c?.amount);
      const full = num(c?.full ?? c?.monthly);
      return {
        label: String(c?.label || "").trim(),
        amount,
        ...(full > 0 ? { full } : {}),
      };
    })
    .filter((c) => c.label && c.amount !== 0);
}

function pickFiniteNumber(...vals) {
  for (const v of vals) {
    if (v == null || v === "") continue;
    const n = Number(String(v).replace(/,/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function lineJsonBags(line) {
  const cj = line?.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  return { cj, snap };
}

/**
 * Previous-month LWP days adjusted on this slip.
 * Stored positive day counts are shown as a minus (October's 10 LWP → −10 in November).
 */
function prevAdjDaysFromLine(line) {
  const { cj, snap } = lineJsonBags(line);
  const explicit = pickFiniteNumber(
    line?.prev_adj_days,
    cj.prev_adj_days,
    snap.prev_adj_days,
    cj.lwp_prev_adj_days
  );
  if (explicit != null) {
    if (explicit === 0) return 0;
    return explicit < 0 ? explicit : -Math.abs(explicit);
  }
  const days = pickFiniteNumber(
    line?.lwp_arrear_days,
    cj.lwp_arrear_days,
    cj.arrear_lwp_days,
    snap.lwp_arrear_days
  );
  if (days != null && days !== 0) return -Math.abs(days);
  return null;
}

function arrearAmountFromLine(line, keys) {
  const { cj, snap } = lineJsonBags(line);
  for (const key of keys) {
    const n = pickFiniteNumber(line?.[key], cj[key], snap[key]);
    if (n != null && n !== 0) return n;
  }
  return 0;
}

function lineNum(line, key) {
  const cj = line?.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  const ax = cj.annexure && typeof cj.annexure === "object" ? cj.annexure : {};
  const snapAx = snap.annexure && typeof snap.annexure === "object" ? snap.annexure : {};
  for (const src of [line, cj, snap, ax, snapAx]) {
    if (src?.[key] != null && src[key] !== "") return num(src[key]);
  }
  return 0;
}

/**
 * Build a payslip record from a processed salary line + run meta.
 * @param {{ processedOn?: string }} [opts] — calendar day Process salary was clicked
 */
export function buildPayslipFromLine(run, line, opts = {}) {
  if (!run || !line?.employee_master_id) return null;
  const monthKey = run.month_key || `${run.pay_year}-${String(run.pay_month).padStart(2, "0")}`;
  const customs = Array.isArray(line.computed_json?.custom_components)
    ? line.computed_json.custom_components
    : Array.isArray(line.source_snapshot_json?.custom_components)
      ? line.source_snapshot_json.custom_components
      : [];

  const processedOn =
    opts.processedOn ||
    run.processed_on ||
    run.summary_json?.processed_on ||
    todayProcessDate();
  const generatedAt = opts.generatedAt || new Date().toISOString();
  const monthRemarksRaw = String(
    opts.monthRemarks ??
      line.computed_json?.month_remarks ??
      line.source_snapshot_json?.month_remarks ??
      ""
  ).trim();
  const showMonthRemarks =
    opts.showMonthRemarks != null
      ? Boolean(opts.showMonthRemarks)
      : line.computed_json?.show_month_remarks != null
        ? Boolean(line.computed_json.show_month_remarks)
        : false;
  const monthRemarks = showMonthRemarks ? monthRemarksRaw : "";

  const prevAdjDays = prevAdjDaysFromLine(line);
  const pfArrear = arrearAmountFromLine(line, ["pf_arrear", "emp_pf_arrear", "arr_pf", "ee_pf_arrear"]);
  const esicArrear = arrearAmountFromLine(line, [
    "esic_arrear",
    "emp_esic_arrear",
    "arr_esic",
    "ee_esic_arrear",
  ]);

  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: line.employee_code || opts.employeeCode || "",
    uan_no:
      opts.uan_no ||
      line.uan_no ||
      line.computed_json?.uan_no ||
      line.source_snapshot_json?.uan_no ||
      "",
    uan_number: line.uan_number || "",
    esic_no:
      opts.esic_no ||
      line.esic_no ||
      line.computed_json?.esic_no ||
      line.source_snapshot_json?.esic_no ||
      "",
    esic_number: line.esic_number || "",
  });

  const reg =
    opts.registerSummary && typeof opts.registerSummary === "object"
      ? opts.registerSummary
      : line.computed_json?.register_day_summary &&
          typeof line.computed_json.register_day_summary === "object"
        ? line.computed_json.register_day_summary
        : line.source_snapshot_json?.register_day_summary &&
            typeof line.source_snapshot_json.register_day_summary === "object"
          ? line.source_snapshot_json.register_day_summary
          : null;
  const calendarDays =
    reg?.calendarDays != null && reg.calendarDays !== ""
      ? num(reg.calendarDays)
      : new Date(Number(run.pay_year), Number(run.pay_month), 0).getDate();
  const weeklyOffFromReg =
    reg?.weekoff != null && reg.weekoff !== "" ? Math.max(0, num(reg.weekoff)) : null;
  const leaveFromReg =
    reg?.leave != null && reg.leave !== "" ? Math.max(0, num(reg.leave)) : null;
  const registerPresent =
    reg?.totalPresent != null && reg.totalPresent !== ""
      ? Math.max(0, num(reg.totalPresent))
      : null;

  return {
    id: payslipId(monthKey, line.employee_master_id),
    employee_master_id: line.employee_master_id,
    employee_code: line.employee_code || "",
    employee_name: line.employee_name || "",
    designation: line.designation || "",
    department: line.department || "",
    pay_year: run.pay_year,
    pay_month: run.pay_month,
    month_key: monthKey,
    month_label: monthLabel(run.pay_year, run.pay_month),
    month_days: num(run.month_days) || 26,
    calendar_days: calendarDays,
    revision_no: num(run.revision_no) || 1,
    run_id: run.id,
    account_no: line.account_no || "",
    ifsc:
      line.ifsc ||
      line.ifsc_code ||
      line.computed_json?.ifsc ||
      line.source_snapshot_json?.ifsc ||
      "",
    uan_no: statutory.uan_no,
    esic_no: statutory.esic_no,
    pan_card:
      line.pan_card_no ||
      line.pan_card ||
      line.computed_json?.pan_card_no ||
      line.source_snapshot_json?.pan_card_no ||
      "",
    uan_number: statutory.uan_number,
    esic_number: statutory.esic_number,
    date_of_joining: line.date_of_joining || null,
    confirmation_date: line.confirmation_date || null,
    present_days: num(line.present_days),
    ...(registerPresent != null ? { register_present_days: registerPresent } : {}),
    ...(weeklyOffFromReg != null ? { weekly_off: weeklyOffFromReg } : {}),
    ...(leaveFromReg != null ? { leave_days: leaveFromReg } : {}),
    salary_rate: num(line.salary_rate),
    basic_full: num(line.basic_full),
    basic_earned: num(line.basic_earned),
    hra_full: num(line.hra_full),
    hra_earned: num(line.hra_earned),
    special_full: num(line.special_full),
    special_allowance: num(line.special_allowance),
    conveyance_full: lineNum(line, "conveyance_full"),
    conveyance_earned: num(line.conveyance_earned ?? line.computed_json?.conveyance_earned),
    stat_bonus_full: lineNum(line, "stat_bonus_full"),
    stat_bonus_earned: num(line.stat_bonus_earned ?? line.computed_json?.stat_bonus_earned),
    medical_full: lineNum(line, "medical_full"),
    medical_earned: num(line.medical_earned ?? line.computed_json?.medical_earned),
    perf_incentive_full: lineNum(line, "perf_incentive_full"),
    perf_incentive_earned: num(line.perf_incentive_earned ?? line.computed_json?.perf_incentive_earned),
    ...(line.lwp_days != null && line.lwp_days !== ""
      ? { lwp_days: num(line.lwp_days) }
      : line.computed_json?.lwp_days != null && line.computed_json.lwp_days !== ""
        ? { lwp_days: num(line.computed_json.lwp_days) }
        : {}),
    ...(prevAdjDays != null && prevAdjDays !== 0 ? { prev_adj_days: prevAdjDays } : {}),
    ...(pfArrear ? { pf_arrear: pfArrear } : {}),
    ...(esicArrear ? { esic_arrear: esicArrear } : {}),
    extra_earnings: extraLines(line, "extra_earnings"),
    extra_deductions: extraLines(line, "extra_deductions"),
    annexure_structure: Boolean(line.computed_json?.annexure),
    take_home_structure: Boolean(
      line.take_home_only ||
        line.computed_json?.take_home_only ||
        line.source_snapshot_json?.take_home_only
    ),
    custom_earn: num(line.custom_earn ?? line.computed_json?.custom_earn),
    custom_ded: num(line.custom_ded ?? line.computed_json?.custom_ded),
    custom_components: customs,
    pf_basic: num(line.pf_basic),
    pf_earned_basic: num(line.pf_earned_basic),
    gross_wages: num(line.gross_wages),
    emp_pf: num(line.emp_pf),
    emp_esic: num(line.emp_esic),
    pt_amount: num(line.pt_amount),
    loan: num(line.loan),
    sal_adv: num(line.sal_adv),
    unpaid_paid: num(line.unpaid_paid),
    tds: num(line.tds),
    total_ded: num(line.total_ded),
    net_salary: num(line.net_salary),
    bank_amount: num(line.bank_amount),
    generate_voucher: Boolean(
      line.generate_voucher ??
        line.computed_json?.generate_voucher ??
        line.source_snapshot_json?.generate_voucher
    ),
    voucher_full: num(
      line.voucher_full ??
        line.computed_json?.voucher_full ??
        line.source_snapshot_json?.voucher_full
    ),
    voucher_processed: Boolean(
      line.voucher_processed ??
        line.computed_json?.voucher_processed ??
        line.source_snapshot_json?.voucher_processed
    ),
    voucher_amount: (() => {
      const on = Boolean(
        line.generate_voucher ??
          line.computed_json?.generate_voucher ??
          line.source_snapshot_json?.generate_voucher
      );
      if (!on) return 0;
      // Payable voucher only after Voucher tab Process (salary process leaves 0).
      const processed = Boolean(
        line.voucher_processed ??
          line.computed_json?.voucher_processed ??
          line.source_snapshot_json?.voucher_processed
      );
      if (!processed) return 0;
      return num(
        line.voucher_amount ??
          line.computed_json?.voucher_amount ??
          line.source_snapshot_json?.voucher_amount
      );
    })(),
    /** Optional note for this pay month (from CTC Details). */
    month_remarks: monthRemarks || "",
    /** When false, PayslipTemplate hides the Remarks section entirely. */
    show_month_remarks: Boolean(showMonthRemarks && monthRemarks),
    status: "generated",
    /** Calendar day the Process salary button was clicked */
    processed_on: processedOn,
    generated_at: generatedAt,
  };
}

/** Upsert payslips for processed employees (one slip per employee for the pay month). */
export function generatePayslipsForRun(run, lines, opts = {}) {
  if (!run || !Array.isArray(lines) || !lines.length) return [];
  const processedOn = opts.processedOn || todayProcessDate();
  const generatedAt = opts.generatedAt || new Date().toISOString();
  const all = readAll();
  const byId = new Map(all.map((p) => [p.id, p]));
  const created = [];
  const remarksByEmp =
    opts.remarksByEmp instanceof Map
      ? opts.remarksByEmp
      : opts.remarksByEmp && typeof opts.remarksByEmp === "object"
        ? new Map(Object.entries(opts.remarksByEmp))
        : null;
  for (const line of lines) {
    const monthKey = run.month_key || `${run.pay_year}-${String(run.pay_month).padStart(2, "0")}`;
    const existingId = payslipId(monthKey, line.employee_master_id);
    if (opts.skipExisting && byId.has(existingId)) continue;
    const monthRemarks =
      remarksByEmp?.get(String(line.employee_master_id)) ??
      line.computed_json?.month_remarks ??
      "";
    const slip = buildPayslipFromLine(run, line, { processedOn, generatedAt, monthRemarks });
    if (!slip) continue;
    byId.set(slip.id, slip);
    created.push(slip);
  }
  writeAll([...byId.values()].sort((a, b) => String(b.month_key).localeCompare(String(a.month_key))));
  return created;
}

function slipToDbRow(slip) {
  return {
    id: slip.id,
    run_id: slip.run_id || null,
    employee_master_id: slip.employee_master_id,
    month_key: String(slip.month_key || "").slice(0, 7),
    pay_year: Number(slip.pay_year) || Number(String(slip.month_key || "").slice(0, 4)) || null,
    pay_month: Number(slip.pay_month) || Number(String(slip.month_key || "").slice(5, 7)) || null,
    processed_on: slip.processed_on ? String(slip.processed_on).slice(0, 10) : null,
    slip_json: slip,
  };
}

function slipFromDbRow(row) {
  if (!row) return null;
  const json = row.slip_json && typeof row.slip_json === "object" ? row.slip_json : {};
  return {
    ...json,
    id: row.id || json.id,
    employee_master_id: row.employee_master_id ?? json.employee_master_id,
    month_key: row.month_key || json.month_key,
    pay_year: row.pay_year ?? json.pay_year,
    pay_month: row.pay_month ?? json.pay_month,
    processed_on: row.processed_on || json.processed_on,
    run_id: row.run_id || json.run_id,
    generated_at: json.generated_at || row.updated_at || row.created_at,
  };
}

function mergePayslips(...lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const slip of list || []) {
      if (!slip) continue;
      const id = slip.id || payslipId(slip.month_key, slip.employee_master_id);
      if (!id) continue;
      const prev = byId.get(id);
      if (!prev) {
        byId.set(id, { ...slip, id });
        continue;
      }
      const newer =
        String(slip.generated_at || slip.processed_on || "") >=
        String(prev.generated_at || prev.processed_on || "");
      byId.set(id, newer ? { ...prev, ...slip, id } : { ...slip, ...prev, id });
    }
  }
  return [...byId.values()].sort((a, b) =>
    String(b.month_key || "").localeCompare(String(a.month_key || ""))
  );
}

/** Save slips to the salary payslip table. Returns saved count; does not throw on missing table. */
export async function upsertPayslipsToDb(slips = []) {
  const rows = (slips || []).filter((s) => s?.employee_master_id && s?.month_key).map(slipToDbRow);
  if (!rows.length) return 0;
  let saved = 0;
  const chunk = 80;
  for (let i = 0; i < rows.length; i += chunk) {
    const { error } = await supabase
      .from(PAYSLIPS_TABLE)
      .upsert(rows.slice(i, i + chunk), { onConflict: "month_key,employee_master_id" });
    if (error) {
      console.warn("Salary slips: database save skipped", error);
      return saved;
    }
    saved += rows.slice(i, i + chunk).length;
  }
  return saved;
}

export async function fetchPayslipsForEmployeeFromDb(employeeMasterId) {
  if (employeeMasterId == null || employeeMasterId === "") return [];
  const { data, error } = await supabase
    .from(PAYSLIPS_TABLE)
    .select("*")
    .eq("employee_master_id", employeeMasterId)
    .order("month_key", { ascending: false });
  if (error) {
    console.warn("Salary slips: employee load skipped", error);
    return [];
  }
  return (data || []).map(slipFromDbRow).filter(Boolean);
}

export async function fetchPayslipsForMonthFromDb(monthKeyValue) {
  const mk = String(monthKeyValue || "").slice(0, 7);
  if (!mk) return [];
  const { data, error } = await supabase
    .from(PAYSLIPS_TABLE)
    .select("*")
    .eq("month_key", mk)
    .order("processed_on", { ascending: false });
  if (error) {
    console.warn("Salary slips: month load skipped", error);
    return [];
  }
  return (data || []).map(slipFromDbRow).filter(Boolean);
}

/** Delete all payslip rows for a pay month from the database. */
export async function deletePayslipsForMonthFromDb(monthKeyValue) {
  const mk = String(monthKeyValue || "").slice(0, 7);
  if (!mk) return 0;
  const { data, error } = await supabase
    .from(PAYSLIPS_TABLE)
    .delete()
    .eq("month_key", mk)
    .select("id");
  if (error) {
    console.warn("Salary slips: month delete skipped", error);
    return 0;
  }
  return (data || []).length;
}

/** Drop cached payslips for one month from localStorage. */
export function clearPayslipsLocalCacheForMonth(monthKeyValue) {
  const mk = String(monthKeyValue || "").slice(0, 7);
  if (!mk) return 0;
  const all = readAll();
  const next = all.filter((p) => String(p.month_key || "").slice(0, 7) !== mk);
  writeAll(next);
  return all.length - next.length;
}

export async function generateAndSavePayslipsForRun(run, lines, opts = {}) {
  const created = generatePayslipsForRun(run, lines, opts);
  if (created.length) {
    await upsertPayslipsToDb(created);
  }
  return created;
}

/** Compact snapshot kept on each payslip revision for history. */
function revisionSnapshot(slip) {
  if (!slip) return null;
  return {
    present_days: num(slip.present_days),
    gross_wages: num(slip.gross_wages),
    emp_pf: num(slip.emp_pf),
    emp_esic: num(slip.emp_esic),
    pt_amount: num(slip.pt_amount),
    loan: num(slip.loan),
    sal_adv: num(slip.sal_adv),
    unpaid_paid: num(slip.unpaid_paid),
    tds: num(slip.tds),
    total_ded: num(slip.total_ded),
    net_salary: num(slip.net_salary),
    bank_amount: num(slip.bank_amount),
  };
}

/**
 * Attach revision history when regenerating / editing a payslip.
 * Previous current slip is pushed into revision_history; payslip_revision_no increments.
 */
export function withPayslipRevision(previousSlip, nextSlip, opts = {}) {
  if (!nextSlip) return null;
  const history = Array.isArray(previousSlip?.revision_history)
    ? [...previousSlip.revision_history]
    : [];
  if (previousSlip && (previousSlip.net_salary != null || previousSlip.gross_wages != null)) {
    history.push({
      revision_no: num(previousSlip.payslip_revision_no) || history.length + 1 || 1,
      generated_at: previousSlip.generated_at || previousSlip.processed_on || null,
      note: String(previousSlip.revision_note || "").trim(),
      revised_by: previousSlip.revised_by || "",
      ...revisionSnapshot(previousSlip),
    });
  }
  const prevNo = num(previousSlip?.payslip_revision_no) || history.length || 0;
  return {
    ...nextSlip,
    payslip_revision_no: prevNo + 1,
    revision_history: history,
    revision_note: String(opts.note || "").trim(),
    revised_by: opts.revisedBy || "",
    generated_at: opts.generatedAt || new Date().toISOString(),
  };
}

export function payslipRevisionList(slip) {
  const history = Array.isArray(slip?.revision_history) ? slip.revision_history : [];
  const current = slip
    ? {
        revision_no: num(slip.payslip_revision_no) || history.length + 1 || 1,
        generated_at: slip.generated_at || slip.processed_on || null,
        note: String(slip.revision_note || "").trim() || "Current",
        revised_by: slip.revised_by || "",
        current: true,
        ...revisionSnapshot(slip),
      }
    : null;
  const past = history
    .map((h, i) => ({
      ...h,
      revision_no: num(h.revision_no) || i + 1,
      current: false,
    }))
    .sort((a, b) => num(b.revision_no) - num(a.revision_no));
  return current ? [current, ...past] : past;
}

/**
 * Build + save payslips for selected lines, preserving revision history when regenerating.
 * @param {{ skipExisting?: boolean, forceRevision?: boolean, note?: string, revisedBy?: string }} opts
 */
async function fetchLinesByEmployeeForMonth(monthKey, employeeIds) {
  const mk = String(monthKey || "").slice(0, 7);
  const ids = [...new Set((employeeIds || []).filter((id) => id != null))];
  const map = new Map();
  if (!/^\d{4}-\d{2}$/.test(mk) || !ids.length) return map;
  const { data: runs, error } = await supabase
    .from("admin_salary_month_runs")
    .select("id, status, is_locked, updated_at")
    .eq("month_key", mk);
  if (error || !runs?.length) {
    if (error) console.warn("Salary slips: previous month unavailable", error);
    return map;
  }
  const { data: monthLines, error: lineErr } = await supabase
    .from("admin_salary_month_lines")
    .select("*")
    .in(
      "run_id",
      runs.map((run) => run.id)
    )
    .in("employee_master_id", ids);
  if (lineErr || !monthLines?.length) {
    if (lineErr) console.warn("Salary slips: previous month lines unavailable", lineErr);
    return map;
  }
  const runById = new Map(runs.map((run) => [String(run.id), run]));
  const score = (line) => {
    const run = runById.get(String(line.run_id)) || {};
    const processed = String(run.status || "").toLowerCase() === "processed" ? 0 : 1;
    const locked = run.is_locked ? 0 : 1;
    return processed * 10 + locked;
  };
  for (const line of monthLines) {
    const id = String(line.employee_master_id);
    const prev = map.get(id);
    if (!prev || score(line) < score(prev)) map.set(id, line);
  }
  return map;
}

export async function generatePayslipsPreservingHistory(run, lines, opts = {}) {
  if (!run || !Array.isArray(lines) || !lines.length) return [];
  const monthKeyValue =
    run.month_key || `${run.pay_year}-${String(run.pay_month).padStart(2, "0")}`;
  const previousLines = await fetchLinesByEmployeeForMonth(
    shiftMonthKey(monthKeyValue, -1),
    lines.map((line) => line.employee_master_id)
  );
  const existing = await fetchPayslipsForMonthFromDb(monthKeyValue);
  const byEmp = new Map(existing.map((s) => [String(s.employee_master_id), s]));
  const local = readAll().filter((s) => String(s.month_key).slice(0, 7) === String(monthKeyValue).slice(0, 7));
  for (const s of local) {
    const id = String(s.employee_master_id);
    if (!byEmp.has(id)) byEmp.set(id, s);
  }

  /** Fresh UAN / ESIC from Employee Master keyed by employee_master_id. */
  const masterStatutoryById = await fetchMasterStatutoryByIds(
    lines.map((l) => l.employee_master_id)
  );

  /** Register weekoff / present / leave for Days summary on the slip. */
  let registerSummaries = opts.registerSummaries || null;
  let lookupRegisterDaySummary = null;
  if (!registerSummaries) {
    try {
      const mod = await import("../pages/adminOperations/salaryAdmin/salaryMonthProcessing.js");
      lookupRegisterDaySummary = mod.lookupRegisterDaySummary;
      registerSummaries = await mod.fetchRegisterDaySummariesByEmployeeCode(
        run.pay_year,
        run.pay_month
      );
    } catch (err) {
      console.warn("Payslips: register day summaries unavailable", err);
      registerSummaries = {};
    }
  } else {
    try {
      lookupRegisterDaySummary = (
        await import("../pages/adminOperations/salaryAdmin/salaryMonthProcessing.js")
      ).lookupRegisterDaySummary;
    } catch {
      lookupRegisterDaySummary = null;
    }
  }

  const processedOn = opts.processedOn || todayProcessDate();
  const generatedAt = opts.generatedAt || new Date().toISOString();
  const created = [];
  const all = readAll();
  const byId = new Map(all.map((p) => [p.id, p]));

  for (const line of lines) {
    const empId = String(line.employee_master_id);
    const prev = byEmp.get(empId) || byId.get(payslipId(monthKeyValue, line.employee_master_id));
    if (opts.skipExisting && prev && !opts.forceRevision) continue;

    const master = masterStatutoryById.get(empId) || {};
    const empCode = master.employee_code || line.employee_code || "";
    let registerSummary =
      line.computed_json?.register_day_summary ||
      line.source_snapshot_json?.register_day_summary ||
      null;
    if (!registerSummary && lookupRegisterDaySummary && registerSummaries) {
      registerSummary = lookupRegisterDaySummary(registerSummaries, {
        employee_code: empCode,
        employee_id: master.employee_id || line.employee_id,
      });
    }
    const built = buildPayslipFromLine(run, line, {
      processedOn: prev?.processed_on || processedOn,
      generatedAt,
      monthRemarks: opts.remarksByEmp?.get?.(empId) ?? line.computed_json?.month_remarks ?? "",
      showMonthRemarks: line.computed_json?.show_month_remarks,
      employeeCode: empCode,
      uan_no: master.uan_no || line.uan_no,
      esic_no: master.esic_no || line.esic_no,
      registerSummary,
    });
    const base = applyPreviousLwpArrears(built, previousLines.get(empId));
    if (!base) continue;

    const slip =
      prev || opts.forceRevision
        ? withPayslipRevision(prev, base, {
            note: opts.note || (prev ? "Regenerated" : "Generated"),
            revisedBy: opts.revisedBy || "",
            generatedAt,
          })
        : {
            ...base,
            payslip_revision_no: 1,
            revision_history: [],
            revision_note: opts.note || "Generated",
          };

    byId.set(slip.id, slip);
    byEmp.set(empId, slip);
    created.push(slip);
  }

  writeAll([...byId.values()].sort((a, b) => String(b.month_key).localeCompare(String(a.month_key))));
  if (created.length) await upsertPayslipsToDb(created);
  return created;
}

/**
 * Slips rebuilt from month lines only when a slip was actually generated
 * (Generate Payslip). Processed salary alone must not appear in Indus One.
 */
export async function fetchPayslipsFromMonthLines(employeeMasterId) {
  if (employeeMasterId == null || employeeMasterId === "") return [];
  const { data: lines, error } = await supabase
    .from("admin_salary_month_lines")
    .select("*")
    .eq("employee_master_id", employeeMasterId);
  if (error) {
    console.warn("Salary slips: sheet load skipped", error);
    return [];
  }
  const runIds = [...new Set((lines || []).map((l) => l.run_id).filter(Boolean))];
  if (!runIds.length) return [];
  const { data: runs, error: runErr } = await supabase
    .from("admin_salary_month_runs")
    .select("*")
    .in("id", runIds);
  if (runErr) {
    console.warn("Salary slips: month load skipped", runErr);
    return [];
  }
  const runById = new Map((runs || []).map((r) => [String(r.id), r]));
  const built = [];
  for (const line of lines || []) {
    const run = runById.get(String(line.run_id));
    if (!run || run.status !== "processed") continue;
    const cj = line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
    const snap =
      line.source_snapshot_json && typeof line.source_snapshot_json === "object"
        ? line.source_snapshot_json
        : {};
    const slipGenerated = Boolean(
      cj.slip_generated_on || snap.slip_generated_on || cj.payslip
    );
    if (!slipGenerated) continue;
    const slip = buildPayslipFromLine(run, line, {
      processedOn: String(
        cj.slip_generated_on || snap.slip_generated_on || run.summary_json?.processed_on || ""
      ).slice(0, 10) || undefined,
      generatedAt: run.summary_json?.processed_at || run.updated_at || line.updated_at || undefined,
    });
    if (slip) built.push({ slip, line, monthKey: String(run.month_key || slip.month_key || "").slice(0, 7) });
  }
  const lineByMonth = new Map(built.map((row) => [row.monthKey, row.line]));
  return built.map((row) =>
    applyPreviousLwpArrears(row.slip, lineByMonth.get(shiftMonthKey(row.monthKey, -1)) || null)
  );
}

export async function listPayslipsForEmployeeAsync(employeeMasterId) {
  const [fromTable, fromLines, remarksRows] = await Promise.all([
    fetchPayslipsForEmployeeFromDb(employeeMasterId),
    fetchPayslipsFromMonthLines(employeeMasterId),
    import("../pages/adminOperations/salaryAdmin/salaryMonthRemarksDb")
      .then((m) => m.listMonthRemarksForEmployee(employeeMasterId))
      .catch(() => []),
  ]);
  const { resolveEffectiveMonthRemarks } = await import(
    "../pages/adminOperations/salaryAdmin/salaryMonthRemarksDb"
  ).catch(() => ({ resolveEffectiveMonthRemarks: null }));
  const computedByMonth = new Map(
    (fromLines || [])
      .filter((slip) => num(slip?.prev_adj_days))
      .map((slip) => [String(slip.month_key || "").slice(0, 7), slip])
  );
  const merged = mergePayslips(fromTable, fromLines, listPayslipsForEmployee(employeeMasterId)).map(
    (slip) => {
      const mk = String(slip?.month_key || "").slice(0, 7);
      const withArrears = overlayComputedArrears(slip, computedByMonth.get(mk));
      if (typeof resolveEffectiveMonthRemarks !== "function") return withArrears;
      const eff = resolveEffectiveMonthRemarks(remarksRows || [], mk);
      const show = Boolean(eff.showOnPayslip && eff.remarks);
      return {
        ...withArrears,
        month_remarks: show ? eff.remarks : "",
        show_month_remarks: show,
      };
    }
  );
  if (merged.length) {
    const all = readAll();
    const byId = new Map(all.map((p) => [p.id, p]));
    for (const slip of merged) {
      if (slip?.id) byId.set(slip.id, slip);
    }
    writeAll([...byId.values()]);
  }
  return merged;
}

export async function listPayslipsForMonthAsync(monthKeyValue) {
  const mk = String(monthKeyValue || "").slice(0, 7);
  const fromTable = await fetchPayslipsForMonthFromDb(mk);
  return mergePayslips(fromTable, listPayslipsForMonth(mk));
}

export function listPayslipsForEmployee(employeeMasterId) {
  if (employeeMasterId == null || employeeMasterId === "") return [];
  return readAll()
    .filter((p) => String(p.employee_master_id) === String(employeeMasterId))
    .sort((a, b) => String(b.month_key).localeCompare(String(a.month_key)));
}

/** Payslips for one pay month (YYYY-MM), newest process day first. */
export function listPayslipsForMonth(monthKeyValue) {
  const mk = String(monthKeyValue || "").slice(0, 7);
  if (!mk) return [];
  return readAll()
    .filter((p) => String(p.month_key || "").slice(0, 7) === mk)
    .sort((a, b) => {
      const da = String(b.processed_on || b.generated_at || "");
      const db = String(a.processed_on || a.generated_at || "");
      return da.localeCompare(db);
    });
}

export function getPayslipById(id) {
  return readAll().find((p) => p.id === id) || null;
}

/**
 * Salary history rows for an employee (from payslips + processed runs).
 */
export async function fetchSalaryHistoryForEmployee(employeeMasterId) {
  const id = employeeMasterId;
  if (id == null || id === "") return [];

  const slips = await listPayslipsForEmployeeAsync(id);
  if (slips.length) {
    return slips.map((p) => ({
      id: p.id,
      month_key: p.month_key,
      month_label: p.month_label,
      pay_year: p.pay_year,
      pay_month: p.pay_month,
      revision_no: p.revision_no,
      present_days: p.present_days,
      gross_wages: p.gross_wages,
      total_ded: p.total_ded,
      net_salary: p.net_salary,
      bank_amount: p.bank_amount,
      month_remarks: p.month_remarks || "",
      show_month_remarks: p.show_month_remarks === true && Boolean(p.month_remarks),
      payslip_id: p.id,
      status: p.status || "processed",
      updated_at: p.generated_at,
    }));
  }

  try {
    const mockMod = await import("../pages/adminOperations/salaryAdmin/salaryProcessingMock");
    let bundles;
    if (mockMod.USE_MOCK_SALARY_PROCESSING) {
      bundles = mockMod.mockListRunsWithLines();
    } else {
      const { listMonthRunsWithLines } = await import(
        "../pages/adminOperations/salaryAdmin/salaryMonthProcessing"
      );
      bundles = await listMonthRunsWithLines();
    }
    const rows = [];
    for (const { run, lines } of bundles || []) {
      const line = (lines || []).find((l) => String(l.employee_master_id) === String(id));
      if (!line) continue;
      const cj =
        line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
      const snap =
        line.source_snapshot_json && typeof line.source_snapshot_json === "object"
          ? line.source_snapshot_json
          : {};
      if (!cj.slip_generated_on && !snap.slip_generated_on && !cj.payslip) continue;
      rows.push({
        id: `${run.month_key}_${id}`,
        month_key: run.month_key,
        month_label: monthLabel(run.pay_year, run.pay_month),
        pay_year: run.pay_year,
        pay_month: run.pay_month,
        revision_no: run.revision_no,
        present_days: line.present_days,
        gross_wages: line.gross_wages,
        total_ded: line.total_ded,
        net_salary: line.net_salary,
        bank_amount: line.bank_amount,
        month_remarks: String(line.computed_json?.month_remarks || "").trim(),
        show_month_remarks: line.computed_json?.show_month_remarks === true,
        payslip_id: null,
        status: run.status || "processed",
        updated_at: run.updated_at,
        line,
        run,
      });
    }
    try {
      const { listMonthRemarksForEmployee, resolveEffectiveMonthRemarks } = await import(
        "../pages/adminOperations/salaryAdmin/salaryMonthRemarksDb"
      );
      const remarksRows = await listMonthRemarksForEmployee(id);
      for (const row of rows) {
        const mk = String(row.month_key || "").slice(0, 7);
        const eff = resolveEffectiveMonthRemarks(remarksRows || [], mk);
        const show = Boolean(eff.showOnPayslip && eff.remarks);
        row.month_remarks = show ? eff.remarks : "";
        row.show_month_remarks = show;
      }
    } catch {
      /* remarks optional */
    }
    return rows.sort((a, b) => String(b.month_key).localeCompare(String(a.month_key)));
  } catch (err) {
    console.warn("Salary history load failed", err);
    return [];
  }
}

export function formatPayslipMoney(v) {
  if (v == null || v === "" || Number.isNaN(Number(v))) return "—";
  if (salaryFiguresHidden()) return "XXXXX";
  return round0(v).toLocaleString("en-IN");
}
