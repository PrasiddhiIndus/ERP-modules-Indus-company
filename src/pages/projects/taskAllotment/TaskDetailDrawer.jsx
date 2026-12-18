import React, { useEffect, useState } from "react";
import { CheckCircle2, FileClock, Pencil, Printer, RotateCcw, Trash2, Undo2, XCircle } from "lucide-react";
import { Drawer, InlineAlert, LoadingBlock, PrimaryButton, SecondaryButton, TinySelect, Timeline } from "../../../components/erpUi";
import { STATUSES } from "./constants";
import { fetchEvents, fetchTaskRequests } from "./taskAllotmentApi";
import {
  canCancelRequest,
  canDecide,
  canDecideRequest,
  canDeleteTaskDirectly,
  canEdit,
  canRequestDeletion,
  canWork,
  fmtDate,
  fmtDateTime,
  isAssignee,
  myAckPending,
  overdueDays,
  performance,
  statusNeedsRequest,
} from "./taskLogic";
import { ApprovalBadge, Avatar, Chip, PerfBadge, PriorityBadge, RequestBadge, Segmented, StatusBadge } from "./ui";

const textareaCls =
  "w-full border border-border rounded-control px-2.5 py-2 text-xs bg-surface text-ink shadow-sm focus:border-accent focus:shadow-focus";

const REQUEST_SEVERITY = { pending: "warning", approved: "success", rejected: "critical", cancelled: "neutral", superseded: "neutral" };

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

export default function TaskDetailDrawer({ task, ctx, employees, enquiries, pendingRequest = null, busy, actions, onClose, onEdit, onPrint }) {
  const [events, setEvents] = useState(null);
  const [requests, setRequests] = useState(undefined);
  const [historyError, setHistoryError] = useState("");
  const [historyTab, setHistoryTab] = useState("requests");
  const [comment, setComment] = useState("");
  const [decision, setDecision] = useState(null); // null | "approve" | "reject"  (completion)
  const [note, setNote] = useState("");
  const [reqForm, setReqForm] = useState(null); // null | { kind: "status" | "deletion", to, reason }
  const [reqDecision, setReqDecision] = useState(null); // null | "approve" | "reject"
  const [reqNote, setReqNote] = useState("");

  const taskId = task?.id;
  const stamp = task?.updatedAt;
  const savedComment = task?.cmt || "";
  const pendingId = pendingRequest?.id || null;

  useEffect(() => {
    setComment(savedComment);
  }, [taskId, savedComment]);

  useEffect(() => {
    setEvents(null);
    setRequests(undefined);
    setHistoryTab("requests");
    setDecision(null);
    setNote("");
    setReqForm(null);
    setReqDecision(null);
    setReqNote("");
  }, [taskId]);

  useEffect(() => {
    if (!taskId) return undefined;
    let live = true;
    setHistoryError("");
    Promise.all([fetchEvents(taskId), fetchTaskRequests(taskId)])
      .then(([ev, rq]) => {
        if (!live) return;
        setEvents(ev);
        setRequests(rq);
      })
      .catch((err) => live && setHistoryError(err.message));
    return () => {
      live = false;
    };
  }, [taskId, stamp, pendingId]);

  if (!task) return null;

  const work = canWork(task, ctx);
  const edit = canEdit(task, ctx);
  const decide = canDecide(task, ctx, employees);
  const approvedLocked = task.approval === "approved";
  const locked = Boolean(pendingRequest);
  const directStatus = work && !statusNeedsRequest(task) && !locked;
  const canRequestStatus = work && statusNeedsRequest(task) && !locked;
  const canRequestDelete = canRequestDeletion(task, ctx, pendingRequest);
  const directDelete = canDeleteTaskDirectly(task, ctx);
  const decideReq = canDecideRequest(pendingRequest, task, ctx);
  const cancelReq = canCancelRequest(pendingRequest, ctx);
  const od = overdueDays(task);
  const enquiry = enquiries.find((e) => e.id === task.enquiryId);

  const submitDecision = async () => {
    const res = await actions.decide(task.id, decision === "approve", note.trim());
    if (res.ok) {
      setDecision(null);
      setNote("");
    }
  };

  const submitRequest = async () => {
    const reason = reqForm.reason.trim();
    const res =
      reqForm.kind === "deletion"
        ? directDelete
          ? await actions.deleteTask(task.id, reason)
          : await actions.requestDeletion(task.id, reason, task.updatedAt)
        : await actions.requestStatus(task.id, reqForm.to, reason, task.updatedAt);
    if (res.ok) setReqForm(null);
  };

  const submitReqDecision = async () => {
    const res = await actions.decideRequest(pendingRequest.id, reqDecision === "approve", reqNote.trim());
    if (res.ok) {
      setReqDecision(null);
      setReqNote("");
      if (reqDecision === "approve" && pendingRequest.kind === "deletion") onClose();
    }
  };

  return (
    <Drawer open title={`Task · ${task.letterNo}`} onClose={onClose} widthClass="max-w-3xl">
      <div className="space-y-4">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={task.status} />
            <ApprovalBadge approval={task.approval} />
            <PriorityBadge prio={task.prio} />
            <RequestBadge request={pendingRequest} />
            {od ? <Chip label={`Overdue ${od}d`} severity="critical" /> : null}
            {isAssignee(task, ctx) ? <Chip label="Assigned to you" severity="info" /> : null}
          </div>
          <h4 className="mt-2 type-card-title text-ink-strong">{task.type}</h4>
          <p className="mt-1 text-xs text-ink-secondary whitespace-pre-wrap">{task.desc}</p>
        </div>

        {/* Pending change request */}
        {pendingRequest ? (
          <div className="rounded-card border border-warning-border bg-warning-soft/60 p-3 space-y-2">
            <div className="flex items-start gap-2">
              <FileClock className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-ink-strong">
                  {pendingRequest.kind === "deletion"
                    ? "Deletion requested — waiting for L1 approval"
                    : `Status change ${pendingRequest.fromStatus} → ${pendingRequest.toStatus} — waiting for L1 approval`}
                </p>
                <p className="type-meta text-ink-secondary mt-0.5">
                  {pendingRequest.requestedByName || "Someone"} · {fmtDateTime(pendingRequest.requestedAt)} · “{pendingRequest.reason}”
                </p>
                <p className="type-meta text-ink-muted mt-0.5">
                  Not effective until approved. The task cannot be edited, re-statused or deleted meanwhile.
                </p>
              </div>
            </div>
            {reqDecision ? (
              <div className="space-y-2">
                <textarea
                  rows={2}
                  value={reqNote}
                  onChange={(e) => setReqNote(e.target.value)}
                  className={textareaCls}
                  maxLength={1000}
                  placeholder={reqDecision === "approve" ? "Note (optional)" : "Reason for rejecting (required)"}
                />
                <div className="flex justify-end gap-2">
                  <SecondaryButton onClick={() => setReqDecision(null)} disabled={busy}>Cancel</SecondaryButton>
                  <PrimaryButton onClick={submitReqDecision} disabled={busy || (reqDecision === "reject" && !reqNote.trim())}>
                    {reqDecision === "approve"
                      ? pendingRequest.kind === "deletion"
                        ? "Approve & Delete"
                        : "Approve Change"
                      : "Reject Request"}
                  </PrimaryButton>
                </div>
              </div>
            ) : decideReq || cancelReq ? (
              <div className="flex flex-wrap justify-end gap-2">
                {cancelReq ? (
                  <SecondaryButton disabled={busy} onClick={() => actions.cancelRequest(pendingRequest.id)}>
                    <RotateCcw className="w-3.5 h-3.5" /> Withdraw
                  </SecondaryButton>
                ) : null}
                {decideReq ? (
                  <>
                    <SecondaryButton disabled={busy} onClick={() => setReqDecision("reject")}>
                      <XCircle className="w-3.5 h-3.5" /> Reject
                    </SecondaryButton>
                    <PrimaryButton icon={CheckCircle2} disabled={busy} onClick={() => setReqDecision("approve")}>
                      Approve
                    </PrimaryButton>
                  </>
                ) : null}
              </div>
            ) : (
              <p className="type-meta text-ink-muted">An L1 approver other than the requester will decide this.</p>
            )}
          </div>
        ) : null}

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface-sunken/60 p-2.5">
          {directStatus ? (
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
          {canRequestStatus ? (
            <SecondaryButton disabled={busy} onClick={() => setReqForm({ kind: "status", to: "Work in Progress", reason: "" })}>
              <Undo2 className="w-3.5 h-3.5" /> Request Status Change
            </SecondaryButton>
          ) : null}
          {myAckPending(task, ctx) ? (
            <PrimaryButton disabled={busy} onClick={() => actions.acknowledge(task.id)}>Acknowledge Letter</PrimaryButton>
          ) : null}
          {task.approval === "pending" && decide && !locked ? (
            <>
              <PrimaryButton icon={CheckCircle2} disabled={busy} onClick={() => setDecision("approve")}>Approve Completion</PrimaryButton>
              <SecondaryButton disabled={busy} onClick={() => setDecision("reject")}>
                <Undo2 className="w-3.5 h-3.5" /> Return
              </SecondaryButton>
            </>
          ) : null}
          <div className="ml-auto flex flex-wrap gap-2">
            <SecondaryButton onClick={() => onPrint(task)}>
              <Printer className="w-3.5 h-3.5" /> Letter
            </SecondaryButton>
            {edit && !approvedLocked && !locked ? (
              <SecondaryButton disabled={busy} onClick={() => onEdit(task)}>
                <Pencil className="w-3.5 h-3.5" /> Edit
              </SecondaryButton>
            ) : null}
            {canRequestDelete ? (
              <SecondaryButton disabled={busy} onClick={() => setReqForm({ kind: "deletion", reason: "" })} className="!text-critical">
                <Trash2 className="w-3.5 h-3.5" /> {directDelete ? "Delete" : "Request Deletion"}
              </SecondaryButton>
            ) : null}
          </div>
          {!work && !edit ? (
            <p className="basis-full type-meta text-ink-muted">
              View only. Assignees and L1-authorised users update tasks; only L1 users allot or edit. You can delete a task you created.
            </p>
          ) : statusNeedsRequest(task) && work && !locked ? (
            <p className="basis-full type-meta text-ink-muted">This task is Completed. Any status change needs L1 approval before it takes effect.</p>
          ) : null}
        </div>

        {reqForm ? (
          <div
            className={`rounded-card border p-3 space-y-2 ${
              reqForm.kind === "deletion" ? "border-critical-border bg-critical-soft" : "border-border"
            }`}
          >
            <p className={`text-xs font-medium ${reqForm.kind === "deletion" ? "text-critical" : "text-ink-strong"}`}>
              {reqForm.kind === "deletion"
                ? directDelete
                  ? `Delete ${task.letterNo} now. It leaves the register; the task record and history stay.`
                  : `Request deletion of ${task.letterNo}. The task stays in the register until an L1 approves; a rejection keeps it as it is.`
                : "Request a status change. The task stays Completed until an L1 approves."}
            </p>
            {reqForm.kind === "status" ? (
              <label className="flex items-center gap-2">
                <span className="type-mono-caption text-ink-muted">Change to</span>
                <TinySelect value={reqForm.to} onChange={(e) => setReqForm((f) => ({ ...f, to: e.target.value }))} className="!h-8 min-w-[160px]">
                  <option>Work in Progress</option>
                  <option>Not Started</option>
                </TinySelect>
              </label>
            ) : null}
            <textarea
              rows={2}
              value={reqForm.reason}
              onChange={(e) => setReqForm((f) => ({ ...f, reason: e.target.value }))}
              className={textareaCls}
              maxLength={1000}
              placeholder="Reason (required)"
            />
            <div className="flex justify-end gap-2">
              <SecondaryButton onClick={() => setReqForm(null)} disabled={busy}>Cancel</SecondaryButton>
              <PrimaryButton onClick={submitRequest} disabled={busy || !reqForm.reason.trim()}>
                {reqForm.kind === "deletion" && directDelete ? "Delete task" : "Send for L1 Approval"}
              </PrimaryButton>
            </div>
          </div>
        ) : null}

        {decision ? (
          <div className="rounded-card border border-border p-3 space-y-2">
            <p className="text-xs font-medium text-ink-strong">{decision === "approve" ? "Approve completion" : "Return to assignee"}</p>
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
            <Field label="Enquiry">{enquiry ? `#${enquiry.serial ?? "—"} · ${enquiry.client || "—"}` : task.enquiryId ? "Linked" : "—"}</Field>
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
                  <p className="type-meta text-ink-muted truncate">{a.designation || "—"}</p>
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

        <Section
          title="History"
          right={
            <Segmented
              options={[
                { value: "requests", label: "Approval Requests", count: Array.isArray(requests) ? requests.length : null },
                { value: "activity", label: "Activity" },
              ]}
              value={historyTab}
              onChange={setHistoryTab}
              ariaLabel="History view"
            />
          }
        >
          {historyError ? (
            <InlineAlert tone="error">{historyError}</InlineAlert>
          ) : events == null ? (
            <LoadingBlock rows={3} />
          ) : historyTab === "requests" ? (
            requests == null ? (
              <p className="type-meta text-ink-muted">Approval requests are available once migration 20261211200000 is applied.</p>
            ) : requests.length ? (
              <ul className="divide-y divide-divider border border-border rounded-control">
                {requests.map((r) => (
                  <li key={r.id} className="px-3 py-2 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Chip label={r.status} severity={REQUEST_SEVERITY[r.status] || "neutral"} />
                      <span className="text-xs font-medium text-ink-strong">
                        {r.kind === "deletion" ? "Deletion" : `Status ${r.fromStatus} → ${r.toStatus}`}
                      </span>
                    </div>
                    <p className="type-meta text-ink-secondary">
                      Requested by {r.requestedByName || "—"} · {fmtDateTime(r.requestedAt)} · “{r.reason}”
                    </p>
                    {r.decidedAt ? (
                      <p className="type-meta text-ink-muted">
                        {r.status === "cancelled" ? "Withdrawn" : "Decided"} by {r.decidedByName || "—"} · {fmtDateTime(r.decidedAt)}
                        {r.decisionNote ? ` · “${r.decisionNote}”` : ""}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="type-meta text-ink-muted">No change requests for this task.</p>
            )
          ) : events.length ? (
            <Timeline items={events.map((e) => ({ title: e.message, meta: `${e.actor_name || "System"} · ${fmtDateTime(e.created_at)}` }))} />
          ) : (
            <p className="type-meta text-ink-muted">No activity yet.</p>
          )}
        </Section>
      </div>
    </Drawer>
  );
}
