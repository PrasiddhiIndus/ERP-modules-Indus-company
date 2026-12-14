import { supabase } from "../../../lib/supabase";
import { listPoWfFinance, poWfNotInstalled } from "../../sales/poWorkflow/poWfApi";
import { COMMERCIAL_FINANCE_DEPARTMENT } from "./financePoDepartments";

/** User-facing message; technical detail goes to the console. */
export function friendlyFinancePoError(error, fallback = "Something went wrong. Please try again.") {
  if (!error) return fallback;
  console.error("[Master PO At Glance]", error);
  const msg = String(error.message || error);
  const code = String(error.code || "");
  if (/can sign only after the previous stage|Only the person who created this OC/.test(msg)) return msg;
  if (code === "42501" || /permission denied|row-level security|do not have access/i.test(msg)) {
    return /Master PO At Glance|Finance Department/i.test(msg)
      ? msg
      : "You do not have access to Master PO At Glance.";
  }
  if (code === "PGRST202" || code === "42883" || code === "42P01" || /could not find the function/i.test(msg)) {
    return "Master PO At Glance is not set up on the server yet. Please contact the administrator.";
  }
  if (code === "23505" || /duplicate key/i.test(msg)) return "This OC No. is already used. Enter a different number.";
  if (code === "P0001" || code === "22023") return msg;
  if (/failed to fetch|network/i.test(msg)) return "Network error. Check your connection and try again.";
  return fallback;
}

/** Full PO At Glance form for one department record (same shape the department screen loads). */
export async function getFinancePoDetail(department, id) {
  const { data, error } = await supabase.rpc("finance_po_glance_detail", {
    p_department: department,
    p_id: id,
  });
  if (error) throw error;
  return data;
}

/** Records the Finance Department signature only. The assigned finance signer is checked on the server. */
export async function signFinancePo({ department, id, signedBy }) {
  const { data, error } = await supabase.rpc("finance_po_sign", {
    p_department: department,
    p_id: id,
    p_signed_by: signedBy,
  });
  if (error) throw error;
  return data;
}

/** POs of every department (header fields + signed sign-off slots). Finance only. */
export async function listFinancePos() {
  const { data, error } = await supabase.rpc("finance_po_glance_list");
  if (error) throw error;
  return data || [];
}

/**
 * A Commercial PO/WO (cm_po_wf_finance_list) in the same row shape as finance_po_glance_list, so it uses
 * the same filters, search, sort, approval and OC status columns. Workflow fields are kept (wf_*).
 */
export function commercialPoWfToFinanceRow(r) {
  return {
    department: COMMERCIAL_FINANCE_DEPARTMENT,
    id: r.po_id,
    po_wo_no: r.po_wo_number || "",
    po_date: r.po_date || r.start_date || null,
    client_name: r.legal_name || "",
    project_description: r.location_name || "",
    contract_value: r.total_contract_value ?? null,
    currency: "INR",
    signed_slots: Array.isArray(r.signed_slots) ? r.signed_slots : r.status === "approved" ? ["CREATOR", "COMMERCIAL_MANAGER", "COMMERCIAL_HOD", "FINANCE"] : [],
    total_slots: 4,
    oc_no: r.oc_no || "",
    oc_date: r.oc_date || null,
    cost_center_tally: r.cost_center_tally || "",
    submitted_by_name: r.submitted_by_name || "",
    wf_status: r.status,
    wf_stage: r.current_stage,
    wf_round: r.round,
  };
}

/**
 * Every department's POs for Finance, Commercial included, one row per (department, id).
 * A Commercial load problem does not hide the other departments: it is returned in `warning`.
 */
export async function listFinancePosAllDepartments() {
  const [deptResult, cmResult] = await Promise.allSettled([listFinancePos(), listPoWfFinance()]);
  if (deptResult.status === "rejected") throw deptResult.reason;
  let warning = "";
  let commercial = [];
  if (cmResult.status === "fulfilled") {
    commercial = (cmResult.value || []).map(commercialPoWfToFinanceRow);
  } else if (!poWfNotInstalled(cmResult.reason)) {
    console.error("[Master PO At Glance] Commercial PO/WOs", cmResult.reason);
    warning = "Commercial PO/WOs could not be loaded. Other departments are shown.";
  }
  const seen = new Set();
  const rows = [];
  for (const row of [...(deptResult.value || []), ...commercial]) {
    const key = `${row.department}:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  return { rows, warning };
}

/** Sets only the OC No. / OC date; rejected when the PO changed after `expectedUpdatedAt`. */
/** Projects / Maintenance: Finance fills Cost Center in Tally without changing the rest of the PO. */
export async function setFinancePoCostCenter({ department = "projects", id, costCenter }) {
  const { data, error } = await supabase.rpc("finance_po_set_cost_center", {
    p_department: department,
    p_id: id,
    p_cost_center: costCenter ?? "",
  });
  if (error) throw error;
  return data;
}

export async function setFinancePoOcNo({ department, id, ocNo, ocDate, expectedUpdatedAt }) {
  const { data, error } = await supabase.rpc("finance_po_set_oc_no", {
    p_department: department,
    p_id: id,
    p_oc_no: ocNo,
    p_oc_date: ocDate || null,
    p_expected_updated_at: expectedUpdatedAt || null,
  });
  if (error) throw error;
  return data;
}

export async function listFinancePoOcHistory(department, id) {
  const { data, error } = await supabase.rpc("finance_po_oc_history", { p_department: department, p_id: id });
  if (error) throw error;
  return data || [];
}

/** Who changed which field, from what, to what, and when. */
export async function listFinancePoFieldHistory(department, id) {
  const { data, error } = await supabase.rpc("finance_po_field_history", {
    p_department: department,
    p_id: id,
  });
  if (error) throw error;
  return data || [];
}
