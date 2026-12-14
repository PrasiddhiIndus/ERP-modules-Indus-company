import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CalendarDays, Download, Eye, RefreshCw, Search } from "lucide-react";
import { KpiTile, Modal, PageTaskHeader, SectionCard } from "../../../components/erpUi";
import { supabase } from "../../../lib/supabase";
import { formatINRPlain } from "./salaryData";
import {
  buildSalaryProcessReport,
  monthLabel,
} from "./salaryMonthProcessing";
import {
  buildPayslipFromLine,
  getPayslipById,
  payslipId,
} from "../../../lib/salaryPayslips";
import { exportSalaryReportWorkbook } from "../../../lib/salaryProcessingExcel";
import PayslipPreviewModal from "../../admin/employeeMaster/PayslipPreviewModal";
import { toast } from "../../../lib/toast";
import {
  formatEsicForPayslip,
  formatUanForPayslip,
  resolveStatutoryIdsForEmployee,
} from "../../../lib/employeeStatutoryIds";
import { maskAccountText } from "./salaryPrivacy";
import {
  fetchAllLoansForReport,
  fetchAllSalaryAdvancesForReport,
} from "../../admin/employeeMaster/deductions/deductionsDb";

const btnGhost =
  "h-7 px-2.5 text-[11px] font-medium rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1";

const MONTH_OPTIONS = [
  { value: 1, label: "Jan", full: "January" },
  { value: 2, label: "Feb", full: "February" },
  { value: 3, label: "Mar", full: "March" },
  { value: 4, label: "Apr", full: "April" },
  { value: 5, label: "May", full: "May" },
  { value: 6, label: "Jun", full: "June" },
  { value: 7, label: "Jul", full: "July" },
  { value: 8, label: "Aug", full: "August" },
  { value: 9, label: "Sep", full: "September" },
  { value: 10, label: "Oct", full: "October" },
  { value: 11, label: "Nov", full: "November" },
  { value: 12, label: "Dec", full: "December" },
];

function PeriodPicker({ month, year, years, onMonth, onYear }) {
  return (
    <div className="flex items-center gap-2 h-9 pl-2.5 pr-1.5 rounded-lg border border-border bg-surface shrink-0">
      <CalendarDays className="h-3.5 w-3.5 text-ink-muted shrink-0" />
      <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted whitespace-nowrap">
        Process month
      </span>
      <select
        className="h-7 min-w-[7.75rem] px-1.5 text-[12px] font-medium rounded-md border border-border bg-surface text-ink"
        value={month}
        onChange={(e) => onMonth(Number(e.target.value) || month)}
        aria-label="Process month"
      >
        {MONTH_OPTIONS.map((item) => (
          <option key={item.value} value={item.value}>
            {item.full}
          </option>
        ))}
      </select>
      <select
        className="h-7 w-[4.75rem] px-1.5 text-[12px] font-medium rounded-md border border-border bg-surface text-ink"
        value={year}
        onChange={(e) => onYear(Number(e.target.value) || year)}
        aria-label="Process year"
      >
        {(years || []).map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </select>
    </div>
  );
}

function previousPayYearMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function Money({ value, strong = false }) {
  if (value == null || value === "") {
    return <span className="text-slate-300">—</span>;
  }
  return (
    <span className={`tabular-nums ${strong ? "font-semibold text-slate-900" : "text-slate-700"}`}>
      {formatINRPlain(value)}
    </span>
  );
}

function rupees(value) {
  if (value == null || value === "") return "—";
  return `₹${formatINRPlain(value)}`;
}

const REPORT_TABS = [
  { id: "employees", label: "All Employees" },
  { id: "loan", label: "Loan" },
  { id: "saladv", label: "Sal Adv" },
];

const STATUS_FILTERS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "hold", label: "On hold" },
  { id: "closed", label: "Closed" },
];

function monthText(ym) {
  const raw = String(ym || "").slice(0, 7);
  const m = /^(\d{4})-(\d{2})$/.exec(raw);
  if (!m) return raw || "—";
  const label = MONTH_OPTIONS[Number(m[2]) - 1]?.label || m[2];
  return `${label} ${m[1]}`;
}

function dayText(value) {
  const raw = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw || "—";
  return new Date(`${raw}T12:00:00`).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function addMonth(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || "").slice(0, 7));
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]), 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function processDayFromLine(line, slip) {
  const cj = line?.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  return String(
    slip?.processed_on || cj.processed_on || snap.processed_on || cj.slip_generated_on || snap.slip_generated_on || ""
  ).slice(0, 10);
}

async function fetchProcessedMonthsForEmployee(employeeMasterId) {
  if (employeeMasterId == null || employeeMasterId === "") return new Map();
  const [{ data: slips }, { data: lines }] = await Promise.all([
    supabase
      .from("admin_salary_payslips")
      .select("month_key, processed_on, slip_json")
      .eq("employee_master_id", employeeMasterId),
    supabase
      .from("admin_salary_month_lines")
      .select("run_id, loan, sal_adv, computed_json, source_snapshot_json")
      .eq("employee_master_id", employeeMasterId),
  ]);
  const runIds = [...new Set((lines || []).map((line) => line.run_id).filter(Boolean))];
  const { data: runs } = runIds.length
    ? await supabase.from("admin_salary_month_runs").select("id, month_key, status").in("id", runIds)
    : { data: [] };
  const runById = new Map((runs || []).map((run) => [String(run.id), run]));
  const slipByMonth = new Map(
    (slips || []).map((slip) => [String(slip.month_key || "").slice(0, 7), slip])
  );
  const byMonth = new Map();
  for (const line of lines || []) {
    const run = runById.get(String(line.run_id));
    const mk = String(run?.month_key || "").slice(0, 7);
    if (!mk) continue;
    const slip = slipByMonth.get(mk);
    byMonth.set(mk, {
      month_key: mk,
      processed: true,
      processed_on: processDayFromLine(line, slip),
      loan: Number(line.loan) || 0,
      sal_adv: Number(line.sal_adv) || 0,
      has_slip: Boolean(slip),
    });
  }
  for (const slip of slips || []) {
    const mk = String(slip.month_key || "").slice(0, 7);
    if (!mk || byMonth.has(mk)) continue;
    byMonth.set(mk, {
      month_key: mk,
      processed: true,
      processed_on: String(slip.processed_on || "").slice(0, 10),
      loan: Number(slip.slip_json?.loan) || 0,
      sal_adv: Number(slip.slip_json?.sal_adv) || 0,
      has_slip: true,
    });
  }
  return byMonth;
}

function buildCutHistory(record, processedMonths, kind) {
  const isLoan = kind === "loan";
  const principal = Number(isLoan ? record.principal : record.amount) || 0;
  const monthly = Number(isLoan ? record.installment_amount : record.recovery_amount) || 0;
  const recoveries = [...(record.recoveries || [])].sort((a, b) =>
    String(a.month || a.month_key || "").localeCompare(String(b.month || b.month_key || ""))
  );
  const seen = new Set();
  const cuts = [];
  for (const rec of recoveries) {
    const mk = String(rec.month || rec.month_key || "").slice(0, 7);
    if (!mk) continue;
    seen.add(mk);
    const processed = processedMonths.get(mk);
    cuts.push({
      id: rec.id,
      month: mk,
      amount: Number(rec.amount) || 0,
      process_day: processed?.processed_on || rec.recovery_date || String(rec.at || "").slice(0, 10),
      source: rec.source,
      processed: Boolean(processed?.processed),
      has_slip: Boolean(processed?.has_slip),
      sheet_amount: processed ? Number(isLoan ? processed.loan : processed.sal_adv) || 0 : null,
    });
  }
  for (const processed of processedMonths.values()) {
    const mk = processed.month_key;
    if (seen.has(mk)) continue;
    const sheetAmount = Number(isLoan ? processed.loan : processed.sal_adv) || 0;
    if (!(sheetAmount > 0)) continue;
    const start = String(record.start_month || "").slice(0, 7);
    const end = String(record.end_month || "").slice(0, 7);
    if (start && mk < start) continue;
    if (end && mk > end) continue;
    cuts.push({
      id: `sheet_${mk}`,
      month: mk,
      amount: sheetAmount,
      process_day: processed.processed_on,
      source: "salary_sheet",
      processed: true,
      has_slip: Boolean(processed.has_slip),
      sheet_amount: sheetAmount,
    });
  }
  cuts.sort((a, b) => String(a.month).localeCompare(String(b.month)));
  let remaining = principal;
  const rows = cuts.map((cut) => {
    const before = remaining;
    remaining = Math.max(0, Math.round((remaining - cut.amount) * 100) / 100);
    return { ...cut, before, remaining };
  });
  const lastMonth = rows.length ? rows[rows.length - 1].month : String(record.start_month || "").slice(0, 7);
  const nextMonth = rows.length ? addMonth(lastMonth) : lastMonth;
  const active = record.status === "active" || record.status === "open";
  const ledgerLeft = Number(record.balance_outstanding);
  const left = Number.isFinite(ledgerLeft) ? Math.max(0, ledgerLeft) : remaining;
  const nextCut = active && left > 0 ? Math.min(monthly || left, left) : 0;
  return {
    rows,
    remaining: left,
    nextMonth,
    nextCut,
    nextRemaining: Math.max(0, Math.round((left - nextCut) * 100) / 100),
  };
}

function statusLabel(status) {
  const s = String(status || "").toLowerCase();
  if (s === "hold") return "On hold";
  if (s === "closed") return "Closed";
  if (s === "open" || s === "active") return "Active";
  return status || "—";
}

function statusClass(status) {
  const s = String(status || "").toLowerCase();
  if (s === "closed") return "bg-slate-100 text-slate-600";
  if (s === "hold") return "bg-amber-50 text-amber-800";
  return "bg-emerald-50 text-emerald-800";
}

function cutSource(source) {
  if (source === "salary_sheet") return "Salary";
  if (source === "manual") return "Manual";
  return source ? String(source) : "—";
}

function recoveredTotal(rows) {
  return (rows || []).reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
}

function cutForMonth(row, monthKey) {
  const mk = String(monthKey || "").slice(0, 7);
  return (row?.recoveries || [])
    .filter((item) => String(item.month || item.month_key || "").slice(0, 7) === mk)
    .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
}

function matchesPerson(row, needle) {
  if (!needle) return true;
  const hay = [row.employee_code, row.employee_name, row.department, row.designation, row.remarks]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(needle);
}

function sortDeductionRows(rows) {
  const rank = (status) => {
    const s = String(status || "").toLowerCase();
    if (s === "active" || s === "open") return 0;
    if (s === "hold") return 1;
    return 2;
  };
  return [...rows].sort((a, b) => {
    const byStatus = rank(a.status) - rank(b.status);
    if (byStatus) return byStatus;
    return String(a.employee_name || "").localeCompare(String(b.employee_name || ""));
  });
}

function IdNo({ value, kind = "plain" }) {
  const raw =
    kind === "esic"
      ? formatEsicForPayslip(value)
      : kind === "uan"
        ? formatUanForPayslip(value, "—")
        : value;
  const masked = maskAccountText(raw, "—");
  const shown = masked != null ? masked : raw || "—";
  return <span className="font-mono whitespace-nowrap">{shown}</span>;
}

function DeductionReportPanel({
  kind,
  rows,
  kpis,
  loading,
  error,
  search,
  onSearch,
  statusFilter,
  onStatusFilter,
  selected,
  onSelect,
  month,
  year,
  years,
  onMonth,
  onYear,
  monthKey,
}) {
  const isLoan = kind === "loan";
  const title = isLoan ? "Loan" : "Salary advance";
  const amountLabel = isLoan ? "Loan given" : "Advance given";
  const monthlyLabel = isLoan ? "Monthly cut" : "Monthly recovery";
  const [historyLoading, setHistoryLoading] = useState(false);
  const [processedMonths, setProcessedMonths] = useState(() => new Map());

  useEffect(() => {
    if (!selected?.employee_master_id) {
      setProcessedMonths(new Map());
      return undefined;
    }
    let cancelled = false;
    setHistoryLoading(true);
    fetchProcessedMonthsForEmployee(selected.employee_master_id)
      .then((map) => {
        if (!cancelled) setProcessedMonths(map);
      })
      .catch((err) => {
        console.warn("Salary report history months failed", err);
        if (!cancelled) setProcessedMonths(new Map());
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const history = useMemo(
    () => (selected ? buildCutHistory(selected, processedMonths, kind) : null),
    [selected, processedMonths, kind]
  );
  const principal = selected ? Number(isLoan ? selected.principal : selected.amount) || 0 : 0;
  const monthly = selected
    ? Number(isLoan ? selected.installment_amount : selected.recovery_amount) || 0
    : 0;

  return (
    <>
    <SectionCard
      title={title}
      className="[&_.erp-card-header]:min-h-0 [&_.erp-card-header]:py-3 [&_.erp-card-body]:p-4"
    >
      <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiTile label="Processed" value={String(kpis.total)} sub={`Cut in ${monthText(monthKey)}`} />
        <KpiTile label="Amount cut" value={rupees(kpis.cut || 0)} sub={monthText(monthKey)} />
        <KpiTile label="Active" value={String(kpis.active)} sub="Still being recovered" />
        <KpiTile label="Balance left" value={rupees(kpis.balance)} sub="Still to recover" />
      </div>

      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between rounded-lg border border-border px-3 py-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="relative shrink-0">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
            <input
              value={search}
              onChange={(e) => onSearch(e.target.value)}
              className="h-9 w-64 pl-8 pr-3 text-[12px] border border-border rounded-lg bg-surface text-ink focus:outline-none focus:ring-1 focus:ring-accent/30"
              placeholder={isLoan ? "Search loan employees…" : "Search advance employees…"}
              aria-label={isLoan ? "Search loan employees" : "Search advance employees"}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onStatusFilter(item.id)}
                className={`h-9 px-3.5 text-[12px] font-medium whitespace-nowrap rounded-lg border ${
                  statusFilter === item.id
                    ? "border-ink-strong bg-ink-strong text-surface"
                    : "border-border bg-surface text-ink-muted hover:bg-surface-sunken"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="text-[12px] text-ink-muted">
            {loading ? "Loading…" : `${rows.length} in ${monthText(monthKey)}`}
          </span>
        </div>
        <PeriodPicker month={month} year={year} years={years} onMonth={onMonth} onYear={onYear} />
      </div>

      {error ? (
        <p className="text-xs text-red-600 rounded border border-red-100 bg-red-50 px-2.5 py-1.5">
          {error}
        </p>
      ) : null}

      <p className="text-[12px] text-ink-muted leading-5">
        Showing {isLoan ? "loans" : "salary advances"} cut in {monthText(monthKey)}. Click a person to see that month’s process day, amount cut, balance left, and the full history.
      </p>

      {loading ? (
        <p className="text-xs text-slate-500 py-6 text-center">Loading {title.toLowerCase()} history…</p>
      ) : !rows.length ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center">
          <p className="text-sm font-medium text-slate-700">
            {isLoan
              ? `No loan was cut in ${monthText(monthKey)}`
              : `No salary advance was recovered in ${monthText(monthKey)}`}
          </p>
        </div>
      ) : (
        <div className="rounded border border-slate-200 overflow-hidden bg-white">
          <div className="overflow-x-auto">
            <table className="min-w-full text-[11px]">
              <thead className="bg-slate-50 text-slate-500">
                <tr className="border-b border-slate-200">
                  <th className="px-2 py-1.5 text-left font-semibold">Code</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Name</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Start</th>
                  <th className="px-2 py-1.5 text-left font-semibold">End</th>
                  <th className="px-2 py-1.5 text-right font-semibold">{amountLabel}</th>
                  <th className="px-2 py-1.5 text-right font-semibold">{monthlyLabel}</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Cut in {monthText(monthKey)}</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Recovered</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Balance</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const recovered = recoveredTotal(row.recoveries);
                  const monthCut = cutForMonth(row, monthKey);
                  const rowPrincipal = isLoan ? row.principal : row.amount;
                  const rowMonthly = isLoan ? row.installment_amount : row.recovery_amount;
                  return (
                    <tr
                      key={row.id}
                      className="border-b border-slate-100 hover:bg-slate-50 cursor-pointer"
                      onClick={() => onSelect(row)}
                    >
                      <td className="px-2.5 py-2 font-medium text-slate-800">{row.employee_code || "—"}</td>
                      <td className="px-2.5 py-2 text-slate-800">
                        <div className="font-medium">{row.employee_name || "—"}</div>
                        <div className="text-[10px] text-slate-500">
                          {[row.department, row.designation].filter(Boolean).join(" · ")}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap">{monthText(row.start_month)}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap">{monthText(row.end_month)}</td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={rowPrincipal} />
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={rowMonthly} />
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={monthCut} strong />
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={recovered} />
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={row.balance_outstanding} strong />
                      </td>
                      <td className="px-2.5 py-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${statusClass(row.status)}`}
                        >
                          {statusLabel(row.status)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </div>
    </SectionCard>

    <Modal
      open={Boolean(selected)}
      title={
        selected
          ? `${selected.employee_name || "Employee"} · ${isLoan ? "Loan history" : "Salary advance history"}`
          : isLoan
            ? "Loan history"
            : "Salary advance history"
      }
      onClose={() => onSelect(null)}
      widthClass="max-w-3xl"
    >
      {selected && history ? (
        <div className="space-y-3 text-[12px]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-slate-900">{selected.employee_name || "—"}</p>
              <p className="text-[11px] text-slate-500">
                {[selected.employee_code, selected.department, selected.designation]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${statusClass(selected.status)}`}>
              {statusLabel(selected.status)}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
              <p className="text-[10px] uppercase tracking-wide text-slate-500">{amountLabel}</p>
              <p className="mt-0.5 font-semibold tabular-nums text-slate-900">{rupees(principal)}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
              <p className="text-[10px] uppercase tracking-wide text-slate-500">{monthlyLabel}</p>
              <p className="mt-0.5 font-semibold tabular-nums text-slate-900">{rupees(monthly)}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
              <p className="text-[10px] uppercase tracking-wide text-slate-500">Recovered</p>
              <p className="mt-0.5 font-semibold tabular-nums text-slate-900">
                {rupees(Math.max(0, principal - history.remaining))}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
              <p className="text-[10px] uppercase tracking-wide text-slate-500">Balance left</p>
              <p className="mt-0.5 font-semibold tabular-nums text-slate-900">{rupees(history.remaining)}</p>
            </div>
          </div>

          <p className="text-[11px] text-slate-600">
            Period {monthText(selected.start_month)} to {monthText(selected.end_month)}
            {selected.entry_date ? ` · entered ${dayText(selected.entry_date)}` : ""}
            {selected.closed_at ? ` · closed ${dayText(selected.closed_at)}` : ""}
            {selected.remarks ? ` · ${selected.remarks}` : ""}
          </p>

          {(() => {
            const monthRow = history.rows.find((item) => item.month === monthKey);
            return (
              <div className="rounded-lg border border-border bg-surface-sunken px-3 py-2.5">
                <p className="text-[11px] font-semibold text-ink-strong">
                  {monthText(monthKey)} salary process
                </p>
                {monthRow ? (
                  <p className="mt-1 text-[11px] text-ink-muted">
                    Processed on {dayText(monthRow.process_day)}. Balance before {rupees(monthRow.before)}.
                    Cut {rupees(monthRow.amount)}. Balance left {rupees(monthRow.remaining)}.
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-ink-muted">
                    {historyLoading
                      ? "Loading this month’s process…"
                      : `No ${isLoan ? "loan" : "salary advance"} cut was recorded for ${monthText(monthKey)}.`}
                  </p>
                )}
              </div>
            );
          })()}

          {historyLoading ? (
            <p className="text-[11px] text-ink-muted">Loading processed months…</p>
          ) : null}

          {history.rows.length ? (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full text-[11px]">
                <thead className="bg-slate-50 text-slate-500">
                  <tr className="border-b border-slate-200">
                    <th className="px-2.5 py-2 text-left font-semibold">Month</th>
                    <th className="px-2.5 py-2 text-left font-semibold">Process day</th>
                    <th className="px-2.5 py-2 text-right font-semibold">Balance before</th>
                    <th className="px-2.5 py-2 text-right font-semibold">Amount cut</th>
                    <th className="px-2.5 py-2 text-right font-semibold">Balance left</th>
                    <th className="px-2.5 py-2 text-left font-semibold">Salary</th>
                  </tr>
                </thead>
                <tbody>
                  {history.rows.map((item) => (
                    <tr
                      key={item.id}
                      className={`border-b border-border ${item.month === monthKey ? "bg-surface-sunken" : ""}`}
                    >
                      <td className="px-2.5 py-2 font-medium text-slate-800">{monthText(item.month)}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap">{dayText(item.process_day)}</td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={item.before} />
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={item.amount} strong />
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={item.remaining} strong />
                      </td>
                      <td className="px-2.5 py-2 text-slate-600">
                        {item.processed
                          ? item.has_slip
                            ? "Processed · slip ready"
                            : "Processed"
                          : cutSource(item.source)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-4 text-center text-[11px] text-slate-500">
              No month has been cut yet. The full {isLoan ? "loan" : "advance"} is still pending.
            </p>
          )}

          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-[11px] text-slate-700">
            {history.remaining <= 0 || selected.status === "closed" ? (
              <p>
                Closed for recovery. {rupees(principal)} was given and the balance left is {rupees(0)}.
              </p>
            ) : history.nextCut > 0 ? (
              <p>
                Next cut in {monthText(history.nextMonth)}: {rupees(history.nextCut)} from the balance left of{" "}
                {rupees(history.remaining)}. After that cut, {rupees(history.nextRemaining)} will remain.
              </p>
            ) : (
              <p>
                Balance left is {rupees(history.remaining)}. This {isLoan ? "loan" : "advance"} is not set to cut on the next salary.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
    </>
  );
}

/**
 * Salary process report — who was processed for a month, grouped by process day.
 * Top-level Salary Admin module (separate from Process month).
 */
export default function SalaryProcessReport() {
  const fallback = useMemo(() => previousPayYearMonth(), []);
  const [searchParams] = useSearchParams();
  const [year, setYear] = useState(() => {
    const y = Number(searchParams.get("year"));
    return Number.isFinite(y) && y > 2000 ? y : fallback.year;
  });
  const [month, setMonth] = useState(() => {
    const m = Number(searchParams.get("month"));
    return m >= 1 && m <= 12 ? m : fallback.month;
  });
  const [search, setSearch] = useState("");
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [tab, setTab] = useState("employees");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loans, setLoans] = useState([]);
  const [advances, setAdvances] = useState([]);
  const [deductionLoading, setDeductionLoading] = useState(false);
  const [deductionError, setDeductionError] = useState("");
  const [selectedDeduction, setSelectedDeduction] = useState(null);

  const years = useMemo(() => {
    const y = fallback.year;
    return [y + 1, y, y - 1, y - 2, y - 3];
  }, [fallback.year]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await buildSalaryProcessReport({ year, month });
      setReport(data);
    } catch (err) {
      console.warn("Salary process report failed", err);
      setReport(null);
      setError(err?.message || "Could not load process report.");
    } finally {
      setLoading(false);
    }
  }, [year, month]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const loadDeductions = useCallback(async () => {
    setDeductionLoading(true);
    setDeductionError("");
    try {
      const [loanRows, advanceRows] = await Promise.all([
        fetchAllLoansForReport(),
        fetchAllSalaryAdvancesForReport(),
      ]);
      setLoans(loanRows);
      setAdvances(advanceRows);
    } catch (err) {
      console.warn("Salary deduction report failed", err);
      setLoans([]);
      setAdvances([]);
      setDeductionError(err?.message || "Could not load loan and salary advance history.");
    } finally {
      setDeductionLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "employees") return;
    loadDeductions();
  }, [tab, loadDeductions]);

  const reportRows = useMemo(() => {
    const groups = report?.groups || [];
    const needle = search.trim().toLowerCase();
    const out = [];
    for (const g of groups) {
      const employees = (g.employees || []).filter((e) => {
        if (!needle) return true;
        const hay = [
          e.employee_code,
          e.employee_name,
          e.designation,
          e.department,
          e.uan_no,
          e.esic_no,
          e.pan_card_no,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(needle);
      });
      if (!employees.length) continue;
      const total_gross = employees.reduce((s, e) => s + (Number(e.gross_wages) || 0), 0);
      const total_net = employees.reduce((s, e) => s + (Number(e.net_salary) || 0), 0);
      out.push({
        ...g,
        employees,
        employee_count: employees.length,
        total_gross,
        total_net,
      });
    }
    return out;
  }, [report, search]);

  const openSlip = useCallback(
    (emp) => {
      if (!emp) return;
      const key = report?.month_key;
      const slip =
        (emp.line?.computed_json && emp.line.computed_json.payslip) ||
        (emp.payslip_id && getPayslipById(emp.payslip_id)) ||
        (key ? getPayslipById(payslipId(key, emp.employee_master_id)) : null) ||
        (report?.run && emp.line ? buildPayslipFromLine(report.run, emp.line) : null);
      if (!slip) {
        toast.warning("Salary slip is not ready for this employee yet.");
        return;
      }
      const statutory = resolveStatutoryIdsForEmployee({
        employeeCode: emp.employee_code || slip.employee_code || "",
        uan_no: emp.uan_no || slip.uan_no || slip.uan_number || "",
        esic_no: emp.esic_no || slip.esic_no || slip.esic_number || "",
      });
      const pan = emp.pan_card_no || slip.pan_card_no || slip.pan_card || "";
      const ifsc = emp.ifsc || slip.ifsc || slip.ifsc_code || emp.line?.ifsc || "";
      const bankName = emp.bank_name || slip.bank_name || emp.line?.bank_name || "";
      setPreview({
        ...slip,
        employee_code: emp.employee_code || slip.employee_code || "",
        uan_no: statutory.uan_no,
        uan_number: statutory.uan_number,
        esic_no: statutory.esic_no,
        esic_number: statutory.esic_number,
        pan_card_no: pan,
        pan_card: pan,
        ifsc,
        ifsc_code: ifsc,
        bank_name: bankName,
      });
    },
    [report]
  );

  const handleExport = useCallback(async () => {
    if (!reportRows.length) {
      toast.warning("No processed employees to download.");
      return;
    }
    setExporting(true);
    try {
      await exportSalaryReportWorkbook(report, { groups: reportRows });
      toast.success("Process report downloaded.");
    } catch (err) {
      console.error(err);
      toast.error(err?.message || "Excel download failed.");
    } finally {
      setExporting(false);
    }
  }, [report, reportRows]);

  const needle = search.trim().toLowerCase();
  const processMonthKey = `${year}-${String(month).padStart(2, "0")}`;
  const loanMonthRows = useMemo(
    () => loans.filter((row) => cutForMonth(row, processMonthKey) > 0),
    [loans, processMonthKey]
  );
  const advanceMonthRows = useMemo(
    () => advances.filter((row) => cutForMonth(row, processMonthKey) > 0),
    [advances, processMonthKey]
  );
  const loanRows = useMemo(() => {
    return sortDeductionRows(
      loanMonthRows.filter((row) => {
        if (statusFilter !== "all" && String(row.status || "").toLowerCase() !== statusFilter) return false;
        return matchesPerson(row, needle);
      })
    );
  }, [loanMonthRows, statusFilter, needle]);
  const advanceRows = useMemo(() => {
    return sortDeductionRows(
      advanceMonthRows.filter((row) => {
        if (statusFilter !== "all" && String(row.status || "").toLowerCase() !== statusFilter) return false;
        return matchesPerson(row, needle);
      })
    );
  }, [advanceMonthRows, statusFilter, needle]);

  const loanKpis = useMemo(() => {
    const active = loanMonthRows.filter((row) => row.status === "active").length;
    const closed = loanMonthRows.filter((row) => row.status === "closed").length;
    const balance = loanMonthRows.reduce((sum, row) => sum + (Number(row.balance_outstanding) || 0), 0);
    const cut = loanMonthRows.reduce((sum, row) => sum + cutForMonth(row, processMonthKey), 0);
    return { active, closed, balance, total: loanMonthRows.length, cut };
  }, [loanMonthRows, processMonthKey]);
  const advanceKpis = useMemo(() => {
    const active = advanceMonthRows.filter((row) => row.status === "active" || row.status === "open").length;
    const closed = advanceMonthRows.filter((row) => row.status === "closed").length;
    const balance = advanceMonthRows.reduce((sum, row) => sum + (Number(row.balance_outstanding) || 0), 0);
    const cut = advanceMonthRows.reduce((sum, row) => sum + cutForMonth(row, processMonthKey), 0);
    return { active, closed, balance, total: advanceMonthRows.length, cut };
  }, [advanceMonthRows, processMonthKey]);

  const processDayText = (report?.process_days || [])
    .map((d) =>
      /^\d{4}-\d{2}-\d{2}$/.test(d)
        ? new Date(`${d}T12:00:00`).toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })
        : d
    )
    .join(" · ");

  return (
    <div className="space-y-4 max-w-[1600px] w-full mx-auto">
      <PageTaskHeader
        className="mb-0"
        title="Salary Reports"
        subtitle={
          tab === "loan"
            ? "Every employee loan — start, end, status, and the amount cut in each month."
            : tab === "saladv"
              ? "Every salary advance — start, end, status, and the amount recovered in each month."
              : "Processed salary by month — who was passed, on which day, and total Gross to credit."
        }
        right={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/app/admin/salary-admin/salary-processing"
              className="text-[11px] text-accent hover:underline"
            >
              Open Salary Processing
            </Link>
            {tab === "employees" ? (
              <button
                type="button"
                className={btnGhost}
                onClick={handleExport}
                disabled={loading || exporting || !reportRows.length}
              >
                <Download className="h-3.5 w-3.5" />
                {exporting ? "Downloading…" : "Download Excel"}
              </button>
            ) : null}
            <button
              type="button"
              className={btnGhost}
              onClick={tab === "employees" ? loadReport : loadDeductions}
              disabled={tab === "employees" ? loading : deductionLoading}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  (tab === "employees" ? loading : deductionLoading) ? "animate-spin" : ""
                }`}
              />
              Refresh
            </button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-0">
        {REPORT_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setTab(item.id);
              setSearch("");
              setStatusFilter("all");
              setSelectedDeduction(null);
            }}
            className={`h-9 px-4 text-[13px] font-medium border-b-2 -mb-px ${
              tab === item.id
                ? "border-ink-strong text-ink-strong"
                : "border-transparent text-ink-muted hover:text-ink"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "loan" || tab === "saladv" ? (
        <DeductionReportPanel
          kind={tab}
          rows={tab === "loan" ? loanRows : advanceRows}
          kpis={tab === "loan" ? loanKpis : advanceKpis}
          loading={deductionLoading}
          error={deductionError}
          search={search}
          onSearch={setSearch}
          statusFilter={statusFilter}
          onStatusFilter={setStatusFilter}
          selected={selectedDeduction}
          onSelect={setSelectedDeduction}
          month={month}
          year={year}
          years={years}
          onMonth={setMonth}
          onYear={setYear}
          monthKey={processMonthKey}
        />
      ) : (
      <SectionCard
        title="Process report"
        className="[&_.erp-card-header]:min-h-0 [&_.erp-card-header]:py-3 [&_.erp-card-body]:p-4"
      >
        <div className="space-y-4">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between rounded-lg border border-border px-3 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative shrink-0">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 w-64 pl-8 pr-3 text-[12px] border border-border rounded-lg bg-surface text-ink focus:outline-none focus:ring-1 focus:ring-accent/30"
                placeholder="Search processed employees…"
                aria-label="Search processed employees"
              />
            </div>
            <span className="text-[12px] text-ink-muted">
              {loading
                ? "Loading…"
                : `${report?.total_employees || 0} processed · ${reportRows.length} day group(s)`}
            </span>
          </div>
          <PeriodPicker month={month} year={year} years={years} onMonth={setMonth} onYear={setYear} />
        </div>

        {error ? (
          <p className="text-xs text-red-600 rounded border border-red-100 bg-red-50 px-2.5 py-1.5">
            {error}
          </p>
        ) : null}

        {report?.has_sheet && report?.total_employees ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <KpiTile
              label="Processed"
              value={String(report.total_employees)}
              sub={report.month_label || monthLabel(year, month)}
            />
            <KpiTile
              label="Total Gross"
              value={rupees(report.total_gross)}
              sub="Earned wages this month"
            />
            <KpiTile
              label="To credit"
              value={rupees(report.total_net)}
              sub="Net salary to employees"
            />
            <KpiTile
              label="Processed on"
              value={processDayText || "—"}
              sub={
                (report.process_days || []).length > 1
                  ? `${report.process_days.length} process days`
                  : "Day Process salary was clicked"
              }
            />
          </div>
        ) : null}

        <p className="text-[11px] text-slate-600">
          Employees processed for{" "}
          <span className="font-semibold text-slate-800">
            {report?.month_label || monthLabel(year, month)}
          </span>
          , grouped by the day Process salary was clicked. Open a row to view that day’s salary slip.
        </p>

        {loading ? (
          <p className="text-xs text-slate-500 py-6 text-center">Loading process report…</p>
        ) : !report?.has_sheet || !report?.total_employees ? (
          <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center">
            <p className="text-sm font-medium text-slate-700">No salary processed yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Process salary from All Employees, then on the Processed tab click Processed to create
              salary slips and this report.
            </p>
            <Link
              to="/app/admin/salary-admin/salary-processing"
              className="inline-block mt-3 text-[11px] font-medium text-accent hover:underline"
            >
              Go to Salary Processing
            </Link>
          </div>
        ) : !reportRows.length ? (
          <p className="text-xs text-slate-500 py-6 text-center">No employees match this search.</p>
        ) : (
          <div className="space-y-3">
            {reportRows.map((group) => (
              <div
                key={group.process_day}
                className="rounded border border-slate-200 overflow-hidden bg-white"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-50 border-b border-slate-200">
                  <div>
                    <p className="text-[11px] font-semibold text-slate-800">
                      Processed on {group.process_day_label}
                    </p>
                    <p className="text-[10px] text-slate-500">{group.process_day}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums text-slate-600">
                    <span>
                      {group.employee_count} employee
                      {group.employee_count === 1 ? "" : "s"}
                    </span>
                    <span>
                      Gross{" "}
                      <span className="font-semibold text-slate-800">
                        {rupees(group.total_gross)}
                      </span>
                    </span>
                    <span>
                      Net{" "}
                      <span className="font-semibold text-slate-800">{rupees(group.total_net)}</span>
                    </span>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-[11px]">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr className="border-b border-slate-200">
                        <th className="px-2 py-1.5 text-left font-semibold">Sr</th>
                        <th className="px-2 py-1.5 text-left font-semibold">Code</th>
                        <th className="px-2 py-1.5 text-left font-semibold">Name</th>
                        <th className="px-2 py-1.5 text-left font-semibold">UAN number</th>
                        <th className="px-2 py-1.5 text-left font-semibold">ESIC number</th>
                        <th className="px-2 py-1.5 text-left font-semibold">PAN</th>
                        <th className="px-2 py-1.5 text-left font-semibold">Designation</th>
                        <th className="px-2 py-1.5 text-right font-semibold">P.Days</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Gross</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Ded</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Net</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Slip</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.employees.map((emp, idx) => (
                        <tr
                          key={`${group.process_day}_${emp.employee_master_id}`}
                          className="border-b border-slate-100 hover:bg-slate-50"
                        >
                          <td className="px-2 py-1.5 tabular-nums text-slate-500">{idx + 1}</td>
                          <td className="px-2 py-1.5 font-medium text-slate-800">
                            {emp.employee_code || "—"}
                          </td>
                          <td className="px-2 py-1.5 text-slate-800">{emp.employee_name || "—"}</td>
                          <td className="px-2 py-1.5 text-slate-800">
                            <IdNo value={emp.uan_no} kind="uan" />
                          </td>
                          <td className="px-2 py-1.5 text-slate-800">
                            <IdNo value={emp.esic_no} kind="esic" />
                          </td>
                          <td className="px-2 py-1.5 text-slate-800">
                            <IdNo value={emp.pan_card_no} />
                          </td>
                          <td
                            className="px-2 py-1.5 text-slate-600 truncate max-w-[10rem]"
                            title={emp.designation || ""}
                          >
                            {emp.designation || "—"}
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">
                            {emp.present_days ?? "—"}
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">
                            <Money value={emp.gross_wages} />
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">
                            <Money value={emp.total_ded} />
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">
                            <Money value={emp.net_salary} strong />
                          </td>
                          <td className="px-2 py-1.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-800 hover:text-accent"
                                onClick={() => openSlip(emp)}
                              >
                                <Eye className="h-3.5 w-3.5" />
                                View
                              </button>
                              {emp.employee_master_id ? (
                                <Link
                                  to={`/app/admin/employee/master/${emp.employee_master_id}?tab=payslips&month=${report?.month_key || ""}`}
                                  className="text-[11px] text-accent hover:underline"
                                >
                                  Profile
                                </Link>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      </SectionCard>
      )}

      {preview ? <PayslipPreviewModal payslip={preview} onClose={() => setPreview(null)} /> : null}
    </div>
  );
}
