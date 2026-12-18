/**
 * Task Register row → delete. Creator and Admin / Super Admin archive the task now.
 * Anyone else sends request_task_allotment_deletion and the task stays until L1 decides.
 */
import React, { useEffect, useState } from "react";
import { InlineAlert, Modal, PrimaryButton, SecondaryButton } from "../../../components/erpUi";
import { fmtDate } from "./taskLogic";
import { StatusBadge } from "./ui";

const textareaCls =
  "w-full border border-border rounded-control px-2.5 py-2 text-xs bg-surface text-ink shadow-sm focus:border-accent focus:shadow-focus";

export default function RequestDeletionModal({ task, busy, direct = false, onSubmit, onClose }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setReason("");
    setError("");
  }, [task?.id]);

  if (!task) return null;

  const submit = async () => {
    const text = reason.trim();
    if (!text) {
      setError("Enter the reason for deleting this task.");
      return;
    }
    const res = await onSubmit(task, text);
    if (res?.ok) onClose();
  };

  return (
    <Modal
      open
      title={direct ? `Delete — ${task.letterNo}` : `Request deletion — ${task.letterNo}`}
      onClose={busy ? () => {} : onClose}
      widthClass="max-w-lg"
      footer={
        <div className="flex justify-end gap-2">
          <SecondaryButton onClick={onClose} disabled={busy}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={submit} disabled={busy}>
            {direct ? "Delete task" : "Send for L1 approval"}
          </PrimaryButton>
        </div>
      }
    >
      <div className="space-y-3">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
          <div>
            <dt className="type-mono-caption text-ink-muted">Client / Site</dt>
            <dd className="text-ink">
              {task.client} · {task.site}
            </dd>
          </div>
          <div>
            <dt className="type-mono-caption text-ink-muted">Status</dt>
            <dd>
              <StatusBadge status={task.status} />
            </dd>
          </div>
          <div>
            <dt className="type-mono-caption text-ink-muted">Assigned to</dt>
            <dd className="text-ink">{task.emps.join(", ") || "—"}</dd>
          </div>
          <div>
            <dt className="type-mono-caption text-ink-muted">Target</dt>
            <dd className="text-ink">{fmtDate(task.tgt)}</dd>
          </div>
        </dl>
        <InlineAlert tone={direct ? "warning" : "info"}>
          {direct
            ? "This deletes the task from the register immediately. The task record and its history stay available."
            : "The task is not deleted now. It stays in the register, locked for edits, until an L1 approves or rejects the request."}
        </InlineAlert>
        <label className="block">
          <span className="type-caption text-ink-secondary">Reason (required)</span>
          <textarea
            className={`${textareaCls} mt-1`}
            rows={3}
            maxLength={1000}
            value={reason}
            autoFocus
            onChange={(e) => {
              setReason(e.target.value);
              if (error) setError("");
            }}
            placeholder="Why should this task be deleted?"
            aria-label="Reason for deletion"
          />
        </label>
        {error ? <p className="type-meta text-critical">{error}</p> : null}
      </div>
    </Modal>
  );
}
