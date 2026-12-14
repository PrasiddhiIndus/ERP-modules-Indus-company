/**
 * Commercial → PO/WO Management approval workflow (migration 20261214200000):
 * PO Creator → Commercial Manager → Commercial HOD → Finance.
 * Every action is a server RPC that checks the stage, the round and the assigned approver
 * (Sign-off Assignment), so the screen cannot sign out of order or for someone else.
 */
import { supabase } from "../../../lib/supabase";
import { fetchApiWithAuth } from "../../../lib/apiBase";

export const PO_WF_STAGES = [
  { slot: "CREATOR", label: "PO Creator", verb: "Submits the PO/WO" },
  { slot: "COMMERCIAL_MANAGER", label: "Commercial Manager", verb: "Reviews and signs" },
  { slot: "COMMERCIAL_HOD", label: "Commercial HOD", verb: "Reviews and signs" },
  { slot: "FINANCE", label: "Finance", verb: "Enters OC details and signs" },
];
export const poWfStageLabel = (slot) => PO_WF_STAGES.find((s) => s.slot === slot)?.label || slot || "";

/** Sign-off Assignment slots for this workflow (CREATOR is whoever submits; not assigned). */
export const PO_WF_ASSIGNABLE_SLOTS = PO_WF_STAGES.filter((s) => s.slot !== "CREATOR");

const NOT_INSTALLED = new Set(["PGRST202", "42883"]);

/** True when the error only means the migration has not been applied yet. */
export const poWfNotInstalled = (error) => NOT_INSTALLED.has(error?.code);

/** Readable message for an RPC error (server messages are already written for users). */
export function poWfErrorMessage(error, fallback = "Could not complete the action.") {
  if (poWfNotInstalled(error)) return "The PO/WO approval workflow is not installed on the server yet.";
  const msg = String(error?.message || "").trim();
  return msg || fallback;
}

/** Workflow state of one PO/WO; null when the workflow is not installed or the PO/WO is not saved. */
export async function loadPoWfState(poId) {
  if (!poId) return null;
  const { data, error } = await supabase.rpc("cm_po_wf_state", { p_po_id: poId });
  if (error) {
    if (poWfNotInstalled(error)) return null;
    throw error;
  }
  return data?.exists ? data : null;
}

/** { [po_id]: { status, current_stage, round } } for the PO/WO list. */
export async function listPoWfStatus(poIds) {
  const ids = [...new Set((poIds || []).filter(Boolean))];
  if (!ids.length) return {};
  const { data, error } = await supabase.rpc("cm_po_wf_list_status", { p_po_ids: ids });
  if (error) return {};
  return Object.fromEntries((data || []).map((r) => [r.po_id, r]));
}

/**
 * Emails the PO/WO's latest approval action into its single email thread (Mail Outreach,
 * server route /api/commercial/po-wo/notify). The server reads the action and recipients from the
 * database; this only names the PO/WO. Never throws: an email problem must not undo or block an approval.
 */
export async function sendPoWfMail(poId) {
  if (!poId) return { ok: false };
  try {
    const res = await fetchApiWithAuth("/api/commercial/po-wo/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ poId }),
    });
    if (!res.ok) console.warn("[PO/WO approval email]", res.data?.error || res.error || res.status);
    return { ok: Boolean(res.ok), data: res.data };
  } catch (e) {
    console.warn("[PO/WO approval email]", e?.message || e);
    return { ok: false };
  }
}

export async function submitPoWf(poId, remarks) {
  const { data, error } = await supabase.rpc("cm_po_wf_submit", { p_po_id: poId, p_remarks: remarks || null });
  if (error) throw error;
  void sendPoWfMail(poId);
  return data;
}

export async function approvePoWf({ poId, stage, round, remarks }) {
  const { data, error } = await supabase.rpc("cm_po_wf_approve", {
    p_po_id: poId, p_stage: stage, p_round: round, p_remarks: remarks || null,
  });
  if (error) throw error;
  void sendPoWfMail(poId);
  return data;
}

export async function returnPoWf({ poId, stage, round, returnTo, remarks }) {
  const { data, error } = await supabase.rpc("cm_po_wf_return", {
    p_po_id: poId, p_stage: stage, p_round: round, p_return_to: returnTo || "CREATOR", p_remarks: remarks,
  });
  if (error) throw error;
  void sendPoWfMail(poId);
  return data;
}

/** Finance OC details by PO/WO id: workflow values, or the legacy PO At Glance record. */
export async function poWfOcDetails(poIds) {
  const ids = [...new Set((poIds || []).filter(Boolean))];
  if (!ids.length) return {};
  const { data, error } = await supabase.rpc("cm_po_wf_oc_details", { p_po_ids: ids });
  if (error) return {};
  return Object.fromEntries((data || []).map((r) => [r.po_id, r]));
}

// ---- Finance → Master PO At Glance (Commercial rows in the department list) ----

export async function listPoWfFinance() {
  const { data, error } = await supabase.rpc("cm_po_wf_finance_list");
  if (error) throw error;
  return data || [];
}

export async function getPoWfFinanceDetail(poId) {
  const { data, error } = await supabase.rpc("cm_po_wf_finance_detail", { p_po_id: poId });
  if (error) throw error;
  return data;
}

export async function financeApprovePoWf({ poId, round, ocNo, ocDate, costCenter, remarks }) {
  const { data, error } = await supabase.rpc("cm_po_wf_finance_approve", {
    p_po_id: poId,
    p_round: round,
    p_oc_no: ocNo,
    p_oc_date: ocDate || null,
    p_cost_center_tally: costCenter,
    p_remarks: remarks || null,
  });
  if (error) throw error;
  void sendPoWfMail(poId);
  return data;
}

// ---- In-app notifications ----

export async function listPoWfNotifications(limit = 40) {
  const { data, error } = await supabase.rpc("cm_po_wf_my_notifications", { p_limit: limit });
  if (error) {
    if (poWfNotInstalled(error)) return [];
    throw error;
  }
  return data || [];
}

export async function markPoWfNotificationsRead(ids) {
  const { error } = await supabase.rpc("cm_po_wf_mark_notifications_read", { p_ids: ids?.length ? ids : null });
  if (error && !poWfNotInstalled(error)) throw error;
}

/**
 * Signature image for the Signatures section (server route /api/commercial/po-wo/signature-file).
 *   { poId, slot } → the signature captured when that stage was signed (only ever that signer's own);
 *   { mine: true } → the signed-in user's own saved signature, previewed before they sign.
 * Resolves { status: 'ok', url } | { status: 'none' } (no signature on file) | { status: 'error', message }.
 * Never falls back to another person's signature or a placeholder image.
 */
export async function fetchPoWfSignature({ poId, slot, mine = false } = {}) {
  if (!mine && (!poId || !slot)) return { status: "none" };
  try {
    const res = await fetchApiWithAuth("/api/commercial/po-wo/signature-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mine ? { mine: true } : { poId, slot }),
    });
    if (res.ok && res.data?.url) return { status: "ok", url: String(res.data.url) };
    if (res.status === 404 && res.data?.code === "NO_SIGNATURE") return { status: "none" };
    return { status: "error", message: String(res.data?.error || res.error || "Could not load the signature.") };
  } catch (e) {
    return { status: "error", message: String(e?.message || "Could not load the signature.") };
  }
}
