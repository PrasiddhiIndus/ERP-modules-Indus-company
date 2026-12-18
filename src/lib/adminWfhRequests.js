/**
 * WFH workflow — read-only inbox for ERP Leave/WFH Approvals (mirrors leave/tour inbox).
 * Approve/reject workflow is unchanged and handled in Indus One.
 */

import { supabase } from "./supabase";
import { formatDateDdMmYyyy } from "../utils/dateDisplay";
import { isSupabaseRealtimeEnabled } from "./supabaseConfig";
import { fetchApiWithAuth } from "./apiBase";
import {
  EMPLOYEE_MASTER_TABLE,
  normalizeAttendanceEmpCode,
  normalizeDbDate,
} from "./attendanceDaily";
import { fetchEmployeeKeysMatchingDepartments } from "./employeeMasterDepartments";
import {
  fetchActiveEmployeeRequestKeys,
  filterRequestsToActiveEmployees,
} from "./activeEmployeeRequestFilter";
import { fetchNationalPublicHolidayDatesInRange } from "./nationalPublicHolidays";
import {
  computeWfhAppliedDays as computeWfhAppliedDaysShared,
  wfhDayPortion,
} from "../../shared/wfhAppliedDays.mjs";
import { isWeeklyOffDay } from "./attendanceRules";

export const INDUS_ONE_SCHEMA = "indus_one";
const WFH_TABLE = "wfh_requests";
const PAGE_SIZE_DEFAULT = 50;
const WFH_FETCH_CAP = 2000;

export const WFH_STATUS_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "withdrawn", label: "Withdrawn" },
];

function normalizeWorkflowStatus(status) {
  return String(status ?? "")
    .trim()
    .toLowerCase();
}

function employeeSnapshot(employee) {
  return employee
    ? {
        full_name: employee.full_name,
        employee_id: employee.employee_id,
        employee_code: employee.employee_code,
        department: employee.department,
        designation: employee.designation,
      }
    : {
        full_name: null,
        employee_id: null,
        employee_code: null,
        department: null,
        designation: null,
      };
}

async function fetchEmployeesByUserIds(userIds) {
  const unique = [...new Set((userIds || []).filter(Boolean))];
  if (!unique.length) return {};
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("id, user_id, full_name, employee_id, employee_code, department, designation")
    .in("user_id", unique)
    .eq("status", "Active");
  if (error) throw error;
  const byUserId = {};
  for (const row of data || []) {
    if (!row.user_id) continue;
    if (!byUserId[row.user_id]) byUserId[row.user_id] = row;
  }
  return byUserId;
}

async function fetchEmployeesByMasterIds(masterIds) {
  const unique = [...new Set((masterIds || []).filter(Boolean))];
  if (!unique.length) return {};
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("id, user_id, full_name, employee_id, employee_code, department, designation")
    .in("id", unique);
  if (error) throw error;
  const byMasterId = {};
  for (const row of data || []) {
    if (row.id == null) continue;
    byMasterId[row.id] = row;
  }
  return byMasterId;
}

async function fetchEmployeesByCodes(codes) {
  const unique = [
    ...new Set((codes || []).map((c) => normalizeAttendanceEmpCode(c)).filter(Boolean)),
  ];
  if (!unique.length) return {};
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("id, user_id, full_name, employee_id, employee_code, department, designation")
    .in("employee_code", unique);
  if (error) throw error;
  const byCode = {};
  for (const row of data || []) {
    const code = normalizeAttendanceEmpCode(row.employee_code);
    if (!code) continue;
    if (!byCode[code]) byCode[code] = row;
  }
  return byCode;
}

async function fetchEmployeeMasterIdsForSearch(needle) {
  const n = String(needle || "").trim();
  if (!n) return [];
  const pattern = `%${n.replace(/%/g, "\\%")}%`;
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("id")
    .or(`full_name.ilike.${pattern},employee_code.ilike.${pattern},employee_id.ilike.${pattern}`);
  if (error) throw error;
  return [...new Set((data || []).map((r) => r.id).filter((id) => id != null))];
}

async function fetchUserIdsForEmployeeSearch(needle) {
  const n = String(needle || "").trim();
  if (!n) return [];
  const pattern = `%${n.replace(/%/g, "\\%")}%`;
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("user_id")
    .or(`full_name.ilike.${pattern},employee_code.ilike.${pattern},employee_id.ilike.${pattern}`)
    .not("user_id", "is", null);
  if (error) throw error;
  return [...new Set((data || []).map((r) => r.user_id).filter(Boolean))];
}

async function fetchEmployeeCodesForSearch(needle) {
  const n = String(needle || "").trim();
  if (!n) return [];
  const pattern = `%${n.replace(/%/g, "\\%")}%`;
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("employee_code")
    .or(`full_name.ilike.${pattern},employee_code.ilike.${pattern},employee_id.ilike.${pattern}`);
  if (error) throw error;
  return [
    ...new Set(
      (data || []).map((r) => normalizeAttendanceEmpCode(r.employee_code)).filter(Boolean)
    ),
  ];
}

export function formatWfhDateRange(fromDate, toDate) {
  if (!fromDate && !toDate) return "—";
  if (fromDate && toDate && fromDate === toDate) return formatDateDdMmYyyy(fromDate) || fromDate;
  const a = fromDate ? formatDateDdMmYyyy(fromDate) || fromDate : "—";
  const b = toDate ? formatDateDdMmYyyy(toDate) || toDate : "—";
  return `${a} – ${b}`;
}

/** True when WFH `days` column is a half-day portion (authoritative Indus One field). */
export function isHalfDayWfhRequest(row) {
  return wfhDayPortion(row?.days) < 1;
}

/**
 * Applied WFH days for ERP inbox display.
 *
 * Indus One stores `wfh_requests.days` as a *per-date portion* (0.5 half-day or 1.0
 * full-day), not the total applied span. Applied days = eligible working dates in
 * [from_date, to_date] excluding Employee Master weekly offs (default Sun / 3rd Sat)
 * and configured NH/PH, each at that portion. Half-day is always 0.5.
 *
 * Legacy rows may store a calendar span in `days` (≥2); that value is never used as
 * a multiplier — only 0.5 vs 1.0 portions are applied.
 *
 * @param {{ from_date?: string, to_date?: string, days?: number|string|null, employee_code?: string }} row
 * @param {{
 *   holidayDates?: Set<string>|string[]|null,
 *   department?: string|null,
 *   employeeCode?: string|null,
 *   weeklyOffPattern?: 'sun_3rd_sat'|'sun_only'|'third_sat_only'|'none',
 *   applyHolidays?: boolean,
 * }} [options]
 */
export function computeWfhAppliedDays(row, options = {}) {
  const employeeCode =
    options.employeeCode || normalizeAttendanceEmpCode(row?.employee_code) || null;
  const department = options.department ?? null;
  const holidayDates = options.holidayDates ?? null;
  const applyHolidays = options.applyHolidays !== false;

  // Prefer Rules Console / Employee Master weekly-off when we have an employee context.
  if (employeeCode || department) {
    return computeWfhAppliedDaysShared(row, {
      holidayDates,
      applyHolidays,
      isNonWorkingDate: (iso) => {
        if (isWeeklyOffDay(iso, { employeeCode, department })) return true;
        if (!applyHolidays || !holidayDates) return false;
        if (holidayDates instanceof Set) return holidayDates.has(iso);
        if (Array.isArray(holidayDates)) {
          return holidayDates.map(normalizeDbDate).includes(iso);
        }
        return false;
      },
    });
  }

  return computeWfhAppliedDaysShared(row, {
    holidayDates,
    weeklyOffPattern: options.weeklyOffPattern || "sun_3rd_sat",
    applyHolidays,
  });
}

/** @deprecated Use computeWfhAppliedDays — kept for callers expecting the old name. */
export function wfhDaysLabel(row, options = {}) {
  return computeWfhAppliedDays(row, options);
}

/**
 * Prefer a stored approver display name; otherwise resolve Employee Master by code.
 * Never returns a bare employee code.
 */
export function resolveWfhApproverName(row, employeeByCode = {}) {
  const stored = String(row?.approver_name || "").trim();
  if (stored && !/^\d+$/.test(stored)) return stored;

  const codes = [
    row?.approver_employee_code,
    row?.l1_action_by_code,
    row?.l1_manager_code,
    // Last resort: if approver_name was mistakenly a numeric code
    /^\d+$/.test(stored) ? stored : null,
  ];
  for (const raw of codes) {
    const code = normalizeAttendanceEmpCode(raw);
    if (!code) continue;
    const emp = employeeByCode[code];
    const name = String(emp?.full_name || "").trim();
    if (name) return name;
  }
  return null;
}

function inboxDisplayStatus(row) {
  const s = normalizeWorkflowStatus(row?.status);
  if (s === "approved") return "approved";
  if (s === "rejected") return "rejected";
  if (s === "cancelled" || s === "canceled" || s === "withdrawn" || s === "withdraw") {
    return "withdrawn";
  }
  return "pending";
}

function rowMatchesDateRange(row, fromDate, toDate) {
  const from = row?.from_date || "";
  const to = row?.to_date || "";
  if (fromDate && to && to < fromDate) return false;
  if (toDate && from && from > toDate) return false;
  return true;
}

function normalizeWfhRows(
  rows,
  employeeByMasterId,
  employeeByUserId,
  employeeByCode,
  holidayDates = null
) {
  return (rows || []).map((row) => {
    const byMaster = row.employee_master_id != null ? employeeByMasterId[row.employee_master_id] : null;
    const byUser = row.user_id ? employeeByUserId[row.user_id] : null;
    const code = normalizeAttendanceEmpCode(row.employee_code);
    const byCode = code ? employeeByCode[code] : null;
    const employee = byMaster || byUser || byCode || null;
    const empCode =
      normalizeAttendanceEmpCode(row.employee_code || employee?.employee_code) || null;
    const status = inboxDisplayStatus(row);
    const decidedAt = row.l1_decided_at || row.decided_at || null;
    const approver = resolveWfhApproverName(row, employeeByCode);
    const portion = wfhDayPortion(row.days);
    return {
      ...row,
      status,
      employee_code: empCode,
      employee_master_id: row.employee_master_id ?? employee?.id ?? null,
      employee: employeeSnapshot(
        employee ||
          (row.employee_name
            ? { full_name: row.employee_name, employee_code: empCode, department: null }
            : null)
      ),
      /** Per-date portion from Indus One (0.5 or 1). */
      day_portion: portion,
      /** Total applied WFH days for display (eligible working days × portion). */
      days: computeWfhAppliedDays(row, {
        holidayDates,
        employeeCode: empCode,
        department: employee?.department ?? null,
      }),
      decided_at: decidedAt,
      approver_name: approver,
      location_label: String(row.work_location || "").trim() || "—",
      reason_label: String(row.reason || "").trim() || "",
    };
  });
}

let wfhInboxInflight = null;
let wfhInboxCache = { at: 0, payload: null };
const WFH_INBOX_CACHE_MS = 30_000;

export function invalidateWfhInboxCache() {
  wfhInboxCache = { at: 0, payload: null };
}

async function loadWfhInboxSourceRows({ force = false } = {}) {
  const now = Date.now();
  if (!force && wfhInboxCache.payload && now - wfhInboxCache.at < WFH_INBOX_CACHE_MS) {
    return wfhInboxCache.payload;
  }
  if (wfhInboxInflight) return wfhInboxInflight;

  wfhInboxInflight = loadWfhInboxSourceRowsUncached()
    .then((payload) => {
      wfhInboxCache = { at: Date.now(), payload };
      return payload;
    })
    .finally(() => {
      wfhInboxInflight = null;
    });

  return wfhInboxInflight;
}

async function loadWfhInboxSourceRowsUncached() {
  let apiError = null;
  try {
    const result = await fetchApiWithAuth("/api/admin/wfh-requests");
    if (result.ok && Array.isArray(result.data?.rows)) {
      return { rows: result.data.rows || [], source: "api" };
    }
    apiError =
      result.data?.message ||
      result.error ||
      (result.status ? `WFH inbox API failed (${result.status})` : null);
    // Hard server/config failures: do not hide behind a client RLS fallback.
    if (result.status === 502 || result.status === 503) {
      throw new Error(
        apiError ||
          "Failed to load WFH requests. Grant SELECT on indus_one.wfh_requests to service_role."
      );
    }
    if (apiError) {
      console.warn("WFH inbox API unavailable; falling back to direct Supabase:", apiError);
    }
  } catch (err) {
    if (err && (String(err.message || "").includes("Grant SELECT") || err.status === 502 || err.status === 503)) {
      throw err;
    }
    console.warn("WFH inbox API failed; falling back to direct Supabase:", err?.message || err);
    apiError = err?.message || apiError;
  }

  const res = await supabase
    .schema(INDUS_ONE_SCHEMA)
    .from(WFH_TABLE)
    .select("*")
    .order("submitted_at", { ascending: false })
    .range(0, WFH_FETCH_CAP - 1);

  if (res.error) {
    const detail = res.error.message || "permission denied for table wfh_requests";
    throw new Error(
      apiError
        ? `${apiError} (client fallback also failed: ${detail})`
        : detail
    );
  }
  return { rows: res.data || [], source: "supabase" };
}

export async function fetchWfhStatusCounts({ forceRefresh = false, activeEmployeesOnly = false } = {}) {
  let { rows } = await loadWfhInboxSourceRows({ force: forceRefresh });
  if (activeEmployeesOnly) {
    const activeKeys = await fetchActiveEmployeeRequestKeys();
    rows = filterRequestsToActiveEmployees(rows, activeKeys);
  }
  const counts = {
    pending: 0,
    approved: 0,
    rejected: 0,
    cancelled: 0,
    withdrawn: 0,
    all: rows.length,
  };
  for (const row of rows) {
    const s = inboxDisplayStatus(row);
    if (s === "approved") counts.approved += 1;
    else if (s === "rejected") counts.rejected += 1;
    else if (s === "withdrawn") counts.withdrawn += 1;
    else counts.pending += 1;
  }
  return counts;
}

export async function fetchWfhRequests(opts = {}) {
  const {
    status,
    empSearch = "",
    fromDate = "",
    toDate = "",
    departments = [],
    page = 1,
    pageSize = PAGE_SIZE_DEFAULT,
    forceRefresh = false,
    activeEmployeesOnly = false,
  } = opts;

  let merged = [...((await loadWfhInboxSourceRows({ force: forceRefresh })).rows || [])];
  if (activeEmployeesOnly) {
    const activeKeys = await fetchActiveEmployeeRequestKeys();
    merged = filterRequestsToActiveEmployees(merged, activeKeys);
  }

  const needle = empSearch.trim();
  if (needle) {
    const [masterIds, userIds, empCodes] = await Promise.all([
      fetchEmployeeMasterIdsForSearch(needle),
      fetchUserIdsForEmployeeSearch(needle),
      fetchEmployeeCodesForSearch(needle),
    ]);
    if (!masterIds.length && !userIds.length && !empCodes.length) {
      return { rows: [], total: 0, page, pageSize };
    }
    const masterSet = new Set(masterIds);
    const userSet = new Set(userIds);
    const codeSet = new Set(empCodes);
    const needleLower = needle.toLowerCase();
    merged = merged.filter(
      (row) =>
        (row.employee_master_id != null && masterSet.has(row.employee_master_id)) ||
        (row.user_id && userSet.has(row.user_id)) ||
        (normalizeAttendanceEmpCode(row.employee_code) &&
          codeSet.has(normalizeAttendanceEmpCode(row.employee_code))) ||
        String(row.employee_name || "")
          .toLowerCase()
          .includes(needleLower)
    );
  }

  const selectedDepartments = Array.isArray(departments) ? departments.filter(Boolean) : [];
  if (selectedDepartments.length) {
    const keys = await fetchEmployeeKeysMatchingDepartments(supabase, selectedDepartments);
    if (!keys?.masterIds.size && !keys?.userIds.size && !keys?.employeeCodes.size) {
      return { rows: [], total: 0, page, pageSize };
    }
    merged = merged.filter((row) => {
      const code = normalizeAttendanceEmpCode(row.employee_code);
      return (
        (row.employee_master_id != null && keys.masterIds.has(row.employee_master_id)) ||
        (row.user_id && keys.userIds.has(row.user_id)) ||
        (code && keys.employeeCodes.has(code))
      );
    });
  }

  const tab = normalizeWorkflowStatus(status);
  if (tab && tab !== "all") {
    merged = merged.filter((row) => {
      const s = inboxDisplayStatus(row);
      if (tab === "pending") return s === "pending";
      if (tab === "cancelled") return s === "withdrawn";
      return s === tab;
    });
  }

  if (fromDate || toDate) {
    merged = merged.filter((row) => rowMatchesDateRange(row, fromDate, toDate));
  }

  merged.sort((a, b) => {
    const ta = a.submitted_at ? new Date(a.submitted_at).getTime() : 0;
    const tb = b.submitted_at ? new Date(b.submitted_at).getTime() : 0;
    return tb - ta;
  });

  const total = merged.length;
  const safePage = Math.max(1, page);
  const from = (safePage - 1) * pageSize;
  const pageRows = merged.slice(from, from + pageSize);

  const approverCodes = pageRows.flatMap((r) => [
    r.employee_code,
    r.l1_manager_code,
    r.approver_employee_code,
    r.l1_action_by_code,
    /^\d+$/.test(String(r.approver_name || "").trim()) ? r.approver_name : null,
  ]);

  let holidayDates = [];
  try {
    const fromDates = pageRows.map((r) => normalizeDbDate(r.from_date)).filter(Boolean);
    const toDates = pageRows.map((r) => normalizeDbDate(r.to_date)).filter(Boolean);
    if (fromDates.length && toDates.length) {
      const rangeFrom = fromDates.reduce((a, b) => (a < b ? a : b));
      const rangeTo = toDates.reduce((a, b) => (a > b ? a : b));
      holidayDates = await fetchNationalPublicHolidayDatesInRange(supabase, rangeFrom, rangeTo);
    }
  } catch (err) {
    console.warn("WFH inbox holiday lookup failed; using week-off only:", err?.message || err);
  }
  const holidaySet = new Set(holidayDates);

  const [employeeByMasterId, employeeByUserId, employeeByCode] = await Promise.all([
    fetchEmployeesByMasterIds(pageRows.map((r) => r.employee_master_id)),
    fetchEmployeesByUserIds(pageRows.map((r) => r.user_id)),
    fetchEmployeesByCodes(approverCodes),
  ]);

  return {
    rows: normalizeWfhRows(
      pageRows,
      employeeByMasterId,
      employeeByUserId,
      employeeByCode,
      holidaySet
    ),
    total,
    page: safePage,
    pageSize,
  };
}

export function subscribeWfhInboxRealtime(onChange) {
  if (!isSupabaseRealtimeEnabled() || typeof onChange !== "function") {
    return () => {};
  }

  const handleChange = (payload) => {
    invalidateWfhInboxCache();
    onChange(payload);
  };

  const channel = supabase
    .channel("erp-indus-one-wfh-inbox")
    .on(
      "postgres_changes",
      { event: "*", schema: INDUS_ONE_SCHEMA, table: WFH_TABLE },
      handleChange
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}
