/**
 * Commercial → PO/WO Management list → OC No. column.
 * Line 1: the OC No. (Finance-generated once approved; otherwise the OC No. already saved on an older PO/WO),
 *         or "Awaiting OC" when none exists yet.
 * Line 2: the approval status as a badge — from the PO/WO approval workflow when the PO/WO is in it,
 *         otherwise from the PO/WO's existing approval_status. The stage/detail is in the badge tooltip.
 * Display only: nothing here reads or writes anything beyond what the list already loads.
 */
import React from "react";
import { poWfStageLabel } from "./poWfApi";

export const OC_AWAITING_TEXT = "Awaiting OC";

const TONE = {
  pending: "bg-amber-50 text-amber-800 ring-amber-200",
  approved: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  rejected: "bg-red-50 text-red-700 ring-red-200",
  draft: "bg-slate-50 text-slate-600 ring-slate-200",
};
const DOT = {
  pending: "bg-amber-500",
  approved: "bg-emerald-500",
  rejected: "bg-red-500",
  draft: "bg-slate-400",
};

/**
 * @param {{ status?: string, current_stage?: string } | null | undefined} wf  cm_po_wf_list_status row
 * @param {string | null | undefined} approvalStatus  billing.po_wo.approval_status
 * @returns {{ key: 'pending'|'approved'|'rejected'|'draft', label: string, detail: string }}
 */
export function commercialOcApprovalBadge(wf, approvalStatus) {
  if (wf?.status === "pending") {
    const stage = poWfStageLabel(wf.current_stage);
    return { key: "pending", label: "Pending", detail: stage ? `Awaiting ${stage} signature` : "In approval" };
  }
  if (wf?.status === "returned") return { key: "rejected", label: "Rejected", detail: "Returned to the PO Creator for correction" };
  if (wf?.status === "approved") return { key: "approved", label: "Approved", detail: "Approved by Finance" };

  const s = String(approvalStatus || "").trim().toLowerCase();
  if (s === "sent_for_approval") return { key: "pending", label: "Pending", detail: "Sent for approval" };
  if (s === "approved") return { key: "approved", label: "Approved", detail: "Approved" };
  if (s === "rejected") return { key: "rejected", label: "Rejected", detail: "Rejected" };
  return { key: "draft", label: "Draft", detail: "Not submitted for approval" };
}

export function OcStatusBadge({ badge, className = "" }) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold leading-4 ring-1 ring-inset ${TONE[badge.key]} ${className}`}
      title={badge.detail}
      aria-label={`${badge.label}: ${badge.detail}`}
      data-oc-status={badge.key}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[badge.key]}`} aria-hidden="true" />
      {badge.label}
    </span>
  );
}

/**
 * @param {{ ocNo?: string, wf?: object|null, approvalStatus?: string|null }} props
 */
export function CommercialOcNoCell({ ocNo, wf, approvalStatus }) {
  const value = String(ocNo ?? "").trim();
  const badge = commercialOcApprovalBadge(wf, approvalStatus);
  return (
    <div className="flex min-w-0 flex-col items-center gap-1" data-oc-cell="">
      {value ? (
        <span className="block max-w-full truncate font-mono text-[10px] font-semibold text-gray-900 sm:text-xs" title={value} data-oc-no="">
          {value}
        </span>
      ) : (
        <span className="block max-w-full truncate text-[10px] italic text-slate-400 sm:text-xs" data-oc-no="awaiting">
          {OC_AWAITING_TEXT}
        </span>
      )}
      <OcStatusBadge badge={badge} />
    </div>
  );
}
