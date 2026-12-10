/**
 * Projects → Task Allotment data access (Supabase schema `projects`).
 *
 * Reads: tables projects.task_allotments (+ assignees embed) and task_allotment_events,
 *        RPCs task_allotment_context / _employees / _lookups.
 * Writes: RPCs only (create / update / status / comment / acknowledge / decide / delete);
 *         validation, permissions and workflow rules are enforced in the database.
 * Migration: supabase/migrations/20261209150000_projects_task_allotment.sql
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
  return rpc("task_allotment_context", {}, "Load access");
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

export async function fetchTasks() {
  const { data, error } = await db()
    .from("task_allotments")
    .select("*, assignees:task_allotment_assignees(*)")
    .order("created_at", { ascending: false })
    .limit(2000);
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

export const deleteTask = (id, reason) =>
  rpc("delete_task_allotment", { p_id: id, p_reason: reason || null }, "Delete task");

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
