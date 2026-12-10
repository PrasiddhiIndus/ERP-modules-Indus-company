import React, { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, BadgeCheck, CalendarClock, Inbox, MailWarning } from "lucide-react";
import { EmptyState, SectionCard } from "../../../components/erpUi";
import { CHART_SERIES, UI_TOKENS } from "../../../theme/tokens";
import { employeeWorkload, fmtDate, isAssignee, isOverdue, pendingActions, summarize } from "./taskLogic";
import { PriorityBadge, StatTile, StatusCell } from "./ui";

const KIND = {
  approval: { icon: BadgeCheck, tone: "text-info" },
  ack: { icon: MailWarning, tone: "text-warning" },
  overdue: { icon: AlertTriangle, tone: "text-critical" },
  due: { icon: CalendarClock, tone: "text-warning" },
};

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
        className="w-full flex items-start gap-3 py-2 px-1 text-left rounded-control hover:bg-row-hover transition-colors duration-theme"
      >
        <div className="min-w-0 flex-1">
          <p className="type-table-cell text-ink-strong truncate">{task.desc}</p>
          <p className="type-meta text-ink-muted truncate">
            <span className="type-code-meta">{task.letterNo}</span> · {task.client} · {task.emps.join(", ")}
          </p>
        </div>
        <div className="shrink-0 text-right">{right}</div>
      </button>
    </li>
  );
}

export default function DashboardView({ tasks, ctx, employees, workloadPeople = employees, onDrill, onOpenTask }) {
  const s = useMemo(() => summarize(tasks), [tasks]);
  const actions = useMemo(() => pendingActions(tasks, ctx, employees), [tasks, ctx, employees]);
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

  if (!tasks.length) {
    return (
      <SectionCard title="No tasks yet">
        <EmptyState
          icon={Inbox}
          title="Nothing has been allotted"
          message={ctx?.is_manager ? "Use Allot Task to issue the first allotment letter." : "Tasks allotted to the Projects team will appear here."}
        />
      </SectionCard>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-2.5 grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
        <StatTile label="Total" value={s.total} onClick={() => onDrill({})} />
        <StatTile label="Open" value={s.open} sub={`${s.ns} not started`} onClick={() => onDrill({ status: "Not Started" })} />
        <StatTile label="In Progress" value={s.wip} onClick={() => onDrill({ status: "Work in Progress" })} />
        <StatTile label="Overdue" value={s.over} tone={s.over ? "text-critical" : ""} onClick={() => onDrill({ flag: "overdue" })} />
        <StatTile label="Due ≤ 3 days" value={s.dueSoon} tone={s.dueSoon ? "text-warning" : ""} onClick={() => onDrill({ flag: "due-soon" })} />
        <StatTile label="Awaiting Approval" value={s.pending} tone={s.pending ? "text-info" : ""} onClick={() => onDrill({ flag: "approval" })} />
        <StatTile label="Completed" value={s.done} sub={`${s.completionPct}% of all`} onClick={() => onDrill({ status: "Completed" })} />
        <StatTile label="On-time Closure" value={`${s.onTimePct}%`} sub={`${s.onTime}/${s.closedWithPerf} closed`} />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-5">
        <SectionCard className="min-w-0 lg:col-span-3" title={`Needs Attention (${actions.length})`}>
          {actions.length === 0 ? (
            <EmptyState title="All clear" message="No approvals, acknowledgements or late tasks need you right now." />
          ) : (
            <ul className="-my-1 max-h-[300px] overflow-y-auto divide-y divide-divider">
              {actions.map((a, i) => {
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

        <SectionCard
          className="min-w-0 lg:col-span-2"
          title={ctx?.employee_code ? `My Open Tasks (${mine.length})` : "Status Split"}
          right={
            ctx?.employee_code ? (
              <button type="button" className="type-meta text-accent hover:underline" onClick={() => onDrill({ flag: "mine" })}>
                View all
              </button>
            ) : null
          }
        >
          {ctx?.employee_code ? (
            mine.length ? (
              <ul className="-my-1 divide-y divide-divider">
                {mine.map((t) => (
                  <TaskLine
                    key={t.id}
                    task={t}
                    onOpen={onOpenTask}
                    right={
                      <span className={`type-code-meta ${isOverdue(t) ? "text-critical font-medium" : "text-ink-secondary"}`}>
                        {fmtDate(t.tgt)}
                      </span>
                    }
                  />
                ))}
              </ul>
            ) : (
              <EmptyState title="No open tasks" message="Nothing is assigned to you right now." />
            )
          ) : (
            <div className="space-y-2.5">
              {[
                ["Not Started", s.ns, UI_TOKENS.neutralState],
                ["Work in Progress", s.wip, UI_TOKENS.warning],
                ["Completed", s.done, UI_TOKENS.success],
              ].map(([label, n, color]) => (
                <div key={label}>
                  <div className="flex justify-between type-meta text-ink-secondary">
                    <span>{label}</span>
                    <span className="type-num">{n}</span>
                  </div>
                  <div className="mt-1 h-2 rounded-full bg-surface-sunken overflow-hidden">
                    <div className="h-full rounded-full" style={{ width: `${s.total ? (n / s.total) * 100 : 0}%`, background: color }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <SectionCard className="min-w-0" title="Employee Workload">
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
          <button type="button" className="type-meta text-accent hover:underline" onClick={() => onDrill({})}>
            Open register
          </button>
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
                  <td className="px-2 py-1.5"><StatusCell task={t} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
}
