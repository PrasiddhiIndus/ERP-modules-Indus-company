/**
 * Task Allotment approvals — same interface as Projects → Enquiry approvals
 * (EnquiryEditRequests / EnquiryDeletionRequests): a banner per request type above the page,
 * "Review" opens a modal list with Reject / Approve, decisions confirmed via the ERP dialog.
 *
 *   amber banner — status requests: change of a Completed task's status, and completion approvals
 *   rose banner  — deletion requests (approval archives the task; it is never hard-deleted)
 *
 * Decisions use the existing workflows only (decide_task_allotment_request /
 * decide_task_allotment_completion); the database re-checks L1, locks and writes the audit trail.
 */
import React, { useState } from 'react';
import { Check, History, Loader2, Trash2, X } from 'lucide-react';
import { Modal } from '../../../components/erpUi';
import { formatDateDdMmYyyy } from '../../../utils/dateDisplay';
import { confirmDialog, promptDialog } from '../../../lib/dialog';
import { approvalQueue } from './taskLogic';

/** Same change row as the Enquiry edit requests ("Field : old → new"). */
function ChangeList({ changes }) {
  if (!changes.length) return null;
  return (
    <ul className="mt-2 space-y-1.5">
      {changes.map((c) => (
        <li key={c.label} className="rounded-md border border-amber-100 bg-white px-2 py-1.5 text-xs text-gray-700">
          <span className="font-semibold text-gray-900">{c.label}</span>
          <span className="mx-1 text-gray-400">:</span>
          <span className="text-rose-700 line-through">{c.oldValue || '—'}</span>
          <span className="mx-1 text-gray-400">→</span>
          <span className="text-emerald-700">{c.newValue || '—'}</span>
        </li>
      ))}
    </ul>
  );
}

/** One queue item → what the Enquiry lists show (title, requester, note, changes). */
export function describeApproval(item) {
  const { task, request } = item;
  if (item.type === 'completion') {
    return {
      id: `c:${task.id}`,
      requestedBy: task.updatedByName || task.emps.join(', '),
      requestedAt: task.updatedAt,
      note: task.cmt,
      changes: [
        { label: 'Completion', oldValue: 'Awaiting approval', newValue: 'Approved' },
        ...(task.closure ? [{ label: 'Closure Date', oldValue: '', newValue: formatDateDdMmYyyy(task.closure) }] : []),
      ],
    };
  }
  return {
    id: `r:${request.id}`,
    requestedBy: request.requestedByName,
    requestedAt: request.requestedAt,
    note: request.reason,
    changes:
      request.kind === 'status_change'
        ? [{ label: 'Status', oldValue: request.fromStatus || task.status, newValue: request.toStatus }]
        : [],
  };
}

function TaskLine({ task }) {
  return (
    <p className="text-xs text-gray-600">
      {task.site} · {task.type} · Assigned to {task.emps.join(', ') || '—'} · Target {formatDateDdMmYyyy(task.tgt)}
    </p>
  );
}

/** Reject needs a reason in Task Allotment (database rule); null when cancelled. */
async function askRejectReason(title, message) {
  for (;;) {
    const reason = await promptDialog({
      title,
      message,
      label: 'Reason for rejecting (required)',
      multiline: true,
      confirmLabel: 'Reject',
    });
    if (reason == null) return null;
    if (reason.trim()) return reason.trim();
    message = 'A reason is required to reject.';
  }
}

function useDecide(items, decideOne, setOpen) {
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const run = async (item, approve, note) => {
    const d = describeApproval(item);
    setBusyId(d.id);
    setError('');
    try {
      const res = await decideOne(item, approve, note);
      if (!res?.ok) {
        setError(res?.error || 'Could not save your decision. Please try again.');
        return;
      }
      if (items.length === 1) setOpen(false);
    } finally {
      setBusyId(null);
    }
  };
  return { busyId, error, run };
}

function decideItem(actions) {
  return (item, approve, note) =>
    item.type === 'completion'
      ? actions.decide(item.task.id, approve, note)
      : actions.decideRequest(item.request.id, approve, note);
}

/** L1 view: pending status requests (status change of a Completed task, completion approval). */
export function TaskStatusRequests({ items, actions, busy = false }) {
  const [open, setOpen] = useState(false);
  const { busyId, error, run } = useDecide(items, decideItem(actions), setOpen);

  if (!items.length) return null;

  const decide = async (item, approve) => {
    const isCompletion = item.type === 'completion';
    const to = isCompletion ? 'Completed' : item.request.toStatus;
    if (approve) {
      if (!(await confirmDialog({
          title: isCompletion ? 'Approve completion' : 'Apply status change',
          message: isCompletion
            ? `Approve completion of task ${item.task.letterNo}?`
            : `Change task ${item.task.letterNo} from ${item.request.fromStatus || item.task.status} to ${to}? The status changes only on approval.`,
          confirmLabel: isCompletion ? 'Approve' : 'Apply change',
          tone: 'primary',
        }))) return;
      await run(item, true, '');
      return;
    }
    const reason = await askRejectReason(
      isCompletion ? 'Return task to assignee' : 'Reject status request',
      isCompletion
        ? `Return task ${item.task.letterNo} to the assignee? It goes back to Work in Progress.`
        : `Reject this request? Task ${item.task.letterNo} stays ${item.task.status}.`
    );
    if (reason == null) return;
    await run(item, false, reason);
  };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950">
        <span className="inline-flex items-center gap-2">
          <History className="h-4 w-4" />
          {items.length} task status request{items.length === 1 ? '' : 's'} waiting for your L1 approval
        </span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
        >
          Review
        </button>
      </div>

      <Modal open={open} title="Task status requests (L1)" onClose={() => setOpen(false)} widthClass="max-w-2xl">
        {error && (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>
        )}
        <ul className="divide-y divide-gray-100">
          {items.map((item) => {
            const d = describeApproval(item);
            return (
              <li key={d.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-gray-900">
                      {item.task.letterNo} · {item.task.client || 'No client name'}
                    </p>
                    <TaskLine task={item.task} />
                    <p className="text-xs text-gray-600">
                      {item.type === 'completion' ? 'Completion submitted' : 'Requested'} by {d.requestedBy || 'a user'} on{' '}
                      {formatDateDdMmYyyy(d.requestedAt)}
                    </p>
                    {d.note && <p className="mt-1 text-xs text-gray-700">Note: {d.note}</p>}
                    <ChangeList changes={d.changes} />
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      disabled={busyId != null || busy}
                      onClick={() => decide(item, false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                    <button
                      type="button"
                      disabled={busyId != null || busy}
                      onClick={() => decide(item, true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      {busyId === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      Approve
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </Modal>
    </>
  );
}

/** L1 view: pending task deletion requests with Approve / Reject. */
export function TaskDeletionRequests({ items, actions, busy = false }) {
  const [open, setOpen] = useState(false);
  const { busyId, error, run } = useDecide(items, decideItem(actions), setOpen);

  if (!items.length) return null;

  const decide = async (item, approve) => {
    if (approve) {
      if (!(await confirmDialog({
          title: 'Delete task',
          message: `Delete task ${item.task.letterNo}? It is removed from the register and kept in the audit history.`,
          confirmLabel: 'Delete',
          tone: 'danger',
        }))) return;
      await run(item, true, '');
      return;
    }
    const reason = await askRejectReason('Reject deletion request', 'Reject this request? The task will stay.');
    if (reason == null) return;
    await run(item, false, reason);
  };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-900">
        <span className="inline-flex items-center gap-2">
          <Trash2 className="h-4 w-4" />
          {items.length} task deletion request{items.length === 1 ? '' : 's'} waiting for your approval
        </span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
        >
          Review
        </button>
      </div>

      <Modal open={open} title="Task deletion requests" onClose={() => setOpen(false)} widthClass="max-w-2xl">
        {error && (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>
        )}
        <ul className="divide-y divide-gray-100">
          {items.map((item) => {
            const d = describeApproval(item);
            return (
              <li key={d.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-gray-900">
                    {item.task.letterNo} · {item.task.client || 'No client name'}
                  </p>
                  <TaskLine task={item.task} />
                  <p className="text-xs text-gray-600">
                    Requested by {d.requestedBy || 'a user'} on {formatDateDdMmYyyy(d.requestedAt)}
                  </p>
                  {d.note && <p className="mt-1 text-xs text-gray-700">Reason: {d.note}</p>}
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    disabled={busyId != null || busy}
                    onClick={() => decide(item, false)}
                    className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" /> Reject
                  </button>
                  <button
                    type="button"
                    disabled={busyId != null || busy}
                    onClick={() => decide(item, true)}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {busyId === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    Approve &amp; delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </Modal>
    </>
  );
}

/** Both banners, split from the shared approval queue (the same L1 rules as before). */
export default function TaskApprovalRequests({ tasks, ctx, employees, requests, actions, busy = false }) {
  const { toDecide } = approvalQueue(tasks, ctx, employees, requests);
  const deletions = toDecide.filter((i) => i.type === 'request' && i.request.kind === 'deletion');
  const statuses = toDecide.filter((i) => !(i.type === 'request' && i.request.kind === 'deletion'));
  return (
    <>
      <TaskStatusRequests items={statuses} actions={actions} busy={busy} />
      <TaskDeletionRequests items={deletions} actions={actions} busy={busy} />
    </>
  );
}
