import React, { useMemo, useState } from "react";
import { DenseTable, EmptyState, SectionCard, TinyInput } from "../../../components/erpUi";
import { employeeWorkload } from "./taskLogic";
import { Avatar } from "./ui";

export default function EmployeeView({ tasks, employees, configured = false, canConfigure = false, onConfigure, onOpenEmployee }) {
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const all = employeeWorkload(tasks, employees);
    const s = q.trim().toLowerCase();
    return s ? all.filter((r) => `${r.name} ${r.designation} ${r.code}`.toLowerCase().includes(s)) : all;
  }, [tasks, employees, q]);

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
      render: (r) => (
        <button type="button" className="flex items-center gap-2 text-left group" onClick={() => onOpenEmployee(r.code)}>
          <Avatar name={r.name} />
          <span className="min-w-0">
            <span className="block text-accent group-hover:underline font-medium truncate">{r.name}</span>
            <span className="block type-meta text-ink-muted truncate">{r.designation || "—"} · <span className="type-code-meta">{r.code}</span></span>
          </span>
        </button>
      ),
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
    <SectionCard
      title={`Employee Workload (${rows.length})`}
      right={
        <div className="w-[200px]">
          <TinyInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find employee" className="w-full" />
        </div>
      }
    >
      {rows.length ? (
        <>
          <DenseTable columns={columns} rows={rows} rowKey="code" stickyHeader />
          <p className="type-meta text-ink-muted mt-2">
            {configured ? "Employees enabled in Workload Master." : "Active Projects-department employees from Employee Master."} Select a
            name to open their tasks.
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
          message={configured ? "Add employees in Workload Master to show them here." : "Active Projects-department employees from Employee Master appear here."}
        />
      )}
    </SectionCard>
  );
}
