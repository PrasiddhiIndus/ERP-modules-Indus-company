/**
 * Salary Admin — month processing (sample sheet workflow).
 * Tables: admin_salary_month_runs / lines / revisions / employee variances.
 */

import { supabase } from "../../../lib/supabase";
import { isSupabaseRealtimeEnabled } from "../../../lib/supabaseConfig";
import { EMPLOYEE_MASTER_TABLE } from "../../../modules/payroll/integrations";
import {
  attendanceEmpCodeLookupVariants,
  fetchMonthlyRegisterPayrollTotals,
  registerPresentDaySummaryCreditForCell,
} from "../../../lib/attendanceDaily";
import {
  canonicalDepartmentLabel,
  departmentInSelection,
} from "../../../lib/employeeMasterDepartments";
import {
  applySalarySheetToEmployeeMasters,
} from "../../admin/employeeMaster/deductions/deductionsStore";
import {
  applySalarySheetLinesToDb,
  reverseSalarySheetDeductionsForMonth,
  seedSalaryDeductionsMapFromDb,
} from "../../admin/employeeMaster/deductions/deductionsDb";
import { resolvePersonComponentsForPayroll } from "./salaryComponentsCatalog";
import { resolveStatutoryIdsForEmployee } from "../../../lib/employeeStatutoryIds";
import {
  annexureFromLine,
  annexureLineInputs,
  isTakeHomeStructure,
  voucherLineSnapFromStructure,
  readVoucherFull,
  hasGenerateVoucher,
  prorateVoucherByPresentDays,
  CONSULTANT_FULL_PAY_MIN_DAYS,
  consultantEarnedAmount,
  consultantPayableDays,
  consultantPayableDaysFromSources,
} from "./annexureCtcRecord";
import {
  appendProcessBatch,
  applyRevisionToRunSheet,
  flattenProcessedSheetRows,
  getRunSheetNo,
  nextSheetSequenceForRun,
} from "./salarySheetNumbers";
import {
  DEFAULT_MONTH_DAYS,
  computeProcessingRow,
  defaultPtForGross,
  fetchSalaryStructureMapForMonth,
  formatINRPlain,
  mediclaimApplicable,
  resolveHraMonthly,
} from "./salaryData";
import {
  applyManualLwpToSalaryLine,
  findManualLwpAdjustment,
} from "./salaryManualLwpAdjustments";

export { getRunSheetNo, formatRunSheetNo } from "./salarySheetNumbers";

export const MONTH_RUNS_TABLE = "admin_salary_month_runs";
export const MONTH_LINES_TABLE = "admin_salary_month_lines";
export const RUN_REVISIONS_TABLE = "admin_salary_run_revisions";
export const VARIANCE_TABLE = "admin_employee_salary_variances";
export const PAYSLIPS_TABLE = "admin_salary_payslips";

const MASTER_COMPARE_FIELDS = [
  { key: "employee_code", master: "employee_code", label: "Employee ID" },
  { key: "account_no", master: "bank_account_no", label: "Account Number" },
  { key: "ifsc", master: "ifsc_code", label: "IFSC" },
  { key: "confirmation_date", master: "confirmation_date", label: "Confirmation date" },
  { key: "designation", master: "designation", label: "Designation" },
];

export function monthKey(year, month) {
  const y = Number(year);
  const m = Number(month);
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function monthLabel(year, month) {
  const d = new Date(Number(year), Number(month) - 1, 1);
  return d.toLocaleString("en-IN", { month: "short", year: "2-digit" });
}

async function currentUserMeta() {
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return { id: user?.id || null, email: user?.email || "" };
  } catch {
    return { id: null, email: "" };
  }
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round0(v) {
  return Math.round(num(v));
}

function str(v) {
  return v == null ? "" : String(v).trim();
}

/** First non-empty identity value. Skips placeholders the slip uses when a number is missing. */
function firstId(...values) {
  for (const value of values) {
    const text = str(value);
    if (text && text !== "—" && text !== "Not linked" && text !== "Not applicable") return text;
  }
  return "";
}

/** YYYY-MM from a date-like value (joining / W.E.F.). */
export function yearMonthFromDate(value) {
  if (value == null || value === "") return null;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** On roll for this pay month: joined in this month or earlier. Missing date stays listed (with a warning). */
export function isEmployeeOnRollForPayMonth(dateOfJoining, year, month) {
  const doj = yearMonthFromDate(dateOfJoining);
  if (!doj) return true;
  return doj <= monthKey(year, month);
}

function digitsOnly(v) {
  return str(v).replace(/\s+/g, "");
}

export function collectRosterIdentityStats(employees) {
  const codeCounts = new Map();
  const acctCounts = new Map();
  for (const emp of employees || []) {
    const code = str(emp.employee_code || emp.employee_id).toUpperCase();
    const acct = digitsOnly(emp.bank_account_no);
    if (code) codeCounts.set(code, (codeCounts.get(code) || 0) + 1);
    if (acct) acctCounts.set(acct, (acctCounts.get(acct) || 0) + 1);
  }
  return { codeCounts, acctCounts };
}

export function payrollIdentityErrors(emp, stats = {}) {
  const errors = [];
  const code = str(emp?.employee_code || emp?.employee_id);
  const acct = digitsOnly(emp?.bank_account_no);
  const ifsc = str(emp?.ifsc_code);
  if (!code) errors.push("Employee ID is missing.");
  if (!acct) errors.push("Bank account is missing.");
  if (acct && !ifsc) errors.push("IFSC is missing for this bank account.");
  if (!yearMonthFromDate(emp?.date_of_joining)) errors.push("Date of joining is missing.");
  if (code && stats.codeCounts?.get(code.toUpperCase()) > 1) {
    errors.push("This employee ID is on more than one record.");
  }
  if (acct && stats.acctCounts?.get(acct) > 1) {
    errors.push("This bank account is on more than one employee.");
  }
  return errors;
}

export function lineIdentityErrors(line, employee, stats) {
  const errors = payrollIdentityErrors(employee || {}, stats);
  if (!employee) {
    errors.push("Employee record was not found for this salary row.");
    return [...new Set(errors)];
  }
  if (
    line?.employee_master_id != null &&
    employee.id != null &&
    String(line.employee_master_id) !== String(employee.id)
  ) {
    errors.push("Salary row is linked to a different employee.");
  }
  const masterCode = str(employee.employee_code || employee.employee_id).toUpperCase();
  const lineCode = str(line?.employee_code).toUpperCase();
  if (masterCode && lineCode && masterCode !== lineCode) {
    errors.push("Employee ID on this row does not match the employee record.");
  }
  if (!line?.alreadyProcessed) {
    const masterAcct = digitsOnly(employee.bank_account_no);
    const lineAcct = digitsOnly(line?.account_no);
    if (masterAcct && lineAcct && masterAcct !== lineAcct) {
      errors.push("Bank account does not match this employee.");
    }
    const masterIfsc = str(employee.ifsc_code).toUpperCase();
    const lineIfsc = str(line?.ifsc).toUpperCase();
    if (masterIfsc && lineIfsc && masterIfsc !== lineIfsc) {
      errors.push("IFSC does not match this employee.");
    }
  }
  return [...new Set(errors)];
}

function withIdentityOnLine(line, employee, stats) {
  const identityErrors = lineIdentityErrors(line, employee, stats);
  return {
    ...line,
    identityErrors,
    has_identity_error: identityErrors.length > 0,
  };
}

/** Inclusive YYYY-MM-DD range for a calendar month. */
export function monthDateRange(year, month) {
  const y = Number(year);
  const m = Number(month);
  const from = `${y}-${String(m).padStart(2, "0")}-01`;
  const last = new Date(y, m, 0).getDate();
  const to = `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
  return { from, to };
}

/**
 * Payable working days in a calendar month: Monday–Saturday only (Sundays excluded).
 * Typical slab: 26 or 27; February is usually 24 (25 in a leap year).
 */
export function workingDaysMonToSat(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) return DEFAULT_MONTH_DAYS;
  const last = new Date(y, m, 0).getDate();
  let count = 0;
  for (let d = 1; d <= last; d += 1) {
    if (new Date(y, m - 1, d).getDay() !== 0) count += 1;
  }
  return count;
}

/** Calendar days in the pay month (28–31). Never invent 31 when month is unknown. */
export function calendarDaysInMonth(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) return 30;
  return new Date(y, m, 0).getDate();
}

/**
 * Local cutoff when P.Days / amounts freeze for a pay month:
 * last calendar day at 23:59:00.
 */
export function payMonthEditLockCutoffAt(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) return null;
  return new Date(y, m, 0, 23, 59, 0, 0);
}

/** True once the pay month’s last day has reached 23:59 (local). */
export function isPayMonthEditLocked(year, month, now = new Date()) {
  const cutoff = payMonthEditLockCutoffAt(year, month);
  if (!cutoff || !(now instanceof Date) || Number.isNaN(now.getTime())) return false;
  return now.getTime() >= cutoff.getTime();
}

/** User-facing reason for the month-end P.Days lock. */
export function payMonthEditLockMessage(year, month) {
  const cutoff = payMonthEditLockCutoffAt(year, month);
  if (!cutoff) return "";
  const label = monthLabel(year, month);
  const dd = String(cutoff.getDate()).padStart(2, "0");
  const mm = String(cutoff.getMonth() + 1).padStart(2, "0");
  const yyyy = cutoff.getFullYear();
  return `${label} P.Days and amounts locked from ${dd}/${mm}/${yyyy} 23:59`;
}

/**
 * Salary payable working days for a pay month:
 * calendar days of that month excluding Sundays only.
 * 3rd Saturday is paid (included in the slab) — amount is given for that day.
 * Example: Nov 2026 → 25 (30 − 5 Sundays), Dec 2026 → 27 (31 − 4 Sundays).
 * Not a fixed 25.
 */
export function salaryPayableWorkingDays(year, month) {
  return workingDaysMonToSat(year, month);
}

/**
 * Day basis for salary: payable working days of the selected pay month
 * (Sundays off; 3rd Saturday paid). Ignores stale sheet overrides like 25/26/30/31
 * so amounts stay tied to that month’s actual working-day count.
 */
export function resolveSalaryMonthWorkingDays(year, month, _requestedDays) {
  return salaryPayableWorkingDays(year, month);
}

/**
 * Legacy Dahej codes that historically used a fixed 31-day basis.
 * They now use the pay month’s calendar days (Nov → 30, Dec → 31), same as
 * the rest of Dahej / consultants — kept for detection only.
 */
export const SALARY_DAY31_BASIS_CODES = Object.freeze(["8962", "FTC-66", "V-00002"]);

const SALARY_DAY31_BASIS_CODE_SET = new Set(
  SALARY_DAY31_BASIS_CODES.map((c) => String(c).trim().toUpperCase())
);

export function normalizeSalaryEmpCode(code) {
  return String(code || "").trim().toUpperCase();
}

/** True for the legacy Dahej codes that always use a full-calendar day basis. */
export function usesSalaryDay31Basis(empOrLineOrCode) {
  const code =
    typeof empOrLineOrCode === "string"
      ? empOrLineOrCode
      : empOrLineOrCode?.employee_code ?? empOrLineOrCode?.employeeCode;
  return SALARY_DAY31_BASIS_CODE_SET.has(normalizeSalaryEmpCode(code));
}

function salaryDepartmentKey(department) {
  return String(department || "")
    .toLowerCase()
    .replace(/[\s_/.-]+/g, " ")
    .trim();
}

/** Dahej department (any spelling), including Dahej-HR. */
export function isDahejSalaryDepartment(department) {
  const d = salaryDepartmentKey(department);
  if (!d) return false;
  return d === "dahej" || d.startsWith("dahej ") || d.includes(" dahej");
}

/**
 * Dahej-HR office staff. Weekly offs stay out of Total present, so a full month
 * is the working-day count (Nov 2026 → 25), same as other office departments.
 * Legacy Dahej codes in this department still use the calendar basis.
 */
export function isDahejHrSalaryDepartment(department) {
  const d = salaryDepartmentKey(department);
  return d === "dahej hr" || d.startsWith("dahej hr ");
}

/** Consultant department (any spelling) — same full-calendar basis as Dahej. */
export function isConsultantSalaryDepartment(department) {
  const d = String(department || "")
    .toLowerCase()
    .replace(/[\s_/.-]+/g, " ")
    .trim();
  if (!d) return false;
  return (
    d === "consultant" ||
    d === "consultants" ||
    d.startsWith("consultant ") ||
    d.includes(" consultant")
  );
}

/** Consultant category on the line / CTC / snapshot, or Consultant department. */
export function isConsultantSalaryLine(empOrLineOrCode) {
  if (!empOrLineOrCode || typeof empOrLineOrCode === "string") return false;
  const cats = [
    empOrLineOrCode.employee_category,
    empOrLineOrCode.computed_json?.employee_category,
    empOrLineOrCode.source_snapshot_json?.employee_category,
  ];
  if (cats.some((c) => String(c || "").toLowerCase() === "consultant")) return true;
  const dept =
    empOrLineOrCode.department ??
    empOrLineOrCode.source_snapshot_json?.department ??
    empOrLineOrCode.computed_json?.department;
  if (isConsultantSalaryDepartment(dept)) return true;
  return consultantPayableDaysFromSources(empOrLineOrCode, empOrLineOrCode.computed_json, empOrLineOrCode.source_snapshot_json) > 0;
}

/**
 * Full calendar day basis (30/31 for Nov/Dec): Dahej site staff, consultants,
 * and the legacy Dahej codes. No Sunday / Saturday lock — they work almost every day.
 * Dahej-HR office staff use the working-day month unless they are a legacy Dahej code.
 */
export function usesFullCalendarSalaryBasis(empOrLineOrCode) {
  if (usesSalaryDay31Basis(empOrLineOrCode)) return true;
  if (!empOrLineOrCode || typeof empOrLineOrCode === "string") return false;
  const dept =
    empOrLineOrCode.department ??
    empOrLineOrCode.source_snapshot_json?.department ??
    empOrLineOrCode.computed_json?.department;
  if (isDahejSalaryDepartment(dept) && !isDahejHrSalaryDepartment(dept)) return true;
  if (isConsultantSalaryDepartment(dept)) return true;
  if (isConsultantSalaryLine(empOrLineOrCode)) return true;
  return false;
}

/** Resolve pay year/month from explicit args or line.pay_month_key / month_key. */
export function resolvePayYearMonth(empOrLineOrCode, payYear, payMonth) {
  const yIn = Number(payYear);
  const mIn = Number(payMonth);
  if (Number.isFinite(yIn) && yIn > 0 && Number.isFinite(mIn) && mIn >= 1 && mIn <= 12) {
    return { year: yIn, month: mIn };
  }
  if (empOrLineOrCode && typeof empOrLineOrCode === "object") {
    const key = String(
      empOrLineOrCode.pay_month_key ||
        empOrLineOrCode.month_key ||
        empOrLineOrCode.computed_json?.pay_month_key ||
        empOrLineOrCode.source_snapshot_json?.pay_month_key ||
        ""
    ).slice(0, 7);
    const m = /^(\d{4})-(\d{2})$/.exec(key);
    if (m) return { year: Number(m[1]), month: Number(m[2]) };
    const py = Number(empOrLineOrCode.pay_year ?? empOrLineOrCode.computed_json?.pay_year);
    const pm = Number(empOrLineOrCode.pay_month ?? empOrLineOrCode.computed_json?.pay_month);
    if (Number.isFinite(py) && py > 0 && Number.isFinite(pm) && pm >= 1 && pm <= 12) {
      return { year: py, month: pm };
    }
  }
  return { year: null, month: null };
}

/**
 * Effective day basis for one salary line.
 * Consultant + Dahej site staff (and legacy Dahej codes): calendar days of that month
 * (Nov → 30, Dec → 31). Never trust monthDays as calendar length — that arg is
 * the sheet’s payable working-day count (Mon–Sat), not 30/31.
 * Dahej-HR office staff and everyone else: month payable working days
 * (Sundays off; 3rd Saturday paid).
 */
export function resolveLineWorkingDays(empOrLineOrCode, monthDays, payYear, payMonth) {
  if (usesFullCalendarSalaryBasis(empOrLineOrCode)) {
    const { year, month } = resolvePayYearMonth(empOrLineOrCode, payYear, payMonth);
    if (year && month) return calendarDaysInMonth(year, month);
    // No year/month → never invent 31 (that wrongly turns November into 31).
    return 30;
  }
  const n = Number(monthDays);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MONTH_DAYS;
}

/**
 * Consultant calendar-month divisor for the pay month (cut when P.Days &lt; 15).
 * Consultants use full calendar days (30/31) — Sundays included, same as Dahej.
 * Non-consultants return 0 (normal present ÷ working-days path).
 * Full pay still applies when present days ≥ {@link CONSULTANT_FULL_PAY_MIN_DAYS} (15).
 */
export function resolveConsultantPayableDaysForLine(line, monthDays, payYear, payMonth) {
  if (!isConsultantSalaryLine(line)) return 0;
  return resolveLineWorkingDays(line, monthDays, payYear, payMonth);
}

/** Never pay more P.Days than the month’s working-day slab. */
export function capPresentDaysToWorkingDays(presentDays, monthDays) {
  if (presentDays === "" || presentDays == null) return presentDays;
  const v = Number(presentDays);
  if (!Number.isFinite(v)) return 0;
  const rounded = Math.round(Math.max(0, v) * 10) / 10;
  const max = Number(monthDays);
  if (!Number.isFinite(max) || max <= 0) return rounded;
  return Math.min(rounded, max);
}

/**
 * P.Days taken from Daily Attendance Register “Total present” for the pay month.
 * One decimal, same figure as the register column (not cut down to Mon–Sat).
 */
export function presentDaysFromRegisterTotal(totalPresent) {
  const v = Number(totalPresent);
  if (!Number.isFinite(v)) return 0;
  const rounded = Math.round(Math.max(0, v) * 10) / 10;
  return Math.min(rounded, 31);
}

/** True when P.Days are above the effective working days for that employee. Does not change amounts. */
export function presentDaysExceedWorkingDays(presentDaysOrLine, workingDays) {
  const present = Number(
    presentDaysOrLine != null && typeof presentDaysOrLine === "object"
      ? presentDaysOrLine.present_days
      : presentDaysOrLine
  );
  const working = Number(
    presentDaysOrLine != null && typeof presentDaysOrLine === "object"
      ? resolveLineWorkingDays(
          presentDaysOrLine,
          workingDays != null && workingDays !== ""
            ? workingDays
            : presentDaysOrLine?.total_days
        )
      : workingDays
  );
  if (!Number.isFinite(present) || !Number.isFinite(working)) return false;
  return present > working;
}

/**
 * Salary P.Days from the daily register: present + paid leave on payable working days.
 * Normal departments: Sundays never counted; 3rd Saturday is paid (in the Mon–Sat slab).
 * Dahej: every calendar day counts (no Sunday / Saturday lock); cap = days in month.
 * Days strictly before DOJ never count.
 */
export function salaryPresentDaysFromDayMarks(dayMarks, year, month, department, dateOfJoining = null) {
  const y = Number(year);
  const m = Number(month);
  const fullCalendar = isDahejSalaryDepartment(department);
  const cap = fullCalendar ? calendarDaysInMonth(y, m) : salaryPayableWorkingDays(y, m);
  if (!Number.isFinite(y) || m < 1 || m > 12) return 0;
  const last = new Date(y, m, 0).getDate();
  const marks = dayMarks && typeof dayMarks === "object" ? dayMarks : {};
  let total = 0;
  for (let day = 1; day <= last; day += 1) {
    if (!fullCalendar && new Date(y, m - 1, day).getDay() === 0) continue;
    const mark = marks[day] || marks[String(day)] || "";
    total += registerPresentDaySummaryCreditForCell(mark, {
      year: y,
      month: m,
      day,
      department,
      dateOfJoining,
    });
  }
  return capPresentDaysToWorkingDays(total, cap);
}

/**
 * P.Days by employee code for the selected pay month.
 * Uses Daily Attendance Register “Total present” for that same calendar month
 * (every day in the month, same rules as the register column).
 *
 * Indexed by attendance employee_code only — never by employee_id / badge number.
 * Badge ids like 00002 normalize onto short codes like 2 and would steal another
 * person’s Total present (e.g. Smitha code 2 ← Bijal id 00002).
 */
export async function fetchPresentDaysByEmployeeCode(year, month) {
  const y = Number(year);
  const m = Number(month);
  const map = {};
  if (!Number.isFinite(y) || m < 1 || m > 12) return map;
  try {
    const monthValue = `${y}-${String(m).padStart(2, "0")}`;
    const result = await fetchMonthlyRegisterPayrollTotals(supabase, monthValue);
    for (const row of result.rows || []) {
      const value = presentDaysFromRegisterTotal(row.summary?.totalPresent);
      const variants = attendanceEmpCodeLookupVariants(row.empCode);
      if (!variants.length) continue;
      for (const variant of variants) {
        map[variant] = value;
      }
    }
  } catch (err) {
    console.warn("Salary processing: present days from register unavailable", err);
    return null;
  }
  return map;
}

/** Resolve P.Days from register map. Missing register row is 0, not full month days. */
export function presentDaysFromRegisterMap(presentMap, empCode, fallbackDays = 0) {
  const fallback = Number(fallbackDays);
  const fallbackVal = presentDaysFromRegisterTotal(Number.isFinite(fallback) ? fallback : 0);
  if (!presentMap || typeof presentMap !== "object") {
    return fallbackVal;
  }
  const codes = Array.isArray(empCode) ? empCode : [empCode];
  for (const raw of codes) {
    for (const variant of attendanceEmpCodeLookupVariants(raw)) {
      if (Object.prototype.hasOwnProperty.call(presentMap, variant)) {
        const v = Number(presentMap[variant]);
        return presentDaysFromRegisterTotal(Number.isFinite(v) ? v : fallbackVal);
      }
    }
  }
  return fallbackVal;
}

/**
 * Register P.Days for an employee, or null when they have no register row.
 * (Unlike presentDaysFromRegisterMap, missing is null — not 0 — so callers can
 * fall back to saved sheet days / full month.)
 * Tries employee_code and employee_id so master/register code mismatches still resolve.
 */
function lookupPresentDays(presentMap, emp) {
  if (!presentMap || typeof presentMap !== "object") return null;
  const codes = [
    ...attendanceEmpCodeLookupVariants(emp?.employee_code),
    ...attendanceEmpCodeLookupVariants(emp?.employee_id),
  ];
  const seen = new Set();
  for (const variant of codes) {
    if (!variant || seen.has(variant)) continue;
    seen.add(variant);
    if (Object.prototype.hasOwnProperty.call(presentMap, variant)) {
      const v = Number(presentMap[variant]);
      return presentDaysFromRegisterTotal(Number.isFinite(v) ? v : 0);
    }
  }
  return null;
}

/**
 * Full register day summary by attendance code (present, weekoff, leave, lwp).
 * Used by payslips so Weekly off / Present match the Daily Attendance Register.
 */
export async function fetchRegisterDaySummariesByEmployeeCode(year, month) {
  const y = Number(year);
  const m = Number(month);
  const map = {};
  if (!Number.isFinite(y) || m < 1 || m > 12) return map;
  try {
    const monthValue = `${y}-${String(m).padStart(2, "0")}`;
    const result = await fetchMonthlyRegisterPayrollTotals(supabase, monthValue);
    for (const row of result.rows || []) {
      const summary = {
        totalPresent: presentDaysFromRegisterTotal(row.summary?.totalPresent),
        weekoff: Math.max(0, Number(row.summary?.weekoff) || 0),
        leave: Math.max(0, Number(row.summary?.leave) || 0),
        lwp: Math.max(0, Number(row.summary?.lwp) || 0),
        nhph: Math.max(0, Number(row.summary?.nhph) || 0),
        calendarDays: Number(result.daysInMonth) || calendarDaysInMonth(y, m),
      };
      const variants = attendanceEmpCodeLookupVariants(row.empCode);
      if (!variants.length) continue;
      for (const variant of variants) {
        map[variant] = summary;
      }
    }
  } catch (err) {
    console.warn("Salary processing: register day summaries unavailable", err);
    return {};
  }
  return map;
}

/** Look up register day summary by employee_code and/or employee_id. */
export function lookupRegisterDaySummary(summaryMap, empOrCode) {
  if (!summaryMap || typeof summaryMap !== "object") return null;
  const codes =
    empOrCode != null && typeof empOrCode === "object"
      ? [
          ...attendanceEmpCodeLookupVariants(empOrCode.employee_code),
          ...attendanceEmpCodeLookupVariants(empOrCode.employee_id),
        ]
      : attendanceEmpCodeLookupVariants(empOrCode);
  const seen = new Set();
  for (const variant of codes) {
    if (!variant || seen.has(variant)) continue;
    seen.add(variant);
    if (summaryMap[variant]) return summaryMap[variant];
  }
  return null;
}

/**
 * Resolve P.Days for a salary line: draft edit → saved sheet → register → fallback.
 * User corrections (draft / DB) beat attendance register so edits stick across reload/process.
 */
export function resolvePresentDaysForSalaryLine({
  draftPresentDays,
  savedPresentDays,
  registerPresentDays,
  fallbackDays = 0,
} = {}) {
  if (draftPresentDays != null && draftPresentDays !== "") {
    return presentDaysFromRegisterTotal(draftPresentDays);
  }
  if (savedPresentDays != null && savedPresentDays !== "") {
    return presentDaysFromRegisterTotal(savedPresentDays);
  }
  if (registerPresentDays != null && registerPresentDays !== "") {
    return presentDaysFromRegisterTotal(registerPresentDays);
  }
  if (fallbackDays == null || fallbackDays === "") return null;
  return presentDaysFromRegisterTotal(fallbackDays);
}

const LINE_DB_COLUMNS = [
  "run_id",
  "employee_master_id",
  "employee_code",
  "employee_name",
  "designation",
  "date_of_joining",
  "account_no",
  "ifsc",
  "confirmation_date",
  "declared",
  "salary_rate",
  "present_days",
  "total_days",
  "pf_basic",
  "pf_earned_basic",
  "basic_full",
  "basic_earned",
  "hra_full",
  "hra_earned",
  "special_full",
  "special_allowance",
  "gross_wages",
  "emp_pf",
  "emp_esic",
  "pt_amount",
  "loan",
  "sal_adv",
  "unpaid_paid",
  "tds",
  "total_ded",
  "net_salary",
  "bank_amount",
  "source_snapshot_json",
  "overrides_json",
  "computed_json",
  "line_revision_no",
  "has_master_variance",
  "updated_at",
];

function toDbLinePayload(line, { includeRunId = false } = {}) {
  const prevCj =
    line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const prevSnap =
    line.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  const voucherFields = {
    generate_voucher:
      line.generate_voucher ?? prevCj.generate_voucher ?? prevSnap.generate_voucher ?? false,
    voucher_full:
      line.voucher_full ?? prevCj.voucher_full ?? prevSnap.voucher_full ?? null,
    voucher_amount:
      line.voucher_amount ?? prevCj.voucher_amount ?? prevSnap.voucher_amount ?? 0,
    voucher_processed: Boolean(
      line.voucher_processed ?? prevCj.voucher_processed ?? prevSnap.voucher_processed
    ),
  };
  const lwpFields = {};
  if (line.lwp_days != null && line.lwp_days !== "") lwpFields.lwp_days = Number(line.lwp_days) || 0;
  else if (prevCj.lwp_days != null && prevCj.lwp_days !== "") lwpFields.lwp_days = Number(prevCj.lwp_days) || 0;
  if (line.paid_days != null && line.paid_days !== "") lwpFields.paid_days = Number(line.paid_days);
  else if (prevCj.paid_days != null && prevCj.paid_days !== "") lwpFields.paid_days = Number(prevCj.paid_days);
  if (prevCj.lwp_manual_system_days != null) lwpFields.lwp_manual_system_days = prevCj.lwp_manual_system_days;
  if (prevCj.lwp_manual_remark) lwpFields.lwp_manual_remark = prevCj.lwp_manual_remark;
  const cj = {
    ...prevCj,
    custom_earn_full: line.custom_earn_full,
    custom_ded_full: line.custom_ded_full,
    custom_earn: line.custom_earn,
    custom_ded: line.custom_ded,
    department: line.department || prevCj.department || prevSnap.department || "",
    employee_id: line.employee_id || prevCj.employee_id || prevSnap.employee_id || "",
    uan_no: line.uan_no || prevCj.uan_no || prevSnap.uan_no || "",
    esic_no: line.esic_no || prevCj.esic_no || prevSnap.esic_no || "",
    pan_card_no: line.pan_card_no || prevCj.pan_card_no || prevSnap.pan_card_no || "",
    ctc_monthly: line.ctc_monthly ?? prevCj.ctc_monthly ?? prevSnap.ctc_monthly ?? null,
    pay_month_key: line.pay_month_key || prevCj.pay_month_key || "",
    ...voucherFields,
    ...lwpFields,
  };
  const snap = {
    ...prevSnap,
    department: cj.department,
    employee_id: cj.employee_id,
    uan_no: cj.uan_no,
    esic_no: cj.esic_no,
    pan_card_no: cj.pan_card_no,
    ctc_monthly: cj.ctc_monthly,
    ...voucherFields,
    ...lwpFields,
  };
  const out = {};
  for (const key of LINE_DB_COLUMNS) {
    if (key === "run_id" && !includeRunId) continue;
    if (line[key] !== undefined) out[key] = line[key];
  }
  out.computed_json = cj;
  out.source_snapshot_json = snap;
  return out;
}

function annexureLineFields(line, cj) {
  const ax = annexureFromLine(line);
  if (!ax) return {};
  return {
    conveyance_full: num(ax.conveyance_full),
    conveyance_earned: num(cj.conveyance_earned),
    stat_bonus_full: num(ax.stat_bonus_full),
    stat_bonus_earned: num(cj.stat_bonus_earned),
    medical_full: num(ax.medical_full),
    medical_earned: num(cj.medical_earned),
    ...(num(ax.perf_incentive_full) > 0
      ? {
          perf_incentive_full: num(ax.perf_incentive_full),
          perf_incentive_earned: num(cj.perf_incentive_earned),
        }
      : {}),
    ...(Array.isArray(cj.extra_earnings) || Array.isArray(cj.extra_deductions)
      ? {
          extra_earnings: Array.isArray(cj.extra_earnings) ? cj.extra_earnings : [],
          extra_deductions: Array.isArray(cj.extra_deductions) ? cj.extra_deductions : [],
        }
      : {}),
  };
}

function hydrateMonthLine(line) {
  if (!line) return line;
  const cj = line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  const lockedOn = salaryLockedOn(line);
  const salaryLocked = salaryLineLocked(line);
  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: line.employee_code || cj.employee_code || snap.employee_code || "",
    uan_no: line.uan_no || cj.uan_no || snap.uan_no || "",
    esic_no: line.esic_no || cj.esic_no || snap.esic_no || "",
  });
  const lwpDays = line.lwp_days ?? cj.lwp_days ?? snap.lwp_days;
  const paidDays = line.paid_days ?? cj.paid_days ?? snap.paid_days;
  return {
    ...line,
    custom_earn_full: cj.custom_earn_full ?? 0,
    custom_ded_full: cj.custom_ded_full ?? 0,
    custom_earn: cj.custom_earn,
    custom_ded: cj.custom_ded,
    ...annexureLineFields(line, cj),
    department: line.department || cj.department || snap.department || "",
    employee_id: line.employee_id || cj.employee_id || snap.employee_id || "",
    uan_no: statutory.uan_no,
    esic_no: statutory.esic_no,
    pan_card_no: line.pan_card_no || cj.pan_card_no || snap.pan_card_no || "",
    ctc_monthly: line.ctc_monthly ?? cj.ctc_monthly ?? snap.ctc_monthly ?? null,
    pay_month_key: line.pay_month_key || cj.pay_month_key || "",
    ...(lwpDays != null && lwpDays !== "" ? { lwp_days: Number(lwpDays) || 0 } : {}),
    ...(paidDays != null && paidDays !== "" ? { paid_days: Number(paidDays) } : {}),
    salaryLocked,
    lockedOn,
    alreadyProcessed: true,
    hasCtc: line.declared || Number(line.salary_rate) > 0,
    declared: Boolean(line.declared || Number(line.salary_rate) > 0),
    processStatus: salaryLocked ? "locked" : "processed",
  };
}

function emptyDedSeed() {
  return { loan: 0, salAdv: 0, unpaidPaid: 0, tds: 0 };
}

/**
 * Build one sheet line from master + CTC + attendance + deduction shells.
 */
export function buildSheetLineFromSources({
  employee,
  structure,
  presentDays,
  monthDays = DEFAULT_MONTH_DAYS,
  deductions,
  payYear = null,
  payMonth = null,
  payMonthKey = "",
}) {
  const ded = deductions || emptyDedSeed();
  const payableDays = presentDaysFromRegisterTotal(presentDays);
  const empForBasis = {
    ...employee,
    employee_category: structure?.employee_category || employee?.employee_category,
    consultant_p_days: structure?.consultant_p_days ?? employee?.consultant_p_days,
    pay_month_key: payMonthKey || undefined,
    pay_year: payYear,
    pay_month: payMonth,
  };
  const lineWorkingDays = resolveLineWorkingDays(empForBasis, monthDays, payYear, payMonth);
  // Consultants: totalDays = calendar month (Dahej-style). Full pay at ≥15 P.Days;
  // below 15, earnMonth cuts as full × P.Days ÷ calendar days.
  const computed = computeProcessingRow({
    structure,
    presentDays: payableDays,
    totalDays: lineWorkingDays,
    loan: ded.loan,
    salAdv: ded.salAdv,
    unpaidPaid: ded.unpaidPaid,
    tds: ded.tds,
  });

  const basicFull = computed.basic;
  const hraFull = computed.declared
    ? round0(
        structure?.hra_monthly ??
          resolveHraMonthly({
            hraMode: structure?.hra_mode,
            basicMonthly: basicFull,
            hraMonthly: structure?.hra_monthly,
          })
      )
    : null;
  const specialFull = computed.declared
    ? round0(structure?.special_allowance_monthly ?? 0)
    : null;

  const structureLike = {
    gross_monthly: computed.salary_rate,
    basic_monthly: basicFull,
    hra_monthly: hraFull,
    special_allowance_monthly: specialFull,
    emp_pf_monthly: computed.emp_pf,
    pt_monthly: computed.pt,
    emp_esic_monthly: computed.emp_esic,
    take_home_monthly: computed.net_salary,
    er_pf_monthly: structure?.er_pf_monthly,
    er_esic_monthly: structure?.er_esic_monthly,
    gratuity_monthly: structure?.gratuity_monthly,
    leave_encash_monthly: structure?.leave_encash_monthly,
    mediclaim_monthly: structure?.mediclaim_monthly,
    lic_monthly: structure?.lic_monthly,
    special_perf_bonus_monthly: structure?.special_perf_bonus_monthly,
    bonus_monthly: structure?.bonus_monthly,
    total_b_monthly: structure?.total_b_monthly,
    ctc_monthly: structure?.ctc_monthly,
  };

  const consultantDays = isConsultantSalaryLine(empForBasis)
    ? lineWorkingDays
    : 0;
  const takeHomeOnly = Boolean(computed.take_home_only) || isTakeHomeStructure(structure);
  const personComps = takeHomeOnly
    ? { custom_earn_full: 0, custom_ded_full: 0, custom_employer_full: 0, items: [] }
    : resolvePersonComponentsForPayroll(employee.id, structureLike);
  const annexure = !takeHomeOnly && computed.declared ? annexureLineInputs(structure) : null;
  const pfBasicSeed = annexure ? annexure.pf_wage_full : computed.pf_basic;
  // Salary process never writes payable voucher — Voucher tab Process does that.
  const voucherSnap = voucherLineSnapFromStructure(structure, {
    processed: false,
    presentDays: payableDays,
    workingDays: lineWorkingDays,
  });

  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: employee.employee_code || employee.employee_id || "",
    uan_no: employee.uan_no || "",
    esic_no: employee.esic_no || "",
  });
  const monthKey =
    payMonthKey ||
    (Number(payYear) > 0 && Number(payMonth) >= 1
      ? `${Number(payYear)}-${String(Number(payMonth)).padStart(2, "0")}`
      : "");
  const snapshot = {
    employee_code: employee.employee_code || employee.employee_id || "",
    employee_name: employee.full_name || "",
    designation: employee.designation || "",
    department: normalizeDeptName(employee.department) || employee.department || "",
    date_of_joining: employee.date_of_joining || null,
    account_no: employee.bank_account_no || "",
    ifsc: employee.ifsc_code || "",
    uan_no: statutory.uan_no,
    esic_no: statutory.esic_no,
    pan_card_no: employee.pan_card_no || employee.pan_no || "",
    employee_id: employee.employee_id || "",
    confirmation_date: employee.confirmation_date || null,
    salary_rate: computed.salary_rate,
    ctc_monthly: structure?.ctc_monthly ?? null,
    wef_date: structure?.wef_date || null,
    basic_full: takeHomeOnly ? 0 : basicFull,
    hra_full: takeHomeOnly ? 0 : hraFull,
    special_full: takeHomeOnly ? 0 : specialFull,
    pf_basic: takeHomeOnly ? 0 : pfBasicSeed,
    present_days: payableDays,
    loan: takeHomeOnly ? 0 : computed.loan,
    sal_adv: takeHomeOnly ? 0 : computed.sal_adv,
    unpaid_paid: takeHomeOnly ? 0 : computed.unpaid_paid,
    tds: takeHomeOnly ? 0 : computed.tds,
    pt_amount: takeHomeOnly ? 0 : computed.pt,
    custom_earn_full: personComps.custom_earn_full,
    custom_ded_full: personComps.custom_ded_full,
    custom_components: personComps.items,
    ...(monthKey ? { pay_month_key: monthKey } : {}),
    ...(takeHomeOnly ? { take_home_only: true } : {}),
    ...(annexure ? { annexure } : {}),
    ...(consultantDays > 0
      ? { employee_category: structure?.employee_category, consultant_p_days: consultantDays }
      : {}),
    ...voucherSnap,
  };

  const draft = {
    employee_master_id: employee.id,
    employee_code: snapshot.employee_code,
    employee_name: snapshot.employee_name,
    designation: snapshot.designation,
    date_of_joining: snapshot.date_of_joining,
    account_no: snapshot.account_no,
    ifsc: snapshot.ifsc,
    uan_no: snapshot.uan_no || "",
    esic_no: snapshot.esic_no || "",
    pan_card_no: snapshot.pan_card_no || "",
    confirmation_date: snapshot.confirmation_date,
    employee_id: employee.employee_id || "",
    department: snapshot.department || "",
    ...(monthKey ? { pay_month_key: monthKey } : {}),
    declared: Boolean(computed.declared),
    salary_rate: computed.salary_rate,
    ctc_monthly: structure?.ctc_monthly ?? null,
    present_days: payableDays,
    total_days: lineWorkingDays,
    pf_basic: pfBasicSeed,
    pf_earned_basic: computed.pf_earned_basic,
    basic_full: basicFull,
    basic_earned: computed.basic_earned,
    hra_full: hraFull,
    hra_earned: computed.hra,
    special_full: specialFull,
    special_allowance: computed.special_allowance,
    gross_wages: computed.gross_wages,
    emp_pf: computed.emp_pf,
    emp_esic: computed.emp_esic,
    pt_amount: computed.pt,
    loan: computed.loan,
    sal_adv: computed.sal_adv,
    unpaid_paid: computed.unpaid_paid,
    tds: computed.tds,
    total_ded: computed.total_ded,
    net_salary: computed.net_salary,
    bank_amount: computed.bank,
    generate_voucher: voucherSnap.generate_voucher,
    voucher_amount: voucherSnap.voucher_amount,
    source_snapshot_json: snapshot,
    overrides_json: {},
    computed_json: {
      ...computed,
      custom_earn_full: personComps.custom_earn_full,
      custom_ded_full: personComps.custom_ded_full,
      custom_employer_full: personComps.custom_employer_full,
      custom_components: personComps.items,
      ...(takeHomeOnly ? { take_home_only: true } : {}),
      ...(annexure ? { annexure } : {}),
      ...(consultantDays > 0
        ? { employee_category: structure?.employee_category, consultant_p_days: consultantDays }
        : {}),
      ...voucherSnap,
    },
    line_revision_no: 1,
    has_master_variance: false,
  };
  // Align earned/deduction columns with the current CTC (prorated by paid days).
  const recomputed = recomputeLineFromEdits(draft, monthDays);
  return {
    ...recomputed,
    generate_voucher: voucherSnap.generate_voucher,
    voucher_amount: voucherSnap.voucher_amount,
    source_snapshot_json: snapshot,
    overrides_json: {},
    computed_json: {
      ...(recomputed.computed_json || {}),
      custom_components: personComps.items,
      custom_employer_full: personComps.custom_employer_full,
      ...(takeHomeOnly ? { take_home_only: true } : {}),
      ...(annexure ? { annexure } : {}),
      ...voucherSnap,
    },
  };
}

function employeeFromPayrollLine(line, emp) {
  return {
    id: emp?.id ?? line?.employee_master_id,
    employee_id: emp?.employee_id ?? line?.employee_id,
    employee_code: emp?.employee_code ?? line?.employee_code,
    full_name: emp?.full_name ?? line?.employee_name ?? "",
    designation: emp?.designation ?? line?.designation ?? "",
    department: emp?.department ?? line?.department ?? "",
    date_of_joining: emp?.date_of_joining ?? line?.date_of_joining ?? null,
    confirmation_date: emp?.confirmation_date ?? line?.confirmation_date ?? null,
    bank_account_no: emp?.bank_account_no ?? line?.account_no ?? "",
    ifsc_code: emp?.ifsc_code ?? line?.ifsc ?? "",
    uan_no: emp?.uan_no ?? line?.uan_no ?? "",
    esic_no: emp?.esic_no ?? line?.esic_no ?? "",
    pan_card_no: emp?.pan_card_no ?? emp?.pan_no ?? line?.pan_card_no ?? "",
  };
}

/**
 * Rebuild one sheet line from the CTC in force for this pay month.
 * Paid days and recovery deductions already on the sheet are kept.
 */
export function applyCurrentCtcToSavedLine(saved, structure, monthDays, emp) {
  if (!saved || !structure?.declared) return saved;
  const { year: payYear, month: payMonth } = resolvePayYearMonth(saved);
  const payMonthKey =
    saved.pay_month_key ||
    (payYear && payMonth ? `${payYear}-${String(payMonth).padStart(2, "0")}` : "");
  const built = buildSheetLineFromSources({
    employee: employeeFromPayrollLine(saved, emp),
    structure,
    presentDays: saved.present_days,
    monthDays,
    deductions: {
      loan: saved.loan,
      salAdv: saved.sal_adv,
      unpaidPaid: saved.unpaid_paid,
      tds: saved.tds,
    },
    payYear,
    payMonth,
    payMonthKey,
  });
  const prevProcessed = Boolean(
    saved.voucher_processed ??
      saved.computed_json?.voucher_processed ??
      saved.source_snapshot_json?.voucher_processed
  );
  const voucherSnap = voucherLineSnapFromStructure(structure, {
    processed: prevProcessed,
    presentDays: built.present_days,
    workingDays: resolveLineWorkingDays(saved, monthDays, payYear, payMonth),
  });
  const cj =
    built.computed_json && typeof built.computed_json === "object" ? built.computed_json : {};
  const snap =
    built.source_snapshot_json && typeof built.source_snapshot_json === "object"
      ? built.source_snapshot_json
      : {};
  return {
    ...built,
    ...voucherSnap,
    id: saved.id || built.id,
    run_id: saved.run_id,
    account_no: saved.account_no || built.account_no,
    ifsc: saved.ifsc || built.ifsc,
    confirmation_date: saved.confirmation_date ?? built.confirmation_date,
    line_revision_no: saved.line_revision_no,
    computed_json: { ...cj, ...voucherSnap },
    source_snapshot_json: { ...snap, ...voucherSnap },
  };
}

/** Recompute earned / deduction totals from editable inputs (sample sheet formulas). */
export function recomputeLineFromEdits(lineIn, monthDays, opts) {
  const options = opts || {};
  const payYear = options.payYear ?? options.year;
  const payMonth = options.payMonth ?? options.month;
  const { extra_earnings: _staleEarn, extra_deductions: _staleDed, ...line } = lineIn;
  const td = resolveLineWorkingDays(line, monthDays, payYear, payMonth);
  const rawPresent = line.present_days;
  const presentUnknown = rawPresent === "" || rawPresent == null;
  const {
    extra_earnings: _staleCjEarn,
    extra_deductions: _staleCjDed,
    ...cj
  } = line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap = line.source_snapshot_json && typeof line.source_snapshot_json === "object" ? line.source_snapshot_json : {};
  // Consultants / Dahej: payable divisor = calendar days of the pay month (30/31).
  const pDaysEarly = resolveConsultantPayableDaysForLine(
    { ...line, ...cj, ...snap, employee_category: line.employee_category || cj.employee_category || snap.employee_category },
    monthDays,
    payYear,
    payMonth
  );
  // Blank P.Days: consultants stay 0 until entered; others default to full month basis.
  const K = presentUnknown
    ? pDaysEarly > 0
      ? 0
      : td
    : presentDaysFromRegisterTotal(rawPresent);
  const takeHomeOnly = Boolean(
    line.take_home_only || cj.take_home_only || snap.take_home_only || isTakeHomeStructure(cj) || isTakeHomeStructure(snap)
  );
  if (takeHomeOnly) {
    // salary_rate = full monthly Take Home; Gross / Net / Bank prorated by P.Days.
    const monthlyNet = round0(
      line.salary_rate != null && line.salary_rate !== ""
        ? line.salary_rate
        : cj.salary_rate ?? snap.salary_rate ?? 0
    );
    const pDays = pDaysEarly;
    const earned =
      K <= 0 || monthlyNet === 0
        ? 0
        : pDays > 0
          ? round0(
              consultantEarnedAmount(monthlyNet, K, pDays, CONSULTANT_FULL_PAY_MIN_DAYS) ?? 0
            )
          : td <= 0
            ? 0
            : Math.abs(K - td) < 1e-6
              ? monthlyNet
              : round0((monthlyNet / td) * K);
    const consultantSnap =
      pDays > 0
        ? {
            employee_category: "consultant",
            consultant_p_days: CONSULTANT_FULL_PAY_MIN_DAYS,
            consultant_month_days: pDays,
          }
        : {};
    const voucherSnap = resolveVoucherSnapOnRecompute(line, cj, snap, K, td);
    return {
      ...line,
      present_days: presentUnknown ? (pDays > 0 ? rawPresent : td) : K,
      total_days: td,
      salary_rate: monthlyNet,
      pf_basic: 0,
      pf_earned_basic: 0,
      basic_full: 0,
      basic_earned: 0,
      hra_full: 0,
      hra_earned: 0,
      special_full: 0,
      special_allowance: 0,
      custom_earn_full: 0,
      custom_ded_full: 0,
      custom_earn: 0,
      custom_ded: 0,
      gross_wages: earned,
      emp_pf: 0,
      emp_esic: 0,
      pt_amount: 0,
      loan: 0,
      sal_adv: 0,
      unpaid_paid: 0,
      tds: 0,
      total_ded: 0,
      net_salary: earned,
      bank_amount: earned,
      take_home_only: true,
      ...consultantSnap,
      ...voucherSnap,
      computed_json: {
        ...cj,
        ...consultantSnap,
        take_home_only: true,
        salary_rate: monthlyNet,
        gross_wages: earned,
        emp_pf: 0,
        emp_esic: 0,
        pt: 0,
        total_ded: 0,
        net_salary: earned,
        bank: earned,
        custom_earn_full: 0,
        custom_ded_full: 0,
        custom_earn: 0,
        custom_ded: 0,
        custom_components: [],
        ...voucherSnap,
      },
      source_snapshot_json: {
        ...snap,
        ...consultantSnap,
        take_home_only: true,
        salary_rate: monthlyNet,
        ...voucherSnap,
      },
    };
  }
  const pfBasic = num(line.pf_basic);
  const basicFull = num(line.basic_full);
  const hraFull = num(line.hra_full);
  const specialFull = num(line.special_full);
  const customEarnFull = num(
    line.custom_earn_full != null ? line.custom_earn_full : cj.custom_earn_full ?? snap.custom_earn_full
  );
  const customDedFull = num(
    line.custom_ded_full != null ? line.custom_ded_full : cj.custom_ded_full ?? snap.custom_ded_full
  );
  const pDays = pDaysEarly;
  const consultantSnap =
    pDays > 0
      ? {
          employee_category: "consultant",
          consultant_p_days: CONSULTANT_FULL_PAY_MIN_DAYS,
          consultant_month_days: pDays,
        }
      : {};
  const prorate = (full) => {
    const base = num(full);
    if (pDays > 0) {
      if (K <= 0 || base === 0) return 0;
      return round0(consultantEarnedAmount(base, K, pDays, CONSULTANT_FULL_PAY_MIN_DAYS) ?? 0);
    }
    if (K <= 0 || td <= 0 || base === 0) return 0;
    if (Math.abs(K - td) < 1e-6) return round0(base);
    return round0((base / td) * K);
  };
  const pfEarned = prorate(pfBasic);
  let basicEarned = prorate(basicFull);
  let hraEarned = prorate(hraFull);
  let specialEarned = prorate(specialFull);
  const customEarn = prorate(customEarnFull);
  const customDed = prorate(customDedFull);
  // Current CTC: each Part A line is the saved monthly amount, prorated by paid days.
  // A full month hits those amounts exactly. Gross wages hits the CTC gross.
  const annexure = annexureFromLine(line);
  let conveyanceEarned = annexure ? prorate(annexure.conveyance_full) : 0;
  let statBonusEarned = annexure ? prorate(annexure.stat_bonus_full) : 0;
  let medicalEarned = annexure ? prorate(annexure.medical_full) : 0;
  const perfIncentiveEarned = annexure ? prorate(annexure.perf_incentive_full) : 0;
  const extraComponents = annexure && Array.isArray(annexure.extra_components) ? annexure.extra_components : [];
  const extraLines = (part) =>
    extraComponents
      .filter((c) => c.part === part)
      .map((c) => ({ id: c.id, label: c.label, full: num(c.monthly), earned: prorate(c.monthly) }));
  const extraEarnings = extraLines("A");
  const extraDeductions = extraLines("D");
  const extraEarnTotal = extraEarnings.reduce((s, c) => s + c.earned, 0);
  const extraDedTotal = extraDeductions.reduce((s, c) => s + c.earned, 0);
  const extraFields = extraComponents.length
    ? { extra_earnings: extraEarnings, extra_deductions: extraDeductions }
    : {};
  const salaryRate = num(line.salary_rate);
  if (salaryRate > 0) {
    const target = prorate(salaryRate);
    const parts = {
      basic: basicEarned,
      hra: hraEarned,
      special: specialEarned,
      conveyance: conveyanceEarned,
      bonus: statBonusEarned,
      medical: medicalEarned,
    };
    const sum =
      parts.basic +
      parts.hra +
      parts.special +
      parts.conveyance +
      parts.bonus +
      parts.medical +
      (annexure?.perf_incentive_part_b ? 0 : perfIncentiveEarned) +
      extraEarnTotal;
    const diff = round0(target - sum);
    if (diff !== 0) {
      const balanceKey =
        num(line.special_full) > 0
          ? "special"
          : annexure && num(annexure.conveyance_full) > 0
            ? "conveyance"
            : annexure && num(annexure.medical_full) > 0
              ? "medical"
              : annexure && num(annexure.stat_bonus_full) > 0
                ? "bonus"
                : num(line.hra_full) > 0
                  ? "hra"
                  : "basic";
      parts[balanceKey] = round0(parts[balanceKey] + diff);
      basicEarned = parts.basic;
      hraEarned = parts.hra;
      specialEarned = parts.special;
      conveyanceEarned = parts.conveyance;
      statBonusEarned = parts.bonus;
      medicalEarned = parts.medical;
    }
  }
  const gross =
    basicEarned +
    hraEarned +
    specialEarned +
    conveyanceEarned +
    statBonusEarned +
    medicalEarned +
    perfIncentiveEarned +
    extraEarnTotal +
    customEarn;
  let empPf;
  let empEsic;
  if (annexure) {
    empPf = prorate(annexure.ee_pf_full);
    empEsic = prorate(annexure.ee_esic_full);
  } else {
    empPf = round0(pfEarned * 0.12);
    const esicEligible = basicFull > 0 && !mediclaimApplicable(basicFull);
    empEsic = esicEligible ? round0((gross * 0.75) / 100) : 0;
  }
  // P Tax on this month’s Gross W: ₹0 when Gross ≤ ₹11,999; ₹200 when Gross ≥ ₹12,000.
  // Always derived from earned gross (not the CTC annexure PT flag), unless Admin typed PT.
  const pt =
    options.keepPt && line.pt_amount != null && line.pt_amount !== ""
      ? round0(line.pt_amount)
      : defaultPtForGross(gross);
  const loan = round0(line.loan);
  const salAdv = round0(line.sal_adv);
  const unpaid = round0(line.unpaid_paid);
  const tds = round0(line.tds);
  const totalDed = empPf + empEsic + pt + loan + salAdv + unpaid + tds + customDed + extraDedTotal;
  const net = gross - totalDed;
  const bank = round0(net);
  const voucherSnap = resolveVoucherSnapOnRecompute(line, cj, snap, K, td);
  const lwpCarry = {};
  const lwpRaw = line.lwp_days ?? cj.lwp_days ?? snap.lwp_days;
  if (lwpRaw != null && lwpRaw !== "") {
    lwpCarry.lwp_days = Math.max(0, Number(lwpRaw) || 0);
    lwpCarry.paid_days =
      line.paid_days ?? cj.paid_days ?? snap.paid_days ?? (presentUnknown ? td : K);
  }
  if (cj.lwp_manual_system_days != null) lwpCarry.lwp_manual_system_days = cj.lwp_manual_system_days;
  if (cj.lwp_manual_remark) lwpCarry.lwp_manual_remark = cj.lwp_manual_remark;
  return {
    ...line,
    present_days: presentUnknown ? (pDaysEarly > 0 ? rawPresent : td) : K,
    total_days: td,
    ...lwpCarry,
    pf_earned_basic: pfEarned,
    basic_earned: basicEarned,
    hra_earned: hraEarned,
    special_allowance: specialEarned,
    custom_earn_full: customEarnFull,
    custom_ded_full: customDedFull,
    custom_earn: customEarn,
    custom_ded: customDed,
    ...(annexure
      ? {
          conveyance_full: num(annexure.conveyance_full),
          conveyance_earned: conveyanceEarned,
          stat_bonus_full: num(annexure.stat_bonus_full),
          stat_bonus_earned: statBonusEarned,
          medical_full: num(annexure.medical_full),
          medical_earned: medicalEarned,
          ...(num(annexure.perf_incentive_full) > 0
            ? {
                perf_incentive_full: num(annexure.perf_incentive_full),
                perf_incentive_earned: perfIncentiveEarned,
              }
            : {}),
          ...extraFields,
        }
      : {}),
    gross_wages: gross,
    emp_pf: empPf,
    emp_esic: empEsic,
    pt_amount: pt,
    loan,
    sal_adv: salAdv,
    unpaid_paid: unpaid,
    tds,
    total_ded: totalDed,
    net_salary: net,
    bank_amount: bank,
    ...consultantSnap,
    ...voucherSnap,
    computed_json: {
      ...cj,
      ...consultantSnap,
      custom_earn_full: customEarnFull,
      custom_ded_full: customDedFull,
      custom_earn: customEarn,
      custom_ded: customDed,
      custom_components: cj.custom_components || snap.custom_components || [],
      ...(annexure
        ? {
            annexure,
            conveyance_earned: conveyanceEarned,
            stat_bonus_earned: statBonusEarned,
            medical_earned: medicalEarned,
            ...(num(annexure.perf_incentive_full) > 0 ? { perf_incentive_earned: perfIncentiveEarned } : {}),
            ...extraFields,
          }
        : {}),
      ...voucherSnap,
      ...lwpCarry,
    },
    source_snapshot_json: { ...snap, ...consultantSnap, ...voucherSnap, ...lwpCarry },
  };
}

/** Keep CTC fixed voucher; payable amount only when Voucher tab has processed. */
function resolveVoucherSnapOnRecompute(line, cj, snap, presentDays, workingDays) {
  const on = hasGenerateVoucher(line) || hasGenerateVoucher(cj) || hasGenerateVoucher(snap);
  const full = readVoucherFull({
    ...snap,
    ...cj,
    ...line,
    generate_voucher: on,
    computed_json: cj,
    source_snapshot_json: snap,
  });
  const processed = Boolean(
    line.voucher_processed ?? cj.voucher_processed ?? snap.voucher_processed
  );
  return voucherLineSnapFromStructure(
    { generate_voucher: on, voucher_amount: full },
    { processed, presentDays, workingDays }
  );
}

export async function listMonthRuns() {
  const { data, error } = await supabase
    .from(MONTH_RUNS_TABLE)
    .select("*")
    .order("pay_year", { ascending: false })
    .order("pay_month", { ascending: false });
  if (error) throw error;
  return data || [];
}

/** Flat list of processed salary sheets (bulk / dept / select batches) for the grid. */
export async function listProcessedSalarySheets() {
  const runs = await listMonthRuns();
  return flattenProcessedSheetRows(runs);
}

export async function getMonthRunByKey(monthKeyStr) {
  const { data, error } = await supabase
    .from(MONTH_RUNS_TABLE)
    .select("*")
    .eq("month_key", monthKeyStr)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function getMonthRunWithLines(runId) {
  const runRes = await supabase.from(MONTH_RUNS_TABLE).select("*").eq("id", runId).maybeSingle();
  if (runRes.error) throw runRes.error;
  const raw = [];
  let from = 0;
  const pageSize = 1000;
  for (;;) {
    const { data, error } = await supabase
      .from(MONTH_LINES_TABLE)
      .select("*")
      .eq("run_id", runId)
      .order("employee_code", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const chunk = data || [];
    raw.push(...chunk);
    if (chunk.length < pageSize) break;
    from += pageSize;
  }
  const hydrated = raw.map((line) => hydrateMonthLine(line));
  const run = runRes.data || null;
  const lines = await alignUnlockedLinesToCurrentCtc(hydrated, run);
  return { run, lines };
}

/** Unlocked sheet rows follow the CTC in force for that pay month. Locked rows stay as paid. */
async function alignUnlockedLinesToCurrentCtc(lines, run) {
  if (!run?.pay_year || !run?.pay_month || !(lines || []).length) return lines || [];
  let map;
  try {
    map = await fetchSalaryStructureMapForMonth(run.pay_year, run.pay_month);
  } catch (err) {
    console.warn("Salary processing: current CTC could not be loaded", err);
    return lines;
  }
  const days = resolveSalaryMonthWorkingDays(run.pay_year, run.pay_month, run.month_days);
  return lines.map((line) => {
    if (salaryLineLocked(line)) return line;
    const structure = map.get(String(line.employee_master_id));
    if (!structure?.declared) return recomputeLineFromEdits(line, days);
    const next = applyCurrentCtcToSavedLine(line, structure, days);
    return {
      ...next,
      alreadyProcessed: true,
      salaryLocked: false,
      hasCtc: true,
      declared: true,
      processStatus: "processed",
      pay_month_key: line.pay_month_key || run.month_key || "",
    };
  });
}

function sumLines(lines) {
  let gross = 0;
  let ded = 0;
  let net = 0;
  for (const l of lines) {
    gross += num(l.gross_wages);
    ded += num(l.total_ded);
    net += num(l.net_salary);
  }
  return {
    employee_count: lines.length,
    total_gross: round0(gross),
    total_deductions: round0(ded),
    total_net: round0(net),
  };
}

export const PROCESS_MODES = {
  /** All eligible employees (UI label: All). */
  BULK: "bulk",
  /** @deprecated Removed from UI — kept for older calls. */
  SELECT: "select",
  DEPT: "dept",
  /** Salary hold management (not a process scope). */
  HOLD: "hold",
  /** Processed salary report by month / process day. */
  REPORT: "report",
};

const HOLD_STORAGE_KEY = "admin_salary_month_holds_v1";

function readHoldStore() {
  try {
    const raw = localStorage.getItem(HOLD_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeHoldStore(store) {
  localStorage.setItem(HOLD_STORAGE_KEY, JSON.stringify(store || {}));
}

/** Employee master ids on salary hold for a month key (`YYYY-MM`). */
export function getMonthHoldIds(monthKeyValue) {
  const key = String(monthKeyValue || "").trim();
  if (!key) return [];
  const raw = readHoldStore()[key];
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((id) => String(id)).filter(Boolean))];
}

export function setMonthHoldIds(monthKeyValue, ids) {
  const key = String(monthKeyValue || "").trim();
  if (!key) return [];
  const next = [...new Set((ids || []).map((id) => String(id)).filter(Boolean))];
  const store = readHoldStore();
  if (!next.length) delete store[key];
  else store[key] = next;
  writeHoldStore(store);
  return next;
}

export function toggleMonthHoldId(monthKeyValue, employeeId) {
  const id = String(employeeId ?? "");
  if (!id) return getMonthHoldIds(monthKeyValue);
  const cur = new Set(getMonthHoldIds(monthKeyValue));
  if (cur.has(id)) cur.delete(id);
  else cur.add(id);
  return setMonthHoldIds(monthKeyValue, [...cur]);
}

/** Editable fields persisted from employee salary detail page. */
const SCOPE_DRAFT_STORAGE_KEY = "admin_salary_scope_line_drafts_v1";
const SCOPE_DRAFT_FIELDS = [
  "account_no",
  "ifsc",
  "confirmation_date",
  "present_days",
  "lwp_days",
  "paid_days",
  "pf_basic",
  "custom_earn_full",
  "pt_amount",
  "loan",
  "sal_adv",
  "unpaid_paid",
  "tds",
  "custom_ded_full",
];

/** Stamp Nov (etc.) manual P.Days + LWP when configured for this employee/month. */
export function applyConfiguredManualLwp(line, year, month) {
  if (!line) return line;
  const adj = findManualLwpAdjustment(year, month, line.employee_code);
  if (!adj) return line;
  return applyManualLwpToSalaryLine(line, adj);
}

function readScopeDraftStore() {
  try {
    const raw = localStorage.getItem(SCOPE_DRAFT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeScopeDraftStore(store) {
  localStorage.setItem(SCOPE_DRAFT_STORAGE_KEY, JSON.stringify(store || {}));
}

export function getScopeLineDraft(monthKeyValue, employeeMasterId) {
  const mk = String(monthKeyValue || "").trim();
  const eid = String(employeeMasterId ?? "");
  if (!mk || !eid) return null;
  const row = readScopeDraftStore()?.[mk]?.[eid];
  return row && typeof row === "object" ? row : null;
}

/** Persist detail-page edits for a month + employee (used by preview + process). */
export function saveScopeLineDraft(monthKeyValue, employeeMasterId, line) {
  const mk = String(monthKeyValue || "").trim();
  const eid = String(employeeMasterId ?? "");
  if (!mk || !eid || !line) return null;
  const patch = {};
  for (const key of SCOPE_DRAFT_FIELDS) {
    if (line[key] !== undefined) patch[key] = line[key];
  }
  if (line.computed_json?.custom_earn_full != null && patch.custom_earn_full == null) {
    patch.custom_earn_full = line.computed_json.custom_earn_full;
  }
  if (line.computed_json?.custom_ded_full != null && patch.custom_ded_full == null) {
    patch.custom_ded_full = line.computed_json.custom_ded_full;
  }
  patch.saved_at = new Date().toISOString();
  const store = readScopeDraftStore();
  if (!store[mk] || typeof store[mk] !== "object") store[mk] = {};
  store[mk][eid] = patch;
  writeScopeDraftStore(store);
  return patch;
}

export function applyScopeLineDraft(line, draft, monthDays, opts) {
  if (!line || !draft || typeof draft !== "object") return line;
  const merged = { ...line };
  for (const key of SCOPE_DRAFT_FIELDS) {
    if (draft[key] === undefined) continue;
    // Do not wipe Employee Master bank details with an empty draft value
    if (
      (key === "account_no" || key === "ifsc") &&
      !String(draft[key] ?? "").trim() &&
      String(line[key] ?? "").trim()
    ) {
      continue;
    }
    merged[key] = draft[key];
  }
  if (draft.custom_earn_full != null || draft.custom_ded_full != null) {
    merged.computed_json = {
      ...(merged.computed_json || {}),
      custom_earn_full:
        draft.custom_earn_full != null
          ? draft.custom_earn_full
          : merged.computed_json?.custom_earn_full,
      custom_ded_full:
        draft.custom_ded_full != null
          ? draft.custom_ded_full
          : merged.computed_json?.custom_ded_full,
    };
  }
  return recomputeLineFromEdits(merged, monthDays, opts);
}

/**
 * After Employee Master salary-account import: push A/c + IFSC into any month drafts
 * so Salary Processing preview updates immediately.
 */
export function syncScopeDraftBankFromMaster(
  employeeMasterId,
  { account_no, ifsc, uan_no, esic_no } = {}
) {
  const eid = String(employeeMasterId ?? "");
  if (!eid) return;
  const acct = account_no != null ? String(account_no).trim() : "";
  const ifscCode = ifsc != null ? String(ifsc).trim().toUpperCase() : "";
  const uan = uan_no != null ? String(uan_no).trim() : "";
  const esic = esic_no != null ? String(esic_no).trim() : "";
  if (!acct && !ifscCode && !uan && !esic) return;
  const store = readScopeDraftStore();
  let changed = false;
  for (const mk of Object.keys(store || {})) {
    const row = store[mk]?.[eid];
    if (!row || typeof row !== "object") continue;
    if (acct) {
      row.account_no = acct;
      changed = true;
    }
    if (ifscCode) {
      row.ifsc = ifscCode;
      changed = true;
    }
    if (uan) {
      row.uan_no = uan;
      changed = true;
    }
    if (esic) {
      row.esic_no = esic;
      changed = true;
    }
  }
  if (changed) writeScopeDraftStore(store);
}

/** Prefer live Employee Master bank fields on a process/preview line. Never copy another employee's account. */
export function overlayMasterBankOnLine(line, employee) {
  if (!line) return line;
  if (!employee) return line;
  if (line.alreadyProcessed) return line;
  if (
    line.employee_master_id != null &&
    employee.id != null &&
    String(line.employee_master_id) !== String(employee.id)
  ) {
    return withIdentityOnLine(line, employee);
  }
  const code = str(employee.employee_code) || str(employee.employee_id);
  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: code || line.employee_code || "",
    uan_no: employee.uan_no || line.uan_no || "",
    esic_no: employee.esic_no || line.esic_no || "",
  });
  return {
    ...line,
    employee_code: code || line.employee_code || "",
    employee_id: str(employee.employee_id) || line.employee_id || "",
    employee_name: str(employee.full_name) || line.employee_name || "",
    date_of_joining: employee.date_of_joining || line.date_of_joining || null,
    account_no: str(employee.bank_account_no),
    ifsc: str(employee.ifsc_code),
    uan_no: statutory.uan_no,
    esic_no: statutory.esic_no,
    pan_card_no: str(employee.pan_card_no || employee.pan_no),
  };
}

/** Fresh Account / IFSC / UAN / ESIC from Employee Master (chunked). */
async function fetchMasterPayrollFieldsByIds(ids = []) {
  const unique = [...new Set((ids || []).map(String).filter(Boolean))];
  const map = new Map();
  if (!unique.length) return map;
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const { data, error } = await supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select("id, employee_id, employee_code, full_name, date_of_joining, bank_name, bank_account_no, ifsc_code, uan_no, esic_no, pan_card_no")
      .in("id", chunk);
    if (error) throw error;
    for (const row of data || []) {
      map.set(String(row.id), row);
    }
  }
  return map;
}

function normalizeDeptName(v) {
  return canonicalDepartmentLabel(v);
}

/** Load every active employee (Supabase pages at 1000). */
async function fetchAllActiveEmployeesForSalary() {
  const pageSize = 1000;
  let from = 0;
  const all = [];
  for (;;) {
    const { data, error } = await supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select(
        "id, employee_id, employee_code, full_name, designation, department, location, date_of_joining, confirmation_date, bank_account_no, ifsc_code, uan_no, esic_no, pan_card_no, status"
      )
      .eq("status", "Active")
      .order("employee_code", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const chunk = data || [];
    all.push(...chunk);
    if (chunk.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

export function buildProcessedEmployeeIndex(lines) {
  const ids = new Set();
  const codes = new Set();
  for (const line of lines || []) {
    if (line?.employee_master_id != null && line.employee_master_id !== "") {
      ids.add(String(line.employee_master_id));
    }
    const code = str(line?.employee_code).toUpperCase();
    if (code) codes.add(code);
  }
  return { ids, codes };
}

export function employeeAlreadyProcessed(emp, processedIndex) {
  if (!processedIndex?.ids) return false;
  return processedIndex.ids.has(String(emp.id));
}

export function findSavedMonthLine(savedLines, emp) {
  const id = emp?.id != null ? String(emp.id) : "";
  if (!id) return null;
  return (savedLines || []).find((l) => String(l.employee_master_id) === id) || null;
}

export function salaryLineLocked(line) {
  const cj = line?.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  return Boolean(cj.slip_generated_on || snap.slip_generated_on || line?.salaryLocked);
}

export function salaryLockedOn(line) {
  const cj = line?.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  const raw = cj.slip_generated_on || snap.slip_generated_on || line?.lockedOn || "";
  return String(raw).slice(0, 10);
}

export function lockedEmployeeIndex(lines) {
  const byId = new Map();
  for (const line of lines || []) {
    if (!salaryLineLocked(line)) continue;
    const id = line.employee_master_id != null ? String(line.employee_master_id) : "";
    if (id) byId.set(id, salaryLockedOn(line));
  }
  return byId;
}

function processStatusFromFlags({ onHold, salaryLocked, alreadyProcessed, hasCtc }) {
  if (onHold) return "held";
  if (salaryLocked) return "locked";
  if (alreadyProcessed) return "processed";
  if (hasCtc) return "pending";
  return "ctc_required";
}

/** Instant roster row — name / bank / CTC status without waiting on formula preview. */
export function emptyPreviewLineFromEmployee(emp, monthDays = DEFAULT_MONTH_DAYS, payYear = null, payMonth = null) {
  const hasCtc = Boolean(emp?.hasCtc ?? emp?.declared);
  const onHold = Boolean(emp?.onHold);
  const alreadyProcessed = Boolean(emp?.alreadyProcessed);
  const salaryLocked = Boolean(emp?.salaryLocked);
  const lockedOn = emp?.lockedOn || "";
  const processStatus =
    emp?.processStatus ||
    processStatusFromFlags({ onHold, salaryLocked, alreadyProcessed, hasCtc });
  const empCode = emp.employee_code || emp.employee_id || "";
  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: empCode,
    uan_no: emp.uan_no || "",
    esic_no: emp.esic_no || "",
  });
  return {
    id: `preview_${emp.id}`,
    employee_master_id: emp.id,
    employee_code: empCode,
    employee_id: emp.employee_id || "",
    employee_name: emp.full_name || emp.employee_name || "",
    account_no: emp.bank_account_no || "",
    ifsc: emp.ifsc_code || emp.ifsc || "",
    uan_no: statutory.uan_no,
    esic_no: statutory.esic_no,
    designation: emp.designation || "",
    department: emp.department || "—",
    date_of_joining: emp.date_of_joining || null,
    present_days: null,
    total_days: resolveLineWorkingDays(emp, monthDays, payYear, payMonth),
    salary_rate: 0,
    pf_basic: 0,
    basic_full: 0,
    hra_full: 0,
    special_full: 0,
    gross_wages: 0,
    emp_pf: 0,
    emp_esic: 0,
    pt_amount: 0,
    loan: 0,
    sal_adv: 0,
    unpaid_paid: 0,
    tds: 0,
    total_ded: 0,
    net_salary: 0,
    bank_amount: 0,
    hasCtc,
    declared: hasCtc,
    alreadyProcessed,
    salaryLocked,
    lockedOn,
    onHold,
    processStatus,
  };
}

export function decorateScopeLine(line, emp, extras = {}) {
  const hasCtc = extras.hasCtc != null ? extras.hasCtc : Boolean(emp.hasCtc ?? emp.declared);
  const onHold = Boolean(emp.onHold);
  const alreadyProcessed =
    extras.alreadyProcessed != null ? extras.alreadyProcessed : Boolean(emp.alreadyProcessed);
  const salaryLocked =
    extras.salaryLocked != null
      ? Boolean(extras.salaryLocked)
      : Boolean(emp.salaryLocked) || salaryLineLocked(line);
  const lockedOn = extras.lockedOn || emp.lockedOn || salaryLockedOn(line) || "";
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  const empCode = emp.employee_code || emp.employee_id || line.employee_code || "";
  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: empCode,
    uan_no: line.uan_no || emp.uan_no || snap.uan_no || "",
    esic_no: line.esic_no || emp.esic_no || snap.esic_no || "",
  });
  const decorated = {
    ...line,
    employee_master_id: emp.id,
    employee_code: empCode,
    employee_id: emp.employee_id || line.employee_id || "",
    department: emp.department || line.department || "—",
    date_of_joining: emp.date_of_joining || line.date_of_joining || null,
    uan_no: statutory.uan_no,
    esic_no: statutory.esic_no,
    alreadyProcessed,
    salaryLocked,
    lockedOn,
    hasCtc,
    onHold,
    processStatus: processStatusFromFlags({
      onHold,
      salaryLocked,
      alreadyProcessed,
      hasCtc,
    }),
    declared: hasCtc,
    ctc_monthly:
      extras.ctc_monthly ??
      line.ctc_monthly ??
      snap.ctc_monthly ??
      emp.ctc_monthly ??
      null,
    generate_voucher:
      line.generate_voucher ??
      snap.generate_voucher ??
      emp.generate_voucher ??
      Boolean(emp._structure?.generate_voucher),
    voucher_full:
      line.voucher_full ??
      snap.voucher_full ??
      emp.voucher_full ??
      (emp._structure?.generate_voucher ? Number(emp._structure?.voucher_amount) || 0 : 0),
    voucher_processed:
      line.voucher_processed ??
      line.computed_json?.voucher_processed ??
      snap.voucher_processed ??
      false,
    pay_month_key: extras.pay_month_key || line.pay_month_key || "",
  };
  return withIdentityOnLine(decorated, emp, extras.identityStats);
}

export function departmentStatsForEmployees(employees) {
  const stats = {};
  for (const emp of employees || []) {
    const dept = normalizeDeptName(emp.department) || "—";
    if (!stats[dept]) {
      stats[dept] = { department: dept, total: 0, eligible: 0, pending: 0, processed: 0 };
    }
    stats[dept].total += 1;
    if (emp.eligible) stats[dept].eligible += 1;
    if (emp.alreadyProcessed) stats[dept].processed += 1;
    if (emp.eligible && !emp.alreadyProcessed) stats[dept].pending += 1;
  }
  return stats;
}

export function filterEmployeesByMode(employees, { processMode, employeeIds, departments, holdIds }) {
  const mode = processMode || PROCESS_MODES.BULK;
  if (mode === PROCESS_MODES.BULK) return employees || [];

  if (mode === PROCESS_MODES.SELECT) {
    const idSet = new Set((employeeIds || []).map(String));
    return (employees || []).filter((emp) => idSet.has(String(emp.id)));
  }

  if (mode === PROCESS_MODES.DEPT) {
    return (employees || []).filter((emp) =>
      departmentInSelection(emp.department, departments)
    );
  }

  if (mode === PROCESS_MODES.HOLD) {
    const holdSet = new Set((holdIds || []).map(String));
    return (employees || []).filter((emp) => holdSet.has(String(emp.id)));
  }

  return employees || [];
}

/** Drop employees marked on salary hold (All / department processing). */
export function excludeHeldEmployees(employees, holdIds) {
  const holdSet = new Set((holdIds || []).map(String));
  if (!holdSet.size) return employees || [];
  return (employees || []).filter((emp) => !holdSet.has(String(emp.id)));
}

async function buildLinesForEmployees(employees, { salaryMap, presentMap, monthDays, monthKey: payMonthKey = "" }) {
  const days = Number(monthDays) > 0 ? Number(monthDays) : DEFAULT_MONTH_DAYS;
  const ym = /^(\d{4})-(\d{2})/.exec(String(payMonthKey || ""));
  const payYear = ym ? Number(ym[1]) : null;
  const payMonth = ym ? Number(ym[2]) : null;
  const ids = (employees || []).map((e) => e.id);
  const dedMap = await seedSalaryDeductionsMapFromDb(ids, payMonthKey);
  const lines = [];
  for (const emp of employees || []) {
    const structure = salaryMap.get(String(emp.id)) || salaryMap.get(emp.id) || null;
    const fromRegister = lookupPresentDays(presentMap, emp);
    const consultantDays = consultantPayableDays(structure);
    const empBasis = {
      ...emp,
      employee_category: structure?.employee_category || emp?.employee_category,
      consultant_p_days: structure?.consultant_p_days ?? emp?.consultant_p_days,
      pay_month_key: payMonthKey || undefined,
    };
    const lineDays = resolveLineWorkingDays(empBasis, days, payYear, payMonth);
    const draft = getScopeLineDraft(payMonthKey, emp.id);
    // Prefer draft / saved sheet P.Days over register so edits stick.
    // Consultants with no draft/register stay 0 until entered; others default to full month.
    const present = resolvePresentDaysForSalaryLine({
      draftPresentDays: draft?.present_days,
      savedPresentDays: emp._savedLine?.present_days,
      registerPresentDays: fromRegister,
      fallbackDays: consultantDays > 0 ? 0 : lineDays,
    });
    let line = buildSheetLineFromSources({
      employee: emp,
      structure,
      presentDays: present,
      monthDays: days,
      deductions: dedMap.get(String(emp.id)) || emptyDedSeed(),
      payYear,
      payMonth,
      payMonthKey,
    });
    if (draft) {
      line = applyScopeLineDraft(line, draft, days, { year: payYear, month: payMonth });
    }
    const withLwp = applyConfiguredManualLwp(line, payYear, payMonth);
    if (withLwp !== line) {
      line = recomputeLineFromEdits(withLwp, days, { year: payYear, month: payMonth });
      saveScopeLineDraft(payMonthKey, emp.id, line);
    }
    lines.push(line);
  }
  return lines;
}

const SALARY_PROCESSING_LIVE_TABLES = [
  EMPLOYEE_MASTER_TABLE,
  "admin_salary_structures",
  "admin_salary_structure_revisions",
  MONTH_RUNS_TABLE,
  MONTH_LINES_TABLE,
  "admin_attendance_register",
  "admin_salary_loans",
  "admin_salary_salary_advances",
  "admin_salary_unpaid_paid",
];

/**
 * Call `onChange` when Employee Master, CTC, attendance, deductions or the month sheet change.
 * Tables must be in the `supabase_realtime` publication (migration 20261006140000).
 */
export function subscribeSalaryProcessingRealtime(onChange) {
  if (!isSupabaseRealtimeEnabled() || typeof onChange !== "function") return () => {};
  let channel = supabase.channel(`erp-salary-processing-${Math.random().toString(36).slice(2)}`);
  for (const table of SALARY_PROCESSING_LIVE_TABLES) {
    channel = channel.on("postgres_changes", { event: "*", schema: "public", table }, (payload) =>
      onChange({ table, payload })
    );
  }
  channel.subscribe();
  return () => {
    supabase.removeChannel(channel);
  };
}

/** Active employees on roll for this pay month, with duplicate flags for the month. */
export async function fetchSalaryProcessCandidates({
  year,
  month,
} = {}) {
  const key = monthKey(year, month);
  const existing = await getMonthRunByKey(key);
  let processedIndex = { ids: new Set(), codes: new Set() };
  let lockedById = new Map();
  if (existing?.id) {
    const { lines } = await getMonthRunWithLines(existing.id);
    processedIndex = buildProcessedEmployeeIndex(lines);
    lockedById = lockedEmployeeIndex(lines);
  }

  const [salaryMap, allEmployees] = await Promise.all([
    fetchSalaryStructureMapForMonth(year, month),
    fetchAllActiveEmployeesForSalary(),
  ]);

  const employees = (allEmployees || []).filter((emp) =>
    isEmployeeOnRollForPayMonth(emp.date_of_joining, year, month)
  );
  const identityStats = collectRosterIdentityStats(employees);

  const holdIdSet = new Set(getMonthHoldIds(key));
  const deptSet = new Set();
  const siteSet = new Set();
  const rows = employees.map((emp) => {
    const structure = salaryMap.get(String(emp.id)) || salaryMap.get(emp.id) || null;
    const hasCtc = Boolean(structure?.declared);
    const eligible = hasCtc;
    const dept = normalizeDeptName(emp.department);
    if (dept) deptSet.add(dept);
    const site = String(emp.location || "").trim();
    if (site) siteSet.add(site);
    const alreadyProcessed = employeeAlreadyProcessed(emp, processedIndex);
    const salaryLocked = lockedById.has(String(emp.id));
    const lockedOn = lockedById.get(String(emp.id)) || "";
    const onHold = holdIdSet.has(String(emp.id));
    const identityErrors = payrollIdentityErrors(emp, identityStats);
    return {
      id: emp.id,
      employee_code: emp.employee_code || emp.employee_id || "",
      full_name: emp.full_name || "",
      designation: emp.designation || "",
      department: dept || "—",
      location: site || "—",
      date_of_joining: emp.date_of_joining || null,
      confirmation_date: emp.confirmation_date || null,
      bank_account_no: emp.bank_account_no || "",
      ifsc_code: emp.ifsc_code || "",
      ...(() => {
        const statutory = resolveStatutoryIdsForEmployee({
          employeeCode: emp.employee_code || emp.employee_id || "",
          uan_no: emp.uan_no || "",
          esic_no: emp.esic_no || "",
        });
        return { uan_no: statutory.uan_no, esic_no: statutory.esic_no };
      })(),
      employee_id: emp.employee_id || "",
      hasCtc,
      eligible,
      alreadyProcessed,
      salaryLocked,
      lockedOn,
      onHold,
      identityErrors,
      has_identity_error: identityErrors.length > 0,
      ctc_monthly: hasCtc ? Number(structure?.ctc_monthly) || 0 : null,
      take_home_monthly: hasCtc ? Number(structure?.take_home_monthly) || 0 : null,
      gross_monthly: hasCtc ? Number(structure?.gross_monthly) || 0 : null,
      generate_voucher: Boolean(structure?.generate_voucher),
      voucher_full:
        structure?.generate_voucher && Number(structure?.voucher_amount) > 0
          ? Number(structure.voucher_amount)
          : 0,
      processStatus: processStatusFromFlags({
        onHold,
        salaryLocked,
        alreadyProcessed,
        hasCtc,
      }),
      _structure: structure,
    };
  });

  const departmentStats = departmentStatsForEmployees(rows);

  return {
    monthKey: key,
    existingRun: existing,
    departments: [...deptSet].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
    sites: [...siteSet].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
    departmentStats,
    employees: rows,
    holdIds: [...holdIdSet],
    salaryMap,
  };
}

/**
 * Build editable salary-sheet preview lines for employees in the process scope.
 * Uses saved month-run rows when already processed; otherwise CTC + attendance.
 * Employees without CTC get a name/bank placeholder so All Employees lists everyone.
 */
export async function buildSalaryScopePreviewLines({
  employees = [],
  year,
  month,
  monthDays = DEFAULT_MONTH_DAYS,
  salaryMap = null,
  savedLines = [],
} = {}) {
  const days = resolveSalaryMonthWorkingDays(year, month, monthDays);
  const key = monthKey(year, month);
  const identityStats = collectRosterIdentityStats(employees);
  const monthSaved = (savedLines || []).filter((l) => {
    const lineKey = l.pay_month_key;
    return !lineKey || lineKey === key;
  });

  const toCompute = [];
  const planned = (employees || []).map((emp) => {
    const saved = findSavedMonthLine(monthSaved, emp);
    if (saved && salaryLineLocked(saved)) {
      const base = {
        ...saved,
        id: saved.id || `preview_${emp.id}`,
        pay_month_key: key,
      };
      return {
        kind: "saved",
        emp,
        line: decorateScopeLine(
          base,
          emp,
          {
            alreadyProcessed: true,
            salaryLocked: true,
            hasCtc: Boolean(emp.hasCtc) || Number(saved.salary_rate) > 0,
            pay_month_key: key,
            identityStats,
          }
        ),
      };
    }
    if (saved) {
      const refreshEmp = { ...emp, _savedLine: { ...saved, id: saved.id || `preview_${emp.id}` } };
      toCompute.push(refreshEmp);
      return { kind: "compute", emp: refreshEmp, line: null };
    }
    const hasCtc = Boolean(emp.hasCtc ?? emp._structure?.declared);
    if (!hasCtc) {
      return {
        kind: "empty",
        emp,
        line: decorateScopeLine(
          { ...emptyPreviewLineFromEmployee(emp, days, year, month), pay_month_key: key },
          emp,
          { pay_month_key: key, identityStats }
        ),
      };
    }
    toCompute.push(emp);
    return { kind: "compute", emp, line: null };
  });

  const needPresent = planned.some((item) => item.kind === "empty" || item.kind === "compute");
  const presentMap = needPresent ? await fetchPresentDaysByEmployeeCode(year, month) : {};
  const computedById = new Map();

  if (toCompute.length) {
    let map = salaryMap instanceof Map && salaryMap.size > 0 ? salaryMap : null;
    if (!map) {
      map = await fetchSalaryStructureMapForMonth(year, month);
    }
    const bankMap = await fetchMasterPayrollFieldsByIds(toCompute.map((e) => e.id));
    const dedMap = await seedSalaryDeductionsMapFromDb(
      toCompute.map((e) => e.id),
      key
    );
    for (const emp of toCompute) {
      const structure =
        map.get(String(emp.id)) ||
        map.get(emp.id) ||
        emp._structure ||
        null;
      const fresh = bankMap.get(String(emp.id)) || {};
      const mergedCode = fresh.employee_code ?? emp.employee_code;
      const statutory = resolveStatutoryIdsForEmployee({
        employeeCode: mergedCode || emp.employee_id || "",
        uan_no: fresh.uan_no || emp.uan_no || "",
        esic_no: fresh.esic_no || emp.esic_no || "",
      });
      const bankEmp = {
        ...emp,
        id: emp.id,
        employee_id: fresh.employee_id ?? emp.employee_id,
        employee_code: mergedCode,
        full_name: fresh.full_name ?? emp.full_name,
        date_of_joining: fresh.date_of_joining ?? emp.date_of_joining,
        bank_account_no: fresh.bank_account_no ?? emp.bank_account_no,
        ifsc_code: fresh.ifsc_code ?? emp.ifsc_code,
        uan_no: statutory.uan_no,
        esic_no: statutory.esic_no,
        pan_card_no: fresh.pan_card_no ?? emp.pan_card_no,
      };
      const fromRegister = lookupPresentDays(presentMap, bankEmp);
      const draftEarly = getScopeLineDraft(key, emp.id);
      // Draft → saved sheet → register → 0. Never let register wipe a saved/edited P.Days.
      const present = resolvePresentDaysForSalaryLine({
        draftPresentDays: draftEarly?.present_days,
        savedPresentDays: emp._savedLine?.present_days,
        registerPresentDays: fromRegister,
        fallbackDays: 0,
      });
      const savedForMonth = emp._savedLine
        ? {
            ...emp._savedLine,
            present_days:
              emp._savedLine.present_days != null && emp._savedLine.present_days !== ""
                ? emp._savedLine.present_days
                : present,
            pay_month_key: key,
          }
        : null;
      let line;
      if (savedForMonth && structure?.declared) {
        line = applyCurrentCtcToSavedLine(savedForMonth, structure, days, bankEmp);
      } else if (savedForMonth) {
        line = recomputeLineFromEdits(
          { ...savedForMonth, pay_month_key: key },
          days,
          { year, month }
        );
      } else {
        line = buildSheetLineFromSources({
          employee: {
            id: emp.id,
            employee_id: bankEmp.employee_id,
            employee_code: bankEmp.employee_code,
            full_name: bankEmp.full_name,
            designation: emp.designation,
            department: emp.department,
            date_of_joining: bankEmp.date_of_joining,
            confirmation_date: emp.confirmation_date,
            bank_account_no: bankEmp.bank_account_no,
            ifsc_code: bankEmp.ifsc_code,
            uan_no: bankEmp.uan_no,
            esic_no: bankEmp.esic_no,
            pan_card_no: bankEmp.pan_card_no,
          },
          structure,
          presentDays: present,
          monthDays: days,
          deductions: dedMap.get(String(emp.id)) || emptyDedSeed(),
          payYear: year,
          payMonth: month,
          payMonthKey: key,
        });
      }
      const draft = getScopeLineDraft(key, emp.id);
      if (draft) {
        line = applyScopeLineDraft(line, draft, days, { year, month });
      }
      const withLwp = applyConfiguredManualLwp(line, year, month);
      if (withLwp !== line) {
        line = recomputeLineFromEdits(withLwp, days, { year, month });
        saveScopeLineDraft(key, emp.id, line);
      }
      line = overlayMasterBankOnLine(line, bankEmp);
      computedById.set(
        String(emp.id),
        decorateScopeLine(
          { ...line, id: `preview_${emp.id}`, pay_month_key: key },
          emp,
          { hasCtc: Boolean(structure?.declared || emp.hasCtc), pay_month_key: key, identityStats }
        )
      );
    }
  }

  planned.forEach((item) => {
    if (item.kind === "compute") {
      item.line =
        computedById.get(String(item.emp.id)) ||
        decorateScopeLine(
          {
            ...emptyPreviewLineFromEmployee(item.emp, days, year, month),
            present_days: resolvePresentDaysForSalaryLine({
              draftPresentDays: getScopeLineDraft(key, item.emp.id)?.present_days,
              savedPresentDays: item.line?.present_days,
              registerPresentDays: lookupPresentDays(presentMap, item.emp),
              fallbackDays: null,
            }),
            pay_month_key: key,
          },
          item.emp,
          { pay_month_key: key, identityStats }
        );
    } else if (item.kind === "empty") {
      const draftPresent = getScopeLineDraft(key, item.emp.id)?.present_days;
      item.line = {
        ...item.line,
        present_days: resolvePresentDaysForSalaryLine({
          draftPresentDays: draftPresent,
          savedPresentDays: item.line.present_days,
          registerPresentDays: lookupPresentDays(presentMap, item.emp),
          fallbackDays: item.line.present_days,
        }),
        pay_month_key: key,
      };
    }
  });

  return planned.map((item) => {
    if (item.kind !== "saved") return item.line;
    const draft = getScopeLineDraft(key, item.emp.id);
    if (!draft) return item.line;
    return decorateScopeLine(applyScopeLineDraft(item.line, draft, days, { year, month }), item.emp, {
      alreadyProcessed: true,
      hasCtc: item.line.hasCtc,
      pay_month_key: key,
      identityStats,
    });
  });
}

export const MONTH_LOCKED_MESSAGE = "This salary month is locked. Unlock it to make changes.";
export const UNLOCK_REASON_MIN_LENGTH = 5;

export function monthRunLocked(run) {
  return Boolean(run?.is_locked);
}

function assertMonthRunUnlocked(run) {
  if (monthRunLocked(run)) throw new Error(MONTH_LOCKED_MESSAGE);
}

function monthLockRpcResult({ data, error }) {
  if (error) {
    if (error.hint === "salary_month_locked") throw new Error(MONTH_LOCKED_MESSAGE);
    throw error;
  }
  const run = Array.isArray(data) ? data[0] : data;
  if (!run?.id) throw new Error("Salary sheet not found.");
  return run;
}

/** Lock a processed month: blocks reprocess, edits, slip publishing and delete. */
export async function lockMonthRun(runId) {
  if (!runId) throw new Error("Salary sheet not found.");
  return monthLockRpcResult(
    await supabase.rpc("admin_salary_lock_month_run", { p_run_id: runId })
  );
}

/** Unlock a month; the reason is stored with who and when. */
export async function unlockMonthRun(runId, reason) {
  if (!runId) throw new Error("Salary sheet not found.");
  const text = String(reason ?? "").trim();
  if (text.length < UNLOCK_REASON_MIN_LENGTH) {
    throw new Error(`Enter a reason for unlocking (at least ${UNLOCK_REASON_MIN_LENGTH} characters).`);
  }
  return monthLockRpcResult(
    await supabase.rpc("admin_salary_unlock_month_run", { p_run_id: runId, p_reason: text })
  );
}

/**
 * Full reprocess write: run update, line replacement and revision log in one
 * database transaction. Any failure leaves the previous sheet untouched.
 */
export async function reprocessMonthRunAtomic({ runId, runPatch, lines, revision }) {
  const { data, error } = await supabase.rpc("admin_salary_reprocess_month_run", {
    p_run_id: runId,
    p_run_patch: runPatch,
    p_lines: lines,
    p_revision: revision || null,
  });
  if (error) {
    if (error.hint === "salary_month_locked") throw new Error(MONTH_LOCKED_MESSAGE);
    if (error.code === "23505" && /month_lines/i.test(String(error.message || ""))) {
      throw new Error("Duplicate employee detected on this month sheet. Refresh and try again.");
    }
    throw error;
  }
  const run = Array.isArray(data) ? data[0] : data;
  if (!run?.id) throw new Error("Salary sheet not found.");
  return run;
}

/**
 * Process a month from Employee Master + CTC + attendance.
 * Modes: all/bulk, dept. Hold is management-only (not processed here).
 * Skips employees already on the month sheet unless forceFullReprocess (all only).
 * Employees on salary hold are excluded from all / department runs.
 */
export async function processSalaryMonth({
  year,
  month,
  monthDays = DEFAULT_MONTH_DAYS,
  includeWithoutCtc = false,
  processMode = PROCESS_MODES.BULK,
  employeeIds = [],
  departments = [],
  forceFullReprocess = false,
  /** Calendar day (YYYY-MM-DD) Process salary was clicked — stamps payslips */
  processedOn = "",
} = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) {
    throw new Error("Select a valid month and year.");
  }
  const mode = processMode || PROCESS_MODES.BULK;
  if (mode === PROCESS_MODES.HOLD) {
    throw new Error("Hold is for marking salary holds only. Use All or By department to process.");
  }
  if (mode === PROCESS_MODES.SELECT && !(employeeIds || []).length) {
    throw new Error("Select at least one employee to process.");
  }
  if (mode === PROCESS_MODES.DEPT && !(departments || []).filter(Boolean).length) {
    throw new Error("Select at least one department to process.");
  }

  const key = monthKey(y, m);
  const days = resolveSalaryMonthWorkingDays(y, m, monthDays);
  const user = await currentUserMeta();
  const holdIds = getMonthHoldIds(key);
  const processDay =
    processedOn && /^\d{4}-\d{2}-\d{2}$/.test(String(processedOn))
      ? String(processedOn).slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  const processAt = new Date().toISOString();

  const [salaryMap, presentMap, registerSummaries, existing, allEmployees] = await Promise.all([
    fetchSalaryStructureMapForMonth(y, m),
    fetchPresentDaysByEmployeeCode(y, m).then((map) => map || {}),
    fetchRegisterDaySummariesByEmployeeCode(y, m).then((map) => map || {}),
    getMonthRunByKey(key),
    fetchAllActiveEmployeesForSalary(),
  ]);
  assertMonthRunUnlocked(existing);
  const employees = (allEmployees || []).filter((emp) =>
    isEmployeeOnRollForPayMonth(emp.date_of_joining, y, m)
  );

  let existingLines = [];
  const processedIndex = { ids: new Set(), codes: new Set() };
  if (existing?.id) {
    const bundle = await getMonthRunWithLines(existing.id);
    existingLines = bundle.lines || [];
    const built = buildProcessedEmployeeIndex(existingLines);
    built.ids.forEach((v) => processedIndex.ids.add(v));
    built.codes.forEach((v) => processedIndex.codes.add(v));
  }

  let scoped = filterEmployeesByMode(employees, { processMode: mode, employeeIds, departments, holdIds });
  if (mode === PROCESS_MODES.BULK || mode === PROCESS_MODES.DEPT || mode === PROCESS_MODES.SELECT) {
    scoped = excludeHeldEmployees(scoped, holdIds);
  }
  const eligible = scoped.filter((emp) => {
    const structure = salaryMap.get(String(emp.id)) || salaryMap.get(emp.id) || null;
    const declared = Boolean(structure?.declared);
    return includeWithoutCtc ? !declared : declared;
  });

  if (!eligible.length) {
    const hint =
      mode === PROCESS_MODES.SELECT
        ? includeWithoutCtc
          ? "Selected employees already have CTC (or none match Without CTC only)."
          : "Selected employees have no declared CTC."
        : mode === PROCESS_MODES.DEPT
          ? includeWithoutCtc
            ? "No employees without CTC in the selected department(s)."
            : "No eligible employees in the selected department(s)."
          : includeWithoutCtc
            ? "No employees without CTC for this month (or all are on hold)."
            : "No employees on roll for this month with saved CTC (or all are on hold).";
    throw new Error(hint);
  }

  const fullReprocess = mode === PROCESS_MODES.BULK && forceFullReprocess && Boolean(existing?.id);
  const existingByEmp = new Map(
    (existingLines || []).map((line) => [String(line.employee_master_id), line])
  );
  let toProcess = eligible;
  let skippedDuplicates = [];

  if (!fullReprocess) {
    skippedDuplicates = eligible.filter((emp) => {
      const prev = existingByEmp.get(String(emp.id));
      return prev && salaryLineLocked(prev);
    });
    toProcess = eligible.filter((emp) => {
      const prev = existingByEmp.get(String(emp.id));
      return !(prev && salaryLineLocked(prev));
    });
  }

  if (!toProcess.length) {
    const dupCount = skippedDuplicates.length;
    throw new Error(
      dupCount
        ? `All ${dupCount} selected employee${dupCount === 1 ? "" : "s"} are locked for ${monthLabel(y, m)}. Locked salary is left as paid.`
        : "No employees to process."
    );
  }

  const monthEditLocked = isPayMonthEditLocked(y, m);
  let newLines = await buildLinesForEmployees(toProcess, {
    salaryMap,
    presentMap,
    monthDays: days,
    monthKey: key,
  });
  const bankMap = await fetchMasterPayrollFieldsByIds(toProcess.map((e) => e.id));
  newLines = newLines.map((line) => {
    const prev = !fullReprocess ? existingByEmp.get(String(line.employee_master_id)) : null;
    let seeded = line;
    if (prev && (!salaryLineLocked(prev) || monthEditLocked)) {
      // Keep previous sheet P.Days (user edits / last save) over a fresh register rebuild.
      // After month-end 23:59, never replace frozen P.Days from the register.
      seeded = recomputeLineFromEdits(
        {
          ...line,
          present_days:
            prev.present_days != null && prev.present_days !== ""
              ? prev.present_days
              : line.present_days,
          loan: prev.loan ?? line.loan,
          sal_adv: prev.sal_adv ?? line.sal_adv,
          unpaid_paid: prev.unpaid_paid ?? line.unpaid_paid,
          tds: prev.tds ?? line.tds,
          account_no: prev.account_no || line.account_no,
          ifsc: prev.ifsc || line.ifsc,
          confirmation_date: prev.confirmation_date ?? line.confirmation_date,
        },
        days,
        { year, month }
      );
      seeded = { ...seeded, id: prev.id };
    }
    let next = seeded;
    if (!monthEditLocked) {
      const draft = getScopeLineDraft(key, seeded.employee_master_id);
      next = draft ? applyScopeLineDraft(seeded, draft, days, { year, month }) : seeded;
      // Yellow-box manual P.Days + LWP (e.g. Nov 2026) always win over register/prev.
      const withLwp = applyConfiguredManualLwp(next, year, month);
      if (withLwp !== next) {
        next = recomputeLineFromEdits(withLwp, days, { year, month });
        saveScopeLineDraft(key, next.employee_master_id, next);
      }
    }
    if (prev?.id) next = { ...next, id: prev.id };
    const emp = toProcess.find((e) => String(e.id) === String(line.employee_master_id));
    const fresh = bankMap.get(String(line.employee_master_id)) || {};
    const mergedCode = fresh.employee_code ?? emp?.employee_code ?? line.employee_code;
    const statutory = resolveStatutoryIdsForEmployee({
      employeeCode: mergedCode || "",
      uan_no: fresh.uan_no || emp?.uan_no || line.uan_no || "",
      esic_no: fresh.esic_no || emp?.esic_no || line.esic_no || "",
    });
    const banked = overlayMasterBankOnLine(next, {
      ...(emp || {}),
      id: emp?.id ?? line.employee_master_id,
      employee_id: fresh.employee_id ?? emp?.employee_id,
      employee_code: mergedCode,
      full_name: fresh.full_name ?? emp?.full_name,
      date_of_joining: fresh.date_of_joining ?? emp?.date_of_joining,
      bank_account_no: fresh.bank_account_no ?? emp?.bank_account_no,
      ifsc_code: fresh.ifsc_code ?? emp?.ifsc_code,
      uan_no: statutory.uan_no,
      esic_no: statutory.esic_no,
      pan_card_no: fresh.pan_card_no ?? emp?.pan_card_no,
    });
    const regSummary = lookupRegisterDaySummary(registerSummaries, {
      employee_code: mergedCode,
      employee_id: fresh.employee_id ?? emp?.employee_id ?? banked.employee_id,
    });
    if (!regSummary) return banked;
    const cj =
      banked.computed_json && typeof banked.computed_json === "object" ? banked.computed_json : {};
    const snap =
      banked.source_snapshot_json && typeof banked.source_snapshot_json === "object"
        ? banked.source_snapshot_json
        : {};
    return {
      ...banked,
      computed_json: { ...cj, register_day_summary: regSummary },
      source_snapshot_json: { ...snap, register_day_summary: regSummary },
    };
  }).map((line) => ({
    ...line,
    pay_month_key: key,
    computed_json: {
      ...(line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {}),
      pay_month_key: key,
      processed_on: processDay,
      processed_at: processAt,
    },
    source_snapshot_json: {
      ...(line.source_snapshot_json && typeof line.source_snapshot_json === "object"
        ? line.source_snapshot_json
        : {}),
      pay_month_key: key,
      processed_on: processDay,
    },
  }));

  const blockedPresentLines = newLines.filter((line) => presentDaysExceedWorkingDays(line, days));
  if (blockedPresentLines.length) {
    const shown = blockedPresentLines
      .slice(0, 8)
      .map((line) => line.employee_code || line.employee_name)
      .filter(Boolean)
      .join(", ");
    throw new Error(
      `Cannot process salary. ${blockedPresentLines.length} employee${
        blockedPresentLines.length === 1 ? "" : "s"
      } have P.Days greater than working days (${days}). Correct the highlighted rows first${
        shown ? `: ${shown}` : ""
      }.`
    );
  }

  let runId;
  let revisionNo = 1;
  let allLines = newLines;

  const buildSummaryForProcess = (prevSummary, rev) => {
    if (fullReprocess) {
      const base = appendProcessBatch({}, {
        year: y,
        month: m,
        processMode: mode,
        revisionNo: rev,
        employeeCount: newLines.length,
        departments: mode === PROCESS_MODES.DEPT ? departments : undefined,
        sequence: 1,
        processedOn: processDay,
        employeeIds: toProcess.map((e) => e.id),
      });
      return applyRevisionToRunSheet(base, { year: y, month: m, revisionNo: rev });
    }
    const sequence = prevSummary ? nextSheetSequenceForRun({ summary_json: prevSummary }) : 1;
    return appendProcessBatch(prevSummary || {}, {
      year: y,
      month: m,
      processMode: mode,
      revisionNo: rev,
      employeeCount: newLines.length,
      departments: mode === PROCESS_MODES.DEPT ? departments : undefined,
      sequence,
      processedOn: processDay,
      employeeIds: toProcess.map((e) => e.id),
    });
  };

  if (existing?.id && !fullReprocess) {
    runId = existing.id;
    revisionNo = num(existing.revision_no, 1);
    const writtenIds = new Set(newLines.map((line) => String(line.employee_master_id)));
    allLines = [
      ...existingLines.filter((line) => !writtenIds.has(String(line.employee_master_id))),
      ...newLines,
    ];
    const totals = sumLines(allLines);
    const summary_json = buildSummaryForProcess(existing.summary_json, revisionNo);
    const { error: updErr } = await supabase
      .from(MONTH_RUNS_TABLE)
      .update({
        month_days: days,
        status: "processed",
        include_without_ctc: includeWithoutCtc,
        ...totals,
        updated_by: user.id,
        summary_json: {
          ...summary_json,
          last_partial_process_at: processAt,
          processed_on: processDay,
          processed_at: processAt,
          added_count: newLines.length,
          skipped_duplicate_count: skippedDuplicates.length,
        },
      })
      .eq("id", runId);
    if (updErr) throw updErr;
  } else if (existing?.id && fullReprocess) {
    revisionNo = num(existing.revision_no, 1) + 1;
    allLines = newLines;
    const totals = sumLines(allLines);
    const summary_json = buildSummaryForProcess(null, revisionNo);
    const run = await reprocessMonthRunAtomic({
      runId: existing.id,
      runPatch: {
        month_days: days,
        status: "processed",
        revision_no: revisionNo,
        include_without_ctc: includeWithoutCtc,
        ...totals,
        updated_by: user.id,
        summary_json: {
          ...summary_json,
          reprocessed_at: processAt,
          processed_on: processDay,
          processed_at: processAt,
        },
      },
      lines: newLines.map((line) => ({
        ...toDbLinePayload(line, { includeRunId: true }),
        run_id: existing.id,
        line_revision_no: revisionNo,
      })),
      revision: {
        revision_no: revisionNo,
        changed_by: user.id,
        change_summary_json: {
          action: "reprocess_from_master",
          process_mode: mode,
          employee_count: newLines.length,
          skipped_duplicate_count: skippedDuplicates.length,
          skipped_duplicate_ids: skippedDuplicates.map((e) => e.id),
          departments: mode === PROCESS_MODES.DEPT ? departments : undefined,
          processed_on: processDay,
          processed_at: processAt,
        },
      },
    });
    runId = run.id;
  } else {
    revisionNo = 1;
    allLines = newLines;
    const totals = sumLines(allLines);
    const summary_json = buildSummaryForProcess(null, revisionNo);
    const { data: run, error: insErr } = await supabase
      .from(MONTH_RUNS_TABLE)
      .insert({
        pay_year: y,
        pay_month: m,
        month_key: key,
        month_days: days,
        status: "processed",
        revision_no: 1,
        include_without_ctc: includeWithoutCtc,
        ...totals,
        created_by: user.id,
        updated_by: user.id,
        summary_json: {
          ...summary_json,
          added_count: newLines.length,
          processed_on: processDay,
          processed_at: processAt,
        },
      })
      .select("*")
      .single();
    if (insErr) throw insErr;
    runId = run.id;
  }

  const inserts = [];
  const updates = [];
  for (const line of fullReprocess ? [] : newLines) {
    const body = {
      ...toDbLinePayload(line, { includeRunId: true }),
      run_id: runId,
      line_revision_no: revisionNo,
    };
    const prev = !fullReprocess ? existingByEmp.get(String(line.employee_master_id)) : null;
    if (prev?.id && !salaryLineLocked(prev)) updates.push({ id: prev.id, body });
    else inserts.push(body);
  }

  const chunk = 100;
  for (let i = 0; i < inserts.length; i += chunk) {
    const { error } = await supabase.from(MONTH_LINES_TABLE).insert(inserts.slice(i, i + chunk));
    if (error) {
      if (error.code === "23505") {
        throw new Error("Duplicate employee detected on this month sheet. Refresh and try again.");
      }
      throw error;
    }
  }
  for (let i = 0; i < updates.length; i += chunk) {
    const batch = updates.slice(i, i + chunk);
    const results = await Promise.all(
      batch.map((row) => supabase.from(MONTH_LINES_TABLE).update(row.body).eq("id", row.id))
    );
    const failed = results.find((res) => res.error);
    if (failed?.error) throw failed.error;
  }

  const shouldLogRevision = !existing?.id;
  if (shouldLogRevision) {
    const { error: revErr } = await supabase.from(RUN_REVISIONS_TABLE).insert({
      run_id: runId,
      revision_no: revisionNo,
      changed_by: user.id,
      change_summary_json: {
        action: fullReprocess
          ? "reprocess_from_master"
          : "process_from_master",
        process_mode: mode,
        employee_count: newLines.length,
        skipped_duplicate_count: skippedDuplicates.length,
        skipped_duplicate_ids: skippedDuplicates.map((e) => e.id),
        departments: mode === PROCESS_MODES.DEPT ? departments : undefined,
        processed_on: processDay,
        processed_at: processAt,
      },
    });
    if (revErr) throw revErr;
  }

  try {
    applySalarySheetToEmployeeMasters(newLines, key);
    await applySalarySheetLinesToDb(newLines, key);
  } catch (syncErr) {
    console.warn("Salary process: master deduction sync skipped", syncErr);
  }

  const bundle = await getMonthRunWithLines(runId);

  return {
    ...bundle,
    processMeta: {
      processMode: mode,
      processedCount: newLines.length,
      payslipCount: 0,
      processedOn: processDay,
      processedAt: processAt,
      skippedDuplicateCount: skippedDuplicates.length,
      skippedDuplicates: skippedDuplicates.map((e) => ({
        id: e.id,
        employee_code: e.employee_code || e.employee_id,
        full_name: e.full_name,
      })),
      fullReprocess,
    },
  };
}

/**
 * Voucher tab Process — writes P.Days-based voucher onto month lines / salary slips.
 * Never changes CTC, gross, deductions, net, or bank.
 */
export async function processVoucherForMonth({
  year,
  month,
  monthDays = DEFAULT_MONTH_DAYS,
  employeeIds = [],
} = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) {
    throw new Error("Select a valid month and year.");
  }
  const ids = [...new Set((employeeIds || []).map(String).filter(Boolean))];
  if (!ids.length) {
    throw new Error("Select at least one employee on the Voucher tab.");
  }

  const key = monthKey(y, m);
  const days = resolveSalaryMonthWorkingDays(y, m, monthDays);
  let existing = await getMonthRunByKey(key);
  if (existing?.id) {
    assertMonthRunUnlocked(existing);
  }

  const processAt = new Date().toISOString();
  const processDay = processAt.slice(0, 10);
  if (!existing?.id) {
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id || null;
    const { data: created, error: runErr } = await supabase
      .from(MONTH_RUNS_TABLE)
      .insert({
        pay_year: y,
        pay_month: m,
        month_key: key,
        month_days: days,
        status: "processed",
        revision_no: 1,
        include_without_ctc: true,
        ...sumLines([]),
        created_by: userId,
        updated_by: userId,
        summary_json: {
          processed_on: processDay,
          processed_at: processAt,
          voucher_only_run: true,
        },
      })
      .select("*")
      .single();
    if (runErr) throw runErr;
    existing = created;
  }

  const bundle = await getMonthRunWithLines(existing.id);
  const allLines = bundle.lines || [];
  const lineByEmpId = new Map(allLines.map((l) => [String(l.employee_master_id), l]));

  const salaryMap = await fetchSalaryStructureMapForMonth(y, m);
  const missingIds = ids.filter((id) => !lineByEmpId.has(id));
  const [masterMap, presentMap] = missingIds.length
    ? await Promise.all([
        fetchMasterPayrollFieldsByIds(missingIds),
        fetchPresentDaysByEmployeeCode(y, m),
      ])
    : [new Map(), {}];

  const stampedUpdates = [];
  const stampedInserts = [];
  const skippedNoVoucher = [];

  for (const empId of ids) {
    const line = lineByEmpId.get(empId) || null;
    const structure =
      salaryMap.get(String(empId)) ||
      salaryMap.get(Number(empId)) ||
      null;
    const on =
      hasGenerateVoucher(structure) ||
      hasGenerateVoucher(line) ||
      hasGenerateVoucher(line?.computed_json) ||
      hasGenerateVoucher(line?.source_snapshot_json);
    const fromCtc =
      on && Number(structure?.voucher_amount) > 0 ? Number(structure.voucher_amount) : 0;
    const full = fromCtc || (line ? readVoucherFull({ ...line, _structure: structure }) : 0);
    if (!on || !(full > 0)) {
      skippedNoVoucher.push(line?.employee_code || line?.employee_name || empId);
      continue;
    }

    if (line) {
      const present = presentDaysFromRegisterTotal(line.present_days);
      // Always use this pay month’s day basis — never a stale stored total_days.
      // Dahej / consultants → calendar days; others → Sundays off (3rd Sat paid).
      const working = resolveLineWorkingDays(
        { ...line, pay_month_key: line.pay_month_key || key },
        days,
        y,
        m
      );
      const earned = prorateVoucherByPresentDays(full, present, working);
      const voucherSnap = {
        generate_voucher: true,
        voucher_full: full,
        voucher_amount: earned,
        voucher_processed: true,
        voucher_processed_at: processAt,
      };
      const cj =
        line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
      const snap =
        line.source_snapshot_json && typeof line.source_snapshot_json === "object"
          ? line.source_snapshot_json
          : {};
      // Patch voucher only — leave gross / net / bank / payslip salary figures untouched.
      const prevSlip = cj.payslip && typeof cj.payslip === "object" ? cj.payslip : null;
      const nextSlip = prevSlip
        ? {
            ...prevSlip,
            generate_voucher: true,
            voucher_amount: earned,
            voucher_full: full,
            voucher_processed: true,
          }
        : null;
      stampedUpdates.push({
        ...line,
        ...voucherSnap,
        computed_json: {
          ...cj,
          ...voucherSnap,
          ...(nextSlip ? { payslip: nextSlip } : {}),
        },
        source_snapshot_json: { ...snap, ...voucherSnap },
        updated_at: processAt,
      });
    } else {
      // Voucher-only employee (no CTC or salary not processed yet) — create a voucher-only line.
      const master = masterMap.get(String(empId)) || {};
      const empObj = {
        id: Number(empId) || empId,
        employee_id: master.employee_id || "",
        employee_code: master.employee_code || master.employee_id || "",
        full_name: master.full_name || "",
        designation: master.designation || "",
        department: master.department || "—",
        date_of_joining: master.date_of_joining || null,
        bank_account_no: master.bank_account_no || "",
        ifsc_code: master.ifsc_code || "",
        uan_no: master.uan_no || "",
        esic_no: master.esic_no || "",
        pan_card_no: master.pan_card_no || "",
        hasCtc: Boolean(structure?.declared),
      };
      const baseLine = {
        ...emptyPreviewLineFromEmployee(empObj, days, y, m),
        pay_month_key: key,
      };
      const fromRegister = lookupPresentDays(presentMap, empObj);
      const present = fromRegister != null ? presentDaysFromRegisterTotal(fromRegister) : 0;
      const working = resolveLineWorkingDays(baseLine, days, y, m);
      const earned = prorateVoucherByPresentDays(full, present, working);
      const voucherSnap = {
        generate_voucher: true,
        voucher_full: full,
        voucher_amount: earned,
        voucher_processed: true,
        voucher_processed_at: processAt,
      };
      stampedInserts.push({
        ...baseLine,
        id: undefined,
        run_id: existing.id,
        pay_month_key: key,
        present_days: present,
        total_days: working,
        ...voucherSnap,
        computed_json: {
          ...voucherSnap,
          voucher_only: true,
          processed_on: processDay,
        },
        source_snapshot_json: {
          ...voucherSnap,
          voucher_only: true,
        },
        updated_at: processAt,
      });
    }
  }

  const stamped = [...stampedUpdates, ...stampedInserts];
  if (!stamped.length) {
    throw new Error(
      skippedNoVoucher.length
        ? `No CTC voucher amount for: ${skippedNoVoucher.slice(0, 6).join(", ")}.`
        : "No voucher amounts to process."
    );
  }

  for (const line of stampedUpdates) {
    if (!line.id) continue;
    const payload = toDbLinePayload(line, { includeRunId: false });
    const { error } = await supabase
      .from(MONTH_LINES_TABLE)
      .update({
        ...payload,
        updated_at: processAt,
      })
      .eq("id", line.id);
    if (error) throw error;
  }

  if (stampedInserts.length) {
    const insertRows = stampedInserts.map((line) => ({
      ...toDbLinePayload(line, { includeRunId: true }),
      run_id: existing.id,
      updated_at: processAt,
    }));
    const { error } = await supabase.from(MONTH_LINES_TABLE).insert(insertRows);
    if (error) throw error;
  }

  const { buildPayslipFromLine, upsertPayslipsToDb, generatePayslipsForRun } = await import(
    "../../../lib/salaryPayslips"
  );
  const slips = [];
  for (const line of stamped) {
    const cj =
      line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
    if (cj.payslip) {
      slips.push(cj.payslip);
      continue;
    }
    // Salary processed but slip not built yet — seed slip JSON with voucher for later Generate Payslip.
    const slip = buildPayslipFromLine(bundle.run, line, {
      processedOn: cj.processed_on || salaryLockedOn(line) || processAt.slice(0, 10),
      generatedAt: processAt,
      monthRemarks: cj.month_remarks || "",
      showMonthRemarks: cj.show_month_remarks,
    });
    if (slip) slips.push(slip);
  }
  if (slips.length) {
    generatePayslipsForRun(bundle.run, stamped, {
      processedOn: processAt.slice(0, 10),
      generatedAt: processAt,
      skipExisting: false,
    });
    await upsertPayslipsToDb(slips);
  }

  return {
    processedCount: stamped.length,
    skippedNoVoucher: skippedNoVoucher.length,
    monthKey: key,
  };
}

/**
 * Processed tab action: write salary slips onto employee profiles and publish this month’s report.
 * Does not open slips on the processing screen.
 */
export async function publishSalarySlipsForMonth({ year, month, employeeIds = [] } = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) {
    throw new Error("Select a valid month and year.");
  }
  const key = monthKey(y, m);
  const existing = await getMonthRunByKey(key);
  if (!existing?.id) {
    throw new Error("Process salary from All Employees first, then lock from Processed.");
  }
  assertMonthRunUnlocked(existing);
  const bundle = await getMonthRunWithLines(existing.id);
  const allLines = bundle.lines || [];
  const idSet = new Set((employeeIds || []).map(String).filter(Boolean));
  const selected = idSet.size
    ? allLines.filter((l) => idSet.has(String(l.employee_master_id)))
    : allLines;
  if (!selected.length) {
    throw new Error("Select processed employees, then click Processed.");
  }
  const skippedLocked = selected.filter((l) => salaryLineLocked(l));
  const target = selected.filter((l) => !salaryLineLocked(l));
  if (!target.length) {
    throw new Error(
      "These employees are already processed and locked for this month. Their salary will not be updated."
    );
  }

  const user = await currentUserMeta();
  const processDay = new Date();
  const processedOn = `${processDay.getFullYear()}-${String(processDay.getMonth() + 1).padStart(2, "0")}-${String(processDay.getDate()).padStart(2, "0")}`;
  const processAt = new Date().toISOString();
  const runMeta = {
    ...bundle.run,
    processed_on: processedOn,
    summary_json: {
      ...(bundle.run?.summary_json || {}),
      processed_on: processedOn,
      processed_at: processAt,
    },
  };

  const { buildPayslipFromLine, generatePayslipsForRun, upsertPayslipsToDb } = await import(
    "../../../lib/salaryPayslips"
  );
  let remarksByEmp = new Map();
  try {
    const { fetchMonthRemarksMap } = await import("./salaryMonthRemarksDb");
    remarksByEmp = await fetchMonthRemarksMap(
      key,
      target.map((l) => l.employee_master_id)
    );
  } catch (remarksErr) {
    console.warn("Salary slips: month remarks load skipped", remarksErr);
  }

  const stamped = target.map((line) => {
    const cj =
      line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
    const snap =
      line.source_snapshot_json && typeof line.source_snapshot_json === "object"
        ? line.source_snapshot_json
        : {};
    const monthRemarks =
      remarksByEmp.get(String(line.employee_master_id)) || String(cj.month_remarks || "").trim();
    const showMonthRemarks = Boolean(monthRemarks);
    const slip = buildPayslipFromLine(runMeta, line, {
      processedOn,
      generatedAt: processAt,
      monthRemarks,
      showMonthRemarks,
    });
    return {
      ...line,
      computed_json: {
        ...cj,
        pay_month_key: key,
        processed_on: cj.processed_on || processedOn,
        slip_generated_on: processedOn,
        slip_generated_at: processAt,
        month_remarks: monthRemarks || "",
        show_month_remarks: showMonthRemarks,
        payslip: slip,
      },
      source_snapshot_json: {
        ...snap,
        pay_month_key: key,
        processed_on: snap.processed_on || processedOn,
        slip_generated_on: processedOn,
        month_remarks: monthRemarks || "",
        show_month_remarks: showMonthRemarks,
      },
    };
  });

  for (const line of stamped) {
    if (!line.id) continue;
    const { error } = await supabase
      .from(MONTH_LINES_TABLE)
      .update({
        computed_json: line.computed_json,
        source_snapshot_json: line.source_snapshot_json,
        updated_at: processAt,
      })
      .eq("id", line.id);
    if (error) throw error;
  }

  let slipCount = 0;
  try {
    const slips = stamped.map((l) => l.computed_json?.payslip).filter(Boolean);
    if (slips.length) {
      generatePayslipsForRun(runMeta, stamped, {
        processedOn,
        generatedAt: processAt,
        skipExisting: true,
        remarksByEmp,
      });
      await upsertPayslipsToDb(slips);
    }
    slipCount = slips.length || stamped.length;
  } catch (psErr) {
    console.warn("Salary slips: generation skipped", psErr);
    throw new Error("Could not save salary slips.");
  }

  const prevSummary =
    bundle.run?.summary_json && typeof bundle.run.summary_json === "object"
      ? bundle.run.summary_json
      : {};
  const reportBatches = Array.isArray(prevSummary.report_batches)
    ? [...prevSummary.report_batches]
    : [];
  reportBatches.push({
    processed_on: processedOn,
    processed_at: processAt,
    employee_count: stamped.length,
    employee_ids: stamped.map((l) => String(l.employee_master_id)),
  });

  const { error: runErr } = await supabase
    .from(MONTH_RUNS_TABLE)
    .update({
      updated_by: user.id,
      summary_json: {
        ...prevSummary,
        report_published: true,
        slips_generated_on: processedOn,
        slips_generated_at: processAt,
        last_slip_count: slipCount,
        report_batches: reportBatches,
      },
    })
    .eq("id", existing.id);
  if (runErr) throw runErr;

  return {
    run: bundle.run,
    slipCount,
    processedOn,
    processedCount: stamped.length,
    skippedLocked: skippedLocked.length,
  };
}

/**
 * Generate / regenerate payslips for processed month lines (Generate Payslip tab).
 * Does not change lock stamps when regenerating an already-locked slip.
 */
export async function generatePayslipsForProcessedEmployees({
  year,
  month,
  employeeIds = [],
  note = "",
  forceRevision = false,
} = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) {
    throw new Error("Select a valid month and year.");
  }
  const key = monthKey(y, m);
  const existing = await getMonthRunByKey(key);
  if (!existing?.id) {
    throw new Error("Process salary for this month first, then generate payslips.");
  }
  const bundle = await getMonthRunWithLines(existing.id);
  const allLines = bundle.lines || [];
  const idSet = new Set((employeeIds || []).map(String).filter(Boolean));
  const target = idSet.size
    ? allLines.filter((l) => idSet.has(String(l.employee_master_id)))
    : allLines;
  if (!target.length) {
    throw new Error("Select processed employees to generate payslips.");
  }

  const { generatePayslipsPreservingHistory } = await import("../../../lib/salaryPayslips");
  let remarksByEmp = new Map();
  try {
    const { fetchMonthRemarksMap } = await import("./salaryMonthRemarksDb");
    remarksByEmp = await fetchMonthRemarksMap(
      key,
      target.map((l) => l.employee_master_id)
    );
  } catch (remarksErr) {
    console.warn("Salary slips: month remarks load skipped", remarksErr);
  }

  const user = await currentUserMeta();
  const generatedAt = new Date().toISOString();
  const processedOn =
    bundle.run?.processed_on ||
    bundle.run?.summary_json?.processed_on ||
    generatedAt.slice(0, 10);

  const slips = await generatePayslipsPreservingHistory(bundle.run, target, {
    processedOn,
    generatedAt,
    forceRevision: Boolean(forceRevision),
    skipExisting: !forceRevision,
    note: note || (forceRevision ? "Regenerated" : "Generated"),
    revisedBy: user?.email || user?.id || "",
    remarksByEmp,
  });

  // Stamp payslip on lines that did not already have a lock (first generate).
  const processAt = generatedAt;
  for (const line of target) {
    if (!line?.id) continue;
    const slip = slips.find((s) => String(s.employee_master_id) === String(line.employee_master_id));
    if (!slip) continue;
    const cj =
      line.computed_json && typeof line.computed_json === "object" ? { ...line.computed_json } : {};
    const snap =
      line.source_snapshot_json && typeof line.source_snapshot_json === "object"
        ? { ...line.source_snapshot_json }
        : {};
    const alreadyLocked = Boolean(cj.slip_generated_on || snap.slip_generated_on);
    const nextCj = {
      ...cj,
      payslip: slip,
      ...(alreadyLocked
        ? {}
        : {
            slip_generated_on: processedOn,
            slip_generated_at: processAt,
            processed_on: cj.processed_on || processedOn,
          }),
    };
    const nextSnap = {
      ...snap,
      ...(alreadyLocked
        ? {}
        : {
            slip_generated_on: processedOn,
            processed_on: snap.processed_on || processedOn,
          }),
    };
    const { error } = await supabase
      .from(MONTH_LINES_TABLE)
      .update({
        computed_json: nextCj,
        source_snapshot_json: nextSnap,
        updated_at: processAt,
      })
      .eq("id", line.id);
    if (error) throw error;
  }

  return { run: bundle.run, slips, slipCount: slips.length };
}

/**
 * Remove generated payslips for a month: DB rows, local cache, and slip stamps on lines.
 * Does not delete the processed salary sheet.
 */
export async function revokePayslipsForMonth({ year, month } = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) {
    throw new Error("Select a valid month and year.");
  }
  const key = monthKey(y, m);
  const {
    deletePayslipsForMonthFromDb,
    clearPayslipsLocalCacheForMonth,
  } = await import("../../../lib/salaryPayslips");

  let clearedLines = 0;
  const existing = await getMonthRunByKey(key);
  if (existing?.id) {
    const bundle = await getMonthRunWithLines(existing.id);
    const nowIso = new Date().toISOString();
    for (const line of bundle.lines || []) {
      if (!line?.id) continue;
      const cj =
        line.computed_json && typeof line.computed_json === "object" ? { ...line.computed_json } : {};
      const snap =
        line.source_snapshot_json && typeof line.source_snapshot_json === "object"
          ? { ...line.source_snapshot_json }
          : {};
      const hadSlip = Boolean(
        cj.payslip || cj.slip_generated_on || snap.slip_generated_on || cj.slip_generated_at
      );
      if (!hadSlip) continue;
      delete cj.payslip;
      delete cj.slip_generated_on;
      delete cj.slip_generated_at;
      delete snap.slip_generated_on;
      const { error } = await supabase
        .from(MONTH_LINES_TABLE)
        .update({
          computed_json: cj,
          source_snapshot_json: snap,
          updated_at: nowIso,
        })
        .eq("id", line.id);
      if (error) throw error;
      clearedLines += 1;
    }
  }

  const deletedDb = await deletePayslipsForMonthFromDb(key);
  const clearedCache = clearPayslipsLocalCacheForMonth(key);
  return { monthKey: key, deletedDb, clearedLines, clearedCache };
}

/**
 * Fully remove a month's salary process and every generated slip for that month.
 * Deletes month lines, run revisions, the month run, and payslip rows.
 */
export async function purgeProcessedSalaryMonth({ year, month, unlockReason } = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) {
    throw new Error("Select a valid month and year.");
  }
  const key = monthKey(y, m);
  await reverseSalarySheetDeductionsForMonth(key);
  const revoked = await revokePayslipsForMonth({ year: y, month: m });
  const existing = await getMonthRunByKey(key);
  if (!existing?.id) {
    return { ...revoked, runDeleted: false, linesDeleted: 0 };
  }

  if (existing.is_locked || existing.locked_at || existing.locked_by) {
    try {
      await unlockMonthRun(
        existing.id,
        String(unlockReason || "").trim() ||
          `Clear ${monthLabel(y, m)} salary process and generated payslips`
      );
    } catch (unlockErr) {
      console.warn("Salary month unlock before purge skipped", unlockErr);
    }
  }

  const { data: deletedLines, error: lineErr } = await supabase
    .from(MONTH_LINES_TABLE)
    .delete()
    .eq("run_id", existing.id)
    .select("id");
  if (lineErr) throw lineErr;

  await supabase.from(RUN_REVISIONS_TABLE).delete().eq("run_id", existing.id);

  const { error: runErr } = await supabase.from(MONTH_RUNS_TABLE).delete().eq("id", existing.id);
  if (runErr) throw runErr;

  return {
    ...revoked,
    runDeleted: true,
    linesDeleted: (deletedLines || []).length,
  };
}

/**
 * Edit amounts on a processed line and save a new payslip revision (with history).
 * Works even when the line is already slip-locked — sheet lock stamp is kept.
 */
export async function reviseProcessedLineForPayslip({
  year,
  month,
  employeeMasterId,
  patch = {},
  note = "",
} = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) {
    throw new Error("Select a valid month and year.");
  }
  if (employeeMasterId == null || employeeMasterId === "") {
    throw new Error("Select an employee.");
  }
  const key = monthKey(y, m);
  const existing = await getMonthRunByKey(key);
  if (!existing?.id) throw new Error("No processed salary for this month.");
  assertMonthRunUnlocked(existing);

  const bundle = await getMonthRunWithLines(existing.id);
  const line = (bundle.lines || []).find(
    (l) => String(l.employee_master_id) === String(employeeMasterId)
  );
  if (!line?.id) throw new Error("Employee is not on this month's salary sheet.");

  const EDITABLE = [
    "present_days",
    "loan",
    "sal_adv",
    "unpaid_paid",
    "tds",
    "pt_amount",
    "pf_basic",
    "custom_earn_full",
    "custom_ded_full",
  ];
  const merged = { ...line };
  for (const k of EDITABLE) {
    if (patch[k] !== undefined) merged[k] = patch[k];
  }
  const workingDays = resolveSalaryMonthWorkingDays(
    bundle.run.pay_year,
    bundle.run.pay_month,
    bundle.run.month_days
  );
  const next = recomputeLineFromEdits(merged, workingDays);
  const user = await currentUserMeta();
  const generatedAt = new Date().toISOString();
  const processDay = generatedAt.slice(0, 10);

  const { buildPayslipFromLine, withPayslipRevision, upsertPayslipsToDb, generatePayslipsForRun } =
    await import("../../../lib/salaryPayslips");

  const prevSlip =
    (line.computed_json && typeof line.computed_json === "object"
      ? line.computed_json.payslip
      : null) || null;
  let existingDbSlip = null;
  try {
    const { fetchPayslipsForMonthFromDb } = await import("../../../lib/salaryPayslips");
    const monthSlips = await fetchPayslipsForMonthFromDb(key);
    existingDbSlip =
      monthSlips.find((s) => String(s.employee_master_id) === String(employeeMasterId)) || null;
  } catch {
    /* optional */
  }
  const previous = existingDbSlip || prevSlip;

  const baseSlip = buildPayslipFromLine(bundle.run, next, {
    processedOn: previous?.processed_on || salaryLockedOn(line) || processDay,
    generatedAt,
    monthRemarks: next.computed_json?.month_remarks || "",
    showMonthRemarks: next.computed_json?.show_month_remarks,
  });
  const slip = withPayslipRevision(previous, baseSlip, {
    note: note || "Amount revision",
    revisedBy: user?.email || user?.id || "",
    generatedAt,
  });

  const prevCj =
    next.computed_json && typeof next.computed_json === "object" ? next.computed_json : {};
  const prevSnap =
    next.source_snapshot_json && typeof next.source_snapshot_json === "object"
      ? next.source_snapshot_json
      : {};
  const lockedOn = prevCj.slip_generated_on || prevSnap.slip_generated_on || processDay;
  const stamped = {
    ...next,
    line_revision_no: num(next.line_revision_no, num(bundle.run.revision_no, 1)) + 1,
    computed_json: {
      ...prevCj,
      payslip: slip,
      slip_generated_on: lockedOn,
      slip_generated_at: prevCj.slip_generated_at || generatedAt,
      payslip_revision_no: slip.payslip_revision_no,
      last_payslip_revision_at: generatedAt,
      last_payslip_revision_note: note || "Amount revision",
    },
    source_snapshot_json: {
      ...prevSnap,
      slip_generated_on: lockedOn,
    },
    updated_at: generatedAt,
  };

  const payload = toDbLinePayload(stamped, { includeRunId: false });
  const { error } = await supabase.from(MONTH_LINES_TABLE).update(payload).eq("id", line.id);
  if (error) throw error;

  generatePayslipsForRun(bundle.run, [stamped], {
    processedOn: lockedOn,
    generatedAt,
    skipExisting: false,
  });
  await upsertPayslipsToDb([slip]);

  return { run: bundle.run, line: stamped, slip };
}

function collectOverrides(line, original) {
  const keys = [
    "account_no",
    "ifsc",
    "confirmation_date",
    "present_days",
    "pf_basic",
    "pt_amount",
    "loan",
    "sal_adv",
    "unpaid_paid",
    "tds",
    "salary_rate",
    "basic_full",
    "hra_full",
    "special_full",
  ];
  const overrides = {};
  for (const k of keys) {
    const a = line[k] == null ? "" : String(line[k]);
    const b = original?.[k] == null ? "" : String(original[k]);
    if (a !== b) overrides[k] = line[k];
  }
  return overrides;
}

function detectMasterVariances(line, masterRow, revisionNo, monthKeyStr, runId) {
  const flags = [];
  if (!masterRow) return flags;
  for (const f of MASTER_COMPARE_FIELDS) {
    const sheetVal = str(line[f.key]);
    const masterVal =
      f.master === "employee_code"
        ? str(masterRow.employee_code || masterRow.employee_id)
        : str(masterRow[f.master]);
    if (sheetVal !== masterVal) {
      flags.push({
        employee_master_id: line.employee_master_id,
        run_id: runId,
        month_key: monthKeyStr,
        field_key: f.key,
        master_value: masterVal,
        sheet_value: sheetVal,
        revision_no: revisionNo,
        status: "open",
      });
    }
  }
  return flags;
}

/**
 * Save edited lines: bump run revision, store overrides, write variance flags.
 */
export async function saveMonthRunEdits(runId, editedLines) {
  const { run, lines: existing } = await getMonthRunWithLines(runId);
  if (!run) throw new Error("Salary sheet not found.");
  assertMonthRunUnlocked(run);
  const user = await currentUserMeta();
  const revisionNo = num(run.revision_no, 1) + 1;
  const byId = Object.fromEntries((existing || []).map((l) => [l.id, l]));

  const masterIds = [...new Set(editedLines.map((l) => l.employee_master_id).filter(Boolean))];
  let masters = [];
  if (masterIds.length) {
    const { data } = await supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select("id, employee_id, employee_code, designation, bank_account_no, ifsc_code, confirmation_date")
      .in("id", masterIds);
    masters = data || [];
  }
  const masterById = Object.fromEntries(masters.map((m) => [m.id, m]));
  const workingDays = resolveSalaryMonthWorkingDays(run.pay_year, run.pay_month, run.month_days);

  const recomputed = editedLines.map((raw) => {
    const prev = byId[raw.id] || raw;
    if (salaryLineLocked(prev) || salaryLineLocked(raw)) {
      return { line: prev, variances: [] };
    }
    const next = recomputeLineFromEdits(
      {
        ...prev,
        ...raw,
      },
      workingDays
    );
    const overrides = {
      ...(prev.overrides_json || {}),
      ...collectOverrides(next, prev.source_snapshot_json || prev),
    };
    const variances = detectMasterVariances(
      next,
      masterById[next.employee_master_id],
      revisionNo,
      run.month_key,
      runId
    );
    return {
      line: {
        ...next,
        overrides_json: overrides,
        line_revision_no: revisionNo,
        has_master_variance: variances.length > 0,
        updated_at: new Date().toISOString(),
      },
      variances,
    };
  });

  const totals = sumLines(recomputed.map((r) => r.line));

  const summary_json = applyRevisionToRunSheet(run.summary_json || {}, {
    year: run.pay_year,
    month: run.pay_month,
    revisionNo,
  });

  const { error: runErr } = await supabase
    .from(MONTH_RUNS_TABLE)
    .update({
      revision_no: revisionNo,
      month_days: workingDays,
      ...totals,
      updated_by: user.id,
      status: "processed",
      summary_json: {
        ...summary_json,
        last_saved_at: new Date().toISOString(),
      },
    })
    .eq("id", runId);
  if (runErr) throw runErr;

  for (const { line } of recomputed) {
    if (!line?.id || salaryLineLocked(line)) continue;
    const rest = toDbLinePayload(line, { includeRunId: false });
    const { error } = await supabase.from(MONTH_LINES_TABLE).update(rest).eq("id", line.id);
    if (error) throw error;
  }

  const allFlags = recomputed.flatMap((r) => r.variances);
  // Clear prior open flags for this run, then insert new
  await supabase
    .from(VARIANCE_TABLE)
    .update({ status: "resolved", updated_at: new Date().toISOString() })
    .eq("run_id", runId)
    .eq("status", "open");

  if (allFlags.length) {
    const { error: vErr } = await supabase.from(VARIANCE_TABLE).insert(allFlags);
    if (vErr) throw vErr;
  }

  const changedEmployees = recomputed
    .filter((r) => r.line.has_master_variance || Object.keys(r.line.overrides_json || {}).length)
    .map((r) => r.line.employee_code);

  await supabase.from(RUN_REVISIONS_TABLE).insert({
    run_id: runId,
    revision_no: revisionNo,
    changed_by: user.id,
    change_summary_json: {
      action: "manual_edit",
      changed_employees: changedEmployees,
      variance_count: allFlags.length,
    },
  });

  // Sheet → Employee Master monthly components (+ DB loan / advance recoveries)
  try {
    const syncLines = recomputed.map((r) => r.line);
    applySalarySheetToEmployeeMasters(syncLines, run.month_key);
    await applySalarySheetLinesToDb(syncLines, run.month_key);
  } catch (syncErr) {
    console.warn("Salary save: master deduction sync skipped", syncErr);
  }

  const bundle = await getMonthRunWithLines(runId);
  try {
    const published = (bundle.lines || []).filter((l) => {
      const cj = l.computed_json && typeof l.computed_json === "object" ? l.computed_json : {};
      return Boolean(cj.slip_generated_on);
    });
    if (published.length) {
      const { generateAndSavePayslipsForRun } = await import("../../../lib/salaryPayslips");
      await generateAndSavePayslipsForRun(bundle.run, published, {
        processedOn: published[0].computed_json?.slip_generated_on,
        skipExisting: true,
      });
    }
  } catch (psErr) {
    console.warn("Salary save: payslip generation skipped", psErr);
  }
  return bundle;
}

export async function fetchOpenVariancesForEmployee(employeeMasterId) {
  const id = Number(employeeMasterId);
  if (!Number.isFinite(id)) return [];
  const { data, error } = await supabase
    .from(VARIANCE_TABLE)
    .select("*")
    .eq("employee_master_id", id)
    .eq("status", "open")
    .order("created_at", { ascending: false });
  if (error) {
    console.warn("Salary variances load failed", error);
    return [];
  }
  return data || [];
}

export { formatINRPlain, DEFAULT_MONTH_DAYS };

/** Load runs + lines for dashboard analytics (live). */
export async function listMonthRunsWithLines() {
  const runs = await listMonthRuns();
  const out = [];
  for (const run of runs) {
    const { lines } = await getMonthRunWithLines(run.id);
    out.push({ run, lines: lines || [] });
  }
  return out;
}

function formatProcessDayLabel(ymd) {
  const raw = String(ymd || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw || "—";
  return new Date(`${raw}T12:00:00`).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/**
 * Salary process report for a pay month: who was processed, grouped by the day
 * Process salary was clicked.
 */
export async function buildSalaryProcessReport({ year, month } = {}) {
  const y = Number(year);
  const m = Number(month);
  const key = monthKey(y, m);
  const label = monthLabel(y, m);

  const existing = await getMonthRunByKey(key);
  let lines = [];
  let run = null;
  if (existing?.id) {
    const bundle = await getMonthRunWithLines(existing.id);
    run = bundle.run;
    lines = bundle.lines || [];
  }

  let slipsByEmp = new Map();
  try {
    const { listPayslipsForMonthAsync } = await import("../../../lib/salaryPayslips");
    for (const slip of (await listPayslipsForMonthAsync(key)) || []) {
      slipsByEmp.set(String(slip.employee_master_id), slip);
    }
  } catch {
    slipsByEmp = new Map();
  }

  const runDay =
    run?.summary_json?.processed_on ||
    (run?.updated_at ? String(run.updated_at).slice(0, 10) : "") ||
    (run?.created_at ? String(run.created_at).slice(0, 10) : "") ||
    "";

  const batchDayByEmp = new Map();
  const batches = [
    ...(Array.isArray(run?.summary_json?.report_batches) ? run.summary_json.report_batches : []),
    ...(Array.isArray(run?.summary_json?.batches) ? run.summary_json.batches : []),
  ];
  for (const batch of batches) {
    const day = String(batch.processed_on || batch.processed_at || "").slice(0, 10);
    for (const id of batch.employee_ids || []) {
      if (day) batchDayByEmp.set(String(id), day);
    }
  }

  let masterById = new Map();
  try {
    masterById = await fetchMasterPayrollFieldsByIds(lines.map((l) => l.employee_master_id));
  } catch (err) {
    console.warn("Salary report: employee identity load skipped", err);
  }

  const byDay = new Map();
  let totalGross = 0;
  let totalDed = 0;
  let totalNet = 0;
  let publishedCount = 0;
  for (const line of lines) {
    const empId = line.employee_master_id;
    const cj = line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
    const snap =
      line.source_snapshot_json && typeof line.source_snapshot_json === "object"
        ? line.source_snapshot_json
        : {};
    const slip = cj.payslip || slipsByEmp.get(String(empId));
    if (!cj.slip_generated_on && !snap.slip_generated_on && !cj.payslip) continue;
    publishedCount += 1;

    const processDay =
      (cj.slip_generated_on && String(cj.slip_generated_on).slice(0, 10)) ||
      (snap.slip_generated_on && String(snap.slip_generated_on).slice(0, 10)) ||
      (slip?.processed_on && String(slip.processed_on).slice(0, 10)) ||
      batchDayByEmp.get(String(empId)) ||
      runDay ||
      "—";

    const gross = num(line.gross_wages);
    const ded = num(line.total_ded);
    const net = num(line.net_salary);
    totalGross += gross;
    totalDed += ded;
    totalNet += net;

    const master = masterById.get(String(empId)) || {};
    const statutory = resolveStatutoryIdsForEmployee({
      employeeCode: line.employee_code || master.employee_code || "",
      uan_no: firstId(master.uan_no, line.uan_no, cj.uan_no, snap.uan_no, slip?.uan_no, slip?.uan_number),
      esic_no: firstId(
        master.esic_no,
        line.esic_no,
        cj.esic_no,
        snap.esic_no,
        slip?.esic_no,
        slip?.esic_number
      ),
    });
    const uanNo = statutory.uan_no;
    const esicNo = statutory.esic_no;
    const panNo = firstId(
      master.pan_card_no,
      line.pan_card_no,
      cj.pan_card_no,
      snap.pan_card_no,
      slip?.pan_card,
      slip?.pan_card_no
    );
    const ifscNo = firstId(master.ifsc_code, line.ifsc, cj.ifsc, snap.ifsc, slip?.ifsc, slip?.ifsc_code);

    if (!byDay.has(processDay)) byDay.set(processDay, []);
    byDay.get(processDay).push({
      employee_master_id: empId,
      employee_code: line.employee_code || "",
      employee_name: line.employee_name || "",
      designation: line.designation || "",
      department: line.department || "",
      uan_no: uanNo,
      esic_no: esicNo,
      pan_card_no: panNo,
      ifsc: ifscNo,
      bank_name: master.bank_name || "",
      present_days: line.present_days,
      gross_wages: line.gross_wages,
      total_ded: line.total_ded,
      net_salary: line.net_salary,
      bank_amount: line.bank_amount,
      process_day: processDay,
      payslip_id: slip?.id || null,
      line,
    });
  }

  const dayKeys = [...byDay.keys()].sort((a, b) => String(b).localeCompare(String(a)));
  const groups = dayKeys.map((day) => {
    const employees = (byDay.get(day) || []).sort((a, b) =>
      String(a.employee_code).localeCompare(String(b.employee_code), undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );
    const groupGross = employees.reduce((s, e) => s + num(e.gross_wages), 0);
    const groupNet = employees.reduce((s, e) => s + num(e.net_salary), 0);
    return {
      process_day: day,
      process_day_label: formatProcessDayLabel(day),
      employee_count: employees.length,
      total_gross: round0(groupGross),
      total_net: round0(groupNet),
      employees,
    };
  });

  return {
    month_key: key,
    month_label: label,
    run,
    has_sheet: Boolean(run?.id),
    total_employees: publishedCount,
    total_gross: round0(totalGross),
    total_ded: round0(totalDed),
    total_net: round0(totalNet),
    process_days: dayKeys.filter((d) => d && d !== "—"),
    groups,
  };
}
