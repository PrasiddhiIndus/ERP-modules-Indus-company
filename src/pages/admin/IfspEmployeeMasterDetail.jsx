import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, User } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../contexts/AuthContext";
import { employmentTypeLabel } from "../../utils/employeeMasterReminders";
import { formatDateDdMmYyyy } from "../../utils/dateDisplay";
import { PageTaskHeader, SectionCard, StatusChip } from "../../components/erpUi";
import EmployeeMasterPersonalForm from "./employeeMaster/EmployeeMasterPersonalForm";
import AnnexureCtcPanel from "../adminOperations/salaryAdmin/AnnexureCtcPanel";
import { dbListFormulaOverrideEmployeeIds } from "../adminOperations/salaryAdmin/salaryDb";
import {
  FORMULA_OVERRIDE_EVENT,
  loadLocalFormulaOverrides,
} from "../adminOperations/salaryAdmin/ctcProfileFormulas";
import {
  emptyEmployeeDeductions,
  getEmployeeDeductions,
  saveEmployeeDeductions,
} from "./employeeMaster/deductions/deductionsStore";
import {
  fetchEmployeeLoans,
  fetchEmployeeSalaryAdvances,
  fetchEmployeeUnpaidPaid,
} from "./employeeMaster/deductions/deductionsDb";
import EmployeeLoanTab from "./employeeMaster/deductions/EmployeeLoanTab";
import EmployeeSalAdvTab from "./employeeMaster/deductions/EmployeeSalAdvTab";
import EmployeeUnpaidPaidTab from "./employeeMaster/deductions/EmployeeUnpaidPaidTab";
import EmployeeTdsTab from "./employeeMaster/deductions/EmployeeTdsTab";
import EmployeeForm16Tab from "./employeeMaster/deductions/EmployeeForm16Tab";
import EmployeeLeavesTab from "./employeeMaster/EmployeeLeavesTab";
import EmployeeToursTab from "./employeeMaster/EmployeeToursTab";
import EmployeeAppointmentLetterCard from "./employeeMaster/EmployeeAppointmentLetterCard";
import EmployeeMasterDocumentsPanel from "./employeeMaster/EmployeeMasterDocumentsPanel";
import EmployeeSalaryHistoryTab from "./employeeMaster/EmployeeSalaryHistoryTab";
import EmployeePayslipsTab from "./employeeMaster/EmployeePayslipsTab";
import { fetchEmployeeMasterCreatedBy } from "./employeeMaster/employeeMasterHistory";
import { fetchOpenVariancesForEmployee } from "../adminOperations/salaryAdmin/salaryMonthProcessing";
import {
  canAccessSalaryAdmin,
  EMPLOYEE_MASTER_BASIC_TAB_IDS,
} from "../adminOperations/salaryAdmin/salaryAccess";

const TABS = [
  { id: "personal", label: "Personal details" },
  { id: "ctc", label: "CTC details" },
  { id: "leaves", label: "Leaves" },
  { id: "tours", label: "Tours" },
  { id: "loan", label: "Loan" },
  { id: "sal-adv", label: "Sal Adv" },
  { id: "unpaid-paid", label: "Unpaid / Paid Salary" },
  { id: "tds", label: "TDS" },
  { id: "form-16", label: "Form 16" },
  { id: "salary-history", label: "Salary history" },
  { id: "payslips", label: "Payslips" },
  { id: "documents", label: "Documents and Forms" },
  { id: "fnf", label: "F&F" },
];

const PLACEHOLDER_COPY = {};

const CONTENT_TABS = new Set([
  "personal",
  "ctc",
  "leaves",
  "tours",
  "loan",
  "sal-adv",
  "unpaid-paid",
  "tds",
  "form-16",
  "salary-history",
  "payslips",
]);

function statusSeverity(status) {
  if (status === "Active") return "info";
  if (status === "Inactive" || status === "Left") return "critical";
  return "warning";
}

function PlaceholderPanel({ tabId }) {
  const copy = PLACEHOLDER_COPY[tabId] || {
    title: "Coming soon",
    body: "This section is not available yet.",
  };
  return (
    <SectionCard title={copy.title}>
      <p className="text-sm text-ink-secondary">{copy.body}</p>
    </SectionCard>
  );
}

function mapHrLoan(row) {
  return {
    id: String(row.id),
    principal: Number(row.principal) || 0,
    balance_outstanding: Number(row.balance_outstanding) || 0,
    months: null,
    months_remaining: null,
    installment_amount: Number(row.installment_amount) || 0,
    start_month: row.start_month ? String(row.start_month).slice(0, 7) : "",
    end_month: row.end_month ? String(row.end_month).slice(0, 7) : "",
    status: row.status || "active",
    remarks: row.remarks || "",
    recoveries: [],
    created_at: row.created_at,
    updated_at: row.updated_at,
    from_hr: true,
  };
}

export default function IfspEmployeeMasterDetail() {
  const { employeeId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, userProfile } = useAuth();

  const salaryAdmin = canAccessSalaryAdmin(userProfile, user);
  const visibleTabs = useMemo(
    () =>
      salaryAdmin
        ? TABS
        : TABS.filter((t) => EMPLOYEE_MASTER_BASIC_TAB_IDS.includes(t.id)),
    [salaryAdmin]
  );

  const tabParam = searchParams.get("tab") || "personal";
  const activeTab = visibleTabs.some((t) => t.id === tabParam) ? tabParam : "personal";

  const [employee, setEmployee] = useState(null);
  const [customCtcFormula, setCustomCtcFormula] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [salaryVariances, setSalaryVariances] = useState([]);
  const [createdBy, setCreatedBy] = useState({ display: "—", createdAt: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deductions, setDeductions] = useState(() => emptyEmployeeDeductions());

  const persistDeductions = useCallback(
    (next) => {
      setDeductions(next);
      saveEmployeeDeductions(employeeId, next);
    },
    [employeeId]
  );

  useEffect(() => {
    let cancel = false;
    const refresh = async () => {
      const local = Object.keys(loadLocalFormulaOverrides(employeeId)).length > 0;
      let remote = false;
      try {
        const ids = await dbListFormulaOverrideEmployeeIds();
        remote = ids.includes(String(employeeId));
      } catch {
        remote = false;
      }
      if (!cancel) setCustomCtcFormula(local || remote);
    };
    refresh();
    window.addEventListener(FORMULA_OVERRIDE_EVENT, refresh);
    return () => {
      cancel = true;
      window.removeEventListener(FORMULA_OVERRIDE_EVENT, refresh);
    };
  }, [employeeId]);

  const reloadLoanAdvanceFromDb = useCallback(async () => {
    if (!employeeId) return;
    try {
      const [loans, salaryAdvances, unpaidPaid] = await Promise.all([
        fetchEmployeeLoans(employeeId),
        fetchEmployeeSalaryAdvances(employeeId),
        fetchEmployeeUnpaidPaid(employeeId).catch(() => []),
      ]);
      setDeductions((prev) => {
        const next = {
          ...prev,
          loans,
          salaryAdvances,
          unpaidPaid,
        };
        const local = getEmployeeDeductions(employeeId);
        saveEmployeeDeductions(employeeId, {
          ...local,
          loans,
          salaryAdvances,
          unpaidPaid,
        });
        return next;
      });
    } catch (err) {
      console.warn("Employee Master: loan/advance/unpaid reload failed", err);
    }
  }, [employeeId]);

  const load = useCallback(async (opts = {}) => {
    const soft = Boolean(opts.soft);
    try {
      if (!soft) setLoading(true);
      setError("");
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        setEmployee(null);
        setEmployees([]);
        setSalaryVariances([]);
        setError("Session expired. Please log in again.");
        return;
      }

      const [oneRes, allRes] = await Promise.all([
        supabase
          .from("admin_ifsp_employee_master")
          .select("*")
          .eq("id", employeeId)
          .maybeSingle(),
        supabase
          .from("admin_ifsp_employee_master")
          .select("*")
          .order("employee_id", { ascending: true }),
      ]);

      if (oneRes.error) throw oneRes.error;
      if (allRes.error) throw allRes.error;
      if (!oneRes.data) {
        setEmployee(null);
        setEmployees(allRes.data || []);
        setSalaryVariances([]);
        setError("Employee not found.");
        return;
      }
      setEmployee(oneRes.data);
      setEmployees(allRes.data || []);

      try {
        const creator = await fetchEmployeeMasterCreatedBy(
          oneRes.data.id,
          oneRes.data.created_by || null
        );
        setCreatedBy(creator);
      } catch (creatorErr) {
        console.warn("Employee Master: created-by soft-load skipped", creatorErr);
        setCreatedBy({
          display: oneRes.data.created_by || "—",
          createdAt: oneRes.data.created_at || null,
          name: oneRes.data.created_by || null,
          employeeCode: null,
        });
      }

      if (!soft) {
        const local = getEmployeeDeductions(employeeId);
        let merged = { ...local };

        try {
          const [loans, salaryAdvances, unpaidPaid] = await Promise.all([
            fetchEmployeeLoans(employeeId),
            fetchEmployeeSalaryAdvances(employeeId),
            fetchEmployeeUnpaidPaid(employeeId).catch(() => null),
          ]);
          merged = {
            ...merged,
            loans,
            salaryAdvances,
            ...(unpaidPaid ? { unpaidPaid } : {}),
          };
          saveEmployeeDeductions(employeeId, merged);
        } catch (dbErr) {
          console.warn("Employee Master: salary loan/advance DB load failed", dbErr);
          // Soft fallback: local + optional HR loans if DB tables missing
          if (!local.loans?.length) {
            try {
              const { data: hrLoans, error: hrErr } = await supabase
                .from("hr_payroll_loans")
                .select("*")
                .eq("employee_master_id", employeeId)
                .order("created_at", { ascending: false });
              if (!hrErr && hrLoans?.length) {
                merged = { ...merged, loans: hrLoans.map(mapHrLoan) };
                saveEmployeeDeductions(employeeId, merged);
              }
            } catch (hrLoadErr) {
              console.warn("Employee Master: HR loans soft-load skipped", hrLoadErr);
            }
          }
        }
        setDeductions(merged);

        try {
          const vars = await fetchOpenVariancesForEmployee(oneRes.data.id);
          setSalaryVariances(vars || []);
        } catch (varErr) {
          console.warn("Employee Master: salary variances soft-load skipped", varErr);
          setSalaryVariances([]);
        }
      }
    } catch (err) {
      console.error("Employee Master detail: load failed", err);
      if (!soft) {
        setEmployee(null);
        setSalaryVariances([]);
        setError("Could not load employee. Please try again.");
      }
    } finally {
      if (!soft) setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    load();
  }, [load]);

  // After Excel import elsewhere, soft-refresh Personal details from DB (keep form mounted)
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      load({ soft: true });
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const setTab = (id) => {
    const next = new URLSearchParams(searchParams);
    if (id === "personal") next.delete("tab");
    else next.set("tab", id);
    setSearchParams(next, { replace: true });
  };

  const listPath = "/app/admin/employee/master";

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" />
      </div>
    );
  }

  if (!employee) {
    return (
      <div className="p-6 space-y-3 max-w-3xl">
        <Link to={listPath} className="inline-flex items-center gap-1.5 text-sm text-blue-700 hover:underline">
          <ArrowLeft className="h-4 w-4" />
          Back to Employee Master
        </Link>
        <p className="text-sm text-red-600">{error || "Employee not found."}</p>
      </div>
    );
  }

  const name = employee.full_name || "Employee";
  const code = employee.employee_code || employee.employee_id || "—";
  const segment = employmentTypeLabel(employee.employment_type || employee.employee_id) || "—";

  return (
    <div className="h-[calc(100vh-7rem)] min-h-[28rem] bg-gray-50 flex flex-col overflow-hidden">
      <div className="max-w-[1400px] w-full mx-auto px-4 md:px-6 pt-4 md:pt-6 flex flex-col flex-1 min-h-0 gap-4">
        {/* Static top: back + identity */}
        <div className="shrink-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => navigate(listPath)}
              className="inline-flex items-center gap-1.5 text-sm text-blue-700 hover:text-blue-900"
            >
              <ArrowLeft className="h-4 w-4" />
              Employee Master
            </button>
          </div>

          <PageTaskHeader
            title={name}
            subtitle={[code, employee.designation, employee.department, segment]
              .filter(Boolean)
              .join(" · ")}
          >
            <StatusChip label={employee.status || "—"} severity={statusSeverity(employee.status)} />
            {employee.status === "Onboarding" ? (
              <Link
                to={`/app/admin/employee/onboarding?employee=${employee.id}`}
                className="inline-flex h-8 items-center rounded-lg border border-gray-300 bg-white px-3 text-xs font-medium hover:bg-gray-50"
              >
                Open in Onboarding
              </Link>
            ) : null}
          </PageTaskHeader>

          {salaryAdmin && salaryVariances.length > 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-4 py-3 text-sm text-amber-950">
              <p className="font-medium text-amber-900">Salary sheet differs from master</p>
              <p className="mt-1 text-amber-800/90 text-xs leading-relaxed">
                Open differences for{" "}
                {[
                  ...new Set(
                    salaryVariances.map((v) => {
                      const mk = String(v.month_key || "");
                      const [y, m] = mk.split("-");
                      if (!y || !m) return mk || "—";
                      const label = new Date(Number(y), Number(m) - 1, 1).toLocaleString("en-IN", {
                        month: "short",
                        year: "2-digit",
                      });
                      return `${label} (rev ${v.revision_no || "—"})`;
                    })
                  ),
                ].join(", ")}
                . Master data was not changed — review in Salary Processing.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...new Set(salaryVariances.map((v) => v.month_key).filter(Boolean))].map((mk) => (
                  <Link
                    key={mk}
                    to={`/app/admin/salary-admin/salary-processing`}
                    className="inline-flex items-center rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-50"
                  >
                    Open Salary Processing · {mk}
                  </Link>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white px-4 py-3">
            <div className="h-14 w-14 rounded-full bg-gray-100 border border-gray-200 flex items-center justify-center shrink-0">
              <User className="h-7 w-7 text-gray-400" aria-hidden />
            </div>
            <div className="min-w-0 text-sm text-gray-700 space-y-0.5">
              <p>
                <span className="text-gray-500">Machine ID:</span>{" "}
                <span className="font-mono font-medium text-gray-900">{employee.employee_id || "—"}</span>
              </p>
              <p>
                <span className="text-gray-500">Location:</span> {employee.location || "—"}
              </p>
              <p>
                <span className="text-gray-500">Created by:</span>{" "}
                <span className="font-medium text-gray-900">{createdBy.display || "—"}</span>
                {createdBy.createdAt || employee.created_at ? (
                  <span className="text-gray-500">
                    {" "}
                    ·{" "}
                    {formatDateDdMmYyyy(createdBy.createdAt || employee.created_at) ||
                      new Date(createdBy.createdAt || employee.created_at).toLocaleString("en-IN")}
                  </span>
                ) : null}
              </p>
            </div>
          </div>
        </div>

        {/* Static sections nav + independently scrolling main */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4 lg:gap-6 pb-4 md:pb-6">
          <aside className="w-full lg:w-52 shrink-0 flex flex-col min-h-0 max-h-48 lg:max-h-none">
            <nav
              className="rounded-lg border border-gray-200 bg-white flex flex-col flex-1 min-h-0 overflow-hidden"
              aria-label="Employee profile sections"
            >
              <p className="shrink-0 px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wide text-gray-500 border-b border-gray-100 bg-gray-50">
                Sections
              </p>
              <ul className="flex-1 min-h-0 overflow-y-auto py-1 overscroll-contain">
                {visibleTabs.map((tab) => {
                  const active = activeTab === tab.id;
                  const formulaTab = tab.id === "ctc" && customCtcFormula;
                  return (
                    <li key={tab.id}>
                      <button
                        type="button"
                        onClick={() => setTab(tab.id)}
                        className={[
                          "w-full text-left px-3 py-2 text-sm border-l-2 transition-colors",
                          active
                            ? "border-blue-600 bg-blue-50 text-blue-800 font-semibold"
                            : formulaTab
                              ? "border-emerald-400 bg-emerald-50 text-emerald-900 font-medium"
                              : "border-transparent text-gray-600 hover:bg-gray-50 hover:text-gray-900",
                        ].join(" ")}
                      >
                        <span className="inline-flex items-center gap-2">
                          {tab.label}
                          {formulaTab ? (
                            <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                              Custom
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </aside>

          <div className="min-w-0 flex-1 min-h-0 overflow-y-auto overscroll-contain pr-0.5">
            {activeTab === "personal" ? (
              <div className="space-y-4">
                <SectionCard title="Personal details">
                  <EmployeeMasterPersonalForm
                    employee={employee}
                    employees={employees}
                    variant="page"
                    showCancel={false}
                    onSaved={(saved) => {
                      if (saved) {
                        setEmployee((prev) => ({ ...prev, ...saved }));
                        setEmployees((list) =>
                          (list || []).map((row) =>
                            String(row.id) === String(saved.id) ? { ...row, ...saved } : row
                          )
                        );
                      } else {
                        load();
                      }
                    }}
                  />
                </SectionCard>
                <SectionCard title="Audit trail">
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div>
                      <dt className="text-[11px] font-medium text-ink-muted uppercase tracking-wide">
                        Created by
                      </dt>
                      <dd className="mt-0.5 font-medium text-ink-strong">
                        {createdBy.name || createdBy.display || "—"}
                      </dd>
                      {createdBy.employeeCode ? (
                        <dd className="text-xs text-ink-secondary mt-0.5">
                          Employee code · {createdBy.employeeCode}
                        </dd>
                      ) : null}
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium text-ink-muted uppercase tracking-wide">
                        Created on
                      </dt>
                      <dd className="mt-0.5 font-medium text-ink-strong">
                        {createdBy.createdAt || employee.created_at
                          ? formatDateDdMmYyyy(createdBy.createdAt || employee.created_at) ||
                            new Date(createdBy.createdAt || employee.created_at).toLocaleString(
                              "en-IN"
                            )
                          : "—"}
                      </dd>
                      <dd className="text-[11px] text-ink-muted mt-1">
                        Set when the record was first saved. Later edits do not change this.
                      </dd>
                    </div>
                  </dl>
                </SectionCard>
              </div>
            ) : null}

            {activeTab === "ctc" ? (
              <div className="rounded-lg border border-gray-200 bg-white overflow-hidden">
                <AnnexureCtcPanel
                  employee={employee}
                  onEmployeeUpdated={(saved) => setEmployee((prev) => ({ ...prev, ...saved }))}
                />
              </div>
            ) : null}

            {activeTab === "leaves" ? <EmployeeLeavesTab employee={employee} /> : null}

            {activeTab === "tours" ? <EmployeeToursTab employee={employee} /> : null}

            {activeTab === "loan" ? (
              <EmployeeLoanTab
                employeeId={employeeId}
                records={deductions.loans}
                onReload={reloadLoanAdvanceFromDb}
              />
            ) : null}

            {activeTab === "sal-adv" ? (
              <EmployeeSalAdvTab
                employeeId={employeeId}
                records={deductions.salaryAdvances}
                onReload={reloadLoanAdvanceFromDb}
              />
            ) : null}

            {activeTab === "unpaid-paid" ? (
              <EmployeeUnpaidPaidTab
                employeeId={employeeId}
                records={deductions.unpaidPaid}
                onReload={reloadLoanAdvanceFromDb}
              />
            ) : null}

            {activeTab === "tds" ? (
              <EmployeeTdsTab
                tds={deductions.tds}
                panHint={employee.pan_card_no || ""}
                onChange={(tds) => persistDeductions({ ...deductions, tds })}
              />
            ) : null}

            {activeTab === "form-16" ? (
              <EmployeeForm16Tab
                records={deductions.form16}
                employeeName={employee.full_name || ""}
                onChange={(form16) => persistDeductions({ ...deductions, form16 })}
              />
            ) : null}

            {activeTab === "salary-history" ? <EmployeeSalaryHistoryTab employee={employee} /> : null}

            {activeTab === "payslips" ? (
              <EmployeePayslipsTab
                employee={employee}
                openSlipId={searchParams.get("slip") || ""}
                openMonth={searchParams.get("month") || ""}
              />
            ) : null}

            {activeTab === "documents" ? (
              <div className="space-y-4">
                <EmployeeAppointmentLetterCard employeeId={employee.id} />
                <EmployeeMasterDocumentsPanel employee={employee} />
              </div>
            ) : null}

            {activeTab === "fnf" ? (
              <SectionCard title="Full & Final">
                <div className="space-y-3 text-sm">
                  <p className="text-ink-secondary">
                    Last working day:{" "}
                    <span className="font-medium text-ink">
                      {formatDateDdMmYyyy(employee.date_of_leaving) || "Not set"}
                    </span>
                  </p>
                  <div className="flex items-center gap-2 text-ink-secondary">
                    <span>Status:</span>
                    <StatusChip label={employee.status || "—"} severity={statusSeverity(employee.status)} />
                  </div>
                  <Link
                    to="/app/admin/employee/exit-ff"
                    className="inline-flex items-center h-8 px-3 rounded-lg bg-accent text-white text-xs font-medium hover:bg-accent-deep"
                  >
                    Open F &amp; F register
                  </Link>
                </div>
              </SectionCard>
            ) : null}

            {activeTab !== "fnf" && activeTab !== "documents" && !CONTENT_TABS.has(activeTab) ? (
              <PlaceholderPanel tabId={activeTab} />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
