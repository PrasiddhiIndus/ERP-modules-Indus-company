/**
 * HR Full & Final register.
 * Resignations come from My Indus (`indus_one.exit_requests`).
 * Settlement status is stored in `indus_one.exit_fnf`.
 */
import { supabase } from "./supabase";

export const FNF_STATUS = {
  INITIATED: "initiated",
  HELD: "held",
  COMPLETED: "completed",
};

export const FNF_STATUS_OPTIONS = [
  { value: FNF_STATUS.INITIATED, label: "F&F Initiated" },
  { value: FNF_STATUS.HELD, label: "Held" },
  { value: FNF_STATUS.COMPLETED, label: "Completed" },
];

export const FNF_CHECKLIST = [
  { key: "salarySettled", label: "Pending salary payments settled" },
  { key: "slipsProcessed", label: "Salary slips and outstanding payments processed" },
  { key: "recoveriesSettled", label: "Recoveries and deductions settled" },
  { key: "settlementCompleted", label: "Full & Final settlement completed" },
  { key: "exitDocumentsIssued", label: "Official relieving and exit documents issued" },
];

const STATUS_LABEL = {
  pending: "Pending Approval",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

const EVENT_LABEL = {
  submitted: "Resignation submitted in My Indus",
  approved: "HOD approved resignation",
  withdrawn: "Resignation withdrawn",
  early_release_accepted: "Early release accepted",
  early_release_declined: "Early release declined",
  last_working_day_changed: "Last working day changed",
  employee_seen: "Employee saw the decision",
  draft_saved: "Draft saved",
};

function text(value) {
  return value == null ? "" : String(value).trim();
}

function isoDate(value) {
  return text(value).slice(0, 10);
}

function isMissingRpc(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "").toLowerCase();
  return (
    code === "PGRST202" ||
    code === "PGRST205" ||
    code === "42883" ||
    code === "42P01" ||
    message.includes("could not find the function") ||
    message.includes("schema cache") ||
    message.includes("exit_requests is missing")
  );
}

export function resignationStatusLabel(status) {
  return STATUS_LABEL[String(status || "").toLowerCase()] || "Pending Approval";
}

export function resignationStatusSeverity(status) {
  const value = String(status || "").toLowerCase();
  if (value === "approved") return "info";
  if (value === "rejected" || value === "withdrawn") return "critical";
  return "warning";
}

export function fnfStatusLabel(status) {
  if (status === FNF_STATUS.HELD) return "Held";
  if (status === FNF_STATUS.COMPLETED) return "Completed";
  if (status === FNF_STATUS.INITIATED) return "F&F Initiated";
  return "Not started";
}

export function fnfStatusSeverity(status) {
  if (status === FNF_STATUS.COMPLETED) return "info";
  if (status === FNF_STATUS.HELD) return "high";
  if (status === FNF_STATUS.INITIATED) return "warning";
  return "neutral";
}

export function checklistComplete(record) {
  return FNF_CHECKLIST.every((item) => Boolean(record?.checklist?.[item.key]));
}

export function pendingChecklistLabels(record) {
  return FNF_CHECKLIST.filter((item) => !record?.checklist?.[item.key]).map((item) => item.label);
}

export function employmentStatusFor(record) {
  if (record?.fnfStatus === FNF_STATUS.COMPLETED) return "Inactive";
  const master = text(record?.masterStatus);
  if (master) return master;
  return text(record?.employmentStatusAtExit) || "Active";
}

export function accessStatusFor(record) {
  if (record?.fnfStatus === FNF_STATUS.COMPLETED) return "Revoked";
  if (record?.profileActive === false) return "Revoked";
  return "Active";
}

export function eventTitle(kind) {
  return EVENT_LABEL[kind] || "Update";
}

export function mapHrExitCase(row) {
  if (!row || typeof row !== "object") return null;
  const status = text(row.status).toLowerCase();
  const events = Array.isArray(row.events) ? row.events : [];
  const fnfStatus = text(row.fnf_status).toLowerCase() || (status === "approved" ? FNF_STATUS.INITIATED : null);
  return {
    id: text(row.id),
    requestNumber: text(row.request_number),
    employeeName: text(row.employee_name) || text(row.employee_code),
    employeeCode: text(row.employee_code),
    employeeMasterId: row.employee_master_id ?? null,
    department: text(row.department) || "—",
    designation: text(row.designation) || "—",
    reportingHod: text(row.hod_name) || text(row.l1_manager_code) || "—",
    resignationDate: isoDate(row.resignation_date),
    proposedLastWorkingDay: isoDate(row.proposed_last_working_day),
    expectedLastWorkingDay: isoDate(row.expected_last_working_day),
    lastWorkingDay: isoDate(row.final_last_working_day) || isoDate(row.proposed_last_working_day),
    reason: [text(row.reason), text(row.reason_remark)].filter(Boolean).join(" — "),
    reasonRemark: text(row.reason_remark),
    handoverStatus: text(row.handover_status),
    earlyRelease: text(row.early_release),
    remarks: text(row.remarks),
    noticeMonths: Number(row.notice_months) || null,
    confirmationStatus: text(row.confirmation_status),
    resignationStatus: status,
    submittedAt: text(row.submitted_at),
    hodDecisionBy: text(row.decided_by_name) || text(row.decided_by_code),
    hodDecisionAt: text(row.decided_at),
    hodComment: text(row.hod_note),
    earlyReleaseDecision: text(row.early_release_decision),
    lastWorkingDayChanged: row.last_working_day_changed === true,
    fnfStatus: fnfStatus || null,
    checklist: {
      salarySettled: row.salary_settled === true,
      slipsProcessed: row.slips_processed === true,
      recoveriesSettled: row.recoveries_settled === true,
      settlementCompleted: row.settlement_completed === true,
      exitDocumentsIssued: row.exit_documents_issued === true,
    },
    fnfCompletedAt: text(row.fnf_completed_at),
    masterStatus: text(row.master_status),
    employmentStatusAtExit: text(row.employment_status),
    profileActive: row.profile_active === false ? false : row.profile_active === true ? true : null,
    history: events
      .map((event) => ({
        at: text(event.created_at),
        title: eventTitle(text(event.event)),
        meta: [text(event.actor_name) || text(event.actor_code), text(event.note)].filter(Boolean).join(" · "),
      }))
      .filter((event) => event.title !== "Draft saved"),
  };
}

export function raisedRecords(rows) {
  return (rows || []).filter((row) => row && row.resignationStatus !== "draft");
}

export function acceptedRecords(rows) {
  return raisedRecords(rows).filter((row) => row.resignationStatus === "approved");
}

export function exitKpis(rows) {
  const list = raisedRecords(rows);
  return {
    pending: list.filter((row) => row.resignationStatus === "pending").length,
    accepted: list.filter((row) => row.resignationStatus === "approved").length,
    inProgress: list.filter(
      (row) => row.fnfStatus === FNF_STATUS.INITIATED || row.fnfStatus === FNF_STATUS.HELD
    ).length,
    completed: list.filter((row) => row.fnfStatus === FNF_STATUS.COMPLETED).length,
  };
}

function rpcErrorMessage(error) {
  if (isMissingRpc(error)) {
    return "Resignation records are not available yet. Apply the latest database update, then refresh.";
  }
  return text(error?.message) || "Could not load resignation cases.";
}

export async function fetchHrExitRegister() {
  const { data, error } = await supabase.schema("indus_one").rpc("get_hr_exit_register");
  if (error) throw new Error(rpcErrorMessage(error));
  const rows = Array.isArray(data) ? data : [];
  return rows.map(mapHrExitCase).filter((row) => row?.id);
}

export async function saveHrExitFnf(record, patch) {
  const checklist = { ...record.checklist, ...(patch.checklist || {}) };
  const fnfStatus = patch.fnfStatus || record.fnfStatus || FNF_STATUS.INITIATED;
  if (fnfStatus === FNF_STATUS.COMPLETED && !checklistComplete({ checklist })) {
    throw new Error(
      `Complete these items before marking F&F Completed: ${pendingChecklistLabels({ checklist }).join("; ")}.`
    );
  }
  const { data, error } = await supabase.schema("indus_one").rpc("set_hr_exit_fnf", {
    p_id: record.id,
    p_fnf_status: fnfStatus,
    p_salary_settled: checklist.salarySettled,
    p_slips_processed: checklist.slipsProcessed,
    p_recoveries_settled: checklist.recoveriesSettled,
    p_settlement_completed: checklist.settlementCompleted,
    p_exit_documents_issued: checklist.exitDocumentsIssued,
  });
  if (error) throw new Error(rpcErrorMessage(error));
  const mapped = mapHrExitCase(data);
  if (!mapped?.id) throw new Error("The settlement was saved, but the updated case could not be read. Refresh the page.");
  return mapped;
}
