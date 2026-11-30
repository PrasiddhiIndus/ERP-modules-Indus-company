import React from "react";
import { useNavigate } from "react-router-dom";
import { KpiTile, SectionCard } from "../../../../components/erpUi";
import { salaryAppPath } from "../salary/salaryNav";
import { Field, Money, ScrollTable, StatusPill, Td, Th, inputClass } from "./bits";
import { DIV, MONTH, MONTHS, daysUntil, inr, monthSiteRows, sitesWithPeople } from "./model";
import { usePayrollDemo } from "./PayrollDemoContext";

export function alertItems(state) {
  const items = [];
  sitesWithPeople(state).forEach((site) => {
    const st = monthSiteRows(state, state.month).find((row) => row.s.id === site.id);
    if (!st || st.st === "Locked") return;
    const d = daysUntil(site);
    if (!site.att) items.push({ sev: "bad", id: site.id, t: site.name, m: "Attendance not approved in HR Site attendance" });
    if (d < 0) items.push({ sev: "bad", id: site.id, t: site.name, m: `Salary delayed by ${-d} day(s) · ${st.st}` });
    else if (d <= 2) items.push({ sev: "warn", id: site.id, t: site.name, m: `Salary due ${d ? `in ${d} day(s)` : "today"} · ${st.st}` });
    if (site.hold) items.push({ sev: "warn", id: site.id, t: site.name, m: `Site salary on hold: ${site.holdR || ""}` });
  });
  return items;
}

export function dueTag(site, status) {
  if (status === "Processed" || status === "Locked") return <span className="text-ink-muted">{site.day}</span>;
  const d = daysUntil(site);
  if (d < 0) return <span className="inline-flex rounded-md border border-critical-border bg-critical-soft px-2 py-0.5 text-[11px] font-semibold text-critical">Delayed {-d}d</span>;
  if (d <= 2) return <span className="inline-flex rounded-md border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning">{d ? `Due in ${d}d` : "Due today"}</span>;
  return <span className="text-ink-secondary">Day {site.day}</span>;
}

export default function DashboardView() {
  const { state, setMonth, openSite } = usePayrollDemo();
  const navigate = useNavigate();
  const month = state.month || MONTH;
  const rows = monthSiteRows(state, month);
  const paid = rows.filter((row) => row.st === "Locked");
  const left = rows.filter((row) => row.st !== "Locked");
  const prog = rows.filter((row) => row.st === "Processed");
  const hold = rows.filter((row) => row.st === "On hold");
  const nots = Math.max(0, left.length - prog.length - hold.length);
  const total = rows.length || 1;
  const a1 = (paid.length / total) * 100;
  const a2 = a1 + (prog.length / total) * 100;
  const a3 = a2 + (hold.length / total) * 100;
  const net = rows.reduce((t, row) => t + row.net, 0);
  const paidPeople = rows.reduce((t, row) => t + row.n, 0);
  const leftPeople = rows.reduce((t, row) => t + row.left, 0);
  const leftAmt = rows.reduce((t, row) => t + row.leftAmt, 0);
  const maxNet = Math.max(1, ...rows.map((row) => row.net));
  const alerts = month === MONTH ? alertItems(state).filter((a) => a.sev !== "info").slice(0, 2) : [];
  const fire = rows.filter((row) => row.s.div === "Fire");
  const safety = rows.filter((row) => row.s.div === "Safety");

  const open = (id) => {
    openSite(id);
    navigate(salaryAppPath("process"));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-xs text-ink-secondary">Bird’s-eye view of salary disbursement</p>
        <Field label="Month">
          <select className={inputClass()} value={month} onChange={(e) => setMonth(e.target.value)}>
            {MONTHS.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </Field>
      </div>
      {month !== MONTH ? <p className="text-xs text-ink-muted">Showing sample history for {month}.</p> : null}
      {alerts.map((alert) => (
        <div key={`${alert.id}-${alert.m}`} className={`flex flex-wrap items-center justify-between gap-3 rounded-card border px-3 py-2.5 text-xs ${alert.sev === "bad" ? "border-critical-border bg-critical-soft text-critical" : "border-warning-border bg-warning-soft text-warning"}`}>
          <span><b>{alert.t}</b>: {alert.m}</span>
          <button type="button" className="erp-btn-secondary rounded-control px-3 py-1.5 text-xs" onClick={() => open(alert.id)}>Open</button>
        </div>
      ))}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <KpiTile label="Total sites" value={rows.length} sub={`${fire.length} HR Fire · ${safety.length} HR Safety`} />
        <KpiTile label="Salary disbursed" value={`${paid.length} sites`} sub={`${Math.round(a1)}% of sites`} />
        <KpiTile label="Sites left" value={left.length} sub={`${prog.length} in progress · ${nots} not started · ${hold.length} on hold`} />
        <KpiTile label="Net salary disbursed" value={inr(net)} sub={`${paidPeople} employees paid`} />
        <KpiTile label="Employees left" value={leftPeople} sub={`${inr(leftAmt)} pending`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="Site status">
          <div className="flex flex-wrap items-center gap-6">
            <div
              className="grid h-[150px] w-[150px] place-items-center rounded-full"
              style={{ background: `conic-gradient(var(--success) 0 ${a1}%, var(--accent) ${a1}% ${a2}%, var(--warning) ${a2}% ${a3}%, #b8c0cf ${a3}% 100%)` }}
            >
              <div className="flex h-[104px] w-[104px] flex-col items-center justify-center rounded-full bg-surface text-center">
                <b className="text-sm">{paid.length} of {rows.length}</b>
                <span className="text-[11px] text-ink-muted">disbursed</span>
              </div>
            </div>
            <div className="grid min-w-[180px] flex-1 gap-2 text-xs">
              {[
                ["Disbursed", paid.length, "var(--success)"],
                ["Salary in progress", prog.length, "var(--accent)"],
                ["On hold", hold.length, "var(--warning)"],
                ["Not started", nots, "#b8c0cf"],
              ].map(([label, count, color]) => (
                <div key={label} className="flex items-center justify-between">
                  <span><i className="mr-2 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color }} />{label}</span>
                  <b>{count}</b>
                </div>
              ))}
            </div>
          </div>
        </SectionCard>
        <SectionCard title="By division">
          {["Fire", "Safety"].map((div) => {
            const list = rows.filter((row) => row.s.div === div);
            const done = list.filter((row) => row.st === "Locked").length;
            return (
              <div key={div} className="mb-3">
                <div className="mb-1 flex justify-between text-xs">
                  <span><b>{DIV[div]}</b> · {done} of {list.length} sites paid</span>
                  <b>{inr(list.reduce((t, row) => t + row.net, 0))}</b>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-surface-sunken">
                  <i className="block h-full bg-accent" style={{ width: `${list.length ? (done / list.length) * 100 : 0}%` }} />
                </div>
              </div>
            );
          })}
        </SectionCard>
      </div>
      <SectionCard title="Net salary by site">
        {rows.map((row) => (
          <div key={row.s.id} className="mb-3">
            <div className="mb-1 flex items-center justify-between gap-2 text-xs">
              <span>{row.s.name} <StatusPill label={row.st} /></span>
              <b>{row.net ? <Money value={inr(row.net)} /> : <span className="font-normal text-ink-muted">Not disbursed</span>}</b>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-sunken">
              <i className="block h-full bg-accent" style={{ width: `${(row.net / maxNet) * 100}%` }} />
            </div>
          </div>
        ))}
      </SectionCard>
      <SectionCard title="Sites left this month">
        {left.length ? (
          <ScrollTable maxHeight="none">
            <thead>
              <tr>
                <Th>Site</Th><Th>Division</Th><Th>Status</Th><Th>Pay day</Th><Th num>Employees left</Th><Th />
              </tr>
            </thead>
            <tbody>
              {left.map((row) => (
                <tr key={row.s.id}>
                  <Td>{row.s.name}</Td>
                  <Td>{DIV[row.s.div]}</Td>
                  <Td><StatusPill label={row.st} /></Td>
                  <Td>{dueTag(row.s, row.st)}</Td>
                  <Td num>{row.left}</Td>
                  <Td><button type="button" className="erp-btn-secondary rounded-control px-2.5 py-1 text-[11px]" onClick={() => open(row.s.id)}>Open</button></Td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        ) : (
          <p className="text-xs text-ink-muted">All sites are paid for {month}.</p>
        )}
      </SectionCard>
    </div>
  );
}
