import React, { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  FileClock,
  Gauge,
  Hourglass,
  Inbox,
  MailWarning,
  PlayCircle,
} from "lucide-react";
import { EmptyState, SectionCard } from "../../../components/erpUi";
import { CHART_SERIES, UI_TOKENS } from "../../../theme/tokens";
import { employeeWorkload, fmtDate, isAssignee, isOverdue, pendingActions, summarize } from "./taskLogic";
import { MetricCard, PriorityBadge, RequestBadge, Segmented, StatusCell } from "./ui";

const KIND = {
  request: { icon: FileClock, tone: "text-critical" },
  approval: { icon: BadgeCheck, tone: "text-info" },
  ack: { icon: MailWarning, tone: "text-warning" },
  overdue: { icon: AlertTriangle, tone: "text-critical" },
  due: { icon: CalendarClock, tone: "text-warning" },
};

const ATTENTION_FILTERS = [
  { value: "", label: "All" },
  { value: "approve", label: "Approvals" },
  { value: "late", label: "Overdue / due" },
  { value: "ack", label: "Letters" },
];
const matchesAttention = (kind, f) =>
  !f || (f === "approve" && (kind === "approval" || kind === "request")) || (f === "late" && (kind === "overdue" || kind === "due")) || (f === "ack" && kind === "ack");

const axisTick = { fill: UI_TOKENS.textMuted, fontSize: 11 };
const tooltipStyle = {
  background: UI_TOKENS.surface,
  border: `1px solid ${UI_TOKENS.border}`,
  borderRadius: 8,
  fontSize: 12,
  color: UI_TOKENS.text,
};

function TaskLine({ task, right, onOpen }) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(task)}
        className="w-full flex items-start gap-3 py-2 px-1.5 text-left rounded-control hover:bg-row-hover transition-colors duration-theme"
      >
        <div className="min-w-0 flex-1">
          <p className="type-table-cell text-ink-strong truncate">{task.type} · {task.client}</p>
          <p className="type-meta text-ink-muted truncate">
            <span className="type-code-meta">{task.letterNo}</span> · {task.emps.join(", ")}
          </p>
        </div>
        <div className="shrink-0 text-right">{right}</div>
      </button>
    </li>
  );
}

/** One horizontal bar split by status, with a legend that doubles as drill-down links. */
function StatusSplit({ s, onDrill, canDrill }) {
  const parts = [
    { label: "Not Started", n: s.ns, color: UI_TOKENS.neutralState, patch: { status: "Not Started" } },
    { label: "Work in Progress", n: s.wip, color: UI_TOKENS.warning, patch: { status: "Work in Progress" } },
    { label: "Completed", n: s.done, color: UI_TOKENS.success, patch: { status: "Completed" } },
  ];
  return (
    <div className="space-y-3">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-sunken" role="img" aria-label="Tasks by status">
        {parts.map((p) =>
          p.n ? <div key={p.label} style={{ width: `${(p.n / Math.max(1, s.total)) * 100}%`, background: p.color }} title={`${p.label}: ${p.n}`} /> : null
        )}
      </div>
      <ul className="grid gap-1.5">
        {parts.map((p) => (
          <li key={p.label}>
            <button
              type="button"
              disabled={!canDrill}
              onClick={() => onDrill(p.patch)}
              className="w-full flex items-center gap-2 rounded-control border border-border/70 px-2.5 py-1.5 text-left hover:border-accent-border disabled:cursor-default disabled:hover:border-border/70"
            >
              <span className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: p.color }} aria-hidden />
              <span className="type-meta text-ink-secondary flex-1 truncate">{p.label}</span>
              <span className="type-num text-ink-strong">{p.n}</span>
              <span className="type-meta text-ink-muted w-9 text-right">{s.total ? Math.round((p.n / s.total) * 100) : 0}%</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function DashboardView({ tasks, ctx, employees, workloadPeople = employees, requestsByTask = new Map(), canDrill = true, onDrill, onOpenTask }) {
  const [attnFilter, setAttnFilter] = useState("");
  const s = useMemo(() => summarize(tasks), [tasks]);
  const actions = useMemo(() => pendingActions(tasks, ctx, employees, requestsByTask), [tasks, ctx, employees, requestsByTask]);
  const shownActions = actions.filter((a) => matchesAttention(a.kind, attnFilter));
  const workload = useMemo(
    () => employeeWorkload(tasks, workloadPeople).filter((w) => w.total > 0).slice(0, 10),
    [tasks, workloadPeople]
  );
  const mine = useMemo(
    () =>
      tasks
        .filter((t) => isAssignee(t, ctx) && t.status !== "Completed")
        .sort((a, b) => a.tgt.localeCompare(b.tgt))
        .slice(0, 6),
    [tasks, ctx]
  );

  const typeData = useMemo(() => {
    const m = new Map();
    tasks.forEach((t) => {
      const r = m.get(t.type) || { type: t.type, open: 0, done: 0 };
      if (t.status === "Completed") r.done += 1;
      else r.open += 1;
      m.set(t.type, r);
    });
    return [...m.values()].sort((a, b) => b.open + b.done - (a.open + a.done)).slice(0, 8);
  }, [tasks]);

  const workloadData = workload.map((w) => ({
    name: w.name.split(" ")[0],
    full: w.name,
    "Not Started": w.ns,
    "In Progress": w.wip,
    Completed: w.done,
  }));

  const recent = useMemo(() => tasks.slice(0, 6), [tasks]);
  const drill = canDrill ? onDrill : undefined;

  if (!tasks.length) {
    return (
      <SectionCard title="No tasks yet">
        <EmptyState
          icon={Inbox}
          title="Nothing has been allotted"
          message={ctx?.is_l1 || ctx?.is_manager ? "Use Allot Task to issue the first allotment letter." : "Tasks allotted to the Projects team will appear here."}
        />
      </SectionCard>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-2.5 grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
        <MetricCard icon={ClipboardList} label="Total Tasks" value={s.total} sub={`${s.open} open`} onClick={drill && (() => drill({}))} />
        <MetricCard icon={Hourglass} label="Not Started" value={s.ns} bar={s.total ? (s.ns / s.total) * 100 : 0} barColor={UI_TOKENS.neutralState} onClick={drill && (() => drill({ status: "Not Started" }))} />
        <MetricCard icon={PlayCircle} label="In Progress" value={s.wip} bar={s.total ? (s.wip / s.total) * 100 : 0} barColor={UI_TOKENS.warning} onClick={drill && (() => drill({ status: "Work in Progress" }))} />
        <MetricCard icon={CheckCircle2} label="Completed" value={s.done} sub={`${s.completionPct}% of all`} bar={s.completionPct} barColor={UI_TOKENS.success} onClick={drill && (() => drill({ status: "Completed" }))} />
        <MetricCard icon={AlertTriangle} label="Overdue" value={s.over} tone={s.over ? "text-critical" : "text-ink-strong"} onClick={drill && (() => drill({ flag: "overdue" }))} />
        <MetricCard icon={CalendarClock} label="Due ≤ 3 days" value={s.dueSoon} tone={s.dueSoon ? "text-warning" : "text-ink-strong"} onClick={drill && (() => drill({ flag: "due-soon" }))} />
        <MetricCard
          icon={BadgeCheck}
          label="Pending Approval"
          value={s.pending + requestsByTask.size}
          sub={`${s.pending} completion · ${requestsByTask.size} change`}
          tone={s.pending + requestsByTask.size ? "text-info" : "text-ink-strong"}
          onClick={drill && (() => drill({ flag: requestsByTask.size && !s.pending ? "request" : "approval" }))}
        />
        <MetricCard icon={Gauge} label="On-time Closure" value={`${s.onTimePct}%`} sub={`${s.onTime}/${s.closedWithPerf} closed`} bar={s.onTimePct} />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-5">
        <SectionCard
          className="min-w-0 lg:col-span-3"
          title={`Needs Attention (${actions.length})`}
          right={<Segmented options={ATTENTION_FILTERS} value={attnFilter} onChange={setAttnFilter} ariaLabel="Filter attention items" />}
        >
          {shownActions.length === 0 ? (
            <EmptyState title="All clear" message="No approvals, acknowledgements or late tasks need you right now." />
          ) : (
            <ul className="-my-1 max-h-[300px] overflow-y-auto divide-y divide-divider">
              {shownActions.map((a, i) => {
                const K = KIND[a.kind];
                return (
                  <TaskLine
                    key={`${a.task.id}-${a.kind}-${i}`}
                    task={a.task}
                    onOpen={onOpenTask}
                    right={
                      <span className={`inline-flex items-center gap-1.5 type-meta font-medium ${K.tone}`}>
                        <K.icon className="w-3.5 h-3.5" aria-hidden />
                        {a.label}
                      </span>
                    }
                  />
                );
              })}
            </ul>
          )}
        </SectionCard>

        <SectionCard className="min-w-0 lg:col-span-2" title="Status Overview">
          <StatusSplit s={s} onDrill={onDrill} canDrill={canDrill} />
          {ctx?.employee_code ? (
            <div className="mt-4">
              <div className="flex items-center justify-between mb-1">
                <h5 className="type-caption text-ink-secondary">My Open Tasks ({mine.length})</h5>
                {canDrill ? (
                  <button type="button" className="type-meta text-accent hover:underline" onClick={() => onDrill({ flag: "mine" })}>
                    View all
                  </button>
                ) : null}
              </div>
              {mine.length ? (
                <ul className="divide-y divide-divider">
                  {mine.map((t) => (
                    <TaskLine
                      key={t.id}
                      task={t}
                      onOpen={onOpenTask}
                      right={<span className={`type-code-meta ${isOverdue(t) ? "text-critical font-medium" : "text-ink-secondary"}`}>{fmtDate(t.tgt)}</span>}
                    />
                  ))}
                </ul>
              ) : (
                <p className="type-meta text-ink-muted py-2">Nothing is assigned to you right now.</p>
              )}
            </div>
          ) : null}
        </SectionCard>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <SectionCard className="min-w-0" title="Employee Workload">
          {workloadData.length ? (
            <div className="h-[230px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={workloadData} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
                  <CartesianGrid stroke={UI_TOKENS.chartGrid} vertical={false} />
                  <XAxis dataKey="name" tick={axisTick} axisLine={false} tickLine={false} interval={0} />
                  <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: UI_TOKENS.rowHover }} labelFormatter={(_, p) => p?.[0]?.payload?.full || ""} />
                  <Legend wrapperStyle={{ fontSize: 11, color: UI_TOKENS.textMuted }} iconSize={8} />
                  <Bar dataKey="Not Started" stackId="a" fill={UI_TOKENS.neutralState} maxBarSize={34} />
                  <Bar dataKey="In Progress" stackId="a" fill={UI_TOKENS.warning} maxBarSize={34} />
                  <Bar dataKey="Completed" stackId="a" fill={UI_TOKENS.success} radius={[3, 3, 0, 0]} maxBarSize={34} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState title="No workload yet" message="Employees in the Workload Master have no tasks." />
          )}
        </SectionCard>

        <SectionCard className="min-w-0" title="Tasks by Type">
          <div className="h-[230px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={typeData} layout="vertical" margin={{ top: 2, right: 10, left: 4, bottom: 0 }}>
                <CartesianGrid stroke={UI_TOKENS.chartGrid} horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="type" width={140} tick={{ ...axisTick, fontSize: 10.5 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={tooltipStyle} cursor={{ fill: UI_TOKENS.rowHover }} />
                <Legend wrapperStyle={{ fontSize: 11, color: UI_TOKENS.textMuted }} iconSize={8} />
                <Bar dataKey="open" name="Open" stackId="t" fill={CHART_SERIES[1]} maxBarSize={14} />
                <Bar dataKey="done" name="Completed" stackId="t" fill={CHART_SERIES[0]} radius={[0, 3, 3, 0]} maxBarSize={14} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
      </div>

      <SectionCard
        title="Recent Allotments"
        right={
          canDrill ? (
            <button type="button" className="type-meta text-accent hover:underline" onClick={() => onDrill({})}>
              Open register
            </button>
          ) : null
        }
      >
        <div className="overflow-x-auto -mx-1">
          <table className="w-full min-w-[720px] text-xs">
            <thead>
              <tr className="text-left border-b border-divider">
                {["Letter No.", "Client", "Task", "Assigned To", "Target", "Priority", "Status"].map((h) => (
                  <th key={h} className="erp-dense-header-cell px-2 py-1.5">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {recent.map((t) => (
                <tr key={t.id} className="hover:bg-row-hover cursor-pointer" onClick={() => onOpenTask(t)}>
                  <td className="px-2 py-1.5 type-code-meta text-accent">{t.letterNo}</td>
                  <td className="px-2 py-1.5">{t.client}</td>
                  <td className="px-2 py-1.5 max-w-[240px] truncate">{t.type}</td>
                  <td className="px-2 py-1.5 max-w-[200px] truncate">{t.emps.join(", ")}</td>
                  <td className={`px-2 py-1.5 type-code-meta ${isOverdue(t) ? "text-critical" : ""}`}>{fmtDate(t.tgt)}</td>
                  <td className="px-2 py-1.5"><PriorityBadge prio={t.prio} /></td>
                  <td className="px-2 py-1.5">
                    <span className="inline-flex flex-wrap gap-1">
                      <StatusCell task={t} />
                      <RequestBadge request={requestsByTask.get(t.id)} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
}
