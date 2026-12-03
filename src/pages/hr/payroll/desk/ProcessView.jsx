import React, { useEffect, useRef, useState } from "react";
import * as XLSX from "xlsx";
import { toast } from "../../../../lib/toast";
import { Modal, PrimaryButton, SecondaryButton, SectionCard } from "../../../../components/erpUi";
import { rupeesInWords } from "../../../../lib/amountInWords";
import { listAllSites, listBankDetails, listPeopleForSites } from "../../../../lib/siteAttendance/siteAttendanceApi";
import { formatRangeLabel, getRange } from "../../../../lib/siteAttendance/salaryCycle";
import { Field, HoldDialog, Money, ScrollTable, StatusPill, Td, Th, inputClass } from "./bits";
import {
  DIV,
  STEPS,
  attendance,
  componentName,
  cycleDays,
  exceptionsFor,
  inr,
  isHeld,
  layout,
  otInfo,
  payableRows,
  rowsFor,
  siteEmployees,
  siteOf,
} from "./model";
import { analyzeFormula, evaluateFormula } from "./formulaCalc";
import { usePayrollDemo } from "./PayrollDemoContext";
import {
  formatEsicForPayslip,
  formatUanForPayslip,
  resolveStatutoryIdsForEmployee,
} from "../../../../lib/employeeStatutoryIds";

const MONTH_INDEX = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function deskStatutoryIds(emp = {}) {
  return resolveStatutoryIdsForEmployee({
    employeeCode: emp.code || emp.employee_code || "",
    uan_no: emp.uanNo || emp.uan_no || "",
    esic_no: emp.ip || emp.esic_no || emp.esicNo || "",
  });
}

function payCycleLabel(row, monthLabel) {
  const [name, yearText] = String(monthLabel || "").split(/\s+/);
  const month = MONTH_INDEX[String(name || "").toLowerCase()] || 10;
  const year = Number(yearText) || 2026;
  try {
    return formatRangeLabel(getRange(year, month, Number(row.salary_cycle_start_day) || 1, Number(row.salary_cycle_end_day) || 31));
  } catch {
    return `Day ${row.salary_cycle_start_day || 1} – day ${row.salary_cycle_end_day || 31}`;
  }
}

function demoDayMarks(index, site) {
  const days = cycleDays(site);
  const wo = Math.min(4, Math.max(0, days));
  const lv = index % 4 === 0 ? 1 : 0;
  const ab = index % 5 === 0 ? 1 : 0;
  const ot = index % 3 === 0 ? 6 : index % 2 === 0 ? 4 : 0;
  const room = Math.max(0, days - wo);
  const leave = Math.min(lv, room);
  const absent = Math.min(ab, Math.max(0, room - leave));
  return {
    pres: Math.max(0, days - absent - leave - wo),
    lv: leave,
    wo,
    ab: absent,
    ot,
    paid: Math.max(0, days - absent),
  };
}

function mapAttendanceSite(row, monthLabel) {
  const start = Number(row.salary_cycle_start_day) || 1;
  const end = Number(row.salary_cycle_end_day) || 31;
  const startText = row.contract_start || "";
  const endText = row.contract_end || "";
  return {
    id: Number(row.id),
    name: row.site_name || "Site",
    div: row.site_type === "Safety" ? "Safety" : "Fire",
    att: 1,
    at: "",
    hold: false,
    holdR: "",
    oc: "",
    pe: row.contract_details || "",
    state: row.location || "",
    addr: row.location || "",
    nature: row.site_type === "Safety" ? "Safety services" : "Fire services",
    cyc: start === 1 ? "first" : "mid",
    cday: start,
    day: end,
    forms: [],
    live: true,
    dutyHours: row.duty_hours === 12 ? 12 : 8,
    contractPeriod: startText || endText ? `${startText || "–"} – ${endText || "–"}` : "–",
    cycleLabel: payCycleLabel(row, monthLabel),
  };
}

function groupPeople(result, siteIds) {
  const grouped = Object.fromEntries(siteIds.map((id) => [id, []]));
  const rows = result?.rows || [];
  if (siteIds.length === 1) {
    grouped[siteIds[0]] = rows;
    return grouped;
  }
  const allowed = new Set(siteIds.map(String));
  rows.forEach((person) => {
    const assigns = result?.assignmentsByPerson?.[person.id] || result?.assignmentsByPerson?.[String(person.id)] || [];
    const current = assigns.find((item) => allowed.has(String(item.site_id)) && !item.to_date) || assigns.find((item) => allowed.has(String(item.site_id)));
    const id = Number(current?.site_id);
    if (grouped[id]) grouped[id].push(person);
  });
  return grouped;
}

function formulaColumnType(name) {
  const label = String(name || "").toLowerCase();
  if (/deduction|pf amount|esic|esi|p tax|professional tax|\bheld\b/.test(label)) return "Deduction";
  if (/net payable|^payable|total deduction/.test(label)) return "Total";
  return "Earning";
}

function savedFormulaColumns(state, siteId) {
  const ids = siteOf(state, siteId)?.formulaIds || [];
  if (!ids.length) return [];
  const book = state.formulaBook || [];
  return ids
    .map((id) => book.find((row) => Number(row.id) === Number(id)))
    .filter(Boolean)
    .map((row) => ({ id: row.id, name: row.name, formula: row.formula, type: formulaColumnType(row.name), formulaCol: true }));
}

function rememberAmount(values, name, amount) {
  values[name] = amount;
  const label = String(name || "").toLowerCase();
  if (label === "hra") values["House Rent Allowance"] = amount;
  if (label === "house rent allowance") values.HRA = amount;
  if (label.includes("leave")) {
    values["Leave Salary"] = values["Leave Salary"] ?? amount;
    values["Leave Wages"] = values["Leave Wages"] ?? amount;
    values["Leave salary"] = values["Leave salary"] ?? amount;
  }
  if (label.includes("conv")) {
    values["Conv. Allowance"] = values["Conv. Allowance"] ?? amount;
    values["Conv Allowance"] = values["Conv Allowance"] ?? amount;
  }
  if (label === "total earning" || label === "gross earning" || label === "gross salary") {
    values["Total Earning"] = amount;
    values["Total earning"] = amount;
    values["Gross Earning"] = amount;
    values["Gross Salary"] = amount;
    values["Gross salary"] = amount;
  }
  if (label === "earned basic") {
    values["PF Wages"] = values["PF Wages"] ?? amount;
    values["PF Wages Basic"] = values["PF Wages Basic"] ?? amount;
    values["PF Wages Limit"] = values["PF Wages Limit"] ?? amount;
    values["PF Basic Wages Limit"] = values["PF Basic Wages Limit"] ?? amount;
  }
}

function formulaReady(formula, values) {
  const analyzed = analyzeFormula(formula);
  if (!analyzed.ready) return true;
  const known = Object.keys(values).map((item) => item.toLowerCase());
  return analyzed.names.every((item) => known.includes(item.toLowerCase()));
}

function formulaAmounts(state, emp, columns) {
  const site = siteOf(state, emp.site);
  const att = attendance(emp, site);
  const days = att.days || cycleDays(site) || 1;
  const basic = Number(emp.basic) || 0;
  const perDay = basic / days;
  const values = {
    "Present days": att.pres,
    "Present Days": att.pres,
    "P Days": att.pres,
    "Paid days": att.paid,
    "Paid Days": att.paid,
    "Working days": days,
    "Working Days": days,
    "Basic Rate per day": perDay,
    "Basic rate per day": perDay,
    "Basic Rate": perDay,
    "Basic rate": perDay,
    "Salary Rate per day": perDay,
    "Salary Rate": basic,
    "Basic Fixed": basic,
    "OT Hours": Number(emp.ot) || 0,
    "OT Duty": Number(emp.ot) || 0,
    "OT Days": Number(emp.ot) || 0,
    "Offs OT": Number(emp.ot) || 0,
    "W.OFF O.T": Number(emp.ot) || 0,
    "W OFF O.T": Number(emp.ot) || 0,
    WO: Number(emp.wo) || 0,
    "W.OFF": Number(emp.wo) || 0,
    "W OFF": Number(emp.wo) || 0,
    "NH PH": 0,
    "NH/PH": 0,
    "Amount of NH": 0,
    "D.A": 0,
    DA: 0,
    Held: 0,
    "PF arrears": 0,
  };
  const selected = new Set(columns.map((col) => String(col.name || "").toLowerCase()));
  if (!selected.has("earned basic")) rememberAmount(values, "Earned Basic", Math.round(perDay * att.pres));
  if (!selected.has("total earning") && !selected.has("gross earning") && !selected.has("gross salary")) {
    rememberAmount(values, "Total Earning", Math.round(basic * (att.paid / days)));
  }
  const pending = [...columns];
  const amounts = {};
  for (let pass = 0; pass < columns.length + 1 && pending.length; pass += 1) {
    let moved = false;
    for (let i = 0; i < pending.length; i += 1) {
      const col = pending[i];
      if (!formulaReady(col.formula, values)) continue;
      const result = evaluateFormula(col.formula, values);
      const amount = Math.max(0, Math.round(Number(result.result) || 0));
      amounts[col.id] = amount;
      rememberAmount(values, col.name, amount);
      pending.splice(i, 1);
      i -= 1;
      moved = true;
    }
    if (!moved) break;
  }
  pending.forEach((col) => {
    const result = evaluateFormula(col.formula, values);
    const amount = Math.max(0, Math.round(Number(result.result) || 0));
    amounts[col.id] = amount;
    rememberAmount(values, col.name, amount);
  });
  return amounts;
}

function sheetColumns(state, site, mode) {
  if (mode === "sal") {
    const saved = savedFormulaColumns(state, site.id);
    if (saved.length) return saved;
  }
  const entry = state.siteMap[site.id];
  if (!entry) return [];
  const run = state.runs[site.id] || {};
  const selected = run.alwSel || [];
  return layout(state, site.id).filter((c) => {
    if (c.type === "Employer") return false;
    const sheet = entry[c.id]?.sh;
    if (c.type === "Earning" && sheet === "alw") return mode === "all" && selected.includes(c.id);
    return true;
  });
}

const FIXED_SHEET = [
  ["code", "Employee code", "text"],
  ["name", "Employee name", "text"],
  ["account", "Account Number", "text"],
  ["ifsc", "IFSC Code", "text"],
  ["desig", "Designation", "text"],
  ["days", "Working days", "num"],
  ["salary", "Salary Rate", "money"],
  ["perDay", "Basic Rate per day", "money"],
  ["fixed", "Basic Fixed", "money"],
  ["pdays", "P days", "num"],
];

const FIXED_NAMES = new Set(FIXED_SHEET.map(([, label]) => label.toLowerCase()).concat(["name of employee", "bank account", "working days", "salary rate", "paid days", "present days", "p days"]));

function moneyExact(n) {
  const value = Number(n);
  if (!Number.isFinite(value)) return "–";
  const digits = Number.isInteger(value) ? 0 : 2;
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}

function bankFor(emp, people, bankByPerson) {
  if (emp?.bank || emp?.ifsc) return { bank_account_no: emp.bank || "", ifsc_code: emp.ifsc || "" };
  const person = (people || []).find((item) => String(item.unique_code || item.code || "") === String(emp?.code || ""));
  return bankByPerson?.[person?.id] || {};
}

function fixedFacts(state, emp, bank) {
  const site = siteOf(state, emp.site);
  const att = attendance(emp, site);
  const days = att.days || cycleDays(site) || 0;
  const basic = Number(emp.basic) || 0;
  const perDay = days ? basic / days : 0;
  return {
    code: emp.code || "–",
    name: emp.name || "–",
    account: bank?.bank_account_no || "–",
    ifsc: bank?.ifsc_code || "–",
    desig: emp.desig || "–",
    days,
    salary: basic,
    perDay,
    fixed: basic,
    pdays: att.paid,
  };
}

function orderedFormulaColumns(state, siteId) {
  const cols = extraFormulaColumns(state, siteId);
  const saved = (state.ui?.sheetColOrder?.[siteId] || state.ui?.sheetColOrder?.[String(siteId)] || []).map(Number);
  const rank = new Map(saved.map((id, index) => [id, index]));
  return [...cols].sort((a, b) => {
    const left = rank.has(Number(a.id)) ? rank.get(Number(a.id)) : 1000;
    const right = rank.has(Number(b.id)) ? rank.get(Number(b.id)) : 1000;
    if (left !== right) return left - right;
    return String(a.name).localeCompare(String(b.name));
  });
}

function reorderFormulaColumns(setUi, state, siteId, fromId, toId) {
  const ids = orderedFormulaColumns(state, siteId).map((col) => col.id);
  const from = ids.findIndex((id) => Number(id) === Number(fromId));
  const to = ids.findIndex((id) => Number(id) === Number(toId));
  if (from < 0 || to < 0 || from === to) return;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  setUi((ui) => ({ ...ui, sheetColOrder: { ...(ui.sheetColOrder || {}), [siteId]: next } }));
}

function extraFormulaColumns(state, siteId) {
  return savedFormulaColumns(state, siteId).filter((col) => !FIXED_NAMES.has(String(col.name || "").trim().toLowerCase()));
}

function headTone(type) {
  if (type === "Earning") return "shadow-[inset_0_-3px_0_var(--success)]";
  if (type === "Deduction") return "shadow-[inset_0_-3px_0_var(--warning)]";
  return "shadow-[inset_0_-3px_0_var(--accent)]";
}

function SheetTable({ state, site, rows, edit, setAllowance, people, bankByPerson, onReorder }) {
  const cols = orderedFormulaColumns(state, site.id);
  const amounts = cols.length ? Object.fromEntries(rows.map((row) => [row.e.id, formulaAmounts(state, row.e, cols)])) : null;
  const cell = (row, col) => amounts?.[row.e.id]?.[col.id];
  const facts = (row) => fixedFacts(state, row.e, bankFor(row.e, people, bankByPerson));
  const ok = payableRows(state, rows);
  const show = (value) => (value ? inr(value) : "–");
  const showFixed = (kind, value) => {
    if (kind === "money") return value ? moneyExact(value) : "–";
    if (kind === "num") return value || value === 0 ? value : "–";
    return value || "–";
  };
  return (
    <div className="overflow-auto max-h-[540px] rounded-control border border-border">
      <table className="w-full border-separate border-spacing-0 text-[12px]">
        <thead>
          <tr>
            {FIXED_SHEET.map(([key, heading], index) => (
              <th key={key} className={`sticky top-0 z-[3] bg-surface-sunken px-2.5 py-2 border-b border-border whitespace-nowrap ${index < 2 ? "text-left" : "text-right"} ${index === 0 ? "left-0 z-[4] min-w-[110px]" : ""} ${index === 1 ? "left-[110px] z-[4] min-w-[160px]" : ""}`}>{heading}</th>
            ))}
            {cols.map((col) => (
              <th
                key={col.id}
                draggable
                title="Drag to move this column"
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/plain", String(col.id));
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const fromId = event.dataTransfer.getData("text/plain");
                  if (!fromId || Number(fromId) === Number(col.id)) return;
                  onReorder?.(site.id, Number(fromId), Number(col.id));
                }}
                className={`sticky top-0 z-[3] cursor-grab bg-surface-sunken px-2.5 py-2 text-right border-b border-border whitespace-nowrap ${headTone(col.type)}`}
              >
                {col.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const held = isHeld(state, row.e.id);
            const fact = facts(row);
            return (
              <tr key={row.e.id} className={held ? "opacity-50" : ""}>
                {FIXED_SHEET.map(([key, , kind], index) => (
                  <td key={key} className={`px-2.5 py-2 border-b border-divider whitespace-nowrap ${kind === "text" ? "" : "text-right tabular-nums"} ${index === 0 ? "sticky left-0 z-[2] bg-surface" : ""} ${index === 1 ? "sticky left-[110px] z-[2] bg-surface" : ""}`}>
                    {key === "name" ? <>{fact.name} {held ? <StatusPill label="On hold" /> : null}</> : showFixed(kind, fact[key])}
                  </td>
                ))}
                {cols.map((col) => {
                  const allowance = edit && col.type === "Earning" && state.siteMap[site.id]?.[col.id]?.sh === "alw";
                  return (
                    <td key={col.id} className="px-2.5 py-2 border-b border-divider text-right tabular-nums whitespace-nowrap">
                      {allowance ? (
                        <input
                          type="number"
                          min="0"
                          className="w-[92px] rounded-control border border-border px-2 py-1 text-right text-xs"
                          defaultValue={cell(row, col) || 0}
                          onBlur={(e) => setAllowance(row.e.id, col.id, e.target.value)}
                        />
                      ) : (
                        show(cell(row, col))
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            {FIXED_SHEET.map(([key, , kind], index) => (
              <td key={key} className={`sticky bottom-0 bg-surface-sunken px-2.5 py-2 ${kind === "text" ? "" : "text-right tabular-nums font-semibold"} ${index === 1 ? "left-[110px] font-semibold" : ""}`}>
                {index === 1 ? `Total (${ok.length} to pay)` : kind === "text" ? "" : kind === "money" ? moneyExact(ok.reduce((total, row) => total + (Number(facts(row)[key]) || 0), 0)) : ok.reduce((total, row) => total + (Number(facts(row)[key]) || 0), 0)}
              </td>
            ))}
            {cols.map((col) => (
              <td key={col.id} className="sticky bottom-0 bg-surface-sunken px-2.5 py-2 text-right tabular-nums font-semibold">{inr(ok.reduce((t, row) => t + (cell(row, col) || 0), 0))}</td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function downloadSheet(state, site, salaryOnly, people, bankByPerson) {
  const run = state.runs[site.id];
  if (!run) {
    toast.warning("Confirm attendance before downloading the sheet.");
    return;
  }
  const rows = rowsFor(state, site, salaryOnly ? { salaryOnly: true } : undefined);
  const cols = orderedFormulaColumns(state, site.id);
  const amounts = cols.length ? Object.fromEntries(rows.map((row) => [row.e.id, formulaAmounts(state, row.e, cols)])) : null;
  const amount = (row, col) => amounts?.[row.e.id]?.[col.id] || 0;
  const header = [...FIXED_SHEET.map(([, label]) => label), ...cols.map((col) => col.name), "Status"];
  const body = rows.map((row) => {
    const fact = fixedFacts(state, row.e, bankFor(row.e, people, bankByPerson));
    return [...FIXED_SHEET.map(([key]) => fact[key]), ...cols.map((col) => amount(row, col)), isHeld(state, row.e.id) ? "Hold" : "Pay"];
  });
  const last = header.length - 1;
  const firstNumber = 5;
  const total = FIXED_SHEET.map(([, , kind], index) => (index === 1 ? "Total payable (held excluded)" : kind === "text" ? "" : 0));
  cols.forEach(() => total.push(0));
  total.push("");
  const ws = XLSX.utils.aoa_to_sheet([header, ...body, total]);
  const colLetter = (n) => XLSX.utils.encode_col(n);
  const n = body.length;
  for (let c = firstNumber; c < last; c += 1) {
    const cell = XLSX.utils.encode_cell({ r: n + 1, c });
    ws[cell].f = `SUMIF(${colLetter(last)}2:${colLetter(last)}${n + 1},"Pay",${colLetter(c)}2:${colLetter(c)}${n + 1})`;
  }
  ws["!cols"] = header.map((_, i) => ({ wch: i === 1 || i === 2 ? 22 : 16 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, site.name.replace(/[^\w ]/g, "").slice(0, 28) || "Salary");
  XLSX.writeFile(wb, `Salary-sheet-${site.name.replace(/\W+/g, "-")}.xlsx`);
  toast.success("Salary sheet downloaded.");
}

export default function ProcessView() {
  const demo = usePayrollDemo();
  const { state } = demo;
  const process = state.ui.process;
  const [hold, setHold] = useState(null);
  const [name, setName] = useState("");
  const [slipId, setSlipId] = useState(0);
  const [attendanceSites, setAttendanceSites] = useState([]);
  const [sitesStatus, setSitesStatus] = useState("loading");
  const [peopleBySite, setPeopleBySite] = useState({});
  const [bankByPerson, setBankByPerson] = useState({});
  const [peopleStatus, setPeopleStatus] = useState("idle");
  const [focus, setFocus] = useState("all");
  const [reviewPane, setReviewPane] = useState("sheet");

  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => {
        if (cancel) return;
        setAttendanceSites(Array.isArray(rows) ? rows : []);
        setSitesStatus("ready");
      })
      .catch((err) => {
        console.error("Payroll could not load HR Site attendance sites", err);
        if (!cancel) setSitesStatus("error");
      });
    return () => {
      cancel = true;
    };
  }, []);

  const divisionRows = process.div ? attendanceSites.filter((row) => row.site_type === process.div) : [];
  const selectedIds = (Array.isArray(process.siteIds) ? process.siteIds : []).map(Number).filter((id) => divisionRows.some((row) => Number(row.id) === id));
  const sites = selectedIds.map((id) => {
    const row = divisionRows.find((item) => Number(item.id) === id);
    const mapped = mapAttendanceSite(row, state.month);
    const saved = state.sites.find((item) => item.id === id);
    return saved ? { ...mapped, hold: saved.hold, holdR: saved.holdR, forms: saved.forms?.length ? saved.forms : mapped.forms } : mapped;
  });
  const stages = sites.map((item) => state.runs[item.id]?.stage || 0);
  const maxStep = sites.length ? Math.max(2, ...stages) : 1;
  const step = Math.min(process.step || 1, maxStep);
  const scope = focus === "all" ? sites : sites.filter((item) => item.id === Number(focus));

  useEffect(() => {
    if (!selectedIds.length) {
      setPeopleBySite({});
      setPeopleStatus("idle");
      return undefined;
    }
    let cancel = false;
    setPeopleStatus("loading");
    listPeopleForSites({ siteIds: selectedIds })
      .then((res) => {
        if (cancel) return;
        setPeopleBySite(groupPeople(res, selectedIds));
        setPeopleStatus("ready");
      })
      .catch((err) => {
        console.error("Payroll could not load people for the selected sites", err);
        if (!cancel) {
          setPeopleBySite({});
          setPeopleStatus("error");
        }
      });
    return () => {
      cancel = true;
    };
  }, [selectedIds.join(",")]);

  const personKey = Object.values(peopleBySite).flat().map((person) => person.id).filter(Boolean).join(",");
  useEffect(() => {
    if (!personKey) {
      setBankByPerson({});
      return undefined;
    }
    let cancel = false;
    listBankDetails(personKey.split(","))
      .then((map) => { if (!cancel) setBankByPerson(map || {}); })
      .catch((err) => console.error("Payroll could not load bank details", err));
    return () => { cancel = true; };
  }, [personKey]);

  useEffect(() => {
    if (focus !== "all" && !selectedIds.includes(Number(focus))) setFocus("all");
  }, [focus, selectedIds.join(",")]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step, selectedIds.join(",")]);

  return (
    <div className="space-y-4">
      <ProcessSteps step={step} onPick={(n) => demo.gotoStep(n)} />
      {step === 1 || !sites.length ? (
        <StepSelect
          demo={demo}
          process={process}
          attendanceSites={attendanceSites}
          sitesStatus={sitesStatus}
          sites={sites}
          peopleBySite={peopleBySite}
          peopleStatus={peopleStatus}
        />
      ) : null}
      {step === 2 && sites.length ? <StepAttendance demo={demo} state={state} sites={sites} scope={scope} focus={focus} setFocus={setFocus} peopleBySite={peopleBySite} peopleStatus={peopleStatus} bankByPerson={bankByPerson} /> : null}
      {step === 3 && sites.length ? <StepSalary demo={demo} state={state} sites={sites} scope={scope} focus={focus} setFocus={setFocus} name={name} setName={setName} setHold={setHold} peopleBySite={peopleBySite} bankByPerson={bankByPerson} /> : null}
      {step === 4 && sites.length ? <StepAllowances demo={demo} state={state} sites={sites} scope={scope} focus={focus} setFocus={setFocus} peopleBySite={peopleBySite} bankByPerson={bankByPerson} /> : null}
      {step === 5 && sites.length ? <StepReview demo={demo} state={state} sites={sites} scope={scope} focus={focus} setFocus={setFocus} reviewPane={reviewPane} setReviewPane={setReviewPane} slipId={slipId} setSlipId={setSlipId} peopleBySite={peopleBySite} bankByPerson={bankByPerson} /> : null}
      <HoldDialog
        open={Boolean(hold)}
        title={hold?.kind === "site" ? `Hold salary: ${sites.find((item) => item.id === hold?.id)?.name || ""}` : `Hold salary: ${hold?.name || ""}`}
        onClose={() => setHold(null)}
        onSave={(reason) => {
          if (hold?.kind === "site") demo.holdSite(hold.id, reason);
          else demo.holdEmployee(hold.id, reason);
          setHold(null);
        }}
      />
    </div>
  );
}

function ProcessSteps({ step, onPick }) {
  return (
    <nav aria-label="Payroll steps" className="rounded-card border border-border bg-surface px-3 py-4 shadow-card">
      <ol className="grid grid-cols-5 gap-1">
        {STEPS.map((label, index) => {
          const n = index + 1;
          const on = step === n;
          const done = n < step;
          return (
            <li key={label} className="min-w-0">
              <button
                type="button"
                disabled={n > step}
                onClick={() => onPick(n)}
                aria-current={on ? "step" : undefined}
                className="flex w-full flex-col items-center gap-1.5 rounded-control px-1 py-1 text-center disabled:cursor-default"
              >
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full border text-xs font-semibold ${
                    done
                      ? "border-success bg-success text-white"
                      : on
                        ? "border-accent bg-accent text-white"
                        : "border-border bg-surface-sunken text-ink-muted"
                  }`}
                >
                  {done ? <StepCheck /> : n}
                </span>
                <span className={`line-clamp-2 text-[11px] leading-tight ${on ? "font-semibold text-ink" : done ? "text-ink-secondary" : "text-ink-muted"}`}>
                  {label}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StepCheck() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden="true">
      <path d="M3.5 8.2 6.4 11.1 12.5 4.8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function StepActions({ children }) {
  return (
    <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-end gap-2 rounded-card border border-border bg-surface px-3 py-2.5 shadow-card">
      {children}
    </div>
  );
}

function SiteTabs({ sites, focus, onFocus }) {
  const onAll = String(focus) === "all";
  return (
    <div className="flex flex-wrap items-end gap-2">
      <button
        type="button"
        role="tab"
        aria-selected={onAll}
        onClick={() => onFocus("all")}
        className={`h-9 rounded-control border px-3 text-xs font-semibold ${onAll ? "border-accent bg-accent-soft text-accent" : "border-border text-ink-secondary"}`}
      >
        All
      </button>
      <Field label="Site">
        <select
          className={inputClass()}
          value={onAll ? "" : focus}
          onChange={(e) => onFocus(Number(e.target.value))}
          aria-label="Open one site"
        >
          <option value="" disabled>Choose a site</option>
          {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
        </select>
      </Field>
    </div>
  );
}

function SiteMultiSelect({ label, rows, chosen, disabled, onToggle, onClear }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const box = useRef(null);
  const search = useRef(null);
  const term = query.trim().toLowerCase();
  const matches = (row) => !term || `${row.site_name || ""} ${row.location || ""}`.toLowerCase().includes(term);
  const selected = rows.filter((row) => chosen.has(Number(row.id)));
  const visible = [...rows.filter((row) => chosen.has(Number(row.id)) && matches(row)), ...rows.filter((row) => !chosen.has(Number(row.id)) && matches(row))];

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (!box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const openList = () => {
    setQuery("");
    setOpen(true);
    window.setTimeout(() => search.current?.focus(), 0);
  };

  return (
    <div ref={box} className="relative">
      <span className="mb-1 block text-[11px] text-ink-secondary">{label}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        className={`${inputClass()} flex w-full max-w-md items-center justify-between gap-2 text-left disabled:opacity-60`}
      >
        <span className="truncate">{selected.length ? `${selected.length} site${selected.length === 1 ? "" : "s"} selected` : "Select sites"}</span>
        <span className="text-ink-muted">{open ? "▴" : "▾"}</span>
      </button>
      {open ? (
        <div className="mt-1 w-full max-w-md rounded-card border border-border bg-surface p-2 shadow-card">
          <div className="flex items-center gap-2">
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search site"
              className={`${inputClass()} min-w-0 flex-1`}
              aria-label="Search sites"
            />
            <button
              type="button"
              className="shrink-0 rounded-control border border-border px-2.5 py-1 text-xs font-semibold text-ink-secondary disabled:opacity-40"
              disabled={!selected.length}
              onClick={() => {
                setQuery("");
                onClear();
              }}
            >
              Clear
            </button>
          </div>
          {selected.length ? <p className="mt-2 text-[11px] font-semibold text-ink-muted">{selected.length} selected</p> : null}
          <div className="mt-1 max-h-64 overflow-auto">
            {visible.map((row) => {
              const on = chosen.has(Number(row.id));
              return (
                <label key={row.id} className={`flex cursor-pointer items-start gap-2 rounded-control px-2 py-1.5 text-xs ${on ? "bg-accent-soft" : "hover:bg-surface-sunken"}`}>
                  <input type="checkbox" className="mt-0.5 h-4 w-4" checked={on} onChange={() => onToggle(Number(row.id))} />
                  <span>
                    <b className={`block ${on ? "text-accent" : "text-ink"}`}>{row.site_name}</b>
                    {row.location ? <span className="text-ink-muted">{row.location}</span> : null}
                  </span>
                </label>
              );
            })}
            {!visible.length ? <p className="px-2 py-2 text-xs text-ink-muted">No site matches that search.</p> : null}
          </div>
        </div>
      ) : null}
      {selected.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {selected.map((row) => (
            <span key={row.id} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-accent-border bg-accent-soft px-2 py-1 text-xs font-semibold text-accent">
              {row.site_name}
              <button type="button" aria-label={`Remove ${row.site_name}`} onClick={() => onToggle(Number(row.id))}>×</button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function StepSelect({ demo, process, attendanceSites, sitesStatus, sites, peopleBySite, peopleStatus }) {
  const rowsForDiv = (div) => attendanceSites.filter((row) => row.site_type === div);
  const divisionRows = process.div ? rowsForDiv(process.div) : [];
  const chosen = new Set(sites.map((site) => site.id));
  const toggleSite = (id) => {
    const next = chosen.has(id) ? [...chosen].filter((item) => item !== id) : [...chosen, id];
    demo.setProcess({ siteIds: next, siteId: next[0] || 0, step: 1, chk: false });
  };
  return (
    <SectionCard title="Choose division">
      <div role="tablist" aria-label="Division" className="grid gap-2 sm:grid-cols-2">
        {["Fire", "Safety"].map((div) => {
          const list = rowsForDiv(div);
          const on = process.div === div;
          const countLabel = sitesStatus === "loading" ? "…" : `${list.length} ${list.length === 1 ? "site" : "sites"}`;
          return (
            <button
              key={div}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => demo.setProcess({ div, siteIds: [], siteId: 0, step: 1, chk: false })}
              className={`flex items-center justify-between rounded-control border px-4 py-3 text-left ${on ? "border-accent bg-accent text-white" : "border-border bg-surface text-ink hover:border-accent-border"}`}
            >
              <span>
                <b className="block text-sm">{DIV[div]}</b>
                <span className={`text-[11px] ${on ? "text-white/80" : "text-ink-secondary"}`}>From HR Site attendance</span>
              </span>
              <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${on ? "bg-white/15" : "bg-surface-sunken text-ink-secondary"}`}>
                {countLabel}
              </span>
            </button>
          );
        })}
      </div>
      {process.div ? (
        <div className="mt-4 border-t border-divider pt-4">
          <p className="mb-3 text-xs text-ink-secondary">
            Add one or more {DIV[process.div]} sites. Each site you add keeps its own details.
          </p>
          <SiteMultiSelect
            label="Sites"
            rows={divisionRows}
            chosen={chosen}
            disabled={sitesStatus === "loading"}
            onToggle={toggleSite}
            onClear={() => demo.setProcess({ siteIds: [], siteId: 0, step: 1, chk: false })}
          />
          {sitesStatus === "error" ? <p className="mt-2 text-xs text-critical">Sites could not be loaded from HR Site attendance. Refresh and try again.</p> : null}
          {sitesStatus === "ready" && !divisionRows.length ? <p className="mt-2 text-xs text-ink-muted">No {DIV[process.div]} sites are in HR Site attendance yet.</p> : null}
          {sites.length ? (
            <div className="mt-4 flex gap-3 overflow-x-auto pb-1">
              {sites.map((site) => (
                <article key={site.id} className="min-w-[260px] flex-1 rounded-card border border-border bg-surface">
                  <header className="flex items-start justify-between gap-2 border-b border-divider px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Site</p>
                      <b className="block truncate text-sm text-ink">{site.name}</b>
                    </div>
                    <button type="button" className="text-xs text-ink-muted" onClick={() => toggleSite(site.id)} aria-label={`Remove ${site.name}`}>Remove</button>
                  </header>
                  <dl className="space-y-2 px-3 py-3 text-xs">
                    {[
                      ["Location", site.addr || "–"],
                      ["Contract", site.pe || "–"],
                      ["Pay cycle", site.cycleLabel || "–"],
                      ["Duty hours", `${site.dutyHours} hours`],
                      ["People", peopleStatus === "ready" ? (peopleBySite[site.id] || []).length : "…"],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-[11px] text-ink-muted">{label}</dt>
                        <dd className="font-semibold text-ink">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
            </div>
          ) : <p className="mt-3 text-xs text-ink-muted">No sites selected yet.</p>}
          <div className="mt-4 flex justify-end">
            <PrimaryButton disabled={!sites.length} onClick={() => demo.gotoStep(2)}>Continue to attendance summary</PrimaryButton>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-xs text-ink-muted">Choose HR Fire or HR Safety to see that division’s sites.</p>
      )}
    </SectionCard>
  );
}

function attendanceLines(state, site, people) {
  const saved = siteEmployees(state, site.id);
  if (saved.length) {
    return saved.map((emp) => {
      const att = attendance(emp, site);
      return { id: emp.id, code: emp.code, name: emp.name, desig: emp.desig, pres: att.pres, lv: emp.lv, wo: emp.wo, ab: emp.ab, ot: emp.ot, paid: att.paid };
    });
  }
  return (people || []).map((person, index) => {
    const marks = demoDayMarks(index, site);
    return {
      id: person.id || index,
      code: person.unique_code || "–",
      name: person.full_name || "–",
      desig: person.designation || "–",
      ...marks,
      person: { ...person, ...marks },
    };
  });
}

function StepAttendance({ demo, state, sites, scope, focus, setFocus, peopleBySite, peopleStatus, bankByPerson }) {
  const blocks = scope.map((site) => ({ site, lines: attendanceLines(state, site, peopleBySite[site.id] || []) }));
  const pending = scope.filter((site) => !state.runs[site.id]);
  return (
    <SectionCard title="Attendance summary">
      <SiteTabs sites={sites} focus={focus} onFocus={setFocus} />
      <p className="my-3 text-xs text-ink-secondary">
        {focus === "all" ? `${sites.length} selected sites. Open a site for the people on that site.` : scope[0]?.cycleLabel || ""}
      </p>
      {focus === "all" ? (
        <ScrollTable maxHeight="280px">
          <thead>
            <tr>
              <Th>Site</Th>
              {["People", "Present", "Leave", "Weekly off", "Absent", "OT hrs", "P days"].map((label) => <Th key={label} num>{label}</Th>)}
            </tr>
          </thead>
          <tbody>
            {blocks.map(({ site, lines }) => (
              <tr key={site.id}>
                <Td><button type="button" className="font-semibold text-accent underline" onClick={() => setFocus(site.id)}>{site.name}</button></Td>
                <Td num>{lines.length}</Td>
                {["pres", "lv", "wo", "ab", "ot", "paid"].map((key) => <Td key={key} num>{lines.reduce((total, row) => total + (Number(row[key]) || 0), 0)}</Td>)}
              </tr>
            ))}
            {!blocks.length ? <tr><Td className="text-ink-muted">No sites selected.</Td></tr> : null}
          </tbody>
        </ScrollTable>
      ) : blocks.map(({ site, lines }) => (
        <div key={site.id} className="mb-4">
          <ScrollTable>
            <thead>
              <tr>
                {["Code", "Employee", "Designation"].map((h) => <Th key={h}>{h}</Th>)}
                {["Present", "Leave", "Weekly off", "Absent", "OT hrs", "P days"].map((h) => <Th key={h} num>{h}</Th>)}
              </tr>
            </thead>
            <tbody>
              {lines.map((row) => (
                <tr key={`${site.id}-${row.id}`}>
                  <Td>{row.code}</Td><Td>{row.name}</Td><Td>{row.desig}</Td>
                  <Td num>{row.pres}</Td><Td num>{row.lv}</Td><Td num>{row.wo}</Td>
                  <Td num>{row.ab || "–"}</Td><Td num>{row.ot || "–"}</Td><Td num><b>{row.paid}</b></Td>
                </tr>
              ))}
              {peopleStatus !== "loading" && !lines.length ? (
                <tr><Td>No people are assigned to this site in HR Site attendance.</Td></tr>
              ) : null}
            </tbody>
          </ScrollTable>
        </div>
      ))}
      <StepActions>
        <SecondaryButton onClick={() => demo.gotoStep(1)}>Back</SecondaryButton>
        <PrimaryButton disabled={peopleStatus === "loading"} onClick={() => {
          if (!pending.length) {
            demo.gotoStep(3);
            return;
          }
          demo.confirmLiveMany(pending.map((site) => ({
            site,
            people: attendanceLines(state, site, peopleBySite[site.id] || []).map((row) => {
              const person = row.person || row;
              const bank = bankByPerson[person.id] || {};
              return {
                ...person,
                bank_account_no: bank.bank_account_no || person.bank_account_no || "",
                ifsc_code: bank.ifsc_code || person.ifsc_code || "",
              };
            }),
          })));
        }}>
          {pending.length ? (focus === "all" ? "Confirm all sites and open salary sheets" : "Confirm attendance and generate salary sheet") : "Next: salary sheet"}
        </PrimaryButton>
      </StepActions>
    </SectionCard>
  );
}

function StepSalary({ demo, state, sites, scope, focus, setFocus, name, setName, setHold, peopleBySite, bankByPerson }) {
  const active = focus === "all" ? null : scope[0];
  const locked = active ? state.runs[active.id]?.status === "Locked" : scope.every((site) => state.runs[site.id]?.status === "Locked");
  return (
    <SectionCard title="Salary sheet">
      <SiteTabs sites={sites} focus={focus} onFocus={setFocus} />
      <div className="my-3 flex flex-wrap items-start justify-between gap-2">
        <p className="text-xs text-ink-secondary">Employee code through P days stay fixed. Drag the component columns after them to change their order. The same order is used on Allowances.</p>
        <SecondaryButton onClick={() => scope.forEach((site) => downloadSheet(state, site, true, peopleBySite[site.id] || [], bankByPerson))}>Download Excel</SecondaryButton>
      </div>
      {active && !locked ? (
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <Field label="Hold an employee (search by name)">
            <input className={inputClass()} list="hold-names" value={name} onChange={(e) => setName(e.target.value)} placeholder="Start typing a name" />
            <datalist id="hold-names">
              {siteEmployees(state, active.id).map((emp) => <option key={emp.id} value={emp.name} />)}
            </datalist>
          </Field>
          <SecondaryButton onClick={() => {
            const q = name.trim().toLowerCase();
            const matches = siteEmployees(state, active.id).filter((emp) => emp.name.toLowerCase() === q || emp.name.toLowerCase().startsWith(q));
            if (matches.length !== 1) {
              toast.warning(matches.length > 1 ? "More than one match. Type more of the name." : "No employee found with that name.");
              return;
            }
            setHold({ kind: "emp", id: matches[0].id, name: matches[0].name });
          }}>Hold salary</SecondaryButton>
          <SecondaryButton onClick={() => (active.hold ? demo.releaseSite(active.id) : setHold({ kind: "site", id: active.id }))}>{active.hold ? "Release site" : "Hold whole site"}</SecondaryButton>
        </div>
      ) : null}
      {focus === "all" ? (
        <ScrollTable maxHeight="280px">
          <thead><tr><Th>Site</Th><Th>Status</Th><Th num>Staff</Th><Th num>Gross</Th><Th num>Deductions</Th><Th num>Net</Th></tr></thead>
          <tbody>
            {scope.map((site) => {
              const ready = Boolean(state.runs[site.id]);
              const rows = ready ? payableRows(state, rowsFor(state, site, { salaryOnly: true })) : [];
              return (
                <tr key={site.id}>
                  <Td><button type="button" className="font-semibold text-accent underline" onClick={() => setFocus(site.id)}>{site.name}</button></Td>
                  <Td>{ready ? "Ready" : "Not confirmed"}</Td>
                  <Td num>{rows.length}</Td>
                  <Td num>{ready ? inr(rows.reduce((total, row) => total + row.gross, 0)) : "–"}</Td>
                  <Td num>{ready ? inr(rows.reduce((total, row) => total + row.d, 0)) : "–"}</Td>
                  <Td num>{ready ? inr(rows.reduce((total, row) => total + row.net, 0)) : "–"}</Td>
                </tr>
              );
            })}
          </tbody>
        </ScrollTable>
      ) : scope.map((site) => (
        <div key={site.id} className="mb-4">
          {state.runs[site.id] ? (
            <SheetTable state={state} site={site} rows={rowsFor(state, site, { salaryOnly: true })} edit={false} setAllowance={demo.setAllowance} people={peopleBySite[site.id] || []} bankByPerson={bankByPerson} onReorder={(siteId, fromId, toId) => reorderFormulaColumns(demo.setUi, state, siteId, fromId, toId)} />
          ) : <p className="text-xs text-ink-muted">Confirm attendance for {site.name} before this salary sheet can open.</p>}
        </div>
      ))}
      <StepActions>
        <SecondaryButton onClick={() => demo.gotoStep(2)}>Back</SecondaryButton>
        <PrimaryButton onClick={() => demo.advanceMany(scope.map((site) => site.id), 4)}>
          {focus === "all" ? "Salary sheets are correct: continue all to allowances" : "Salary sheet is correct: continue to allowances"}
        </PrimaryButton>
      </StepActions>
    </SectionCard>
  );
}

function AllowanceEditor({ demo, state, site, people, bankByPerson }) {
  const run = state.runs[site.id];
  const locked = run?.status === "Locked";
  const chosen = run?.alwSel || [];
  const allowances = state.siteMap[site.id] ? layout(state, site.id).filter((c) => c.type === "Earning" && state.siteMap[site.id][c.id].sh === "alw") : [];
  const available = allowances.filter((c) => !chosen.includes(c.id));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={`Allowance for ${site.name}`}>
          <select id={`allowance-pick-${site.id}`} className={inputClass()} defaultValue="">
            <option value="">Select allowance</option>
            {available.map((c) => <option key={c.id} value={c.id}>{componentName(state, site.id, c.id)}</option>)}
          </select>
        </Field>
        <PrimaryButton disabled={locked || !run} onClick={() => demo.addAllowance(site.id, document.getElementById(`allowance-pick-${site.id}`)?.value)}>Add to sheet</PrimaryButton>
      </div>
      <div className="flex flex-wrap gap-2">
        {chosen.map((id) => (
          <span key={id} className="inline-flex items-center gap-1 rounded-md border border-accent-border bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent">
            {componentName(state, site.id, id)}
            {!locked ? <button type="button" onClick={() => demo.removeAllowance(site.id, id)} aria-label="Remove">×</button> : null}
          </span>
        ))}
        {!chosen.length ? <span className="text-xs text-ink-muted">No allowance added for {site.name}.</span> : null}
      </div>
      {run ? <SheetTable state={state} site={site} rows={rowsFor(state, site)} edit={!locked} setAllowance={demo.setAllowance} people={people} bankByPerson={bankByPerson} onReorder={(siteId, fromId, toId) => reorderFormulaColumns(demo.setUi, state, siteId, fromId, toId)} /> : <p className="text-xs text-ink-muted">Confirm attendance for {site.name} first.</p>}
    </div>
  );
}

function StepAllowances({ demo, state, sites, scope, focus, setFocus, peopleBySite, bankByPerson }) {
  return (
    <>
      <SectionCard title="Allowances">
        <SiteTabs sites={sites} focus={focus} onFocus={setFocus} />
        <div className="mt-4">
          {focus === "all" ? (
            <>
              <p className="mb-3 text-xs text-ink-secondary">Open a site to see the same sheet. The fixed columns stay in place. Drag the component columns to change their order.</p>
              <ScrollTable maxHeight="280px">
                <thead><tr><Th>Site</Th><Th>Allowances</Th><Th>Status</Th></tr></thead>
                <tbody>
                  {scope.map((site) => {
                    const run = state.runs[site.id];
                    const names = (run?.alwSel || []).map((id) => state.siteMap[site.id] ? componentName(state, site.id, id) : id);
                    return (
                      <tr key={site.id}>
                        <Td><button type="button" className="font-semibold text-accent underline" onClick={() => setFocus(site.id)}>{site.name}</button></Td>
                        <Td>{names.length ? names.join(", ") : "None yet"}</Td>
                        <Td>{run ? "Ready" : "Confirm attendance first"}</Td>
                      </tr>
                    );
                  })}
                </tbody>
              </ScrollTable>
            </>
          ) : scope[0] ? <AllowanceEditor demo={demo} state={state} site={scope[0]} people={peopleBySite[scope[0].id] || []} bankByPerson={bankByPerson} /> : null}
        </div>
      </SectionCard>
      <StepActions>
        <SecondaryButton onClick={() => demo.gotoStep(3)}>Back</SecondaryButton>
        <PrimaryButton onClick={() => demo.advanceMany(scope.map((site) => site.id), 5)}>
          {focus === "all" ? "Continue all sites to review" : "Continue to review"}
        </PrimaryButton>
      </StepActions>
    </>
  );
}

function missingFor(state, row) {
  const list = exceptionsFor(state, row);
  if (!row.e.desig) list.push("Designation missing");
  if (!row.e.code) list.push("Employee code missing");
  if (!row.e.bank) list.push("Bank account missing");
  if (!row.paid) list.push("Paid days missing");
  return list;
}

function StepReview({ demo, state, sites, scope, focus, setFocus, reviewPane, setReviewPane, slipId, setSlipId, peopleBySite, bankByPerson }) {
  const ids = scope.map((site) => site.id);
  const locked = scope.length > 0 && scope.every((site) => state.runs[site.id]?.status === "Locked");
  const ready = scope.some((site) => state.runs[site.id]?.gen);
  const packets = scope.map((site) => ({ site, rows: state.runs[site.id] ? rowsFor(state, site) : [] }));
  const rows = packets.flatMap((packet) => packet.rows);
  const exceptions = packets.flatMap((packet) => packet.rows.map((row) => [packet.site, row, missingFor(state, row)]).filter((item) => item[2].length));
  const slipSite = sites.find((site) => site.id === rows.find((row) => row.e.id === slipId)?.e.site) || scope[0];
  return (
    <>
      <SectionCard title={focus === "all" ? "Review selected sites" : `Review ${scope[0]?.name || ""}`}>
        <SiteTabs sites={sites} focus={focus} onFocus={setFocus} />
        <div role="tablist" aria-label="Review view" className="mt-3 flex gap-2">
          <button type="button" role="tab" aria-selected={reviewPane === "sheet"} onClick={() => setReviewPane("sheet")} className={`rounded-control border px-3 py-1.5 text-xs font-semibold ${reviewPane === "sheet" ? "border-accent bg-accent-soft text-accent" : "border-border text-ink-secondary"}`}>Salary sheet with allowances</button>
          <button type="button" role="tab" aria-selected={reviewPane === "exceptions"} onClick={() => setReviewPane("exceptions")} className={`rounded-control border px-3 py-1.5 text-xs font-semibold ${reviewPane === "exceptions" ? "border-accent bg-accent-soft text-accent" : "border-border text-ink-secondary"}`}>
            Exceptions{exceptions.length ? ` (${exceptions.length})` : ""}
          </button>
        </div>
        <div className="mt-3">
          {reviewPane === "sheet" ? (
            <div className="space-y-4">
              <p className="text-xs text-ink-secondary">Employee code through P days stay fixed. Drag the component columns to change their order. Salary and Allowances use this order.</p>
              {scope.map((site) => (
                <div key={site.id}>
                  {focus === "all" ? <p className="mb-2 text-xs font-semibold text-ink">{site.name}</p> : null}
                  {state.runs[site.id] ? (
                    <SheetTable state={state} site={site} rows={rowsFor(state, site)} edit={false} setAllowance={demo.setAllowance} people={peopleBySite[site.id] || []} bankByPerson={bankByPerson} onReorder={(siteId, fromId, toId) => reorderFormulaColumns(demo.setUi, state, siteId, fromId, toId)} />
                  ) : <p className="text-xs text-ink-muted">Confirm attendance for {site.name} before this sheet can open.</p>}
                </div>
              ))}
            </div>
          ) : (
            exceptions.length ? (
              <ScrollTable maxHeight="360px">
                <thead>
                  <tr><Th>Site</Th><Th>Employee</Th><Th>Missing or needs attention</Th></tr>
                </thead>
                <tbody>
                  {exceptions.map(([site, row, list]) => (
                    <tr key={`${site.id}-${row.e.id}`}>
                      <Td>{site.name}</Td>
                      <Td>{row.e.code} · {row.e.name}</Td>
                      <Td>{list.join(" · ")}</Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            ) : <p className="text-xs text-ink-muted">No missing details for {focus === "all" ? "the selected sites" : "this site"}.</p>
          )}
        </div>
      </SectionCard>
      <StepActions>
        <SecondaryButton onClick={() => demo.gotoStep(4)}>Back</SecondaryButton>
        <SecondaryButton onClick={() => scope.forEach((site) => downloadSheet(state, site, false, peopleBySite[site.id] || [], bankByPerson))}>Download Excel</SecondaryButton>
        <SecondaryButton onClick={() => { demo.generateMany(ids); setSlipId(-1); }}>{ready ? "View payslips" : "Generate payslips"}</SecondaryButton>
        <PrimaryButton disabled={locked} onClick={() => demo.lockMany(ids)}>{locked ? "Payroll locked" : focus === "all" ? "Approve and lock all sites" : "Approve and lock payroll"}</PrimaryButton>
        {locked ? <SecondaryButton onClick={() => demo.setProcess({ div: sites[0]?.div || "", siteIds: [], siteId: 0, step: 1, chk: false })}>Process other sites</SecondaryButton> : null}
      </StepActions>
      <PayslipPicker state={state} site={slipSite} rows={rows} locked={locked} slipId={slipId} setSlipId={setSlipId} />
    </>
  );
}

function PayslipPicker({ state, site, rows, locked, slipId, setSlipId }) {
  if (!slipId) return null;
  const people = payableRows(state, rows);
  const row = people.find((item) => item.e.id === slipId);
  return (
    <Modal
      open
      title={row ? `Payslip · ${row.e.name}` : `Payslips · ${site.name}`}
      onClose={() => setSlipId(0)}
      widthClass="max-w-3xl"
      footer={
        <div className="flex justify-end gap-2">
          {row ? <SecondaryButton onClick={() => setSlipId(-1)}>All employees</SecondaryButton> : null}
          <SecondaryButton onClick={() => setSlipId(0)}>Close</SecondaryButton>
        </div>
      }
    >
      {row ? <PayslipDetail state={state} site={site} row={row} locked={locked} /> : (
        <div className="space-y-2">
          <p className="text-xs text-ink-secondary">Choose an employee to open the full salary slip.</p>
          {people.map((item) => (
            <button
              key={item.e.id}
              type="button"
              onClick={() => setSlipId(item.e.id)}
              className="flex w-full items-center justify-between rounded-control border border-border px-3 py-2 text-left text-xs hover:border-accent"
            >
              <span>
                <b className="text-ink">{item.e.name}</b>
                <span className="mt-0.5 block text-ink-muted">{item.e.code} · {item.e.desig}</span>
              </span>
              <span className="text-right">
                <b className="tabular-nums">{inr(item.net)}</b>
                <span className="mt-0.5 block text-ink-muted">Net pay</span>
              </span>
            </button>
          ))}
          {!people.length ? <p className="text-xs text-ink-muted">Everyone at this site is on hold, so no payslip is issued.</p> : null}
        </div>
      )}
    </Modal>
  );
}

function PayslipDetail({ state, site, row, locked }) {
  const bank = String(row.e.bank || "");
  const statutory = deskStatutoryIds(row.e);
  const uanLabel = formatUanForPayslip(statutory.uan_no, "Not linked");
  const esicLabel = formatEsicForPayslip(statutory.esic_no);
  const lines = (title, items) => (
    <div>
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{title}</p>
      {items.filter((item) => item.v).map((item) => (
        <div key={item.id} className="flex justify-between gap-3 border-b border-divider py-1.5 text-xs">
          <span>{item.l}</span>
          <Money value={inr(item.v)} />
        </div>
      ))}
    </div>
  );
  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <b className="text-sm text-ink">{row.e.name}</b>
          <p className="text-ink-secondary">{row.e.code} · {row.e.desig} · {site.name}</p>
          <p className="text-ink-muted">{state.month} · Paid days {row.paid} · OT {otInfo(state, row.e).hrs} h</p>
        </div>
        <StatusPill label={locked ? "Locked" : "Processed"} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-control bg-surface-sunken px-3 py-2"><span className="block text-[11px] text-ink-muted">UAN number</span><b>{uanLabel}</b></div>
        <div className="rounded-control bg-surface-sunken px-3 py-2"><span className="block text-[11px] text-ink-muted">ESIC number</span><b>{esicLabel}</b></div>
        <div className="rounded-control bg-surface-sunken px-3 py-2"><span className="block text-[11px] text-ink-muted">Bank</span><b>{bank ? `•••• ${bank.slice(-4)}` : "Not linked"}</b></div>
        <div className="rounded-control bg-surface-sunken px-3 py-2"><span className="block text-[11px] text-ink-muted">IFSC</span><b>{row.e.ifsc || "Not linked"}</b></div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {lines("Earnings", row.earn)}
        {lines("Deductions", row.ded)}
      </div>
      <div className="flex justify-between border-t border-border pt-2 text-sm font-semibold">
        <span>Net pay</span>
        <span className="tabular-nums">{inr(row.net)}</span>
      </div>
      <div className="rounded-control bg-accent-soft px-3 py-2">
        <span className="block text-[11px] font-semibold uppercase tracking-wide text-accent">Amount payable (in words)</span>
        <span>{rupeesInWords(row.net)}</span>
      </div>
    </div>
  );
}
