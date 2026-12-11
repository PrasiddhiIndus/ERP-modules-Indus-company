import React, { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { DenseTable, EmptyState, SectionCard, TinyInput } from "../../../components/erpUi";
import { employeeWorkload } from "./taskLogic";
import { MetricCard, PersonName, Segmented } from "./ui";

const SORTS = [
  { value: "open", label: "Most open" },
  { value: "over", label: "Most overdue" },
  { value: "name", label: "Name" },
];

/** Employee workload for the Workload Master list. Names and designations only, never codes. */
export default function EmployeeView({ tasks, employees, configured = false, canConfigure = false, onConfigure, canDrill = true, onOpenEmployee }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("open");
  const all = useMemo(() => employeeWorkload(tasks, employees), [tasks, employees]);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s ? all.filter((r) => `${r.name} ${r.designation || ""}`.toLowerCase().includes(s)) : [...all];
    if (sort === "over") list.sort((a, b) => b.over - a.over || b.open - a.open || a.name.localeCompare(b.name));
    if (sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
    return list;
  }, [all, q, sort]);

  const totals = useMemo(
    () => ({
      people: all.length,
      busy: all.filter((r) => r.open > 0).length,
      idle: all.filter((r) => r.open === 0).length,
      over: all.filter((r) => r.over > 0).length,
      avgOpen: all.length ? (all.reduce((n, r) => n + r.open, 0) / all.length).toFixed(1) : "0",
    }),
    [all]
  );

  const num = (key, tone) => ({
    key,
    headerClassName: "text-right",
    cellClassName: "text-right",
    render: (r) => <span className={`type-num ${tone && r[key] ? tone : r[key] ? "" : "text-ink-disabled"}`}>{r[key]}</span>,
  });

  const columns = [
    {
      key: "name",
      label: "Employee",
      render: (r) => <PersonName name={r.name} designation={r.designation} onClick={canDrill ? () => onOpenEmployee(r.code) : undefined} />,
    },
    { ...num("open"), label: "Open" },
    { ...num("ns"), label: "Not Started" },
    { ...num("wip"), label: "In Progress" },
    { ...num("done"), label: "Completed" },
    { ...num("over", "text-critical font-medium"), label: "Overdue" },
    { ...num("pending", "text-info font-medium"), label: "Awaiting Approval" },
    { ...num("unack", "text-warning font-medium"), label: "Unacknowledged" },
    {
      key: "completionPct",
      label: "Completion",
      render: (r) => (
        <div className="flex items-center gap-2 min-w-[130px]">
          <div className="h-1.5 flex-1 rounded-full bg-surface-sunken overflow-hidden" aria-hidden>
            <div className="h-full bg-accent" style={{ width: `${r.completionPct}%` }} />
          </div>
          <span className="type-num w-9 text-right">{r.completionPct}%</span>
        </div>
      ),
    },
    {
      key: "onTimePct",
      label: "On-time",
      headerClassName: "text-right",
      cellClassName: "text-right",
      render: (r) => (r.closedWithPerf ? <span className="type-num">{r.onTimePct}%</span> : <span className="text-ink-disabled">—</span>),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="grid gap-2.5 grid-cols-2 md:grid-cols-5">
        <MetricCard label="In Workload" value={totals.people} />
        <MetricCard label="With Open Tasks" value={totals.busy} />
        <MetricCard label="No Open Tasks" value={totals.idle} />
        <MetricCard label="With Overdue" value={totals.over} tone={totals.over ? "text-critical" : "text-ink-strong"} />
        <MetricCard label="Avg Open / Person" value={totals.avgOpen} />
      </div>

      <SectionCard
        title={`Employee Workload (${rows.length})`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented options={SORTS} value={sort} onChange={setSort} ariaLabel="Sort employees" />
            <div className="relative w-[200px]">
              <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
              <TinyInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find by name" className="w-full pl-8" />
            </div>
          </div>
        }
      >
        {rows.length ? (
          <>
            <DenseTable columns={columns} rows={rows} rowKey="code" stickyHeader />
            <p className="type-meta text-ink-muted mt-2">
              {configured ? "Employees in the Employee Workload Master." : "Active Projects-department employees."}
              {canDrill ? " Select a name to open their tasks." : ""}
              {canConfigure && onConfigure ? (
                <>
                  {" "}
                  <button type="button" className="text-accent hover:underline" onClick={onConfigure}>
                    Manage list
                  </button>
                </>
              ) : null}
            </p>
          </>
        ) : (
          <EmptyState
            title="No employees found"
            message={configured ? "Add employees in Workload Master to show them here." : "Active Projects-department employees appear here."}
          />
        )}
      </SectionCard>
    </div>
  );
}
