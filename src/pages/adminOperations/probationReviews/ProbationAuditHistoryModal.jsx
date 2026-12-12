/**
 * Server audit trail for one probation review.
 * Visible only to users with View All Probation Reviews.
 */
import React, { useEffect, useState } from "react";
import { InlineAlert, LoadingBlock, Modal, SecondaryButton } from "../../../components/erpUi";
import { fetchProbationReviewAuditHistory } from "./probationReviewApi";
import { t } from "./probationStrings";

const EVENT_LABEL = {
  opened: "Opened",
  draft_saved: "Draft saved",
  l1_submitted: "L1 submitted",
  l2_approved: "L2 approved",
  l2_returned: "L2 returned",
  hr_approved: "HR approved",
  hr_returned: "HR returned",
  fields_edited: "Fields edited",
  edit_reapproval: "Edited — approvals restarted",
  overdue_reminder: "Overdue reminder",
  cancelled: "Cancelled",
  reassigned: "Reassigned",
};

function formatWhen(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

function detailsSummary(row) {
  const d = row?.details;
  if (!d || typeof d !== "object") return null;
  const bits = [];
  if (d.signature_updated_at) bits.push("Signature attached");
  if (d.remarks) bits.push(`Remarks: ${d.remarks}`);
  if (d.comments) bits.push(`Comments: ${d.comments}`);
  if (Array.isArray(d.changes) && d.changes.length) {
    bits.push(
      d.changes
        .slice(0, 6)
        .map((c) => `${c.label || c.field}: ${c.from} → ${c.to}`)
        .join("; ")
    );
    if (d.changes.length > 6) bits.push(`+${d.changes.length - 6} more`);
  }
  if (d.hr_remarks && !d.remarks) bits.push(`HR remarks: ${d.hr_remarks}`);
  return bits.length ? bits.join(" · ") : null;
}

function AuditTable({ rows }) {
  if (!rows.length) {
    return <p className="type-meta text-ink-muted">{t("probation.auditEmpty")}</p>;
  }
  return (
    <div className="overflow-x-auto max-h-[min(60vh,480px)] overflow-y-auto border border-border rounded-control">
      <table className="w-full min-w-[640px] text-xs">
        <thead className="sticky top-0 bg-surface-sunken z-10">
          <tr className="text-left">
            {["When", "Who", "Action", "Status", "Details"].map((h) => (
              <th key={h} className="erp-dense-header-cell px-2 py-1.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-divider">
          {rows.map((r) => {
            const who = [r.actor_name, r.actor_code].filter(Boolean).join(" · ") || "System";
            const status =
              r.from_status || r.to_status
                ? [r.from_status, r.to_status].filter(Boolean).join(" → ")
                : "—";
            const detail = detailsSummary(r);
            return (
              <tr key={r.id} className="align-top">
                <td className="px-2 py-1.5 type-code-meta whitespace-nowrap">{formatWhen(r.created_at)}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">{who}</td>
                <td className="px-2 py-1.5 font-medium text-ink">
                  {EVENT_LABEL[r.event_type] || r.event_type}
                </td>
                <td className="px-2 py-1.5 text-ink-secondary whitespace-nowrap">{status}</td>
                <td className="px-2 py-1.5 max-w-[280px] break-words text-ink-secondary">
                  {detail || "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function ProbationAuditHistoryModal({ review, onClose }) {
  const [rows, setRows] = useState(undefined);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!review?.id) return undefined;
    let live = true;
    setRows(undefined);
    setError("");
    fetchProbationReviewAuditHistory(review.id)
      .then((data) => {
        if (live) setRows(data);
      })
      .catch((err) => {
        if (live) setError(err.message || t("probation.auditLoadFailed"));
      });
    return () => {
      live = false;
    };
  }, [review?.id]);

  if (!review) return null;

  const titleName = review.employee_name || review.employee_code || "Review";

  return (
    <Modal
      open
      title={`${t("probation.auditHistoryTitle")} · ${titleName}`}
      onClose={onClose}
      widthClass="max-w-4xl"
      footer={
        <div className="flex justify-end">
          <SecondaryButton onClick={onClose}>{t("probation.closeHistory")}</SecondaryButton>
        </div>
      }
    >
      <div className="space-y-3">
        <p className="type-meta text-ink-muted">{t("probation.auditHistoryHint")}</p>
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        {rows === undefined && !error ? <LoadingBlock rows={4} /> : null}
        {rows !== undefined ? <AuditTable rows={rows} /> : null}
      </div>
    </Modal>
  );
}
