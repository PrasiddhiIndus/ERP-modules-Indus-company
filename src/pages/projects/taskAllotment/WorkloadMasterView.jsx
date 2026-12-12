/**
 * Task Allotment → Workload Master.
 * Chooses which Employee Master employees appear in Employee Workload (dashboard chart and
 * Employee View). Display list only: tasks, assignees and history are never changed, and
 * who can be assigned to a task is unchanged.
 * It is also the only source of people who can be assigned in Task Register (migration 20261211200000).
 * Users with Master Access edit (L1, or the User Management key projects.task-allotment.master);
 * everyone else does not see this tab. Employee codes are never displayed.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Trash2, UserPlus } from "lucide-react";
import {
  DenseTable,
  EmptyState,
  InlineAlert,
  LoadingBlock,
  Modal,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  TinyInput,
} from "../../../components/erpUi";
import { searchMasterEmployees } from "./taskAllotmentApi";
import { fmtDateTime } from "./taskLogic";
import { Avatar, Chip } from "./ui";

const norm = (s) => String(s || "").trim().toLowerCase();
const isInactive = (status) => status && norm(status) !== "active";

function PersonCell({ r }) {
  return (
    <span className="flex items-center gap-2 min-w-0">
      <Avatar name={r.name} />
      <span className="min-w-0">
        <span className="block text-xs text-ink-strong font-medium truncate">{r.name}</span>
        <span className="block type-meta text-ink-muted truncate">{r.designation || "—"}</span>
      </span>
    </span>
  );
}

function StatusCell({ r }) {
  if (!r.inMaster) return <Chip label="Not in Employee Master" severity="critical" />;
  if (isInactive(r.status)) return <Chip label={r.status} severity="warning" />;
  return <Chip label="Active" severity="success" />;
}

function AddEmployeesModal({ open, busy, onClose, onAdd }) {
  const [q, setQ] = useState("");
  const [inactive, setInactive] = useState(false);
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState(() => new Map());
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return undefined;
    const id = ++seq.current;
    const timer = setTimeout(async () => {
      setErr("");
      try {
        const res = await searchMasterEmployees(q.trim(), inactive);
        if (id === seq.current) setRows(res);
      } catch (e) {
        if (id === seq.current) {
          setRows([]);
          setErr(e.message);
        }
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [open, q, inactive]);

  useEffect(() => {
    if (!open) {
      setQ("");
      setInactive(false);
      setRows(null);
      setErr("");
      setPicked(new Map());
    }
  }, [open]);

  const toggle = (r) =>
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(r.code)) next.delete(r.code);
      else next.set(r.code, r);
      return next;
    });

  const submit = async () => {
    const res = await onAdd([...picked.keys()]);
    if (res?.ok) onClose();
    else if (res?.error) setErr(res.error);
  };

  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Add Employees to Workload"
      widthClass="max-w-2xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <span className="type-meta text-ink-muted">{picked.size ? `${picked.size} selected` : "Select employees to show"}</span>
          <div className="flex gap-2">
            <SecondaryButton onClick={onClose} disabled={busy}>Cancel</SecondaryButton>
            <PrimaryButton icon={Plus} onClick={submit} disabled={busy || !picked.size}>
              {busy ? "Adding…" : `Add${picked.size ? ` ${picked.size}` : ""}`}
            </PrimaryButton>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
            <TinyInput
              type="search"
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search Projects employees by name or designation"
              className="w-full pl-8"
            />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-ink-secondary cursor-pointer select-none">
            <input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} className="accent-[var(--accent)]" />
            Include inactive
          </label>
        </div>

        {err ? <InlineAlert tone="error">{err}</InlineAlert> : null}

        {rows === null ? (
          <LoadingBlock rows={4} />
        ) : rows.length ? (
          <ul className="border border-border rounded-control divide-y divide-divider max-h-[46vh] overflow-y-auto">
            {rows.map((r) => {
              const on = picked.has(r.code);
              return (
                <li key={r.code}>
                  <label
                    className={`flex items-center gap-3 px-3 py-2 ${
                      r.isMember ? "opacity-60 cursor-default" : "cursor-pointer hover:bg-surface-sunken"
                    } ${on ? "bg-accent-soft" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={on || r.isMember}
                      disabled={r.isMember}
                      onChange={() => toggle(r)}
                      className="accent-[var(--accent)]"
                      aria-label={`Select ${r.name}`}
                    />
                    <span className="flex-1 min-w-0">
                      <PersonCell r={r} />
                    </span>
                    <span className="type-meta text-ink-muted hidden sm:block w-28 truncate text-right">{r.department || "—"}</span>
                    {r.isMember ? (
                      <Chip label="Already shown" severity="neutral" />
                    ) : isInactive(r.status) ? (
                      <Chip label={r.status} severity="warning" />
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            title="No matching employees"
            message="Only Projects-department employees from Employee Master are listed. Try another name, or include inactive."
          />
        )}
        <p className="type-meta text-ink-muted">
          Showing up to 100 Projects-department matches from Employee Master. People added here appear in Employee Workload and can
          be assigned tasks. Employee Master is not changed.
        </p>
      </div>
    </Modal>
  );
}

export default function WorkloadMasterView({ members, canEdit, busy, onAdd, onRemove }) {
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState(null);

  const rows = useMemo(() => {
    const list = members || [];
    const s = norm(q);
    return s ? list.filter((r) => norm(`${r.name} ${r.designation} ${r.department}`).includes(s)) : list;
  }, [members, q]);

  if (members === null) {
    return (
      <InlineAlert tone="warning">
        The Workload Master is not set up in the database yet (migration 20261210100000_projects_task_allotment_workload_master.sql).
        Until it is, Employee Workload shows all active Projects-department employees.
      </InlineAlert>
    );
  }

  const flagged = members.filter((m) => !m.inMaster || isInactive(m.status)).length;

  const columns = [
    { key: "name", label: "Employee", render: (r) => <PersonCell r={r} /> },
    { key: "department", label: "Department", render: (r) => r.department || <span className="text-ink-disabled">—</span> },
    { key: "status", label: "Master Status", render: (r) => <StatusCell r={r} /> },
    {
      key: "added",
      label: "Added",
      render: (r) => (
        <span className="block min-w-0">
          <span className="block text-xs truncate">{r.addedByName || "—"}</span>
          <span className="block type-meta text-ink-muted">{r.addedAt ? fmtDateTime(r.addedAt) : ""}</span>
        </span>
      ),
    },
    ...(canEdit
      ? [
          {
            key: "act",
            label: "",
            headerClassName: "w-10",
            cellClassName: "text-right",
            render: (r) => (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirm(r)}
                className="p-1.5 rounded-control text-ink-muted hover:text-critical hover:bg-critical-soft disabled:opacity-50"
                title={`Remove ${r.name} from Employee Workload`}
                aria-label={`Remove ${r.name}`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <SectionCard
        title={`Workload Master (${members.length})`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[200px]">
              <TinyInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find employee" className="w-full" />
            </div>
            {canEdit ? (
              <PrimaryButton icon={UserPlus} onClick={() => setAdding(true)} disabled={busy}>
                Add Employees
              </PrimaryButton>
            ) : null}
          </div>
        }
      >
        <p className="type-meta text-ink-muted mb-3">
          Employees listed here are the only ones shown in Employee Workload and the only ones who can be assigned new tasks.
          Removing someone does not touch their existing tasks, letters, approvals or history; they stay on tasks they already hold.
        </p>
        {flagged ? (
          <div className="mb-3">
            <InlineAlert tone="warning">
              {flagged} employee{flagged === 1 ? " is" : "s are"} inactive or missing from Employee Master. They cannot be assigned new
              tasks; remove them if they should no longer appear in Employee Workload.
            </InlineAlert>
          </div>
        ) : null}
        {rows.length ? (
          <DenseTable columns={columns} rows={rows} rowKey="code" stickyHeader />
        ) : (
          <EmptyState
            title={members.length ? "No employees match" : "No employees selected"}
            message={members.length ? "Try another name." : "Nobody can be assigned tasks until employees are added here."}
          />
        )}
      </SectionCard>

      <AddEmployeesModal open={adding} busy={busy} onClose={() => setAdding(false)} onAdd={onAdd} />

      <Modal
        open={Boolean(confirm)}
        onClose={busy ? () => {} : () => setConfirm(null)}
        title="Remove from Workload Master"
        footer={
          <div className="flex justify-end gap-2 w-full">
            <SecondaryButton onClick={() => setConfirm(null)} disabled={busy}>Cancel</SecondaryButton>
            <PrimaryButton
              icon={Trash2}
              disabled={busy}
              onClick={async () => {
                const res = await onRemove(confirm.code, confirm.name);
                if (res?.ok) setConfirm(null);
              }}
            >
              Remove
            </PrimaryButton>
          </div>
        }
      >
        {confirm ? (
          <p className="text-xs text-ink-secondary">
            Remove <span className="font-medium text-ink-strong">{confirm.name}</span> from the Workload Master? They will no longer
            appear in Employee Workload or be offered for new tasks. Existing tasks and history are not changed, and you can add them
            back at any time.
          </p>
        ) : null}
      </Modal>
    </>
  );
}
