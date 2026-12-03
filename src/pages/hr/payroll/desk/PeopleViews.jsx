import React, { useEffect, useMemo, useState } from "react";
import { listAllSites, listPeopleForSites } from "../../../../lib/siteAttendance/siteAttendanceApi";
import { toast } from "../../../../lib/toast";
import { EmptyState, KpiTile, PrimaryButton, SecondaryButton, SectionCard } from "../../../../components/erpUi";
import { Field, Money, ScrollTable, StatusPill, Td, Th, inputClass } from "./bits";
import {
  DIV,
  MONTH,
  MONTHS,
  calcEmployee,
  componentName,
  inr,
  layout,
  maskAccount,
  monthSiteRows,
  monthlyCtc,
  siteOf,
  stateOf,
} from "./model";
import {
  formatEsicForPayslip,
  resolveStatutoryIdsForEmployee,
} from "../../../../lib/employeeStatutoryIds";
import { usePayrollDemo } from "./PayrollDemoContext";

export function LoansView() {
  const { state, addLoan, closeLoan } = usePayrollDemo();
  const [division, setDivision] = useState("Fire");
  const [attendanceSites, setAttendanceSites] = useState([]);
  const [peopleBySite, setPeopleBySite] = useState({});
  const [siteId, setSiteId] = useState(0);
  const [empId, setEmpId] = useState(0);
  const [type, setType] = useState("Loan");
  const [principal, setPrincipal] = useState("");
  const [months, setMonths] = useState("");
  const emi = Number(principal) > 0 && Number(months) > 0 ? Math.ceil(Number(principal) / Number(months)) : 0;

  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => { if (!cancel) setAttendanceSites(Array.isArray(rows) ? rows : []); })
      .catch((err) => console.error("Loans could not load HR Site attendance sites", err));
    return () => { cancel = true; };
  }, []);

  const divisionSites = attendanceSites.filter((row) => row.site_type === division);
  const divisionIds = divisionSites.map((row) => Number(row.id));

  useEffect(() => {
    if (!divisionIds.length) {
      setPeopleBySite({});
      return undefined;
    }
    let cancel = false;
    listPeopleForSites({ siteIds: divisionIds })
      .then((res) => {
        if (cancel) return;
        const grouped = Object.fromEntries(divisionIds.map((id) => [id, []]));
        const rows = res?.rows || [];
        if (divisionIds.length === 1) grouped[divisionIds[0]] = rows;
        else {
          const allowed = new Set(divisionIds.map(String));
          rows.forEach((person) => {
            const assigns = res?.assignmentsByPerson?.[person.id] || res?.assignmentsByPerson?.[String(person.id)] || [];
            const current = assigns.find((item) => allowed.has(String(item.site_id)) && !item.to_date) || assigns.find((item) => allowed.has(String(item.site_id)));
            const id = Number(current?.site_id);
            if (grouped[id]) grouped[id].push(person);
          });
        }
        setPeopleBySite(grouped);
      })
      .catch((err) => console.error("Loans could not load people", err));
    return () => { cancel = true; };
  }, [divisionIds.join(",")]);

  const people = siteId
    ? (peopleBySite[siteId] || []).map((person) => ({ ...person, siteId }))
    : divisionIds.flatMap((id) => (peopleBySite[id] || []).map((person) => ({ ...person, siteId: id })));
  const selectedPerson = people.find((person) => Number(person.id) === Number(empId));
  const rows = state.loans.filter((loan) => {
    const emp = state.employees.find((item) => item.id === loan.emp);
    return emp && divisionIds.includes(Number(emp.site)) && (!siteId || Number(emp.site) === Number(siteId));
  });

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Division" className="flex gap-2 border-b border-border">
        {["Fire", "Safety"].map((div) => {
          const count = attendanceSites.filter((row) => row.site_type === div).length;
          const on = division === div;
          return (
            <button
              key={div}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => { setDivision(div); setSiteId(0); setEmpId(0); }}
              className={`px-3 py-2 text-xs ${on ? "border-b-2 border-accent font-semibold text-accent" : "text-ink-secondary"}`}
            >
              {DIV[div]} ({count})
            </button>
          );
        })}
      </div>
      <p className="text-xs text-ink-secondary">Sites are from HR Site attendance for {DIV[division]}. Choose a site and employee, then enter the principal and the months.</p>
      <SectionCard title="Add a loan or advance">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Site">
            <select className={inputClass()} value={siteId} onChange={(e) => { setSiteId(Number(e.target.value)); setEmpId(0); }}>
              <option value={0}>All sites</option>
              {divisionSites.map((site) => <option key={site.id} value={site.id}>{site.site_name}</option>)}
            </select>
          </Field>
          <Field label="Employee name">
            <select className={inputClass()} value={empId} onChange={(e) => setEmpId(Number(e.target.value))}>
              <option value={0}>Choose an employee</option>
              {people.map((person) => <option key={`${person.siteId}-${person.id}`} value={person.id}>{person.full_name}</option>)}
            </select>
          </Field>
          <Field label="Type">
            <select className={inputClass()} value={type} onChange={(e) => setType(e.target.value)}>
              <option>Loan</option><option>Advance</option>
            </select>
          </Field>
          <Field label="Principal amount (₹)">
            <input className={inputClass()} type="number" min="1" value={principal} onChange={(e) => setPrincipal(e.target.value)} />
          </Field>
          <Field label="Months to repay">
            <input className={inputClass()} type="number" min="1" value={months} onChange={(e) => setMonths(e.target.value)} />
          </Field>
          <Field label="Monthly deduction (₹)">
            <input className={inputClass()} readOnly value={emi || ""} placeholder="Automatic" />
          </Field>
          <PrimaryButton onClick={() => {
            if (!selectedPerson) {
              toast.warning("Choose an employee.");
              return;
            }
            if (!(Number(principal) > 0) || !(Number(months) >= 1)) {
              toast.warning("Enter a principal above zero and at least one month.");
              return;
            }
            const site = divisionSites.find((item) => Number(item.id) === Number(selectedPerson.siteId));
            addLoan({
              siteId: selectedPerson.siteId,
              siteName: site?.site_name || "",
              division,
              empId: selectedPerson.id,
              name: selectedPerson.full_name,
              code: selectedPerson.unique_code,
              type,
              principal,
              months,
            });
            setPrincipal("");
            setMonths("");
          }}>Add</PrimaryButton>
        </div>
        {emi ? <p className="mt-3 text-xs text-ink-secondary">{inr(emi)} will be deducted every month for {months} months.</p> : null}
      </SectionCard>
      <SectionCard title="History">
        <ScrollTable>
          <thead>
            <tr>
              <Th>Employee</Th><Th>Site</Th><Th>Type</Th>
              <Th num>Principal</Th><Th num>Months</Th><Th num>Monthly</Th><Th num>Balance</Th><Th>Recoveries</Th><Th />
            </tr>
          </thead>
          <tbody>
            {rows.map((loan) => {
              const emp = state.employees.find((e) => e.id === loan.emp);
              const site = siteOf(state, emp?.site);
              const left = loan.rem > 0 && loan.emi ? Math.ceil(loan.rem / loan.emi) : 0;
              return (
                <tr key={loan.id}>
                  <Td>{emp?.name}<div className="text-[11px] text-ink-muted">{site?.name}</div></Td>
                  <Td>{site?.name}</Td>
                  <Td>{loan.type}</Td>
                  <Td num>{inr(loan.amt)}</Td>
                  <Td num>{loan.mo || Math.ceil(loan.amt / loan.emi)}</Td>
                  <Td num>{inr(loan.emi)}</Td>
                  <Td num>{loan.status === "closed" || !loan.rem ? <span className="inline-flex rounded-md border border-success-border bg-success-soft px-2 py-0.5 text-[11px] font-semibold text-success">Cleared</span> : <span className="inline-flex rounded-md border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning">{inr(loan.rem)} · {left} left</span>}</Td>
                  <Td>{loan.hist?.length ? loan.hist.map((h) => `${h.m}: ${inr(h.v)}`).join(", ") : <span className="text-ink-muted">None yet</span>}</Td>
                  <Td>{loan.hist?.length ? <span className="text-[11px] text-ink-muted">Has recoveries</span> : loan.status !== "closed" ? <button type="button" className="text-[11px] text-accent" onClick={() => closeLoan(loan.id, "Written off")}>Close</button> : null}</Td>
                </tr>
              );
            })}
            {!rows.length ? <tr><Td className="text-ink-muted">Nothing recorded.</Td></tr> : null}
          </tbody>
        </ScrollTable>
      </SectionCard>
    </div>
  );
}

export function HeldView() {
  const { state, setUi, releaseSite, releaseEmployee } = usePayrollDemo();
  const tab = state.ui.heldTab || "hold";
  const month = state.ui.histMonth || state.month || MONTH;
  const division = state.ui.heldDiv || "Fire";
  const [attendanceSites, setAttendanceSites] = useState([]);

  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => { if (!cancel) setAttendanceSites(Array.isArray(rows) ? rows : []); })
      .catch((err) => console.error("Held salary could not load HR Site attendance sites", err));
    return () => { cancel = true; };
  }, []);

  const divisionSites = attendanceSites.filter((row) => row.site_type === division);
  const divisionIds = new Set(divisionSites.map((row) => Number(row.id)));
  const heldSites = state.sites.filter((site) => site.hold && divisionIds.has(Number(site.id)));
  const heldIds = Object.keys(state.held).map(Number).filter((id) => divisionIds.has(Number(state.employees.find((emp) => emp.id === id)?.site)));
  const amount = heldIds.reduce((sum, id) => {
    const emp = state.employees.find((e) => e.id === id);
    return emp ? sum + calcEmployee(state, emp).net : sum;
  }, 0);
  const known = monthSiteRows(state, month).filter((row) => divisionIds.has(Number(row.s.id)));
  const knownIds = new Set(known.map((row) => Number(row.s.id)));
  const history = [
    ...known,
    ...divisionSites.filter((site) => !knownIds.has(Number(site.id))).map((site) => ({
      s: { id: Number(site.id), name: site.site_name, div: division },
      n: 0,
      net: 0,
      left: 0,
      leftAmt: 0,
      why: "Payroll not started",
    })),
  ];
  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-secondary">Sites and employees on hold for {DIV[division]}, taken from HR Site attendance.</p>
      <div className="flex gap-2 border-b border-border">
        {[["hold", "Salary on hold"], ["hist", "Salary history"]].map(([id, label]) => (
          <button key={id} type="button" className={`px-3 py-2 text-xs ${tab === id ? "border-b-2 border-accent font-semibold text-accent" : "text-ink-secondary"}`} onClick={() => setUi((ui) => ({ ...ui, heldTab: id }))}>{label}</button>
        ))}
      </div>
      {tab === "hold" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <KpiTile label="Sites on hold" value={heldSites.length} />
            <KpiTile label="Employees on hold" value={heldIds.length} />
            <KpiTile label="Amount held" value={inr(amount)} sub="employees only" />
          </div>
          <SectionCard title="Sites on hold">
            <ScrollTable maxHeight="none">
              <thead><tr><Th>Site</Th><Th>Division</Th><Th>Reason</Th><Th /></tr></thead>
              <tbody>
                {heldSites.map((site) => (
                  <tr key={site.id}><Td>{site.name}</Td><Td>{DIV[site.div]}</Td><Td>{site.holdR}</Td><Td><SecondaryButton onClick={() => releaseSite(site.id)}>Release</SecondaryButton></Td></tr>
                ))}
                {!heldSites.length ? <tr><Td className="text-ink-muted">No sites on hold.</Td></tr> : null}
              </tbody>
            </ScrollTable>
          </SectionCard>
          <SectionCard title="Employees on hold">
            {heldIds.length ? (
              <ScrollTable maxHeight="none">
                <thead><tr><Th>Code</Th><Th>Employee</Th><Th>Site</Th><Th num>Amount held</Th><Th>Reason</Th><Th /></tr></thead>
                <tbody>
                  {heldIds.map((id) => {
                    const emp = state.employees.find((e) => e.id === id);
                    if (!emp) return null;
                    return (
                      <tr key={id}>
                        <Td>{emp.code}</Td><Td>{emp.name}</Td><Td>{siteOf(state, emp.site)?.name}</Td>
                        <Td num>{inr(calcEmployee(state, emp).net)}</Td><Td>{state.held[id]}</Td>
                        <Td><SecondaryButton onClick={() => releaseEmployee(id)}>Release</SecondaryButton></Td>
                      </tr>
                    );
                  })}
                </tbody>
              </ScrollTable>
            ) : <EmptyState title="No employee salary is held" message="Hold from Process payroll by searching the name." />}
          </SectionCard>
        </>
      ) : (
        <>
          <Field label="Month">
            <select className={inputClass()} value={month} onChange={(e) => setUi((ui) => ({ ...ui, histMonth: e.target.value }))}>
              {MONTHS.map((item) => <option key={item}>{item}</option>)}
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <KpiTile label="Salary disbursed" value={inr(history.reduce((t, row) => t + row.net, 0))} sub={`${history.reduce((t, row) => t + row.n, 0)} employees`} />
            <KpiTile label="Employees left" value={history.reduce((t, row) => t + row.left, 0)} sub={`${inr(history.reduce((t, row) => t + row.leftAmt, 0))} still to pay`} />
          </div>
          <SectionCard title="Salary already paid">
            <ScrollTable>
              <thead><tr><Th>Site</Th><Th>Division</Th><Th num>Employees paid</Th><Th num>Salary disbursed</Th><Th num>Left</Th><Th>Reason</Th></tr></thead>
              <tbody>
                {history.map((row) => (
                  <tr key={row.s.id}>
                    <Td>{row.s.name}</Td><Td>{DIV[row.s.div]}</Td><Td num>{row.n}</Td><Td num>{row.net ? inr(row.net) : "–"}</Td>
                    <Td num>{row.left ? <span className="inline-flex rounded-md border border-warning-border bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning">{row.left} · {inr(row.leftAmt)}</span> : <StatusPill label="Locked" />}</Td>
                    <Td>{row.why || "–"}</Td>
                  </tr>
                ))}
              </tbody>
            </ScrollTable>
            <p className="mt-2 text-xs text-ink-muted">Rows with employees left are reminders to pay them.</p>
          </SectionCard>
        </>
      )}
    </div>
  );
}

export function EmployeesView() {
  const { state, setUi } = usePayrollDemo();
  const division = state.ui.employeeDiv || "Fire";
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [attendanceSites, setAttendanceSites] = useState([]);
  const [peopleBySite, setPeopleBySite] = useState({});
  const siteFilter = state.ui.employeeSite || 0;

  useEffect(() => {
    setPage(0);
  }, [division]);

  useEffect(() => {
    let cancel = false;
    listAllSites()
      .then((rows) => { if (!cancel) setAttendanceSites(Array.isArray(rows) ? rows : []); })
      .catch((err) => console.error("Employees could not load HR Site attendance sites", err));
    return () => { cancel = true; };
  }, []);

  const divisionSites = attendanceSites.filter((row) => row.site_type === division);
  const divisionIds = divisionSites.map((row) => Number(row.id));
  const divisionKey = divisionIds.join(",");

  useEffect(() => {
    if (!divisionIds.length) {
      setPeopleBySite({});
      return undefined;
    }
    let cancel = false;
    listPeopleForSites({ siteIds: divisionIds })
      .then((res) => {
        if (cancel) return;
        const grouped = Object.fromEntries(divisionIds.map((id) => [id, []]));
        const rows = res?.rows || [];
        if (divisionIds.length === 1) grouped[divisionIds[0]] = rows;
        else {
          const allowed = new Set(divisionIds.map(String));
          rows.forEach((person) => {
            const assigns = res?.assignmentsByPerson?.[person.id] || res?.assignmentsByPerson?.[String(person.id)] || [];
            const current = assigns.find((item) => allowed.has(String(item.site_id)) && !item.to_date) || assigns.find((item) => allowed.has(String(item.site_id)));
            const id = Number(current?.site_id);
            if (grouped[id]) grouped[id].push(person);
          });
        }
        setPeopleBySite(grouped);
      })
      .catch((err) => console.error("Employees could not load people", err));
    return () => { cancel = true; };
  }, [divisionKey]);

  const siteName = (id) => divisionSites.find((site) => Number(site.id) === Number(id))?.site_name || "";
  const people = useMemo(() => (
    siteFilter
      ? (peopleBySite[siteFilter] || []).map((person) => ({ ...person, siteId: siteFilter }))
      : divisionIds.flatMap((id) => (peopleBySite[id] || []).map((person) => ({ ...person, siteId: id })))
  ), [peopleBySite, siteFilter, divisionKey]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return people.filter((person) => !q || String(person.full_name || "").toLowerCase().includes(q) || String(person.unique_code || "").toLowerCase().includes(q));
  }, [people, query]);
  const pageSize = 8;
  const slice = list.slice(page * pageSize, page * pageSize + pageSize);
  const selectedPerson = people.find((person) => Number(person.id) === Number(state.ui.employeeId));
  const selectedDemo = selectedPerson
    ? state.employees.find((emp) => emp.id === selectedPerson.id && (emp.code === selectedPerson.unique_code || emp.name === selectedPerson.full_name))
    : null;
  if (selectedDemo) return <EmployeeProfile emp={selectedDemo} />;
  if (selectedPerson) {
    return (
      <div className="space-y-4">
        <SecondaryButton onClick={() => setUi((ui) => ({ ...ui, employeeId: 0 }))}>‹ All employees</SecondaryButton>
        <div>
          <h2 className="text-lg font-semibold text-ink">{selectedPerson.full_name}</h2>
          <p className="text-xs text-ink-secondary">{siteName(selectedPerson.siteId)} · {selectedPerson.unique_code || "No code"}{selectedPerson.designation ? ` · ${selectedPerson.designation}` : ""}</p>
        </div>
        <SectionCard title="Personal information">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Info label="Employee ID" value={selectedPerson.unique_code || "–"} />
            <Info label="Site" value={siteName(selectedPerson.siteId) || "–"} />
            <Info label="Designation" value={selectedPerson.designation || "–"} />
          </div>
          <p className="mt-3 text-xs text-ink-muted">Salary details appear after this person is included in payroll.</p>
        </SectionCard>
      </div>
    );
  }
  const sitesWithStaff = divisionSites.filter((site) => (peopleBySite[site.id] || []).length).length;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <KpiTile label="Total sites" value={divisionSites.length} sub={`${sitesWithStaff} with employees`} />
        <KpiTile label="Total employees" value={people.length} sub={DIV[division]} />
        <KpiTile label="Showing" value={list.length} sub={siteFilter ? siteName(siteFilter) : "all sites"} />
      </div>
      <SectionCard title="Employees">
        <div className="mb-3 flex flex-wrap gap-3">
          <Field label="Site">
            <select className={inputClass()} value={siteFilter} onChange={(e) => { setUi((ui) => ({ ...ui, employeeSite: Number(e.target.value) })); setPage(0); }}>
              <option value={0}>All sites ({divisionSites.length})</option>
              {divisionSites.map((site) => <option key={site.id} value={site.id}>{site.site_name} ({(peopleBySite[site.id] || []).length})</option>)}
            </select>
          </Field>
          <Field label="Search name or code">
            <input className={inputClass()} value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} placeholder="Search" />
          </Field>
        </div>
        <ScrollTable>
          <thead><tr><Th>Employee</Th><Th>Site</Th><Th num>Monthly CTC</Th><Th num>Annual CTC</Th></tr></thead>
          <tbody>
            {slice.map((person) => {
              const demo = state.employees.find((emp) => emp.id === person.id && (emp.code === person.unique_code || emp.name === person.full_name));
              const ctc = demo ? monthlyCtc(state, demo) : 0;
              return (
                <tr key={`${person.siteId}-${person.id}`}>
                  <Td><button type="button" className="font-semibold text-accent underline" onClick={() => setUi((ui) => ({ ...ui, employeeId: person.id }))}>{person.full_name}</button><div className="text-[11px] text-ink-muted">{person.unique_code || "–"}</div></Td>
                  <Td>{siteName(person.siteId)}</Td>
                  <Td num>{ctc ? inr(ctc) : "–"}</Td>
                  <Td num>{ctc ? inr(ctc * 12) : "–"}</Td>
                </tr>
              );
            })}
            {!slice.length ? <tr><Td className="text-ink-muted">No employees at this site yet.</Td></tr> : null}
          </tbody>
        </ScrollTable>
        <div className="mt-3 flex items-center justify-between text-xs text-ink-secondary">
          <span>{list.length ? `${page * pageSize + 1}–${Math.min(list.length, (page + 1) * pageSize)} of ${list.length}` : "0"}</span>
          <div className="flex gap-2">
            <SecondaryButton disabled={page === 0} onClick={() => setPage((n) => n - 1)}>Previous</SecondaryButton>
            <SecondaryButton disabled={(page + 1) * pageSize >= list.length} onClick={() => setPage((n) => n + 1)}>Next</SecondaryButton>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}

function EmployeeProfile({ emp }) {
  const demo = usePayrollDemo();
  const { state, setUi } = demo;
  const site = siteOf(state, emp.site);
  const st = stateOf(state, site);
  const full = calcEmployee(state, { ...emp }, { full: true });
  const current = calcEmployee(state, emp);
  const ctc = full.gross + full.erc;
  const locked = state.runs[emp.site]?.status === "Locked";
  const seededStatutory = resolveStatutoryIdsForEmployee({
    employeeCode: emp.code || "",
    uan_no: emp.uanNo || "",
    esic_no: emp.ip || "",
  });
  const [form, setForm] = useState({
    mob: emp.mob || "",
    bank: "",
    ifsc: emp.ifsc || "",
    uanNo: emp.uanNo || seededStatutory.uan_no || "",
    ip: formatEsicForPayslip(emp.ip || seededStatutory.esic_no),
  });
  const [ctcInput, setCtcInput] = useState(String(Math.round(ctc)));
  const [bonus, setBonus] = useState({ name: "", amt: "", m: "November 2026" });
  const [target, setTarget] = useState(state.sites.find((s) => s.id !== emp.site)?.id || 0);
  const revealed = state.ui.revealBank?.[emp.id];
  const rates = state.rates;
  const pt = full.v.PT || 0;
  const eligibility = [
    ["PF", `On wages up to ${inr(rates.ceil)}`, true],
    ["ESI", full.gross <= rates.esiCov ? `Gross is within ${inr(rates.esiCov)}` : `Gross is above ${inr(rates.esiCov)}`, full.gross <= rates.esiCov],
    ["Professional tax", st.pt ? (pt ? `${inr(pt)} a month in ${st.n}` : `No tax at this gross in ${st.n}`) : `${st.n} does not levy PT`, pt > 0],
    ["Labour welfare fund", st.lwf ? `${inr(st.lw.e)} in ${(st.lw.m || []).join(", ") || "selected months"}` : `${st.n} has no LWF`, Boolean(st.lwf)],
    ["UAN on record", emp.uanNo ? "Available" : "Missing, needed for the PF file", Boolean(emp.uanNo)],
  ];
  const loans = state.loans.filter((loan) => loan.emp === emp.id);
  const allowances = layout(state, site.id).filter((c) => c.type === "Earning" && state.siteMap[site.id][c.id].sh === "alw" && state.siteMap[site.id][c.id].on);
  return (
    <div className="space-y-4">
      <SecondaryButton onClick={() => setUi((ui) => ({ ...ui, employeeId: 0 }))}>‹ All employees</SecondaryButton>
      <div>
        <h2 className="text-lg font-semibold text-ink">{emp.name}</h2>
        <p className="text-xs text-ink-secondary">{site.name} · {st.n} · monthly CTC {inr(ctc)} · annual {inr(ctc * 12)}</p>
      </div>
      <SectionCard title="Personal information">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Info label="Employee ID" value={`EMP-${String(emp.id).padStart(4, "0")}`} />
          <Info label="Site" value={site.name} />
          <Info label="State" value={st.n} />
          <Field label="Mobile number"><input className={inputClass()} value={form.mob} onChange={(e) => setForm({ ...form, mob: e.target.value })} /></Field>
          <Field label="Bank account number">
            <input className={inputClass()} value={revealed ? emp.bank : form.bank} placeholder={maskAccount(emp.bank) || "Re-enter to change"} onFocus={() => { if (!revealed) demo.revealBank(emp.id); }} onChange={(e) => setForm({ ...form, bank: e.target.value })} />
          </Field>
          <Field label="IFSC"><input className={inputClass()} value={form.ifsc} onChange={(e) => setForm({ ...form, ifsc: e.target.value.toUpperCase() })} /></Field>
          <Field label="UAN"><input className={inputClass()} value={form.uanNo} onChange={(e) => setForm({ ...form, uanNo: e.target.value })} /></Field>
          <Field label="ESIC IP number"><input className={inputClass()} value={form.ip} onChange={(e) => setForm({ ...form, ip: e.target.value })} /></Field>
        </div>
        <div className="mt-3"><PrimaryButton onClick={() => demo.saveEmployee(emp.id, { mob: form.mob, ifsc: form.ifsc, uanNo: form.uanNo, ip: form.ip, ...(form.bank ? { bank: form.bank } : {}) })}>Save</PrimaryButton></div>
      </SectionCard>
      <SectionCard title="Set CTC">
        <p className="mb-2 text-xs text-ink-secondary">Enter the monthly CTC. Basic is worked out so the components add up to it. A locked month at this site is left unchanged.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Monthly CTC (₹)"><input className={inputClass()} type="number" min="0" value={ctcInput} onChange={(e) => setCtcInput(e.target.value)} /></Field>
          <PrimaryButton disabled={locked} onClick={() => {
            if (locked) { toast.warning("This employee is in a locked payroll for the current month. CTC can change from the next unlocked month."); return; }
            demo.setCtc(emp.id, ctcInput);
          }}>Save</PrimaryButton>
        </div>
        {locked ? <p className="mt-2 text-xs text-warning">Transfer and CTC changes are blocked while {site.name} is locked for {state.month}.</p> : null}
      </SectionCard>
      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="CTC structure">
          <p className="mb-2 text-[11px] text-ink-muted">Arranged as set for {site.name}, at full attendance.</p>
          {full.earn.map((row) => <Line key={row.id} label={row.l} value={inr(row.v)} />)}
          <Line label={componentName(state, site.id, "GROSS")} value={inr(full.gross)} strong />
          {full.ded.map((row) => <Line key={row.id} label={row.l} value={inr(row.v)} />)}
          <Line label="Net payable" value={inr(full.net)} strong />
          <div className="my-2 border-t border-border" />
          {full.er.map((row) => <Line key={row.id} label={`${row.l} (employer)`} value={inr(row.v)} />)}
          <Line label="Monthly CTC" value={inr(ctc)} strong />
        </SectionCard>
        <SectionCard title="Salary history">
          <Line label={`This month (${state.month})`} value={inr(current.net)} />
          {[["September 2026", 0.97], ["August 2026", 0.94], ["July 2026", 0.92]].map(([label, factor]) => <Line key={label} label={label} value={inr(current.net * factor)} />)}
          <h4 className="mt-3 text-xs font-semibold">Revisions</h4>
          {(emp.rev || []).length ? emp.rev.map((rev, i) => <Line key={i} label={rev.d} value={`${inr(rev.a)} → ${inr(rev.b)} basic`} />) : <p className="text-xs text-ink-muted">No revisions yet.</p>}
        </SectionCard>
      </div>
      <SectionCard title="Allowances and upcoming bonus">
        {allowances.map((c) => <Line key={c.id} label={componentName(state, site.id, c.id)} value="On the allowance sheet" />)}
        {(emp.bonus || []).map((item, i) => <Line key={i} label={`Bonus: ${item.name} · ${item.m}`} value={inr(item.amt)} />)}
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Bonus name"><input className={inputClass()} value={bonus.name} onChange={(e) => setBonus({ ...bonus, name: e.target.value })} placeholder="e.g. Diwali bonus" /></Field>
          <Field label="Amount (₹)"><input className={inputClass()} type="number" min="0" value={bonus.amt} onChange={(e) => setBonus({ ...bonus, amt: e.target.value })} /></Field>
          <Field label="Paid in">
            <select className={inputClass()} value={bonus.m} onChange={(e) => setBonus({ ...bonus, m: e.target.value })}>
              {["November 2026", "December 2026", "January 2027", "February 2027", "March 2027"].map((m) => <option key={m}>{m}</option>)}
            </select>
          </Field>
          <SecondaryButton onClick={() => {
            if (!bonus.name.trim() || !(Number(bonus.amt) > 0)) { toast.warning("Enter a bonus name and amount."); return; }
            demo.addBonus(emp.id, { name: bonus.name.trim(), amt: Math.round(Number(bonus.amt)), m: bonus.m });
            setBonus({ name: "", amt: "", m: bonus.m });
          }}>Add bonus</SecondaryButton>
        </div>
      </SectionCard>
      <SectionCard title="Compliance eligibility">
        {eligibility.map(([label, reason, ok]) => (
          <div key={label} className="flex items-center justify-between gap-3 border-b border-divider py-2 text-xs">
            <span>{label}<div className="text-[11px] text-ink-muted">{reason}</div></span>
            <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${ok ? "border-success-border bg-success-soft text-success" : "border-warning-border bg-warning-soft text-warning"}`}>{ok ? "Eligible" : "Not applicable"}</span>
          </div>
        ))}
      </SectionCard>
      <SectionCard title="Loans and advances">
        {loans.length ? loans.map((loan) => (
          <div key={loan.id} className="border-b border-divider py-2 text-xs">
            <div className="flex justify-between gap-2"><span>{loan.type} of {inr(loan.amt)}, {inr(loan.emi)} a month</span><span>{loan.rem ? `${inr(loan.rem)} left` : "Cleared"}</span></div>
            <div className="text-[11px] text-ink-muted">{loan.hist?.map((h) => `${h.m}: ${inr(h.v)}`).join(" · ") || "No recoveries yet"}</div>
          </div>
        )) : <p className="text-xs text-ink-muted">No loans or advances. Add them on Loans and advances.</p>}
      </SectionCard>
      <SectionCard title="Site transfer">
        <p className="mb-2 text-xs text-ink-secondary">Moves the employee to another site. CTC, salary history, loans and bonus go with them.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Transfer to">
            <select className={inputClass()} value={target} onChange={(e) => setTarget(Number(e.target.value))}>
              {state.sites.filter((s) => s.id !== emp.site).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <PrimaryButton disabled={locked} onClick={() => {
            if (locked) { toast.warning(`${emp.name} is in a locked payroll at ${site.name} for this month. Transfer after the month is paid, or release is not available on a locked run.`); return; }
            demo.transfer(emp.id, target);
          }}>Transfer</PrimaryButton>
        </div>
        {(emp.tr || []).map((row, i) => <Line key={i} label={`${row.d}: ${siteOf(state, row.f)?.name} → ${siteOf(state, row.t)?.name}`} value={`basic ${inr(row.b)}`} />)}
      </SectionCard>
    </div>
  );
}

function Info({ label, value }) {
  return <div className="rounded-control bg-surface-sunken px-3 py-2"><span className="block text-[11px] text-ink-muted">{label}</span><b className="text-xs">{value}</b></div>;
}
function Line({ label, value, strong }) {
  return <div className={`flex justify-between gap-3 py-1 text-xs ${strong ? "font-semibold" : ""}`}><span>{label}</span><span className="tabular-nums">{value}</span></div>;
}
