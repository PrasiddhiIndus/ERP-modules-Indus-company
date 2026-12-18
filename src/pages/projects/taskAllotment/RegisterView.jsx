import React, { useMemo, useState } from "react";
import { ChevronRight, Download, Eye, FileText, History, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import {
  DenseTable,
  EmptyState,
  FilterBar,
  InlineAlert,
  PaginationBar,
  SecondaryButton,
  SectionCard,
  TinyInput,
  TinySelect,
} from "../../../components/erpUi";
import { PRIORITIES, STATUSES, TASK_TYPES } from "./constants";
import {
  EMPTY_FILTERS,
  FLAG_LABEL,
  applyFilters,
  canDeleteTaskDirectly,
  canRequestDeletion,
  canWork,
  fmtDate,
  isAssignee,
  isDueSoon,
  isL1,
  isOverdue,
  overdueDays,
  performance,
  statusNeedsRequest,
  summarize,
} from "./taskLogic";
import { AckSummary, FilterField, PerfBadge, PriorityBadge, RequestBadge, Segmented, StatusCell } from "./ui";
import TaskAuditHistoryModal from "./TaskAuditHistoryModal";
import RequestDeletionModal from "./RequestDeletionModal";

function CommentCell({ task, onSave, disabled }) {
  if (disabled) {
    return task.cmt ? (
      <span className="block max-w-[220px] truncate text-ink-secondary" title={task.cmt}>{task.cmt}</span>
    ) : (
      <span className="text-ink-disabled">—</span>
    );
  }
  return (
    <input
      key={`${task.id}-${task.cmt}`}
      defaultValue={task.cmt}
      maxLength={1000}
      placeholder="Add a comment"
      className="h-7 w-full min-w-[190px] border border-border rounded-control px-2 text-xs bg-surface text-ink focus:border-accent focus:shadow-focus"
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v !== task.cmt) onSave(task.id, v);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = task.cmt;
          e.currentTarget.blur();
        }
      }}
      aria-label={`Comment for ${task.letterNo}`}
    />
  );
}

function toCsv(rows) {
  const head = ["Letter No", "Client", "Site", "Task Type", "Description", "Received", "Assigned To", "Assigned Date", "Target Date", "Priority", "Status", "Approval", "Closure Date", "Performance", "Overdue Days", "Acknowledged", "Comments", "Allotted By"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = rows.map((t) =>
    [t.letterNo, t.client, t.site, t.type, t.desc, t.recv, t.emps.join("; "), t.asg, t.tgt, t.prio, t.status, t.approval === "none" ? "" : t.approval, t.closure, performance(t), overdueDays(t) || "", t.acknowledged ? "Yes" : "No", t.cmt, t.createdByName]
      .map(q)
      .join(",")
  );
  return [head.map(q).join(","), ...lines].join("\n");
}

export default function RegisterView({
  tasks,
  ctx,
  employees,
  clients,
  requestsByTask = new Map(),
  filters,
  setFilters,
  page,
  setPage,
  pageSize,
  setPageSize,
  onStatusChange,
  onCommentSave,
  onOpenTask,
  onRequestDeletion,
  busy = false,
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [auditTask, setAuditTask] = useState(null);
  const [deleteTask, setDeleteTask] = useState(null);
  const list = useMemo(() => applyFilters(tasks, filters, ctx, requestsByTask), [tasks, filters, ctx, requestsByTask]);
  const l1 = isL1(ctx);
  const quickCounts = useMemo(() => {
    const mine = tasks.filter((t) => isAssignee(t, ctx) || (ctx?.user_id && t.createdBy === ctx.user_id)).length;
    return {
      mine,
      overdue: tasks.filter(isOverdue).length,
      "due-soon": tasks.filter((t) => isDueSoon(t)).length,
      approval: tasks.filter((t) => t.approval === "pending").length,
      request: requestsByTask.size,
      unack: tasks.filter((t) => !t.acknowledged && t.status !== "Completed").length,
    };
  }, [tasks, ctx, requestsByTask]);
  const quickOptions = [
    { value: "", label: "All", count: tasks.length },
    ...Object.entries(FLAG_LABEL)
      .filter(([v]) => v !== "mine" || ctx?.employee_code || l1)
      .map(([v, label]) => ({ value: v, label, count: quickCounts[v] })),
  ];
  const s = useMemo(() => summarize(list), [list]);
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  const current = Math.min(page, totalPages);
  const slice = list.slice((current - 1) * pageSize, current * pageSize);

  const set = (k) => (e) => {
    setFilters((f) => ({ ...f, [k]: e.target.value }));
    setPage(1);
  };
  const reset = () => {
    setFilters(EMPTY_FILTERS);
    setPage(1);
  };
  const activeCount = Object.values(filters).filter(Boolean).length;
  const clientOptions = useMemo(() => [...new Set([...clients, ...tasks.map((t) => t.client)])].sort((a, b) => a.localeCompare(b)), [clients, tasks]);

  const exportCsv = () => {
    const blob = new Blob(["﻿" + toCsv(list)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `task-allotment-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const stop = (e) => e.stopPropagation();

  const columns = [
    {
      key: "letterNo",
      label: "Letter No.",
      render: (t) => <span className="type-code-meta text-accent">{t.letterNo}</span>,
    },
    {
      key: "client",
      label: "Client / Site",
      render: (t) => (
        <div className="max-w-[200px]">
          <p className="truncate text-ink-strong" title={t.client}>{t.client}</p>
          <p className="truncate type-meta text-ink-muted" title={t.site}>{t.site}</p>
        </div>
      ),
    },
    {
      key: "task",
      label: "Task",
      cellClassName: "!whitespace-normal",
      render: (t) => (
        <div className="min-w-[220px] max-w-[300px]">
          <p className="truncate font-medium text-ink-strong" title={t.type}>{t.type}</p>
          <p className="line-clamp-1 type-meta text-ink-muted" title={t.desc}>{t.desc}</p>
        </div>
      ),
    },
    {
      key: "emps",
      label: "Assigned To",
      render: (t) => (
        <div className="max-w-[170px]">
          {t.assignees.slice(0, 2).map((a) => (
            <button
              key={a.code}
              type="button"
              className="block max-w-full truncate text-left text-accent hover:underline"
              onClick={(e) => {
                stop(e);
                setFilters({ ...EMPTY_FILTERS, emp: a.code });
                setPage(1);
              }}
              title={`Show ${a.name}'s tasks`}
            >
              {a.name}
            </button>
          ))}
          {t.assignees.length > 2 ? <span className="type-meta text-ink-muted">+{t.assignees.length - 2} more</span> : null}
        </div>
      ),
    },
    {
      key: "dates",
      label: "Assigned → Target",
      render: (t) => (
        <div className="type-code-meta leading-5">
          <p className="text-ink-secondary">{fmtDate(t.asg)}</p>
          <p className={isOverdue(t) ? "text-critical font-medium" : "text-ink"}>{fmtDate(t.tgt)}</p>
        </div>
      ),
    },
    { key: "prio", label: "Priority", render: (t) => <PriorityBadge prio={t.prio} /> },
    {
      key: "status",
      label: "Status",
      render: (t) => {
        const req = requestsByTask.get(t.id);
        const direct = canWork(t, ctx) && !statusNeedsRequest(t) && !req;
        return (
          <div className="flex flex-col items-start gap-1" onClick={stop}>
            {direct ? (
              <TinySelect
                value={t.status}
                onChange={(e) => onStatusChange(t, e.target.value)}
                className="!h-7 !text-[11px] min-w-[132px]"
                aria-label={`Status for ${t.letterNo}`}
              >
                {STATUSES.map((st) => <option key={st}>{st}</option>)}
              </TinySelect>
            ) : null}
            <span className="inline-flex flex-wrap gap-1">
              <StatusCell task={t} />
              <RequestBadge request={req} />
            </span>
            {!direct && !req && canWork(t, ctx) && statusNeedsRequest(t) ? (
              <button type="button" className="type-meta text-accent hover:underline" onClick={() => onOpenTask(t)}>
                Request change…
              </button>
            ) : null}
          </div>
        );
      },
    },
    { key: "closure", label: "Closure", render: (t) => <span className="type-code-meta">{fmtDate(t.closure)}</span> },
    { key: "perf", label: "Performance", render: (t) => <PerfBadge perf={performance(t)} /> },
    {
      key: "od",
      label: "Overdue",
      headerClassName: "text-right",
      cellClassName: "text-right",
      render: (t) => {
        const d = overdueDays(t);
        return d ? <span className="type-num text-critical font-medium">{d}d</span> : <span className="text-ink-disabled">—</span>;
      },
    },
    { key: "ack", label: "Letter", render: (t) => <AckSummary task={t} /> },
    {
      key: "cmt",
      label: "Comments",
      render: (t) => <CommentCell task={t} onSave={onCommentSave} disabled={!canWork(t, ctx)} />,
    },
    {
      key: "actions",
      label: "",
      headerClassName: "w-[6.5rem]",
      cellClassName: "whitespace-nowrap",
      render: (t) => {
        const req = requestsByTask.get(t.id);
        const directDelete = canDeleteTaskDirectly(t, ctx);
        const showDelete = Boolean(onRequestDeletion) && canRequestDeletion(t, ctx, null);
        const deleteOk = showDelete && canRequestDeletion(t, ctx, req);
        const deleteTitle = deleteOk
          ? directDelete
            ? `Delete ${t.letterNo}`
            : `Request deletion of ${t.letterNo} (needs L1 approval)`
          : req?.kind === "deletion"
            ? "Deletion already awaiting L1 approval"
            : "A change request is pending on this task";
        return (
        <span className="inline-flex items-center gap-0.5" onClick={stop}>
          <button
            type="button"
            onClick={() => setAuditTask(t)}
            className="p-1 rounded-control text-ink-muted hover:text-accent hover:bg-accent-soft"
            title={`Audit history for ${t.letterNo}`}
            aria-label={`Audit history for ${t.letterNo}`}
          >
            <History className="w-4 h-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => onOpenTask(t)}
            className="p-1 rounded-control text-ink-muted hover:text-accent hover:bg-accent-soft"
            title={`Open ${t.letterNo}`}
            aria-label={`Open ${t.letterNo}`}
          >
            <ChevronRight className="w-4 h-4" aria-hidden />
          </button>
          {showDelete ? (
            <button
              type="button"
              onClick={() => deleteOk && setDeleteTask(t)}
              disabled={!deleteOk || busy}
              className="p-1 rounded-control text-ink-muted hover:text-critical hover:bg-critical-soft disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-muted disabled:cursor-not-allowed"
              title={deleteTitle}
              aria-label={deleteTitle}
            >
              <Trash2 className="w-4 h-4" aria-hidden />
            </button>
          ) : null}
        </span>
        );
      },
    },
  ];

  return (
    <div className="space-y-3">
      {!l1 ? (
        <InlineAlert tone="info">
          <span className="inline-flex items-center gap-1.5">
            <Eye className="w-3.5 h-3.5" aria-hidden />
            View only. Only L1-authorised users allot and reassign tasks. You can delete a task you created. Assignees can still update status and comments on
            their own tasks; Completed tasks change only with L1 approval.
          </span>
        </InlineAlert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          options={quickOptions}
          value={filters.flag}
          onChange={(v) => {
            setFilters((f) => ({ ...f, flag: v }));
            setPage(1);
          }}
          ariaLabel="Quick views"
        />
      </div>

      <FilterBar>
        <FilterField label="Search" className="flex-1 min-w-[220px]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
            <TinyInput
              type="search"
              value={filters.q}
              onChange={set("q")}
              placeholder="Letter no., client, site, task, employee, comment…"
              className="w-full pl-8"
            />
          </div>
        </FilterField>
        <FilterField label="Status" className="w-[150px]">
          <TinySelect value={filters.status} onChange={set("status")}>
            <option value="">All</option>
            {STATUSES.map((x) => <option key={x}>{x}</option>)}
          </TinySelect>
        </FilterField>
        <FilterField label="Assigned To" className="w-[170px]">
          <TinySelect value={filters.emp} onChange={set("emp")}>
            <option value="">All</option>
            {employees.map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}
          </TinySelect>
        </FilterField>
        <div className="flex items-end gap-2">
          <SecondaryButton onClick={() => setMoreOpen((v) => !v)} aria-expanded={moreOpen}>
            <SlidersHorizontal className="w-3.5 h-3.5" /> More
          </SecondaryButton>
          <SecondaryButton disabled={!activeCount} onClick={reset}>
            Reset{activeCount ? ` (${activeCount})` : ""}
          </SecondaryButton>
        </div>
        {moreOpen ? (
          <div className="basis-full grid gap-3 grid-cols-2 md:grid-cols-5">
            <FilterField label="Priority">
              <TinySelect value={filters.prio} onChange={set("prio")}>
                <option value="">All</option>
                {PRIORITIES.map((x) => <option key={x}>{x}</option>)}
              </TinySelect>
            </FilterField>
            <FilterField label="Task Type">
              <TinySelect value={filters.type} onChange={set("type")}>
                <option value="">All</option>
                {[...new Set([...TASK_TYPES, ...tasks.map((t) => t.type)])].map((x) => <option key={x}>{x}</option>)}
              </TinySelect>
            </FilterField>
            <FilterField label="Client">
              <TinySelect value={filters.client} onChange={set("client")}>
                <option value="">All</option>
                {clientOptions.map((x) => <option key={x}>{x}</option>)}
              </TinySelect>
            </FilterField>
            <FilterField label="Target From">
              <TinyInput type="date" value={filters.from} onChange={set("from")} />
            </FilterField>
            <FilterField label="Target To">
              <TinyInput type="date" value={filters.to} onChange={set("to")} />
            </FilterField>
          </div>
        ) : null}
      </FilterBar>

      <SectionCard
        title={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            Task Register
            <span className="type-meta font-normal text-ink-muted">
              {s.total} shown · {s.open} open · <span className={s.over ? "text-critical" : ""}>{s.over} overdue</span> · {s.pending} awaiting approval
              {requestsByTask.size ? <> · {requestsByTask.size} change request{requestsByTask.size === 1 ? "" : "s"}</> : null}
            </span>
          </span>
        }
        right={
          <SecondaryButton onClick={exportCsv} disabled={!list.length} title="Download the filtered list as CSV">
            <Download className="w-3.5 h-3.5" /> Export CSV
          </SecondaryButton>
        }
      >
        {list.length === 0 ? (
          <EmptyState
            icon={FileText}
            title={tasks.length ? "No tasks match these filters" : "No tasks yet"}
            message={tasks.length ? "Widen the date range or clear a filter." : "Allotted tasks will be listed here."}
            action={tasks.length ? <SecondaryButton onClick={reset}>Clear filters</SecondaryButton> : null}
          />
        ) : (
          <>
            <DenseTable
              columns={columns}
              rows={slice}
              serialOffset={(current - 1) * pageSize}
              stickyHeader
              onRowClick={onOpenTask}
            />
            <PaginationBar
              page={current}
              pageSize={pageSize}
              total={list.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
              pageSizeOptions={[15, 30, 60]}
            />
          </>
        )}
      </SectionCard>

      {auditTask ? <TaskAuditHistoryModal task={auditTask} onClose={() => setAuditTask(null)} /> : null}
      {deleteTask ? (
        <RequestDeletionModal
          task={deleteTask}
          busy={busy}
          direct={canDeleteTaskDirectly(deleteTask, ctx)}
          onSubmit={onRequestDeletion}
          onClose={() => setDeleteTask(null)}
        />
      ) : null}
    </div>
  );
}
