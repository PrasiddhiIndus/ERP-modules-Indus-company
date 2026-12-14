import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, RefreshCw, Search, Upload, CheckCircle2, AlertTriangle, Lock, Clock, ArrowLeft, CalendarDays } from "lucide-react";
import { formatDateDdMmYyyy } from "../../../utils/dateDisplay";
import FormDateInput from "../../../components/FormDateInput";
import {
  PageTaskHeader,
  SectionCard,
  StatusChip,
  Modal,
  CollapsibleHelp,
} from "../../../components/erpUi";
import { formatINRPlain } from "./salaryData";
import {
  hasGenerateVoucher,
  readVoucherFull,
  prorateVoucherByPresentDays,
  readVoucherAmount,
  CONSULTANT_FULL_PAY_MIN_DAYS,
} from "./annexureCtcRecord";
import { MASKED_SECRET, salaryFiguresHidden } from "./salaryPrivacy";
import { departmentInSelection } from "../../../lib/employeeMasterDepartments";
import { RegisterDepartmentFilter } from "../employee/RegisterDepartmentFilter";
import {
  getMonthRunByKey,
  getMonthRunWithLines,
  monthKey,
  monthLabel,
  processSalaryMonth,
  processVoucherForMonth,
  publishSalarySlipsForMonth,
  recomputeLineFromEdits,
  saveMonthRunEdits,
  PROCESS_MODES,
  fetchSalaryProcessCandidates,
  buildSalaryScopePreviewLines,
  emptyPreviewLineFromEmployee,
  findSavedMonthLine,
  decorateScopeLine,
  resolveSalaryMonthWorkingDays,
  calendarDaysInMonth,
  resolveLineWorkingDays,
  usesFullCalendarSalaryBasis,
  presentDaysExceedWorkingDays,
  getRunSheetNo,
  getMonthHoldIds,
  setMonthHoldIds,
  saveScopeLineDraft,
  syncScopeDraftBankFromMaster,
  collectRosterIdentityStats,
  lockMonthRun,
  unlockMonthRun,
  monthRunLocked,
  UNLOCK_REASON_MIN_LENGTH,
  subscribeSalaryProcessingRealtime,
  isPayMonthEditLocked,
  payMonthEditLockMessage,
  payMonthEditLockCutoffAt,
} from "./salaryMonthProcessing";
import {
  USE_MOCK_SALARY_PROCESSING,
  mockGetMonthRunByKey,
  mockGetMonthRunWithLines,
  mockProcessSalaryMonth,
  mockSaveMonthRunEdits,
  mockFetchSalaryProcessCandidates,
} from "./salaryProcessingMock";
import { exportSalaryProcessingWorkbook } from "../../../lib/salaryProcessingExcel";
import {
  formatEsicForPayslip,
  formatUanForPayslip,
  resolveStatutoryIdsForEmployee,
} from "../../../lib/employeeStatutoryIds";
import { SalaryBankImportModal } from "./SalaryBankImportModal";
import SalaryGeneratePayslips from "./SalaryGeneratePayslips";
import { toast } from "../../../lib/toast";
import { confirmDialog } from "../../../lib/dialog";

const numIn =
  "w-[4.25rem] h-7 px-1 text-right text-[11px] tabular-nums border border-slate-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-accent/30 focus:border-accent";
const textIn =
  "h-7 px-1.5 text-[11px] border border-slate-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-accent/30 focus:border-accent";
const selectIn = "h-7 border border-slate-200 rounded px-1.5 text-[11px] bg-white";
const btnGhost =
  "h-7 px-2.5 text-[11px] font-medium rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50";
const btnPrimary =
  "h-7 px-2.5 text-[11px] font-medium rounded bg-accent text-white disabled:opacity-50 inline-flex items-center gap-1";

function maskedPayInput(value, empty = "") {
  if (!salaryFiguresHidden()) return value ?? empty;
  if (value == null || value === "") return empty;
  return MASKED_SECRET;
}

function payFiguresLocked(locked) {
  return Boolean(locked) || salaryFiguresHidden();
}

function Money({ value, strong = false, blankZero = false }) {
  if (value == null || value === "" || (blankZero && Number(value) === 0)) {
    return <span className="text-slate-300">—</span>;
  }
  if (salaryFiguresHidden()) {
    return <span className="tracking-widest text-slate-400">XXXXX</span>;
  }
  return (
    <span className={`tabular-nums ${strong ? "font-semibold text-slate-900" : "text-slate-700"}`}>
      {formatINRPlain(value)}
    </span>
  );
}

/** Blank (—) when unpaid/paid is 0 — no deduction/credit this month. */
function unpaidCellValue(v) {
  if (v == null || v === "" || Number(v) === 0) return null;
  return v;
}

function unpaidInputValue(v) {
  if (v == null || v === "" || Number(v) === 0) return "";
  return v;
}

/** Truncated cell text — full value on hover when clipped. */
function TruncateTip({ text, className = "", empty = "—" }) {
  const raw = text == null || text === "" ? "" : String(text);
  const display = raw || empty;
  return (
    <span className={`block truncate ${className}`} title={raw || undefined}>
      {display}
    </span>
  );
}

/** Compact process-scope sheet (All / Dept / Hold) — same manual + formula columns. */
const SCOPE_HEADERS = [
  "Sr No",
  "Code",
  "Name",
  "Account",
  "IFSC",
  "Desig.",
  "CTC",
  "Status",
  "P.Days",
  "Gross W",
  "PF 12%",
  "ESIC",
  "PT",
  "Loan",
  "Sal Adv",
  "U/P",
  "TDS",
  "Custom−",
  "Tot Ded",
  "Net",
  "Bank",
  "Voucher",
];

function formatProcessDay(ymd) {
  const raw = String(ymd || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "";
  return new Date(`${raw}T12:00:00`).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function lineIsSalaryLocked(line) {
  return Boolean(line?.salaryLocked || line?.processStatus === "locked");
}

/** Row edits blocked by process lock or pay-month end (last day 23:59). */
function lineEditsLocked(line, payMonthClosed = false) {
  return Boolean(payMonthClosed || lineIsSalaryLocked(line));
}

const PRESENT_DAYS_OVER_ROW =
  "bg-red-100 hover:bg-red-100 [&_td]:bg-red-100 [&_input]:bg-red-50";

function resolveLineProcessStatus(line) {
  if (line?.onHold || line?.processStatus === "held") return "held";
  if (lineIsSalaryLocked(line)) return "locked";
  if (line?.alreadyProcessed || line?.processStatus === "processed") return "processed";
  if (line?.hasCtc === false || line?.processStatus === "ctc_required") return "ctc_required";
  if (line?.processStatus === "pending") return "pending";
  if (line?.hasCtc) return "pending";
  return "ctc_required";
}

const DETAIL_INPUT =
  "h-8 w-full max-w-[9.5rem] border border-slate-200 rounded-md bg-white px-2 text-[12px] tabular-nums text-right focus:outline-none focus:ring-1 focus:ring-accent/30 focus:border-accent";
const DETAIL_TEXT_INPUT =
  "h-8 w-full border border-slate-200 rounded-md bg-white px-2 text-[12px] focus:outline-none focus:ring-1 focus:ring-accent/30 focus:border-accent";

function nameInitials(name) {
  const parts = String(name || "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2);
  const letters = parts.map((p) => p[0]?.toUpperCase() || "").join("");
  return letters || "—";
}

function ProfileFact({ label, children }) {
  return (
    <div className="min-w-0">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <div className="mt-1 text-[13px] text-slate-900 min-w-0">{children}</div>
    </div>
  );
}

function StatementRow({ label, hint, children, strong = false, total = false }) {
  return (
    <div
      className={`grid grid-cols-[1fr_auto] sm:grid-cols-[minmax(0,1fr)_7.5rem_7.5rem] items-center gap-x-3 gap-y-0.5 py-2.5 ${
        total
          ? "border-t border-slate-200 mt-1 pt-3"
          : "border-b border-slate-100"
      }`}
    >
      <div className="min-w-0">
        <p className={`text-[13px] ${strong || total ? "font-semibold text-slate-900" : "text-slate-700"}`}>
          {label}
        </p>
        {hint ? <p className="text-[10px] text-slate-400 mt-0.5">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

function StatementAmt({ children, strong = false, className = "" }) {
  return (
    <div className={`text-right tabular-nums text-[13px] ${strong ? "font-semibold text-slate-900" : "text-slate-800"} ${className}`}>
      {children}
    </div>
  );
}

/** Overview list tabs — all staff / already processed / held / voucher / payslips. */
const VIEW_TABS = [
  { id: "all", label: "All Employees" },
  { id: "processed", label: "Processed" },
  { id: "payslips", label: "Generate Payslip" },
  { id: "held", label: "Held" },
  { id: "voucher", label: "Voucher" },
];

/** Voucher tab only — Fixed = CTC voucher entry; Voucher = P.Days-based payable. */
const VOUCHER_HEADERS = [
  "Sr No",
  "Code",
  "Name",
  "Account",
  "IFSC",
  "Desig.",
  "Status",
  "P.Days",
  "Fixed",
  "Voucher",
];

function IdentityErrorNote({ errors }) {
  const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
  if (!list.length) return null;
  return (
    <p className="mt-0.5 text-[10px] font-medium text-red-700 leading-snug" title={list.join(" ")}>
      {list[0]}
      {list.length > 1 ? ` · +${list.length - 1}` : ""}
    </p>
  );
}

function ProcessStatusBadge({ status, lockedOn }) {
  if (status === "locked") {
    const day = formatProcessDay(lockedOn);
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800">
        <Lock className="h-3.5 w-3.5" />
        Locked{day ? ` · ${day}` : ""}
      </span>
    );
  }
  if (status === "processed") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
        <CheckCircle2 className="h-3.5 w-3.5" />
        Processed
      </span>
    );
  }
  if (status === "held") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
        <Lock className="h-3.5 w-3.5" />
        Held
      </span>
    );
  }
  if (status === "ctc_required") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600">
        <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
        CTC required
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700">
      <Clock className="h-3.5 w-3.5 text-slate-500" />
      Pending processing
    </span>
  );
}

function CtcStatusCell({ hasCtc }) {
  if (hasCtc) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-800">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
        Saved
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
      <AlertTriangle className="h-3.5 w-3.5" />
      Missing
    </span>
  );
}

function OverviewProcessTable({
  rows,
  loading,
  emptyHint,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onOpenEmployee,
}) {
  const selectableIds = rows
    .filter((r) => !(r.salaryLocked || r.processStatus === "locked"))
    .map((r) => String(r.id));
  const selectedSet = useMemo(() => new Set((selectedIds || []).map(String)), [selectedIds]);
  const allSelected =
    selectableIds.length > 0 && selectableIds.every((id) => selectedSet.has(id));
  const someSelected =
    !allSelected && selectableIds.some((id) => selectedSet.has(id));

  if (loading) {
    return <p className="text-xs text-slate-500 py-8 text-center">Loading employees…</p>;
  }
  if (!rows.length) {
    return <p className="text-xs text-slate-500 py-8 text-center">{emptyHint}</p>;
  }

  return (
    <div className="w-full overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full min-w-[720px] text-[12px]">
        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
          <tr>
            <th className="w-10 px-3 py-2.5 text-left">
              <input
                type="checkbox"
                className="rounded border-slate-300"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                disabled={!selectableIds.length}
                onChange={(e) => onToggleSelectAll?.(e.target.checked)}
                aria-label="Select all employees on this list"
                title="Select all employees on this list"
              />
            </th>
            <th className="text-left font-semibold px-3 py-2.5">Employee</th>
            <th className="text-left font-semibold px-3 py-2.5">Department</th>
            <th className="text-left font-semibold px-3 py-2.5">Site</th>
            <th className="text-left font-semibold px-3 py-2.5">CTC</th>
            <th className="text-right font-semibold px-3 py-2.5">Salary</th>
            <th className="text-left font-semibold px-3 py-2.5">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {rows.map((emp) => {
            const id = String(emp.id);
            const checked = selectedSet.has(id);
            return (
              <tr
                key={id}
                className={`hover:bg-slate-50/80 ${checked ? "bg-accent-soft/30" : ""} ${
                  emp.has_identity_error
                    ? "bg-red-50/70"
                    : emp.salaryLocked || emp.processStatus === "locked"
                      ? "bg-emerald-50"
                      : ""
                }`}
              >
                <td className="px-3 py-2.5 align-middle">
                  <input
                    type="checkbox"
                    className="rounded border-slate-300"
                    checked={checked}
                    disabled={emp.salaryLocked || emp.processStatus === "locked"}
                    onChange={() => onToggleSelect?.(emp.id)}
                    aria-label={`Select ${emp.full_name || emp.employee_code}`}
                  />
                </td>
                <td className="px-3 py-2.5 align-middle min-w-[12rem]">
                  <button
                    type="button"
                    className="text-left group"
                    onClick={() => onOpenEmployee?.(emp)}
                  >
                    <span className="block font-medium text-slate-900 group-hover:text-accent">
                      {emp.full_name || "—"}
                    </span>
                    <span className="block font-mono text-[10px] text-slate-500 mt-0.5">
                      {emp.employee_code || emp.employee_id || "—"}
                    </span>
                    <IdentityErrorNote errors={emp.identityErrors} />
                  </button>
                </td>
                <td className="px-3 py-2.5 align-middle text-slate-700">{emp.department || "—"}</td>
                <td className="px-3 py-2.5 align-middle text-slate-600">{emp.location || "—"}</td>
                <td className="px-3 py-2.5 align-middle">
                  <CtcStatusCell hasCtc={emp.hasCtc} />
                </td>
                <td className="px-3 py-2.5 align-middle text-right tabular-nums text-slate-800">
                  {emp.hasCtc && emp.ctc_monthly != null ? (
                    <span>₹{formatINRPlain(emp.ctc_monthly)}</span>
                  ) : (
                    <span className="text-slate-300">—</span>
                  )}
                </td>
                <td className="px-3 py-2.5 align-middle">
                  <ProcessStatusBadge status={emp.processStatus} lockedOn={emp.lockedOn} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function presentDaysBasisTitle(line, lineWorking, { consultantDays = 0, blankIsFull = false } = {}) {
  const lwp = Number(line?.lwp_days ?? line?.computed_json?.lwp_days);
  const lwpNote =
    Number.isFinite(lwp) && lwp > 0
      ? ` LWP ${lwp} day(s) stored for this month (shows on slip; next month can pay arrear).`
      : "";
  if (consultantDays > 0) {
    return `Consultant: full salary when P.Days are ${CONSULTANT_FULL_PAY_MIN_DAYS} or more. Below ${CONSULTANT_FULL_PAY_MIN_DAYS}, amount = full × P.Days ÷ ${lineWorking} calendar days (Sundays included, same as Dahej). Enter P.Days manually.${lwpNote}`;
  }
  if (usesFullCalendarSalaryBasis(line)) {
    return `Present days for salary. Basis ${lineWorking} calendar days this month (Dahej site / full-month staff — no Sunday or Saturday lock; amount = full × P.Days ÷ ${lineWorking}).${blankIsFull ? " Blank = full month." : ""}${lwpNote}`;
  }
  return `Present days for salary. Basis ${lineWorking} working days (Sundays off; 3rd Saturday paid; amount = full × P.Days ÷ ${lineWorking}).${blankIsFull ? " Blank = full month." : ""}${lwpNote}`;
}

function EmployeeSalaryDetailPage({
  line,
  monthLabelText,
  monthDays,
  payYear = null,
  payMonth = null,
  onBack,
  onUpdate,
  onSave,
  dirty = false,
  saving = false,
  readOnly = false,
}) {
  if (!line) return null;
  const locked = Boolean(readOnly || lineIsSalaryLocked(line));
  const lineWorking = resolveLineWorkingDays(line, monthDays, payYear, payMonth);
  const patch = (p) => {
    if (locked || salaryFiguresHidden()) return;
    onUpdate(line.id, p);
  };
  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: line.employee_code || line.employee_id || "",
    uan_no: line.uan_no || "",
    esic_no: line.esic_no || "",
  });
  const status = resolveLineProcessStatus(line);
  const lockedDay = formatProcessDay(line.lockedOn);
  const detailInput = locked
    ? `${DETAIL_INPUT} bg-slate-50 text-slate-700 cursor-default`
    : DETAIL_INPUT;
  const detailText = locked
    ? `${DETAIL_TEXT_INPUT} bg-slate-50 text-slate-700 cursor-default`
    : DETAIL_TEXT_INPUT;
  const customEarnTitle = Array.isArray(line.computed_json?.custom_components)
    ? line.computed_json.custom_components
        .filter((c) => c.kind === "earning")
        .map((c) => `${c.code}: ${c.amount}`)
        .join(", ") || "Person components (earn)"
    : "Person components (earn)";
  const customDedTitle = Array.isArray(line.computed_json?.custom_components)
    ? line.computed_json.custom_components
        .filter((c) => c.kind === "deduction")
        .map((c) => `${c.code}: ${c.amount}`)
        .join(", ") || "Person components (deduct)"
    : "Person components (deduct)";

  return (
    <div className="space-y-4 max-w-[1120px] w-full mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          className={`${btnGhost} inline-flex items-center gap-1.5`}
          onClick={async () => {
            if (dirty && !(await confirmDialog({ title: "Discard changes", message: "Discard unsaved changes?", confirmLabel: "Discard", cancelLabel: "Keep editing", tone: "danger" }))) return;
            onBack();
          }}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to list
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {locked ? (
            <StatusChip
              label={lockedDay ? `Locked · ${lockedDay}` : "Locked · view only"}
              severity="info"
            />
          ) : dirty ? (
            <StatusChip label="Unsaved" severity="warning" />
          ) : null}
          {locked ? null : (
            <button
              type="button"
              className={btnPrimary}
              disabled={saving || !dirty || salaryFiguresHidden()}
              onClick={() => onSave?.(line)}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          )}
        </div>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
        <div className="px-4 sm:px-5 py-4 flex flex-wrap items-center gap-4 bg-slate-50/80 border-b border-slate-200">
          <div
            className="h-14 w-14 rounded-full bg-accent/15 text-accent flex items-center justify-center text-[15px] font-semibold shrink-0"
            aria-hidden
          >
            {nameInitials(line.employee_name)}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-[18px] font-semibold text-slate-900 leading-tight truncate">
              {line.employee_name || "Employee"}
            </h1>
            <p className="text-[12px] text-slate-500 mt-0.5">
              <span className="font-mono text-slate-700">{line.employee_code || "—"}</span>
              <span className="mx-1.5 text-slate-300">·</span>
              {line.designation || "—"}
              {line.department ? (
                <>
                  <span className="mx-1.5 text-slate-300">·</span>
                  {line.department}
                </>
              ) : null}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              Salary for {monthLabelText} · {lineWorking} day basis
            </p>
            {locked ? (
              <p className="text-[11px] text-emerald-800 mt-1">
                Locked for this month{lockedDay ? ` on ${lockedDay}` : ""}. View only — no changes.
              </p>
            ) : null}
            {Array.isArray(line.identityErrors) && line.identityErrors.length ? (
              <p className="text-[11px] text-red-700 mt-1">{line.identityErrors.join(" ")}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CtcStatusCell hasCtc={Boolean(line.hasCtc ?? line.declared)} />
            <ProcessStatusBadge status={status} lockedOn={line.lockedOn} />
          </div>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-y lg:divide-y-0 divide-slate-100">
          <div className="px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Gross wages</p>
            <p className="mt-1 text-[16px] font-semibold tabular-nums text-slate-900">
              <Money value={line.gross_wages} strong />
            </p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Deductions</p>
            <p className="mt-1 text-[16px] font-semibold tabular-nums text-slate-900">
              <Money value={line.total_ded} strong />
            </p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Net salary</p>
            <p className="mt-1 text-[16px] font-semibold tabular-nums text-emerald-800">
              <Money value={line.net_salary} strong />
            </p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Credit to bank</p>
            <p className="mt-1 text-[16px] font-semibold tabular-nums text-slate-900">
              <Money value={line.bank_amount} strong />
            </p>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
          <h2 className="text-[13px] font-semibold text-slate-900 mb-3">Identity &amp; bank</h2>
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <ProfileFact label="Employee code">
              <span className="font-mono text-[12px]">{line.employee_code || "—"}</span>
            </ProfileFact>
            <ProfileFact label="Employee ID">
              <span className="font-mono text-[12px]">{line.employee_id || "—"}</span>
            </ProfileFact>
            <ProfileFact label="Designation">{line.designation || "—"}</ProfileFact>
            <ProfileFact label="Date of joining">
              {line.date_of_joining ? formatDateDdMmYyyy(line.date_of_joining) : "—"}
            </ProfileFact>
            <ProfileFact label="Confirmation">
              <FormDateInput
                compact
                className="h-8 text-[12px] w-full"
                value={line.confirmation_date ? String(line.confirmation_date).slice(0, 10) : ""}
                onChange={(e) => patch({ confirmation_date: e?.target?.value || null })}
                disabled={locked}
                readOnly={locked}
              />
            </ProfileFact>
            <ProfileFact label="Account number">
              <input
                className={detailText}
                value={maskedPayInput(line.account_no, "")}
                onChange={(e) => patch({ account_no: e.target.value })}
                disabled={payFiguresLocked(locked)}
                readOnly={payFiguresLocked(locked)}
              />
            </ProfileFact>
            <ProfileFact label="IFSC">
              <input
                className={detailText}
                value={maskedPayInput(line.ifsc, "")}
                onChange={(e) => patch({ ifsc: e.target.value })}
                disabled={payFiguresLocked(locked)}
                readOnly={payFiguresLocked(locked)}
              />
            </ProfileFact>
            <ProfileFact label="UAN">
              <span className="font-mono text-[12px]">
                {salaryFiguresHidden()
                  ? statutory.uan_no
                    ? "XXXXX"
                    : "—"
                  : formatUanForPayslip(statutory.uan_no, "—")}
              </span>
            </ProfileFact>
            <ProfileFact label="ESIC number">
              <span className="text-[12px]">
                {salaryFiguresHidden()
                  ? statutory.esic_no && !/^exempted$/i.test(String(statutory.esic_no))
                    ? "XXXXX"
                    : "—"
                  : formatEsicForPayslip(statutory.esic_no)}
              </span>
            </ProfileFact>
            <ProfileFact label="PAN">
              <span className="font-mono text-[12px]">
                {salaryFiguresHidden() ? (line.pan_card_no ? "XXXXX" : "—") : line.pan_card_no || "—"}
              </span>
            </ProfileFact>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
          <h2 className="text-[13px] font-semibold text-slate-900 mb-3">This month</h2>
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <ProfileFact label="Salary rate (gross)">
              <Money value={line.salary_rate} strong />
            </ProfileFact>
            <ProfileFact label="Present days">
              <input
                type="number"
                step="0.5"
                min={0}
                max={lineWorking}
                className={`${detailInput} max-w-none`}
                value={line.present_days ?? ""}
                placeholder="—"
                title={presentDaysBasisTitle(line, lineWorking)}
                onChange={(e) => patch({ present_days: e.target.value })}
                disabled={locked}
                readOnly={locked}
              />
            </ProfileFact>
            <ProfileFact label="PF basic">
              <input
                type="number"
                className={`${detailInput} max-w-none`}
                value={maskedPayInput(line.pf_basic, "")}
                onChange={(e) => patch({ pf_basic: e.target.value })}
                disabled={locked}
                readOnly={locked}
              />
            </ProfileFact>
            <ProfileFact label="Month days">
              <span className="tabular-nums">{lineWorking}</span>
            </ProfileFact>
          </div>
          <p className="text-[11px] text-slate-500 mt-4">
            {locked
              ? "This salary is locked for the month. Amounts cannot be changed."
              : "Present days come from the attendance register. Change them only if this month needs a correction before processing."}
          </p>
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
          <div className="flex items-end justify-between gap-2 mb-1">
            <h2 className="text-[13px] font-semibold text-slate-900">Earnings</h2>
            <p className="hidden sm:block text-[10px] uppercase tracking-wide text-slate-400">
              Full rate · This month
            </p>
          </div>
          <StatementRow label="Basic" hint="Monthly basic">
            <StatementAmt className="hidden sm:block">
              <Money value={line.basic_full} />
            </StatementAmt>
            <StatementAmt>
              <Money value={line.basic_earned} />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="HRA">
            <StatementAmt className="hidden sm:block">
              <Money value={line.hra_full} />
            </StatementAmt>
            <StatementAmt>
              <Money value={line.hra_earned} />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Special allowance">
            <StatementAmt className="hidden sm:block">
              <Money value={line.special_full} />
            </StatementAmt>
            <StatementAmt>
              <Money value={line.special_allowance} />
            </StatementAmt>
          </StatementRow>
          {[
            ["Conveyance allowance", line.conveyance_full, line.conveyance_earned],
            ["Advance against statutory bonus", line.stat_bonus_full, line.stat_bonus_earned],
            ["Medical allowance", line.medical_full, line.medical_earned],
            ["Performance incentive", line.perf_incentive_full, line.perf_incentive_earned],
            ...(line.computed_json?.extra_earnings || []).map((c) => [c.label, c.full, c.earned]),
          ]
            .filter(([, full]) => Number(full) > 0)
            .map(([label, full, earned]) => (
              <StatementRow key={label} label={label}>
                <StatementAmt className="hidden sm:block">
                  <Money value={full} />
                </StatementAmt>
                <StatementAmt>
                  <Money value={earned} />
                </StatementAmt>
              </StatementRow>
            ))}
          <StatementRow label="PF earned basic" hint="From PF basic × days">
            <StatementAmt className="hidden sm:block">
              <Money value={line.pf_basic} />
            </StatementAmt>
            <StatementAmt>
              <Money value={line.pf_earned_basic} />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Custom earnings" hint={customEarnTitle}>
            <StatementAmt className="hidden sm:block">
              <input
                type="number"
                className={detailInput}
                title={customEarnTitle}
                value={maskedPayInput(line.custom_earn_full ?? line.computed_json?.custom_earn_full ?? 0, 0)}
                onChange={(e) =>
                  patch({
                    custom_earn_full: e.target.value,
                    computed_json: {
                      ...(line.computed_json || {}),
                      custom_earn_full: e.target.value,
                    },
                  })
                }
                disabled={locked}
                readOnly={locked}
              />
            </StatementAmt>
            <StatementAmt>
              <Money value={line.custom_earn} />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Gross wages" total strong>
            <StatementAmt className="hidden sm:block">
              <Money value={line.salary_rate} />
            </StatementAmt>
            <StatementAmt strong>
              <Money value={line.gross_wages} strong />
            </StatementAmt>
          </StatementRow>
          {readVoucherAmount(line) > 0 ? (
            <StatementRow label="Voucher amount" hint="From Voucher process · not in gross or net">
              <StatementAmt className="hidden sm:block">
                <Money value={readVoucherAmount(line)} />
              </StatementAmt>
              <StatementAmt>
                <Money value={readVoucherAmount(line)} />
              </StatementAmt>
            </StatementRow>
          ) : null}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
          <div className="flex items-end justify-between gap-2 mb-1">
            <h2 className="text-[13px] font-semibold text-slate-900">Deductions &amp; net</h2>
            <p className="hidden sm:block text-[10px] uppercase tracking-wide text-slate-400">
              This month
            </p>
          </div>
          <StatementRow label="PF 12%">
            <span className="hidden sm:block" />
            <StatementAmt>
              <Money value={line.emp_pf} />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="ESIC">
            <span className="hidden sm:block" />
            <StatementAmt>
              <Money value={line.emp_esic} />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Professional tax">
            <span className="hidden sm:block" />
            <StatementAmt>
              <input
                type="number"
                className={detailInput}
                value={maskedPayInput(line.pt_amount, "")}
                onChange={(e) => patch({ pt_amount: e.target.value })}
                disabled={locked}
                readOnly={locked}
              />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Loan">
            <span className="hidden sm:block" />
            <StatementAmt>
              <input
                type="number"
                className={detailInput}
                value={maskedPayInput(line.loan ?? 0, 0)}
                onChange={(e) => patch({ loan: e.target.value })}
                disabled={locked}
                readOnly={locked}
              />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Salary advance">
            <span className="hidden sm:block" />
            <StatementAmt>
              <input
                type="number"
                className={detailInput}
                value={maskedPayInput(line.sal_adv ?? 0, 0)}
                onChange={(e) => patch({ sal_adv: e.target.value })}
                disabled={locked}
                readOnly={locked}
              />
            </StatementAmt>
          </StatementRow>
          <StatementRow
            label="Unpaid / paid"
            hint="Includes LWP regularisation arrears (company owes) from Indus One"
          >
            <span className="hidden sm:block" />
            <StatementAmt>
              <input
                type="number"
                className={detailInput}
                placeholder="—"
                value={unpaidInputValue(line.unpaid_paid)}
                onChange={(e) => patch({ unpaid_paid: e.target.value === "" ? 0 : e.target.value })}
                disabled={locked}
                readOnly={locked}
              />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="TDS">
            <span className="hidden sm:block" />
            <StatementAmt>
              <input
                type="number"
                className={detailInput}
                value={maskedPayInput(line.tds ?? 0, 0)}
                onChange={(e) => patch({ tds: e.target.value })}
                disabled={locked}
                readOnly={locked}
              />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Custom deductions" hint={customDedTitle}>
            <span className="hidden sm:block" />
            <StatementAmt>
              <input
                type="number"
                className={detailInput}
                title={customDedTitle}
                value={maskedPayInput(line.custom_ded_full ?? line.computed_json?.custom_ded_full ?? 0, 0)}
                onChange={(e) =>
                  patch({
                    custom_ded_full: e.target.value,
                    computed_json: {
                      ...(line.computed_json || {}),
                      custom_ded_full: e.target.value,
                    },
                  })
                }
                disabled={locked}
                readOnly={locked}
              />
            </StatementAmt>
          </StatementRow>
          {(line.computed_json?.extra_deductions || []).map((c) => (
            <StatementRow key={c.id || c.label} label={c.label}>
              <span className="hidden sm:block" />
              <StatementAmt>
                <Money value={c.earned} />
              </StatementAmt>
            </StatementRow>
          ))}
          <StatementRow label="Total deductions" total>
            <span className="hidden sm:block" />
            <StatementAmt strong>
              <Money value={line.total_ded} strong />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Net salary" strong>
            <span className="hidden sm:block" />
            <StatementAmt strong>
              <Money value={line.net_salary} strong />
            </StatementAmt>
          </StatementRow>
          <StatementRow label="Credit to bank" strong>
            <span className="hidden sm:block" />
            <StatementAmt strong>
              <Money value={line.bank_amount} strong />
            </StatementAmt>
          </StatementRow>
        </section>
      </div>
    </div>
  );
}

function ScopeSalarySheetTable({
  lines,
  loading,
  workingDays,
  payYear = null,
  payMonth = null,
  emptyHint,
  onUpdateLine,
  onCommitLine,
  onOpenEmployee,
  selectedIds = [],
  onToggleSelect,
  onToggleSelectAll,
  readOnly = false,
  /** Pay month past last-day 23:59 — freeze P.Days and amounts. */
  payMonthClosed = false,
  showSelect = true,
  /** All Employees only — Processed / Payslip / Held hide voucher. */
  showVoucherColumn = false,
}) {
  // Selection stays available after month-end; only salary-locked rows skip select.
  // payMonthClosed freezes P.Days / amounts only (data), not checkboxes.
  const selectableIds = lines
    .filter((l) => !lineIsSalaryLocked(l))
    .map((l) => String(l.employee_master_id || ""))
    .filter(Boolean);
  const selectedSet = new Set((selectedIds || []).map(String));
  const allSelected =
    selectableIds.length > 0 && selectableIds.every((id) => selectedSet.has(id));
  const someSelected =
    !allSelected && selectableIds.some((id) => selectedSet.has(id));
  const headers = showVoucherColumn
    ? SCOPE_HEADERS
    : SCOPE_HEADERS.filter((h) => h !== "Voucher");
  const colCount = headers.length + (showSelect ? 1 : 0);

  return (
    <div className="overflow-auto rounded-lg border border-slate-200 max-h-[min(42rem,70vh)] shadow-sm">
      <table className="min-w-[1420px] w-full border-collapse text-[11px]">
        <thead className="sticky top-0 z-10 bg-slate-100">
          <tr>
            {showSelect ? (
              <th className="w-9 px-2 py-2.5 border-b border-slate-200 bg-slate-100">
                <input
                  type="checkbox"
                  className="rounded border-slate-300"
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someSelected;
                  }}
                  disabled={!selectableIds.length}
                  onChange={() => onToggleSelectAll?.(!allSelected)}
                  aria-label="Select all employees on this list"
                  title="Select all employees on this list"
                  onClick={(e) => e.stopPropagation()}
                />
              </th>
            ) : null}
            {headers.map((h) => (
              <th
                key={h}
                className={`px-2 py-2.5 text-[10px] font-bold uppercase tracking-wide text-slate-700 border-b border-slate-200 whitespace-nowrap bg-slate-100 ${
                  ["Gross W", "PF 12%", "ESIC", "PT", "Loan", "Sal Adv", "U/P", "TDS", "Custom−", "Tot Ded", "Net", "Bank", "Voucher"].includes(
                    h
                  )
                    ? "text-right"
                    : "text-left"
                }`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading && !lines.length ? (
            <tr>
              <td colSpan={colCount} className="px-3 py-6 text-center text-xs text-slate-500">
                Building sheet preview…
              </td>
            </tr>
          ) : !lines.length ? (
            <tr>
              <td colSpan={colCount} className="px-3 py-6 text-center text-xs text-slate-500">
                {emptyHint || "No employees in this view."}
              </td>
            </tr>
          ) : (
            lines.map((line, idx) => {
              const empKey = String(line.employee_master_id);
              const checked = selectedIds.some((id) => String(id) === empKey);
              const salaryLocked = lineIsSalaryLocked(line);
              const dataLocked = lineEditsLocked(line, payMonthClosed);
              const rowReadOnly = readOnly || dataLocked;
              const lineWorking = resolveLineWorkingDays(line, workingDays, payYear, payMonth);
              const consultantDays = Number(
                line.consultant_p_days ??
                  line.computed_json?.consultant_p_days ??
                  line.source_snapshot_json?.consultant_p_days
              );
              const daysOver = presentDaysExceedWorkingDays(line, workingDays);
              return (
              <tr
                key={line.id}
                role={onOpenEmployee ? "button" : undefined}
                tabIndex={onOpenEmployee ? 0 : undefined}
                onClick={() => onOpenEmployee?.(line)}
                onKeyDown={(e) => {
                  if (!onOpenEmployee) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenEmployee(line);
                  }
                }}
                title={
                  daysOver
                    ? `P.Days (${line.present_days}) exceed working days (${lineWorking})`
                    : payMonthClosed && !salaryLocked
                      ? "P.Days locked after month-end 23:59 — you can still select and Process"
                      : undefined
                }
                className={[
                  daysOver
                    ? PRESENT_DAYS_OVER_ROW
                    : line.has_identity_error
                      ? "bg-red-50/80"
                      : salaryLocked
                        ? "bg-emerald-50"
                        : "bg-white hover:bg-slate-50/80",
                  !daysOver && checked && !salaryLocked ? "bg-amber-50/50" : "",
                ].join(" ")}
              >
                {showSelect ? (
                  <td
                    className="px-1.5 py-1 border-b border-slate-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      className="rounded border-slate-300"
                      checked={checked}
                      disabled={salaryLocked}
                      onChange={() => onToggleSelect?.(empKey)}
                      aria-label={`Select ${line.employee_name || empKey}`}
                      title={
                        salaryLocked
                          ? "Already locked for this month"
                          : "Select to Process salary"
                      }
                    />
                  </td>
                ) : null}
                <td className="px-1.5 py-1 text-[11px] tabular-nums border-b border-slate-100">{idx + 1}</td>
                <td className="px-1.5 py-1 text-[11px] font-mono border-b border-slate-100 max-w-[5.5rem]">
                  <TruncateTip text={line.employee_code} className="font-mono" />
                </td>
                <td className="px-1.5 py-1 text-[11px] border-b border-slate-100 max-w-[8.5rem]">
                  <TruncateTip text={line.employee_name} />
                  <IdentityErrorNote errors={line.identityErrors} />
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <span className="px-1.5 text-[11px] font-mono block truncate max-w-[7.5rem]" title={salaryFiguresHidden() ? undefined : line.account_no || undefined}>
                      {salaryFiguresHidden() ? (line.account_no ? "XXXXX" : "—") : line.account_no || "—"}
                    </span>
                  ) : (
                    <input
                      className={`${textIn} w-[7.5rem]`}
                      value={maskedPayInput(line.account_no, "")}
                      title={salaryFiguresHidden() ? undefined : line.account_no || undefined}
                      onChange={(e) => onUpdateLine(line.id, { account_no: e.target.value })}
                    />
                  )}
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <span className="px-1.5 text-[11px] font-mono block truncate max-w-[5.75rem]" title={salaryFiguresHidden() ? undefined : line.ifsc || undefined}>
                      {salaryFiguresHidden() ? (line.ifsc ? "XXXXX" : "—") : line.ifsc || "—"}
                    </span>
                  ) : (
                    <input
                      className={`${textIn} w-[5.75rem]`}
                      value={maskedPayInput(line.ifsc, "")}
                      title={salaryFiguresHidden() ? undefined : line.ifsc || undefined}
                      onChange={(e) => onUpdateLine(line.id, { ifsc: e.target.value })}
                    />
                  )}
                </td>
                <td className="px-1.5 py-1 text-[11px] border-b border-slate-100 max-w-[6rem]">
                  <TruncateTip text={line.designation} />
                </td>
                <td className="px-1.5 py-1 border-b border-slate-100 whitespace-nowrap">
                  <CtcStatusCell hasCtc={Boolean(line.hasCtc ?? line.declared)} />
                </td>
                <td className="px-1.5 py-1 border-b border-slate-100 whitespace-nowrap">
                  <ProcessStatusBadge status={resolveLineProcessStatus(line)} lockedOn={line.lockedOn} />
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <span className="px-1.5 text-[11px] tabular-nums">{line.present_days ?? "—"}</span>
                  ) : (
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      max={lineWorking > 0 ? lineWorking : undefined}
                      className={numIn}
                      value={line.present_days ?? ""}
                      placeholder="—"
                      title={presentDaysBasisTitle(line, lineWorking, {
                        consultantDays,
                        blankIsFull: true,
                      })}
                      onChange={(e) => onUpdateLine?.(line.id, { present_days: e.target.value })}
                      onBlur={(e) =>
                        onCommitLine?.(line, { present_days: e.target.value })
                      }
                    />
                  )}
                </td>
                <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                  <Money value={line.gross_wages} strong />
                </td>
                <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                  <Money value={line.emp_pf} />
                </td>
                <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                  <Money value={line.emp_esic} />
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <span className="px-1.5 text-[11px] tabular-nums">
                      <Money value={line.pt_amount} />
                    </span>
                  ) : (
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.pt_amount, "")}
                      onChange={(e) => onUpdateLine(line.id, { pt_amount: e.target.value })}
                    />
                  )}
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <Money value={line.loan} />
                  ) : (
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.loan ?? 0, 0)}
                      onChange={(e) => onUpdateLine(line.id, { loan: e.target.value })}
                    />
                  )}
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <Money value={line.sal_adv} />
                  ) : (
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.sal_adv ?? 0, 0)}
                      onChange={(e) => onUpdateLine(line.id, { sal_adv: e.target.value })}
                    />
                  )}
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <Money value={unpaidCellValue(line.unpaid_paid)} />
                  ) : (
                    <input
                      type="number"
                      className={numIn}
                      value={unpaidInputValue(line.unpaid_paid)}
                      placeholder="—"
                      onChange={(e) =>
                        onUpdateLine(line.id, {
                          unpaid_paid: e.target.value === "" ? 0 : e.target.value,
                        })
                      }
                    />
                  )}
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <Money value={line.tds} />
                  ) : (
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.tds ?? 0, 0)}
                      onChange={(e) => onUpdateLine(line.id, { tds: e.target.value })}
                    />
                  )}
                </td>
                <td
                  className="px-0.5 py-0.5 border-b border-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {rowReadOnly ? (
                    <Money value={line.custom_ded_full ?? line.computed_json?.custom_ded_full} />
                  ) : (
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.custom_ded_full ?? line.computed_json?.custom_ded_full ?? 0, 0)}
                      onChange={(e) =>
                        onUpdateLine(line.id, {
                          custom_ded_full: e.target.value,
                          computed_json: {
                            ...(line.computed_json || {}),
                            custom_ded_full: e.target.value,
                          },
                        })
                      }
                    />
                  )}
                </td>
                <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                  <Money value={line.total_ded} />
                </td>
                <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                  <Money value={line.net_salary} strong />
                </td>
                <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                  <Money value={line.bank_amount} strong />
                </td>
                {showVoucherColumn ? (
                  <td
                    className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100"
                    title="P.Days-based voucher (not in gross, net, or bank credit)"
                  >
                    <Money
                      value={
                        readVoucherFull(line) > 0
                          ? prorateVoucherByPresentDays(
                              readVoucherFull(line),
                              line.present_days,
                              lineWorking
                            )
                          : 0
                      }
                    />
                  </td>
                ) : null}
              </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Voucher tab — Fixed = CTC entry; Voucher = P.Days payable for the slip. */
function VoucherSheetTable({
  lines,
  loading,
  workingDays,
  payYear = null,
  payMonth = null,
  emptyHint,
  selectedIds = [],
  onToggleSelect,
  onToggleSelectAll,
  onOpenEmployee,
}) {
  const selectableIds = lines.map((l) => String(l.employee_master_id || "")).filter(Boolean);
  const selectedSet = new Set((selectedIds || []).map(String));
  const allSelected =
    selectableIds.length > 0 && selectableIds.every((id) => selectedSet.has(id));
  const someSelected =
    !allSelected && selectableIds.some((id) => selectedSet.has(id));
  const colCount = VOUCHER_HEADERS.length + 1;

  return (
    <div className="overflow-auto rounded-lg border border-slate-200 max-h-[min(42rem,70vh)] shadow-sm">
      <table className="min-w-[980px] w-full border-collapse text-[11px]">
        <thead className="sticky top-0 z-10 bg-slate-100">
          <tr>
            <th className="w-9 px-2 py-2.5 border-b border-slate-200 bg-slate-100">
              <input
                type="checkbox"
                className="rounded border-slate-300"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                disabled={!selectableIds.length}
                onChange={() => onToggleSelectAll?.(!allSelected)}
                aria-label="Select all voucher employees"
                onClick={(e) => e.stopPropagation()}
              />
            </th>
            {VOUCHER_HEADERS.map((h) => (
              <th
                key={h}
                className={`px-2 py-2.5 text-[10px] font-bold uppercase tracking-wide text-slate-700 border-b border-slate-200 whitespace-nowrap bg-slate-100 ${
                  ["P.Days", "Fixed", "Voucher"].includes(h) ? "text-right" : "text-left"
                }`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading && !lines.length ? (
            <tr>
              <td colSpan={colCount} className="px-3 py-6 text-center text-xs text-slate-500">
                Loading voucher list…
              </td>
            </tr>
          ) : !lines.length ? (
            <tr>
              <td colSpan={colCount} className="px-3 py-6 text-center text-xs text-slate-500">
                {emptyHint || "No employees with Generate voucher on CTC."}
              </td>
            </tr>
          ) : (
            lines.map((line, idx) => {
              const empKey = String(line.employee_master_id);
              const checked = selectedIds.some((id) => String(id) === empKey);
              const fixed = readVoucherFull(line);
              const payablePreview = prorateVoucherByPresentDays(
                fixed,
                line.present_days,
                resolveLineWorkingDays(line, workingDays, payYear, payMonth)
              );
              const processed = Boolean(
                line.voucher_processed ??
                  line.computed_json?.voucher_processed ??
                  line.source_snapshot_json?.voucher_processed
              );
              return (
                <tr
                  key={line.id || empKey}
                  role={onOpenEmployee ? "button" : undefined}
                  tabIndex={onOpenEmployee ? 0 : undefined}
                  onClick={() => onOpenEmployee?.(line)}
                  onKeyDown={(e) => {
                    if (!onOpenEmployee) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenEmployee(line);
                    }
                  }}
                  className={`hover:bg-slate-50/80 ${checked ? "bg-accent-soft/30" : ""} ${
                    processed ? "bg-emerald-50/40" : ""
                  }`}
                >
                  <td className="px-2 py-1.5 border-b border-slate-100" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      className="rounded border-slate-300"
                      checked={checked}
                      onChange={() => onToggleSelect?.(line.employee_master_id)}
                      aria-label={`Select ${line.employee_name || line.employee_code}`}
                    />
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100 tabular-nums text-slate-500">
                    {idx + 1}
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100 font-mono text-[10px]">
                    {line.employee_code || "—"}
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100 font-medium text-slate-900">
                    <TruncateTip text={line.employee_name} />
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100 font-mono text-[10px]">
                    <TruncateTip text={line.account_no} />
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100 font-mono text-[10px]">
                    <TruncateTip text={line.ifsc} />
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100">
                    <TruncateTip text={line.designation} />
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100">
                    <ProcessStatusBadge
                      status={resolveLineProcessStatus(line)}
                      lockedOn={line.lockedOn}
                    />
                    {processed ? (
                      <span className="mt-0.5 block text-[10px] font-medium text-emerald-700">
                        Voucher processed
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-1.5 border-b border-slate-100 text-right tabular-nums">
                    {line.present_days ?? "—"}
                  </td>
                  <td
                    className="px-2 py-1.5 border-b border-slate-100 text-right tabular-nums"
                    title="Fixed voucher amount entered on CTC"
                  >
                    <Money value={fixed} />
                  </td>
                  <td
                    className="px-2 py-1.5 border-b border-slate-100 text-right tabular-nums"
                    title="Fixed × P.Days ÷ working days — written to salary slip on Process voucher"
                  >
                    <Money value={payablePreview} strong />
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function previousPayYearMonth() {
  const d = new Date();
  // Salary for a month is normally run at the start of the next month
  // (Aug processing → July pay month / July register P.Days).
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function hasLoadedPresentDays(line) {
  return line?.present_days != null && line.present_days !== "";
}

function overlayLoadedPresentDays(built, prev, payKey, { monthDays, year, month } = {}) {
  const prevById = new Map();
  for (const row of prev || []) {
    const id = String(row.employee_master_id || "");
    if (id) prevById.set(id, row);
  }
  return (built || []).map((line) => {
    const prevRow = prevById.get(String(line.employee_master_id));
    // Keep same-month in-memory P.Days edits over a fresh reload, and recompute amounts.
    if (prevRow?.pay_month_key === payKey && hasLoadedPresentDays(prevRow)) {
      if (String(prevRow.present_days) === String(line.present_days ?? "")) return line;
      return recomputeLineFromEdits(
        { ...line, present_days: prevRow.present_days },
        monthDays ?? line.total_days,
        { year, month }
      );
    }
    return line;
  });
}

/** Keep existing P.Days for the same month so the grid does not flash 0 then refill. */
function mergeScopePlaceholders(employeesForSheet, { prev, savedMonthLines, monthDays, payKey }) {
  const identityStats = collectRosterIdentityStats(employeesForSheet);
  const prevById = new Map();
  for (const row of prev || []) {
    const id = String(row.employee_master_id || "");
    if (id) prevById.set(id, row);
  }
  return employeesForSheet.map((e) => {
    const prevRow = prevById.get(String(e.id));
    const sameMonth = Boolean(prevRow && prevRow.pay_month_key === payKey);
    if (sameMonth && hasLoadedPresentDays(prevRow)) {
      return decorateScopeLine(
        {
          ...prevRow,
          total_days: resolveLineWorkingDays(
            { ...prevRow, pay_month_key: payKey },
            monthDays,
            Number(payKey.slice(0, 4)) || null,
            Number(payKey.slice(5, 7)) || null
          ),
          pay_month_key: payKey,
          present_days: prevRow.present_days,
        },
        e,
        { pay_month_key: payKey, identityStats }
      );
    }
    const saved = findSavedMonthLine(savedMonthLines, e);
    if (saved && (!saved.pay_month_key || saved.pay_month_key === payKey)) {
      return decorateScopeLine(
        {
          ...saved,
          id: saved.id || `preview_${e.id}`,
          pay_month_key: payKey,
        },
        e,
        {
          alreadyProcessed: true,
          hasCtc: Boolean(e.hasCtc) || Number(saved.salary_rate) > 0,
          pay_month_key: payKey,
          identityStats,
        }
      );
    }
    return decorateScopeLine(
      {
        ...emptyPreviewLineFromEmployee(
          e,
          monthDays,
          Number(payKey.slice(0, 4)) || null,
          Number(payKey.slice(5, 7)) || null
        ),
        pay_month_key: payKey,
        present_days: sameMonth ? prevRow.present_days : null,
      },
      e,
      { pay_month_key: payKey, identityStats }
    );
  });
}

const api = {
  getByKey: (key) =>
    USE_MOCK_SALARY_PROCESSING ? Promise.resolve(mockGetMonthRunByKey(key)) : getMonthRunByKey(key),
  getWithLines: (id) =>
    USE_MOCK_SALARY_PROCESSING
      ? Promise.resolve(mockGetMonthRunWithLines(id))
      : getMonthRunWithLines(id),
  process: (args) =>
    USE_MOCK_SALARY_PROCESSING
      ? Promise.resolve(mockProcessSalaryMonth(args))
      : processSalaryMonth(args),
  processVoucher: (args) => processVoucherForMonth(args),
  publishSlips: (args) =>
    USE_MOCK_SALARY_PROCESSING
      ? Promise.resolve(publishSalarySlipsForMonth(args))
      : publishSalarySlipsForMonth(args),
  save: (id, lines) =>
    USE_MOCK_SALARY_PROCESSING ? mockSaveMonthRunEdits(id, lines) : saveMonthRunEdits(id, lines),
  fetchCandidates: (args) =>
    USE_MOCK_SALARY_PROCESSING
      ? mockFetchSalaryProcessCandidates(args)
      : fetchSalaryProcessCandidates(args),
};

export default function SalaryProcessing() {
  const now = previousPayYearMonth();
  const [year, setYear] = useState(now.year);
  const [month, setMonth] = useState(now.month);
  const [monthDays, setMonthDays] = useState(() => resolveSalaryMonthWorkingDays(now.year, now.month));
  const [tableSearch, setTableSearch] = useState("");
  const [exporting, setExporting] = useState(false);
  const [viewTab, setViewTab] = useState("all");
  const [listView, setListView] = useState("sheet"); // sheet | overview
  const [filterCtc, setFilterCtc] = useState("all"); // all | ready | missing | processed | unprocessed
  const [processMode, setProcessMode] = useState(PROCESS_MODES.BULK);
  const [selectedDepartments, setSelectedDepartments] = useState([]);
  const [holdIds, setHoldIds] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [scopeLines, setScopeLines] = useState([]);
  const [scopeLinesLoading, setScopeLinesLoading] = useState(false);
  const [savedMonthLines, setSavedMonthLines] = useState([]);
  const [sheetRefreshAt, setSheetRefreshAt] = useState(0);
  const [detailLineId, setDetailLineId] = useState(null);
  const [detailDirty, setDetailDirty] = useState(false);
  const [detailSaving, setDetailSaving] = useState(false);
  const [candidates, setCandidates] = useState({
    employees: [],
    departments: [],
    departmentStats: {},
    existingRun: null,
  });
  const [candidatesLoading, setCandidatesLoading] = useState(false);

  const [busy, setBusy] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [existingRun, setExistingRun] = useState(null);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockReason, setUnlockReason] = useState("");
  const [lockBusy, setLockBusy] = useState(false);
  const [bankImportOpen, setBankImportOpen] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [run, setRun] = useState(null);
  const [lines, setLines] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);

  const payMonthValue = monthKey(year, month);
  const [payMonthClosed, setPayMonthClosed] = useState(() => isPayMonthEditLocked(year, month));

  // Freeze P.Days / amounts at last calendar day 23:59 of the selected pay month.
  useEffect(() => {
    const refresh = () => setPayMonthClosed(isPayMonthEditLocked(year, month));
    refresh();
    const cutoff = payMonthEditLockCutoffAt(year, month);
    const now = Date.now();
    let timer = null;
    if (cutoff && cutoff.getTime() > now) {
      const delay = Math.min(cutoff.getTime() - now + 250, 2_147_000_000);
      timer = window.setTimeout(refresh, delay);
    }
    const tick = window.setInterval(refresh, 60_000);
    return () => {
      if (timer != null) window.clearTimeout(timer);
      window.clearInterval(tick);
    };
  }, [year, month]);

  const payMonthLockHint = payMonthClosed ? payMonthEditLockMessage(year, month) : "";

  const loadGenRef = useRef(0);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const liveBlocked = busy || saving || detailDirty || detailSaving || (editorOpen && dirty);
  const liveBlockedRef = useRef(liveBlocked);
  liveBlockedRef.current = liveBlocked;
  const livePendingRef = useRef(false);

  const loadCandidates = useCallback(async () => {
    const gen = ++loadGenRef.current;
    const payKey = monthKey(year, month);
    setCandidatesLoading(true);
    // Drop prior-month roster immediately so CTC KPIs cannot stick on a stale month.
    setCandidates((prev) =>
      prev?.monthKey && prev.monthKey !== payKey
        ? {
            employees: [],
            departments: [],
            departmentStats: {},
            existingRun: null,
            monthKey: payKey,
          }
        : prev
    );
    try {
      const data = await api.fetchCandidates({ year, month });
      if (gen !== loadGenRef.current) return;
      if (data?.monthKey && data.monthKey !== payKey) return;
      setCandidates(data);
      const holds = Array.isArray(data.holdIds)
        ? data.holdIds.map(String)
        : getMonthHoldIds(payKey);
      setHoldIds(holds);
      setSelectedDepartments((prev) =>
        prev.filter((d) =>
          (data.departments || []).some((listed) => departmentInSelection(listed, [d]))
        )
      );
    } catch (err) {
      console.warn("Salary process candidates load failed", err);
      if (gen !== loadGenRef.current) return;
      setCandidates({
        employees: [],
        departments: [],
        departmentStats: {},
        existingRun: null,
        monthKey: payKey,
      });
      setHoldIds(getMonthHoldIds(payKey));
    } finally {
      if (gen === loadGenRef.current) {
        setCandidatesLoading(false);
        setSheetRefreshAt(Date.now());
        setLastSyncedAt(new Date());
      }
    }
  }, [year, month]);

  useEffect(() => {
    loadCandidates();
  }, [loadCandidates]);

  useEffect(() => {
    let cancelled = false;
    const payKey = monthKey(year, month);
    const run = candidates.existingRun;
    const runKey =
      run?.month_key ||
      (run?.pay_year != null && run?.pay_month != null ? monthKey(run.pay_year, run.pay_month) : "");
    if (!run?.id || runKey !== payKey) {
      setSavedMonthLines([]);
      return undefined;
    }
    (async () => {
      try {
        const { lines } = await api.getWithLines(run.id);
        if (!cancelled) {
          setSavedMonthLines(
            (lines || []).map((line) => ({ ...line, pay_month_key: payKey }))
          );
        }
      } catch (err) {
        console.warn("Salary processed lines load failed", err);
        if (!cancelled) setSavedMonthLines([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    year,
    month,
    candidates.existingRun?.id,
    candidates.existingRun?.month_key,
    candidates.existingRun?.pay_year,
    candidates.existingRun?.pay_month,
    sheetRefreshAt,
  ]);

  const handleBankImported = useCallback(
    async ({ rows } = {}) => {
      for (const row of rows || []) {
        if (!row?.employeeMasterId) continue;
        syncScopeDraftBankFromMaster(row.employeeMasterId, {
          account_no: row.accountNo,
          ifsc: row.ifsc,
        });
      }
      await loadCandidates();
    },
    [loadCandidates]
  );

  // Re-read CTC when returning from Employee Master Save CTC
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      loadCandidates();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadCandidates]);

  // Live: reload when Employee Master, CTC, attendance, deductions or the month sheet change.
  // Held back while processing / saving / editing so unsaved edits are not replaced.
  useEffect(() => {
    let timer = null;
    const unsubscribe = subscribeSalaryProcessingRealtime(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (document.visibilityState === "hidden" || liveBlockedRef.current) {
          livePendingRef.current = true;
          return;
        }
        loadCandidates();
      }, 2000);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [loadCandidates]);

  useEffect(() => {
    if (liveBlocked || !livePendingRef.current) return;
    livePendingRef.current = false;
    loadCandidates();
  }, [liveBlocked, loadCandidates]);

  // Sync process mode with list tab (Hold tab → hold workflow)
  useEffect(() => {
    if (viewTab === "held") setProcessMode(PROCESS_MODES.HOLD);
    else setProcessMode(PROCESS_MODES.BULK);
  }, [viewTab]);

  const rosterEmployees = useMemo(() => {
    const payKey = monthKey(year, month);
    if (candidates.monthKey && candidates.monthKey !== payKey) return [];
    return candidates.employees || [];
  }, [candidates.employees, candidates.monthKey, year, month]);

  const rosterKpis = useMemo(() => {
    const rows = rosterEmployees;
    const holdSet = new Set(holdIds.map(String));
    let ctcReady = 0;
    let pending = 0;
    let processed = 0;
    let held = 0;
    for (const e of rows) {
      const onHold = holdSet.has(String(e.id)) || e.onHold;
      if (onHold) held += 1;
      else if (e.alreadyProcessed) processed += 1;
      else if (e.hasCtc) pending += 1;
      if (e.hasCtc) ctcReady += 1;
    }
    return {
      total: rows.length,
      ctcReady,
      ctcMissing: Math.max(0, rows.length - ctcReady),
      pending,
      processed,
      held,
    };
  }, [rosterEmployees, holdIds]);

  /** Shared tab + filter list — All shows every employee name even without CTC. */
  const tabEmployees = useMemo(() => {
    const holdSet = new Set(holdIds.map(String));

    return (rosterEmployees || []).filter((e) => {
      const onHold = holdSet.has(String(e.id)) || Boolean(e.onHold);
      const status = onHold
        ? "held"
        : e.alreadyProcessed
          ? "processed"
          : e.hasCtc
            ? "pending"
            : "ctc_required";

      if (viewTab === "processed" && status !== "processed") return false;
      if (viewTab === "held" && status !== "held") return false;
      if (viewTab === "voucher") {
        const hasVoucher =
          Boolean(e.generate_voucher) ||
          hasGenerateVoucher(e) ||
          hasGenerateVoucher(e._structure) ||
          (Number(e.voucher_full) > 0);
        if (!hasVoucher) return false;
      }

      if (selectedDepartments.length > 0 && !departmentInSelection(e.department, selectedDepartments)) {
        return false;
      }
      // All Employees always lists everyone (with or without CTC).
      // CTC status is an optional extra filter on that tab, after department.
      if (viewTab === "all" && filterCtc === "ready" && !e.hasCtc) return false;
      if (viewTab === "all" && filterCtc === "missing" && e.hasCtc) return false;
      if (viewTab === "all" && filterCtc === "processed" && !e.alreadyProcessed) return false;
      if (viewTab === "all" && filterCtc === "unprocessed" && e.alreadyProcessed) return false;

      return true;
    });
  }, [
    rosterEmployees,
    holdIds,
    viewTab,
    filterCtc,
    selectedDepartments,
  ]);

  const overviewRows = useMemo(() => {
    const holdSet = new Set(holdIds.map(String));
    const needle = tableSearch.trim().toLowerCase();
    const enriched = tabEmployees.map((e) => {
      const onHold = holdSet.has(String(e.id)) || Boolean(e.onHold);
      const processStatus = onHold
        ? "held"
        : e.alreadyProcessed
          ? "processed"
          : e.hasCtc
            ? "pending"
            : "ctc_required";
      return { ...e, onHold, processStatus };
    });
    if (!needle) return enriched;
    return enriched.filter((e) => {
      const hay = [e.employee_code, e.full_name, e.department, e.location, e.designation]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [tabEmployees, holdIds, tableSearch]);

  const overviewTotals = useMemo(() => {
    let totalCtc = 0;
    let totalNet = 0;
    for (const e of overviewRows) {
      if (e.hasCtc) {
        totalCtc += Number(e.ctc_monthly) || 0;
        totalNet += Number(e.take_home_monthly) || 0;
      }
    }
    return { totalCtc, totalNet };
  }, [overviewRows]);

  const processPreview = useMemo(() => {
    const rows = rosterEmployees;
    const holdSet = new Set(holdIds.map(String));
    const selectedSet = new Set(selectedIds.map(String));
    let pool = rows.filter((e) => {
      if (holdSet.has(String(e.id)) || e.onHold) return false;
      return Boolean(e.hasCtc);
    });
    if (selectedDepartments.length > 0) {
      pool = pool.filter((e) => departmentInSelection(e.department, selectedDepartments));
    }
    if (processMode === PROCESS_MODES.HOLD) {
      pool = [];
    }
    if (
      (processMode === PROCESS_MODES.BULK || processMode === PROCESS_MODES.DEPT) &&
      selectedSet.size
    ) {
      pool = pool.filter((e) => selectedSet.has(String(e.id)));
    }
    const toProcess = pool.filter((e) => !e.salaryLocked);
    const skipped = pool.filter((e) => e.salaryLocked);
    const overPresentIds = new Set(
      scopeLines
        .filter((line) => presentDaysExceedWorkingDays(line, monthDays))
        .map((line) => String(line.employee_master_id))
        .filter(Boolean)
    );
    const blockedPresentDays = scopeLines.filter((line) => overPresentIds.has(String(line.employee_master_id)));
    const poolBlocked = blockedPresentDays;
    const inScope = rows.filter((e) => {
      if (processMode === PROCESS_MODES.HOLD) return holdSet.has(String(e.id));
      if (selectedDepartments.length > 0) {
        return departmentInSelection(e.department, selectedDepartments) && !holdSet.has(String(e.id));
      }
      return !holdSet.has(String(e.id));
    });
    const withoutCtc = inScope.filter((e) => !e.hasCtc).length;
    const onHoldCount = rows.filter((e) => holdSet.has(String(e.id))).length;
    return { pool, toProcess, blockedPresentDays, poolBlocked, skipped, inScope, withoutCtc, onHoldCount };
  }, [rosterEmployees, processMode, selectedDepartments, holdIds, selectedIds, scopeLines, monthDays]);
  /** Salary sheet uses the same tab list so All / Processed / Held stay in sync. */
  const scopeEmployees = tabEmployees;

  const visibleScopeLines = useMemo(() => {
    const needle = tableSearch.trim().toLowerCase();
    const base =
      viewTab === "voucher"
        ? (scopeLines || []).filter(
            (line) =>
              hasGenerateVoucher(line) ||
              hasGenerateVoucher(line.computed_json) ||
              hasGenerateVoucher(line.source_snapshot_json) ||
              readVoucherFull(line) > 0
          )
        : scopeLines;
    if (!needle) return base;
    return base.filter((line) => {
      const hay = [
        line.employee_code,
        line.employee_name,
        line.department,
        line.designation,
        line.account_no,
        line.ifsc,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [scopeLines, tableSearch, viewTab]);

  const voucherEligibleCount = useMemo(() => {
    return (rosterEmployees || []).filter(
      (e) =>
        Boolean(e.generate_voucher) ||
        hasGenerateVoucher(e._structure) ||
        Number(e.voucher_full) > 0
    ).length;
  }, [rosterEmployees]);

  const toggleSelectEmployee = useCallback((empId) => {
    const s = String(empId);
    setSelectedIds((prev) =>
      prev.some((id) => String(id) === s) ? prev.filter((id) => String(id) !== s) : [...prev, s]
    );
  }, []);

  const toggleSelectAllVisible = useCallback(
    (selectAll) => {
      const visible =
        viewTab === "voucher"
          ? visibleScopeLines.map((l) => String(l.employee_master_id)).filter(Boolean)
          : listView === "overview"
          ? overviewRows
              .filter((e) => !(e.salaryLocked || e.processStatus === "locked"))
              .map((e) => String(e.id))
              .filter(Boolean)
          : visibleScopeLines
              .filter((l) => !lineIsSalaryLocked(l))
              .map((l) => String(l.employee_master_id))
              .filter(Boolean);
      if (!selectAll) {
        const drop = new Set(visible);
        setSelectedIds((prev) => prev.filter((id) => !drop.has(String(id))));
        return;
      }
      setSelectedIds((prev) => {
        const merged = new Set(prev.map(String));
        visible.forEach((id) => merged.add(id));
        return [...merged];
      });
    },
    [listView, overviewRows, visibleScopeLines, viewTab]
  );

  const doProcessVoucher = useCallback(async () => {
    if (!selectedIds.length) {
      toast.warning("Select at least one employee on the Voucher tab.");
      return;
    }
    setBusy(true);
    try {
      const result = await api.processVoucher({
        year,
        month,
        monthDays,
        employeeIds: selectedIds,
      });
      const count = result.processedCount || 0;
      toast.success(
        `${count} voucher${count === 1 ? "" : "s"} processed for ${monthLabel(year, month)} — amount is on the salary slip (P.Days based).`
      );
      setSelectedIds([]);
      setSheetRefreshAt((n) => n + 1);
      await loadCandidates();
    } catch (err) {
      console.error(err);
      toast.error(err?.message || "Voucher processing failed.");
    } finally {
      setBusy(false);
    }
  }, [selectedIds, year, month, monthDays, loadCandidates]);

  const holdSelectedEmployees = useCallback(() => {
    if (!selectedIds.length) {
      toast.warning("Select at least one employee to put on hold.");
      return;
    }
    const key = monthKey(year, month);
    const next = [...new Set([...holdIds.map(String), ...selectedIds.map(String)])];
    setMonthHoldIds(key, next);
    setHoldIds(next);
    setSelectedIds([]);
    toast.success(`${selectedIds.length} employee(s) moved to Hold`);
    loadCandidates();
  }, [selectedIds, holdIds, year, month, loadCandidates]);

  const releaseSelectedFromHold = useCallback(() => {
    if (!selectedIds.length) {
      toast.warning("Select at least one employee to release from hold.");
      return;
    }
    const key = monthKey(year, month);
    const drop = new Set(selectedIds.map(String));
    const next = holdIds.map(String).filter((id) => !drop.has(id));
    setMonthHoldIds(key, next);
    setHoldIds(next);
    setSelectedIds([]);
    toast.success(`${drop.size} employee(s) released from Hold`);
    loadCandidates();
  }, [selectedIds, holdIds, year, month, loadCandidates]);

  // Clear row selection / search when month / tab / CTC filter changes
  useEffect(() => {
    setSelectedIds([]);
  }, [year, month, viewTab, selectedDepartments, filterCtc]);

  useEffect(() => {
    setTableSearch("");
    setFilterCtc("all");
  }, [year, month, viewTab]);

  useEffect(() => {
    const next = resolveSalaryMonthWorkingDays(year, month);
    setMonthDays((prev) => (Number(prev) === next ? prev : next));
  }, [year, month]);

  useEffect(() => {
    let cancelled = false;
    if (detailLineId) {
      // Keep in-memory edits while the detail page is open
      return undefined;
    }
    if (!scopeEmployees.length) {
      setScopeLines([]);
      setScopeLinesLoading(false);
      return undefined;
    }
    const holdSet = new Set(holdIds.map(String));
    const employeesForSheet = scopeEmployees.map((e) => {
      const onHold = holdSet.has(String(e.id)) || Boolean(e.onHold);
      const processStatus = onHold
        ? "held"
        : e.alreadyProcessed
          ? "processed"
          : e.hasCtc
            ? "pending"
            : "ctc_required";
      return { ...e, onHold, processStatus };
    });
    // Keep existing P.Days for this month so hits do not flash to 0 then refill.
    const payKey = monthKey(year, month);
    setScopeLines((prev) =>
      mergeScopePlaceholders(employeesForSheet, {
        prev,
        savedMonthLines,
        monthDays,
        payKey,
      })
    );
    setScopeLinesLoading(false);
    (async () => {
      try {
        const built = await buildSalaryScopePreviewLines({
          employees: employeesForSheet,
          year,
          month,
          monthDays,
          savedLines: savedMonthLines,
          salaryMap: candidates.salaryMap,
        });
        if (!cancelled) {
          const payKey = monthKey(year, month);
          setScopeLines((prev) =>
            overlayLoadedPresentDays(built, prev, payKey, { monthDays, year, month })
          );
        }
      } catch (err) {
        console.warn("Salary scope preview failed", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [scopeEmployees, holdIds, year, month, monthDays, detailLineId, savedMonthLines, candidates.salaryMap]);

  useEffect(() => {
    if (detailLineId && !scopeLines.some((l) => l.id === detailLineId)) {
      setDetailLineId(null);
      setDetailDirty(false);
    }
  }, [scopeLines, detailLineId]);

  const persistScopeLineEdits = useCallback(
    async (line, { quiet = false } = {}) => {
      if (salaryFiguresHidden() || !line?.employee_master_id) return false;
      if (isPayMonthEditLocked(year, month)) {
        if (!quiet) toast.warning(payMonthEditLockMessage(year, month) || "P.Days are locked for this pay month.");
        return false;
      }
      if (lineIsSalaryLocked(line)) {
        if (!quiet) toast.warning("This salary is locked for the month and cannot be changed.");
        return false;
      }
      const key = monthKey(year, month);
      const recomputed = recomputeLineFromEdits(line, monthDays, { year, month });
      const lineWorking = resolveLineWorkingDays(recomputed, monthDays, year, month);
      if (presentDaysExceedWorkingDays(recomputed, monthDays)) {
        if (!quiet) {
          toast.error(
            `Cannot save. P.Days (${recomputed.present_days}) are greater than working days (${lineWorking}). Correct them first.`
          );
        }
        return false;
      }
      saveScopeLineDraft(key, recomputed.employee_master_id, recomputed);
      setScopeLines((prev) =>
        prev.map((row) =>
          String(row.employee_master_id) === String(recomputed.employee_master_id)
            ? { ...recomputed, id: row.id }
            : row
        )
      );
      try {
        const existing = candidates.existingRun || (await api.getByKey(key));
        if (existing?.id) {
          const bundle = await api.getWithLines(existing.id);
          const sheetLine = (bundle.lines || []).find(
            (l) => String(l.employee_master_id) === String(recomputed.employee_master_id)
          );
          if (sheetLine?.id && !lineIsSalaryLocked(sheetLine)) {
            await api.save(existing.id, [
              {
                ...sheetLine,
                account_no: recomputed.account_no,
                ifsc: recomputed.ifsc,
                confirmation_date: recomputed.confirmation_date,
                present_days: recomputed.present_days,
                pf_basic: recomputed.pf_basic,
                custom_earn_full: recomputed.custom_earn_full,
                pt_amount: recomputed.pt_amount,
                loan: recomputed.loan,
                sal_adv: recomputed.sal_adv,
                unpaid_paid: recomputed.unpaid_paid,
                tds: recomputed.tds,
                custom_ded_full: recomputed.custom_ded_full,
                computed_json: recomputed.computed_json,
              },
            ]);
            if (!quiet) toast.success("P.Days saved to salary sheet.");
            return true;
          }
        }
        if (!quiet) toast.success("P.Days saved. Applied when you process salary.");
        return true;
      } catch (err) {
        console.error("Persist scope line failed", err);
        if (!quiet) toast.error(err?.message || "Could not save P.Days.");
        return false;
      }
    },
    [year, month, monthDays, candidates.existingRun]
  );

  const updateScopeLine = useCallback(
    (id, patch) => {
      if (salaryFiguresHidden()) return;
      if (isPayMonthEditLocked(year, month)) return;
      const key = monthKey(year, month);
      setScopeLines((prev) =>
        prev.map((row) => {
          if (row.id !== id) return row;
          if (lineIsSalaryLocked(row)) return row;
          const next = recomputeLineFromEdits({ ...row, ...patch }, monthDays, {
            keepPt: Object.prototype.hasOwnProperty.call(patch, "pt_amount"),
            year,
            month,
          });
          // Persist P.Days / deduction edits so Process and sheet reload keep them.
          saveScopeLineDraft(key, next.employee_master_id, next);
          return next;
        })
      );
      if (detailLineId && id === detailLineId) {
        setDetailDirty(true);
      }
    },
    [monthDays, detailLineId, year, month]
  );

  const commitScopeLineOnBlur = useCallback(
    (line, patch = {}) => {
      if (!line || lineIsSalaryLocked(line) || salaryFiguresHidden()) return;
      if (isPayMonthEditLocked(year, month)) {
        toast.warning(payMonthEditLockMessage(year, month) || "P.Days are locked for this pay month.");
        return;
      }
      const next = recomputeLineFromEdits({ ...line, ...patch }, monthDays, {
        year,
        month,
      });
      saveScopeLineDraft(monthKey(year, month), next.employee_master_id, next);
      setScopeLines((prev) =>
        prev.map((row) => (row.id === line.id ? { ...next, id: row.id } : row))
      );
      void persistScopeLineEdits(next, { quiet: true });
    },
    [monthDays, year, month, persistScopeLineEdits]
  );

  const detailLine = useMemo(
    () => (detailLineId ? scopeLines.find((l) => l.id === detailLineId) || null : null),
    [detailLineId, scopeLines]
  );

  const openEmployeeDetail = useCallback((line) => {
    if (line?.id) {
      setDetailLineId(line.id);
      setDetailDirty(false);
    }
  }, []);

  const handleOpenScopeEmployee = useCallback((line) => {
    openEmployeeDetail(line);
  }, [openEmployeeDetail]);

  const doPublishProcessedSlips = useCallback(async () => {
    const pool = visibleScopeLines.filter((l) => l.alreadyProcessed);
    const selectedSet = new Set(selectedIds.map(String));
    const hasPersonSelection = selectedSet.size > 0;
    const hasDeptSelection = selectedDepartments.length > 0;
    if (!hasPersonSelection && !hasDeptSelection) {
      toast.warning(
        "Select employees and/or department(s) on Processed, then click Processed to lock only that scope."
      );
      return;
    }
    // Person selection wins; otherwise lock everyone currently visible (dept/search filtered).
    const chosen = hasPersonSelection
      ? pool.filter((l) => selectedSet.has(String(l.employee_master_id)))
      : pool;
    const lockedChosen = chosen.filter((l) => lineIsSalaryLocked(l));
    const toPublish = chosen.filter((l) => !lineIsSalaryLocked(l));
    if (!toPublish.length) {
      toast.warning(
        lockedChosen.length
          ? "These employees are already processed and locked for this month. Their salary will not be updated."
          : "Select employees (or a department), then click Processed to lock salary for this month."
      );
      return;
    }
    const overPresent = toPublish.filter((line) => presentDaysExceedWorkingDays(line, monthDays));
    if (overPresent.length) {
      toast.error(
        `Cannot lock salary. ${overPresent.length} employee${
          overPresent.length === 1 ? "" : "s"
        } have P.Days greater than working days (${monthDays}). Correct the red rows first.`
      );
      return;
    }
    setBusy(true);
    try {
      const result = await api.publishSlips({
        year,
        month,
        employeeIds: toPublish.map((l) => l.employee_master_id),
      });
      const dayLabel = result.processedOn ? formatProcessDay(result.processedOn) : "";
      const skipped = result.skippedLocked || lockedChosen.length;
      let msg = `${result.slipCount || toPublish.length} employee(s) locked for ${monthLabel(year, month)}${
        dayLabel ? ` on ${dayLabel}` : ""
      }.`;
      if (skipped) {
        msg += ` ${skipped} already locked — left unchanged.`;
      }
      toast.success(msg);
      setSelectedIds([]);
      await loadCandidates();
    } catch (err) {
      console.error(err);
      toast.error(err?.message || "Could not lock processed salary.");
    } finally {
      setBusy(false);
    }
  }, [visibleScopeLines, selectedIds, selectedDepartments, year, month, monthDays, loadCandidates]);
  const openOverviewEmployee = useCallback(
    async (emp) => {
      if (!emp?.id) return;
      const existing = scopeLines.find(
        (l) => String(l.employee_master_id) === String(emp.id)
      );
      if (existing?.id) {
        if (viewTab === "processed" || existing.alreadyProcessed) {
          handleOpenScopeEmployee(existing);
          return;
        }
        openEmployeeDetail(existing);
        return;
      }
      setScopeLinesLoading(true);
      try {
        const built = await buildSalaryScopePreviewLines({
          employees: [emp],
          year,
          month,
          monthDays,
        });
        const line = built?.[0];
        if (line) {
          setScopeLines((prev) => {
            if (prev.some((l) => String(l.employee_master_id) === String(emp.id))) return prev;
            return [...prev, line];
          });
          if (viewTab === "processed" || line.alreadyProcessed || emp.alreadyProcessed) {
            handleOpenScopeEmployee(line);
          } else {
            openEmployeeDetail(line);
          }
        }
      } catch (err) {
        console.warn("Open employee salary detail failed", err);
        toast.error("Could not open employee salary detail.");
      } finally {
        setScopeLinesLoading(false);
      }
    },
    [scopeLines, year, month, monthDays, viewTab, openEmployeeDetail, handleOpenScopeEmployee]
  );

  const saveEmployeeDetail = useCallback(
    async (line) => {
      if (salaryFiguresHidden()) return;
      if (!line?.employee_master_id) return;
      if (lineIsSalaryLocked(line)) {
        toast.warning("This salary is locked for the month and cannot be changed.");
        return;
      }
      setDetailSaving(true);
      const lineWorking = resolveLineWorkingDays(line, monthDays, year, month);
      if (presentDaysExceedWorkingDays(line, monthDays)) {
        toast.error(
          `Cannot save. P.Days (${line.present_days}) are greater than working days (${lineWorking}). Correct them first.`
        );
        setDetailSaving(false);
        return;
      }
      try {
        const key = monthKey(year, month);
        const recomputed = recomputeLineFromEdits(line, monthDays, { year, month });
        saveScopeLineDraft(key, recomputed.employee_master_id, recomputed);
        setScopeLines((prev) =>
          prev.map((row) => (row.id === line.id ? { ...recomputed, id: row.id } : row))
        );

        // If already on a processed month sheet, update that line too
        const existing = candidates.existingRun || (await api.getByKey(key));
        if (existing?.id) {
          const bundle = await api.getWithLines(existing.id);
          const sheetLine = (bundle.lines || []).find(
            (l) => String(l.employee_master_id) === String(recomputed.employee_master_id)
          );
          if (sheetLine?.id) {
            await api.save(existing.id, [
              {
                ...sheetLine,
                account_no: recomputed.account_no,
                ifsc: recomputed.ifsc,
                confirmation_date: recomputed.confirmation_date,
                present_days: recomputed.present_days,
                pf_basic: recomputed.pf_basic,
                custom_earn_full: recomputed.custom_earn_full,
                pt_amount: recomputed.pt_amount,
                loan: recomputed.loan,
                sal_adv: recomputed.sal_adv,
                unpaid_paid: recomputed.unpaid_paid,
                tds: recomputed.tds,
                custom_ded_full: recomputed.custom_ded_full,
                computed_json: recomputed.computed_json,
              },
            ]);
            await loadCandidates();
            toast.success("Saved to salary sheet.");
          } else {
            toast.success("Saved. Changes apply when you process salary.");
          }
        } else {
          toast.success("Saved. Changes apply when you process salary.");
        }
        setDetailDirty(false);
      } catch (err) {
        console.error("Salary detail save failed", err);
        toast.error(err?.message || "Could not save employee salary details.");
      } finally {
        setDetailSaving(false);
      }
    },
    [year, month, monthDays, candidates.existingRun, loadCandidates]
  );

  const openRun = useCallback(async (runId) => {
    setBusy(true);
    try {
      const { run: r, lines: ls } = await api.getWithLines(runId);
      if (!r) throw new Error("Salary sheet not found.");
      const working = resolveSalaryMonthWorkingDays(r.pay_year, r.pay_month);
      setRun(r);
      // Always use this pay month’s payable working days (Sundays off; 3rd Sat
      // paid), never a stale stored 25/26/30 — then recompute so amounts match.
      const nextLines = (ls || []).map((line) =>
        recomputeLineFromEdits(
          { ...line, pay_month_key: line.pay_month_key || monthKey(r.pay_year, r.pay_month) },
          working,
          { year: r.pay_year, month: r.pay_month }
        )
      );
      setLines(nextLines);
      setMonthDays(working);
      setDirty(Number(r.month_days) !== working);
      setQ("");
      setEditorOpen(true);
    } catch (err) {
      console.error(err);
      toast.error(err?.message || "Could not open salary sheet.");
    } finally {
      setBusy(false);
    }
  }, []);

  const doProcess = useCallback(
    async ({ forceFullReprocess = false } = {}) => {
      if (processMode === PROCESS_MODES.HOLD) {
        toast.warning(
          "Hold employees are excluded from processing. Release them first, or process from All Employees."
        );
        return;
      }
      const hasPersonSelection = selectedIds.length > 0;
      const hasDeptSelection = selectedDepartments.length > 0;
      // Avoid accidental all-employee runs: require people and/or department(s),
      // unless this is an explicit Full reprocess of the existing month sheet.
      if (!forceFullReprocess && !hasPersonSelection && !hasDeptSelection) {
        toast.warning(
          "Select employees and/or department(s), then Process salary. Only that scope will be processed."
        );
        return;
      }
      setBusy(true);
      const blockedRows = processPreview.blockedPresentDays;
      if (blockedRows.length) {
        toast.error(
          `Cannot process salary. ${blockedRows.length} employee${
            blockedRows.length === 1 ? "" : "s"
          } have P.Days greater than working days (${monthDays}). Correct the red rows first.`
        );
        setBusy(false);
        return;
      }
      try {
        const key = monthKey(year, month);
        const isBulkFull =
          Boolean(forceFullReprocess) &&
          processMode === PROCESS_MODES.BULK &&
          !hasPersonSelection &&
          !hasDeptSelection;
        if (isBulkFull) {
          const existing = await api.getByKey(key);
          if (!existing) {
            forceFullReprocess = false;
          }
        } else if (
          !forceFullReprocess &&
          candidates.existingRun &&
          processPreview.toProcess.length === 0
        ) {
          setExistingRun(candidates.existingRun);
          setConfirmOpen(true);
          setBusy(false);
          return;
        }

        // Process exactly the employees in scope (selected people / department filter).
        const pageIds = (
          isBulkFull && forceFullReprocess ? processPreview.pool : processPreview.toProcess
        )
          .map((e) => e.id)
          .filter((id) => id != null);

        if (!pageIds.length && !isBulkFull) {
          toast.warning(
            hasPersonSelection
              ? "No selected employees left to process for this month."
              : hasDeptSelection
                ? "No employees in the selected department(s) left to process for this month."
                : "No employees on this list to process for this month."
          );
          setBusy(false);
          return;
        }

        const processDay = new Date();
        const processedOn = `${processDay.getFullYear()}-${String(processDay.getMonth() + 1).padStart(2, "0")}-${String(processDay.getDate()).padStart(2, "0")}`;

        // Flush visible sheet edits (P.Days etc.) into drafts before process.
        // After month-end 23:59, P.Days are frozen — do not overwrite drafts.
        const monthClosedNow = isPayMonthEditLocked(year, month);
        for (const line of scopeLines || []) {
          if (!line?.employee_master_id || lineIsSalaryLocked(line) || monthClosedNow) continue;
          saveScopeLineDraft(key, line.employee_master_id, line);
        }

        let mode = PROCESS_MODES.SELECT;
        let employeeIds = pageIds;
        let departments = [];
        if (isBulkFull && forceFullReprocess) {
          mode = PROCESS_MODES.BULK;
          employeeIds = [];
          departments = [];
        } else if (hasPersonSelection) {
          mode = PROCESS_MODES.SELECT;
          employeeIds = pageIds;
          departments = [];
        } else if (hasDeptSelection) {
          mode = PROCESS_MODES.DEPT;
          employeeIds = [];
          departments = selectedDepartments;
        }

        const result = await api.process({
          year,
          month,
          monthDays,
          processMode: mode,
          employeeIds,
          departments,
          forceFullReprocess: Boolean(isBulkFull && forceFullReprocess),
          processedOn,
        });
        const meta = result.processMeta || {};
        const count = meta.processedCount ?? result.run?.employee_count ?? pageIds.length;
        let msg = `${count} employee(s) moved to Processed for ${monthLabel(year, month)}`;
        if (meta.skippedDuplicateCount > 0) {
          msg += ` · skipped ${meta.skippedDuplicateCount} locked`;
        }
        if (result.run?.revision_no) {
          msg += ` (rev ${result.run.revision_no})`;
        }
        msg += ". On Processed, select those employees (or department) and click Processed to lock.";
        toast.success(msg);
        setSelectedIds([]);
        setViewTab("processed");
        await loadCandidates();
        setRun(result.run);
        setLines(result.lines || []);
        setDirty(false);
        setEditorOpen(false);
        setConfirmOpen(false);
        setExistingRun(null);
      } catch (err) {
        console.error(err);
        toast.error(err?.message || "Salary processing failed.");
      } finally {
        setBusy(false);
      }
    },
    [
      year,
      month,
      monthDays,
      processMode,
      selectedDepartments,
      selectedIds,
      candidates.existingRun,
      processPreview.toProcess,
      processPreview.pool,
      loadCandidates,
      processPreview.blockedPresentDays,
      processPreview.poolBlocked,
      scopeLines,
    ]
  );

  const updateLine = useCallback(
    (id, patch) => {
      if (salaryFiguresHidden()) return;
      const py = run?.pay_year ?? year;
      const pm = run?.pay_month ?? month;
      if (isPayMonthEditLocked(py, pm)) return;
      const working = resolveSalaryMonthWorkingDays(py, pm);
      setLines((prev) =>
        prev.map((row) => {
          if (row.id !== id) return row;
          return recomputeLineFromEdits({ ...row, ...patch }, working, {
            keepPt: Object.prototype.hasOwnProperty.call(patch, "pt_amount"),
            year: py,
            month: pm,
          });
        })
      );
      setDirty(true);
    },
    [run?.pay_year, run?.pay_month, year, month]
  );

  const handleSave = useCallback(async () => {
    if (salaryFiguresHidden()) return;
    if (!run?.id) return;
    if (isPayMonthEditLocked(run.pay_year ?? year, run.pay_month ?? month)) {
      toast.warning(
        payMonthEditLockMessage(run.pay_year ?? year, run.pay_month ?? month) ||
          "P.Days are locked for this pay month."
      );
      return;
    }
    setSaving(true);
    const working = resolveSalaryMonthWorkingDays(
      run?.pay_year ?? year,
      run?.pay_month ?? month
    );
    const overPresent = (lines || []).filter((line) => presentDaysExceedWorkingDays(line, working));
    if (overPresent.length) {
      toast.error(
        `Cannot save. ${overPresent.length} employee${
          overPresent.length === 1 ? "" : "s"
        } have P.Days greater than working days (${working}). Correct the red rows first.`
      );
      return;
    }
    try {
      const result = await api.save(run.id, lines);
      setRun(result.run);
      setLines(result.lines || []);
      setDirty(false);
      toast.success(
        `Saved as revision ${result.run.revision_no}. Payslips updated. Employee Master loan / advances / TDS synced from this sheet.`
      );
    } catch (err) {
      console.error(err);
      toast.error(err?.message || "Could not save sheet edits.");
    } finally {
      setSaving(false);
    }
  }, [run?.id, run?.pay_year, run?.pay_month, year, month, lines]);
  const monthLocked = monthRunLocked(candidates.existingRun);
  const canLockMonth = !USE_MOCK_SALARY_PROCESSING && Boolean(candidates.existingRun?.id);
  const monthLockedAt = candidates.existingRun?.locked_at
    ? new Date(candidates.existingRun.locked_at)
    : null;
  const monthLockedOn =
    monthLockedAt && !Number.isNaN(monthLockedAt.getTime())
      ? formatDateDdMmYyyy(
          `${monthLockedAt.getFullYear()}-${String(monthLockedAt.getMonth() + 1).padStart(2, "0")}-${String(monthLockedAt.getDate()).padStart(2, "0")}`
        )
      : "";

  const doLockMonth = useCallback(async () => {
    const runId = candidates.existingRun?.id;
    if (!runId) return;
    setLockBusy(true);
    try {
      await lockMonthRun(runId);
      toast.success(`${monthLabel(year, month)} locked. Reprocess and edits are blocked until unlocked.`);
      await loadCandidates();
    } catch (err) {
      console.error("Salary month lock failed", err);
      toast.error(err?.message || "Could not lock this month.");
    } finally {
      setLockBusy(false);
    }
  }, [candidates.existingRun?.id, year, month, loadCandidates]);

  const doUnlockMonth = useCallback(async () => {
    const runId = candidates.existingRun?.id;
    if (!runId) return;
    setLockBusy(true);
    try {
      await unlockMonthRun(runId, unlockReason);
      toast.success(`${monthLabel(year, month)} unlocked.`);
      setUnlockOpen(false);
      setUnlockReason("");
      await loadCandidates();
    } catch (err) {
      console.error("Salary month unlock failed", err);
      toast.error(err?.message || "Could not unlock this month.");
    } finally {
      setLockBusy(false);
    }
  }, [candidates.existingRun?.id, unlockReason, year, month, loadCandidates]);

  const handleExport = useCallback(async () => {
    if (salaryFiguresHidden()) return;
    if (!run) return;
    try {
      await exportSalaryProcessingWorkbook({ run, lines });
    } catch (err) {
      console.error(err);
      toast.error(err?.message || "Excel export failed.");
    }
  }, [run, lines]);

  const handleTabExport = useCallback(async () => {
    if (salaryFiguresHidden()) return;
    const rows = visibleScopeLines;
    if (!rows.length) {
      toast.warning("No employees on this tab to download.");
      return;
    }
    setExporting(true);
    try {
      const tabMeta = VIEW_TABS.find((t) => t.id === viewTab) || VIEW_TABS[0];
      await exportSalaryProcessingWorkbook(
        {
          run: {
            pay_year: year,
            pay_month: month,
            month_days: monthDays,
            revision_no: candidates.existingRun?.revision_no || 1,
          },
          lines: rows,
        },
        { tabLabel: tabMeta.label, tabId: viewTab }
      );
      toast.success(`Downloaded ${rows.length} employee(s) from ${tabMeta.label}.`);
    } catch (err) {
      console.error(err);
      toast.error(err?.message || "Excel download failed.");
    } finally {
      setExporting(false);
    }
  }, [visibleScopeLines, year, month, monthDays, candidates.existingRun, viewTab]);

  const filteredLines = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return lines;
    return lines.filter((l) => {
      const hay = `${l.employee_code || ""} ${l.employee_name || ""} ${l.designation || ""}`.toLowerCase();
      return hay.includes(needle);
    });
  }, [lines, q]);

  const showPerfIncentive = (lines || []).some((l) => Number(l.perf_incentive_full) > 0);
  const extraTotal = (l, key) =>
    (l.computed_json?.[key] || []).reduce((s, c) => s + (Number(c.earned) || 0), 0);
  const extraTitle = (l, key) =>
    (l.computed_json?.[key] || [])
      .map((c) => (salaryFiguresHidden() ? c.label : `${c.label}: ${c.earned}`))
      .join("\n");
  const showExtraEarn = (lines || []).some((l) => (l.computed_json?.extra_earnings || []).length);
  const showExtraDed = (lines || []).some((l) => (l.computed_json?.extra_deductions || []).length);
  const editorHeaders = [
    "Sr No",
    "Code",
    "Name",
    "Account",
    "IFSC",
    "Desig.",
    "DOJ",
    "Conf.",
    "Gross",
    "P.Days",
    "PF Basic",
    "PF earn",
    "Basic",
    "B.earn",
    "HRA",
    "Special",
    "Conv.",
    "Adv Bonus",
    "Medical",
    ...(showPerfIncentive ? ["Perf. Inc."] : []),
    ...(showExtraEarn ? ["Other earn."] : []),
    "Custom+",
    "Gross W",
    "PF 12%",
    "ESIC",
    "PT",
    "Loan",
    "Sal Adv",
    "U/P",
    "TDS",
    "Custom−",
    ...(showExtraDed ? ["Other ded."] : []),
    "Tot Ded",
    "Net",
    "Bank",
  ];

  if (detailLine) {
    return (
      <EmployeeSalaryDetailPage
        line={detailLine}
        monthLabelText={monthLabel(year, month)}
        monthDays={monthDays}
        payYear={year}
        payMonth={month}
        onBack={() => {
          setDetailLineId(null);
          setDetailDirty(false);
        }}
        onUpdate={updateScopeLine}
        onSave={saveEmployeeDetail}
        dirty={detailDirty}
        saving={detailSaving}
        readOnly={lineEditsLocked(detailLine, payMonthClosed)}
      />
    );
  }

  if (editorOpen && run) {
    return (
      <div className="space-y-2.5 max-w-[1600px] w-full mx-auto">
        <PageTaskHeader
          className="mb-0"
          title={`Salary — ${monthLabel(run.pay_year, run.pay_month)}`}
          subtitle={
            <>
              <span className="font-mono text-[11px] text-slate-600">{getRunSheetNo(run)}</span>
              <span className="mx-1.5 text-slate-300">·</span>
              {run.employee_count} emps ·{" "}
              {resolveSalaryMonthWorkingDays(run.pay_year, run.pay_month)} working days · Net{" "}
              {formatINRPlain(run.total_net)}
            </>
          }
        >
          <StatusChip label={`Rev ${run.revision_no}`} severity="info" />
          {monthRunLocked(run) ? <StatusChip label="Month locked" severity="info" /> : null}
          <button
            type="button"
            className={btnGhost}
            onClick={async () => {
              if (dirty && !(await confirmDialog({ title: "Discard changes", message: "Discard unsaved edits?", confirmLabel: "Discard", cancelLabel: "Keep editing", tone: "danger" }))) return;
              setEditorOpen(false);
              setRun(null);
              setLines([]);
              setDirty(false);
            }}
          >
            Back
          </button>
          <button type="button" className={btnGhost} onClick={handleExport} disabled={salaryFiguresHidden()}>
            <Download className="h-3 w-3 inline mr-1" />
            Export
          </button>
          <button
            type="button"
            disabled={!dirty || saving || monthRunLocked(run) || salaryFiguresHidden()}
            className={btnPrimary}
            onClick={handleSave}
            title={monthRunLocked(run) ? "Month is locked. Unlock it to save changes." : undefined}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </PageTaskHeader>

        <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 rounded border border-slate-200 bg-slate-50/80">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-slate-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className={`${textIn} pl-6 w-44`}
              placeholder="Search code / name"
            />
          </div>
          {dirty ? (
            <span className="text-[11px] text-amber-700">Unsaved — Save bumps revision</span>
          ) : (
            <span className="text-[11px] text-slate-500">{filteredLines.length} rows</span>
          )}
        </div>

        <div className="overflow-auto rounded border border-slate-200 max-h-[calc(100dvh-11rem)]">
          <table className="min-w-[1320px] w-full border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50">
              <tr>
                {editorHeaders.map((h) => (
                  <th
                    key={h}
                    className="px-1.5 py-1.5 text-[9px] font-semibold uppercase tracking-wide text-slate-500 border-b border-slate-200 whitespace-nowrap"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredLines.map((line, idx) => {
                const sheetWorking = resolveSalaryMonthWorkingDays(
                  run?.pay_year ?? year,
                  run?.pay_month ?? month
                );
                const payY = run?.pay_year ?? year;
                const payM = run?.pay_month ?? month;
                const lineWorking = resolveLineWorkingDays(line, sheetWorking, payY, payM);
                const daysOver = presentDaysExceedWorkingDays(line, sheetWorking);
                return (
                <tr
                  key={line.id}
                  title={
                    daysOver
                      ? `P.Days (${line.present_days}) exceed working days (${lineWorking})`
                      : undefined
                  }
                  className={
                    daysOver
                      ? PRESENT_DAYS_OVER_ROW
                      : line.has_master_variance
                        ? "bg-amber-50/70"
                        : "bg-white hover:bg-slate-50/80"
                  }
                >
                  <td className="px-1.5 py-1 text-[11px] tabular-nums border-b border-slate-100">{idx + 1}</td>
                  <td className="px-1.5 py-1 text-[11px] font-mono border-b border-slate-100 max-w-[5.5rem]">
                    <TruncateTip text={line.employee_code} className="font-mono" />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] border-b border-slate-100 max-w-[8.5rem]">
                    <TruncateTip text={line.employee_name} />
                    {line.has_master_variance ? (
                      <span className="ml-1 text-[9px] text-amber-700" title="Differs from salary master">
                        var
                      </span>
                    ) : null}
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      className={`${textIn} w-[7.5rem]`}
                      value={maskedPayInput(line.account_no, "")}
                      title={salaryFiguresHidden() ? undefined : line.account_no || undefined}
                      onChange={(e) => updateLine(line.id, { account_no: e.target.value })}
                    />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      className={`${textIn} w-[5.75rem]`}
                      value={maskedPayInput(line.ifsc, "")}
                      title={salaryFiguresHidden() ? undefined : line.ifsc || undefined}
                      onChange={(e) => updateLine(line.id, { ifsc: e.target.value })}
                    />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] border-b border-slate-100 max-w-[6rem]">
                    <TruncateTip text={line.designation} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] border-b border-slate-100 whitespace-nowrap">
                    {line.date_of_joining ? formatDateDdMmYyyy(line.date_of_joining) : "—"}
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <FormDateInput
                      compact
                      className="h-7 text-[11px]"
                      value={line.confirmation_date ? String(line.confirmation_date).slice(0, 10) : ""}
                      onChange={(e) =>
                        updateLine(line.id, { confirmation_date: e?.target?.value || null })
                      }
                    />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.salary_rate} />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      max={lineWorking}
                      className={numIn}
                      value={line.present_days ?? ""}
                      placeholder="—"
                      title={presentDaysBasisTitle(line, lineWorking)}
                      onChange={(e) => updateLine(line.id, { present_days: e.target.value })}
                    />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.pf_basic, "")}
                      onChange={(e) => updateLine(line.id, { pf_basic: e.target.value })}
                    />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.pf_earned_basic} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.basic_full} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.basic_earned} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.hra_earned} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.special_allowance} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.conveyance_earned} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.stat_bonus_earned} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.medical_earned} />
                  </td>
                  {showPerfIncentive ? (
                    <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                      <Money value={line.perf_incentive_earned} />
                    </td>
                  ) : null}
                  {showExtraEarn ? (
                    <td
                      className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100"
                      title={extraTitle(line, "extra_earnings")}
                    >
                      <Money value={extraTotal(line, "extra_earnings")} />
                    </td>
                  ) : null}
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      title={
                        Array.isArray(line.computed_json?.custom_components)
                          ? line.computed_json.custom_components
                              .filter((c) => c.kind === "earning")
                              .map((c) => `${c.code}: ${c.amount}`)
                              .join(", ") || "Person components (earn)"
                          : "Person components (earn)"
                      }
                      value={maskedPayInput(line.custom_earn_full ?? line.computed_json?.custom_earn_full ?? 0, 0)}
                      onChange={(e) =>
                        updateLine(line.id, {
                          custom_earn_full: e.target.value,
                          computed_json: {
                            ...(line.computed_json || {}),
                            custom_earn_full: e.target.value,
                          },
                        })
                      }
                    />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.gross_wages} strong />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.emp_pf} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.emp_esic} />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.pt_amount, "")}
                      onChange={(e) => updateLine(line.id, { pt_amount: e.target.value })}
                    />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.loan ?? 0, 0)}
                      onChange={(e) => updateLine(line.id, { loan: e.target.value })}
                    />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.sal_adv ?? 0, 0)}
                      onChange={(e) => updateLine(line.id, { sal_adv: e.target.value })}
                    />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      value={unpaidInputValue(line.unpaid_paid)}
                      placeholder="—"
                      onChange={(e) =>
                        updateLine(line.id, {
                          unpaid_paid: e.target.value === "" ? 0 : e.target.value,
                        })
                      }
                    />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      value={maskedPayInput(line.tds ?? 0, 0)}
                      onChange={(e) => updateLine(line.id, { tds: e.target.value })}
                    />
                  </td>
                  <td className="px-0.5 py-0.5 border-b border-slate-100">
                    <input
                      type="number"
                      className={numIn}
                      title={
                        Array.isArray(line.computed_json?.custom_components)
                          ? line.computed_json.custom_components
                              .filter((c) => c.kind === "deduction")
                              .map((c) => `${c.code}: ${c.amount}`)
                              .join(", ") || "Person components (deduct)"
                          : "Person components (deduct)"
                      }
                      value={maskedPayInput(line.custom_ded_full ?? line.computed_json?.custom_ded_full ?? 0, 0)}
                      onChange={(e) =>
                        updateLine(line.id, {
                          custom_ded_full: e.target.value,
                          computed_json: {
                            ...(line.computed_json || {}),
                            custom_ded_full: e.target.value,
                          },
                        })
                      }
                    />
                  </td>
                  {showExtraDed ? (
                    <td
                      className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100"
                      title={extraTitle(line, "extra_deductions")}
                    >
                      <Money value={extraTotal(line, "extra_deductions")} />
                    </td>
                  ) : null}
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.total_ded} />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.net_salary} strong />
                  </td>
                  <td className="px-1.5 py-1 text-[11px] text-right border-b border-slate-100">
                    <Money value={line.bank_amount} strong />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
          {!filteredLines.length ? (
            <p className="text-center text-xs text-slate-500 py-6">No employees match this search.</p>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 max-w-[1600px] w-full mx-auto">
      <PageTaskHeader
        className="mb-0"
        title="Salary Processing"
        subtitle="Build monthly salary sheets from Employee Master. Working days = calendar days in the pay month excluding Sundays (3rd Saturday is paid). Salary = full × P.Days ÷ Working days. Consultants and Dahej use the month’s full calendar days (Nov → 30, Dec → 31) with no Sunday/Saturday lock."
      >
        <button
          type="button"
          className={btnGhost}
          onClick={() => setBankImportOpen(true)}
          title="Import Account / IFSC / UAN / ESIC from Excel into Employee Master"
        >
          <Upload className="w-3.5 h-3.5 inline-block mr-1 -mt-0.5" />
          Import bank details
        </button>
        <button
          type="button"
          className={btnGhost}
          onClick={() => loadCandidates()}
          disabled={candidatesLoading}
          title="Reload employees and CTC from Employee Master"
        >
          <RefreshCw className={`w-3.5 h-3.5 inline-block mr-1 -mt-0.5 ${candidatesLoading ? "animate-spin" : ""}`} />
          Refresh
        </button>
        {lastSyncedAt ? (
          <span
            className="text-[11px] text-slate-500 self-center"
            title="Updates automatically when Employee Master, CTC, attendance or deductions change"
          >
            Live · updated{" "}
            {lastSyncedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
          </span>
        ) : null}
      </PageTaskHeader>

      <CollapsibleHelp label="how this works">
        On All Employees, click Process salary — those staff move to the Processed tab.
        On Voucher, Fixed is the CTC voucher entry; Voucher is that amount by P.Days.
        Process voucher writes only that Voucher figure onto the salary slip (not CTC,
        gross, net, or bank credit). Salary process leaves slip voucher at zero.
        All Employees shows the P.Days voucher column; Processed and Generate Payslip do not.
        On Processed, select employees and click Processed to lock them for this month
        (green rows). Locked staff stay on the day they were processed and cannot be changed.
        On Generate Payslip, create payslips for processed staff, filter by department or
        individual, revise amounts (new revision + history), and preview slips.
        Open a row to view the salary form — locked records are view only.
        Working days are calculated from the selected pay month: calendar days minus Sundays
        only (3rd Saturday is paid), so Nov and Dec differ by month length — not a fixed 25.
        Consultants and Dahej department use the month’s full calendar days (Nov → 30, Dec → 31) —
        they work almost every day, so Sundays and Saturdays are not locked off. Consultants:
        P.Days 15 or more = full monthly salary; below 15 = full × P.Days ÷ calendar days.
        Non-consultant P.Days come from the attendance register; leave blank to pay the full month.
        Consultants enter P.Days. P.Days above the basis block processing until corrected.         For Nov 2026 yellow-box staff, Process salary
        automatically sets P.Days to Days (Manual) and stores LWP = System − Manual on the
        salary line / slip (C-00007 and 8976 are skipped). Attendance register marks are not changed.
        P.Days and amounts freeze at 23:59 on the last calendar day of the selected pay month
        and cannot be changed after that time.
      </CollapsibleHelp>

      <SectionCard
        title="Salary Processing"
        className="[&_.erp-card-header]:min-h-0 [&_.erp-card-header]:py-2.5 [&_.erp-card-body]:p-3"
        right={
          <label
            className="inline-flex flex-wrap items-center gap-2"
            title="Pay month and year for salary process — attendance and working days follow this calendar month"
          >
            <span className="text-[10px] uppercase tracking-wide text-slate-500 font-medium">
              Pay month
            </span>
            <span className="inline-flex items-center gap-1.5 h-8 rounded-lg border border-slate-200 bg-white pl-2 pr-1.5 shadow-sm focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30">
              <CalendarDays className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden />
              <input
                type="month"
                className="h-7 min-w-[9.5rem] border-0 bg-transparent px-0.5 text-[12px] font-semibold text-slate-900 tabular-nums focus:outline-none"
                value={payMonthValue}
                onChange={(e) => {
                  const raw = String(e.target.value || "").slice(0, 7);
                  const match = raw.match(/^(\d{4})-(\d{2})$/);
                  if (!match) return;
                  const nextYear = Number(match[1]);
                  const nextMonth = Number(match[2]);
                  if (!Number.isFinite(nextYear) || nextMonth < 1 || nextMonth > 12) return;
                  setYear(nextYear);
                  setMonth(nextMonth);
                }}
                aria-label="Pay month and year"
              />
            </span>
            <span className="text-[11px] text-slate-600 tabular-nums">
              <span className="font-semibold text-slate-900">{monthLabel(year, month)}</span>
              <span className="text-slate-400 mx-1">·</span>
              {calendarDaysInMonth(year, month)} days · {monthDays} working
            </span>
            {payMonthClosed ? (
              <span title={payMonthLockHint}>
                <StatusChip label="P.Days locked · month-end 23:59" severity="warning" />
              </span>
            ) : null}
          </label>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-slate-600">
            <span>
              <span className="font-semibold text-slate-900 tabular-nums">{rosterKpis.total}</span>{" "}
              Employees
            </span>
            <span className="text-slate-300">·</span>
            <span>
              <span className="font-semibold text-emerald-700 tabular-nums">
                {rosterKpis.ctcReady}
              </span>{" "}
              CTC saved
            </span>
            <span className="text-slate-300">·</span>
            <span>
              <span className="font-semibold text-amber-700 tabular-nums">
                {rosterKpis.ctcMissing}
              </span>{" "}
              CTC missing
            </span>
            <span className="text-slate-300">·</span>
            <span>
              <span className="font-semibold text-slate-700 tabular-nums">
                {rosterKpis.pending}
              </span>{" "}
              Pending processing
            </span>
            <span className="text-slate-300">·</span>
            <span>
              <span className="font-semibold text-slate-800 tabular-nums">
                {rosterKpis.processed}
              </span>{" "}
              Processed
            </span>
            <span className="text-slate-300">·</span>
            <span>
              <span className="font-semibold text-amber-800 tabular-nums">{rosterKpis.held}</span>{" "}
              Held
            </span>
          </div>

          <div role="tablist" aria-label="Process status" className="flex flex-wrap gap-1">
            {VIEW_TABS.map((opt) => {
              const active = viewTab === opt.id;
              const count =
                opt.id === "all"
                  ? rosterKpis.total
                  : opt.id === "processed" || opt.id === "payslips"
                    ? rosterKpis.processed
                    : opt.id === "voucher"
                      ? voucherEligibleCount
                      : rosterKpis.held;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setViewTab(opt.id);
                    if (opt.id === "all") setFilterCtc("all");
                  }}
                  className={`h-8 px-3 text-[11px] font-semibold rounded-md border transition-colors ${
                    active
                      ? "bg-ink-strong text-white border-ink-strong"
                      : "bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:text-slate-900"
                  }`}
                >
                  {opt.label}
                  <span
                    className={`ml-1.5 tabular-nums ${active ? "text-white/70" : "text-slate-400"}`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {viewTab === "payslips" ? (
            <SalaryGeneratePayslips
              year={year}
              month={month}
              monthDays={monthDays}
              onChanged={loadCandidates}
            />
          ) : (
          <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[10px] uppercase tracking-wide text-slate-500 space-y-0.5">
              <span className="block">Department</span>
              <RegisterDepartmentFilter
                options={candidates.departments || []}
                selected={selectedDepartments}
                onChange={setSelectedDepartments}
              />
            </label>
            <label className="text-[10px] uppercase tracking-wide text-slate-500 space-y-0.5">
              <span className="block">CTC status</span>
              <select
                className={`${selectIn} min-w-[9.5rem]`}
                value={filterCtc}
                onChange={(e) => setFilterCtc(e.target.value)}
              >
                <option value="all">All</option>
                <option value="ready">Saved</option>
                <option value="missing">Missing</option>
                <option value="processed">Processed</option>
                <option value="unprocessed">Unprocessed</option>
              </select>
            </label>
            <label className="text-[10px] uppercase tracking-wide text-slate-500 space-y-0.5">
              <span className="block">Working days</span>
              <input
                type="number"
                className={`${selectIn} w-14 bg-slate-50 text-slate-700`}
                value={monthDays}
                readOnly
                title={`${monthLabel(year, month)} has ${calendarDaysInMonth(year, month)} calendar days (not a fixed 25/31). Working days = ${monthDays} after removing Sundays (3rd Saturday paid). Salary = full × P.Days ÷ ${monthDays}. Consultants / Dahej use full calendar days.`}
              />
              <span className="block normal-case tracking-normal text-[10px] text-slate-400 mt-0.5 tabular-nums">
                {calendarDaysInMonth(year, month)} calendar · −Sun · 3rd Sat paid
              </span>
            </label>
            <div className="relative pb-0.5">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-slate-400" />
              <input
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                className={`${textIn} pl-6 w-52`}
                placeholder="Search employee"
                aria-label="Search employees"
              />
            </div>
            <div className="flex items-center gap-1 ml-auto pb-0.5">
              <button
                type="button"
                className={btnGhost}
                onClick={handleTabExport}
                disabled={exporting || candidatesLoading || scopeLinesLoading || !visibleScopeLines.length || salaryFiguresHidden()}
                title={`Download ${VIEW_TABS.find((t) => t.id === viewTab)?.label || "this tab"} as Excel`}
              >
                <Download className="h-3 w-3 inline mr-1 -mt-0.5" />
                {exporting ? "Downloading…" : "Download Excel"}
              </button>
              <button
                type="button"
                className={`h-7 px-2.5 text-[11px] font-medium rounded border ${
                  listView === "sheet"
                    ? "bg-slate-900 text-white border-slate-900"
                    : "bg-white text-slate-600 border-slate-200"
                }`}
                onClick={() => setListView("sheet")}
              >
                Salary sheet
              </button>
              <button
                type="button"
                className={`h-7 px-2.5 text-[11px] font-medium rounded border ${
                  listView === "overview"
                    ? "bg-slate-900 text-white border-slate-900"
                    : "bg-white text-slate-600 border-slate-200"
                }`}
                onClick={() => setListView("overview")}
              >
                Overview
              </button>
            </div>
          </div>

          {viewTab === "voucher" ? (
            <VoucherSheetTable
              lines={visibleScopeLines}
              loading={candidatesLoading || scopeLinesLoading}
              workingDays={monthDays}
              payYear={year}
              payMonth={month}
              emptyHint={
                tableSearch.trim()
                  ? "No voucher employees match this search."
                  : selectedDepartments.length
                    ? "No voucher employees match the current department filter."
                    : "No employees have Generate voucher set on CTC for this month."
              }
              selectedIds={selectedIds}
              onToggleSelect={toggleSelectEmployee}
              onToggleSelectAll={toggleSelectAllVisible}
              onOpenEmployee={handleOpenScopeEmployee}
            />
          ) : listView === "sheet" ? (
            <ScopeSalarySheetTable
              lines={visibleScopeLines}
              loading={candidatesLoading || scopeLinesLoading}
              workingDays={monthDays}
              payYear={year}
              payMonth={month}
              emptyHint={
                viewTab === "held"
                  ? "No employees on hold. Select staff and click Hold selected."
                  : viewTab === "processed"
                    ? "No processed employees for this month yet."
                    : tableSearch.trim()
                      ? "No employees match this search."
                      : selectedDepartments.length || filterCtc !== "all"
                        ? "No employees match the current filters."
                        : "No active employees found."
              }
              onUpdateLine={updateScopeLine}
              onCommitLine={commitScopeLineOnBlur}
              onOpenEmployee={handleOpenScopeEmployee}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelectEmployee}
              onToggleSelectAll={toggleSelectAllVisible}
              readOnly={false}
              payMonthClosed={payMonthClosed}
              showSelect
              showVoucherColumn={viewTab === "all"}
            />
          ) : (
            <OverviewProcessTable
              rows={overviewRows}
              loading={candidatesLoading}
              emptyHint={
                viewTab === "held"
                  ? "No employees on hold. Select staff and click Hold selected."
                  : viewTab === "processed"
                    ? "No processed employees for this month yet."
                    : tableSearch.trim()
                      ? "No employees match this search."
                      : selectedDepartments.length || filterCtc !== "all"
                        ? "No employees match the current filters."
                        : "No active employees found."
              }
              selectedIds={selectedIds}
              onToggleSelect={toggleSelectEmployee}
              onToggleSelectAll={toggleSelectAllVisible}
              onOpenEmployee={openOverviewEmployee}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
            <p className="text-[11px] text-slate-600">
              Showing{" "}
              <span className="font-semibold text-slate-800">
                {listView === "overview" ? overviewRows.length : visibleScopeLines.length}
              </span>{" "}
              employee
              {(listView === "overview" ? overviewRows.length : visibleScopeLines.length) === 1
                ? ""
                : "s"}
              {selectedIds.length ? (
                <>
                  {" "}
                  · <span className="text-amber-800">{selectedIds.length} selected</span>
                </>
              ) : null}
              {listView === "overview" && overviewTotals.totalCtc > 0 ? (
                <>
                  {" "}
                  · Total CTC{" "}
                  <span className="font-semibold text-slate-800">
                    ₹{formatINRPlain(overviewTotals.totalCtc)}
                  </span>
                  {" · "}
                  Net{" "}
                  <span className="font-semibold text-slate-800">
                    ₹{formatINRPlain(overviewTotals.totalNet)}
                  </span>
                </>
              ) : null}
              {processPreview.blockedPresentDays.length &&
              viewTab !== "held" &&
              viewTab !== "processed" &&
              viewTab !== "voucher" ? (
                <>
                  {" "}
                  ·{" "}
                  <span className="font-semibold text-red-700">
                    Processing blocked — {processPreview.blockedPresentDays.length} with P.Days above working days
                  </span>
                </>
              ) : processPreview.toProcess.length &&
                viewTab !== "held" &&
                viewTab !== "processed" &&
                viewTab !== "voucher" ? (
                <>
                  {" "}
                  ·{" "}
                  <span className="font-semibold text-slate-800">
                    {processPreview.toProcess.length}
                  </span>{" "}
                  to process
                </>
              ) : null}
              {candidates.existingRun ? (
                <>
                  {" "}
                  · sheet rev {candidates.existingRun.revision_no}
                </>
              ) : null}
              {monthLocked ? (
                <>
                  {" "}
                  <StatusChip
                    label={monthLockedOn ? `Month locked · ${monthLockedOn}` : "Month locked"}
                    severity="info"
                  />
                </>
              ) : null}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {canLockMonth ? (
                <button
                  type="button"
                  className={btnGhost}
                  disabled={busy || lockBusy || candidatesLoading}
                  onClick={() => {
                    if (monthLocked) {
                      setUnlockReason("");
                      setUnlockOpen(true);
                    } else {
                      doLockMonth();
                    }
                  }}
                  title={
                    monthLocked
                      ? "Unlock this month to allow reprocess and edits"
                      : "Lock this month to block reprocess, edits and delete"
                  }
                >
                  <Lock className="h-3 w-3 inline mr-1" />
                  {lockBusy ? "Saving…" : monthLocked ? "Unlock month" : "Lock month"}
                </button>
              ) : null}
              {viewTab === "held" || processMode === PROCESS_MODES.HOLD ? (
                <button
                  type="button"
                  className={btnGhost}
                  disabled={!selectedIds.length || busy}
                  onClick={() => {
                    releaseSelectedFromHold();
                  }}
                >
                  Release selected
                </button>
              ) : viewTab === "voucher" ? (
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={busy || candidatesLoading || !selectedIds.length || monthLocked}
                  title={
                    monthLocked
                      ? "Month is locked. Unlock it to process vouchers."
                      : !selectedIds.length
                        ? "Select employees with a CTC voucher amount, then Process voucher."
                        : "Write P.Days-based voucher onto the salary slip (does not change gross or net)."
                  }
                  onClick={doProcessVoucher}
                >
                  <RefreshCw className={`h-3 w-3 ${busy ? "animate-spin" : ""}`} />
                  {busy
                    ? "Processing voucher…"
                    : selectedIds.length
                      ? `Process voucher (${selectedIds.length})`
                      : "Process voucher"}
                </button>
              ) : viewTab === "processed" ? (
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={
                    busy ||
                    candidatesLoading ||
                    !visibleScopeLines.length ||
                    (!selectedIds.length && !selectedDepartments.length) ||
                    monthLocked ||
                    visibleScopeLines.some((line) => presentDaysExceedWorkingDays(line, monthDays))
                  }
                  title={
                    visibleScopeLines.some((line) => presentDaysExceedWorkingDays(line, monthDays))
                      ? "Correct red rows where P.Days exceed working days before locking salary."
                      : monthLocked
                        ? "Month is locked. Unlock it to make changes."
                        : !selectedIds.length && !selectedDepartments.length
                          ? "Select employees and/or department(s), then lock only that scope."
                          : undefined
                  }
                  onClick={doPublishProcessedSlips}
                >
                  {busy
                    ? "Locking…"
                    : selectedIds.length
                      ? `Processed (${selectedIds.length})`
                      : selectedDepartments.length
                        ? "Processed (department)"
                        : "Processed"}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className={btnGhost}
                    disabled={!selectedIds.length || busy}
                    onClick={() => {
                      holdSelectedEmployees();
                    }}
                  >
                    Hold selected
                  </button>
                  {processMode === PROCESS_MODES.BULK && candidates.existingRun ? (
                    <button
                      type="button"
                      disabled={busy || monthLocked || processPreview.poolBlocked.length > 0}
                      className={btnGhost}
                      onClick={() => doProcess({ forceFullReprocess: true })}
                      title={
                        processPreview.poolBlocked.length
                          ? `Correct ${processPreview.poolBlocked.length} red row(s) where P.Days exceed working days before reprocessing.`
                          : monthLocked
                            ? "Month is locked. Unlock it to reprocess."
                            : "Rebuild entire month sheet as new revision"
                      }
                    >
                      Full reprocess
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={btnPrimary}
                    disabled={
                      busy ||
                      candidatesLoading ||
                      (!selectedIds.length && !selectedDepartments.length) ||
                      !processPreview.toProcess.length ||
                      processPreview.blockedPresentDays.length > 0 ||
                      monthLocked
                    }
                    title={
                      processPreview.blockedPresentDays.length
                        ? `Correct ${processPreview.blockedPresentDays.length} red row(s) where P.Days exceed working days before processing.`
                        : monthLocked
                          ? "Month is locked. Unlock it to make changes."
                          : !selectedIds.length && !selectedDepartments.length
                            ? "Select employees and/or department(s) first — only that scope is processed."
                            : undefined
                    }
                    onClick={() => doProcess()}
                  >
                    <RefreshCw className={`h-3 w-3 ${busy ? "animate-spin" : ""}`} />
                    {busy
                      ? "Processing…"
                      : selectedIds.length
                        ? `Process selected (${processPreview.toProcess.length})`
                        : selectedDepartments.length
                          ? `Process department (${processPreview.toProcess.length})`
                          : "Process salary"}
                  </button>
                </>
              )}
            </div>
          </div>
          </>
          )}
        </div>
      </SectionCard>

      <Modal
        open={confirmOpen}
        title="Sheet already exists"
        onClose={() => {
          setConfirmOpen(false);
          setExistingRun(null);
        }}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                setConfirmOpen(false);
                if (existingRun?.id) openRun(existingRun.id);
              }}
            >
              Open existing
            </button>
            <button
              type="button"
              className={btnPrimary}
              disabled={monthLocked}
              title={monthLocked ? "Month is locked. Unlock it to reprocess." : undefined}
              onClick={() => doProcess({ forceFullReprocess: true })}
            >
              Full reprocess (new revision)
            </button>
          </div>
        }
      >
        <p className="text-sm text-slate-700">
          All eligible employees are already on the sheet for{" "}
          <span className="font-medium">
            {existingRun
              ? monthLabel(existingRun.pay_year, existingRun.pay_month)
              : monthLabel(year, month)}
          </span>
          {existingRun ? ` (rev ${existingRun.revision_no})` : ""}. Open the sheet, process by
          department for remaining staff, or run a full reprocess from All Employees.
        </p>
      </Modal>

      <Modal
        open={unlockOpen}
        title={`Unlock ${monthLabel(year, month)}`}
        onClose={() => {
          if (lockBusy) return;
          setUnlockOpen(false);
          setUnlockReason("");
        }}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={btnGhost}
              disabled={lockBusy}
              onClick={() => {
                setUnlockOpen(false);
                setUnlockReason("");
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className={btnPrimary}
              disabled={lockBusy || unlockReason.trim().length < UNLOCK_REASON_MIN_LENGTH}
              onClick={doUnlockMonth}
            >
              {lockBusy ? "Unlocking…" : "Unlock"}
            </button>
          </div>
        }
      >
        <p className="text-sm text-slate-700 mb-2">
          Unlocking allows reprocess and edits for this month again. Your name, the time and the
          reason are recorded.
        </p>
        <label className="block text-[11px] font-medium text-slate-700 mb-1" htmlFor="salary-unlock-reason">
          Reason for unlocking (required)
        </label>
        <textarea
          id="salary-unlock-reason"
          rows={3}
          className="w-full px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-accent/30 focus:border-accent"
          value={unlockReason}
          onChange={(e) => setUnlockReason(e.target.value)}
          placeholder="e.g. Attendance correction approved by HR"
        />
      </Modal>

      <SalaryBankImportModal
        open={bankImportOpen}
        employees={candidates.employees || []}
        onClose={() => setBankImportOpen(false)}
        onImported={handleBankImported}
      />
    </div>
  );
}
