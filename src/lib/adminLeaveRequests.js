/**
 * Leave workflow — reads `indus_one.leave_requests` + `indus_one.admin_leave_requests`
 * (merged for the ERP leave inbox). Approve/reject still updates admin_leave_requests
 * (DB triggers apply attendance + balance), then syncs `leave_requests` for Indus One LMS.
 */

import { supabase } from "./supabase";
import { formatDateDdMmYyyy } from "../utils/dateDisplay";
import { isSupabaseRealtimeEnabled } from "./supabaseConfig";
import { fetchApiWithAuth } from "./apiBase";
import {
  EMPLOYEE_MASTER_TABLE,
  normalizeAttendanceEmpCode,
  REGISTER_MARKS_DB_ALLOWED,
} from "./attendanceDaily";
import { normalizeManagerCode } from "./employeeHierarchy";
import { employeeCodeForUserId } from "./employeeCode";
import {
  reconcileLeaveBalanceForRequest,
  validateLeaveRequestMonthlyBalance,
} from "./leaveManagement";
import { fetchEmployeeKeysMatchingDepartments } from "./employeeMasterDepartments";
import {
  fetchActiveEmployeeRequestKeys,
  filterRequestsToActiveEmployees,
} from "./activeEmployeeRequestFilter";

export const INDUS_ONE_SCHEMA = "indus_one";

/** Indus One tables used by ERP leave screens (LMS may add more over time). */
export const INDUS_ONE_LEAVE_TABLES = {
  lmsRequests: "leave_requests",
  adminRequests: "admin_leave_requests",
  balanceLedger: "admin_leave_balance_ledger",
  attendanceMarks: "admin_leave_attendance_marks",
  balancesYearly: "employee_leave_balances_yearly",
  carryForwardRules: "leave_carry_forward_rules",
  plEncashPref: "employee_pl_encash_pref",
};

const INDUS_ONE = INDUS_ONE_SCHEMA;
const LMS_LEAVE_TABLE = INDUS_ONE_LEAVE_TABLES.lmsRequests;
const ADMIN_LEAVE_TABLE = INDUS_ONE_LEAVE_TABLES.adminRequests;
const PAGE_SIZE_DEFAULT = 50;

/** Status filter dropdown (Leave Approvals) — labels match Indus One (cancelled leave = Withdrawn). */
export const LEAVE_STATUS_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "withdrawn", label: "Withdrawn" },
];

/** LMS leave_requests statuses treated as awaiting a decision. */
const PENDING_LMS_STATUSES = ["pending", "draft", "submitted", "pending_approval"];

const TERMINAL_STATUSES = ["approved", "rejected", "cancelled", "withdrawn"];

function lmsLeaveRequestsTable() {
  return supabase.schema(INDUS_ONE).from(LMS_LEAVE_TABLE);
}

function adminLeaveRequestsTable() {
  return supabase.schema(INDUS_ONE).from(ADMIN_LEAVE_TABLE);
}

function decisionPayload({ approverUserId, approverName, remarks, approverEmployeeCode, approvedByTier }) {
  return {
    remarks: remarks?.trim() ? remarks.trim() : null,
    approver_user_id: approverUserId || null,
    approver_name: approverName || null,
    approver_employee_code: approverEmployeeCode || null,
    approved_by_tier: approvedByTier || null,
    decided_at: new Date().toISOString(),
  };
}

/** L1, L2, or ERP admin may approve; records which tier approved. */
async function resolveLeaveApprover(applicantMasterId, approverUserId, { isErpAdmin = false } = {}) {
  const approverEmployeeCode = await employeeCodeForUserId(approverUserId);
  if (isErpAdmin) {
    return { approverEmployeeCode, approvedByTier: "admin" };
  }

  if (!applicantMasterId) {
    throw new Error("Leave applicant is not linked to Employee Master.");
  }

  const { data: applicant, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("employee_code, l1_manager_code, l2_manager_code")
    .eq("id", applicantMasterId)
    .maybeSingle();
  if (error) throw error;

  const approverNorm = normalizeManagerCode(approverEmployeeCode);
  const l1Norm = normalizeManagerCode(applicant?.l1_manager_code);
  const l2Norm = normalizeManagerCode(applicant?.l2_manager_code);

  if (l1Norm && approverNorm && approverNorm === l1Norm) {
    return { approverEmployeeCode, approvedByTier: "l1" };
  }
  if (l2Norm && approverNorm && approverNorm === l2Norm) {
    return { approverEmployeeCode, approvedByTier: "l2" };
  }

  throw new Error(
    "Only the employee's L1 manager, L2 manager, or an ERP admin can approve this leave. " +
      "Set L1/L2 on Employee Master or use an admin account."
  );
}

function noRowsUpdatedError(detail) {
  const err = new Error(
    detail ||
      "Request was already decided or could not be updated. Refresh the list and try again."
  );
  err.code = "LEAVE_REQUEST_NOT_UPDATED";
  return err;
}

function normalizeWorkflowStatus(status) {
  return String(status ?? "")
    .trim()
    .toLowerCase();
}

/** LMS draft / submitted → admin pending (admin table has no draft status). */
function adminStatusFromLms(status) {
  const s = normalizeWorkflowStatus(status);
  if (s === "draft" || s === "submitted" || s === "pending_approval") return "pending";
  if (s === "canceled") return "cancelled";
  if (s === "withdraw" || s === "withdrawn") return "withdrawn";
  return s;
}

/**
 * Effective rollup: a decided overall_status wins, but leftover "pending"
 * must not hide status = approved / rejected / cancelled / withdrawn.
 */
export function effectiveLeaveWorkflowStatus(row) {
  const overall = adminStatusFromLms(row?.overall_status);
  const status = adminStatusFromLms(row?.status);
  if (TERMINAL_STATUSES.includes(overall)) return overall;
  if (TERMINAL_STATUSES.includes(status)) return status;
  return overall || status;
}

export function isLeaveFullyApproved(row) {
  return effectiveLeaveWorkflowStatus(row) === "approved";
}

/**
 * Indus One source of truth (`leaveModificationState.isWithdrawnLeave`).
 * Table: `indus_one.leave_requests` / `admin_leave_requests`.
 * Withdraw finalize sets overall REJECTED (and a trigger may rewrite status → rejected)
 * while keeping original L1/L2 APPROVED — that is Withdrawn, not Rejected.
 */
export function isWithdrawnLeave(request) {
  const status = String(request?.status || "").toLowerCase();
  if (status === "cancelled" || status === "canceled" || status === "withdrawn" || status === "withdraw") {
    return true;
  }

  const overall = String(request?.overall_status || "").toUpperCase();
  if (overall !== "REJECTED" && status !== "rejected") return false;

  const l1 = String(request?.l1_status || "").toUpperCase();
  const l2 = String(request?.l2_status || "").toUpperCase();
  // Genuine leave rejection marks a level REJECTED — that is not a withdrawal.
  if (l1 === "REJECTED" || l2 === "REJECTED") return false;

  return l1 === "APPROVED" || l2 === "APPROVED";
}

/** Indus One `isRejectedLeave` — genuine reject only (not approved withdrawal). */
export function isRejectedLeave(request) {
  if (isWithdrawnLeave(request)) return false;
  const overall = String(request?.overall_status || "").toUpperCase();
  const status = String(request?.status || "").toLowerCase();
  const l1 = String(request?.l1_status || "").toUpperCase();
  const l2 = String(request?.l2_status || "").toUpperCase();
  return (
    overall === "REJECTED" ||
    status === "rejected" ||
    l1 === "REJECTED" ||
    l2 === "REJECTED"
  );
}

function inboxStatusBucket(status) {
  const s = adminStatusFromLms(status);
  // Indus One treats cancelled leave as Withdrawn in the UI.
  if (s === "cancelled" || s === "withdrawn") return "withdrawn";
  if (TERMINAL_STATUSES.includes(s)) return s;
  return "pending";
}

function firstNonEmpty(...values) {
  for (const v of values) {
    const s = String(v ?? "").trim();
    if (s) return s;
  }
  return null;
}

function isOpenLmsStatus(status) {
  return PENDING_LMS_STATUSES.includes(normalizeWorkflowStatus(status));
}

async function fetchAdminLeaveRow(id) {
  const { data, error } = await adminLeaveRequestsTable().select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

function leaveTypeCodeFromRow(row) {
  return String(row?.leave_type_code ?? row?.leave_type ?? "").trim();
}

/** Map LMS leave_type (code or label) to hr_leave_types.code for triggers / balances. */
export function resolveLeaveTypeCode(raw, byCode = {}) {
  const c = String(raw ?? "").trim();
  if (!c) return c;
  if (byCode[c]) return byCode[c].code;
  const upper = c.toUpperCase();
  for (const row of Object.values(byCode)) {
    if (String(row?.code ?? "").trim().toUpperCase() === upper) return row.code;
    if (String(row?.label ?? "").trim().toUpperCase() === upper) return row.code;
  }
  return c;
}

/** Register mark written on approve (matches DB trigger: prefer PL/CL/SL code over generic L). */
export function registerMarkForLeaveType(raw, byCode = {}) {
  const code = resolveLeaveTypeCode(raw, byCode);
  const upper = String(code || "").trim().toUpperCase();
  if (REGISTER_MARKS_DB_ALLOWED.has(upper)) return upper;
  const row = byCode[code] || byCode[upper];
  const mark = String(row?.attendance_marks?.[0] ?? "").trim().toUpperCase();
  if (mark && !["L", "LEAVE", "A"].includes(mark) && REGISTER_MARKS_DB_ALLOWED.has(mark)) return mark;
  return upper || "L";
}

let leaveTypesByCodeCache = null;

async function getLeaveTypesByCode() {
  if (leaveTypesByCodeCache) return leaveTypesByCodeCache;
  const { byCode } = await fetchLeaveTypes();
  leaveTypesByCodeCache = byCode;
  return byCode;
}

/** Batch-load employee master by auth user_id (LMS leave_requests.user_id). */
async function fetchEmployeesByUserIds(userIds) {
  const unique = [...new Set((userIds || []).filter(Boolean))];
  if (!unique.length) return {};

  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("id, user_id, full_name, employee_id, employee_code, department, designation")
    .in("user_id", unique);

  if (error) throw error;

  const byUserId = {};
  for (const row of data || []) {
    if (!row.user_id) continue;
    if (!byUserId[row.user_id]) byUserId[row.user_id] = row;
  }
  return byUserId;
}

async function fetchEmployeesByCodes(codes) {
  const unique = [
    ...new Set(
      (codes || [])
        .map((c) => String(c || "").trim())
        .filter(Boolean)
    ),
  ];
  if (!unique.length) return {};

  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("id, user_id, full_name, employee_id, employee_code, department, designation")
    .in("employee_code", unique);

  if (error) throw error;

  const byCode = {};
  for (const row of data || []) {
    const key = normalizeAttendanceEmpCode(row.employee_code);
    if (key && !byCode[key]) byCode[key] = row;
  }
  return byCode;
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

function normalizeLmsLeaveRows(rows, employeeByUserId) {
  return (rows || []).map((row) => {
    const employee = employeeByUserId[row.user_id];
    const empCode = normalizeAttendanceEmpCode(employee?.employee_code) || null;
    return {
      ...row,
      leave_type_code: leaveTypeCodeFromRow(row),
      employee_code: empCode,
      employee_master_id: employee?.id ?? null,
      employee: employeeSnapshot(employee),
    };
  });
}

function normalizeAdminLeaveRows(rows, employeeByMasterId) {
  return (rows || []).map((row) => {
    const employee = employeeByMasterId[row.employee_master_id];
    // Prefer live Employee Master code after employee_code changes on master.
    const empCode =
      normalizeAttendanceEmpCode(employee?.employee_code || row.employee_code) || null;
    return {
      ...row,
      leave_type_code: leaveTypeCodeFromRow(row),
      employee_code: empCode,
      employee: employeeSnapshot(employee),
    };
  });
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

async function fetchLmsLeaveRequestById(id) {
  const { data, error } = await lmsLeaveRequestsTable().select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Leave request not found.");
  return { ...data, status: normalizeWorkflowStatus(data.status) };
}

async function resolveEmployeeByUserId(userId) {
  if (!userId) return null;
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("id, user_id, full_name, employee_id, employee_code, department, designation")
    .eq("user_id", userId)
    .eq("status", "Active")
    .order("updated_at", { ascending: false })
    .limit(1);

  if (error) throw error;
  return data?.[0] || null;
}

/**
 * Insert mirror row for attendance triggers (same id as LMS). Skip if already exists.
 */
async function ensureAdminLeaveRequestMirror(lmsRow) {
  const employee = await resolveEmployeeByUserId(lmsRow.user_id);
  const empCode = normalizeAttendanceEmpCode(employee?.employee_code);
  if (!employee?.id || !empCode) {
    throw new Error(
      "This applicant is not linked to Employee Master (missing user_id → employee_code). " +
        "Link the Indus One user to an active employee in IFSPL Employee Master before approving."
    );
  }

  const { data: existing, error: existErr } = await adminLeaveRequestsTable()
    .select("id, status")
    .eq("id", lmsRow.id)
    .maybeSingle();
  if (existErr) throw existErr;

  const byCode = await getLeaveTypesByCode();
  const leaveTypeCode = resolveLeaveTypeCode(leaveTypeCodeFromRow(lmsRow), byCode);

  if (!existing) {
    const { error: insertErr } = await adminLeaveRequestsTable().insert({
      id: lmsRow.id,
      employee_master_id: employee.id,
      employee_code: empCode,
      user_id: lmsRow.user_id,
      leave_type_code: leaveTypeCode,
      from_date: lmsRow.from_date,
      to_date: lmsRow.to_date,
      days: lmsRow.days,
      reason: lmsRow.reason ?? "",
      status: adminStatusFromLms(lmsRow.status),
      overall_status: effectiveLeaveWorkflowStatus(lmsRow) || adminStatusFromLms(lmsRow.status),
      approver_user_id: lmsRow.approver_user_id,
      approver_name: lmsRow.approver_name,
      remarks: lmsRow.remarks,
      submitted_at: lmsRow.submitted_at,
      decided_at: lmsRow.decided_at,
      created_at: lmsRow.created_at,
      updated_at: lmsRow.updated_at,
    });
    if (insertErr) throw insertErr;
  } else {
    const { error: syncErr } = await adminLeaveRequestsTable()
      .update({
        leave_type_code: leaveTypeCode,
        employee_code: empCode,
        employee_master_id: employee.id,
      })
      .eq("id", lmsRow.id);
    if (syncErr) throw syncErr;
  }

  return { employee, empCode };
}

async function syncLmsLeaveStatus(id, lmsOpenStatuses, patch) {
  const normalizedOpen = lmsOpenStatuses.map(normalizeWorkflowStatus);
  const { data, error } = await lmsLeaveRequestsTable()
    .update(patch)
    .eq("id", id)
    .in("status", normalizedOpen)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { ...data, status: normalizeWorkflowStatus(data.status) };
}

async function finishDecisionRow(lmsRow) {
  const employee = await resolveEmployeeByUserId(lmsRow.user_id);
  const byUser = employee ? { [lmsRow.user_id]: employee } : {};
  return normalizeLmsLeaveRows([lmsRow], byUser)[0];
}

/**
 * Mirror → update admin_leave_requests (triggers) → update leave_requests (LMS UI).
 * Recovers when admin was updated but LMS row was left open after a failed partial save.
 */
/**
 * Indus One status trigger owns leave balance restore/deduct (ledger).
 * ERP must not recount used_* from the attendance register after withdraw/cancel/
 * reject — that race can re-apply the leave half while recompose is still finishing.
 */
function leaveBalanceOwnedByIndusOne(status) {
  const s = normalizeWorkflowStatus(status);
  return s === "withdrawn" || s === "cancelled" || s === "rejected";
}

/**
 * Idempotent register sync after half-day withdraw (no balance writes).
 * Retries once so delayed recompose / P(OD) co-ownership still clears the leave half.
 */
async function syncHalfDayWithdrawRegister(requestId, { retries = 1 } = {}) {
  if (!requestId) return;
  let attempt = 0;
  while (attempt <= retries) {
    attempt += 1;
    try {
      const { error } = await supabase.schema(INDUS_ONE).rpc("admin_leave_sync_half_day_withdraw_register", {
        p_request_id: requestId,
      });
      if (!error) return;
      console.warn(
        `Half-day withdraw register sync attempt ${attempt} failed:`,
        error.message || error
      );
    } catch (err) {
      console.warn(
        `Half-day withdraw register sync attempt ${attempt} failed:`,
        err?.message || err
      );
    }
    if (attempt <= retries) {
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
}

async function afterLeaveDecisionSideEffects(requestId, targetStatus, balanceRow) {
  if (leaveBalanceOwnedByIndusOne(targetStatus)) {
    await syncHalfDayWithdrawRegister(requestId, { retries: 1 });
    return;
  }
  await reconcileLeaveBalanceForRequest(supabase, balanceRow);
}

async function applyLeaveDecision(id, { lmsExpectedStatuses, adminExpectedStatus, newStatus, decision, skipApproverCheck = false }) {
  const lmsRow = await fetchLmsLeaveRequestById(id);
  const lmsOpenStatuses = lmsExpectedStatuses.map(normalizeWorkflowStatus);
  const targetStatus = normalizeWorkflowStatus(newStatus);

  let approverMeta = {};
  if (targetStatus === "approved" && !skipApproverCheck) {
    const employee = await resolveEmployeeByUserId(lmsRow.user_id);
    approverMeta = await resolveLeaveApprover(employee?.id, decision.approverUserId, {
      isErpAdmin: !!decision.isErpAdmin,
    });
  }

  const patch = {
    status: targetStatus,
    overall_status: targetStatus,
    ...decisionPayload({ ...decision, ...approverMeta }),
  };

  await ensureAdminLeaveRequestMirror(lmsRow);

  const adminRow = await fetchAdminLeaveRow(id);
  const adminStatus = normalizeWorkflowStatus(adminRow?.status);
  const expectedAdmin = normalizeWorkflowStatus(adminExpectedStatus);

  if (targetStatus === "approved" && lmsRow.status !== targetStatus) {
    await validateLeaveRequestMonthlyBalance(supabase, adminRow || lmsRow);
  }

  if (lmsRow.status === targetStatus) {
    await afterLeaveDecisionSideEffects(id, targetStatus, adminRow || lmsRow);
    invalidateLeaveInboxCache();
    return finishDecisionRow(lmsRow);
  }

  if (!lmsOpenStatuses.includes(lmsRow.status)) {
    throw noRowsUpdatedError(
      `Request status is "${lmsRow.status}" and cannot be changed to ${targetStatus}. Refresh the list.`
    );
  }

  if (adminStatus === targetStatus) {
    const lmsSynced = await syncLmsLeaveStatus(id, lmsOpenStatuses, patch);
    if (!lmsSynced) {
      throw noRowsUpdatedError(
        "Attendance was already updated but LMS status is out of sync. Refresh, or contact support."
      );
    }
    await afterLeaveDecisionSideEffects(id, targetStatus, adminRow || lmsSynced);
    invalidateLeaveInboxCache();
    return finishDecisionRow(lmsSynced);
  }

  const adminFromStatuses = new Set([expectedAdmin, adminStatusFromLms(lmsRow.status)]);
  if (adminStatus) adminFromStatuses.add(adminStatus);

  const { data: adminUpdated, error: adminErr } = await adminLeaveRequestsTable()
    .update(patch)
    .eq("id", id)
    .in("status", [...adminFromStatuses].filter(Boolean))
    .select("*")
    .maybeSingle();

  if (adminErr) throw adminErr;

  if (!adminUpdated) {
    if (adminStatus && TERMINAL_STATUSES.includes(adminStatus) && adminStatus !== targetStatus) {
      throw noRowsUpdatedError(
        `Request is already ${adminStatus} in the workflow. Refresh the list or use the ${adminStatus} tab.`
      );
    }
    throw noRowsUpdatedError();
  }

  const lmsSynced = await syncLmsLeaveStatus(id, lmsOpenStatuses, patch);
  if (!lmsSynced) {
    throw noRowsUpdatedError(
      "Decision saved for attendance but LMS row did not update. Refresh — if it still shows pending, retry once."
    );
  }

  await afterLeaveDecisionSideEffects(id, targetStatus, adminUpdated);
  invalidateLeaveInboxCache();
  return finishDecisionRow(lmsSynced);
}

function rowMatchesLeaveType(row, leaveType) {
  if (!leaveType) return true;
  const code = leaveTypeCodeFromRow(row);
  return String(code).toLowerCase() === String(leaveType).trim().toLowerCase();
}

function rowMatchesDateRange(row, fromDate, toDate) {
  if (fromDate && row.to_date && String(row.to_date) < fromDate) return false;
  if (toDate && row.from_date && String(row.from_date) > toDate) return false;
  return true;
}

/**
 * Inbox display status — same rules as Indus One `mapAdminLeaveRow` + `displayLeaveStatus`
 * (via `isWithdrawnLeave` / `isRejectedLeave` on leave_requests / admin_leave_requests).
 */
function inboxDisplayStatusFromRow(row) {
  if (!row) return null;

  if (isWithdrawnLeave(row)) return "withdrawn";
  if (isRejectedLeave(row)) return "rejected";

  const rawStatus = adminStatusFromLms(row.status);
  const overall = adminStatusFromLms(row.overall_status);

  if (overall === "approved" || rawStatus === "approved") return "approved";
  if (overall === "cancelled" || overall === "withdrawn") return "withdrawn";
  if (rawStatus === "pending" || overall === "pending") return "pending";
  return rawStatus || overall || null;
}

function leaveStatusFieldsFromRow(row) {
  if (!row) return null;
  return {
    status: row.status,
    overall_status: row.overall_status,
    l1_status: row.l1_status,
    l2_status: row.l2_status,
  };
}

function resolveInboxDisplayStatus(adminRow, lmsRow) {
  const candidates = [inboxDisplayStatusFromRow(adminRow), inboxDisplayStatusFromRow(lmsRow)].filter(
    Boolean
  );
  if (candidates.some((s) => s === "withdrawn")) return "withdrawn";
  if (candidates.some((s) => s === "rejected")) return "rejected";
  if (candidates.some((s) => s === "approved")) return "approved";
  return "pending";
}

function mergeLmsAndAdminLeaveRows(lmsRows, adminRows) {
  const byId = new Map();

  for (const row of adminRows || []) {
    if (!row?.id) continue;
    byId.set(row.id, {
      ...row,
      status: resolveInboxDisplayStatus(leaveStatusFieldsFromRow(row), null),
      overall_status: normalizeWorkflowStatus(row.overall_status) || null,
      leave_type_code: leaveTypeCodeFromRow(row),
      request_kind: row.request_kind || "leave",
      regularises_register_date: row.regularises_register_date || null,
      source_leave_request_id: row.source_leave_request_id || null,
      approver_name: firstNonEmpty(row.approver_name, row.l2_action_by_name, row.l1_action_by_name),
      decided_at: row.decided_at || row.l2_action_at || row.l1_action_at || null,
      _admin_status: row.status,
      _admin_overall: row.overall_status,
      _admin_l1: row.l1_status,
      _admin_l2: row.l2_status,
      _from_admin: true,
    });
  }

  for (const row of lmsRows || []) {
    if (!row?.id) continue;
    const existing = byId.get(row.id);
    if (!existing) {
      byId.set(row.id, {
        ...row,
        status: resolveInboxDisplayStatus(null, leaveStatusFieldsFromRow(row)),
        overall_status:
          normalizeWorkflowStatus(row.overall_status) || adminStatusFromLms(row.status),
        leave_type_code: leaveTypeCodeFromRow(row),
        _from_lms: true,
      });
      continue;
    }

    const adminSource = {
      status: existing._admin_status,
      overall_status: existing._admin_overall,
      l1_status: firstNonEmpty(existing._admin_l1, existing.l1_status, row.l1_status),
      l2_status: firstNonEmpty(existing._admin_l2, existing.l2_status, row.l2_status),
    };
    const lmsSource = {
      status: row.status,
      overall_status: row.overall_status,
      l1_status: firstNonEmpty(row.l1_status, existing._admin_l1, existing.l1_status),
      l2_status: firstNonEmpty(row.l2_status, existing._admin_l2, existing.l2_status),
    };

    byId.set(row.id, {
      ...row,
      ...existing,
      leave_type_code: leaveTypeCodeFromRow(existing) || leaveTypeCodeFromRow(row),
      request_kind: existing.request_kind || row.request_kind || "leave",
      regularises_register_date:
        existing.regularises_register_date || row.regularises_register_date || null,
      source_leave_request_id:
        existing.source_leave_request_id || row.source_leave_request_id || null,
      reason: existing.reason || row.reason || "",
      // Indus One owns reschedule: prefer LMS from/to/days over a stale admin mirror.
      from_date: row.from_date || existing.from_date,
      to_date: row.to_date || existing.to_date,
      days: row.days ?? existing.days,
      submitted_at: existing.submitted_at || row.submitted_at,
      user_id: existing.user_id || row.user_id,
      // Keep tier fields for isWithdrawnLeave (same as Indus One history mapping).
      l1_status: lmsSource.l1_status,
      l2_status: lmsSource.l2_status,
      status: resolveInboxDisplayStatus(adminSource, lmsSource),
      overall_status:
        normalizeWorkflowStatus(existing._admin_overall) ||
        normalizeWorkflowStatus(row.overall_status) ||
        adminStatusFromLms(row.status),
      approver_name: firstNonEmpty(
        existing.approver_name,
        row.approver_name,
        existing.l2_action_by_name,
        existing.l1_action_by_name,
        row.l2_action_by_name,
        row.l1_action_by_name
      ),
      approver_user_id: existing.approver_user_id || row.approver_user_id || null,
      approver_employee_code: firstNonEmpty(
        existing.approver_employee_code,
        row.approver_employee_code,
        existing.l2_action_by,
        existing.l1_action_by
      ),
      approved_by_tier: existing.approved_by_tier || row.approved_by_tier || null,
      remarks: existing.remarks || row.remarks || null,
      decided_at:
        existing.decided_at ||
        row.decided_at ||
        existing.l2_action_at ||
        existing.l1_action_at ||
        null,
      employee_master_id: existing.employee_master_id || row.employee_master_id || null,
      employee_code: existing.employee_code || row.employee_code || null,
      _from_lms: true,
      _from_admin: true,
    });
  }

  return [...byId.values()];
}

function normalizeMergedLeaveRows(rows, employeeByMasterId, employeeByUserId, employeeByCode) {
  return (rows || []).map((row) => {
    const byMaster = row.employee_master_id != null ? employeeByMasterId[row.employee_master_id] : null;
    const byUser = row.user_id ? employeeByUserId[row.user_id] : null;
    const codeKey = normalizeAttendanceEmpCode(row.employee_code);
    const byCode = codeKey && employeeByCode ? employeeByCode[codeKey] : null;
    const employee = byMaster || byUser || byCode || null;
    // Prefer live Employee Master code so inbox reflects code changes (e.g. 10919 → V-00007).
    const empCode =
      normalizeAttendanceEmpCode(employee?.employee_code || row.employee_code) || null;
    return {
      ...row,
      leave_type_code: leaveTypeCodeFromRow(row),
      employee_code: empCode,
      employee_master_id: row.employee_master_id ?? employee?.id ?? null,
      employee: employeeSnapshot(employee),
    };
  });
}

/**
 * Subscribe to leave workflow changes (LMS + admin mirror + balances).
 * Requires tables in publication `supabase_realtime` (see migration 20260606150000).
 */
export function subscribeLeaveWorkflowRealtime(onChange) {
  if (!isSupabaseRealtimeEnabled() || typeof onChange !== "function") {
    return () => {};
  }

  const channel = supabase
    .channel("erp-indus-one-leave-workflow")
    .on(
      "postgres_changes",
      { event: "*", schema: INDUS_ONE, table: INDUS_ONE_LEAVE_TABLES.lmsRequests },
      onChange
    )
    .on(
      "postgres_changes",
      { event: "*", schema: INDUS_ONE, table: INDUS_ONE_LEAVE_TABLES.adminRequests },
      onChange
    )
    .on(
      "postgres_changes",
      { event: "*", schema: INDUS_ONE, table: INDUS_ONE_LEAVE_TABLES.balancesYearly },
      onChange
    )
    .on(
      "postgres_changes",
      { event: "*", schema: INDUS_ONE, table: INDUS_ONE_LEAVE_TABLES.balanceLedger },
      onChange
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}

/** Inbox / approvals: request tables only. Balance upserts must not reload this page. */
export function subscribeLeaveInboxRealtime(onChange) {
  if (!isSupabaseRealtimeEnabled() || typeof onChange !== "function") {
    return () => {};
  }

  const channel = supabase
    .channel("erp-indus-one-leave-inbox")
    .on(
      "postgres_changes",
      { event: "*", schema: INDUS_ONE, table: INDUS_ONE_LEAVE_TABLES.lmsRequests },
      onChange
    )
    .on(
      "postgres_changes",
      { event: "*", schema: INDUS_ONE, table: INDUS_ONE_LEAVE_TABLES.adminRequests },
      onChange
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}

const LEAVE_FETCH_CAP = 2000;
const LEAVE_PAGE_SIZE = 1000;

async function fetchAllPagedRows(tableFn) {
  const all = [];
  let from = 0;
  while (from < LEAVE_FETCH_CAP) {
    const to = Math.min(from + LEAVE_PAGE_SIZE - 1, LEAVE_FETCH_CAP - 1);
    const { data, error } = await tableFn()
      .select("*")
      .order("submitted_at", { ascending: false })
      .range(from, to);
    if (error) return { data: all, error };
    const rows = data || [];
    all.push(...rows);
    if (rows.length < LEAVE_PAGE_SIZE) return { data: all, error: null };
    from += LEAVE_PAGE_SIZE;
  }
  return { data: all, error: null };
}

export async function fetchLeaveTypes() {
  const { data, error } = await supabase
    .from("hr_leave_types")
    .select("code, label, attendance_marks")
    .order("label");
  if (error) throw error;
  const byCode = {};
  for (const row of data || []) {
    byCode[row.code] = row;
  }
  return { rows: data || [], byCode };
}

/**
 * Prefer service-role API so ERP admins see ALL employees' leave (RLS otherwise
 * often returns only the signed-in user's rows). Falls back to direct Supabase.
 * Coalesce overlapping calls (inbox list + KPI counts + React Strict Mode).
 */
let leaveInboxInflight = null;
let leaveInboxCache = { at: 0, payload: null };
const LEAVE_INBOX_CACHE_MS = 30_000;

function invalidateLeaveInboxCache() {
  leaveInboxCache = { at: 0, payload: null };
}

function countInboxStatuses(merged) {
  const counts = { pending: 0, approved: 0, rejected: 0, cancelled: 0, withdrawn: 0, all: merged.length };
  for (const row of merged) {
    counts[inboxStatusBucket(row.status)] += 1;
  }
  return counts;
}

async function loadLeaveInboxFromSupabase() {
  const [lmsRes, adminRes] = await Promise.all([
    fetchAllPagedRows(lmsLeaveRequestsTable),
    fetchAllPagedRows(adminLeaveRequestsTable),
  ]);

  if (lmsRes.error && adminRes.error) {
    throw lmsRes.error || adminRes.error;
  }
  if (lmsRes.error && !adminRes.error) {
    console.warn("leave_requests fetch failed; using admin_leave_requests only:", lmsRes.error.message);
  }
  if (adminRes.error && !lmsRes.error) {
    console.warn("admin_leave_requests fetch failed; using leave_requests only:", adminRes.error.message);
  }

  return {
    lmsRows: lmsRes.error ? [] : lmsRes.data || [],
    adminRows: adminRes.error ? [] : adminRes.data || [],
    source: "supabase",
  };
}

async function loadLeaveInboxSourceRows({ force = false } = {}) {
  const now = Date.now();
  if (!force && leaveInboxCache.payload && now - leaveInboxCache.at < LEAVE_INBOX_CACHE_MS) {
    return leaveInboxCache.payload;
  }
  if (leaveInboxInflight) return leaveInboxInflight;

  leaveInboxInflight = (async () => {
    try {
      let result = await fetchApiWithAuth("/api/admin/leave-requests");
      if (result.status === 429) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        result = await fetchApiWithAuth("/api/admin/leave-requests");
      }
      if (result.ok && (Array.isArray(result.data?.lmsRows) || Array.isArray(result.data?.adminRows))) {
        const payload = {
          lmsRows: result.data.lmsRows || [],
          adminRows: result.data.adminRows || [],
          source: "api",
        };
        leaveInboxCache = { at: Date.now(), payload };
        return payload;
      }
      if (result.status === 429 && leaveInboxCache.payload) {
        return leaveInboxCache.payload;
      }
      if (result.error) {
        console.warn("Leave inbox API unavailable; falling back to direct Supabase:", result.error);
      }
    } catch (err) {
      console.warn("Leave inbox API failed; falling back to direct Supabase:", err?.message || err);
    }

    const payload = await loadLeaveInboxFromSupabase();
    leaveInboxCache = { at: Date.now(), payload };
    return payload;
  })().finally(() => {
    leaveInboxInflight = null;
  });

  return leaveInboxInflight;
}

export async function countPendingLeaveRequests() {
  const counts = await fetchLeaveStatusCounts();
  return counts.pending ?? 0;
}

/** Lightweight counts for inbox KPI row — unique ids across LMS + admin. */
export async function fetchLeaveStatusCounts() {
  const { lmsRows, adminRows } = await loadLeaveInboxSourceRows();
  const merged = mergeLmsAndAdminLeaveRows(lmsRows, adminRows);
  return countInboxStatuses(merged);
}

/**
 * Read-only inbox list from both `indus_one.leave_requests` and `indus_one.admin_leave_requests`.
 * Uses admin API (service role) so all users' requests are visible, not only the logged-in user.
 */
export async function fetchLeaveRequests(opts = {}) {
  const {
    status,
    empSearch = "",
    leaveType = "",
    fromDate = "",
    toDate = "",
    departments = [],
    page = 1,
    pageSize = PAGE_SIZE_DEFAULT,
    forceRefresh = false,
    /** e.g. ['lwp_regularisation'] — omit from Leave Approvals; LWP tab loads them separately */
    excludeRequestKinds = [],
    /** e.g. ['lwp_regularisation'] — only these kinds (LWP Approvals Requested/Approved) */
    includeRequestKinds = [],
    /** Leave/LWP Approvals: hide requests whose Employee Master status is not Active. */
    activeEmployeesOnly = false,
  } = opts;

  const { lmsRows, adminRows } = await loadLeaveInboxSourceRows({ force: forceRefresh });
  let merged = mergeLmsAndAdminLeaveRows(lmsRows, adminRows);
  if (activeEmployeesOnly) {
    const activeKeys = await fetchActiveEmployeeRequestKeys();
    merged = filterRequestsToActiveEmployees(merged, activeKeys);
  }

  const excludeKinds = new Set(
    (Array.isArray(excludeRequestKinds) ? excludeRequestKinds : [])
      .map((k) => String(k || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const includeKinds = new Set(
    (Array.isArray(includeRequestKinds) ? includeRequestKinds : [])
      .map((k) => String(k || "").trim().toLowerCase())
      .filter(Boolean)
  );
  if (excludeKinds.size) {
    merged = merged.filter(
      (row) => !excludeKinds.has(String(row?.request_kind || "leave").trim().toLowerCase())
    );
  }
  if (includeKinds.size) {
    merged = merged.filter((row) =>
      includeKinds.has(String(row?.request_kind || "leave").trim().toLowerCase())
    );
  }

  const statusCounts = countInboxStatuses(merged);

  const needle = empSearch.trim();
  if (needle) {
    const [masterIds, userIds] = await Promise.all([
      fetchEmployeeMasterIdsForSearch(needle),
      fetchUserIdsForEmployeeSearch(needle),
    ]);
    if (!masterIds.length && !userIds.length) {
      return { rows: [], total: 0, page, pageSize, statusCounts };
    }
    const masterSet = new Set(masterIds);
    const userSet = new Set(userIds);
    merged = merged.filter(
      (row) =>
        (row.employee_master_id != null && masterSet.has(row.employee_master_id)) ||
        (row.user_id && userSet.has(row.user_id))
    );
  }

  const selectedDepartments = Array.isArray(departments) ? departments.filter(Boolean) : [];
  if (selectedDepartments.length) {
    const keys = await fetchEmployeeKeysMatchingDepartments(supabase, selectedDepartments);
    if (!keys?.masterIds.size && !keys?.userIds.size) {
      return { rows: [], total: 0, page, pageSize, statusCounts };
    }
    merged = merged.filter(
      (row) =>
        (row.employee_master_id != null && keys.masterIds.has(row.employee_master_id)) ||
        (row.user_id && keys.userIds.has(row.user_id))
    );
  }

  const tabRaw = normalizeWorkflowStatus(status);
  const tab = tabRaw === "cancelled" ? "withdrawn" : tabRaw;
  if (tab && tab !== "all") {
    merged = merged.filter((row) => inboxStatusBucket(row.status) === tab);
  }

  if (leaveType) {
    merged = merged.filter((row) => rowMatchesLeaveType(row, leaveType));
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

  const [employeeByMasterId, employeeByUserId, employeeByCode] = await Promise.all([
    fetchEmployeesByMasterIds(pageRows.map((r) => r.employee_master_id)),
    fetchEmployeesByUserIds(pageRows.map((r) => r.user_id)),
    fetchEmployeesByCodes(pageRows.map((r) => r.employee_code)),
  ]);

  const rows = normalizeMergedLeaveRows(
    pageRows,
    employeeByMasterId,
    employeeByUserId,
    employeeByCode
  );

  return {
    rows,
    total,
    page: safePage,
    pageSize,
    statusCounts,
  };
}

export async function approveLeaveRequest(id, decision) {
  return applyLeaveDecision(id, {
    lmsExpectedStatuses: PENDING_LMS_STATUSES,
    adminExpectedStatus: "pending",
    newStatus: "approved",
    decision,
    skipApproverCheck: !!decision?.skipApproverCheck,
  });
}

export async function rejectLeaveRequest(id, decision) {
  return applyLeaveDecision(id, {
    lmsExpectedStatuses: PENDING_LMS_STATUSES,
    adminExpectedStatus: "pending",
    newStatus: "rejected",
    decision,
  });
}

export async function cancelPendingLeaveRequest(id, decision) {
  return applyLeaveDecision(id, {
    lmsExpectedStatuses: PENDING_LMS_STATUSES,
    adminExpectedStatus: "pending",
    newStatus: "cancelled",
    decision,
  });
}

export async function cancelApprovedLeaveRequest(id, decision) {
  return applyLeaveDecision(id, {
    lmsExpectedStatuses: ["approved"],
    adminExpectedStatus: "approved",
    newStatus: "cancelled",
    decision,
  });
}

export async function withdrawLeaveRequest(id, decision) {
  return applyLeaveDecision(id, {
    lmsExpectedStatuses: PENDING_LMS_STATUSES,
    adminExpectedStatus: "pending",
    newStatus: "withdrawn",
    decision,
  });
}

export async function withdrawApprovedLeaveRequest(id, decision) {
  return applyLeaveDecision(id, {
    lmsExpectedStatuses: ["approved"],
    adminExpectedStatus: "approved",
    newStatus: "withdrawn",
    decision,
  });
}

export async function rejectApprovedLeaveRequest(id, decision) {
  return applyLeaveDecision(id, {
    lmsExpectedStatuses: ["approved"],
    adminExpectedStatus: "approved",
    newStatus: "rejected",
    decision,
  });
}

export function leaveTypeLabel(byCode, code) {
  const c = String(code || "").trim();
  return byCode[c]?.label || c || "—";
}

export function statusSeverity(status) {
  switch (status) {
    case "pending":
    case "draft":
      return "warning";
    case "approved":
      return "info";
    case "rejected":
      return "critical";
    case "cancelled":
      return "high";
    case "withdrawn":
      return "high";
    default:
      return "info";
  }
}

export function formatLeaveDateRange(fromDate, toDate) {
  const f = formatDateDdMmYyyy(fromDate);
  const t = formatDateDdMmYyyy(toDate);
  if (!f && !t) return "—";
  if (f === t) return f;
  return `${f} → ${t}`;
}
