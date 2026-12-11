/**
 * Manual P.Days vs system days → LWP on the salary line / slip only.
 *
 * Yellow-box Nov 2026 sheet (skip C-00007 and 8976):
 * P.Days = Days (Manual); LWP = Days (System) − Days (Manual).
 * Applied automatically on salary preview / Process — attendance register is not changed.
 */

function normalizeSalaryEmpCode(code) {
  return String(code || "").trim().toUpperCase();
}

/** Nov 2026 — leave not applied before 30.11.26 → treat gap as LWP. */
export const MANUAL_LWP_ADJUSTMENTS_2026_11 = Object.freeze([
  {
    employee_code: "2653",
    name: "Reshma Vinodchandra Solanki",
    manual_days: 23,
    system_days: 25,
    remark: "(LWP) Due to not applied Leaves before 30.11.26",
  },
  {
    employee_code: "8975",
    name: "Parmar Akash Dharmendrabhai",
    manual_days: 24,
    system_days: 25,
    remark: "(LWP) Due to not applied Leaves before 30.11.26",
  },
  {
    employee_code: "98",
    name: "Mujafarbhai P Rana",
    manual_days: 23.5,
    system_days: 25,
    remark: "(LWP) Due to not applied Leaves before 30.11.26",
  },
  {
    employee_code: "8363",
    name: "Solanki Sunilbhai",
    manual_days: 24,
    system_days: 25,
    remark: "(LWP) Due to not applied Leaves before 30.11.26",
  },
  {
    employee_code: "10537",
    name: "Sanjeev R. Nair",
    manual_days: 24,
    system_days: 25,
    remark: "(LWP) Due to not applied Leaves before 30.11.26",
  },
  {
    employee_code: "10444",
    name: "Visal",
    manual_days: 22,
    system_days: 23,
    remark: "(LWP) Due to not applied Leaves before 30.11.26",
  },
  {
    employee_code: "8680",
    name: "Chandrakant Mali",
    manual_days: 23.5,
    system_days: 24,
    remark: "(LWP) Due to not applied Leaves before 30.11.26",
  },
]);

/** Explicitly excluded from the yellow-box LWP apply. */
export const MANUAL_LWP_SKIP_CODES_2026_11 = Object.freeze(["C-00007", "8976"]);

export function lwpDaysFromManualVsSystem(manualDays, systemDays) {
  const manual = Number(manualDays);
  const system = Number(systemDays);
  if (!Number.isFinite(manual) || !Number.isFinite(system)) return 0;
  return Math.max(0, Math.round((system - manual) * 10) / 10);
}

export function enrichManualLwpAdjustment(row) {
  if (!row) return null;
  const manual_days = Number(row.manual_days);
  const system_days = Number(row.system_days);
  const lwp_days =
    row.lwp_days != null && row.lwp_days !== ""
      ? Math.max(0, Number(row.lwp_days))
      : lwpDaysFromManualVsSystem(manual_days, system_days);
  return {
    ...row,
    employee_code: String(row.employee_code || "").trim(),
    manual_days: Number.isFinite(manual_days) ? manual_days : 0,
    system_days: Number.isFinite(system_days) ? system_days : 0,
    lwp_days: Number.isFinite(lwp_days) ? lwp_days : 0,
  };
}

/** Adjustments for a pay month key (YYYY-MM), or []. */
export function manualLwpAdjustmentsForMonth(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (y === 2026 && m === 11) {
    return MANUAL_LWP_ADJUSTMENTS_2026_11.map(enrichManualLwpAdjustment);
  }
  return [];
}

/** Lookup one adjustment by employee code for the pay month. */
export function findManualLwpAdjustment(year, month, employeeCode) {
  const code = normalizeSalaryEmpCode(employeeCode);
  if (!code) return null;
  const skip = new Set(
    (yMonthSkip(year, month) || []).map((c) => normalizeSalaryEmpCode(c))
  );
  if (skip.has(code)) return null;
  return (
    manualLwpAdjustmentsForMonth(year, month).find(
      (row) => normalizeSalaryEmpCode(row.employee_code) === code
    ) || null
  );
}

function yMonthSkip(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (y === 2026 && m === 11) return MANUAL_LWP_SKIP_CODES_2026_11;
  return [];
}

/**
 * Patch a salary line with manual P.Days + LWP (keeps amounts via caller recompute).
 */
export function applyManualLwpToSalaryLine(line, adjustment) {
  const adj = enrichManualLwpAdjustment(adjustment);
  if (!line || !adj || !(adj.lwp_days > 0 || adj.manual_days >= 0)) return line;
  const cj =
    line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  return {
    ...line,
    present_days: adj.manual_days,
    lwp_days: adj.lwp_days,
    paid_days: adj.manual_days,
    computed_json: {
      ...cj,
      lwp_days: adj.lwp_days,
      paid_days: adj.manual_days,
      lwp_manual_system_days: adj.system_days,
      lwp_manual_remark: adj.remark || "",
    },
    source_snapshot_json: {
      ...snap,
      lwp_days: adj.lwp_days,
      paid_days: adj.manual_days,
      lwp_manual_system_days: adj.system_days,
      lwp_manual_remark: adj.remark || "",
    },
  };
}

/**
 * Which full-day paid-leave marks can be flipped to LWP for the gap.
 * Half-day composites are left alone (credit math is trickier).
 */
export const PAID_LEAVE_MARKS_FOR_LWP_CONVERT = Object.freeze([
  "PL",
  "CL",
  "SL",
  "SPLA",
  "SPLB",
]);

/**
 * Pick calendar days (newest first) whose paid-leave marks cover `lwpDays` credit,
 * returning [{ day, fromMark, toMark: "LWP" }].
 */
export function planPaidLeaveToLwpConversions(dayMarks, lwpDays) {
  const need = Math.max(0, Number(lwpDays) || 0);
  if (!(need > 0) || !dayMarks || typeof dayMarks !== "object") return [];
  const days = Object.keys(dayMarks)
    .map((d) => Number(d))
    .filter((d) => Number.isFinite(d) && d >= 1 && d <= 31)
    .sort((a, b) => b - a);
  const planned = [];
  let remaining = need;
  // Full paid-leave days first (only when at least 1.0 LWP remains).
  for (const day of days) {
    if (remaining < 1) break;
    const mark = String(dayMarks[day] ?? dayMarks[String(day)] ?? "")
      .trim()
      .toUpperCase();
    if (!PAID_LEAVE_MARKS_FOR_LWP_CONVERT.includes(mark)) continue;
    planned.push({ day, fromMark: mark, toMark: "LWP", credit: 1 });
    remaining = Math.round((remaining - 1) * 10) / 10;
  }
  // Half-day remainder: convert one half paid-leave composite if present.
  if (remaining >= 0.5 - 1e-9) {
    for (const day of days) {
      if (planned.some((p) => p.day === day)) continue;
      const mark = String(dayMarks[day] ?? dayMarks[String(day)] ?? "")
        .trim()
        .toUpperCase();
      const half =
        mark === "P/PL" ||
        mark === "PL/P" ||
        mark === "P/CL" ||
        mark === "CL/P" ||
        mark === "P/SL" ||
        mark === "SL/P";
      if (!half) continue;
      planned.push({ day, fromMark: mark, toMark: "LWP", credit: 0.5 });
      remaining = Math.round((remaining - 0.5) * 10) / 10;
      break;
    }
  }
  return planned;
}

/**
 * Convert approved paid-leave register marks to LWP for the adjustment gap.
 * Newest paid-leave days first until LWP days are covered.
 */
export async function convertPaidLeaveMarksToLwpForEmployee({
  supabase,
  employeeCode,
  year,
  month,
  lwpDays,
  dayMarks = null,
}) {
  const y = Number(year);
  const m = Number(month);
  const need = Math.max(0, Number(lwpDays) || 0);
  if (!supabase || !employeeCode || !(need > 0) || m < 1 || m > 12) {
    return { converted: [], skippedReason: "nothing_to_convert" };
  }
  const {
    fetchRegisterMarkRowsInRange,
    dbRowsToManualMarks,
    upsertRegisterMarksBatch,
    normalizeAttendanceEmpCode,
    monthDateRange,
    registerDateFromDay,
    monthKeyFromParts,
  } = await import("../../../lib/attendanceDaily");

  let marks = dayMarks;
  if (!marks) {
    const mkLookup = monthKeyFromParts(y, m);
    const range = monthDateRange(mkLookup);
    if (!range) return { converted: [], skippedReason: "bad_month" };
    const rows = await fetchRegisterMarkRowsInRange(supabase, {
      fromDate: range.fromDate,
      toDate: range.toDate,
      monthKey: mkLookup,
    });
    const byCode = dbRowsToManualMarks(rows || []);
    const code = normalizeAttendanceEmpCode(employeeCode);
    marks = byCode[code] || byCode[String(employeeCode).trim()] || {};
  }
  const planned = planPaidLeaveToLwpConversions(marks, need);
  if (!planned.length) {
    return { converted: [], skippedReason: "no_paid_leave_marks", need };
  }

  const mk = monthKeyFromParts(y, m);
  const upserts = planned.map((p) => ({
    employee_code: normalizeAttendanceEmpCode(employeeCode),
    register_date: registerDateFromDay(mk, p.day),
    month_key: mk,
    mark: "LWP",
    mark_remark: "LWP — leave not applied before cutoff (manual salary adjust)",
    mark_source: "manual",
    leave_request_id: null,
    tour_request_id: null,
    wfh_request_id: null,
    updated_at: new Date().toISOString(),
  }));
  await upsertRegisterMarksBatch(supabase, upserts);
  return { converted: planned, need };
}
