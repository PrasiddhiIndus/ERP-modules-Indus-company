/**
 * Projects → Task Allotment data access (Supabase schema `projects`).
 *
 * Reads: tables projects.task_allotments (+ assignees embed) and task_allotment_events,
 *        RPCs task_allotment_context / _employees / _lookups.
 * Writes: RPCs only (create / update / status / comment / acknowledge / decide / delete);
 *         validation, permissions and workflow rules are enforced in the database.
 * Migrations: 20261209150000_projects_task_allotment.sql (base),
 *             20261211200000_task_allotment_access_approvals_audit.sql (tab access, L1-only
 *             allotment, change requests for Completed status / deletion, audit trail).
 */
import { supabase } from "../../../lib/supabase";

const SCHEMA = "projects";
const MIGRATION = "20261209150000_projects_task_allotment.sql";
const db = () => supabase.schema(SCHEMA);

/** Turn a Supabase / Postgres error into a sentence a user can act on. */
export function taskAllotmentErrorMessage(error, context = "Request") {
  const msg = String(error?.message || error || "");
  const code = String(error?.code || "");
  if (code === "PGRST106" || /schema must be one of/i.test(msg)) {
    return `${context} failed: the "projects" schema is not exposed in Supabase API settings.`;
  }
  if (
    code === "42P01" ||
    code === "PGRST202" ||
    code === "PGRST205" ||
    /does not exist|could not find the (function|table)/i.test(msg)
  ) {
    return `${context} failed: Task Allotment is not set up in the database yet (migration ${MIGRATION}).`;
  }
  if (code === "40001") return msg || "This task was changed by someone else. Reload and try again.";
  if (/failed to fetch|network/i.test(msg)) return `${context} failed: network error. Check your connection and retry.`;
  return msg || `${context} failed.`;
}

async function rpc(name, args, context) {
  const { data, error } = await db().rpc(name, args);
  if (error) throw new Error(taskAllotmentErrorMessage(error, context), { cause: error });
  return data;
}

/** DB row → UI task. */
export function mapTask(row) {
  const assignees = (row.assignees || [])
    .map((a) => ({
      code: a.employee_code,
      name: a.employee_name,
      designation: a.designation || "",
      acknowledgedAt: a.acknowledged_at || null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    id: row.id,
    letterNo: row.letter_no,
    enquiryId: row.enquiry_id || "",
    client: row.client_name,
    site: row.site_location,
    type: row.task_type,
    desc: row.description,
    prio: row.priority,
    recv: row.received_date,
    asg: row.assigned_date,
    tgt: row.target_date,
    status: row.status,
    closure: row.closure_date || "",
    approval: row.approval_status,
    approvalNote: row.approval_note || "",
    decidedByName: row.decided_by_name || "",
    decidedAt: row.decided_at || null,
    cmt: row.latest_comment || "",
    createdBy: row.created_by,
    createdByName: row.created_by_name || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedByName: row.updated_by_name || "",
    deletedAt: row.deleted_at || null,
    assignees,
    emps: assignees.map((a) => a.name),
    empCodes: assignees.map((a) => a.code),
    acknowledged: assignees.length > 0 && assignees.every((a) => a.acknowledgedAt),
  };
}

/** UI form → RPC payload. */
function toPayload(form) {
  return {
    client_name: form.client,
    site_location: form.site,
    task_type: form.type,
    description: form.desc,
    priority: form.prio,
    received_date: form.recv,
    assigned_date: form.asg,
    target_date: form.tgt,
    enquiry_id: form.enquiryId || null,
    assignees: form.empCodes,
  };
}

export async function fetchContext() {
  const context = await rpc("task_allotment_context", {}, "Load access");
  if (!context?.can_access) return context;
  // Master Access (migration 20261211210000). Before it is applied the field stays unset and
  // the UI falls back to L1, which is who manages the Workload Master today.
  const { data, error } = await db().rpc("task_allotment_can_manage_master", {});
  if (!error) return { ...context, can_manage_master: data === true };
  if (isMissing(error)) return context;
  throw new Error(taskAllotmentErrorMessage(error, "Load access"), { cause: error });
}

export async function fetchEmployees() {
  const data = await rpc("task_allotment_employees", {}, "Load employees");
  return (data || []).map((e) => ({
    code: e.employee_code,
    name: e.full_name,
    designation: e.designation || "",
    l1Code: e.l1_manager_code || "",
  }));
}

export async function fetchLookups() {
  const data = await rpc("task_allotment_lookups", {}, "Load clients and sites");
  return {
    clients: data?.clients || [],
    sites: data?.sites || [],
    enquiries: (data?.enquiries || []).map((e) => ({
      id: e.id,
      serial: e.serial_number,
      client: e.client_name || "",
      location: e.location || "",
    })),
  };
}

const isMissingColumn = (error) => String(error?.code || "") === "42703" || /column .* does not exist/i.test(String(error?.message || ""));

/** Live tasks only: tasks archived by an approved deletion request are left out. */
export async function fetchTasks() {
  const base = () =>
    db()
      .from("task_allotments")
      .select("*, assignees:task_allotment_assignees(*)")
      .order("created_at", { ascending: false })
      .limit(2000);
  let { data, error } = await base().is("deleted_at", null);
  // Before 20261211200000 is applied there is no deleted_at column (and no soft deletes).
  if (error && isMissingColumn(error)) ({ data, error } = await base());
  if (error) throw new Error(taskAllotmentErrorMessage(error, "Load tasks"), { cause: error });
  return (data || []).map(mapTask);
}

export async function fetchEvents(taskId) {
  const { data, error } = await db()
    .from("task_allotment_events")
    .select("id, kind, message, actor_name, created_at")
    .eq("task_id", taskId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(200);
  if (error) throw new Error(taskAllotmentErrorMessage(error, "Load history"), { cause: error });
  return data || [];
}

export const createTask = (form) => rpc("create_task_allotment", { p: toPayload(form) }, "Allot task");

export const updateTask = (id, form, expectedUpdatedAt) =>
  rpc("update_task_allotment", { p_id: id, p: toPayload(form), p_expected_updated_at: expectedUpdatedAt || null }, "Save task");

export const setTaskStatus = (id, status, note) =>
  rpc("set_task_allotment_status", { p_id: id, p_status: status, p_note: note || null }, "Update status");

export const commentTask = (id, comment) =>
  rpc("comment_task_allotment", { p_id: id, p_comment: comment }, "Save comment");

export const acknowledgeTask = (id, employeeCode = null) =>
  rpc("acknowledge_task_allotment", { p_id: id, p_employee_code: employeeCode }, "Acknowledge");

export const decideCompletion = (id, approve, note) =>
  rpc("decide_task_allotment_completion", { p_id: id, p_approve: approve, p_note: note || null }, approve ? "Approve" : "Reject");

// ---------------------------------------------------------------------------
// Change requests, audit trail, tab access — migration 20261211200000
// ---------------------------------------------------------------------------
const APPROVALS_MIGRATION = "20261211200000_task_allotment_access_approvals_audit.sql";

function approvalsError(error, context) {
  if (isMissing(error)) {
    return `${context} failed: change approvals are not set up in the database yet (migration ${APPROVALS_MIGRATION}).`;
  }
  return taskAllotmentErrorMessage(error, context);
}

async function rpc2(name, args, context) {
  const { data, error } = await db().rpc(name, args);
  if (error) throw new Error(approvalsError(error, context), { cause: error });
  return data;
}

export function mapRequest(r) {
  return {
    id: r.id,
    taskId: r.task_id,
    letterNo: r.letter_no || "",
    kind: r.kind, // status_change | deletion
    fromStatus: r.from_status || "",
    toStatus: r.to_status || "",
    reason: r.reason || "",
    status: r.status, // pending | approved | rejected | cancelled | superseded
    requestedBy: r.requested_by,
    requestedByName: r.requested_by_name || "",
    requestedAt: r.requested_at,
    decidedByName: r.decided_by_name || "",
    decidedAt: r.decided_at || null,
    decisionNote: r.decision_note || "",
  };
}

/** Pending requests across all tasks ([] before the migration is applied). */
export async function fetchPendingRequests() {
  const { data, error } = await db()
    .from("task_allotment_change_requests")
    .select("*")
    .eq("status", "pending")
    .order("requested_at", { ascending: true })
    .limit(500);
  if (error) {
    if (isMissing(error)) return [];
    throw new Error(approvalsError(error, "Load approval requests"), { cause: error });
  }
  return (data || []).map(mapRequest);
}

/** Every request on one task, newest first (null before the migration). */
export async function fetchTaskRequests(taskId) {
  const { data, error } = await db()
    .from("task_allotment_change_requests")
    .select("*")
    .eq("task_id", taskId)
    .order("requested_at", { ascending: false })
    .limit(100);
  if (error) {
    if (isMissing(error)) return null;
    throw new Error(approvalsError(error, "Load requests"), { cause: error });
  }
  return (data || []).map(mapRequest);
}

/** Field-level audit trail of one task, newest first (null before the migration). */
export async function fetchAudit(taskId) {
  const { data, error } = await db()
    .from("task_allotment_audit")
    .select("id, action, field, old_value, new_value, request_id, note, actor_name, created_at")
    .eq("task_id", taskId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(500);
  if (error) {
    if (isMissing(error)) return null;
    throw new Error(approvalsError(error, "Load audit trail"), { cause: error });
  }
  return data || [];
}

export const requestStatusChange = (id, status, reason, expectedUpdatedAt) =>
  rpc2(
    "request_task_allotment_status_change",
    { p_id: id, p_status: status, p_reason: reason, p_expected_updated_at: expectedUpdatedAt || null },
    "Request status change"
  );

export const requestDeletion = (id, reason, expectedUpdatedAt) =>
  rpc2("request_task_allotment_deletion", { p_id: id, p_reason: reason, p_expected_updated_at: expectedUpdatedAt || null }, "Request deletion");

/** Creator or Admin / Super Admin: archive the task now. The row and audit trail stay. */
export const deleteTask = (id, reason) =>
  rpc2("delete_task_allotment", { p_id: id, p_reason: reason }, "Delete task");

export const decideRequest = (requestId, approve, note) =>
  rpc2("decide_task_allotment_request", { p_request_id: requestId, p_approve: approve, p_note: note || null }, approve ? "Approve request" : "Reject request");

export const cancelRequest = (requestId) => rpc2("cancel_task_allotment_request", { p_request_id: requestId }, "Withdraw request");

// Tab access (Admin / Super Admin)
export async function fetchAccessOverview() {
  const data = await rpc2("task_allotment_access_overview", {}, "Load access");
  return {
    policies: data?.policies || [],
    grants: (data?.grants || []).map((g) => ({
      userId: g.user_id,
      key: g.grant_key,
      name: g.name || "Unknown user",
      email: g.email || "",
      role: g.role || "",
      team: g.team || "",
      isActive: g.is_active !== false,
      hasBaseAccess: g.has_base_access !== false,
      grantedByName: g.granted_by_name || "",
      grantedAt: g.granted_at || null,
    })),
    departmentL1: (data?.department_l1 || []).map((u) => ({ userId: u.user_id, name: u.name })),
    recent: data?.recent || [],
  };
}

export async function searchUsers(query) {
  const data = await rpc2("task_allotment_search_users", { p_query: query || null }, "Search users");
  return (data || []).map((u) => ({
    userId: u.user_id,
    name: u.name,
    email: u.email || "",
    role: u.role || "",
    team: u.team || "",
    hasBaseAccess: Boolean(u.has_base_access),
  }));
}

export const setTabMode = (tab, mode) => rpc2("task_allotment_set_tab_mode", { p_tab: tab, p_mode: mode }, "Save tab access");
export const grantAccess = (userIds, key) => rpc2("task_allotment_grant_access", { p_user_ids: userIds, p_grant_key: key }, "Grant access");
export const revokeAccess = (userId, key) => rpc2("task_allotment_revoke_access", { p_user_id: userId, p_grant_key: key }, "Remove access");

// ---------------------------------------------------------------------------
// Workload Master — migration 20261210100000_projects_task_allotment_workload_master.sql
// ---------------------------------------------------------------------------
const WORKLOAD_MIGRATION = "20261210100000_projects_task_allotment_workload_master.sql";
const isMissing = (error) =>
  ["PGRST202", "PGRST205", "42883", "42P01"].includes(String(error?.code || "")) ||
  /could not find the function|does not exist/i.test(String(error?.message || ""));

const mapMember = (e) => ({
  code: e.employee_code,
  name: e.full_name || e.employee_code,
  designation: e.designation || "",
  department: e.department || "",
  status: e.employee_status || "",
  inMaster: e.in_master !== false,
  isMember: Boolean(e.is_member),
  addedByName: e.added_by_name || "",
  addedAt: e.added_at || null,
});

/** Employees enabled for Employee Workload, or null when the Workload Master is not set up yet. */
export async function fetchWorkloadMembers() {
  const { data, error } = await db().rpc("task_allotment_workload_list", {});
  if (error) {
    if (isMissing(error)) return null;
    throw new Error(taskAllotmentErrorMessage(error, "Load Workload Master"), { cause: error });
  }
  return (data || []).map(mapMember);
}

export async function searchMasterEmployees(query, includeInactive = false) {
  const { data, error } = await db().rpc("task_allotment_search_employees", {
    p_query: query || null,
    p_include_inactive: includeInactive,
  });
  if (error) {
    const msg = isMissing(error)
      ? `Search failed: the Workload Master is not set up in the database yet (migration ${WORKLOAD_MIGRATION}).`
      : taskAllotmentErrorMessage(error, "Search employees");
    throw new Error(msg, { cause: error });
  }
  return (data || []).map(mapMember);
}

export const addWorkloadMembers = (codes) =>
  rpc("task_allotment_add_workload_members", { p_codes: codes }, "Add employees");

export const removeWorkloadMember = (code) =>
  rpc("task_allotment_remove_workload_member", { p_code: code }, "Remove employee");
