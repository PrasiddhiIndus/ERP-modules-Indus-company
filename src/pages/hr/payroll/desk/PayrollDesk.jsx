import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Modal, PageTaskHeader, SecondaryButton } from "../../../../components/erpUi";
import { salaryAppPath } from "../salary/salaryNav";
import { alertItems } from "./DashboardView";
import DashboardView from "./DashboardView";
import { EmployeesView, HeldView, LoansView } from "./PeopleViews";
import ProcessView from "./ProcessView";
import { FormulaView, RegistersView, ReportsView, SiteSetupView, StatutoryView } from "./SetupViews";
import { DIV, MONTHS } from "./model";
import { usePayrollDemo } from "./PayrollDemoContext";

const TITLES = {
  dashboard: ["Payroll dashboard", "Bird’s-eye view of salary disbursement"],
  process: ["Process payroll", "Select a site, confirm attendance, then lock the month"],
  loans: ["Loans and advances", "Principal, months, and the monthly recovery"],
  held: ["Held salary and history", "What is held, and what has already been paid"],
  employees: ["Employees", "Personal details, CTC, and the site they work at"],
  reports: ["Reports", "Salary, deductions, overtime, loans, and held salary"],
  compliance: ["Registers and files", "Statutory registers and upload files"],
  setup: ["Site set-up", "Division, pay cycle, and forms for each site"],
  formulas: ["Formula master", "Components and how each site calculates them"],
  masters: ["Statutory master", "PF, ESI, professional tax, and labour welfare fund"],
};

const DIVISION_KEY = { held: "heldDiv", employees: "employeeDiv", reports: "reportDiv", compliance: "regDiv", formulas: "formulaDiv", setup: "setupDiv" };

function DivisionTabs({ value, onChange }) {
  return (
    <div role="tablist" aria-label="Division" className="flex gap-1">
      {["Fire", "Safety"].map((div) => {
        const on = value === div;
        return (
          <button
            key={div}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(div)}
            className={`h-9 rounded-control border px-3 text-xs font-semibold ${on ? "border-accent bg-accent-soft text-accent" : "border-border bg-surface text-ink-secondary"}`}
          >
            {DIV[div]}
          </button>
        );
      })}
    </div>
  );
}

export default function PayrollDesk({ view }) {
  const { state, setMonth, setUi, openSite } = usePayrollDemo();
  const navigate = useNavigate();
  const [notes, setNotes] = useState(false);
  const [title, subtitle] = TITLES[view] || TITLES.dashboard;
  const alerts = alertItems(state);
  return (
    <div className="mx-auto w-full max-w-[1180px] space-y-4">
      <div className="text-[12px] text-ink-muted">
        HR Site <span className="px-1">›</span> Payroll <span className="px-1">›</span> <b className="text-ink">{title}</b>
      </div>
      <PageTaskHeader title={title} subtitle={subtitle}>
        {DIVISION_KEY[view] ? (
          <DivisionTabs
            value={state.ui[DIVISION_KEY[view]] || "Fire"}
            onChange={(div) => setUi((ui) => {
              const next = { ...ui, [DIVISION_KEY[view]]: div };
              if (view === "employees") return { ...next, employeeSite: 0, employeeId: 0 };
              if (view === "reports") return { ...next, reportSite: 0 };
              if (view === "compliance") return { ...next, regSite: 0 };
              if (view === "formulas") return { ...next, formulaSite: 0 };
              if (view === "setup") return { ...next, setupSite: 0 };
              return next;
            })}
          />
        ) : null}
        <select
          className="h-9 rounded-control border border-border bg-surface px-2.5 text-xs"
          value={state.month}
          onChange={(e) => setMonth(e.target.value)}
          aria-label="Payroll month"
        >
          {MONTHS.map((month) => (
            <option key={month}>{month}</option>
          ))}
        </select>
        <SecondaryButton onClick={() => setNotes(true)}>
          Notifications{alerts.length ? ` (${alerts.length})` : ""}
        </SecondaryButton>
      </PageTaskHeader>
      {view === "dashboard" ? <DashboardView /> : null}
      {view === "process" ? <ProcessView /> : null}
      {view === "loans" ? <LoansView /> : null}
      {view === "held" ? <HeldView /> : null}
      {view === "employees" ? <EmployeesView /> : null}
      {view === "reports" ? <ReportsView /> : null}
      {view === "compliance" ? <RegistersView /> : null}
      {view === "setup" ? <SiteSetupView /> : null}
      {view === "formulas" ? <FormulaView /> : null}
      {view === "masters" ? <StatutoryView /> : null}
      <Modal
        open={notes}
        title="Notifications"
        onClose={() => setNotes(false)}
        footer={<div className="flex justify-end"><SecondaryButton onClick={() => setNotes(false)}>Close</SecondaryButton></div>}
      >
        {alerts.length ? alerts.map((alert) => (
          <div key={`${alert.id}-${alert.m}`} className="mb-2 flex items-center justify-between gap-3 rounded-control bg-surface-sunken px-3 py-2 text-xs">
            <span><b>{alert.t}</b><div className="text-ink-muted">{alert.m}</div></span>
            <SecondaryButton onClick={() => { openSite(alert.id); setNotes(false); navigate(salaryAppPath("process")); }}>Open</SecondaryButton>
          </div>
        )) : <p className="text-xs text-ink-muted">Nothing needs attention for this month.</p>}
      </Modal>
    </div>
  );
}
