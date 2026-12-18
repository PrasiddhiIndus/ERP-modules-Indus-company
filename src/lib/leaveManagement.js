import {
  ATTENDANCE_REGISTER_TABLE,
  fetchActiveEmployees,
  fetchRegisterMarksForYear,
  fetchRegisterMarksForEmployeeYear,
  normalizeAttendanceEmpCode,
  normalizeDbDate,
  attendanceEmpCodeLookupVariants,
  registerPlSlClLeaveDayWeight,
  countLeaveDaysWithSandwich,
} from "./attendanceDaily";
import { fetchNationalPublicHolidayDatesInRange } from "./nationalPublicHolidays";
import { adjustRegisterRowsForEmployee8140PlUsage } from "./punchLeaveAdjustment8140";
import { supabase } from "./supabase";
import { isSupabaseRealtimeEnabled } from "./supabaseConfig";

export const DEFAULT_ANNUAL_ENTITLEMENTS = {
  PL: 18,
  SL: 8,
  CL: 8,
};

// Which attendance-register marks count against the generic carry-forward categories.
function markWeightForPl(mark) {
  return registerPlSlClLeaveDayWeight(mark, "PL");
}

function markWeightForSl(mark) {
  return registerPlSlClLeaveDayWeight(mark, "SL");
}

function markWeightForCl(mark) {
  return registerPlSlClLeaveDayWeight(mark, "CL");
}

function markWeightForSbel(mark) {
  const m = String(mark || "").trim().toUpperCase();
  if (m === "SBEL") return 1;
  return 0;
}

function markWeightForSpla(mark) {
  const m = String(mark || "").trim().toUpperCase();
  if (m === "SPLA" || m === "P/SPLA" || m === "SPLA/P") return 0.5;
  return 0;
}

function markWeightForSplb(mark) {
  const m = String(mark || "").trim().toUpperCase();
  if (m === "SPLB" || m === "P/SPLB" || m === "SPLB/P") return 0.5;
  return 0;
}

function markWeightForSplm(mark) {
  const m = String(mark || "").trim().toUpperCase();
  if (m === "SPLM") return 1;
  return 0;
}

function markWeightForPaternity(mark) {
  const m = String(mark || "").trim().toUpperCase();
  if (m === "PTL") return 1;
  return 0;
}

function markWeightForCoff(mark) {
  const m = String(mark || "").trim().toUpperCase();
  if (m === "CO") return 1;
  if (m === "P/CO" || m === "CO/P") return 0.5;
  return 0;
}

function clampNonNegative(n) {
  const x = Number(n || 0);
  return x < 0 ? 0 : x;
}

export async function getLeaveCarryForwardRules(supabase) {
  const { data, error } = await supabase
    .schema("indus_one")
    .from("leave_carry_forward_rules")
    .select("id, pl_carry_forward_max, sl_carry_forward_max, cl_carry_forward_max")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw error;
  return (
    data || {
      id: 1,
      pl_carry_forward_max: DEFAULT_ANNUAL_ENTITLEMENTS.PL, // fallback to something non-zero
      sl_carry_forward_max: DEFAULT_ANNUAL_ENTITLEMENTS.SL,
      cl_carry_forward_max: 0,
    }
  );
}

export async function upsertLeaveCarryForwardRules(supabase, rules) {
  const { error } = await supabase
    .schema("indus_one")
    .from("leave_carry_forward_rules")
    .upsert(
      {
        id: 1,
        pl_carry_forward_max: rules.pl_carry_forward_max,
        sl_carry_forward_max: rules.sl_carry_forward_max,
        cl_carry_forward_max: 0,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
  if (error) throw error;
}

export async function fetchPlEncashPrefs(supabase) {
  const { data, error } = await supabase
    .schema("indus_one")
    .from("employee_pl_encash_pref")
    .select("employee_code, encash_pl_on_carry_forward");
  if (error) throw error;
  const out = {};
  for (const r of data || []) {
    const code = normalizeAttendanceEmpCode(r.employee_code);
    if (!code) continue;
    out[code] = !!r.encash_pl_on_carry_forward;
  }
  return out;
}

export async function upsertPlEncashPrefs(supabase, prefs) {
  // prefs: { [employee_code]: boolean }
  const rows = Object.entries(prefs || {})
    .map(([employee_code, encash]) => ({
      employee_code: normalizeAttendanceEmpCode(employee_code),
      encash_pl_on_carry_forward: !!encash,
      updated_at: new Date().toISOString(),
    }))
    .filter((r) => !!r.employee_code);
  if (!rows.length) return;
  const { error } = await supabase
    .schema("indus_one")
    .from("employee_pl_encash_pref")
    .upsert(rows, { onConflict: "employee_code" });
  if (error) throw error;
}

const fetchLeaveBalancesInflight = new Map();

/** Run monthly CL/SL accrual for Active Probation and Active Contract (joining after the 15th credits 0.5 for that month). */
export async function runProbationLeaveMonthStartAccrual(supabaseClient, asOfDate = null) {
  const client = supabaseClient || supabase;
  const args = {};
  if (asOfDate) args.p_as_of = String(asOfDate).slice(0, 10);
  const { data, error } = await client.schema("indus_one").rpc("run_probation_leave_month_start_accrual", args);
  if (error) throw error;
  return Number(data || 0);
}

/** Raw probation monthly accrual rows for a year. */
export async function fetchProbationLeaveAccruals(supabaseClient, year) {
  const client = supabaseClient || supabase;
  const { data, error } = await client.schema("indus_one").rpc("fetch_probation_leave_accruals", {
    p_year: Number(year),
  });
  if (error) throw error;
  return data || [];
}

function accrualMonthKey(accrualMonth) {
  return String(accrualMonth || "").slice(0, 7);
}

/**
 * Attach probation accrual totals to yearly balance rows (in-memory only).
 * Does not change opening/used/unused stored columns.
 */
export function enrichLeaveBalancesWithProbationAccruals(balanceRows, accrualRows, asOfDate = new Date()) {
  const asOf = asOfDate instanceof Date ? asOfDate : new Date(asOfDate);
  const asOfMonthKey = `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, "0")}`;

  const byEmp = new Map();
  for (const row of accrualRows || []) {
    const code = normalizeAttendanceEmpCode(row.employee_code);
    if (!code) continue;
    const mk = accrualMonthKey(row.accrual_month);
    if (!mk || mk > asOfMonthKey) continue;
    if (!byEmp.has(code)) {
      byEmp.set(code, { CL: 0, SL: 0, byMonth: {} });
    }
    const bucket = byEmp.get(code);
    const lt = String(row.leave_type || "").toUpperCase();
    const amt = Number(row.amount || 0);
    if (lt !== "CL" && lt !== "SL") continue;
    bucket[lt] += amt;
    if (!bucket.byMonth[mk]) bucket.byMonth[mk] = { CL: 0, SL: 0 };
    bucket.byMonth[mk][lt] += amt;
  }

  return (balanceRows || []).map((row) => {
    const code = normalizeAttendanceEmpCode(row.employee_code);
    const acc = byEmp.get(code) || { CL: 0, SL: 0, byMonth: {} };
    return {
      ...row,
      probation_accrued_cl: acc.CL,
      probation_accrued_sl: acc.SL,
      probation_accrual_by_month: acc.byMonth,
    };
  });
}

/** Available CL/SL including eligible probation monthly accruals (opening + accrued - used). */
export function availableLeaveWithProbationAccrual(balanceRow, leaveTypeCode) {
  const code = String(leaveTypeCode || "").trim().toUpperCase();
  if (code === "CL") {
    return Math.max(
      0,
      Number(balanceRow?.opening_cl || 0) +
        Number(balanceRow?.probation_accrued_cl || 0) -
        Number(balanceRow?.used_cl || 0)
    );
  }
  if (code === "SL") {
    return Math.max(
      0,
      Number(balanceRow?.opening_sl || 0) +
        Number(balanceRow?.probation_accrued_sl || 0) -
        Number(balanceRow?.used_sl || 0)
    );
  }
  const fields = LEAVE_TYPE_BALANCE_FIELDS[code];
  if (!fields) return 0;
  return Math.max(0, Number(balanceRow?.[fields.unused] || 0));
}

function probationAccruedThroughMonth(balanceRow, leaveTypeCode, month) {
  const code = String(leaveTypeCode || "").trim().toUpperCase();
  if (code !== "CL" && code !== "SL") return 0;
  const year = Number(balanceRow?.year);
  const byMonth = balanceRow?.probation_accrual_by_month || {};
  let sum = 0;
  for (let m = 1; m <= Number(month || 0); m += 1) {
    const mk = `${year}-${String(m).padStart(2, "0")}`;
    sum += Number(byMonth[mk]?.[code] || 0);
  }
  return sum;
}

export async function fetchLeaveBalancesForYear(supabaseClient, year) {
  const client = supabaseClient || supabase;
  const key = String(year);
  const inflight = fetchLeaveBalancesInflight.get(key);
  if (inflight) return inflight;

  const promise = (async () => {
    const y = Number(year);
    const now = new Date();
    // Lazy monthly accrual catch-up for Probation + Contract (joining after the 15th credits 0.5).
    if (Number.isFinite(y) && y === now.getFullYear()) {
      try {
        await runProbationLeaveMonthStartAccrual(client);
      } catch (err) {
        console.warn("[probation-accrual] month-start run skipped:", err?.message || err);
      }
    }

    const { data, error } = await client
      .schema("indus_one")
      .from("employee_leave_balances_yearly")
      .select("*")
      .eq("year", y);
    if (error) throw error;

    let accruals = [];
    try {
      accruals = await fetchProbationLeaveAccruals(client, y);
    } catch (err) {
      console.warn("[probation-accrual] fetch skipped:", err?.message || err);
    }

    return enrichLeaveBalancesWithProbationAccruals(data || [], accruals, now);
  })().finally(() => {
    fetchLeaveBalancesInflight.delete(key);
  });

  fetchLeaveBalancesInflight.set(key, promise);
  return promise;
}

/** User-friendly message for leave balance / ledger API failures. */
export function formatLeaveBalanceError(err) {
  const msg = String(err?.message || err?.details || "");
  if (/42501|not authorized|permission denied|row-level security/i.test(msg)) {
    return "You do not have permission to edit leave balances. Contact a super admin.";
  }
  if (/57014|statement timeout|canceling statement/i.test(msg)) {
    return (
      "Leave balance operation timed out on the server. " +
      "Apply the latest leave-balance database migration, wait a minute, then retry."
    );
  }
  return msg || "Unable to complete leave balance operation.";
}

/**
 * Merge a saved balance row into an in-memory year list (avoids full-year refetch after edit).
 */
export function mergeSavedLeaveBalanceRow(balances, savedRow) {
  if (!savedRow) return balances || [];
  const code = normalizeAttendanceEmpCode(savedRow.employee_code);
  const list = [...(balances || [])];
  const idx = list.findIndex((b) => normalizeAttendanceEmpCode(b.employee_code) === code);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...savedRow };
    return list;
  }
  return [...list, savedRow];
}

export async function recalculateEmployeeLeaveEntitlements(supabase, employeeCode, year) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  const y = Number(year);
  if (!code || !Number.isFinite(y)) return;
  const { error } = await supabase.schema("indus_one").rpc("recalculate_employee_leave_entitlements", {
    p_employee_code: code,
    p_year: y,
  });
  if (error) throw error;
}

export async function recalculateAllLeaveEntitlementsForYear(supabase, year) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1900) return 0;
  const { data, error } = await supabase.schema("indus_one").rpc(
    "recalculate_all_leave_entitlements_for_year",
    { p_year: y }
  );
  if (error) throw error;
  return Number(data || 0);
}

function emptyUsedLeaveTotals() {
  return {
    used_pl: 0,
    used_sl: 0,
    used_cl: 0,
    used_sbel: 0,
    used_spla: 0,
    used_splb: 0,
    used_splm: 0,
    used_coff: 0,
    used_paternity: 0,
  };
}

function usedWeightsFromMark(mark) {
  return {
    used_pl: markWeightForPl(mark),
    used_sl: markWeightForSl(mark),
    used_cl: markWeightForCl(mark),
    used_sbel: markWeightForSbel(mark),
    used_spla: markWeightForSpla(mark),
    used_splb: markWeightForSplb(mark),
    used_splm: markWeightForSplm(mark),
    used_coff: markWeightForCoff(mark),
    used_paternity: markWeightForPaternity(mark),
  };
}

/** Leave-type key → used_* field used by the Yearly Balance Ledger “Used” tab. */
const USED_LEAVE_WEIGHT_BY_TYPE = {
  pl: markWeightForPl,
  sl: markWeightForSl,
  cl: markWeightForCl,
  sbel: markWeightForSbel,
  spla: markWeightForSpla,
  splb: markWeightForSplb,
  splm: markWeightForSplm,
  coff: markWeightForCoff,
  paternity: markWeightForPaternity,
};

/**
 * Dates (and day fractions) where a register mark counts toward a leave type’s “Used” total.
 * Same weights as yearly used-leave sync — display only; does not change balances.
 *
 * @returns {{ registerDate: string, mark: string, days: number }[]}
 */
export function buildUsedLeaveDateEntriesFromRegisterRows(
  registerRows,
  { empCode, leaveTypeKey, month = 0 } = {}
) {
  const code = normalizeAttendanceEmpCode(empCode);
  const typeKey = String(leaveTypeKey || "")
    .trim()
    .toLowerCase();
  const weightFn = USED_LEAVE_WEIGHT_BY_TYPE[typeKey];
  const monthCap = Number(month);
  const filterMonth = Number.isInteger(monthCap) && monthCap >= 1 && monthCap <= 12 ? monthCap : 0;
  if (!code || !weightFn) return [];

  const out = [];
  for (const row of registerRows || []) {
    if (normalizeAttendanceEmpCode(row.employee_code) !== code) continue;
    const registerDate = String(row.register_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(registerDate)) continue;
    if (filterMonth && registerMonthFromDate(registerDate) !== filterMonth) continue;
    const days = Number(weightFn(row.mark) || 0);
    if (!(days > 0)) continue;
    out.push({
      registerDate,
      mark: String(row.mark || "").trim(),
      days,
    });
  }
  out.sort((a, b) => String(a.registerDate).localeCompare(String(b.registerDate)));
  return out;
}

/**
 * Load used-leave dates for one employee / leave type from the attendance register.
 * Optional `month` (1–12) limits to that calendar month (ledger month filter).
 */
export async function fetchUsedLeaveDatesForEmployee(
  supabaseClient,
  { year, empCode, leaveTypeKey, month = 0 } = {}
) {
  const y = Number(year);
  const code = normalizeAttendanceEmpCode(empCode);
  if (!supabaseClient || !code || !Number.isFinite(y) || y < 1900) return [];
  const rows = await fetchRegisterMarksForEmployeeYear(supabaseClient, code, y);
  return buildUsedLeaveDateEntriesFromRegisterRows(rows, { empCode: code, leaveTypeKey, month });
}

function isoLeaveDate(value) {
  return normalizeDbDate(value) || String(value || "").slice(0, 10) || "";
}

function leaveRequestIsApproved(row) {
  const overall = String(row?.overall_status ?? "")
    .trim()
    .toLowerCase();
  const status = String(row?.status ?? "")
    .trim()
    .toLowerCase();
  const terminal = ["approved", "rejected", "cancelled", "withdrawn"];
  const effective = terminal.includes(overall) ? overall : status;
  return effective === "approved";
}

function leaveTypeIsPl(value) {
  return String(value || "")
    .trim()
    .toUpperCase() === "PL";
}

function appliedMarkRows(request) {
  const rows = request?.applied_day_marks;
  return Array.isArray(rows) ? rows : [];
}

function appliedMarkForDate(request, isoDate) {
  for (const row of appliedMarkRows(request)) {
    const date = isoLeaveDate(row?.date || row?.register_date);
    if (date === isoDate) return String(row?.mark || row?.applied_mark || "").trim();
  }
  return "";
}

function appliedDatesForRequest(request) {
  const dates = new Set();
  for (const row of appliedMarkRows(request)) {
    const date = isoLeaveDate(row?.date || row?.register_date);
    if (date) dates.add(date);
  }
  return dates;
}

function eachIsoDate(fromDate, toDate) {
  const from = isoLeaveDate(fromDate);
  const to = isoLeaveDate(toDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return [];
  const out = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor.getTime() <= end.getTime()) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function requestCoversPlDate(request, isoDate) {
  if (!request || !isoDate) return false;
  const appliedDates = appliedDatesForRequest(request);
  if (appliedDates.size) return appliedDates.has(isoDate);
  const from = isoLeaveDate(request.from_date);
  const to = isoLeaveDate(request.to_date);
  return Boolean(from && to && isoDate >= from && isoDate <= to);
}

/**
 * PL used dates for one employee.
 * A date is listed only when the attendance register mark counts toward PL Used.
 * Approved PL applications and leave attendance deductions label the half-day,
 * multi-day range, and application for that counted date.
 * Display only — does not change balances, marks, or leave records.
 */
export function buildPlUsedDateEntries({
  registerRows = [],
  approvedRequests = [],
  attendanceMarks = [],
  ledgerRows = [],
  empCode,
  year,
  month = 0,
} = {}) {
  const code = normalizeAttendanceEmpCode(empCode);
  const y = Number(year);
  if (!code) return { entries: [], groups: [], totalDays: 0 };

  const monthCap = Number(month);
  const filterMonth = Number.isInteger(monthCap) && monthCap >= 1 && monthCap <= 12 ? monthCap : 0;

  const registerByDate = new Map();
  for (const row of registerRows || []) {
    if (normalizeAttendanceEmpCode(row?.employee_code) !== code) continue;
    const registerDate = isoLeaveDate(row?.register_date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(registerDate)) continue;
    if (Number.isFinite(y) && y >= 1900 && Number(registerDate.slice(0, 4)) !== y) continue;
    if (filterMonth && registerMonthFromDate(registerDate) !== filterMonth) continue;
    const days = Number(markWeightForPl(row?.mark) || 0);
    if (!(days > 0)) continue;
    const prev = registerByDate.get(registerDate);
    if (!prev || days > prev.days) {
      registerByDate.set(registerDate, {
        registerDate,
        mark: String(row?.mark || "").trim(),
        days,
        leaveRequestId: row?.leave_request_id ? String(row.leave_request_id) : "",
      });
    }
  }

  const linkedRequestIds = new Set(
    [...registerByDate.values()].map((day) => day.leaveRequestId).filter(Boolean)
  );
  for (const mark of attendanceMarks || []) {
    if (mark?.reverted) continue;
    if (normalizeAttendanceEmpCode(mark?.employee_code) !== code) continue;
    if (mark?.leave_request_id) linkedRequestIds.add(String(mark.leave_request_id));
  }

  const requestsById = new Map();
  const plRequests = [];
  for (const request of approvedRequests || []) {
    if (!leaveRequestIsApproved(request)) continue;
    const requestCode = normalizeAttendanceEmpCode(request?.employee_code);
    const id = request?.id != null ? String(request.id) : "";
    if (requestCode && requestCode !== code) continue;
    if (!requestCode && (!id || !linkedRequestIds.has(id))) continue;
    if (id) requestsById.set(id, request);
    if (leaveTypeIsPl(request?.leave_type_code || request?.leave_type)) plRequests.push(request);
  }

  const deductionByDate = new Map();
  for (const mark of attendanceMarks || []) {
    if (mark?.reverted) continue;
    if (normalizeAttendanceEmpCode(mark?.employee_code) !== code) continue;
    const registerDate = isoLeaveDate(mark?.register_date);
    if (!registerByDate.has(registerDate)) continue;
    const appliedMark = String(mark?.applied_mark || "").trim();
    const deducted = Number(markWeightForPl(appliedMark) || 0);
    if (!(deducted > 0) && !leaveTypeIsPl(appliedMark)) continue;
    deductionByDate.set(registerDate, {
      leaveRequestId: mark?.leave_request_id ? String(mark.leave_request_id) : "",
      appliedMark,
      deductedDays: deducted > 0 ? deducted : 0,
    });
  }

  const ledgerNetByRequest = new Map();
  for (const row of ledgerRows || []) {
    if (!leaveTypeIsPl(row?.leave_type_code)) continue;
    if (normalizeAttendanceEmpCode(row?.employee_code) && normalizeAttendanceEmpCode(row.employee_code) !== code) {
      continue;
    }
    if (Number.isFinite(y) && Number(row?.year) && Number(row.year) !== y) continue;
    const requestId = row?.leave_request_id ? String(row.leave_request_id) : "";
    if (!requestId) continue;
    const delta = Number(row?.delta_days || 0);
    if (!Number.isFinite(delta)) continue;
    // Deduct rows are negative; restore rows are positive. Net consumption is the opposite sign.
    ledgerNetByRequest.set(requestId, Number(ledgerNetByRequest.get(requestId) || 0) - delta);
  }

  const entries = [...registerByDate.values()]
    .sort((a, b) => a.registerDate.localeCompare(b.registerDate))
    .map((day) => {
      const deduction = deductionByDate.get(day.registerDate) || null;
      const linkedId = day.leaveRequestId || deduction?.leaveRequestId || "";
      let request = linkedId ? requestsById.get(linkedId) || null : null;
      if (request && !leaveTypeIsPl(request.leave_type_code || request.leave_type)) {
        const applied = appliedMarkForDate(request, day.registerDate) || deduction?.appliedMark || "";
        if (!(markWeightForPl(applied) > 0)) request = null;
      }
      if (!request) {
        request =
          plRequests.find((item) => requestCoversPlDate(item, day.registerDate)) ||
          null;
      }
      const from = request ? isoLeaveDate(request.from_date) : day.registerDate;
      const to = request ? isoLeaveDate(request.to_date) : day.registerDate;
      const requestDays = request ? Number(request.days) : day.days;
      const multiDay = Boolean(request && (from !== to || requestDays > 1));
      const halfDay = day.days === 0.5;
      const requestId = request?.id != null ? String(request.id) : linkedId;
      return {
        registerDate: day.registerDate,
        mark: day.mark,
        days: day.days,
        halfDay,
        multiDay,
        applicationFrom: from || day.registerDate,
        applicationTo: to || day.registerDate,
        applicationDays: Number.isFinite(requestDays) ? requestDays : day.days,
        requestId: requestId || "",
        deductionMark: deduction?.appliedMark || day.mark,
        deductionDays: deduction?.deductedDays > 0 ? deduction.deductedDays : day.days,
        requestNetDeducted: requestId ? Number(ledgerNetByRequest.get(requestId) || 0) : 0,
      };
    });

  const totalDays = entries.reduce((sum, entry) => sum + Number(entry.days || 0), 0);
  return {
    entries,
    groups: groupPlUsedDateEntries(entries),
    totalDays: Math.round(totalDays * 100) / 100,
  };
}

/** Group counted PL dates by application so multi-day leave shows as one range. */
export function groupPlUsedDateEntries(entries) {
  const groups = [];
  const indexByKey = new Map();
  for (const entry of entries || []) {
    const key = entry.requestId
      ? `req:${entry.requestId}`
      : `day:${entry.registerDate}`;
    let group = indexByKey.get(key);
    if (!group) {
      group = {
        key,
        requestId: entry.requestId || "",
        applicationFrom: entry.applicationFrom || entry.registerDate,
        applicationTo: entry.applicationTo || entry.registerDate,
        multiDay: Boolean(entry.multiDay),
        halfDay: false,
        totalDays: 0,
        dates: [],
      };
      indexByKey.set(key, group);
      groups.push(group);
    }
    group.dates.push(entry);
    group.totalDays = Math.round((group.totalDays + Number(entry.days || 0)) * 100) / 100;
    if (entry.applicationFrom && entry.applicationFrom < group.applicationFrom) {
      group.applicationFrom = entry.applicationFrom;
    }
    if (entry.applicationTo && entry.applicationTo > group.applicationTo) {
      group.applicationTo = entry.applicationTo;
    }
    group.multiDay = group.multiDay || Boolean(entry.multiDay) || group.dates.length > 1;
  }
  for (const group of groups) {
    group.dates.sort((a, b) => String(a.registerDate).localeCompare(String(b.registerDate)));
    group.halfDay = group.dates.length === 1 && Number(group.dates[0]?.days) === 0.5;
  }

  const linked = groups.filter((group) => group.requestId);
  const unlinkedDates = groups
    .filter((group) => !group.requestId)
    .flatMap((group) => group.dates)
    .sort((a, b) => String(a.registerDate).localeCompare(String(b.registerDate)));
  const ranged = [];
  for (const entry of unlinkedDates) {
    const prev = ranged[ranged.length - 1];
    const prevDate = prev?.dates?.[prev.dates.length - 1]?.registerDate;
    if (prev && prevDate && nextIsoDate(prevDate) === entry.registerDate) {
      prev.dates.push(entry);
      prev.applicationTo = entry.registerDate;
      prev.totalDays = Math.round((prev.totalDays + Number(entry.days || 0)) * 100) / 100;
      prev.multiDay = true;
      prev.halfDay = false;
      continue;
    }
    ranged.push({
      key: `range:${entry.registerDate}`,
      requestId: "",
      applicationFrom: entry.registerDate,
      applicationTo: entry.registerDate,
      multiDay: false,
      halfDay: Number(entry.days) === 0.5,
      totalDays: Number(entry.days || 0),
      dates: [entry],
    });
  }

  return [...linked, ...ranged].sort((a, b) =>
    String(a.dates[0]?.registerDate || "").localeCompare(String(b.dates[0]?.registerDate || ""))
  );
}

function nextIsoDate(isoDate) {
  const dates = eachIsoDate(isoDate, isoDate);
  if (!dates.length) return "";
  const cursor = new Date(`${isoDate}T00:00:00Z`);
  cursor.setUTCDate(cursor.getUTCDate() + 1);
  return cursor.toISOString().slice(0, 10);
}

async function fetchRowsByEmployeeVariants(queryFactory, variants) {
  const { data, error } = await queryFactory(variants);
  if (error) throw error;
  return data || [];
}

/**
 * Read PL used dates for one employee from the register, approved PL applications,
 * and leave attendance deductions. Does not write leave data.
 */
export async function fetchPlUsedDatesForEmployee(
  supabaseClient,
  { year, empCode, month = 0 } = {}
) {
  const y = Number(year);
  const code = normalizeAttendanceEmpCode(empCode);
  const empty = { entries: [], groups: [], totalDays: 0 };
  if (!supabaseClient || !code || !Number.isFinite(y) || y < 1900) return empty;

  const variants = attendanceEmpCodeLookupVariants(code);
  const fromDate = `${y}-01-01`;
  const toDate = `${y}-12-31`;

  const registerRows = await fetchRowsByEmployeeVariants(
    (codes) =>
      supabaseClient
        .from(ATTENDANCE_REGISTER_TABLE)
        .select("employee_code,register_date,mark,leave_request_id")
        .in("employee_code", codes)
        .gte("register_date", fromDate)
        .lte("register_date", toDate),
    variants
  );

  let normalizedRegister = (registerRows || []).map((row) => ({
    ...row,
    employee_code: code,
    register_date: isoLeaveDate(row.register_date),
  }));
  if (code === "8140") {
    normalizedRegister = await adjustRegisterRowsForEmployee8140PlUsage(
      supabaseClient,
      normalizedRegister,
      y
    );
  }

  let approvedRequests = [];
  let attendanceMarks = [];
  let ledgerRows = [];
  try {
    const [requestRes, markRes, ledgerRes] = await Promise.all([
      supabaseClient
        .schema("indus_one")
        .from("admin_leave_requests")
        .select(
          "id, employee_code, leave_type_code, from_date, to_date, days, status, overall_status, paid_leave_days, lwp_days, applied_day_marks"
        )
        .in("employee_code", variants)
        .lte("from_date", toDate)
        .gte("to_date", fromDate),
      supabaseClient
        .schema("indus_one")
        .from("admin_leave_attendance_marks")
        .select("leave_request_id, employee_code, register_date, applied_mark, reverted")
        .in("employee_code", variants)
        .gte("register_date", fromDate)
        .lte("register_date", toDate),
      supabaseClient
        .schema("indus_one")
        .from("admin_leave_balance_ledger")
        .select("leave_request_id, employee_code, year, leave_type_code, delta_days, entry_type")
        .in("employee_code", variants)
        .eq("year", y)
        .eq("leave_type_code", "PL"),
    ]);
    if (!requestRes.error) approvedRequests = requestRes.data || [];
    if (!markRes.error) attendanceMarks = markRes.data || [];
    if (!ledgerRes.error) ledgerRows = ledgerRes.data || [];

    const linkedIds = [
      ...new Set(
        [
          ...normalizedRegister.map((row) => row.leave_request_id),
          ...attendanceMarks.map((row) => row.leave_request_id),
        ]
          .filter(Boolean)
          .map((id) => String(id))
      ),
    ];

    if (requestRes.error || approvedRequests.length === 0) {
      try {
        const { fetchApiWithAuth } = await import("./apiBase");
        const rangeQuery = `from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`;
        const result = await fetchApiWithAuth(`/api/admin/leave-requests?${rangeQuery}`);
        const apiRows = [...(result?.data?.adminRows || []), ...(result?.data?.lmsRows || [])];
        if (result?.ok && apiRows.length) {
          const linked = new Set(linkedIds);
          approvedRequests = apiRows.filter((row) => {
            const rowCode = normalizeAttendanceEmpCode(row?.employee_code);
            if (rowCode === code) return true;
            return Boolean(row?.id && linked.has(String(row.id)));
          });
        }
      } catch (apiErr) {
        console.warn("PL used-date leave applications unavailable:", apiErr?.message || apiErr);
      }
    }

    const missingLinkedIds = linkedIds.filter(
      (id) => !approvedRequests.some((req) => String(req.id) === id)
    );

    if (missingLinkedIds.length) {
      const linkedRes = await supabaseClient
        .schema("indus_one")
        .from("admin_leave_requests")
        .select(
          "id, employee_code, leave_type_code, from_date, to_date, days, status, overall_status, paid_leave_days, lwp_days, applied_day_marks"
        )
        .in("id", missingLinkedIds);
      if (!linkedRes.error) approvedRequests = approvedRequests.concat(linkedRes.data || []);
    }
  } catch (err) {
    console.warn("PL used-date application details unavailable:", err?.message || err);
  }

  return buildPlUsedDateEntries({
    registerRows: normalizedRegister,
    approvedRequests,
    attendanceMarks: (attendanceMarks || []).map((row) => ({ ...row, employee_code: code })),
    ledgerRows: (ledgerRows || []).map((row) => ({ ...row, employee_code: code })),
    empCode: code,
    year: y,
    month,
  });
}

function hasUsedLeaveWeight(weights) {
  return Object.values(weights || {}).some((n) => Number(n) > 0);
}

function addUsedLeaveWeights(target, weights) {
  if (!target || !weights) return;
  target.used_pl += Number(weights.used_pl || 0);
  target.used_sl += Number(weights.used_sl || 0);
  target.used_cl += Number(weights.used_cl || 0);
  target.used_sbel += Number(weights.used_sbel || 0);
  target.used_spla += Number(weights.used_spla || 0);
  target.used_splb += Number(weights.used_splb || 0);
  target.used_splm += Number(weights.used_splm || 0);
  target.used_coff += Number(weights.used_coff || 0);
  target.used_paternity += Number(weights.used_paternity || 0);
}

function registerMonthFromDate(registerDate) {
  const month = Number(String(registerDate || "").slice(5, 7));
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : 0;
}

function buildUsedLeaveTotalsByEmployee(registerRows) {
  const usedByEmp = {};
  for (const row of registerRows || []) {
    const emp_code = normalizeAttendanceEmpCode(row.employee_code);
    if (!emp_code) continue;
    const weights = usedWeightsFromMark(row.mark);
    if (!hasUsedLeaveWeight(weights)) continue;
    if (!usedByEmp[emp_code]) usedByEmp[emp_code] = emptyUsedLeaveTotals();
    addUsedLeaveWeights(usedByEmp[emp_code], weights);
  }
  return usedByEmp;
}

function buildUsedLeaveTotalsByEmployeeAndMonth(registerRows) {
  const byEmpMonth = {};
  for (const row of registerRows || []) {
    const emp_code = normalizeAttendanceEmpCode(row.employee_code);
    const month = registerMonthFromDate(row.register_date);
    if (!emp_code || !month) continue;
    const weights = usedWeightsFromMark(row.mark);
    if (!hasUsedLeaveWeight(weights)) continue;
    if (!byEmpMonth[emp_code]) byEmpMonth[emp_code] = {};
    if (!byEmpMonth[emp_code][month]) byEmpMonth[emp_code][month] = emptyUsedLeaveTotals();
    addUsedLeaveWeights(byEmpMonth[emp_code][month], weights);
  }
  return byEmpMonth;
}

export function getUsedLeaveForMonth(byEmpMonth, empCode, month) {
  const code = normalizeAttendanceEmpCode(empCode);
  const m = Number(month);
  if (!code || !Number.isInteger(m) || m < 1 || m > 12) return emptyUsedLeaveTotals();
  const found = byEmpMonth?.[code]?.[m];
  return found ? { ...emptyUsedLeaveTotals(), ...found } : emptyUsedLeaveTotals();
}

export function getUsedLeaveThroughMonth(byEmpMonth, empCode, throughMonth) {
  const code = normalizeAttendanceEmpCode(empCode);
  const cap = Number(throughMonth);
  const out = emptyUsedLeaveTotals();
  if (!code || !Number.isInteger(cap) || cap < 1) return out;
  const months = byEmpMonth?.[code] || {};
  for (let m = 1; m <= Math.min(cap, 12); m += 1) {
    addUsedLeaveWeights(out, months[m]);
  }
  return out;
}

export async function fetchLeaveUsageBreakdownFromDailyRegister(supabase, year) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1900) return { yearTotals: {}, byEmpMonth: {} };
  const registerRows = await fetchRegisterMarksForYear(supabase, y);
  return {
    yearTotals: buildUsedLeaveTotalsByEmployee(registerRows),
    byEmpMonth: buildUsedLeaveTotalsByEmployeeAndMonth(registerRows),
  };
}

/**
 * Leave Management used totals. Employee 8140 multi-day PL days with a punch
 * are counted from the punch mark, so that PL day is not used.
 * Display only — stored balances and other employees stay unchanged.
 */
export async function fetchLeaveUsageBreakdownForLeaveManagement(supabase, year) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1900) return { yearTotals: {}, byEmpMonth: {} };
  const registerRows = await fetchRegisterMarksForYear(supabase, y);
  const usageRows = await adjustRegisterRowsForEmployee8140PlUsage(supabase, registerRows, y);
  return {
    yearTotals: buildUsedLeaveTotalsByEmployee(usageRows),
    byEmpMonth: buildUsedLeaveTotalsByEmployeeAndMonth(usageRows),
  };
}

export async function fetchLeaveUsageFromDailyRegister(supabase, year) {
  const { yearTotals } = await fetchLeaveUsageBreakdownFromDailyRegister(supabase, year);
  return yearTotals;
}

function openingMinusUsed(opening, used) {
  return Math.max(0, Number(opening || 0) - Number(used || 0));
}

const EXTENDED_LEAVE_BALANCE_FIELDS = [
  { opening: "opening_sbel", used: "used_sbel", unused: "unused_sbel" },
  { opening: "opening_spla", used: "used_spla", unused: "unused_spla" },
  { opening: "opening_splb", used: "used_splb", unused: "unused_splb" },
  { opening: "opening_splm", used: "used_splm", unused: "unused_splm" },
  { opening: "opening_coff", used: "used_coff", unused: "unused_coff" },
  { opening: "opening_paternity", used: "used_paternity", unused: "unused_paternity" },
];

function readExtendedLeaveBalanceFields(input = {}) {
  const out = {};
  for (const field of EXTENDED_LEAVE_BALANCE_FIELDS) {      out[field.opening] = clampNonNegative(input[field.opening]);
    out[field.used] = clampNonNegative(input[field.used]);
    out[field.unused] = openingMinusUsed(out[field.opening], out[field.used]);
  }
  return out;
}

function valueFromCurrentOrFallback(current, key, fallback = 0) {
  if (current && Object.prototype.hasOwnProperty.call(current, key)) {
    return Number(current[key] || 0);
  }
  return Number(fallback || 0);
}

/**
 * Computes yearly balances in `indus_one.employee_leave_balances_yearly`.
 * - CL never carries forward (cap = 0).
 * - SL carries forward up to `sl_carry_forward_max`; remaining unused expires.
 * - PL carries forward up to `pl_carry_forward_max` unless employee prefers encashment.
 */
export async function processLeaveBalancesYear(supabase, year) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1900) return;

  const [employees, rules, plPrefs] = await Promise.all([
    fetchActiveEmployees(supabase),
    getLeaveCarryForwardRules(supabase),
    fetchPlEncashPrefs(supabase),
  ]);

  const prevYear = y - 1;
  const { data: prevBalances, error: prevErr } = await supabase
    .schema("indus_one")
    .from("employee_leave_balances_yearly")
    .select("employee_code, carried_pl, carried_sl, carried_cl")
    .eq("year", prevYear);
  if (prevErr) throw prevErr;

  const prevByEmp = {};
  for (const r of prevBalances || []) {
    const code = normalizeAttendanceEmpCode(r.employee_code);
    if (!code) continue;
    prevByEmp[code] = r;
  }

  const currentBalances = await fetchLeaveBalancesForYear(supabase, y);
  const currentByEmp = {};
  for (const row of currentBalances || []) {
    const code = normalizeAttendanceEmpCode(row.employee_code);
    if (!code) continue;
    currentByEmp[code] = row;
  }

  const usedByEmp = await fetchLeaveUsageFromDailyRegister(supabase, y);

  const usageRows = (employees || [])
    .map((e) => {
      const emp_code = normalizeAttendanceEmpCode(e.empCode);
      if (!emp_code) return null;
      const prev = prevByEmp[emp_code] || {};
      const current = currentByEmp[emp_code] || null;
      const used = usedByEmp[emp_code] || emptyUsedLeaveTotals();

      return {
        employee_code: emp_code,
        year: y,
        opening_pl: valueFromCurrentOrFallback(current, "opening_pl", prev.carried_pl),
        opening_sl: valueFromCurrentOrFallback(current, "opening_sl", prev.carried_sl),
        opening_cl: valueFromCurrentOrFallback(current, "opening_cl", prev.carried_cl),
        opening_sbel: valueFromCurrentOrFallback(current, "opening_sbel", 0),
        opening_spla: valueFromCurrentOrFallback(current, "opening_spla", 0),
        opening_splb: valueFromCurrentOrFallback(current, "opening_splb", 0),
        opening_splm: valueFromCurrentOrFallback(current, "opening_splm", 0),
        opening_coff: valueFromCurrentOrFallback(current, "opening_coff", 0),
        opening_paternity: valueFromCurrentOrFallback(current, "opening_paternity", 0),
        used_pl: clampNonNegative(used.used_pl),
        used_sl: clampNonNegative(used.used_sl),
        used_cl: clampNonNegative(used.used_cl),
        used_sbel: clampNonNegative(used.used_sbel),
        used_spla: clampNonNegative(used.used_spla),
        used_splb: clampNonNegative(used.used_splb),
        used_splm: clampNonNegative(used.used_splm),
        used_coff: clampNonNegative(used.used_coff),
        used_paternity: clampNonNegative(used.used_paternity),
        processed_at: new Date().toISOString(),
      };
    })
    .filter(Boolean);

  if (usageRows.length) {
    const { error: usageErr } = await supabase
      .schema("indus_one")
      .from("employee_leave_balances_yearly")
      .upsert(usageRows, { onConflict: "employee_code,year" });
    if (usageErr) throw usageErr;
  }

  await recalculateAllLeaveEntitlementsForYear(supabase, y);

  const balances = await fetchLeaveBalancesForYear(supabase, y);
  const balanceByCode = {};
  for (const row of balances) {
    const code = normalizeAttendanceEmpCode(row.employee_code);
    if (!code) continue;
    balanceByCode[code] = row;
  }

  const rowsToUpsert = (employees || [])
    .map((e) => {
    const emp_code = normalizeAttendanceEmpCode(e.empCode);
    if (!emp_code) return null;
    const bal = balanceByCode[emp_code] || {};

    const unused_pl = openingMinusUsed(bal.opening_pl, bal.used_pl);
    const unused_sl = openingMinusUsed(bal.opening_sl, bal.used_sl);
    const unused_cl = openingMinusUsed(bal.opening_cl, bal.used_cl);

    const plCarryCap = Number(rules.pl_carry_forward_max ?? 0);
    const slCarryCap = Number(rules.sl_carry_forward_max ?? 0);
    const clCarryCap = Number(rules.cl_carry_forward_max ?? 0);

    const plCarryAmount = Math.min(unused_pl, plCarryCap);
    const slCarryAmount = Math.min(unused_sl, slCarryCap);
    const clCarryAmount = Math.min(unused_cl, clCarryCap);

    const encash = !!plPrefs[emp_code];
    const carried_pl = encash ? 0 : plCarryAmount;
    const encashed_pl = encash ? plCarryAmount : 0;

    return {
      employee_code: emp_code,
      year: y,
      opening_pl: Number(bal.opening_pl || 0),
      opening_sl: Number(bal.opening_sl || 0),
      opening_cl: Number(bal.opening_cl || 0),
      pl_entitlement: Number(bal.pl_entitlement || 0),
      sl_entitlement: Number(bal.sl_entitlement || 0),
      cl_entitlement: Number(bal.cl_entitlement || 0),
      sbel_entitlement: Number(bal.sbel_entitlement || 0),
      spla_entitlement: Number(bal.spla_entitlement || 0),
      splb_entitlement: Number(bal.splb_entitlement || 0),
      splm_entitlement: Number(bal.splm_entitlement || 0),
      paternity_entitlement: Number(bal.paternity_entitlement || 0),
      used_pl: Number(bal.used_pl || 0),
      used_sl: Number(bal.used_sl || 0),
      used_cl: Number(bal.used_cl || 0),
      used_sbel: Number(bal.used_sbel || 0),
      used_spla: Number(bal.used_spla || 0),
      used_splb: Number(bal.used_splb || 0),
      used_splm: Number(bal.used_splm || 0),
      used_coff: Number(bal.used_coff || 0),
      used_paternity: Number(bal.used_paternity || 0),
      unused_pl,
      unused_sl,
      unused_cl,
      ...readExtendedLeaveBalanceFields(bal),
      carried_pl,
      carried_sl: slCarryAmount,
      carried_cl: clCarryAmount,
      expired_pl: Math.max(0, unused_pl - plCarryAmount),
      expired_sl: Math.max(0, unused_sl - slCarryAmount),
      expired_cl: Math.max(0, unused_cl - clCarryAmount),
      encashed_pl,
      processed_at: new Date().toISOString(),
    };
  })
  .filter(Boolean);

  // Upsert all computed rows.
  const { error } = await supabase
    .schema("indus_one")
    .from("employee_leave_balances_yearly")
    .upsert(rowsToUpsert, { onConflict: "employee_code,year" });
  if (error) throw error;
}

/**
 * Fetch one employee's yearly leave balance row (or null).
 */
export async function fetchLeaveBalanceForEmployee(supabase, employeeCode, year) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  const y = Number(year);
  if (!code || !Number.isFinite(y) || y < 1900) return null;
  const { data, error } = await supabase
    .schema("indus_one")
    .from("employee_leave_balances_yearly")
    .select("*")
    .eq("employee_code", code)
    .eq("year", y)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * Year-end PL/SL rollover for a single employee (same rules as processLeaveBalancesYear).
 * Writes carried / expired / encashed on `year`, and seeds next year's openings from carried.
 */
export async function processLeaveBalanceForEmployee(supabase, employeeCode, year) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  const y = Number(year);
  if (!code) throw new Error("Employee code is required for leave rollover.");
  if (!Number.isFinite(y) || y < 1900) throw new Error("Valid year is required for leave rollover.");

  const [rules, plPrefs] = await Promise.all([
    getLeaveCarryForwardRules(supabase),
    fetchPlEncashPrefs(supabase),
  ]);

  const prevYear = y - 1;
  const { data: prevRow, error: prevErr } = await supabase
    .schema("indus_one")
    .from("employee_leave_balances_yearly")
    .select("employee_code, carried_pl, carried_sl, carried_cl")
    .eq("employee_code", code)
    .eq("year", prevYear)
    .maybeSingle();
  if (prevErr) throw prevErr;

  let current = await fetchLeaveBalanceForEmployee(supabase, code, y);
  const usedMap = await fetchLeaveUsageFromDailyRegister(supabase, y);
  const used = usedMap[code] || emptyUsedLeaveTotals();

  const openingSeed = {
    employee_code: code,
    year: y,
    opening_pl: valueFromCurrentOrFallback(current, "opening_pl", prevRow?.carried_pl),
    opening_sl: valueFromCurrentOrFallback(current, "opening_sl", prevRow?.carried_sl),
    opening_cl: valueFromCurrentOrFallback(current, "opening_cl", prevRow?.carried_cl),
    opening_sbel: valueFromCurrentOrFallback(current, "opening_sbel", 0),
    opening_spla: valueFromCurrentOrFallback(current, "opening_spla", 0),
    opening_splb: valueFromCurrentOrFallback(current, "opening_splb", 0),
    opening_splm: valueFromCurrentOrFallback(current, "opening_splm", 0),
    opening_coff: valueFromCurrentOrFallback(current, "opening_coff", 0),
    opening_paternity: valueFromCurrentOrFallback(current, "opening_paternity", 0),
    used_pl: clampNonNegative(used.used_pl),
    used_sl: clampNonNegative(used.used_sl),
    used_cl: clampNonNegative(used.used_cl),
    used_sbel: clampNonNegative(used.used_sbel),
    used_spla: clampNonNegative(used.used_spla),
    used_splb: clampNonNegative(used.used_splb),
    used_splm: clampNonNegative(used.used_splm),
    used_coff: clampNonNegative(used.used_coff),
    used_paternity: clampNonNegative(used.used_paternity),
    processed_at: new Date().toISOString(),
  };

  const { error: seedErr } = await supabase
    .schema("indus_one")
    .from("employee_leave_balances_yearly")
    .upsert(openingSeed, { onConflict: "employee_code,year" });
  if (seedErr) throw seedErr;

  await recalculateEmployeeLeaveEntitlements(supabase, code, y);
  current = await fetchLeaveBalanceForEmployee(supabase, code, y);

  const unused_pl = openingMinusUsed(current?.opening_pl, current?.used_pl);
  const unused_sl = openingMinusUsed(current?.opening_sl, current?.used_sl);
  const unused_cl = openingMinusUsed(current?.opening_cl, current?.used_cl);

  const plCarryCap = Number(rules.pl_carry_forward_max ?? 0);
  const slCarryCap = Number(rules.sl_carry_forward_max ?? 0);
  const clCarryCap = Number(rules.cl_carry_forward_max ?? 0);

  const plCarryAmount = Math.min(unused_pl, plCarryCap);
  const slCarryAmount = Math.min(unused_sl, slCarryCap);
  const clCarryAmount = Math.min(unused_cl, clCarryCap);

  const encash = !!plPrefs[code];
  const carried_pl = encash ? 0 : plCarryAmount;
  const encashed_pl = encash ? plCarryAmount : 0;

  const closedRow = {
    employee_code: code,
    year: y,
    opening_pl: Number(current?.opening_pl || 0),
    opening_sl: Number(current?.opening_sl || 0),
    opening_cl: Number(current?.opening_cl || 0),
    pl_entitlement: Number(current?.pl_entitlement || 0),
    sl_entitlement: Number(current?.sl_entitlement || 0),
    cl_entitlement: Number(current?.cl_entitlement || 0),
    sbel_entitlement: Number(current?.sbel_entitlement || 0),
    spla_entitlement: Number(current?.spla_entitlement || 0),
    splb_entitlement: Number(current?.splb_entitlement || 0),
    splm_entitlement: Number(current?.splm_entitlement || 0),
    paternity_entitlement: Number(current?.paternity_entitlement || 0),
    used_pl: Number(current?.used_pl || 0),
    used_sl: Number(current?.used_sl || 0),
    used_cl: Number(current?.used_cl || 0),
    used_sbel: Number(current?.used_sbel || 0),
    used_spla: Number(current?.used_spla || 0),
    used_splb: Number(current?.used_splb || 0),
    used_splm: Number(current?.used_splm || 0),
    used_coff: Number(current?.used_coff || 0),
    used_paternity: Number(current?.used_paternity || 0),
    unused_pl,
    unused_sl,
    unused_cl,
    ...readExtendedLeaveBalanceFields(current || {}),
    carried_pl,
    carried_sl: slCarryAmount,
    carried_cl: clCarryAmount,
    expired_pl: Math.max(0, unused_pl - plCarryAmount),
    expired_sl: Math.max(0, unused_sl - slCarryAmount),
    expired_cl: Math.max(0, unused_cl - clCarryAmount),
    encashed_pl,
    processed_at: new Date().toISOString(),
  };

  const { error: closeErr } = await supabase
    .schema("indus_one")
    .from("employee_leave_balances_yearly")
    .upsert(closedRow, { onConflict: "employee_code,year" });
  if (closeErr) throw closeErr;

  // Seed next year openings from carried (do not overwrite if next year already has openings set).
  const nextYear = y + 1;
  const nextExisting = await fetchLeaveBalanceForEmployee(supabase, code, nextYear);
  const nextSeed = {
    employee_code: code,
    year: nextYear,
    opening_pl: valueFromCurrentOrFallback(nextExisting, "opening_pl", carried_pl),
    opening_sl: valueFromCurrentOrFallback(nextExisting, "opening_sl", slCarryAmount),
    opening_cl: valueFromCurrentOrFallback(nextExisting, "opening_cl", clCarryAmount),
    opening_sbel: valueFromCurrentOrFallback(nextExisting, "opening_sbel", 0),
    opening_spla: valueFromCurrentOrFallback(nextExisting, "opening_spla", 0),
    opening_splb: valueFromCurrentOrFallback(nextExisting, "opening_splb", 0),
    opening_splm: valueFromCurrentOrFallback(nextExisting, "opening_splm", 0),
    opening_coff: valueFromCurrentOrFallback(nextExisting, "opening_coff", 0),
    opening_paternity: valueFromCurrentOrFallback(nextExisting, "opening_paternity", 0),
    processed_at: new Date().toISOString(),
  };
  const { error: nextErr } = await supabase
    .schema("indus_one")
    .from("employee_leave_balances_yearly")
    .upsert(nextSeed, { onConflict: "employee_code,year" });
  if (nextErr) throw nextErr;

  return {
    year: y,
    nextYear,
    carried_pl,
    carried_sl: slCarryAmount,
    encashed_pl,
    expired_pl: closedRow.expired_pl,
    expired_sl: closedRow.expired_sl,
    row: closedRow,
  };
}

/**
 * Build a full yearly balance row for manual edit / bulk import.
 * Recomputes unused_* from opening − used.
 */
export function buildLeaveBalanceDbRow(input, year) {
  const emp_code = normalizeAttendanceEmpCode(
    input.employee_code || input.emp_code || input.empCode
  );
  const y = Number(year);
  if (!emp_code || !Number.isFinite(y) || y < 1900) return null;

  const opening_pl = clampNonNegative(input.opening_pl);
  const opening_sl = clampNonNegative(input.opening_sl);
  const opening_cl = clampNonNegative(input.opening_cl);
  const pl_entitlement = clampNonNegative(
    input.pl_entitlement ?? DEFAULT_ANNUAL_ENTITLEMENTS.PL
  );
  const sl_entitlement = clampNonNegative(
    input.sl_entitlement ?? DEFAULT_ANNUAL_ENTITLEMENTS.SL
  );
  const cl_entitlement = clampNonNegative(
    input.cl_entitlement ?? DEFAULT_ANNUAL_ENTITLEMENTS.CL
  );
  const used_pl = clampNonNegative(input.used_pl);
  const used_sl = clampNonNegative(input.used_sl);
  const used_cl = clampNonNegative(input.used_cl);
  const carried_pl = clampNonNegative(input.carried_pl);
  const carried_sl = clampNonNegative(input.carried_sl);
  const carried_cl = clampNonNegative(input.carried_cl);
  const expired_pl = clampNonNegative(input.expired_pl);
  const expired_sl = clampNonNegative(input.expired_sl);
  const expired_cl = clampNonNegative(input.expired_cl);
  const encashed_pl = clampNonNegative(input.encashed_pl);

  const unused_pl = openingMinusUsed(opening_pl, used_pl);
  const unused_sl = openingMinusUsed(opening_sl, used_sl);
  const unused_cl = openingMinusUsed(opening_cl, used_cl);
  const extended = readExtendedLeaveBalanceFields(input);

  return {
    employee_code: emp_code,
    year: y,
    opening_pl,
    opening_sl,
    opening_cl,
    pl_entitlement,
    sl_entitlement,
    cl_entitlement,
    used_pl,
    used_sl,
    used_cl,
    unused_pl,
    unused_sl,
    unused_cl,
    ...extended,
    carried_pl,
    carried_sl,
    carried_cl,
    expired_pl,
    expired_sl,
    expired_cl,
    encashed_pl,
    processed_at: new Date().toISOString(),
  };
}

const LEAVE_BALANCE_UPSERT_CHUNK = 40;

async function applySyncedLeaveUsageRows(supabaseClient, rows) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return { count: 0 };
  const { data, error } = await supabaseClient
    .schema("indus_one")
    .rpc("sync_employee_yearly_leave_usage_batch", { p_rows: list });
  if (error) throw error;
  return { count: Number(data) || list.length };
}

export async function upsertLeaveBalancesBatch(supabase, payloads) {
  const rows = (payloads || []).filter(Boolean);
  if (!rows.length) return { count: 0 };
  for (let i = 0; i < rows.length; i += LEAVE_BALANCE_UPSERT_CHUNK) {
    const chunk = rows.slice(i, i + LEAVE_BALANCE_UPSERT_CHUNK);
    const { error } = await supabase
      .schema("indus_one")
      .from("employee_leave_balances_yearly")
      .upsert(chunk, { onConflict: "employee_code,year" });
    if (error) throw error;
  }
  return { count: rows.length };
}

export async function upsertLeaveBalanceYearly(supabase, input, year, { skipEntitlementRecalc = false } = {}) {
  const row = buildLeaveBalanceDbRow(input, year);
  if (!row) throw new Error("Employee code and year are required.");
  const result = await upsertLeaveBalancesBatch(supabase, [row]);
  if (!skipEntitlementRecalc) {
    await recalculateEmployeeLeaveEntitlements(supabase, row.employee_code, year);
  }
  return result;
}

const DEDUCTIBLE_LEAVE_TYPES = new Set(["PL", "SL", "CL"]);

const LEAVE_TYPE_BALANCE_FIELDS = {
  PL: { opening: "opening_pl", entitlement: "pl_entitlement", used: "used_pl", unused: "unused_pl" },
  SL: { opening: "opening_sl", entitlement: "sl_entitlement", used: "used_sl", unused: "unused_sl" },
  CL: { opening: "opening_cl", entitlement: "cl_entitlement", used: "used_cl", unused: "unused_cl" },
};

function monthNumberFromIsoDate(dateStr) {
  const m = Number(String(dateStr || "").slice(5, 7));
  return Number.isFinite(m) && m >= 1 && m <= 12 ? m : null;
}

function yearNumberFromIsoDate(dateStr) {
  const y = Number(String(dateStr || "").slice(0, 4));
  return Number.isFinite(y) && y >= 1900 ? y : null;
}

function entitlementAccruedThroughMonth(entitlement, month) {
  const ent = Number(entitlement || 0);
  const m = Number(month || 0);
  if (!Number.isFinite(ent) || ent <= 0 || !Number.isFinite(m) || m < 1) return 0;
  return ent * (Math.min(m, 12) / 12);
}

function buildUsedTotalsThroughMonth(registerRows, throughMonth) {
  const filtered = (registerRows || []).filter((row) => {
    const month = monthNumberFromIsoDate(row.register_date);
    return month != null && month <= throughMonth;
  });
  return buildUsedLeaveTotalsByEmployee(filtered);
}

export function computeMonthlyAvailableBalance(balanceRow, leaveTypeCode, month, usedTotals = {}) {
  const code = String(leaveTypeCode || "")
    .trim()
    .toUpperCase();
  const fields = LEAVE_TYPE_BALANCE_FIELDS[code];
  if (!fields || !month) return null;

  const opening = Number(balanceRow?.[fields.opening] || 0);
  const entitlement = Number(
    balanceRow?.[fields.entitlement] ?? DEFAULT_ANNUAL_ENTITLEMENTS[code] ?? 0
  );
  const used = Number(usedTotals?.[fields.used] || 0);
  const probationAccrued = probationAccruedThroughMonth(balanceRow, code, month);
  const pool = opening + entitlementAccruedThroughMonth(entitlement, month) + probationAccrued;
  return Math.max(0, pool - used);
}

export function allocateLeaveDaysByMonth(fromDate, toDate, totalDays) {
  const from = String(fromDate || "").slice(0, 10);
  const to = String(toDate || "").slice(0, 10);
  const days = Number(totalDays || 0);
  if (!from || !to || days <= 0) return {};

  const start = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return {};

  const counts = {};
  let calendarDays = 0;
  for (let cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
    calendarDays += 1;
    const key = `${cursor.getFullYear()}-${cursor.getMonth() + 1}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  if (!calendarDays) return {};

  const out = {};
  for (const [key, count] of Object.entries(counts)) {
    out[key] = (days * count) / calendarDays;
  }
  return out;
}

function allocateActualLeaveDaysByMonth(fromDate, toDate, totalDays, excludedDates = new Set()) {
  const from = String(fromDate || "").slice(0, 10);
  const to = String(toDate || "").slice(0, 10);
  const days = Number(totalDays || 0);
  if (!from || !to || days <= 0) return {};

  const start = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return {};

  const counts = {};
  let eligibleDays = 0;
  for (let cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
    const iso = cursor.toISOString().slice(0, 10);
    if (excludedDates.has(iso)) continue;
    eligibleDays += 1;
    const key = `${cursor.getFullYear()}-${cursor.getMonth() + 1}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  if (!eligibleDays) return {};

  const out = {};
  for (const [key, count] of Object.entries(counts)) {
    out[key] = (days * count) / eligibleDays;
  }
  return out;
}

function yearsSpannedByDateRange(fromDate, toDate) {
  const startYear = yearNumberFromIsoDate(fromDate);
  const endYear = yearNumberFromIsoDate(toDate);
  if (!startYear) return [];
  if (!endYear || endYear === startYear) return [startYear];
  const years = [];
  for (let y = startYear; y <= endYear; y += 1) years.push(y);
  return years;
}

function buildSyncedYearlyBalanceRow(current, used, emp_code, year) {
  const extended = readExtendedLeaveBalanceFields({
    opening_sbel: current.opening_sbel,
    opening_spla: current.opening_spla,
    opening_splb: current.opening_splb,
    opening_splm: current.opening_splm,
    opening_coff: current.opening_coff,
    opening_paternity: current.opening_paternity,
    used_sbel: used.used_sbel,
    used_spla: used.used_spla,
    used_splb: used.used_splb,
    used_splm: used.used_splm,
    used_coff: used.used_coff,
    used_paternity: used.used_paternity,
  });

  return {
    employee_code: emp_code,
    year,
    opening_pl: Number(current.opening_pl || 0),
    opening_sl: Number(current.opening_sl || 0),
    opening_cl: Number(current.opening_cl || 0),
    pl_entitlement: Number(current.pl_entitlement || 0),
    sl_entitlement: Number(current.sl_entitlement || 0),
    cl_entitlement: Number(current.cl_entitlement || 0),
    sbel_entitlement: Number(current.sbel_entitlement || 0),
    spla_entitlement: Number(current.spla_entitlement || 0),
    splb_entitlement: Number(current.splb_entitlement || 0),
    splm_entitlement: Number(current.splm_entitlement || 0),
    paternity_entitlement: Number(current.paternity_entitlement || 0),
    used_pl: clampNonNegative(used.used_pl),
    used_sl: clampNonNegative(used.used_sl),
    used_cl: clampNonNegative(used.used_cl),
    used_sbel: clampNonNegative(used.used_sbel),
    used_spla: clampNonNegative(used.used_spla),
    used_splb: clampNonNegative(used.used_splb),
    used_splm: clampNonNegative(used.used_splm),
    used_coff: clampNonNegative(used.used_coff),
    used_paternity: clampNonNegative(used.used_paternity),
    unused_pl: openingMinusUsed(current.opening_pl, used.used_pl),
    unused_sl: openingMinusUsed(current.opening_sl, used.used_sl),
    unused_cl: openingMinusUsed(current.opening_cl, used.used_cl),
    ...extended,
    carried_pl: Number(current.carried_pl || 0),
    carried_sl: Number(current.carried_sl || 0),
    carried_cl: Number(current.carried_cl || 0),
    expired_pl: Number(current.expired_pl || 0),
    expired_sl: Number(current.expired_sl || 0),
    expired_cl: Number(current.expired_cl || 0),
    encashed_pl: Number(current.encashed_pl || 0),
    processed_at: new Date().toISOString(),
  };
}

export async function syncEmployeeYearlyLeaveFromRegister(supabaseClient, employeeCode, year, options = {}) {
  const { dbEmployeeCode = null, masterCodeMap = null } = options;
  const emp_code = normalizeAttendanceEmpCode(employeeCode);
  const y = Number(year);
  if (!emp_code || !Number.isFinite(y) || y < 1900) return false;

  const codeVariants = [
    ...new Set(
      [
        ...attendanceEmpCodeLookupVariants(emp_code),
        ...attendanceEmpCodeLookupVariants(dbEmployeeCode),
        String(dbEmployeeCode ?? "").trim(),
      ].filter(Boolean)
    ),
  ];
  const [balanceRes, registerRows] = await Promise.all([
    supabaseClient
      .schema("indus_one")
      .from("employee_leave_balances_yearly")
      .select("*")
      .eq("year", y)
      .in("employee_code", codeVariants.length ? codeVariants : [emp_code]),
    fetchRegisterMarksForEmployeeYear(supabaseClient, emp_code, y, {
      extraCodes: codeVariants,
      masterCodeMap,
    }),
  ]);

  if (balanceRes.error) throw balanceRes.error;
  const balanceRows = Array.isArray(balanceRes.data) ? balanceRes.data : balanceRes.data ? [balanceRes.data] : [];
  if (!balanceRows.length) {
    console.warn(
      `Leave balance sync skipped: no yearly balance row for employee ${emp_code} / ${y}. Set opening balances in Leave Management first.`
    );
    return false;
  }

  // Prefer the exact DB/master code row when duplicates exist from prior normalized upserts.
  const dbRaw = String(dbEmployeeCode ?? "").trim();
  const current =
    (dbRaw && balanceRows.find((r) => String(r.employee_code ?? "").trim() === dbRaw)) ||
    balanceRows.find((r) => normalizeAttendanceEmpCode(r.employee_code) === emp_code) ||
    balanceRows[0];

  const usedByEmp = buildUsedLeaveTotalsByEmployee(registerRows || []);
  const used = usedByEmp[emp_code] || emptyUsedLeaveTotals();
  // Keep the existing primary-key employee_code (do not strip leading zeros) so upsert updates the real row.
  const balanceEmployeeCode = String(current.employee_code ?? "").trim() || emp_code;
  await applySyncedLeaveUsageRows(supabaseClient, [
    buildSyncedYearlyBalanceRow(current, used, balanceEmployeeCode, y),
  ]);
  return true;
}

export async function syncYearlyLeaveBalancesFromRegister(supabase, year) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1900) return 0;

  const [employees, balances, registerRows] = await Promise.all([
    fetchActiveEmployees(supabase),
    fetchLeaveBalancesForYear(supabase, y),
    fetchRegisterMarksForYear(supabase, y),
  ]);

  const usedByEmp = buildUsedLeaveTotalsByEmployee(registerRows);
  const currentByEmp = {};
  for (const row of balances || []) {
    const code = normalizeAttendanceEmpCode(row.employee_code);
    if (!code) continue;
    // Prefer keeping the first/exact master-coded row when duplicates exist.
    if (!currentByEmp[code]) currentByEmp[code] = row;
  }

  const rows = (employees || [])
    .map((employee) => {
      const emp_code = normalizeAttendanceEmpCode(employee.empCode);
      if (!emp_code) return null;
      const current = currentByEmp[emp_code];
      if (!current) return null;
      const used = usedByEmp[emp_code] || emptyUsedLeaveTotals();
      const balanceEmployeeCode = String(current.employee_code ?? "").trim() || emp_code;
      return buildSyncedYearlyBalanceRow(current, used, balanceEmployeeCode, y);
    })
    .filter(Boolean);

  if (!rows.length) return 0;
  await applySyncedLeaveUsageRows(supabase, rows);
  return rows.length;
}

export async function reconcileLeaveBalanceForRegisterMark(supabase, employeeCode, registerDate, options = {}) {
  const year = yearNumberFromIsoDate(registerDate);
  if (!year) return false;
  return syncEmployeeYearlyLeaveFromRegister(supabase, employeeCode, year, options);
}

/**
 * Live used/unused sync only (no carry-forward / encash / year-close math).
 * Safe to run on page load and after attendance changes.
 */
export async function syncLiveLeaveUsageFromRegister(supabase, year) {
  return syncYearlyLeaveBalancesFromRegister(supabase, year);
}

/**
 * After register upserts/deletes: recount used leave for each affected employee+year.
 * Does not run processLeaveBalancesYear (carry-forward / encash).
 */
export async function reconcileLeaveBalancesForRegisterMutations(supabase, rowsOrDeletes) {
  const pairs = new Map();
  for (const row of rowsOrDeletes || []) {
    const rawCode = String(row?.employee_code ?? row?.emp_code ?? "").trim();
    const code = normalizeAttendanceEmpCode(rawCode);
    const date = String(row?.register_date || "").slice(0, 10);
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const year = Number(date.slice(0, 4));
    if (!Number.isFinite(year) || year < 1900) continue;
    const key = `${code}|${year}`;
    if (!pairs.has(key)) pairs.set(key, { code, year, dbEmployeeCode: rawCode });
    else if (rawCode) pairs.get(key).dbEmployeeCode = rawCode;
  }
  if (!pairs.size) return 0;
  let synced = 0;
  for (const { code, year, dbEmployeeCode } of pairs.values()) {
    const ok = await syncEmployeeYearlyLeaveFromRegister(supabase, code, year, { dbEmployeeCode });
    if (ok) synced += 1;
  }
  return synced;
}

export async function reconcileLeaveBalanceForRequest(supabase, requestRow) {
  const empCode =
    normalizeAttendanceEmpCode(requestRow?.employee_code) ||
    normalizeAttendanceEmpCode(requestRow?.emp_code);
  const years = yearsSpannedByDateRange(requestRow?.from_date, requestRow?.to_date);
  if (!empCode || !years.length) return;

  await Promise.all(years.map((y) => syncEmployeeYearlyLeaveFromRegister(supabase, empCode, y)));
}

export async function validateLeaveRequestMonthlyBalance(supabase, requestRow) {
  const leaveType = String(requestRow?.leave_type_code || requestRow?.leave_type || "")
    .trim()
    .toUpperCase();
  if (!DEDUCTIBLE_LEAVE_TYPES.has(leaveType)) return;

  const empCode =
    normalizeAttendanceEmpCode(requestRow?.employee_code) ||
    normalizeAttendanceEmpCode(requestRow?.emp_code);
  const fromDate = String(requestRow?.from_date || "").slice(0, 10);
  const toDate = String(requestRow?.to_date || fromDate).slice(0, 10);
  let totalDays = Number(requestRow?.days || 0);
  if (!empCode || !fromDate || totalDays <= 0) return;

  // Validate against sandwich-inclusive duration (WO + NH/PH between leave).
  try {
    const holidayDates = await fetchNationalPublicHolidayDatesInRange(supabase, fromDate, toDate);
    const sandwiched = countLeaveDaysWithSandwich(fromDate, toDate, {
      days: requestRow?.days,
      holidayDates,
    });
    if (sandwiched > totalDays) totalDays = sandwiched;
  } catch (err) {
    console.warn("Leave sandwich day count for balance check failed:", err?.message || err);
  }

  const monthKeys = Object.keys(allocateLeaveDaysByMonth(fromDate, toDate, totalDays));
  if (!monthKeys.length) return;

  const years = [...new Set(monthKeys.map((key) => Number(key.split("-")[0])))];
  const registerByYear = {};
  await Promise.all(
    years.map(async (year) => {
      registerByYear[year] = await fetchRegisterMarksForYear(supabase, year);
    })
  );

  const excludedPunchPresentDates = new Set();
  for (const year of years) {
    for (const row of registerByYear[year] || []) {
      const code = normalizeAttendanceEmpCode(row.employee_code);
      const date = String(row.register_date || "").slice(0, 10);
      const mark = String(row.mark || "").trim().toUpperCase();
      const source = String(row.mark_source || "").trim().toLowerCase();
      if (code !== empCode) continue;
      if (date < fromDate || date > toDate) continue;
      if (mark === "P" && source === "punch") {
        excludedPunchPresentDates.add(date);
      }
    }
  }

  const actualDaysByMonth = allocateActualLeaveDaysByMonth(
    fromDate,
    toDate,
    totalDays,
    excludedPunchPresentDates
  );
  if (!Object.keys(actualDaysByMonth).length) return;

  for (const [monthKey, neededDays] of Object.entries(actualDaysByMonth)) {
    if (neededDays <= 0) continue;
    const [yearPart, monthPart] = monthKey.split("-");
    const year = Number(yearPart);
    const month = Number(monthPart);
    if (!year || !month) continue;

    const balances = await fetchLeaveBalancesForYear(supabase, year);
    const balanceRow = (balances || []).find(
      (row) => normalizeAttendanceEmpCode(row.employee_code) === empCode
    );
    if (!balanceRow) {
      throw new Error(`No leave balance record for ${empCode} in ${year}.`);
    }

    const registerRows = (registerByYear[year] || []).filter(
      (row) => normalizeAttendanceEmpCode(row.employee_code) === empCode
    );
    const usedThroughMonth = buildUsedTotalsThroughMonth(registerRows, month)[empCode] || emptyUsedLeaveTotals();
    const available = computeMonthlyAvailableBalance(balanceRow, leaveType, month, usedThroughMonth);
    if (available == null) continue;
    if (available + 1e-9 < neededDays) {
      const monthLabel = new Date(year, month - 1, 1).toLocaleString("en-IN", { month: "short" });
      throw new Error(
        `Insufficient ${leaveType} balance for ${monthLabel} ${year} (need ${neededDays.toFixed(1)}, available ${available.toFixed(1)}).`
      );
    }
  }
}

export function registerMarkAffectsLeaveBalance(mark) {
  const m = String(mark || "").trim();
  return (
    markWeightForPl(m) > 0 ||
    markWeightForSl(m) > 0 ||
    markWeightForCl(m) > 0 ||
    markWeightForSbel(m) > 0 ||
    markWeightForSpla(m) > 0 ||
    markWeightForSplb(m) > 0 ||
    markWeightForSplm(m) > 0 ||
    markWeightForPaternity(m) > 0 ||
    markWeightForCoff(m) > 0
  );
}

/**
 * Realtime: keep Leave Management used/unused in sync without Process Yearly.
 * - Leave / balance table changes → UI refresh only
 * - Attendance register mark changes → sync that employee's year usage, then UI refresh
 * Does not run carry-forward / encash year-close logic.
 */
export function subscribeLeaveUsageRealtime(onChange, options = {}) {
  if (!isSupabaseRealtimeEnabled() || typeof onChange !== "function") {
    return () => {};
  }

  const yearHint = Number(options.year) || null;
  let debounceTimer = null;
  let syncQueue = Promise.resolve();
  let lastUiAt = 0;
  const UI_DEBOUNCE_MS = 1500;
  const MIN_UI_INTERVAL_MS = 2500;

  const scheduleUi = () => {
    const now = Date.now();
    const wait = Math.max(UI_DEBOUNCE_MS, MIN_UI_INTERVAL_MS - (now - lastUiAt));
    if (debounceTimer) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      lastUiAt = Date.now();
      try {
        onChange();
      } catch (err) {
        console.warn("Leave usage realtime UI refresh failed:", err);
      }
    }, wait);
  };

  const syncFromRegisterPayload = (payload) => {
    const row = payload?.new || payload?.old || null;
    const rawCode = String(row?.employee_code ?? "").trim();
    const code = normalizeAttendanceEmpCode(rawCode);
    const date = String(row?.register_date || "").slice(0, 10);
    const year = yearNumberFromIsoDate(date) || yearHint;
    if (!code || !year) {
      scheduleUi();
      return;
    }
    syncQueue = syncQueue
      .then(() =>
        syncEmployeeYearlyLeaveFromRegister(supabase, code, year, {
          dbEmployeeCode: rawCode || code,
        })
      )
      .catch((err) => {
        console.warn("Leave usage realtime sync failed:", err);
      })
      .then(() => {
        scheduleUi();
      });
  };

  const channel = supabase
    .channel(`erp-leave-usage-live-${yearHint || "all"}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "indus_one", table: "employee_leave_balances_yearly" },
      scheduleUi
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "indus_one", table: "admin_leave_balance_ledger" },
      scheduleUi
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "indus_one", table: "admin_leave_requests" },
      scheduleUi
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "admin_attendance_register" },
      syncFromRegisterPayload
    )
    .subscribe();

  return () => {
    if (debounceTimer) window.clearTimeout(debounceTimer);
    supabase.removeChannel(channel);
  };
}

