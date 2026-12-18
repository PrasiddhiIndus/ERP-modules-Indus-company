/**
 * Projects → Task Allotment.
 *
 * Route: /app/projects/dashboard/task-allotment  (?view=dashboard|register|employees|master|access, &task=<id>)
 * Sidebar access: `projects.dashboard` (as before) or the Task Allotment page key `projects.task-allotment`.
 * Data: Supabase schema `projects` — migrations 20261209150000 (tasks), 20261210100000 (Workload
 * Master) and 20261211200000 (tab access, L1-only allotment, change approvals, audit trail).
 *
 * Tabs: Dashboard, Task Register and Employee View are each visible per the tab access the
 * Admin sets in the Access tab (enforced in the database too). Pending approvals show as
 * banners above the tabs with a Review list — the same interface as Enquiry approvals.
 * Workload Master needs Master Access (L1, or the
 * User Management key projects.task-allotment.master — migration 20261211210000); Access is
 * for Admin / Super Admin.
 */
import React, { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ClipboardList, LayoutDashboard, Lock, Plus, RefreshCw, ShieldCheck, UserCog, Users } from "lucide-react";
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
import { EMPTY_FILTERS, canAllot, canDeleteTaskDirectly, canManageMaster, isL1, pendingActions, summarize, tabAccess } from "./taskLogic";
import DashboardView from "./DashboardView";
import RegisterView from "./RegisterView";
import EmployeeView from "./EmployeeView";
import WorkloadMasterView from "./WorkloadMasterView";
import AccessView from "./AccessView";
import TaskApprovalRequests from "./TaskApprovalRequests";
import TaskFormModal from "./TaskFormModal";
import TaskDetailDrawer from "./TaskDetailDrawer";
import AllotmentLetterModal from "./AllotmentLetterModal";
import { Chip, TabNav } from "./ui";

const TABS = [
  { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { key: "register", label: "Task Register", icon: ClipboardList },
  { key: "employees", label: "Employee View", icon: Users },
  { key: "master", label: "Workload Master", icon: UserCog, masterOnly: true },
  { key: "access", label: "Access", icon: ShieldCheck, adminOnly: true },
];

export default function TaskAllotmentApp() {
  const [params, setParams] = useSearchParams();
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

  const { ctx, employees, lookups, tasks, requests, workloadMembers, loading, refreshing, error, busy, reload, refreshTasks, actions } =
    useTaskAllotment();

  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [form, setForm] = useState({ open: false, task: null });
  const [letterTask, setLetterTask] = useState(null);

  const access = tabAccess(ctx);
  const l1 = isL1(ctx);
  const allot = canAllot(ctx);
  const master = canManageMaster(ctx);
  const requestsByTask = useMemo(() => new Map(requests.map((r) => [r.taskId, r])), [requests]);
  const s = useMemo(() => summarize(tasks), [tasks]);
  const workloadPeople = workloadMembers ?? employees;
  const attention = useMemo(
    () => (ctx ? pendingActions(tasks, ctx, employees, requestsByTask).length : 0),
    [tasks, ctx, employees, requestsByTask]
  );

  const tabs = TABS.filter((t) => {
    if (t.adminOnly) return Boolean(ctx?.can_manage_access);
    if (t.masterOnly) return master;
    return access[t.key];
  }).map((t) => ({
    ...t,
    count:
      t.key === "dashboard"
        ? attention || null
        : t.key === "register"
          ? s.total
          : t.key === "master"
            ? workloadMembers?.length ?? null
            : null,
    countTone: t.key === "dashboard" ? "warning" : undefined,
    countTitle:
      t.key === "dashboard"
        ? "Items needing attention"
        : t.key === "register"
          ? "Total tasks"
          : t.key === "master"
            ? "Employees in workload"
            : "",
  }));
  const requested = params.get("view");
  const view = tabs.some((t) => t.key === requested) ? requested : tabs[0]?.key || "dashboard";
  const detailTask = openTaskId ? tasks.find((t) => t.id === openTaskId) || null : null;

  // Drilling into the register only when the user can see it; otherwise stay put.
  const drill = (patch) => {
    if (!access.register) return;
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
      <PageTaskHeader title="Task Allotment" subtitle="Allot work to the Projects team, track progress, approvals and workload.">
        {ctx?.can_access ? (
          <span className="hidden sm:inline-flex" title={l1 ? "You can allot tasks and approve changes." : "You can view tasks; assignees update their own."}>
            <Chip label={ctx.is_admin ? "Admin" : l1 ? "L1 Approver" : "View only"} severity={l1 ? "success" : "neutral"} />
          </span>
        ) : null}
        {ctx?.can_access ? (
          <SecondaryButton onClick={() => refreshTasks()} disabled={refreshing} title="Reload tasks">
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} /> Refresh
          </SecondaryButton>
        ) : null}
        {allot ? (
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

  if (!ctx?.can_access || !tabs.length) {
    return (
      <PageShell className="pb-8">
        {header}
        <EmptyState
          icon={Lock}
          title="No access to Task Allotment"
          message="Ask an administrator for Project Dashboard access, and for access to at least one Task Allotment tab."
        />
      </PageShell>
    );
  }

  return (
    <PageShell className="pb-8">
      {header}

      {!ctx.employee_code ? (
        <InlineAlert tone="info">Your login is not linked to an Employee Master record, so tasks cannot be matched to you as an assignee.</InlineAlert>
      ) : null}

      {/* Pending approvals — same banners + Review list as Projects → Enquiry approvals. */}
      <TaskApprovalRequests tasks={tasks} ctx={ctx} employees={employees} requests={requests} actions={actions} busy={busy} />

      <TabNav tabs={tabs} value={view} onChange={setView} />

      {view === "dashboard" && (
        <DashboardView
          tasks={tasks}
          ctx={ctx}
          employees={employees}
          workloadPeople={workloadPeople}
          requestsByTask={requestsByTask}
          canDrill={access.register}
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
          requestsByTask={requestsByTask}
          filters={filters}
          setFilters={setFilters}
          page={page}
          setPage={setPage}
          pageSize={pageSize}
          setPageSize={setPageSize}
          onStatusChange={(t, status) => actions.setStatus(t.id, status)}
          onCommentSave={(id, text) => actions.comment(id, text)}
          onOpenTask={openTask}
          busy={busy}
          onRequestDeletion={(t, reason) =>
            canDeleteTaskDirectly(t, ctx) ? actions.deleteTask(t.id, reason) : actions.requestDeletion(t.id, reason, t.updatedAt)
          }
        />
      )}
      {view === "employees" && (
        <EmployeeView
          tasks={tasks}
          employees={workloadPeople}
          configured={workloadMembers !== null}
          canConfigure={master}
          onConfigure={() => setView("master")}
          canDrill={access.register}
          onOpenEmployee={(code) => drill({ emp: code })}
        />
      )}
      {view === "master" && (
        <WorkloadMasterView members={workloadMembers} canEdit={master} busy={busy} onAdd={actions.addWorkload} onRemove={actions.removeWorkload} />
      )}
      {view === "access" && <AccessView />}

      {detailTask ? (
        <TaskDetailDrawer
          task={detailTask}
          ctx={ctx}
          employees={employees}
          enquiries={lookups.enquiries}
          pendingRequest={requestsByTask.get(detailTask.id) || null}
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
