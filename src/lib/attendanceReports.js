/**
 * Admin attendance reports from erp_attendance_punches (raw data).
 */

import { formatDateDdMmYyyy } from "../utils/dateDisplay";

import {
  attachDepartments,
  attachMasterFields,
  downloadCsv,
  fetchAttendancePunchesInRange,
  fetchEmployeesForAttendanceNameLookup,
  formatWorkedMinutes,
  pairPunchesToDailyRows,
  timeToMinutes,
  WORKING_HOURS_LONG_THRESHOLD_MIN,
} from "./attendanceDaily";
import { dropInOutSlotsWhenGranularExists } from "../../shared/attendancePunchSync.mjs";
import { ensureAttendanceRulesLoaded } from "./attendanceRules";

/** Flag punch-in after this time (09:00). */
export const LATE_PUNCH_IN_THRESHOLD = "09:00";
export const LATE_PUNCH_IN_THRESHOLD_MIN = 9 * 60;

export const CUSTOM_REPORT_FIELDS = [
  { id: "empCode", label: "Employee code" },
  { id: "employeeName", label: "Employee name" },
  { id: "department", label: "Department" },
  { id: "designation", label: "Designation" },
  { id: "punchDate", label: "Date" },
  { id: "day", label: "Day" },
  { id: "punchIn", label: "Punch in" },
  { id: "punchOut", label: "Punch out" },
  { id: "workedHours", label: "Worked hours" },
  { id: "punchCount", label: "Punch count" },
  { id: "lateInAfter9", label: "Late in (after shift start)" },
  { id: "overtime", label: "Overtime (>9h)" },
  { id: "remarks", label: "Remarks" },
];

function csvEscape(value) {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function isPunchInAfter9(punchIn) {
  const inMin = timeToMinutes(punchIn);
  if (inMin == null) return false;
  return inMin > LATE_PUNCH_IN_THRESHOLD_MIN;
}

/** Late against the employee's shift start + grace (rows from pairPunchesToDailyRows). */
export function isLatePunchInRow(row) {
  if (row?.punchInStatus) return row.punchInStatus === "Late";
  return isPunchInAfter9(row?.punchIn);
}

export function isOvertimeRow(row) {
  const m = row.workedMinutes;
  return m != null && m > WORKING_HOURS_LONG_THRESHOLD_MIN;
}

export async function buildDailyAttendanceReportRows(supabase, { fromDate, toDate, empCode = "ALL", employees = null }) {
  const needsEmployees = !Array.isArray(employees);
  const [punches, resolvedEmployees] = await Promise.all([
    fetchAttendancePunchesInRange(supabase, { fromDate, toDate, empCode }),
    needsEmployees ? fetchEmployeesForAttendanceNameLookup(supabase) : Promise.resolve(employees),
    ensureAttendanceRulesLoaded(supabase),
  ]);
  let rows = pairPunchesToDailyRows(punches);
  rows = attachMasterFields(rows, resolvedEmployees);
  rows = attachDepartments(rows, resolvedEmployees);
  return rows.map((r) => ({
    ...r,
    lateInAfter9: isLatePunchInRow(r) ? "Yes" : "No",
    overtime: isOvertimeRow(r) ? "Yes" : "No",
  }));
}

export function filterLatePunchAfter9Rows(rows) {
  return (rows || []).filter((r) => isLatePunchInRow(r));
}

export function filterOvertimeRows(rows) {
  return (rows || []).filter((r) => isOvertimeRow(r));
}

export function applyCustomReportFilters(rows, filters = {}) {
  let list = [...(rows || [])];
  const dept = String(filters.department || "").trim();
  if (dept && dept !== "ALL") {
    list = list.filter((r) => String(r.department || "").trim() === dept);
  }
  const code = String(filters.empCode || "").trim();
  if (code) {
    const c = code.toLowerCase();
    list = list.filter((r) => String(r.empCode || "").toLowerCase().includes(c));
  }
  const name = String(filters.nameSearch || "").trim().toLowerCase();
  if (name) {
    list = list.filter(
      (r) =>
        String(r.employeeName || "").toLowerCase().includes(name) ||
        String(r.empCode || "").toLowerCase().includes(name)
    );
  }
  if (filters.lateInOnly) list = filterLatePunchAfter9Rows(list);
  if (filters.overtimeOnly) list = filterOvertimeRows(list);
  const minH = Number(filters.minWorkedHours);
  if (Number.isFinite(minH) && minH > 0) {
    list = list.filter((r) => r.workedMinutes != null && r.workedMinutes >= minH * 60);
  }
  const maxH = Number(filters.maxWorkedHours);
  if (Number.isFinite(maxH) && maxH > 0) {
    list = list.filter((r) => r.workedMinutes != null && r.workedMinutes <= maxH * 60);
  }
  return list;
}

export function buildReportCsv(rows, columnIds) {
  const cols = CUSTOM_REPORT_FIELDS.filter((c) => columnIds.includes(c.id));
  const header = ["S.No", ...cols.map((c) => csvEscape(c.label))].join(",");
  const lines = (rows || []).map((row, rowIdx) =>
    [rowIdx + 1, ...cols.map((c) => {
      const raw = row[c.id];
      if (c.id === "punchDate") return csvEscape(formatDateDdMmYyyy(raw) || raw);
      return csvEscape(raw);
    })].join(",")
  );
  return [header, ...lines].join("\r\n");
}

export function exportReportCsv(rows, columnIds, filename) {
  downloadCsv(buildReportCsv(rows, columnIds), filename);
}

/** Attach day-level punch in/out to each raw punch row for display. */
function compareRawPunchRows(a, b, sortKey, asc) {
  let cmp = 0;
  if (sortKey === "empCode") {
    cmp = String(a.empCode || "").localeCompare(String(b.empCode || ""), undefined, { numeric: true });
  } else if (sortKey === "employeeName") {
    cmp = String(a.employeeName || "").localeCompare(String(b.employeeName || ""), undefined, {
      sensitivity: "base",
    });
  } else {
    cmp = String(a.punchDate || "").localeCompare(String(b.punchDate || ""));
    if (cmp === 0) cmp = String(a.punchTime || "").localeCompare(String(b.punchTime || ""));
  }
  if (cmp === 0) {
    cmp = String(a.id || "").localeCompare(String(b.id || ""), undefined, { numeric: true });
  }
  return asc ? cmp : -cmp;
}

/** Filter, sort, and page raw punch rows after Employee Master names are attached. */
export function pageRawAttendancePunchRows(
  rows,
  { page = 1, pageSize = 50, search = "", sortKey = "punchDateTime", sortDir = "desc" } = {}
) {
  const q = String(search || "").trim().toLowerCase();
  let filtered = [...(rows || [])];
  if (q) {
    filtered = filtered.filter((r) =>
      [r.empCode, r.employeeName, r.deviceName, r.direction, r.status].some((value) =>
        String(value || "").toLowerCase().includes(q)
      )
    );
  }
  const asc = sortDir === "asc";
  filtered.sort((a, b) => compareRawPunchRows(a, b, sortKey, asc));
  const total = filtered.length;
  const safePage = Math.max(1, page);
  const safeSize = Math.min(200, Math.max(1, pageSize));
  const start = (safePage - 1) * safeSize;
  return {
    rows: filtered.slice(start, start + safeSize),
    total,
    page: safePage,
    pageSize: safeSize,
  };
}

export function enrichRawPunchesWithDayInOut(punchRows, dailyRows = null) {
  // Hide InOut summary slots when real punches exist for that day (keeps grid day-wise).
  const visible = dropInOutSlotsWhenGranularExists(punchRows || []);
  const daily = dailyRows || pairPunchesToDailyRows(visible);
  const byKey = new Map(daily.map((d) => [`${d.empCode}|${d.punchDate}`, d]));
  return visible.map((row) => {
    const key = `${row.empCode}|${row.punchDate}`;
    const day = byKey.get(key);
    return {
      ...row,
      dayPunchIn: day?.punchIn || "",
      dayPunchOut: day?.punchOut || "",
    };
  });
}

export async function fetchRawPunchesDailySummaryPage(
  supabase,
  { fromDate, toDate, empCode = "ALL", page = 1, pageSize = 50, search = "" }
) {
  const rows = await buildDailyAttendanceReportRows(supabase, { fromDate, toDate, empCode });
  const q = String(search || "").trim().toLowerCase();
  let filtered = rows;
  if (q) {
    filtered = rows.filter(
      (r) =>
        String(r.empCode || "").toLowerCase().includes(q) ||
        String(r.employeeName || "").toLowerCase().includes(q) ||
        String(r.department || "").toLowerCase().includes(q)
    );
  }
  filtered.sort((a, b) => {
    const d = String(b.punchDate).localeCompare(String(a.punchDate));
    if (d !== 0) return d;
    return String(a.empCode).localeCompare(String(b.empCode), undefined, { numeric: true });
  });
  const total = filtered.length;
  const safePage = Math.max(1, page);
  const safeSize = Math.max(1, pageSize);
  const start = (safePage - 1) * safeSize;
  return {
    rows: filtered.slice(start, start + safeSize),
    total,
    page: safePage,
    pageSize: safeSize,
  };
}
