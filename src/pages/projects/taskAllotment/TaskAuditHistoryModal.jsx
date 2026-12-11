/**
 * Field-level audit history for one Task Allotment task.
 * Opened from the Task Register row History action (not a History sub-tab).
 */
import React, { useEffect, useState } from "react";
import { InlineAlert, LoadingBlock, Modal, SecondaryButton } from "../../../components/erpUi";
import { fetchAudit } from "./taskAllotmentApi";
import { fmtDate, fmtDateTime } from "./taskLogic";
import { Chip } from "./ui";

const FIELD_LABEL = {
  client_name: "Client",
  site_location: "Site",
  task_type: "Task type",
  description: "Description",
  priority: "Priority",
  received_date: "Received date",
  assigned_date: "Assigned date",
  target_date: "Target date",
  enquiry_id: "Linked enquiry",
  status: "Status",
  closure_date: "Closure date",
  approval_status: "Approval",
  approval_note: "Approval note",
  latest_comment: "Comment",
  assignees: "Assigned to",
  acknowledged_at: "Letter acknowledged",
  deletion: "Deletion",
  deleted_at: "Deleted",
};

const ACTION_LABEL = {
  created: "Created",
  updated: "Changed",
  assignee_added: "Assignee added",
  assignee_removed: "Assignee removed",
  acknowledged: "Acknowledged",
  request_submitted: "Request submitted",
  request_approved: "Request approved",
  request_rejected: "Request rejected",
  request_cancelled: "Request withdrawn",
  request_superseded: "Request superseded",
  deleted: "Deleted (archived)",
};

const ACTION_SEVERITY = {
  created: "info",
  request_submitted: "warning",
  request_approved: "success",
  request_rejected: "critical",
  deleted: "critical",
};

const isDateField = (f) => /_date$/.test(f || "");

function showValue(field, v) {
  if (v == null || v === "") return <span className="text-ink-disabled">—</span>;
  if (field === "enquiry_id") return "Linked";
  if (isDateField(field)) return fmtDate(v);
  return v;
}

function AuditTable({ rows }) {
  if (rows === null) {
    return (
      <p className="type-meta text-ink-muted">
        The audit trail is available once migration 20261211200000 is applied.
      </p>
    );
  }
  if (!rows.length) return <p className="type-meta text-ink-muted">No audit entries yet.</p>;
  return (
    <div className="overflow-x-auto max-h-[min(60vh,480px)] overflow-y-auto border border-border rounded-control">
      <table className="w-full min-w-[640px] text-xs">
        <thead className="sticky top-0 bg-surface-sunken z-10">
          <tr className="text-left">
            {["When", "Who", "Action", "Field", "Previous", "Updated"].map((h) => (
              <th key={h} className="erp-dense-header-cell px-2 py-1.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-divider">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="px-2 py-1.5 type-code-meta whitespace-nowrap">{fmtDateTime(r.created_at)}</td>
              <td className="px-2 py-1.5 whitespace-nowrap">{r.actor_name || "System"}</td>
              <td className="px-2 py-1.5">
                <Chip label={ACTION_LABEL[r.action] || r.action} severity={ACTION_SEVERITY[r.action] || "neutral"} />
                {r.note ? <p className="type-meta text-ink-muted mt-0.5 max-w-[220px] break-words">“{r.note}”</p> : null}
              </td>
              <td className="px-2 py-1.5 text-ink-secondary">{FIELD_LABEL[r.field] || r.field || "—"}</td>
              <td className="px-2 py-1.5 max-w-[180px] break-words text-ink-secondary">{showValue(r.field, r.old_value)}</td>
              <td className="px-2 py-1.5 max-w-[180px] break-words">{showValue(r.field, r.new_value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function TaskAuditHistoryModal({ task, onClose }) {
  const [rows, setRows] = useState(undefined);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!task?.id) return undefined;
    let live = true;
    setRows(undefined);
    setError("");
    fetchAudit(task.id)
      .then((data) => {
        if (live) setRows(data);
      })
      .catch((err) => {
        if (live) setError(err.message || "Could not load audit history.");
      });
    return () => {
      live = false;
    };
  }, [task?.id]);

  if (!task) return null;

  return (
    <Modal
      open
      title={`Audit history · ${task.letterNo || "Task"}`}
      onClose={onClose}
      widthClass="max-w-4xl"
      footer={
        <div className="flex justify-end">
          <SecondaryButton onClick={onClose}>Close</SecondaryButton>
        </div>
      }
    >
      <div className="space-y-3">
        <p className="type-meta text-ink-muted">
          Who changed what on this task, with previous and updated values. Newest first.
        </p>
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        {rows === undefined && !error ? <LoadingBlock rows={4} /> : null}
        {rows !== undefined ? <AuditTable rows={rows} /> : null}
      </div>
    </Modal>
  );
}
