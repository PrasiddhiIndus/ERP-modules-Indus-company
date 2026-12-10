import React, { useEffect, useState } from "react";
import { CheckCircle2, Pencil, Printer, Trash2, Undo2 } from "lucide-react";
import { Drawer, InlineAlert, LoadingBlock, PrimaryButton, SecondaryButton, TinySelect, Timeline } from "../../../components/erpUi";
import { STATUSES } from "./constants";
import { fetchEvents } from "./taskAllotmentApi";
import {
  canDecide,
  canEdit,
  canWork,
  fmtDate,
  fmtDateTime,
  isAssignee,
  myAckPending,
  overdueDays,
  performance,
} from "./taskLogic";
import { ApprovalBadge, Avatar, Chip, PerfBadge, PriorityBadge, StatusBadge } from "./ui";

const textareaCls =
  "w-full border border-border rounded-control px-2.5 py-2 text-xs bg-surface text-ink shadow-sm focus:border-accent focus:shadow-focus";

function Field({ label, children }) {
  return (
    <div className="min-w-0">
      <dt className="type-mono-caption text-ink-muted">{label}</dt>
      <dd className="mt-0.5 text-xs text-ink break-words">{children}</dd>
    </div>
  );
}

function Section({ title, right, children }) {
  return (
    <section className="border-t border-divider pt-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h5 className="type-caption text-ink-secondary">{title}</h5>
        {right}
      </div>
      {children}
    </section>
  );
}

export default function TaskDetailDrawer({ task, ctx, employees, enquiries, busy, actions, onClose, onEdit, onPrint }) {
  const [events, setEvents] = useState(null);
  const [eventsError, setEventsError] = useState("");
  const [comment, setComment] = useState("");
  const [decision, setDecision] = useState(null); // null | "approve" | "reject"
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reason, setReason] = useState("");

  const taskId = task?.id;
  const stamp = task?.updatedAt;
  const savedComment = task?.cmt || "";

  useEffect(() => {
    setComment(savedComment);
  }, [taskId, savedComment]);

  useEffect(() => {
    setEvents(null);
    setDecision(null);
    setNote("");
    setConfirmDelete(false);
    setReason("");
  }, [taskId]);

  useEffect(() => {
    if (!taskId) return undefined;
    let live = true;
    setEventsError("");
    fetchEvents(taskId)
      .then((rows) => live && setEvents(rows))
      .catch((err) => live && setEventsError(err.message));
    return () => {
      live = false;
    };
  }, [taskId, stamp]);

  if (!task) return null;

  const work = canWork(task, ctx);
  const edit = canEdit(task, ctx);
  const decide = canDecide(task, ctx, employees);
  const approvedLocked = task.approval === "approved";
  const statusLocked = !work || (approvedLocked && !decide);
  const canDelete = edit && (!approvedLocked || ctx?.is_admin);
  const od = overdueDays(task);
  const enquiry = enquiries.find((e) => e.id === task.enquiryId);

  const submitDecision = async () => {
    const res = await actions.decide(task.id, decision === "approve", note.trim());
    if (res.ok) {
      setDecision(null);
      setNote("");
    }
  };

  return (
    <Drawer open title={`Task · ${task.letterNo}`} onClose={onClose} widthClass="max-w-2xl">
      <div className="space-y-4">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={task.status} />
            <ApprovalBadge approval={task.approval} />
            <PriorityBadge prio={task.prio} />
            {od ? <Chip label={`Overdue ${od}d`} severity="critical" /> : null}
            {isAssignee(task, ctx) ? <Chip label="Assigned to you" severity="info" /> : null}
          </div>
          <h4 className="mt-2 type-card-title text-ink-strong">{task.type}</h4>
          <p className="mt-1 text-xs text-ink-secondary whitespace-pre-wrap">{task.desc}</p>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface-sunken/60 p-2.5">
          {!statusLocked ? (
            <label className="flex items-center gap-2">
              <span className="type-mono-caption text-ink-muted">Status</span>
              <TinySelect
                value={task.status}
                disabled={busy}
                onChange={(e) => actions.setStatus(task.id, e.target.value)}
                className="!h-8 min-w-[150px]"
              >
                {STATUSES.map((s) => <option key={s}>{s}</option>)}
              </TinySelect>
            </label>
          ) : null}
          {myAckPending(task, ctx) ? (
            <PrimaryButton disabled={busy} onClick={() => actions.acknowledge(task.id)}>Acknowledge Letter</PrimaryButton>
          ) : null}
          {task.approval === "pending" && decide ? (
            <>
              <PrimaryButton icon={CheckCircle2} disabled={busy} onClick={() => setDecision("approve")}>Approve</PrimaryButton>
              <SecondaryButton disabled={busy} onClick={() => setDecision("reject")}>
                <Undo2 className="w-3.5 h-3.5" /> Return
              </SecondaryButton>
            </>
          ) : null}
          <div className="ml-auto flex flex-wrap gap-2">
            <SecondaryButton onClick={() => onPrint(task)}>
              <Printer className="w-3.5 h-3.5" /> Letter
            </SecondaryButton>
            {edit && !approvedLocked ? (
              <SecondaryButton disabled={busy} onClick={() => onEdit(task)}>
                <Pencil className="w-3.5 h-3.5" /> Edit
              </SecondaryButton>
            ) : null}
            {canDelete ? (
              <SecondaryButton disabled={busy} onClick={() => setConfirmDelete(true)} className="!text-critical">
                <Trash2 className="w-3.5 h-3.5" /> Delete
              </SecondaryButton>
            ) : null}
          </div>
          {statusLocked && !myAckPending(task, ctx) && !(task.approval === "pending" && decide) ? (
            <p className="basis-full type-meta text-ink-muted">
              {approvedLocked ? "Completed and approved — read only." : "You can view this task. Only assignees, the allotter and Projects managers can update it."}
            </p>
          ) : null}
        </div>

        {decision ? (
          <div className="rounded-card border border-border p-3 space-y-2">
            <p className="text-xs font-medium text-ink-strong">
              {decision === "approve" ? "Approve completion" : "Return to assignee"}
            </p>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={textareaCls}
              maxLength={500}
              placeholder={decision === "approve" ? "Note (optional)" : "Reason (required) — what needs to be done"}
            />
            <div className="flex justify-end gap-2">
              <SecondaryButton onClick={() => setDecision(null)} disabled={busy}>Cancel</SecondaryButton>
              <PrimaryButton onClick={submitDecision} disabled={busy || (decision === "reject" && !note.trim())}>
                {decision === "approve" ? "Confirm Approval" : "Return Task"}
              </PrimaryButton>
            </div>
          </div>
        ) : null}

        {confirmDelete ? (
          <div className="rounded-card border border-critical-border bg-critical-soft p-3 space-y-2">
            <p className="text-xs font-medium text-critical">Delete {task.letterNo}? The task and its letter are removed; the history entry is kept.</p>
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={textareaCls} maxLength={300} placeholder="Reason (optional)" />
            <div className="flex justify-end gap-2">
              <SecondaryButton onClick={() => setConfirmDelete(false)} disabled={busy}>Keep Task</SecondaryButton>
              <PrimaryButton
                disabled={busy}
                onClick={async () => {
                  const res = await actions.remove(task.id, reason.trim());
                  if (res.ok) onClose();
                }}
              >
                Delete Task
              </PrimaryButton>
            </div>
          </div>
        ) : null}

        {task.approval === "rejected" && task.approvalNote ? (
          <InlineAlert tone="warning">
            Returned by {task.decidedByName || "approver"} on {fmtDateTime(task.decidedAt)}: {task.approvalNote}
          </InlineAlert>
        ) : null}
        {task.approval === "approved" ? (
          <InlineAlert tone="success">
            Approved by {task.decidedByName || "approver"} on {fmtDateTime(task.decidedAt)}
            {task.approvalNote ? ` — ${task.approvalNote}` : ""}
          </InlineAlert>
        ) : null}

        <Section title="Details">
          <dl className="grid gap-x-4 gap-y-2.5 grid-cols-2 sm:grid-cols-3">
            <Field label="Client">{task.client}</Field>
            <Field label="Site">{task.site}</Field>
            <Field label="Enquiry">
              {enquiry ? `#${enquiry.serial ?? "—"} · ${enquiry.client || "—"}` : task.enquiryId ? "Linked" : "—"}
            </Field>
            <Field label="Received"><span className="type-code-meta">{fmtDate(task.recv)}</span></Field>
            <Field label="Assigned"><span className="type-code-meta">{fmtDate(task.asg)}</span></Field>
            <Field label="Target"><span className={`type-code-meta ${od ? "text-critical" : ""}`}>{fmtDate(task.tgt)}</span></Field>
            <Field label="Closure"><span className="type-code-meta">{fmtDate(task.closure)}</span></Field>
            <Field label="Performance"><PerfBadge perf={performance(task)} /></Field>
            <Field label="Allotted By">{task.createdByName || "—"}</Field>
          </dl>
        </Section>

        <Section title={`Assigned To (${task.assignees.length})`}>
          <ul className="divide-y divide-divider">
            {task.assignees.map((a) => (
              <li key={a.code} className="flex items-center gap-2.5 py-1.5">
                <Avatar name={a.name} />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-ink-strong font-medium truncate">{a.name}</p>
                  <p className="type-meta text-ink-muted truncate">
                    {a.designation || "—"} · <span className="type-code-meta">{a.code}</span>
                  </p>
                </div>
                {a.acknowledgedAt ? (
                  <span className="type-meta text-success" title={fmtDateTime(a.acknowledgedAt)}>Acknowledged</span>
                ) : edit ? (
                  <button
                    type="button"
                    disabled={busy}
                    className="type-meta text-accent hover:underline disabled:opacity-50"
                    onClick={() => actions.acknowledge(task.id, a.code)}
                  >
                    Record acknowledgement
                  </button>
                ) : (
                  <span className="type-meta text-warning">Pending</span>
                )}
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Comment">
          {work ? (
            <div className="space-y-2">
              <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} className={textareaCls} maxLength={1000} placeholder="Progress update or note" />
              <div className="flex items-center justify-between gap-2">
                <span className="type-meta text-ink-muted">{comment.length}/1000</span>
                <SecondaryButton disabled={busy || comment.trim() === task.cmt} onClick={() => actions.comment(task.id, comment.trim())}>
                  Save Comment
                </SecondaryButton>
              </div>
            </div>
          ) : (
            <p className="text-xs text-ink-secondary">{task.cmt || "No comments yet."}</p>
          )}
        </Section>

        <Section title="History">
          {eventsError ? (
            <InlineAlert tone="error">{eventsError}</InlineAlert>
          ) : events == null ? (
            <LoadingBlock rows={3} />
          ) : events.length ? (
            <Timeline items={events.map((e) => ({ title: e.message, meta: `${e.actor_name || "System"} · ${fmtDateTime(e.created_at)}` }))} />
          ) : (
            <p className="type-meta text-ink-muted">No history yet.</p>
          )}
        </Section>
      </div>
    </Drawer>
  );
}
