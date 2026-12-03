import React, { useEffect, useMemo, useRef, useState } from "react";
import { listAllSites } from "../../../../lib/siteAttendance/siteAttendanceApi";
import { toast } from "../../../../lib/toast";
import { KpiTile, Modal, PrimaryButton, SecondaryButton, SectionCard } from "../../../../components/erpUi";
import { Field, ScrollTable, StatusPill, Td, Th, inputClass } from "./bits";
import {
  DIV,
  FORMS,
  MONTH,
  componentName,
  cycleText,
  defaultRates,
  exprError,
  inr,
  isHeld,
  layout,
  monthShort,
  otInfo,
  payableRows,
  rowsFor,
  ruleSummary,
  siteOf,
  stateOf,
} from "./model";
import { evaluateFormula, formatFormulaAmount, formulaExpression, formulaKey } from "./formulaCalc";
import {
  formatEsicForPayslip,
  resolveStatutoryIdsForEmployee,
} from "../../../../lib/employeeStatutoryIds";
import { usePayrollDemo } from "./PayrollDemoContext";

const REPORT_TABS = [
  ["sal", "Salary summary"],
  ["ded", "Statutory deductions"],
  ["ot", "Overtime"],
  ["loan", "Loans and advances"],
  ["held", "Held salary"],
];

function exportRows(name, header, rows) {
  const csv = [header, ...rows].map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success("Excel-ready file downloaded.");
}

export function ReportsView() {
  const { state, setUi, setOt } = usePayrollDemo();
  const tab = state.ui.reportTab || "sal";
  const division = state.ui.reportDiv || "Fire";
  const [attendanceSites, setAttendanceSites] = useState([]);

  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => { if (!cancel) setAttendanceSites(Array.isArray(rows) ? rows : []); })
      .catch((err) => console.error("Reports could not load HR Site attendance sites", err));
    return () => { cancel = true; };
  }, []);

  const divisionSites = attendanceSites.filter((row) => row.site_type === division);
  const divisionIds = new Set(divisionSites.map((row) => Number(row.id)));
  const pack = divisionSites.map((live) => {
    const site = siteOf(state, live.id);
    if (!site) return { site: { id: Number(live.id), name: live.site_name }, rows: [], all: [] };
    const all = rowsFor(state, site);
    return { site, rows: payableRows(state, all), all };
  });
  const flat = pack.flatMap((item) => item.rows);
  const chosen = divisionSites.find((site) => Number(site.id) === Number(state.ui.reportSite)) || divisionSites[0];
  const registerSite = chosen ? siteOf(state, chosen.id) : null;
  const registerRows = registerSite ? rowsFor(state, registerSite) : [];
  const loans = state.loans.filter((loan) => divisionIds.has(Number(state.employees.find((emp) => emp.id === loan.emp)?.site)));
  const heldSites = state.sites.filter((site) => site.hold && divisionIds.has(Number(site.id)));
  const heldIds = Object.keys(state.held).filter((id) => divisionIds.has(Number(state.employees.find((emp) => emp.id === Number(id))?.site)));
  const otSites = pack.map((item) => siteOf(state, item.site.id)).filter((site) => site && siteEmployeesSafe(state, site.id).length);
  const sum = (rows, fn) => rows.reduce((t, row) => t + fn(row), 0);
  const val = (row, bucket, id) => (row[bucket].find((d) => d.id === id) || { v: 0 }).v;
  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-secondary">Figures for {DIV[division]} use locked payroll where it exists. Sites still to process are marked Estimate.</p>
      <div className="flex flex-wrap gap-2 border-b border-border">
        {REPORT_TABS.map(([id, label]) => (
          <button key={id} type="button" className={`px-3 py-2 text-xs ${tab === id ? "border-b-2 border-accent font-semibold text-accent" : "text-ink-secondary"}`} onClick={() => setUi((ui) => ({ ...ui, reportTab: id }))}>{label}</button>
        ))}
      </div>
      {tab === "sal" ? (
        <>
          <SectionCard title={`Site-wise salary · ${state.month}`} right={<SecondaryButton onClick={() => exportRows("salary-summary", ["Site", "Status", "Staff", "Gross", "Deductions", "Net", "Employer", "CTC"], pack.map((item) => [item.site.name, state.runs[item.site.id]?.status || "Estimate", item.rows.length, item.rows.reduce((t, r) => t + r.gross, 0), item.rows.reduce((t, r) => t + r.d, 0), item.rows.reduce((t, r) => t + r.net, 0), item.rows.reduce((t, r) => t + r.erc, 0), item.rows.reduce((t, r) => t + r.gross + r.erc, 0)]))}>Export Excel</SecondaryButton>}>
            <ScrollTable>
              <thead><tr><Th>Site</Th><Th>Status</Th><Th num>Staff paid</Th><Th num>Gross</Th><Th num>Deductions</Th><Th num>Net salary</Th><Th num>Employer cost</Th><Th num>Cost to company</Th></tr></thead>
              <tbody>
                {pack.map((item) => (
                  <tr key={item.site.id}>
                    <Td>{item.site.name}</Td>
                    <Td>{state.runs[item.site.id] ? <StatusPill label={state.runs[item.site.id].status === "Locked" ? "Locked" : "Processed"} /> : <span className="text-[11px] font-semibold text-ink-muted">Estimate</span>}</Td>
                    <Td num>{item.rows.length}</Td>
                    <Td num>{inr(sum(item.rows, (r) => r.gross))}</Td>
                    <Td num>{inr(sum(item.rows, (r) => r.d))}</Td>
                    <Td num>{inr(sum(item.rows, (r) => r.net))}</Td>
                    <Td num>{inr(sum(item.rows, (r) => r.erc))}</Td>
                    <Td num>{inr(sum(item.rows, (r) => r.gross + r.erc))}</Td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <Td>Total</Td><Td /><Td num>{flat.length}</Td>
                  <Td num>{inr(sum(flat, (r) => r.gross))}</Td><Td num>{inr(sum(flat, (r) => r.d))}</Td><Td num>{inr(sum(flat, (r) => r.net))}</Td><Td num>{inr(sum(flat, (r) => r.erc))}</Td><Td num>{inr(sum(flat, (r) => r.gross + r.erc))}</Td>
                </tr>
              </tbody>
            </ScrollTable>
          </SectionCard>
          <SectionCard title="Employee-wise register" right={
            <select className={inputClass()} value={chosen?.id || 0} onChange={(e) => setUi((ui) => ({ ...ui, reportSite: Number(e.target.value) }))}>
              {divisionSites.map((site) => <option key={site.id} value={site.id}>{site.site_name}</option>)}
            </select>
          }>
            <ScrollTable>
              <thead><tr><Th>Employee</Th><Th num>Paid days</Th><Th num>Gross</Th><Th num>Deductions</Th><Th num>Net pay</Th></tr></thead>
              <tbody>
                {registerRows.map((row) => (
                  <tr key={row.e.id}>
                    <Td>{row.e.name} {isHeld(state, row.e.id) ? <StatusPill label="On hold" /> : null}</Td>
                    <Td num>{row.paid}</Td><Td num>{inr(row.gross)}</Td><Td num>{inr(row.d)}</Td><Td num>{inr(row.net)}</Td>
                  </tr>
                ))}
                {!registerRows.length ? <tr><Td className="text-ink-muted">Payroll is not started for this site.</Td></tr> : null}
              </tbody>
            </ScrollTable>
          </SectionCard>
        </>
      ) : null}
      {tab === "ded" ? (
        <SectionCard title="Statutory deductions and employer contributions" right={<SecondaryButton onClick={() => exportRows("statutory", ["Site", "PF", "ESI", "PT", "LWF", "Employer PF", "Employer ESI"], pack.map((item) => [item.site.name, sum(item.rows, (r) => val(r, "ded", "PF")), sum(item.rows, (r) => val(r, "ded", "ESI")), sum(item.rows, (r) => val(r, "ded", "PT")), sum(item.rows, (r) => val(r, "ded", "LWF")), sum(item.rows, (r) => val(r, "er", "EPF_ER")), sum(item.rows, (r) => val(r, "er", "ESI_ER"))]))}>Export Excel</SecondaryButton>}>
          <ScrollTable>
            <thead><tr><Th>Site</Th><Th num>PF (employee)</Th><Th num>ESI (employee)</Th><Th num>Professional tax</Th><Th num>LWF</Th><Th num>Employer PF+EDLI+admin</Th><Th num>Employer ESI</Th></tr></thead>
            <tbody>
              {pack.map((item) => (
                <tr key={item.site.id}>
                  <Td>{item.site.name}</Td>
                  {["PF", "ESI", "PT", "LWF"].map((id) => <Td key={id} num>{inr(sum(item.rows, (r) => val(r, "ded", id)))}</Td>)}
                  <Td num>{inr(sum(item.rows, (r) => val(r, "er", "EPF_ER")))}</Td>
                  <Td num>{inr(sum(item.rows, (r) => val(r, "er", "ESI_ER")))}</Td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        </SectionCard>
      ) : null}
      {tab === "ot" ? <OvertimeTab state={state} setOt={setOt} sites={otSites} pending={pack.filter((item) => !otSites.some((site) => site.id === item.site.id))} /> : null}
      {tab === "loan" ? (
        <SectionCard title="Loans and advances outstanding" right={<SecondaryButton onClick={() => exportRows("loans", ["Employee", "Site", "Type", "Principal", "Monthly", "Balance"], loans.map((l) => { const e = state.employees.find((x) => x.id === l.emp); return [e?.name, siteOf(state, e?.site)?.name, l.type, l.amt, l.emi, l.rem]; }))}>Export Excel</SecondaryButton>}>
          <ScrollTable>
            <thead><tr><Th>Employee</Th><Th>Site</Th><Th>Type</Th><Th num>Principal</Th><Th num>Monthly</Th><Th num>Balance</Th><Th num>Months left</Th></tr></thead>
            <tbody>
              {loans.map((loan) => {
                const emp = state.employees.find((e) => e.id === loan.emp);
                return <tr key={loan.id}><Td>{emp?.name}</Td><Td>{siteOf(state, emp?.site)?.name}</Td><Td>{loan.type}</Td><Td num>{inr(loan.amt)}</Td><Td num>{inr(loan.emi)}</Td><Td num>{inr(loan.rem)}</Td><Td num>{loan.rem ? Math.ceil(loan.rem / loan.emi) : "Cleared"}</Td></tr>;
              })}
              {!loans.length ? <tr><Td className="text-ink-muted">Nothing recorded for {DIV[division]}.</Td></tr> : null}
            </tbody>
          </ScrollTable>
        </SectionCard>
      ) : null}
      {tab === "held" ? (
        <SectionCard title="Held salary">
          {heldSites.map((s) => <p key={s.id} className="text-xs">Site on hold: <b>{s.name}</b> · {s.holdR}</p>)}
          <ScrollTable>
            <thead><tr><Th>Employee</Th><Th>Site</Th><Th num>Amount held</Th><Th>Reason</Th></tr></thead>
            <tbody>
              {heldIds.map((id) => {
                const emp = state.employees.find((e) => e.id === Number(id));
                if (!emp) return null;
                const site = siteOf(state, emp.site);
                const row = site ? rowsFor(state, site).find((r) => r.e.id === emp.id) : null;
                return <tr key={id}><Td>{emp.name}</Td><Td>{site?.name}</Td><Td num>{inr(row?.net || 0)}</Td><Td>{state.held[id]}</Td></tr>;
              })}
              {!heldIds.length ? <tr><Td className="text-ink-muted">No employee salary is held for {DIV[division]}.</Td></tr> : null}
            </tbody>
          </ScrollTable>
        </SectionCard>
      ) : null}
    </div>
  );
}

function OvertimeTab({ state, setOt, sites, pending }) {
  const rows = sites.flatMap((site) => siteEmployeesSafe(state, site.id).map((emp) => ({ emp, site, ot: otInfo(state, emp) })));
  const paid = rows.filter((row) => row.ot.pay > 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <KpiTile label="OT payments made" value={paid.length} />
        <KpiTile label="OT hours paid" value={paid.reduce((t, row) => t + row.ot.hrs, 0)} />
        <KpiTile label="OT amount" value={inr(paid.reduce((t, row) => t + row.ot.pay, 0))} />
      </div>
      {sites.map((site) => {
        const people = siteEmployeesSafe(state, site.id);
        const avg = people.length ? (people.reduce((t, e) => t + (e.ot || 0), 0) / people.length).toFixed(1) : "0";
        return (
          <SectionCard key={site.id} title={site.name}>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <Field label="Max OT hours per employee"><input className={inputClass()} type="number" min="0" defaultValue={site.otcap ?? 8} onBlur={(e) => setOt(site.id, "otcap", e.target.value)} /></Field>
              <Field label="Pay rate (× hourly)"><input className={inputClass()} type="number" min="0" step="0.1" defaultValue={site.otx ?? 2} onBlur={(e) => setOt(site.id, "otx", e.target.value)} /></Field>
              <SecondaryButton onClick={() => setOt(site.id, "otcap", avg)}>Use site average ({avg} h)</SecondaryButton>
            </div>
            <ScrollTable maxHeight="280px">
              <thead><tr><Th>Employee</Th><Th num>OT worked</Th><Th num>OT paid</Th><Th num>OT amount</Th><Th>Check</Th></tr></thead>
              <tbody>
                {people.map((emp) => {
                  const ot = otInfo(state, emp);
                  const label = !ot.worked ? "No OT" : ot.over ? "Over limit, capped" : "Within limit";
                  return <tr key={emp.id}><Td>{emp.name}</Td><Td num>{ot.worked}</Td><Td num>{ot.hrs}</Td><Td num>{inr(ot.pay)}</Td><Td>{label}</Td></tr>;
                })}
              </tbody>
            </ScrollTable>
          </SectionCard>
        );
      })}
      {pending.map((item) => (
        <SectionCard key={item.site.id} title={item.site.name}>
          <p className="text-xs text-ink-muted">Payroll is not started for this site.</p>
        </SectionCard>
      ))}
    </div>
  );
}

function siteEmployeesSafe(state, siteId) {
  return state.employees.filter((e) => e.site === siteId);
}

const CLRA = ["xiii", "xvi", "xvii", "xix", "xx", "xxi", "xxii", "xxiii"];
const CODE = [
  ["emp", "Register of employees", "XLSX"],
  ["att", "Muster roll", "XLSX"],
  ["wage", "Register of wages", "XLSX"],
  ["slip", "Wage slips", "HTML"],
  ["ot", "Overtime register", "XLSX"],
];
const FILES = [
  ["pf", "PF ECR text file", "TXT"],
  ["esic", "ESIC monthly contribution upload", "XLSX"],
  ["pt", "PT and LWF summary by state", "XLSX"],
  ["cost", "Employer cost by site", "XLSX"],
  ["bank", "Bank transfer file (salary)", "CSV"],
  ["slip", "Payslips", "HTML"],
  ["loan", "Loan and advance register", "XLSX"],
  ["held", "Held salary register", "XLSX"],
];

export function RegistersView() {
  const { state, setUi } = usePayrollDemo();
  const division = state.ui.regDiv || "Fire";
  const tab = state.ui.regTab || "clra";
  const [preview, setPreview] = useState(null);
  const [attendanceSites, setAttendanceSites] = useState([]);

  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => { if (!cancel) setAttendanceSites(Array.isArray(rows) ? rows : []); })
      .catch((err) => console.error("Registers could not load HR Site attendance sites", err));
    return () => { cancel = true; };
  }, []);

  const divisionSites = attendanceSites.filter((row) => row.site_type === division);
  const chosen = divisionSites.find((item) => Number(item.id) === Number(state.ui.regSite)) || divisionSites[0];
  const site = chosen ? (siteOf(state, chosen.id) || { id: Number(chosen.id), name: chosen.site_name, forms: [] }) : null;
  const sites = divisionSites.map((item) => siteOf(state, item.id)).filter(Boolean);
  const selected = new Set(site?.forms || []);
  const locked = sites.length > 0 && sites.every((item) => state.runs[item.id]?.status === "Locked");
  const open = (key, title, fmt) => {
    const rows = sites.flatMap((item) => {
      const allowed = (item.forms || []).includes(key) || (key === "cost" && (item.forms || []).includes("pt")) || (key === "loan") || (key === "held") || (key === "emp") || (key === "att") || (key === "wage") || (key === "ot");
      if (CLRA.includes(key) && !(item.forms || []).includes(key)) return [];
      if (!allowed && !CLRA.includes(key) && !(item.forms || []).includes(key) && key !== "loan" && key !== "held" && key !== "cost") return [];
      return rowsFor(state, item).filter((row) => key === "bank" ? !isHeld(state, row.e.id) : true).map((row) => ({ row, site: item }));
    });
    const body = rows.map(({ row, site: s }) => {
      if (key === "pf") {
        const uan =
          row.e.uanNo ||
          resolveStatutoryIdsForEmployee({ employeeCode: row.e.code, uan_no: row.e.uanNo || "" }).uan_no ||
          "MISSING";
        return [row.e.name, uan, inr(Math.min(row.v.EBASIC || 0, state.rates.ceil)), inr(row.v.PF || 0)];
      }
      if (key === "esic") {
        const esic = formatEsicForPayslip(
          row.e.ip ||
            resolveStatutoryIdsForEmployee({ employeeCode: row.e.code, esic_no: row.e.ip || "" }).esic_no
        );
        return [row.e.name, esic, inr(row.gross), inr(row.v.ESI || 0)];
      }
      if (key === "bank") return [row.e.name, s.name, row.e.bank ? `•••• ${String(row.e.bank).slice(-4)}` : "MISSING", inr(row.net)];
      if (key === "ot") return [row.e.name, otInfo(state, row.e).worked, inr(otInfo(state, row.e).pay)];
      return [row.e.name, s.name, inr(row.net)];
    });
    const header = key === "pf" ? ["Employee", "UAN", "PF wages", "Employee share"] : key === "esic" ? ["Employee", "IP number", "Gross", "Employee share"] : key === "bank" ? ["Employee", "Site", "Account", "Net pay"] : key === "ot" ? ["Employee", "OT hours", "OT amount"] : ["Employee", "Site", "Net pay"];
    setPreview({ title, fmt, header, body, draft: !locked });
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <Field label="Site">
          <select className={inputClass()} value={chosen?.id || 0} onChange={(e) => setUi((ui) => ({ ...ui, regSite: Number(e.target.value) }))}>
            {divisionSites.map((item) => <option key={item.id} value={item.id}>{item.site_name}</option>)}
          </select>
        </Field>
        <p className="self-end text-xs text-ink-muted">{state.month} · {DIV[division]}. Only forms ticked in Site set-up are listed for {site?.name || "this site"}.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="Statutory registers">
          <div className="mb-3 flex gap-2 border-b border-border">
            {[["clra", "CLRA forms"], ["code", "Labour Code forms"]].map(([id, label]) => (
              <button key={id} type="button" className={`px-3 py-2 text-xs ${tab === id ? "border-b-2 border-accent font-semibold text-accent" : "text-ink-secondary"}`} onClick={() => setUi((ui) => ({ ...ui, regTab: id }))}>{label}</button>
            ))}
          </div>
          {(tab === "clra" ? FORMS.filter((f) => CLRA.includes(f[0]) && selected.has(f[0])) : CODE).map((item) => (
            <FileRow key={item[0]} name={item[1]} fmt={tab === "clra" ? "XLSX" : item[2]} onClick={() => open(item[0], item[1], tab === "clra" ? "XLSX" : item[2])} />
          ))}
          {tab === "clra" && !FORMS.filter((f) => CLRA.includes(f[0]) && selected.has(f[0])).length ? <p className="text-xs text-ink-muted">No CLRA forms are ticked for this site.</p> : null}
        </SectionCard>
        <SectionCard title="PF, ESIC, PT, LWF and bank">
          {FILES.filter((f) => selected.has(f[0]) || ["cost", "loan", "held"].includes(f[0])).map((f) => (
            <FileRow key={f[0]} name={f[1]} fmt={f[2]} onClick={() => open(f[0], f[1], f[2])} />
          ))}
          <p className="mt-3 text-[11px] text-ink-muted">The ECR needs each employee’s UAN and the ESIC file needs the IP number. Employees without them are listed at the top of the preview. PF ECR and ESIC files here follow the columns already used in payroll; confirm the latest EPFO and ESIC upload layout before a live filing.</p>
        </SectionCard>
      </div>
      <Modal open={Boolean(preview)} title={preview?.title || ""} onClose={() => setPreview(null)} widthClass="max-w-3xl" footer={<div className="flex justify-end gap-2"><SecondaryButton onClick={() => setPreview(null)}>Close</SecondaryButton><PrimaryButton onClick={() => preview && exportRows(preview.title, preview.header, preview.body)}>Download</PrimaryButton></div>}>
        {preview?.draft ? <div className="mb-3"><span className="inline-flex rounded-md border border-critical-border bg-critical-soft px-2 py-0.5 text-[11px] font-semibold text-critical">Draft – some sites not locked</span></div> : null}
        <ScrollTable maxHeight="360px">
          <thead><tr>{preview?.header.map((h) => <Th key={h}>{h}</Th>)}</tr></thead>
          <tbody>
            {(preview?.body || []).map((row, i) => <tr key={i}>{row.map((cell, j) => <Td key={j}>{cell}</Td>)}</tr>)}
            {!preview?.body?.length ? <tr><Td className="text-ink-muted">No rows for the selected forms.</Td></tr> : null}
          </tbody>
        </ScrollTable>
      </Modal>
    </div>
  );
}

function FileRow({ name, fmt, onClick }) {
  return (
    <button type="button" onClick={onClick} className="mb-2 flex w-full items-center justify-between rounded-control border border-border px-3 py-2 text-left text-xs hover:border-accent">
      <span>{name}</span>
      <span className="rounded-md border border-border px-2 py-0.5 text-[10px] font-semibold text-ink-secondary">{fmt}</span>
    </button>
  );
}

function fromAttendance(row) {
  const start = Number(row.salary_cycle_start_day) || 1;
  return {
    id: Number(row.id),
    name: row.site_name || "Site",
    div: row.site_type === "Safety" ? "Safety" : "Fire",
    oc: "",
    pe: row.contract_details || "",
    state: "",
    addr: row.location || "",
    nature: row.site_type === "Safety" ? "Safety services" : "Fire services",
    cyc: start === 1 ? "first" : "mid",
    cday: start,
    day: Number(row.salary_cycle_end_day) || 7,
    forms: [],
  };
}

export function SiteSetupView() {
  const { state, setUi, updateSite, toggleForm, toggleSiteFormula, syncSite } = usePayrollDemo();
  const division = state.ui.setupDiv || "Fire";
  const [attendanceSites, setAttendanceSites] = useState([]);
  const [formulaQuery, setFormulaQuery] = useState("");
  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => { if (!cancel) setAttendanceSites(Array.isArray(rows) ? rows : []); })
      .catch((err) => console.error("Site set-up could not load attendance sites", err));
    return () => { cancel = true; };
  }, []);
  const divisionSites = attendanceSites.filter((row) => row.site_type === division);
  const picked = divisionSites.find((row) => Number(row.id) === Number(state.ui.setupSite)) || divisionSites[0] || null;
  const saved = picked ? siteOf(state, picked.id) : null;
  const site = picked ? { ...fromAttendance(picked), ...(saved || {}) } : null;
  const entry = site ? state.siteMap[site.id] : null;
  const earnings = entry ? layout(state, site.id).filter((c) => c.type === "Earning") : [];
  const salary = entry ? earnings.filter((c) => entry[c.id]?.sh !== "alw").length : 0;
  const alw = earnings.length - salary;
  const set = (fields) => updateSite(site.id, { ...site, ...fields });
  const formulaQ = formulaQuery.trim().toLowerCase();
  const formulaBook = state.formulaBook || [];
  const siteFormulas = formulaBook.filter((row) => !formulaQ || row.name.toLowerCase().includes(formulaQ) || String(row.formula || "").toLowerCase().includes(formulaQ));
  const selectedFormulas = site ? formulaBook.filter((row) => (site.formulaIds || []).includes(row.id)) : [];
  if (!site) {
    return <p className="text-xs text-ink-secondary">No {DIV[division]} sites are in attendance yet.</p>;
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-xs text-ink-secondary">{DIV[division]} · {divisionSites.length} attendance {divisionSites.length === 1 ? "site" : "sites"}. Payroll reads these when the site is selected. Changes apply to unlocked runs.</p>
        <SecondaryButton onClick={syncSite}>Sync sites from HR attendance</SecondaryButton>
      </div>
      <SectionCard title="Site details">
        <div className="flex flex-wrap gap-3">
          <Field label="Site">
            <select className={inputClass()} value={site.id} onChange={(e) => setUi((ui) => ({ ...ui, setupSite: Number(e.target.value) }))}>
              {divisionSites.map((item) => <option key={item.id} value={item.id}>{item.site_name}</option>)}
            </select>
          </Field>
          <Field label="OC number"><input className={inputClass()} value={site.oc || ""} onChange={(e) => set({ oc: e.target.value })} placeholder="e.g. OC-2041" /></Field>
          <Field label="Principal employer"><input className={inputClass()} value={site.pe || ""} onChange={(e) => set({ pe: e.target.value })} /></Field>
          <Field label="State">
            <select className={inputClass()} value={site.state} onChange={(e) => set({ state: e.target.value })}>
              {state.states.map((item) => <option key={item.code}>{item.n}</option>)}
            </select>
          </Field>
          <Field label="Nature of work"><input className={inputClass()} value={site.nature || ""} onChange={(e) => set({ nature: e.target.value })} /></Field>
        </div>
        <div className="mt-3">
          <Field label="Site address"><input className={`${inputClass()} w-full`} value={site.addr || ""} onChange={(e) => set({ addr: e.target.value })} /></Field>
        </div>
      </SectionCard>
      <SectionCard title="Site formulas">
        <p className="mb-3 text-xs text-ink-secondary">Selected site: <b className="text-ink">{site.name}</b>. Tick a formula on the left. It appears on the right for this site. New formulas from Formula master show on the left.</p>
        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-semibold text-ink">Formulas</p>
            <input
              className={`${inputClass()} mb-3 w-full`}
              value={formulaQuery}
              onChange={(e) => setFormulaQuery(e.target.value)}
              placeholder="Search component or formula"
              aria-label="Search component or formula"
            />
            <ScrollTable maxHeight="280px">
              <thead>
                <tr>
                  <Th className="w-10">Use</Th>
                  <Th>Component</Th>
                  <Th>Formula</Th>
                </tr>
              </thead>
              <tbody>
                {siteFormulas.map((row) => (
                  <tr key={row.id}>
                    <Td>
                      <input
                        type="checkbox"
                        checked={(site.formulaIds || []).includes(row.id)}
                        onChange={() => toggleSiteFormula(site.id, row.id, site)}
                        aria-label={`Use ${row.name}`}
                      />
                    </Td>
                    <Td>{row.name}</Td>
                    <Td>{row.formula}</Td>
                  </tr>
                ))}
                {!siteFormulas.length ? <tr><td colSpan={3} className="px-2.5 py-3 text-xs text-ink-muted">{formulaQ ? "No formulas match that search." : "No formulas yet. Add one in Formula master."}</td></tr> : null}
              </tbody>
            </ScrollTable>
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold text-ink">Selected for {site.name}</p>
            <p className="mb-3 text-xs text-ink-secondary">{selectedFormulas.length} {selectedFormulas.length === 1 ? "formula" : "formulas"}</p>
            <ScrollTable maxHeight="280px">
              <thead>
                <tr>
                  <Th>Component</Th>
                  <Th>Formula</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {selectedFormulas.map((row) => (
                  <tr key={row.id}>
                    <Td>{row.name}</Td>
                    <Td>{row.formula}</Td>
                    <Td>
                      <button type="button" className="text-[11px] font-semibold text-critical" onClick={() => toggleSiteFormula(site.id, row.id, site)}>Remove</button>
                    </Td>
                  </tr>
                ))}
                {!selectedFormulas.length ? <tr><td colSpan={3} className="px-2.5 py-3 text-xs text-ink-muted">No formulas selected for {site.name}.</td></tr> : null}
              </tbody>
            </ScrollTable>
            <div className="mt-3">
              <PrimaryButton onClick={() => updateSite(site.id, { ...site, formulaIds: selectedFormulas.map((row) => row.id) })}>Save</PrimaryButton>
            </div>
          </div>
        </div>
      </SectionCard>
      <SectionCard title="Pay calculation">
        <div className="flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-2"><input type="radio" checked={site.cyc !== "mid"} onChange={() => set({ cyc: "first" })} /> Starts from the 1st (1st to month end)</label>
          <label className="flex items-center gap-2"><input type="radio" checked={site.cyc === "mid"} onChange={() => set({ cyc: "mid" })} /> Mid-month cycle</label>
        </div>
        {site.cyc === "mid" ? (
          <div className="mt-3">
            <Field label="Cycle starts on day">
              <select className={inputClass()} value={site.cday} onChange={(e) => set({ cday: Number(e.target.value) })}>
                {Array.from({ length: 27 }, (_, i) => i + 2).map((d) => <option key={d}>{d}</option>)}
              </select>
            </Field>
          </div>
        ) : null}
        <p className="mt-2 text-xs text-ink-secondary">Current cycle: <b>{cycleText(site)}</b></p>
        <div className="mt-3">
          <Field label="Salary payment day (every month)">
            <input className={inputClass()} type="number" min="1" max="31" value={site.day} onChange={(e) => set({ day: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })} />
          </Field>
        </div>
      </SectionCard>
      <SectionCard title="Compliance forms and sheets for this site">
        <div className="grid gap-2 sm:grid-cols-2">
          {FORMS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={(site.forms || []).includes(key)} onChange={() => toggleForm(site.id, key)} />
              {label}
            </label>
          ))}
        </div>
      </SectionCard>
      <SectionCard title="What Process payroll will use">
        <p className="text-xs text-ink-secondary">{salary} salary-sheet earnings and {alw} allowance-sheet components are set for {site.name}. Change them in Formula master.</p>
        <div className="mt-3 flex gap-2">
          <SecondaryButton onClick={() => { setUi((ui) => ({ ...ui, formulaSite: site.id })); window.location.assign("/app/hr/payroll/salary/formulas"); }}>Open site components</SecondaryButton>
          <PrimaryButton onClick={() => {
            if (site.oc && !/^OC-\d{3,}$/i.test(site.oc)) { toast.warning("OC number should look like OC-2041."); return; }
            if (!site.pe || !site.state) { toast.warning("Principal employer and state are required."); return; }
            toast.success("Site set-up saved.");
          }}>Save</PrimaryButton>
        </div>
      </SectionCard>
    </div>
  );
}

export function FormulaView() {
  const demo = usePayrollDemo();
  const { state, setUi } = demo;
  const division = state.ui.formulaDiv || "Fire";
  const siteId = state.ui.formulaSite || 0;
  const [edit, setEdit] = useState(null);
  const [editor, setEditor] = useState(null);
  const [query, setQuery] = useState("");
  const [attendanceSites, setAttendanceSites] = useState([]);

  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => { if (!cancel) setAttendanceSites(Array.isArray(rows) ? rows : []); })
      .catch((err) => console.error("Formula master could not load attendance sites", err));
    return () => { cancel = true; };
  }, []);

  const divisionSites = attendanceSites.filter((row) => row.site_type === division);
  const picked = divisionSites.find((row) => Number(row.id) === Number(siteId)) || null;
  const showSite = Boolean(picked && state.siteMap[Number(picked.id)]);
  const workSiteId = showSite ? Number(picked.id) : 0;
  const q = query.trim().toLowerCase();
  const book = (state.formulaBook || []).filter((row) => !q || row.name.toLowerCase().includes(q) || String(row.formula || "").toLowerCase().includes(q));
  const ordered = workSiteId ? layout(state, workSiteId).concat(state.components.filter((c) => c.type !== "Total" && !state.siteMap[workSiteId][c.id]?.on)) : state.components;
  const visible = (workSiteId ? state.components.filter((c) => state.siteMap[workSiteId].ord.includes(c.id)).sort((a, b) => state.siteMap[workSiteId].ord.indexOf(a.id) - state.siteMap[workSiteId].ord.indexOf(b.id)) : state.components)
    .filter((c) => !q || c.name.toLowerCase().includes(q) || String(ruleSummary(state, workSiteId, c) || "").toLowerCase().includes(q));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <input
          className={`${inputClass()} min-w-[220px] flex-1`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search component or formula"
          aria-label="Search component or formula"
        />
        <Field label="Site">
          <select className={inputClass()} value={picked ? picked.id : 0} onChange={(e) => setUi((ui) => ({ ...ui, formulaSite: Number(e.target.value) }))}>
            <option value={0}>Standard list</option>
            {divisionSites.map((site) => <option key={site.id} value={site.id}>{site.site_name}</option>)}
          </select>
        </Field>
        <PrimaryButton onClick={() => setEditor({ mode: "add" })}>Add formula</PrimaryButton>
      </div>
      <p className="text-xs text-ink-secondary">
        {DIV[division]} · {divisionSites.length} attendance {divisionSites.length === 1 ? "site" : "sites"}. The standard list is the same on HR Fire and HR Safety.
        {picked && !showSite ? ` ${picked.site_name} uses this standard list.` : ""}
      </p>
      {showSite ? (
        <div className="flex flex-wrap justify-end gap-2">
          <SecondaryButton onClick={() => demo.resetSiteLayout(workSiteId)}>Reset to standard</SecondaryButton>
          <PrimaryButton onClick={() => demo.saveLayout(workSiteId)}>Save site components</PrimaryButton>
        </div>
      ) : null}
      {showSite && state.siteMap[workSiteId]?.saved ? <p className="text-xs text-ink-muted">Saved {state.siteMap[workSiteId].saved}</p> : null}
      <SectionCard title={showSite ? (picked.site_name || siteOf(state, workSiteId)?.name) : "Standard list"}>
        {!showSite ? (
          <ScrollTable maxHeight="560px">
            <thead>
              <tr>
                <Th>Component</Th>
                <Th>Formula</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {book.map((row) => (
                <tr key={row.id}>
                  <Td>{row.name}</Td>
                  <Td>{row.formula}</Td>
                  <Td>
                    <span className="flex gap-2 whitespace-nowrap">
                      <SecondaryButton onClick={() => setEditor({ mode: "edit", ...row })}>Edit</SecondaryButton>
                      <button type="button" className="text-[11px] font-semibold text-critical" onClick={() => demo.deleteFormulaRow(row.id)}>Delete</button>
                    </span>
                  </Td>
                </tr>
              ))}
              {!book.length ? <tr><td colSpan={3} className="px-2.5 py-3 text-xs text-ink-muted">{q ? "No formulas match that search." : "No formulas in the standard list."}</td></tr> : null}
            </tbody>
          </ScrollTable>
        ) : (
        <ScrollTable>
          <thead>
            <tr>
              <Th>Order</Th><Th>Use</Th><Th>Name at this site</Th><Th>Type</Th><Th>Sheet</Th><Th>Calculated as</Th><Th />
            </tr>
          </thead>
          <tbody>
            {visible.map((c) => {
              const en = state.siteMap[workSiteId][c.id] || { on: true, label: "", rule: null, sh: c.sh };
              const total = c.type === "Total";
              return (
                <tr key={c.id} className={total ? "bg-surface-sunken font-semibold" : en.on ? "" : "opacity-50"}>
                  <Td>{total || c.id === "EBASIC" ? "" : <span className="whitespace-nowrap"><button type="button" className="mr-1" onClick={() => demo.moveComponent(workSiteId, c.id, -1)}>↑</button><button type="button" onClick={() => demo.moveComponent(workSiteId, c.id, 1)}>↓</button></span>}</Td>
                  <Td><input type="checkbox" checked={en.on || total} disabled={total} onChange={() => demo.toggleComponent(workSiteId, c.id)} /></Td>
                  <Td>
                    <input className={inputClass()} disabled={total} defaultValue={en.label || c.name} key={`${workSiteId}-${c.id}-${en.label || c.name}`} onBlur={(e) => demo.renameComponent(workSiteId, c.id, e.target.value)} />
                    {en.label && en.label !== c.name ? <div className="text-[11px] text-ink-muted">Standard name: {c.name}</div> : null}
                  </Td>
                  <Td>{c.type}</Td>
                  <Td>{c.type === "Earning" && c.id !== "EBASIC" ? (
                    <select className={inputClass()} value={en.sh === "alw" ? "alw" : "sal"} onChange={(e) => demo.setSheet(workSiteId, c.id, e.target.value)}>
                      <option value="sal">Salary sheet</option><option value="alw">Allowances sheet</option>
                    </select>
                  ) : "–"}</Td>
                  <Td>{ruleSummary(state, workSiteId, c)}{en.rule ? <div className="text-[11px] text-accent">site formula</div> : null}</Td>
                  <Td>{(en.rule || c.rule)?.k === "sys" ? <span className="text-ink-muted">Automatic</span> : <SecondaryButton onClick={() => setEdit(c)}>Edit formula</SecondaryButton>}</Td>
                </tr>
              );
            })}
            {!visible.length ? <tr><td colSpan={7} className="px-2.5 py-3 text-xs text-ink-muted">No components match that search.</td></tr> : null}
          </tbody>
        </ScrollTable>
        )}
      </SectionCard>
      <SectionCard title="Change log">
        {(state.log || []).slice(0, 8).map((row, i) => <div key={i} className="border-b border-divider py-1.5 text-xs">{row.t} · {row.text}</div>)}
        {!state.log?.length ? <p className="text-xs text-ink-muted">Changes are recorded here.</p> : null}
      </SectionCard>
      <FormulaModal state={state} siteId={workSiteId} component={edit} onClose={() => setEdit(null)} onSave={(rule) => { demo.saveRule(workSiteId, edit.id, rule); setEdit(null); }} />
      <FormulaEditor
        open={Boolean(editor)}
        mode={editor?.mode === "edit" ? "edit" : "add"}
        row={editor?.mode === "edit" ? editor : null}
        catalog={state.formulaBook || []}
        onClose={() => setEditor(null)}
        onSave={(fields) => {
          if (editor?.mode === "edit") demo.saveFormulaRow(editor.id, { ...fields, sites: editor.sites || "" });
          else demo.addFormulaRow({ ...fields, sites: "" });
          setEditor(null);
        }}
      />
      {void ordered}
    </div>
  );
}

const CALC_KEYS = [
  [{ label: "C", action: "clear" }, { label: "(", insert: "(" }, { label: ")", insert: ")" }, { label: "⌫", action: "back" }],
  [{ label: "7", insert: "7" }, { label: "8", insert: "8" }, { label: "9", insert: "9" }, { label: "÷", insert: " / ", op: true }],
  [{ label: "4", insert: "4" }, { label: "5", insert: "5" }, { label: "6", insert: "6" }, { label: "×", insert: " * ", op: true }],
  [{ label: "1", insert: "1" }, { label: "2", insert: "2" }, { label: "3", insert: "3" }, { label: "−", insert: " - ", op: true }],
  [{ label: "0", insert: "0" }, { label: ".", insert: "." }, { label: "%", insert: "%", op: true }, { label: "+", insert: " + ", op: true }],
];

function FormulaEditor({ open, mode, row, catalog, onClose, onSave }) {
  const [name, setName] = useState("");
  const [formula, setFormula] = useState("");
  const [query, setQuery] = useState("");
  const [amounts, setAmounts] = useState({});
  const [activePart, setActivePart] = useState("");
  const [dropOver, setDropOver] = useState(false);
  const [picked, setPicked] = useState([]);
  const [replaceIndex, setReplaceIndex] = useState(null);
  const formulaRef = useRef(null);
  const editing = mode === "edit";

  useEffect(() => {
    if (!open) return;
    setName(row?.name || "");
    setFormula(row?.formula || "");
    setQuery("");
    setAmounts({});
    setActivePart("");
    setDropOver(false);
    setReplaceIndex(null);
    setPicked(row?.formula ? [{ id: row.id, name: row.name || "Formula", formula: row.formula }] : []);
  }, [open, row]);

  const calc = useMemo(() => evaluateFormula(formula, amounts), [formula, amounts]);
  const q = query.trim().toLowerCase();
  const key = formulaKey(formula);
  const existing = key
    ? catalog.filter((item) => item.id !== row?.id && formulaKey(item.formula) === key)
    : [];
  const savedMatch = Boolean(key && catalog.some((item) => formulaKey(item.formula) === key));
  const matches = catalog.filter((item) => !q || item.name.toLowerCase().includes(q) || String(item.formula || "").toLowerCase().includes(q));

  const placeFormula = (next, pos) => {
    setFormula(next);
    requestAnimationFrame(() => {
      const node = formulaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(pos, pos);
    });
  };

  const insertIntoFormula = (text) => {
    const el = formulaRef.current;
    const start = el ? el.selectionStart : formula.length;
    const end = el ? el.selectionEnd : formula.length;
    placeFormula(`${formula.slice(0, start)}${text}${formula.slice(end)}`, start + text.length);
  };

  const backspaceFormula = () => {
    const el = formulaRef.current;
    const start = el ? el.selectionStart : formula.length;
    const end = el ? el.selectionEnd : formula.length;
    if (start !== end) {
      placeFormula(`${formula.slice(0, start)}${formula.slice(end)}`, start);
      return;
    }
    if (!start) return;
    placeFormula(`${formula.slice(0, start - 1)}${formula.slice(start)}`, start - 1);
  };

  const amountTarget = calc.names.includes(activePart) ? activePart : (calc.names[0] || "");

  useEffect(() => {
    if (amountTarget && amountTarget !== activePart) setActivePart(amountTarget);
  }, [amountTarget, activePart]);

  const typeAmount = (ch) => {
    setAmounts((prev) => {
      const cur = String(prev[amountTarget] ?? "");
      if (ch === "." && cur.includes(".")) return prev;
      const next = cur === "0" && ch !== "." ? ch : `${cur}${ch}`;
      return { ...prev, [amountTarget]: next };
    });
  };

  const pressKey = (key) => {
    const writesAmount = Boolean(amountTarget) && !key.op && key.insert !== "(" && key.insert !== ")";
    if (key.action === "clear") {
      if (writesAmount) setAmounts((prev) => ({ ...prev, [amountTarget]: "" }));
      else placeFormula("", 0);
      return;
    }
    if (key.action === "back") {
      if (writesAmount) setAmounts((prev) => ({ ...prev, [amountTarget]: String(prev[amountTarget] ?? "").slice(0, -1) }));
      else backspaceFormula();
      return;
    }
    if (writesAmount) {
      typeAmount(key.insert);
      return;
    }
    if (key.op && String(formula).trim()) {
      const symbol = key.label === "×" ? "*" : key.label === "÷" ? "/" : key.label === "−" ? "-" : key.label === "%" ? "%" : "+";
      setFormula((current) => `${String(current || "").trim().replace(/\s+[+\-*/%]\s*$/, "")} ${symbol}`);
      return;
    }
    insertIntoFormula(key.insert);
  };

  const asPiece = (text) => {
    const expr = formulaExpression(text) || String(text || "").trim();
    if (!expr) return "";
    return /[+\-*/]/.test(expr) ? `(${expr})` : expr;
  };

  const joinPieces = (list) => list.map((item, index) => {
    const piece = asPiece(item.formula);
    if (!piece) return "";
    if (index === 0) return piece;
    return `${item.join || "+"} ${piece}`;
  }).filter(Boolean).join(" ");

  const addFormulaPiece = (piece, item) => {
    const next = asPiece(piece);
    if (!next) return;
    if (replaceIndex != null && picked[replaceIndex]) {
      const list = picked.map((row, index) => (index === replaceIndex ? { ...row, ...(item || {}), formula: piece } : row));
      setPicked(list);
      setFormula(joinPieces(list));
      setReplaceIndex(null);
      setActivePart("");
      return;
    }
    const baseNow = String(formula || "").trim();
    const chosen = (baseNow.match(/([+\-*/%])\s*$/) || [])[1] || "+";
    const entry = { ...(item || {}), id: item?.id || `d${Date.now()}`, name: item?.name || "Formula", formula: piece, join: chosen };
    setPicked((list) => [...list, entry]);
    setFormula((current) => {
      const base = String(current || "").trim();
      if (!base) return next;
      if (/[+\-*/%]\s*$/.test(base)) return `${base.replace(/\s+$/, "")} ${next}`;
      return `${base} ${chosen} ${next}`;
    });
    setActivePart("");
  };

  const removePicked = (index) => {
    const list = picked.filter((_, i) => i !== index);
    setPicked(list);
    setFormula(joinPieces(list));
    setReplaceIndex(null);
    setActivePart("");
  };

  const useRow = (item) => {
    if (!name.trim()) setName(item.name || "");
    if (!formula.trim() && replaceIndex == null) {
      setPicked([item]);
      setFormula(asPiece(item.formula));
      setActivePart("");
      return;
    }
    addFormulaPiece(item.formula, item);
  };

  const save = () => {
    if (!name.trim() || !formula.trim()) {
      toast.warning("Enter a component name and a formula.");
      return;
    }
    if (existing.length) {
      const who = existing.map((item) => item.name).filter((value, index, list) => list.indexOf(value) === index).join(", ");
      toast.warning(`This formula already exists for ${who}. Change it to save a new one.`);
      return;
    }
    onSave({ name: name.trim(), formula: formula.trim() });
  };

  return (
    <Modal
      open={open}
      title={editing ? "Edit formula" : "Add formula"}
      onClose={onClose}
      widthClass="max-w-5xl"
      footer={(
        <div className="flex justify-end gap-2">
          <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
          <PrimaryButton onClick={save}>{existing.length ? "Formula already exists" : editing ? "Save" : "Add formula"}</PrimaryButton>
        </div>
      )}
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">Components</h3>
          <div className="mt-2">
            <Field label="Component name">
              <input className={`${inputClass()} w-full`} value={name} onChange={(e) => setName(e.target.value)} placeholder="New name, or the component you pick" />
            </Field>
          </div>
          <input className={`${inputClass()} mt-2 w-full`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search component or formula" aria-label="Search component or formula" />
          <p className="mt-2 text-[11px] text-ink-muted">Choose the first formula, press + − × ÷ or % on the calculator, then choose the second formula.</p>
          <div className="mt-2 max-h-[220px] space-y-1 overflow-auto pr-0.5">
            {matches.map((item) => {
              const same = key && formulaKey(item.formula) === key;
              return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/plain", item.formula || "");
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  className={`cursor-grab rounded-control border px-2 py-1.5 active:cursor-grabbing ${same ? "border-warning-border bg-warning-soft" : "border-border"}`}
                >
                  <button type="button" onClick={() => useRow(item)} className="block w-full text-left">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-ink">{item.name}</span>
                      {same ? <span className="text-[10px] font-semibold text-warning">Existing</span> : null}
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-ink-secondary">{item.formula}</div>
                  </button>
                </div>
              );
            })}
            {!matches.length ? <p className="px-1 py-3 text-[11px] text-ink-muted">No component matches that search.</p> : null}
          </div>
          <h3 className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">Formula</h3>
          <textarea
            ref={formulaRef}
            className={`mt-2 min-h-[72px] w-full rounded-control border bg-surface px-3 py-2 text-left text-xs text-ink font-mono ${dropOver ? "border-accent ring-2 ring-accent" : "border-border"}`}
            value={formula}
            onChange={(e) => setFormula(e.target.value)}
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDropOver(true); }}
            onDragLeave={() => setDropOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDropOver(false);
              addFormulaPiece(e.dataTransfer.getData("text/plain"));
            }}
            placeholder="The formula you are building"
            rows={3}
            aria-label="Formula"
          />
          <h3 className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">Selected formulas</h3>
          <div className="mt-2 space-y-1">
            {picked.map((item, index) => (
              <div key={`${item.id}-${index}`} className={`flex items-start gap-2 rounded-control border px-2 py-1.5 ${replaceIndex === index ? "border-accent bg-accent-soft" : "border-border"}`}>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setReplaceIndex(index)}>
                  <span className="text-xs font-semibold text-ink">{index + 1}. {item.name}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-ink-secondary">{item.formula}</span>
                </button>
                <button type="button" className="shrink-0 text-[11px] font-semibold text-critical" onClick={() => removePicked(index)}>Remove</button>
              </div>
            ))}
            {!picked.length ? <p className="text-[11px] text-ink-muted">Selected formulas show here. Remove one, or click it and pick another to change it.</p> : null}
          </div>
        </section>
        <section className="rounded-card border border-border bg-surface-sunken p-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">Amounts</h3>
          {calc.names.length ? (
            <div className="mt-2 grid gap-2">
              {calc.names.map((part) => (
                <Field key={part} label={part}>
                  <input
                    className={`${inputClass()} w-full text-right tabular-nums ${part === amountTarget ? "border-accent ring-1 ring-accent" : ""}`}
                    type="number"
                    step="0.01"
                    placeholder="0"
                    value={amounts[part] ?? ""}
                    onFocus={() => setActivePart(part)}
                    onChange={(e) => { setActivePart(part); setAmounts((prev) => ({ ...prev, [part]: e.target.value })); }}
                  />
                </Field>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-[11px] text-ink-muted">Choose a formula. Each part, including when two formulas are added, gets an amount here.</p>
          )}
          <h3 className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">Result</h3>
          <div className="mt-1 rounded-control border border-border bg-surface px-3 py-3 text-right">
            <p className="text-2xl font-semibold tabular-nums text-ink-strong">{calc.ready ? formatFormulaAmount(calc.result) : "—"}</p>
            {amountTarget ? <p className="mt-1 text-[11px] text-ink-secondary">Amount for {amountTarget}: {amounts[amountTarget] || "0"}</p> : null}
            {calc.error ? <p className="mt-1 text-[11px] text-critical">{calc.error}</p> : null}
            {calc.round && calc.ready ? <p className="mt-1 text-[11px] text-ink-muted">Rounded off</p> : null}
          </div>
          {existing.length ? (
            <div className="mt-2 rounded-control border border-warning-border bg-warning-soft px-2 py-1.5">
              <p className="text-[11px] font-semibold text-warning">Existing formula</p>
              {existing.map((item) => (
                <p key={item.id} className="mt-0.5 text-[11px] text-ink"><span className="font-semibold">{item.name}</span> · {item.formula}</p>
              ))}
            </div>
          ) : savedMatch ? <p className="mt-1 text-[11px] text-ink-muted">Existing formula. Enter the amounts on the calculator to check the result.</p> : formula.trim() ? <p className="mt-1 text-[11px] text-ink-muted">This is a new formula. Enter the amounts and check the result above.</p> : null}
          <h3 className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">Calculator</h3>
          <p className="mt-1 text-[11px] text-ink-muted">Numbers enter the selected amount. After the first formula, + − × ÷ % sets how the next formula is added.</p>
          <div className="mt-2 grid grid-cols-4 gap-2">
            {CALC_KEYS.flat().map((key) => (
              <button
                key={key.label}
                type="button"
                onClick={() => pressKey(key)}
                className={`h-12 rounded-control border text-sm font-semibold ${key.op ? "border-accent bg-accent-soft text-accent" : key.action ? "border-border bg-surface text-ink-secondary" : "border-border bg-surface text-ink"}`}
              >
                {key.label}
              </button>
            ))}
          </div>
        </section>
      </div>
    </Modal>
  );
}

function FormulaModal({ state, siteId, component, onClose, onSave }) {
  const rule = component ? ((siteId && state.siteMap[siteId][component.id].rule) || component.rule) : { k: "fix" };
  const [kind, setKind] = useState(rule.k === "x" || rule.k === "expr" ? "x" : rule.k || "fix");
  const [amount, setAmount] = useState(rule.a || 0);
  const [prorata, setProrata] = useState(Boolean(rule.pr));
  const [percent, setPercent] = useState(rule.p || 0);
  const [cap, setCap] = useState(rule.cap || "");
  const [expr, setExpr] = useState(rule.x || "");
  const [of, setOf] = useState(rule.of || []);
  const [error, setError] = useState("");
  const above = component ? (siteId ? layout(state, siteId) : state.components).filter((c) => c.id !== component.id).slice(0, Math.max(0, (siteId ? layout(state, siteId) : state.components).findIndex((c) => c.id === component.id))) : [];
  React.useEffect(() => {
    if (!component) return;
    const next = (siteId && state.siteMap[siteId][component.id].rule) || component.rule || { k: "fix" };
    setKind(next.k === "x" || next.k === "expr" ? "x" : next.k || "fix");
    setAmount(next.a || 0);
    setProrata(Boolean(next.pr));
    setPercent(next.p || 0);
    setCap(next.cap || "");
    setExpr(next.x || "");
    setOf(next.of || []);
    setError("");
  }, [component, siteId]);
  return (
    <Modal open={Boolean(component)} title={component ? `${componentName(state, siteId, component.id)} · ${siteId ? siteOf(state, siteId)?.name : "standard"}` : ""} onClose={onClose} widthClass="max-w-lg" footer={<div className="flex justify-end gap-2"><SecondaryButton onClick={onClose}>Cancel</SecondaryButton><PrimaryButton onClick={() => {
      if (kind === "fix") onSave({ k: "fix", a: Number(amount) || 0, pr: prorata ? 1 : 0 });
      else if (kind === "pct") {
        if (!of.length) { setError("Tick at least one component placed above this one."); return; }
        const next = { k: "pct", of, p: Number(percent) || 0 };
        if (Number(cap)) next.cap = Number(cap);
        onSave(next);
      } else {
        const err = exprError(expr);
        if (err) { setError(err); return; }
        onSave({ k: "x", x: expr.trim() });
      }
    }}>Save</PrimaryButton></div>}>
      <Field label="Calculated as">
        <select className={inputClass()} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="fix">Fixed amount</option>
          <option value="pct">Percentage of other components</option>
          <option value="x">Custom expression</option>
        </select>
      </Field>
      {kind === "fix" ? <div className="mt-3 flex flex-wrap items-end gap-3"><Field label="Amount (₹)"><input className={inputClass()} type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={prorata} onChange={(e) => setProrata(e.target.checked)} /> Pro-rata by paid days</label></div> : null}
      {kind === "pct" ? (
        <div className="mt-3 space-y-2">
          <div className="flex gap-3"><Field label="Percentage"><input className={inputClass()} type="number" step="0.01" value={percent} onChange={(e) => setPercent(e.target.value)} /></Field><Field label="Base limit (₹, optional)"><input className={inputClass()} type="number" value={cap} onChange={(e) => setCap(e.target.value)} /></Field></div>
          <p className="text-[11px] text-ink-muted">Only components placed above this one can be used, so the formula cannot refer to itself or to a later row.</p>
          {above.filter((c) => c.type !== "Employer").map((c) => (
            <label key={c.id} className="mr-3 inline-flex items-center gap-1 text-xs"><input type="checkbox" checked={of.includes(c.id)} onChange={(e) => setOf(e.target.checked ? [...of, c.id] : of.filter((id) => id !== c.id))} />{componentName(state, siteId, c.id)}</label>
          ))}
        </div>
      ) : null}
      {kind === "x" ? (
        <div className="mt-3">
          <Field label="Expression"><input className={`${inputClass()} w-full`} value={expr} onChange={(e) => { setExpr(e.target.value); setError(exprError(e.target.value)); }} placeholder="v.EBASIC*0.1" /></Field>
          <p className="mt-1 text-[11px] text-ink-muted">Use v.CODE, base, ratio, and R.pfEE. {error ? <span className="text-critical">{error}</span> : "Expression is ready."}</p>
        </div>
      ) : null}
    </Modal>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function StatutoryView() {
  const demo = usePayrollDemo();
  const { state, setUi } = demo;
  const tab = state.ui.statTab || "c";
  const [draft, setDraft] = useState(state.rates);
  React.useEffect(() => setDraft(state.rates), [state.rates]);
  const query = (state.ui.statQuery || "").toLowerCase();
  const list = state.states.filter((s) => s.n.toLowerCase().includes(query) || s.code.toLowerCase().includes(query));
  const current = state.states.find((s) => s.n === state.ui.statState) || state.states[0];
  const sitesIn = (name) => state.sites.filter((s) => s.state === name).length;
  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-secondary">PF and ESI rates, professional tax and labour welfare fund by state, and the rates each site follows. Verify against the latest government notification before saving. Every save keeps an effective-from date and does not erase older versions.</p>
      <div className="flex gap-2 border-b border-border">
        {[["c", "Central rates and states"], ["s", "Site-wise rates"]].map(([id, label]) => (
          <button key={id} type="button" className={`px-3 py-2 text-xs ${tab === id ? "border-b-2 border-accent font-semibold text-accent" : "text-ink-secondary"}`} onClick={() => setUi((ui) => ({ ...ui, statTab: id }))}>{label}</button>
        ))}
      </div>
      {tab === "c" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            <KpiTile label="States in master" value={state.states.length} sub={`${state.states.filter((s) => sitesIn(s.n)).length} with active sites`} />
            <KpiTile label="Professional tax" value={`${state.states.filter((s) => s.pt).length} states`} />
            <KpiTile label="Labour welfare fund" value={`${state.states.filter((s) => s.lwf).length} states`} />
            <KpiTile label="Last updated" value={state.ratesSaved || "Not yet saved"} sub={state.rates.effectiveFrom} />
          </div>
          <SectionCard title="Central rates" right={<PrimaryButton onClick={() => demo.saveRates(draft)}>Save changes</PrimaryButton>}>
            <p className="mb-3 text-xs text-warning">Verify against the latest government notification before saving. Starting values are not a filing instruction.</p>
            <div className="grid gap-4 lg:grid-cols-2">
              <RateGrid title="Provident Fund" draft={draft} setDraft={setDraft} fields={[["pfEE", "Employee share", "%"], ["pfEPF", "Employer EPF", "%"], ["eps", "Employer EPS", "%"], ["edli", "EDLI", "%"], ["adm", "Admin charges", "%"], ["ceil", "Wage ceiling", "₹"]]} />
              <RateGrid title="ESI" draft={draft} setDraft={setDraft} fields={[["esiEE", "Employee share", "%"], ["esiER", "Employer share", "%"], ["esiCov", "Coverage: gross up to", "₹"]]} />
            </div>
          </SectionCard>
          <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
            <SectionCard title="States">
              <input className={`${inputClass()} mb-2 w-full`} placeholder="Search state" value={state.ui.statQuery || ""} onChange={(e) => setUi((ui) => ({ ...ui, statQuery: e.target.value }))} />
              <div className="max-h-[420px] space-y-1 overflow-auto">
                {list.map((item) => (
                  <button key={item.code} type="button" onClick={() => setUi((ui) => ({ ...ui, statState: item.n }))} className={`block w-full rounded-control border px-2 py-2 text-left text-xs ${item.n === current.n ? "border-accent bg-accent-soft" : "border-border"}`}>
                    <b>{item.code} · {item.n}</b>
                    <div className="text-[11px] text-ink-muted">{sitesIn(item.n)} sites · {item.pt ? "PT" : "No PT"} · {item.lwf ? "LWF" : "No LWF"}</div>
                  </button>
                ))}
              </div>
            </SectionCard>
            <StateDetail state={state} current={current} demo={demo} />
          </div>
        </>
      ) : <SiteRates state={state} demo={demo} />}
    </div>
  );
}

function RateGrid({ title, draft, setDraft, fields }) {
  return (
    <div>
      <b className="text-xs">{title}</b>
      <div className="mt-2 grid gap-2">
        {fields.map(([key, label, unit]) => (
          <label key={key} className="flex items-center justify-between gap-2 text-xs"><span>{label}</span><span className="flex items-center gap-1"><input className={`${inputClass()} w-24 text-right`} type="number" step="0.01" value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })} /><em className="not-italic text-ink-muted">{unit}</em></span></label>
        ))}
      </div>
    </div>
  );
}

function StateDetail({ state, current, demo }) {
  const update = (fn) => demo.updateStateMaster(current.n, fn);
  return (
    <SectionCard title={current.n}>
      <p className="mb-3 text-xs text-ink-muted">{state.sites.filter((s) => s.state === current.n).map((s) => s.name).join(", ") || "No sites in this state yet"}</p>
      <div className="mb-3 flex items-center justify-between">
        <b className="text-xs">Professional tax</b>
        <label className="text-xs"><input type="checkbox" checked={current.pt} onChange={() => update((s) => ({ ...s, pt: !s.pt }))} /> Levied</label>
      </div>
      {current.pt ? (
        <>
          <ScrollTable maxHeight="220px">
            <thead><tr><Th>Gross from</Th><Th>Gross up to</Th><Th num>Tax a month</Th><Th /></tr></thead>
            <tbody>
              {(current.slabs || []).map((slab, i) => (
                <tr key={i}>
                  <Td><input className={inputClass()} type="number" value={slab.f} onChange={(e) => update((s) => ({ ...s, slabs: s.slabs.map((row, n) => n === i ? { ...row, f: Number(e.target.value) } : row) }))} /></Td>
                  <Td><input className={inputClass()} type="number" placeholder="no limit" value={slab.t ?? ""} onChange={(e) => update((s) => ({ ...s, slabs: s.slabs.map((row, n) => n === i ? { ...row, t: e.target.value === "" ? null : Number(e.target.value) } : row) }))} /></Td>
                  <Td num><input className={`${inputClass()} text-right`} type="number" value={slab.a} onChange={(e) => update((s) => ({ ...s, slabs: s.slabs.map((row, n) => n === i ? { ...row, a: Number(e.target.value) } : row) }))} /></Td>
                  <Td><button type="button" className="text-[11px] text-critical" onClick={() => update((s) => ({ ...s, slabs: s.slabs.filter((_, n) => n !== i) }))}>Remove</button></Td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
          <SecondaryButton onClick={() => update((s) => ({ ...s, slabs: [...(s.slabs || []), { f: 0, t: null, a: 0 }] }))}>Add slab</SecondaryButton>
        </>
      ) : <p className="text-xs text-ink-muted">{current.n} does not levy professional tax.</p>}
      <div className="mt-4 mb-2 flex items-center justify-between">
        <b className="text-xs">Labour welfare fund</b>
        <label className="text-xs"><input type="checkbox" checked={current.lwf} onChange={() => update((s) => ({ ...s, lwf: !s.lwf }))} /> Applicable</label>
      </div>
      {current.lwf ? (
        <>
          <div className="mb-2 flex gap-3">
            <Field label="Employee share (₹)"><input className={inputClass()} type="number" value={current.lw.e} onChange={(e) => update((s) => ({ ...s, lw: { ...s.lw, e: Number(e.target.value) } }))} /></Field>
            <Field label="Employer share (₹)"><input className={inputClass()} type="number" value={current.lw.r} onChange={(e) => update((s) => ({ ...s, lw: { ...s.lw, r: Number(e.target.value) } }))} /></Field>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            {MONTHS.map((m) => (
              <label key={m} className="flex items-center gap-1"><input type="checkbox" checked={(current.lw.m || []).includes(m)} onChange={() => update((s) => ({ ...s, lw: { ...s.lw, m: (s.lw.m || []).includes(m) ? s.lw.m.filter((x) => x !== m) : [...(s.lw.m || []), m] } }))} />{m}</label>
            ))}
          </div>
        </>
      ) : <p className="text-xs text-ink-muted">No labour welfare fund in {current.n}.</p>}
    </SectionCard>
  );
}

function SiteRates({ state, demo }) {
  const site = siteOf(state, state.ui.statSite) || state.sites[0];
  const custom = site.rt?.use === "custom";
  const values = custom ? { ...defaultRates(), ...site.rt.v } : state.rates;
  const st = stateOf(state, site);
  const setMode = (mode) => demo.setSiteRates(site.id, mode, mode === "custom" ? { ...state.rates } : null);
  return (
    <>
      <SectionCard title="Site">
        <div className="flex flex-wrap gap-3">
          <Field label="Site">
            <select className={inputClass()} value={site.id} onChange={(e) => demo.setUi((ui) => ({ ...ui, statSite: Number(e.target.value) }))}>
              {state.sites.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <Field label="State">
            <select className={inputClass()} value={site.state} onChange={(e) => demo.updateSite(site.id, { state: e.target.value })}>
              {state.states.map((item) => <option key={item.code}>{item.n}</option>)}
            </select>
          </Field>
        </div>
      </SectionCard>
      <SectionCard title="PF and ESI shares">
        <div className="mb-3 flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-2"><input type="radio" checked={!custom} onChange={() => setMode("central")} /> Use central rates</label>
          <label className="flex items-center gap-2"><input type="radio" checked={custom} onChange={() => setMode("custom")} /> Custom rates for this site</label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {[["pfEE", "Employee PF %"], ["esiEE", "Employee ESI %"], ["esiCov", "ESI coverage ₹"]].map(([key, label]) => (
            <Field key={key} label={label}><input className={inputClass()} type="number" disabled={!custom} value={values[key]} onChange={(e) => demo.setSiteRates(site.id, "custom", { ...values, [key]: Number(e.target.value) })} /></Field>
          ))}
        </div>
      </SectionCard>
      <SectionCard title="Professional tax and LWF">
        <div className="space-y-2 text-xs">
          <label className="flex items-center gap-2"><input type="radio" checked={site.ptOn !== false} onChange={() => demo.setSiteFlag(site.id, "ptOn", true)} /> Professional tax applies ({st.n} slabs{st.pt ? "" : ", but the state is set as not levying PT"})</label>
          <label className="flex items-center gap-2"><input type="radio" checked={site.ptOn === false} onChange={() => demo.setSiteFlag(site.id, "ptOn", false)} /> Not applicable</label>
          <label className="flex items-center gap-2"><input type="radio" checked={site.lwfOn !== false} onChange={() => demo.setSiteFlag(site.id, "lwfOn", true)} /> LWF applies ({st.lwf ? `as per ${st.n}` : "state has no LWF"})</label>
          <label className="flex items-center gap-2"><input type="radio" checked={site.lwfOn === false} onChange={() => demo.setSiteFlag(site.id, "lwfOn", false)} /> Not applicable</label>
        </div>
        <p className="mt-2 text-[11px] text-ink-muted">Current month for LWF is {monthShort(state.month || MONTH)}. Slabs and months are maintained under Central rates and states.</p>
      </SectionCard>
    </>
  );
}
