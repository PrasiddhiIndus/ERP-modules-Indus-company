/**
 * Projects → Task Allotment.
 *
 * Route: /app/projects/dashboard/task-allotment  (?view=dashboard|register|employees|master, &task=<id>)
 * Sidebar access: the existing `projects.dashboard` page key (no new permission).
 * Data: Supabase schema `projects` (task_allotments, task_allotment_assignees,
 * task_allotment_events + RPCs) — migration 20261209150000_projects_task_allotment.sql.
 * Employees come from Employee Master; clients/sites are suggested from Enquiry Master.
 * Workload Master (managers): which employees Employee Workload shows — migration 20261210100000.
 */
import React, { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Lock, Plus, RefreshCw } from "lucide-react";
import {
  Breadcrumbs,
  EmptyState,
  InlineAlert,
  LoadingBlock,
  PageShell,
  PageTaskHeader,
  PrimaryButton,
  SecondaryButton,
} from "../../../components/erpUi";
import { useTaskAllotment } from "./useTaskAllotment";
import { EMPTY_FILTERS, pendingActions, summarize } from "./taskLogic";
import DashboardView from "./DashboardView";
import RegisterView from "./RegisterView";
import EmployeeView from "./EmployeeView";
import WorkloadMasterView from "./WorkloadMasterView";
import TaskFormModal from "./TaskFormModal";
import TaskDetailDrawer from "./TaskDetailDrawer";
import AllotmentLetterModal from "./AllotmentLetterModal";

const TABS = [
  { key: "dashboard", label: "Dashboard" },
  { key: "register", label: "Task Register" },
  { key: "employees", label: "Employee View" },
  { key: "master", label: "Workload Master", managerOnly: true },
];

export default function TaskAllotmentApp() {
  const [params, setParams] = useSearchParams();
  const requestedView = TABS.some((t) => t.key === params.get("view")) ? params.get("view") : "dashboard";
  const openTaskId = params.get("task") || null;

  const patchParams = useCallback(
    (patch) => {
      const next = new URLSearchParams(params);
      Object.entries(patch).forEach(([k, v]) => (v == null || v === "" ? next.delete(k) : next.set(k, v)));
      setParams(next, { replace: !("view" in patch) });
    },
    [params, setParams]
  );
  const setView = (key) => patchParams({ view: key });
  const openTask = (t) => patchParams({ task: t?.id || null });

  const { ctx, employees, lookups, tasks, workloadMembers, loading, refreshing, error, busy, reload, refreshTasks, actions } = useTaskAllotment();

  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [form, setForm] = useState({ open: false, task: null });
  const [letterTask, setLetterTask] = useState(null);

  const s = useMemo(() => summarize(tasks), [tasks]);
  // Employee Workload shows only the Workload Master list (all Projects employees until it is set up).
  const workloadPeople = workloadMembers ?? employees;
  const tabs = TABS.filter((t) => !t.managerOnly || ctx?.is_manager);
  const view = tabs.some((t) => t.key === requestedView) ? requestedView : "dashboard";
  const attention = useMemo(() => (ctx ? pendingActions(tasks, ctx, employees).length : 0), [tasks, ctx, employees]);
  const detailTask = openTaskId ? tasks.find((t) => t.id === openTaskId) || null : null;

  const drill = (patch) => {
    setFilters({ ...EMPTY_FILTERS, ...patch });
    setPage(1);
    setView("register");
  };

  const submitForm = async (values) => {
    if (form.task) {
      const res = await actions.update(form.task.id, values, form.task.updatedAt);
      if (res.ok) setForm({ open: false, task: null });
      return res;
    }
    const res = await actions.create(values);
    if (res.ok) {
      setForm({ open: false, task: null });
      setFilters(EMPTY_FILTERS);
      setPage(1);
      patchParams({ view: "register", task: res.data });
    }
    return res;
  };

  const header = (
    <>
      <Breadcrumbs items={[{ label: "Projects", path: "/app/projects/dashboard" }, { label: "Task Allotment" }]} />
      <PageTaskHeader
        title="Task Allotment"
        subtitle="Allot work to the Projects team, issue allotment letters, and track progress, approvals and workload."
      >
        {ctx?.can_access ? (
          <SecondaryButton onClick={() => refreshTasks()} disabled={refreshing} title="Reload tasks">
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} /> Refresh
          </SecondaryButton>
        ) : null}
        {ctx?.is_manager ? (
          <PrimaryButton icon={Plus} onClick={() => setForm({ open: true, task: null })}>
            Allot Task
          </PrimaryButton>
        ) : null}
      </PageTaskHeader>
    </>
  );

  if (loading) {
    return (
      <PageShell className="pb-8">
        {header}
        <LoadingBlock rows={6} />
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell className="pb-8">
        {header}
        <InlineAlert tone="error">{error}</InlineAlert>
        <div>
          <SecondaryButton onClick={reload}>
            <RefreshCw className="w-3.5 h-3.5" /> Try again
          </SecondaryButton>
        </div>
      </PageShell>
    );
  }

  if (!ctx?.can_access) {
    return (
      <PageShell className="pb-8">
        {header}
        <EmptyState icon={Lock} title="No access to Task Allotment" message="Ask an administrator for Project Dashboard access in User Management." />
      </PageShell>
    );
  }

  const tabCount = { dashboard: attention || null, register: s.total, employees: null, master: workloadMembers?.length ?? null };

  return (
    <PageShell className="pb-8">
      {header}

      {!ctx.employee_code ? (
        <InlineAlert tone="info">
          Your login is not linked to an Employee Master code, so tasks cannot be matched to you as an assignee.
        </InlineAlert>
      ) : null}

      <div className="flex gap-1 border-b border-divider overflow-x-auto overflow-y-hidden" role="tablist">
        {tabs.map((t) => {
          const on = view === t.key;
          const count = tabCount[t.key];
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setView(t.key)}
              className={`-mb-px whitespace-nowrap px-3.5 py-2 text-xs border-b-2 transition-colors duration-theme ${
                on ? "border-accent text-ink font-semibold" : "border-transparent text-ink-muted hover:text-ink"
              }`}
            >
              {t.label}
              {count != null ? (
                <span
                  className={`ml-1.5 erp-badge inline-flex px-1.5 border ${
                    t.key === "dashboard" ? "bg-warning-soft text-warning border-warning-border" : "bg-surface-sunken text-ink-secondary border-border"
                  }`}
                  title={t.key === "dashboard" ? "Items needing attention" : t.key === "master" ? "Employees shown in workload" : "Total tasks"}
                >
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {view === "dashboard" && (
        <DashboardView
          tasks={tasks}
          ctx={ctx}
          employees={employees}
          workloadPeople={workloadPeople}
          onDrill={drill}
          onOpenTask={openTask}
        />
      )}
      {view === "register" && (
        <RegisterView
          tasks={tasks}
          ctx={ctx}
          employees={employees}
          clients={lookups.clients}
          filters={filters}
          setFilters={setFilters}
          page={page}
          setPage={setPage}
          pageSize={pageSize}
          setPageSize={setPageSize}
          onStatusChange={(t, status) => actions.setStatus(t.id, status)}
          onCommentSave={(id, text) => actions.comment(id, text)}
          onOpenTask={openTask}
        />
      )}
      {view === "employees" && (
        <EmployeeView
          tasks={tasks}
          employees={workloadPeople}
          configured={workloadMembers !== null}
          canConfigure={Boolean(ctx.is_manager)}
          onConfigure={() => setView("master")}
          onOpenEmployee={(code) => drill({ emp: code })}
        />
      )}
      {view === "master" && (
        <WorkloadMasterView
          members={workloadMembers}
          canEdit={Boolean(ctx.is_manager)}
          busy={busy}
          onAdd={actions.addWorkload}
          onRemove={actions.removeWorkload}
        />
      )}

      {detailTask ? (
        <TaskDetailDrawer
          task={detailTask}
          ctx={ctx}
          employees={employees}
          enquiries={lookups.enquiries}
          busy={busy}
          actions={actions}
          onClose={() => openTask(null)}
          onEdit={(t) => setForm({ open: true, task: t })}
          onPrint={setLetterTask}
        />
      ) : null}

      <TaskFormModal
        open={form.open}
        task={form.task}
        employees={employees}
        lookups={lookups}
        busy={busy}
        onClose={() => setForm({ open: false, task: null })}
        onSubmit={submitForm}
      />
      {letterTask ? <AllotmentLetterModal task={letterTask} onClose={() => setLetterTask(null)} /> : null}
    </PageShell>
  );
}
