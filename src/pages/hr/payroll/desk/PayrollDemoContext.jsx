import React, { createContext, useContext, useMemo, useState } from "react";
import { toast } from "../../../../lib/toast";
import { resolveStatutoryIdsForEmployee } from "../../../../lib/employeeStatutoryIds";
import {
  FORMS_DEF,
  MONTH,
  calcEmployee,
  createSeed,
  empOf,
  exprError,
  monthlyCtc,
  siteEmployees,
  siteOf,
  solveBasicForCtc,
  stamp,
} from "./model";
import { standardFormulaBook } from "./formulaCatalog";

/** UAN / ESIC from person fields or Nov 2026 master by Emp Code. */
function statutoryFromPerson(person = {}, code = "") {
  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: code || person.unique_code || person.code || person.employee_code || "",
    uan_no: person.uan_no || person.uanNo || person.uan || "",
    esic_no: person.esic_no || person.esicNo || person.ip || person.esic || "",
  });
  return {
    uanNo: statutory.uan_no || "",
    ip: statutory.esic_no || "",
    uan: Boolean(statutory.uan_no),
  };
}

const KEY = "indus-payroll-desk-demo-v1";
const Ctx = createContext(null);

function load() {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return createSeed();
    const parsed = JSON.parse(raw);
    if (!parsed?.sites || !parsed?.employees || !parsed?.components) return createSeed();
    if (!Array.isArray(parsed.formulaBook) || !parsed.formulaBook.length) {
      const book = standardFormulaBook();
      parsed.formulaBook = book;
      parsed.nextFormulaId = book.length + 1;
    }
    return parsed;
  } catch {
    return createSeed();
  }
}

function remember(next) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* demo state is still kept in memory */
  }
  return next;
}

function withLog(state, text) {
  return { ...state, log: [{ t: stamp(), text }, ...(state.log || [])].slice(0, 40) };
}

function adoptLiveSite(prev, site, people) {
  if (!site?.id) return prev;
  const id = Number(site.id);
  const run = prev.runs[id];
  if (run?.status === "Locked") return prev;
  const sites = prev.sites.some((item) => item.id === id)
    ? prev.sites
    : [
        ...prev.sites,
        {
          id,
          name: site.name,
          div: site.div || "Fire",
          att: 1,
          at: stamp(),
          oc: "",
          pe: site.pe || "",
          state: site.state === "Maharashtra" ? "Maharashtra" : "Gujarat",
          addr: site.addr || "",
          nature: site.nature || "",
          cyc: site.cyc || "first",
          cday: site.cday || 1,
          day: site.day || 7,
          forms: [...FORMS_DEF],
          otcap: 8,
          otx: 2,
          hold: false,
          holdR: "",
          ptOn: true,
          lwfOn: true,
        },
      ];
  const templateId = prev.sites.find((item) => prev.siteMap[item.id])?.id;
  const template = templateId != null ? prev.siteMap[templateId] : null;
  const siteMap = prev.siteMap[id] || !template
    ? prev.siteMap
    : { ...prev.siteMap, [id]: JSON.parse(JSON.stringify(template)) };
  const taken = new Set(prev.employees.filter((emp) => emp.site === id).map((emp) => emp.code));
  let nextId = prev.employees.reduce((max, emp) => Math.max(max, Number(emp.id) || 0), 0);
  const added = [];
  (people || []).forEach((person, index) => {
    const code = person.unique_code || person.code || `EMP${person.id || index + 1}`;
    if (taken.has(code)) return;
    nextId += 1;
    const statutory = statutoryFromPerson(person, code);
    added.push({
      id: nextId,
      name: person.full_name || person.name || "Employee",
      site: id,
      basic: 15000 + (index % 5) * 1000,
      ab: Number(person.ab) || 0,
      lv: Number(person.lv) || 0,
      wo: Number(person.wo) || 0,
      ot: Number(person.ot) || 0,
      uan: statutory.uan,
      code,
      desig: person.designation || person.desig || "Staff",
      mob: "",
      bank: person.bank_account_no || person.bank || "",
      ifsc: person.ifsc_code || person.ifsc || "",
      uanNo: statutory.uanNo,
      ip: statutory.ip,
      rev: [],
      bonus: [],
      tr: [],
    });
  });
  return {
    ...prev,
    sites,
    siteMap,
    employees: [...prev.employees, ...added],
    runs: {
      ...prev.runs,
      [id]: { status: "Processed", stage: Math.max(3, run?.stage || 3), alwSel: run?.alwSel || [], gen: false, rows: null },
    },
  };
}

export function PayrollDemoProvider({ children }) {
  const [state, setState] = useState(() => load());
  const patch = (fn, message) => {
    let changed = false;
    setState((prev) => {
      const next = fn(prev);
      changed = next !== prev;
      return changed ? remember(next) : prev;
    });
    if (changed && message) toast.success(message);
  };

  const api = useMemo(() => {
    const ui = (fn) => patch((prev) => ({ ...prev, ui: fn(prev.ui) }));
    return {
      setMonth: (month) => patch((prev) => ({ ...prev, month })),
      setUi: ui,
      openSite: (siteId) =>
        patch((prev) => {
          const site = siteOf(prev, siteId);
          if (!site) return prev;
          const run = prev.runs[site.id];
          let step = 1;
          if (site.att && !site.hold) step = run ? Math.min(5, Math.max(3, run.stage || 3)) : 2;
          return { ...prev, ui: { ...prev.ui, process: { div: site.div, siteId: site.id, step, chk: Boolean(run && run.stage >= 4) } } };
        }),
      setProcess: (process) => ui((u) => ({ ...u, process: { ...u.process, ...process } })),
      approveAttendance: (siteId) =>
        patch((prev) => {
          const sites = prev.sites.map((s) => (s.id === siteId ? { ...s, att: 1, at: stamp() } : s));
          return withLog({ ...prev, sites }, `Attendance approved: ${siteOf({ ...prev, sites }, siteId)?.name || ""}`);
        }, "Attendance approved. This site can continue."),
      holdSite: (siteId, reason) =>
        patch((prev) => {
          const sites = prev.sites.map((s) => (s.id === siteId ? { ...s, hold: true, holdR: reason } : s));
          return withLog({ ...prev, sites }, `Salary held: ${siteOf(prev, siteId)?.name} (${reason})`);
        }, "Site salary is on hold."),
      releaseSite: (siteId) =>
        patch((prev) => {
          const sites = prev.sites.map((s) => (s.id === siteId ? { ...s, hold: false, holdR: "" } : s));
          return withLog({ ...prev, sites }, `Site released: ${siteOf(prev, siteId)?.name}`);
        }, "Site hold released."),
      holdEmployee: (empId, reason) =>
        patch((prev) => {
          const run = prev.runs[empOf(prev, empId)?.site];
          if (run?.status === "Locked") return prev;
          return withLog(
            { ...prev, held: { ...prev.held, [empId]: reason } },
            `Salary held: ${empOf(prev, empId)?.name} (${reason})`
          );
        }, "Employee salary is on hold."),
      releaseEmployee: (empId) =>
        patch((prev) => {
          const held = { ...prev.held };
          delete held[empId];
          return withLog({ ...prev, held }, `Salary released: ${empOf(prev, empId)?.name}`);
        }, "Employee hold released. An unlocked sheet will include them on the next open."),
      confirmAttendance: (siteId) =>
        patch((prev) => {
          const site = siteOf(prev, siteId);
          if (!site?.att || site.hold) return prev;
          const run = prev.runs[siteId];
          if (run?.status === "Locked") return prev;
          const runs = {
            ...prev.runs,
            [siteId]: { status: "Processed", stage: 3, alwSel: run?.alwSel || [], gen: false, rows: null },
          };
          return withLog(
            { ...prev, runs, ui: { ...prev.ui, process: { ...prev.ui.process, step: 3 } } },
            `Attendance confirmed: ${site.name}`
          );
        }, "Salary sheet is ready."),
      confirmLiveAttendance: (site, people) =>
        patch((prev) => withLog(
          { ...adoptLiveSite(prev, site, people), ui: { ...prev.ui, process: { ...prev.ui.process, step: 3 } } },
          `Attendance confirmed: ${site?.name || "site"}`
        ), "Salary sheet is ready."),
      confirmLiveMany: (entries) =>
        patch((prev) => {
          const next = (entries || []).reduce((state, entry) => adoptLiveSite(state, entry.site, entry.people), prev);
          const count = (entries || []).length;
          return withLog(
            { ...next, ui: { ...next.ui, process: { ...next.ui.process, step: 3 } } },
            `Attendance confirmed for ${count} site${count === 1 ? "" : "s"}`
          );
        }, "Salary sheets are ready."),
      advanceMany: (siteIds, step) =>
        patch((prev) => {
          const runs = { ...prev.runs };
          (siteIds || []).forEach((siteId) => {
            const id = Number(siteId);
            const run = runs[id];
            if (!run || run.status === "Locked") return;
            runs[id] = { ...run, stage: Math.max(run.stage || 3, step) };
          });
          return {
            ...prev,
            runs,
            ui: { ...prev.ui, process: { ...prev.ui.process, step, chk: step >= 4 ? true : prev.ui.process.chk } },
          };
        }),
      lockMany: (siteIds) =>
        patch((prev) => {
          let next = prev;
          (siteIds || []).forEach((siteId) => {
            const id = Number(siteId);
            const site = siteOf(next, id);
            const run = next.runs[id];
            if (!site || !run || run.status === "Locked") return;
            const rows = siteEmployees(next, id).map((emp) => calcEmployee(next, emp));
            next = {
              ...next,
              runs: { ...next.runs, [id]: { ...run, status: "Locked", stage: 5, gen: true, rows } },
            };
          });
          return withLog(
            { ...next, ui: { ...next.ui, process: { ...next.ui.process, step: 5 } } },
            `Payroll locked for ${(siteIds || []).length} site${(siteIds || []).length === 1 ? "" : "s"}`
          );
        }, "Payroll locked. This month can no longer be edited."),
      generateMany: (siteIds) =>
        patch((prev) => {
          const runs = { ...prev.runs };
          (siteIds || []).forEach((siteId) => {
            const id = Number(siteId);
            if (!runs[id]) return;
            runs[id] = { ...runs[id], gen: true };
          });
          return withLog({ ...prev, runs }, `Payslips prepared for ${(siteIds || []).length} site${(siteIds || []).length === 1 ? "" : "s"}`);
        }, "Payslips are ready to view for employees who are not on hold."),
      gotoStep: (step) =>
        ui((u) => ({ ...u, process: { ...u.process, step } })),
      advanceStage: (siteId, step) =>
        patch((prev) => {
          const id = Number(siteId);
          const run = prev.runs[id];
          if (!run) return prev;
          const stage = Math.max(run.stage || 3, step);
          return {
            ...prev,
            runs: { ...prev.runs, [id]: { ...run, stage } },
            ui: {
              ...prev.ui,
              process: {
                ...prev.ui.process,
                step,
                chk: step >= 4 ? true : prev.ui.process.chk,
              },
            },
          };
        }),
      setAllowance: (empId, code, amount) =>
        patch((prev) => {
          const emp = empOf(prev, empId);
          if (prev.runs[emp?.site]?.status === "Locked") return prev;
          return { ...prev, alwOv: { ...prev.alwOv, [`${empId}:${code}`]: Math.max(0, Math.round(Number(amount) || 0)) } };
        }),
      addAllowance: (siteId, code) =>
        patch((prev) => {
          const run = prev.runs[siteId];
          if (!run || run.status === "Locked" || !code) return prev;
          if ((run.alwSel || []).includes(code)) return prev;
          return withLog(
            { ...prev, runs: { ...prev.runs, [siteId]: { ...run, alwSel: [...(run.alwSel || []), code] } } },
            `Allowance added to the sheet`
          );
        }, "Allowance added to this site’s sheet."),
      removeAllowance: (siteId, code) =>
        patch((prev) => {
          const run = prev.runs[siteId];
          if (!run || run.status === "Locked") return prev;
          return { ...prev, runs: { ...prev.runs, [siteId]: { ...run, alwSel: (run.alwSel || []).filter((id) => id !== code) } } };
        }),
      lockRun: (siteId) =>
        patch((prev) => {
          const site = siteOf(prev, siteId);
          const run = prev.runs[siteId];
          if (!site || !run || run.status === "Locked") return prev;
          const rows = siteEmployees(prev, siteId).map((e) => calcEmployee(prev, e));
          const loans = prev.loans.map((l) => ({ ...l, hist: [...(l.hist || [])] }));
          rows.forEach((row) => {
            (row.ded.find((d) => d.id === "ADV")?.ln || []).forEach((part) => {
              const loan = loans.find((l) => l.id === part.id);
              if (!loan || loan.rem <= 0) return;
              const take = Math.min(loan.emi, loan.rem, part.v);
              loan.rem = Math.max(0, loan.rem - take);
              loan.hist.push({ m: prev.month || MONTH, v: take });
              if (loan.rem === 0) loan.status = "cleared";
            });
          });
          return withLog(
            {
              ...prev,
              loans,
              runs: { ...prev.runs, [siteId]: { ...run, status: "Locked", stage: 5, gen: true, rows } },
              ui: { ...prev.ui, process: { ...prev.ui.process, step: 5 } },
            },
            `Payroll locked: ${site.name}`
          );
        }, "Payroll locked. This month can no longer be edited."),
      generateSlips: (siteId) =>
        patch((prev) => {
          const run = prev.runs[siteId];
          if (!run) return prev;
          return withLog(
            { ...prev, runs: { ...prev.runs, [siteId]: { ...run, gen: true } } },
            `Payslips prepared: ${siteOf(prev, siteId)?.name}`
          );
        }, "Payslips are ready to view for employees who are not on hold."),
      addLoan: ({ siteId, siteName, division, empId, name, code, type, principal, months }) =>
        patch((prev) => {
          const amount = Math.round(Number(principal) || 0);
          const mo = Math.round(Number(months) || 0);
          if (amount <= 0 || mo < 1 || !empId) return prev;
          const emi = Math.ceil(amount / mo);
          const id = Number(siteId);
          const sites = prev.sites.some((item) => item.id === id)
            ? prev.sites
            : [...prev.sites, {
                id,
                name: siteName || "Site",
                div: division || "Fire",
                att: 1,
                at: "",
                oc: "",
                pe: "",
                state: "Gujarat",
                addr: "",
                nature: "",
                cyc: "first",
                cday: 1,
                day: 7,
                forms: [],
                otcap: 8,
                otx: 2,
                hold: false,
                holdR: "",
                ptOn: true,
                lwfOn: true,
              }];
          const employees = empOf({ ...prev, sites }, empId)
            ? prev.employees
            : [...prev.employees, {
                id: Number(empId),
                name: name || "Employee",
                site: id,
                basic: 15000,
                ab: 0,
                lv: 0,
                wo: 4,
                ot: 0,
                uan: false,
                code: code || "",
                desig: "",
                mob: "",
                bank: "",
                ifsc: "",
                uanNo: "",
                ip: "",
                rev: [],
                bonus: [],
                tr: [],
              }];
          const loan = {
            id: prev.nextLoanId,
            emp: Number(empId),
            type,
            amt: amount,
            mo,
            emi,
            rem: amount,
            status: "active",
            hist: [],
          };
          return withLog(
            { ...prev, sites, employees, nextLoanId: prev.nextLoanId + 1, loans: [...prev.loans, loan] },
            `${type} added for ${name || empOf({ ...prev, employees }, empId)?.name || "employee"}`
          );
        }, "Saved. The monthly amount will be deducted on the next unlocked payroll."),
      closeLoan: (loanId, reason) =>
        patch((prev) => {
          const loans = prev.loans.map((l) =>
            l.id === loanId ? { ...l, status: "closed", rem: 0, closeReason: reason || "Written off" } : l
          );
          return withLog({ ...prev, loans }, `Loan closed (${reason || "Written off"})`);
        }, "Loan closed. It will not appear on the next salary sheet."),
      saveEmployee: (empId, fields) =>
        patch((prev) => {
          const employees = prev.employees.map((e) =>
            e.id === empId ? { ...e, ...fields, uan: Boolean(fields.uanNo || e.uanNo) } : e
          );
          return withLog({ ...prev, employees }, `Personal information updated: ${empOf(prev, empId)?.name}`);
        }, "Information saved."),
      revealBank: (empId) =>
        patch((prev) =>
          withLog(
            { ...prev, ui: { ...prev.ui, revealBank: { ...prev.ui.revealBank, [empId]: true } } },
            `Bank account viewed for ${empOf(prev, empId)?.name}`
          )
        ),
      setCtc: (empId, target) =>
        patch((prev) => {
          const emp = empOf(prev, empId);
          const siteRun = prev.runs[emp.site];
          if (siteRun?.status === "Locked") return prev;
          const amount = Math.round(Number(target) || 0);
          if (amount <= 0) return prev;
          const basic = solveBasicForCtc(prev, emp, amount);
          const employees = prev.employees.map((e) =>
            e.id === empId ? { ...e, basic, rev: [...(e.rev || []), { d: stamp(), a: e.basic, b: basic }] } : e
          );
          return withLog({ ...prev, employees }, `CTC set for ${emp.name}: monthly ${amount}`);
        }, "CTC saved. Basic was worked out so the components match it."),
      addBonus: (empId, bonus) =>
        patch((prev) => {
          const employees = prev.employees.map((e) =>
            e.id === empId ? { ...e, bonus: [...(e.bonus || []), bonus] } : e
          );
          return withLog({ ...prev, employees }, `Bonus scheduled for ${empOf(prev, empId)?.name}`);
        }, "Bonus added."),
      transfer: (empId, toSite) =>
        patch((prev) => {
          const emp = empOf(prev, empId);
          const run = prev.runs[emp.site];
          if (run?.status === "Locked" && (prev.month || MONTH) === MONTH) return prev;
          const employees = prev.employees.map((e) =>
            e.id === empId
              ? { ...e, site: Number(toSite), tr: [...(e.tr || []), { d: stamp(), f: e.site, t: Number(toSite), b: e.basic }] }
              : e
          );
          return withLog({ ...prev, employees }, `${emp.name} moved to ${siteOf(prev, toSite)?.name}`);
        }, "Transferred. CTC, loans and bonuses stay with the employee."),
      updateSite: (siteId, fields) =>
        patch((prev) => {
          const id = Number(siteId);
          const current = prev.sites.find((s) => s.id === id);
          const sites = current
            ? prev.sites.map((s) => (s.id === id ? { ...s, ...fields } : s))
            : [...prev.sites, { id, name: "Site", div: "Fire", forms: [], oc: "", pe: "", state: "", addr: "", nature: "", cyc: "first", cday: 1, day: 7, ...fields }];
          const name = fields.name || current?.name || "Site";
          return withLog({ ...prev, sites }, `${name}: site details updated`);
        }, "Site set-up saved."),
      toggleForm: (siteId, key) =>
        patch((prev) => {
          const id = Number(siteId);
          const current = prev.sites.find((s) => s.id === id);
          const sites = current
            ? prev.sites.map((s) => {
              if (s.id !== id) return s;
              const forms = (s.forms || []).includes(key) ? s.forms.filter((f) => f !== key) : [...(s.forms || []), key];
              return { ...s, forms };
            })
            : [...prev.sites, { id, name: "Site", div: "Fire", forms: [key], oc: "", pe: "", state: "", addr: "", nature: "", cyc: "first", cday: 1, day: 7 }];
          return withLog({ ...prev, sites }, `${current?.name || "Site"}: forms updated`);
        }),
      toggleSiteFormula: (siteId, formulaId, snapshot) =>
        patch((prev) => {
          const id = Number(siteId);
          const fid = Number(formulaId);
          const current = prev.sites.find((s) => s.id === id);
          const nextIds = (list) => ((list || []).includes(fid) ? list.filter((item) => item !== fid) : [...(list || []), fid]);
          const sites = current
            ? prev.sites.map((s) => (s.id === id ? { ...s, formulaIds: nextIds(s.formulaIds) } : s))
            : [...prev.sites, {
              id,
              name: snapshot?.name || "Site",
              div: snapshot?.div || "Fire",
              forms: [],
              oc: "",
              pe: "",
              state: "",
              addr: "",
              nature: "",
              cyc: "first",
              cday: 1,
              day: 7,
              ...(snapshot || {}),
              formulaIds: [fid],
            }];
          return withLog({ ...prev, sites }, `${current?.name || snapshot?.name || "Site"}: site formulas updated`);
        }),
      syncSite: () =>
        patch((prev) => {
          const id = Math.max(...prev.sites.map((s) => s.id)) + 1;
          const site = {
            id,
            name: `New Site ${id}`,
            div: id % 2 ? "Fire" : "Safety",
            att: 0,
            at: "",
            oc: "",
            pe: "",
            state: "Gujarat",
            addr: "",
            nature: "",
            cyc: "first",
            cday: 16,
            day: 25,
            forms: [...FORMS_DEF],
            otcap: 8,
            otx: 2,
            hold: false,
            holdR: "",
            ptOn: true,
            lwfOn: true,
          };
          const entry = { ord: prev.components.map((c) => c.id), saved: "" };
          prev.components.forEach((c) => {
            entry[c.id] = {
              on: c.type === "Total" || ["EBASIC", "PF", "ADV", "HELD", "OT", "EPF_ER", "ESI_ER"].includes(c.id),
              label: "",
              rule: null,
              sh: c.sh || "sal",
            };
          });
          const empId = Math.max(...prev.employees.map((e) => e.id)) + 1;
          const employees = [
            ...prev.employees,
            {
              id: empId,
              name: `New Employee ${id}`,
              site: id,
              basic: 15000,
              ab: 0,
              lv: 0,
              wo: 4,
              ot: 0,
              uan: true,
              code: `IND${1000 + empId}`,
              desig: "Staff",
              mob: "",
              bank: "",
              ifsc: "",
              uanNo: "",
              ip: "",
              rev: [],
              bonus: [],
              tr: [],
            },
          ];
          return withLog(
            {
              ...prev,
              sites: [...prev.sites, site],
              employees,
              siteMap: { ...prev.siteMap, [id]: entry },
              ui: { ...prev.ui, setupSite: id },
            },
            `${site.name} entered HR attendance and was added to payroll`
          );
        }, "A new attendance site was added to payroll."),
      saveRates: (rates) =>
        patch((prev) => {
          const next = { ...rates, effectiveFrom: new Date().toISOString().slice(0, 10) };
          return withLog(
            {
              ...prev,
              rates: next,
              rateHistory: [...prev.rateHistory, next],
              ratesSaved: new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }),
            },
            "Central statutory rates saved as a new version"
          );
        }, "Rates saved. Unlocked salary sheets use the new version."),
      updateStateMaster: (name, fn) =>
        patch((prev) => ({
          ...prev,
          states: prev.states.map((s) => (s.n === name ? fn(s) : s)),
        })),
      setSiteRates: (siteId, mode, values) =>
        patch((prev) => {
          const sites = prev.sites.map((s) =>
            s.id === siteId ? { ...s, rt: mode === "custom" ? { use: "custom", v: values } : { use: "central" } } : s
          );
          return withLog({ ...prev, sites }, `${siteOf(prev, siteId)?.name}: statutory rates updated`);
        }, "Site rates saved for unlocked payroll."),
      setSiteFlag: (siteId, key, value) =>
        patch((prev) => {
          const sites = prev.sites.map((s) => (s.id === siteId ? { ...s, [key]: value } : s));
          return withLog({ ...prev, sites }, `${siteOf(prev, siteId)?.name}: ${key} updated`);
        }),
      moveComponent: (siteId, id, dir) =>
        patch((prev) => {
          const list = siteId ? [...prev.siteMap[siteId].ord] : prev.components.map((c) => c.id);
          const index = list.indexOf(id);
          const next = index + dir;
          if (id === "EBASIC" || next < 0 || next >= list.length || list[next] === "EBASIC") return prev;
          const comp = prev.components.find((c) => c.id === id);
          const other = prev.components.find((c) => c.id === list[next]);
          if (!comp || comp.type === "Total" || other?.type === "Total" || other?.type !== comp.type) return prev;
          [list[index], list[next]] = [list[next], list[index]];
          if (siteId) {
            return withLog(
              { ...prev, siteMap: { ...prev.siteMap, [siteId]: { ...prev.siteMap[siteId], ord: list } } },
              `${siteOf(prev, siteId)?.name}: order changed`
            );
          }
          const components = list.map((code) => prev.components.find((c) => c.id === code));
          return withLog({ ...prev, components }, "Standard list order changed");
        }),
      renameComponent: (siteId, id, name) =>
        patch((prev) => {
          const value = String(name || "").trim();
          if (!value) return prev;
          if (!siteId) {
            return {
              ...prev,
              components: prev.components.map((c) => (c.id === id ? { ...c, name: value } : c)),
            };
          }
          const entry = prev.siteMap[siteId];
          const standard = prev.components.find((c) => c.id === id)?.name;
          return {
            ...prev,
            siteMap: {
              ...prev.siteMap,
              [siteId]: { ...entry, [id]: { ...entry[id], label: value === standard ? "" : value } },
            },
          };
        }),
      toggleComponent: (siteId, id) =>
        patch((prev) => {
          const entry = prev.siteMap[siteId];
          const row = entry[id];
          return withLog(
            {
              ...prev,
              siteMap: { ...prev.siteMap, [siteId]: { ...entry, [id]: { ...row, on: !row.on } } },
            },
            `${siteOf(prev, siteId)?.name}: component ${row.on ? "removed" : "added"}`
          );
        }),
      setSheet: (siteId, id, sh) =>
        patch((prev) => {
          const entry = prev.siteMap[siteId];
          return {
            ...prev,
            siteMap: { ...prev.siteMap, [siteId]: { ...entry, [id]: { ...entry[id], sh } } },
          };
        }),
      saveRule: (siteId, id, rule) =>
        patch((prev) => {
          if (rule.k === "x" || rule.k === "expr") {
            const err = exprError(rule.x || rule.expr);
            if (err) return prev;
          }
          if (!siteId) {
            return withLog(
              { ...prev, components: prev.components.map((c) => (c.id === id ? { ...c, rule, lg: "" } : c)) },
              `Standard formula changed`
            );
          }
          const entry = prev.siteMap[siteId];
          return withLog(
            { ...prev, siteMap: { ...prev.siteMap, [siteId]: { ...entry, [id]: { ...entry[id], rule } } } },
            `${siteOf(prev, siteId)?.name}: site formula saved`
          );
        }, "Formula saved. Unlocked salary sheets use it the next time they open."),
      saveFormulaRow: (id, fields) =>
        patch((prev) => {
          const name = String(fields.name || "").trim();
          const formula = String(fields.formula || "").trim();
          if (!name || !formula) return prev;
          const sites = String(fields.sites || "").trim();
          return withLog(
            {
              ...prev,
              formulaBook: (prev.formulaBook || []).map((row) => (row.id === id ? { ...row, name, formula, sites } : row)),
            },
            `Formula updated: ${name}`
          );
        }, "Formula saved."),
      deleteFormulaRow: (id) =>
        patch((prev) => {
          const row = (prev.formulaBook || []).find((item) => item.id === id);
          if (!row) return prev;
          return withLog(
            { ...prev, formulaBook: prev.formulaBook.filter((item) => item.id !== id) },
            `Formula removed: ${row.name}`
          );
        }, "Formula removed from the standard list."),
      addFormulaRow: ({ name, formula, sites }) =>
        patch((prev) => {
          const label = String(name || "").trim();
          const text = String(formula || "").trim();
          if (!label || !text) return prev;
          const id = prev.nextFormulaId || (prev.formulaBook || []).length + 1;
          return withLog(
            {
              ...prev,
              nextFormulaId: id + 1,
              formulaBook: [...(prev.formulaBook || []), { id, name: label, formula: text, sites: String(sites || "").trim() }],
            },
            `Formula added: ${label}`
          );
        }, "Formula added to the standard list."),
      addComponent: ({ name, type, sheet, amount }) =>
        patch((prev) => {
          const id = `X${prev.components.length + 1}`;
          const component = {
            id,
            name,
            type,
            rule: { k: "fix", a: Math.max(0, Math.round(Number(amount) || 0)), pr: 1 },
            sh: sheet,
            cat: type === "Earning" ? "Allowance" : "Deduction",
            cls: "Custom",
            lg: "Fixed monthly amount, pro-rata by paid days",
            ap: "Custom",
          };
          const siteMap = { ...prev.siteMap };
          Object.keys(siteMap).forEach((key) => {
            siteMap[key] = {
              ...siteMap[key],
              ord: [...siteMap[key].ord, id],
              [id]: { on: false, label: "", rule: null, sh: sheet },
            };
          });
          return withLog({ ...prev, components: [...prev.components, component], siteMap }, `Standard component added: ${name}`);
        }, "Component added to the standard list."),
      resetSiteLayout: (siteId) =>
        patch((prev) => {
          const fresh = createSeed().siteMap[siteId];
          if (!fresh) return prev;
          return withLog(
            { ...prev, siteMap: { ...prev.siteMap, [siteId]: fresh } },
            `${siteOf(prev, siteId)?.name} layout reset to standard`
          );
        }, "Reset to the standard layout."),
      saveLayout: (siteId) =>
        patch((prev) => {
          const entry = prev.siteMap[siteId];
          return withLog(
            { ...prev, siteMap: { ...prev.siteMap, [siteId]: { ...entry, saved: stamp() } } },
            `${siteOf(prev, siteId)?.name} layout saved`
          );
        }, "Site components saved."),
      setOt: (siteId, key, value) =>
        patch((prev) => {
          const sites = prev.sites.map((s) => (s.id === siteId ? { ...s, [key]: Math.max(0, Number(value) || 0) } : s));
          return withLog({ ...prev, sites }, `${siteOf(prev, siteId)?.name}: overtime rule updated`);
        }, "Saved. Unlocked sites use the new overtime rule."),
      ctcOf: (emp) => monthlyCtc(state, emp),
    };
  }, [state]);

  const value = useMemo(() => ({ state, ...api }), [state, api]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePayrollDemo() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("Payroll demo is only available inside HR Payroll.");
  return ctx;
}
