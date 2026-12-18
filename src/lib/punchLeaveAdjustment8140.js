/**
 * Punch versus approved leave, limited to employee 8140.
 * Daily Attendance uses this for display only. Persistence stays blocked
 * until an explicit approval flag is passed, and even then only 8140 rows
 * may be written.
 */

import { punchesToPresentRegisterRows } from "../../shared/attendanceRegisterSync.mjs";
import {
  normalizeAttendanceEmpCode,
  normalizeDbDate,
} from "../../shared/attendancePunchSync.mjs";

export const PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE = "8140";

const PAID_LEAVE_TYPES = new Set(["CL", "SL", "PL"]);

export function isPunchLeaveAdjustmentEmployee(employeeCode) {
  return normalizeAttendanceEmpCode(employeeCode) === PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE;
}

export function assertPunchLeaveWriteIsEmployee8140(rows) {
  for (const row of rows || []) {
    const code = row?.employee_code ?? row?.employeeCode ?? row?.code;
    if (!isPunchLeaveAdjustmentEmployee(code)) {
      throw new Error("Punch and leave adjustment is limited to employee 8140.");
    }
  }
  return true;
}

function upper(value) {
  return String(value ?? "").trim().toUpperCase();
}

function leaveTypeLabel(code) {
  const raw = upper(code).replace(/\s+/g, "");
  if (raw === "CO" || raw === "C/O" || raw === "COFF" || raw === "C-OFF" || raw === "COMPOFF") return "CO";
  return raw;
}

function eachDate(from, to) {
  const out = [];
  if (!from || !to || from > to) return out;
  const cursor = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  while (cursor <= end) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

function isManualSource(source) {
  const src = String(source ?? "").trim().toLowerCase();
  return src === "manual" || src === "hr" || src === "admin" || src === "erp_manual";
}

function isProtectedMark(mark, source) {
  const m = upper(mark);
  if (isManualSource(source)) return true;
  if (String(source ?? "").trim().toLowerCase() === "tour") return true;
  if (m === "T" || m === "P(OD)" || m.startsWith("P(OD)/") || m.startsWith("WFH")) return true;
  return false;
}

function halfComposite(type) {
  if (type === "CO") return "P/CO";
  if (PAID_LEAVE_TYPES.has(type)) return `P/${type}`;
  return null;
}

function paidAmountForDay(request, date, applied) {
  if (applied?.paid_amount != null && applied.paid_amount !== "") return Number(applied.paid_amount) || 0;
  const mark = upper(applied?.mark);
  if (mark === "LWP" || mark === "P/LWP") return 0;
  if (/^LWP\/(CL|SL|PL)$/.test(mark)) return 0.5;
  if (Number(request?.days) === 0.5) return Number(request?.paid_leave_days ?? 0.5) || 0;
  if (["CL", "SL", "PL", "CO"].includes(mark)) return 1;
  return 1;
}

function punchMarkForDay(punches, employeeCode, date) {
  const rows = punchesToPresentRegisterRows(
    (punches || [])
      .filter((punch) => {
        const code = normalizeAttendanceEmpCode(punch.empCode ?? punch.employee_code);
        const punchDate = normalizeDbDate(punch.punchDate ?? punch.punch_date);
        return code === normalizeAttendanceEmpCode(employeeCode) && punchDate === date;
      })
      .map((punch) => ({
        employee_code: punch.empCode ?? punch.employee_code,
        punch_date: punch.punchDate ?? punch.punch_date,
        punch_time: punch.punchTime ?? punch.punch_time,
      }))
  );
  return rows[0]?.mark || null;
}

function hasValidPunch(punches, employeeCode, date) {
  return (punches || []).some((punch) => {
    const code = normalizeAttendanceEmpCode(punch.empCode ?? punch.employee_code);
    const punchDate = normalizeDbDate(punch.punchDate ?? punch.punch_date);
    const time = String(punch.punchTime ?? punch.punch_time ?? "").trim();
    return code === normalizeAttendanceEmpCode(employeeCode) && punchDate === date && Boolean(time);
  });
}

/**
 * Expand approved leave requests into day rows used by the 8140 planner.
 * Requests for any other employee are ignored.
 */
export function leaveDaysFromApprovedRequests(requests, { fromDate, toDate } = {}) {
  const days = [];
  for (const request of requests || []) {
    if (!isPunchLeaveAdjustmentEmployee(request?.employee_code)) continue;
    if (String(request?.status ?? "").trim().toLowerCase() !== "approved") continue;
    const from = normalizeDbDate(request.from_date);
    const to = normalizeDbDate(request.to_date);
    if (!from || !to) continue;
    const type = leaveTypeLabel(request.leave_type_code);
    const halfDay = Number(request.days) === 0.5;
    const multiDay = from !== to;
    const applied = Array.isArray(request.applied_day_marks) ? request.applied_day_marks : [];
    const appliedByDate = new Map(
      applied.map((row) => [normalizeDbDate(row?.date), row]).filter(([date]) => date)
    );
    for (const date of eachDate(from, to)) {
      if (fromDate && date < fromDate) continue;
      if (toDate && date > toDate) continue;
      const appliedRow = appliedByDate.get(date) || null;
      days.push({
        requestId: request.id ?? null,
        employeeCode: PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE,
        date,
        leaveType: type,
        halfDay,
        multiDay,
        from,
        to,
        appliedMark: appliedRow?.mark ?? null,
        paidAmount: paidAmountForDay(request, date, appliedRow),
      });
    }
  }
  return days;
}

function registerRowForDate(registerRows, date) {
  return (registerRows || []).find((row) => {
    return (
      isPunchLeaveAdjustmentEmployee(row?.employee_code) &&
      normalizeDbDate(row?.register_date) === date
    );
  }) || null;
}

/**
 * Plan mark and balance adjustments for one employee.
 * Any employee other than 8140 gets an empty plan.
 */
export function planEmployee8140PunchLeaveAdjustments({
  employeeCode,
  leaveDays,
  punches,
  registerRows,
  alreadyRestoredByDate = {},
} = {}) {
  if (!isPunchLeaveAdjustmentEmployee(employeeCode)) {
    return {
      employeeCode: normalizeAttendanceEmpCode(employeeCode),
      applied: false,
      adjustments: [],
    };
  }

  const adjustments = [];
  for (const day of leaveDays || []) {
    if (!isPunchLeaveAdjustmentEmployee(day?.employeeCode)) continue;
    const date = normalizeDbDate(day.date);
    if (!date || !hasValidPunch(punches, PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE, date)) continue;

    const registerRow = registerRowForDate(registerRows, date);
    const currentMark = registerRow?.mark ?? day.currentMark ?? "";
    const source = registerRow?.mark_source ?? day.markSource ?? "";
    if (isProtectedMark(currentMark, source)) {
      adjustments.push({
        employeeCode: PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE,
        date,
        leaveType: day.leaveType,
        halfDay: Boolean(day.halfDay),
        multiDay: Boolean(day.multiDay),
        currentMark,
        expectedMark: currentMark,
        restoreDays: 0,
        deductionDays: day.halfDay ? 0.5 : Number(day.paidAmount) || 0,
        changed: false,
        reason: "Manual or tour mark stays unchanged.",
      });
      continue;
    }

    const punchMark = punchMarkForDay(punches, PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE, date) || "P";
    let expectedMark = currentMark;
    let restoreDays = 0;
    let deductionDays = day.halfDay ? 0.5 : Number(day.paidAmount) || 0;
    let reason = "";

    if (day.halfDay) {
      expectedMark = halfComposite(day.leaveType) || currentMark;
      restoreDays = 0;
      deductionDays = 0.5;
      reason = "Half-day leave stays. Punch covers the other half.";
    } else if (day.leaveType === "CO" && day.multiDay) {
      expectedMark = "P/CO";
      deductionDays = 0.5;
      restoreDays = Number(day.paidAmount) >= 1 ? 0.5 : 0;
      reason = "Multi-day C/O with a punch keeps half C/O on this day only.";
    } else if (PAID_LEAVE_TYPES.has(day.leaveType) && day.multiDay) {
      const paid = Number(day.paidAmount) || 0;
      if (paid <= 0 || upper(day.appliedMark) === "LWP" || upper(day.appliedMark) === "P/LWP") {
        expectedMark = "P/LWP";
        restoreDays = 0;
        deductionDays = 0;
        reason = "Unpaid multi-day leave with a punch stays half unpaid on this day only.";
      } else {
        expectedMark = punchMark;
        const already = Number(alreadyRestoredByDate?.[date] || 0);
        restoreDays = already + 1e-9 >= paid ? 0 : paid;
        deductionDays = 0;
        reason = "Multi-day paid leave with a punch restores only this day.";
      }
    } else {
      continue;
    }

    adjustments.push({
      employeeCode: PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE,
      date,
      leaveType: day.leaveType,
      halfDay: Boolean(day.halfDay),
      multiDay: Boolean(day.multiDay),
      requestId: day.requestId ?? null,
      currentMark,
      expectedMark,
      restoreDays,
      deductionDays,
      changed: upper(currentMark) !== upper(expectedMark) || restoreDays > 0,
      reason,
    });
  }

  return {
    employeeCode: PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE,
    applied: true,
    adjustments,
  };
}

export function planEmployee8140LeaveBalanceRestores(plan) {
  if (!plan?.applied) return [];
  return (plan.adjustments || [])
    .filter((row) => isPunchLeaveAdjustmentEmployee(row.employeeCode) && Number(row.restoreDays) > 0)
    .map((row) => ({
      employeeCode: PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE,
      date: row.date,
      leaveType: row.leaveType,
      restoreDays: Number(row.restoreDays),
      requestId: row.requestId ?? null,
    }));
}

/**
 * Return a copy of register marks with 8140 display marks adjusted.
 * Other employees' marks are copied unchanged.
 */
export function applyEmployee8140PunchLeaveDisplayMarks(marks, adjustments, monthKey) {
  const next = {};
  for (const [code, days] of Object.entries(marks || {})) {
    next[code] = { ...(days || {}) };
  }
  if (!monthKey) return next;

  const target = PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE;
  if (!next[target]) next[target] = {};
  for (const row of adjustments || []) {
    if (!isPunchLeaveAdjustmentEmployee(row?.employeeCode)) continue;
    const date = normalizeDbDate(row.date);
    if (!date || date.slice(0, 7) !== monthKey) continue;
    if (!row.expectedMark || row.reason === "Manual or tour mark stays unchanged.") continue;
    const day = Number(date.slice(8, 10));
    if (!Number.isFinite(day)) continue;
    next[target][day] = row.expectedMark;
  }
  if (!Object.keys(next[target]).length && !(marks || {})[target]) delete next[target];
  return next;
}

/**
 * Leave Management usage marks for employee 8140.
 * A multi-day PL day with a valid punch is counted as the punch mark, so that
 * day is not PL used. Other employees and non-PL marks stay unchanged.
 * Does not write register marks or leave balances.
 */
export function applyEmployee8140PlPunchUsageMarks(registerRows, adjustments) {
  const punchMarksByDate = new Map();
  for (const row of adjustments || []) {
    if (!isPunchLeaveAdjustmentEmployee(row?.employeeCode)) continue;
    if (String(row?.leaveType || "").toUpperCase() !== "PL") continue;
    if (Number(row?.deductionDays) !== 0) continue;
    const date = normalizeDbDate(row?.date);
    const expected = String(row?.expectedMark || "").trim();
    if (!date || !expected) continue;
    punchMarksByDate.set(date, expected);
  }
  if (!punchMarksByDate.size) return registerRows || [];
  return (registerRows || []).map((row) => {
    if (!isPunchLeaveAdjustmentEmployee(row?.employee_code)) return row;
    const date = normalizeDbDate(row?.register_date);
    const expected = date ? punchMarksByDate.get(date) : null;
    if (!expected) return row;
    return { ...row, mark: expected };
  });
}

async function fetchEmployee8140Punches(supabase, fromDate, toDate) {
  const { data, error } = await supabase
    .from("erp_attendance_punches")
    .select("employee_code,punch_date,punch_time")
    .eq("employee_code", PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE)
    .gte("punch_date", fromDate)
    .lte("punch_date", toDate)
    .limit(5000);
  if (error) throw error;
  return data || [];
}

export async function adjustRegisterRowsForEmployee8140PlUsage(supabase, registerRows, year) {
  const y = Number(year);
  if (!supabase || !Number.isFinite(y) || y < 1900) return registerRows || [];
  const fromDate = `${y}-01-01`;
  const toDate = `${y}-12-31`;
  try {
    const [leaveDays, punches] = await Promise.all([
      fetchEmployee8140ApprovedLeaveDays(supabase, fromDate, toDate),
      fetchEmployee8140Punches(supabase, fromDate, toDate),
    ]);
    const plan = planEmployee8140PunchLeaveAdjustments({
      employeeCode: PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE,
      leaveDays,
      punches,
      registerRows,
    });
    return applyEmployee8140PlPunchUsageMarks(registerRows, plan.adjustments);
  } catch (err) {
    console.warn("Employee 8140 PL usage adjustment skipped:", err?.message || err);
    return registerRows || [];
  }
}

export async function fetchEmployee8140ApprovedLeaveDays(supabase, fromDate, toDate) {
  if (!supabase || !fromDate || !toDate) return [];
  const { data, error } = await supabase
    .schema("indus_one")
    .from("admin_leave_requests")
    .select(
      "id, employee_code, leave_type_code, from_date, to_date, days, status, paid_leave_days, lwp_days, applied_day_marks"
    )
    .eq("status", "approved")
    .eq("employee_code", PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE)
    .lte("from_date", toDate)
    .gte("to_date", fromDate);
  if (error) throw error;
  return leaveDaysFromApprovedRequests(data || [], { fromDate, toDate });
}

/**
 * Display-only Daily Attendance adjustment for employee 8140.
 * Does not write register marks or leave balances.
 */
export async function applyEmployee8140PunchLeaveToDailyMarks(
  supabase,
  marks,
  { fromDate, toDate, monthKey, punches, registerRows } = {}
) {
  const leaveDays = await fetchEmployee8140ApprovedLeaveDays(supabase, fromDate, toDate);
  const plan = planEmployee8140PunchLeaveAdjustments({
    employeeCode: PUNCH_LEAVE_ADJUSTMENT_EMPLOYEE_CODE,
    leaveDays,
    punches,
    registerRows,
  });
  return applyEmployee8140PunchLeaveDisplayMarks(marks, plan.adjustments, monthKey);
}

/**
 * Persistence is refused unless approval is explicit.
 * This function does not run from Daily Attendance load.
 */
export async function persistEmployee8140PunchLeaveAdjustments(supabase, plan, { approved = false } = {}) {
  if (!approved) {
    throw new Error("Production correction for employee 8140 needs explicit approval.");
  }
  const rows = (plan?.adjustments || [])
    .filter((row) => row.changed && row.expectedMark)
    .map((row) => ({
      employee_code: row.employeeCode,
      register_date: row.date,
      mark: row.expectedMark,
    }));
  assertPunchLeaveWriteIsEmployee8140(rows);
  assertPunchLeaveWriteIsEmployee8140(planEmployee8140LeaveBalanceRestores(plan));
  if (!supabase) throw new Error("No database client.");
  throw new Error("Production correction for employee 8140 is not enabled.");
}
