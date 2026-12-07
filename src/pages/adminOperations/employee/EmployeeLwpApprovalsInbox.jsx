import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  DenseTable,
  EmptyState,
  FilterBar,
  InlineAlert,
  KpiTile,
  SectionCard,
  StatusChip,
  TinyInput,
  TinySelect,
} from "../../../components/erpUi";
import { supabase } from "../../../lib/supabase";
import {
  buildMasterRegisterCodeMap,
  dbRowsToManualMarks,
  fetchActiveEmployeesForRegister,
  fetchApprovedLeaveMarksForMonth,
  fetchApprovedWfhMarksForMonth,
  fetchInactiveEmployeesWithDateOfLeavingForRegister,
  fetchRegisterMarkRowsInRange,
  formatAttendanceSupabaseError,
  isInactiveEmployeeRelevantForRegisterMonth,
  isRegisterLwpMark,
  isoMonthToday,
  mergeApprovedLeaveAndWfhIntoManualMarks,
  monthDateRange,
  normalizeAttendanceEmpCode,
  normalizeDbDate,
  registerDateFromDay,
  registerMarkDisplayValue,
  registerSummaryLwpCredit,
  resolveRegisterGridEmpCode,
} from "../../../lib/attendanceDaily";
import {
  getUnusedLeaveBalance,
  indexLeaveBalancesByEmployeeCode,
  resolveLeaveBalanceRow,
} from "../../../lib/attendanceLeaveLimits";
import { fetchLeaveBalancesForYear } from "../../../lib/leaveManagement";
import {
  fetchLeaveRequests,
  formatLeaveDateRange,
  leaveTypeLabel,
  fetchLeaveTypes,
} from "../../../lib/adminLeaveRequests";
import { formatDateDdMmYyyy, formatDateTimeDdMmYyyy } from "../../../utils/dateDisplay";

const LWP_TABS = [
  {
    id: "all",
    label: "All LWP",
    description:
      "LWP on the Daily Attendance Register for people who still have SL, CL, PL, or C-off balance.",
  },
  {
    id: "requested",
    label: "Requested",
    description:
      "Pending Indus One LWP regularisations (convert register LWP → SL / CL / PL / C-off). L1 decides in Indus One.",
  },
  {
    id: "approved",
    label: "Approved",
    description:
      "Approved Indus One LWP regularisations for LWP dates in the selected month.",
  },
];

/** True when unused SL / CL / PL / C-off is greater than zero. */
function hasAnyPaidOrCoffBalance(balanceRow) {
  if (!balanceRow) return false;
  if (getUnusedLeaveBalance(balanceRow, "SL") > 0) return true;
  if (getUnusedLeaveBalance(balanceRow, "CL") > 0) return true;
  if (getUnusedLeaveBalance(balanceRow, "PL") > 0) return true;
  const coff = Number(balanceRow.unused_coff);
  if (Number.isFinite(coff) && coff > 0) return true;
  const coffFallback = Number(balanceRow.opening_coff || 0) - Number(balanceRow.used_coff || 0);
  return Number.isFinite(coffFallback) && coffFallback > 0;
}

/** Any register mark that includes Leave Without Pay. */
function isAnyLwpAttendanceMark(mark) {
  if (isRegisterLwpMark(mark)) return true;
  const credit = registerSummaryLwpCredit(mark);
  if (credit > 0) return true;
  const m = String(mark ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  return Boolean(m) && m.includes("LWP");
}

/** Indus One My Leave / My Attendance → convert LWP to paid leave. */
function isLwpRegularisationRequest(row) {
  return String(row?.request_kind || "")
    .trim()
    .toLowerCase() === "lwp_regularisation";
}

function regularisationRegisterDate(row) {
  return (
    normalizeDbDate(row?.regularises_register_date) ||
    normalizeDbDate(row?.from_date) ||
    normalizeDbDate(row?.to_date) ||
    ""
  );
}

function regularisationInMonth(row, fromDate, toDate) {
  const d = regularisationRegisterDate(row);
  if (!d) return false;
  if (fromDate && d < fromDate) return false;
  if (toDate && d > toDate) return false;
  return true;
}

function statusLabel(status) {
  const s = String(status || "").toLowerCase();
  if (s === "approved") return "Approved";
  if (s === "rejected") return "Rejected";
  if (s === "withdrawn" || s === "cancelled" || s === "canceled") return "Withdrawn";
  if (s === "on_register" || s === "marked") return "On register";
  return "Pending";
}

function statusSeverity(status) {
  const s = String(status || "").toLowerCase();
  if (s === "approved") return "info";
  if (s === "rejected") return "critical";
  if (s === "withdrawn" || s === "cancelled" || s === "canceled") return "neutral";
  if (s === "on_register" || s === "marked") return "info";
  return "warning";
}

function formatTs(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return formatDateTimeDdMmYyyy(d);
}

function formatLwpDays(days) {
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n === 0.5) return "0.5";
  if (Number.isInteger(n)) return String(n);
  const rounded = Math.round(n * 100) / 100;
  if (rounded === 0.5) return "0.5";
  if (Number.isInteger(rounded)) return String(rounded);
  return String(rounded);
}

function decisionByLabel(row) {
  const status = String(row?.status || "").toLowerCase();
  if (status !== "approved" && status !== "rejected") return "—";
  const name = String(row?.approver_name || "").trim();
  if (!name) return "—";
  if (status === "approved") return `Approved by ${name}`;
  return `Rejected by ${name}`;
}

const tabBtnClass = (active) =>
  `h-9 px-3.5 rounded-md text-sm font-medium border transition-colors ${
    active
      ? "bg-accent text-white border-accent"
      : "bg-white text-ink-secondary border-border hover:bg-surface-sunken"
  }`;

function buildMonthInputOptions() {
  const now = new Date();
  const options = [];
  for (let i = 0; i < 18; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleString("en-IN", { month: "long", year: "numeric" });
    options.push({ value, label });
  }
  return options;
}

/**
 * LWP Approvals — 3 tabs.
 * All LWP = Daily Attendance Register LWP marks (people with leave balance).
 * Requested / Approved = Indus One `lwp_regularisation` applications (L1 flow).
 */
export function EmployeeLwpApprovalsInbox() {
  const [tab, setTab] = useState("all");
  const [monthValue, setMonthValue] = useState(() => isoMonthToday());
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [allLwpRows, setAllLwpRows] = useState([]);
  const [requestedRows, setRequestedRows] = useState([]);
  const [approvedRows, setApprovedRows] = useState([]);
  const [leaveTypesByCode, setLeaveTypesByCode] = useState({});
  const monthOptions = useMemo(() => buildMonthInputOptions(), []);

  const monthMeta = useMemo(() => monthDateRange(monthValue), [monthValue]);

  const loadAll = useCallback(async () => {
    if (!monthMeta?.fromDate || !monthMeta?.toDate) return;
    setLoading(true);
    setError("");
    try {
      const [
        activeEmps,
        inactiveEmps,
        registerRows,
        approvedLeaveMarks,
        approvedWfhMarks,
        leaveTypes,
        leaveInbox,
        leaveBalanceRows,
      ] = await Promise.all([
        fetchActiveEmployeesForRegister(supabase),
        fetchInactiveEmployeesWithDateOfLeavingForRegister(supabase),
        fetchRegisterMarkRowsInRange(supabase, {
          fromDate: monthMeta.fromDate,
          toDate: monthMeta.toDate,
          monthKey: monthMeta.monthKey,
        }),
        fetchApprovedLeaveMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch(() => ({})),
        fetchApprovedWfhMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch(() => ({})),
        fetchLeaveTypes().catch(() => ({ rows: [], byCode: {} })),
        // Wide fetch so All LWP can enrich by leave_request_id, and Requested/Approved
        // can find regularisations submitted in M+1 for LWP dates in M.
        fetchLeaveRequests({
          status: "all",
          page: 1,
          pageSize: 5000,
          forceRefresh: true,
        }).catch((err) => {
          console.warn("LWP leave inbox load failed:", err?.message || err);
          return { rows: [] };
        }),
        fetchLeaveBalancesForYear(supabase, monthMeta.year).catch((err) => {
          console.warn("LWP leave balances load failed:", err?.message || err);
          return [];
        }),
      ]);

      const byCode = leaveTypes?.byCode || {};
      setLeaveTypesByCode(byCode);

      const leaveBalancesByCode = indexLeaveBalancesByEmployeeCode(leaveBalanceRows || []);
      const empHasLeaveBalance = (empCode) =>
        hasAnyPaidOrCoffBalance(resolveLeaveBalanceRow(leaveBalancesByCode, empCode));

      const leaveRows = leaveInbox?.rows || [];
      const leaveById = new Map();
      for (const row of leaveRows) {
        if (row?.id) leaveById.set(String(row.id), row);
      }

      const lwpRegRows = leaveRows
        .filter(
          (row) =>
            isLwpRegularisationRequest(row) &&
            regularisationInMonth(row, monthMeta.fromDate, monthMeta.toDate)
        )
        .map((row) => {
          const regDate = regularisationRegisterDate(row);
          return {
            ...row,
            regularises_register_date: regDate || row.regularises_register_date,
            from_date: regDate || row.from_date,
            to_date: regDate || row.to_date,
            type_label: `LWP → ${leaveTypeLabel(byCode, row.leave_type_code) || row.leave_type_code || "Leave"}`,
          };
        })
        .sort((a, b) => {
          const dateCmp = String(b.from_date || "").localeCompare(String(a.from_date || ""));
          if (dateCmp !== 0) return dateCmp;
          return String(b.submitted_at || "").localeCompare(String(a.submitted_at || ""));
        });

      setRequestedRows(
        lwpRegRows.filter((r) => String(r.status || "").toLowerCase() === "pending")
      );
      setApprovedRows(
        lwpRegRows.filter((r) => String(r.status || "").toLowerCase() === "approved")
      );

      const lwpRegByEmpDate = new Map();
      for (const row of lwpRegRows) {
        const empKey =
          normalizeAttendanceEmpCode(row.employee_code) ||
          normalizeAttendanceEmpCode(row.employee?.employee_code);
        const date = regularisationRegisterDate(row);
        if (!empKey || !date) continue;
        const key = `${empKey}|${date}`;
        const prev = lwpRegByEmpDate.get(key);
        // Prefer pending over older terminal rows when duplicates exist.
        if (!prev || String(row.status).toLowerCase() === "pending") {
          lwpRegByEmpDate.set(key, row);
        }
      }

      const inactiveForMonth = (inactiveEmps || []).filter((e) =>
        isInactiveEmployeeRelevantForRegisterMonth(e.dateOfLeaving, monthMeta.fromDate, monthMeta.toDate)
      );
      const employees = [...(activeEmps || []), ...inactiveForMonth];
      const masterCodeMap = buildMasterRegisterCodeMap(employees);

      const empByCode = new Map();
      for (const e of employees) {
        const variants = [e.empCode, e.registerEmpCode, e.employeeId].filter(Boolean);
        for (const variant of variants) {
          const key = normalizeAttendanceEmpCode(variant);
          if (key) empByCode.set(key, e);
        }
      }

      // Prefer highest-priority DB row meta (leave_request_id) per emp+day.
      const registerMetaByKey = new Map();
      for (const row of registerRows || []) {
        const code =
          resolveRegisterGridEmpCode(row.employee_code, masterCodeMap) ||
          normalizeAttendanceEmpCode(row.employee_code);
        const date = normalizeDbDate(row.register_date);
        if (!code || !date) continue;
        if (!isAnyLwpAttendanceMark(row.mark)) continue;
        registerMetaByKey.set(`${code}|${date}`, row);
      }

      const baseMarks = dbRowsToManualMarks(registerRows || [], masterCodeMap);
      const mergedMarks = mergeApprovedLeaveAndWfhIntoManualMarks(
        baseMarks,
        approvedLeaveMarks || {},
        approvedWfhMarks || {},
        {
          monthKey: monthMeta.monthKey,
          registerRows: registerRows || [],
          masterCodeMap,
        }
      );

      const flat = [];
      for (const [rawCode, days] of Object.entries(mergedMarks || {})) {
        const code =
          resolveRegisterGridEmpCode(rawCode, masterCodeMap) || normalizeAttendanceEmpCode(rawCode);
        if (!code) continue;
        const emp = empByCode.get(code) || empByCode.get(normalizeAttendanceEmpCode(rawCode));
        const displayCode = emp?.empCode || emp?.registerEmpCode || code;
        // Only people with remaining SL / CL / PL / C-off.
        if (
          !empHasLeaveBalance(code) &&
          !empHasLeaveBalance(displayCode) &&
          !empHasLeaveBalance(emp?.registerEmpCode) &&
          !empHasLeaveBalance(emp?.employeeId)
        ) {
          continue;
        }
        for (const [dayKey, mark] of Object.entries(days || {})) {
          if (!isAnyLwpAttendanceMark(mark)) continue;
          const day = Number(dayKey);
          if (!Number.isFinite(day) || day < 1) continue;
          const registerDate = registerDateFromDay(monthMeta.monthKey, day);
          const meta = registerMetaByKey.get(`${code}|${registerDate}`);
          const leaveReq = meta?.leave_request_id
            ? leaveById.get(String(meta.leave_request_id))
            : null;
          const regReq =
            lwpRegByEmpDate.get(`${code}|${registerDate}`) ||
            lwpRegByEmpDate.get(`${normalizeAttendanceEmpCode(displayCode)}|${registerDate}`) ||
            null;
          const linked = regReq || leaveReq;
          const daysCredit = registerSummaryLwpCredit(mark) || (String(mark).toUpperCase() === "LWP" ? 1 : 0.5);
          const status = linked?.status || "on_register";

          flat.push({
            id: `${code}|${registerDate}|${mark}`,
            employee: {
              full_name: emp?.employeeName || code,
              employee_code: displayCode,
              department: emp?.department || "—",
            },
            employee_code: displayCode,
            department: emp?.department || "—",
            leave_type_code: linked?.leave_type_code || "LWP",
            type_label: registerMarkDisplayValue(mark) || String(mark) || "LWP",
            from_date: registerDate,
            to_date: registerDate,
            days: daysCredit,
            status,
            approver_name: linked?.approver_name || null,
            submitted_at: linked?.submitted_at || null,
            decided_at: linked?.decided_at || null,
            source: regReq ? "lwp_regularisation" : "register",
          });
        }
      }

      flat.sort((a, b) => {
        const dateCmp = String(b.from_date).localeCompare(String(a.from_date));
        if (dateCmp !== 0) return dateCmp;
        return String(a.employee?.full_name || "").localeCompare(String(b.employee?.full_name || ""));
      });

      setAllLwpRows(flat);
    } catch (err) {
      console.error("LWP load failed:", err);
      setAllLwpRows([]);
      setRequestedRows([]);
      setApprovedRows([]);
      setError(formatAttendanceSupabaseError(err) || err?.message || "Could not load LWP data.");
    } finally {
      setLoading(false);
    }
  }, [monthMeta]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const departmentOptions = useMemo(() => {
    const set = new Set();
    for (const r of allLwpRows) {
      if (r.department && r.department !== "—") set.add(r.department);
    }
    for (const r of [...requestedRows, ...approvedRows]) {
      const d = r.employee?.department;
      if (d) set.add(d);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [allLwpRows, requestedRows, approvedRows]);

  const q = search.trim().toLowerCase();

  const filteredAll = useMemo(() => {
    return allLwpRows.filter((row) => {
      if (department && row.department !== department) return false;
      if (!q) return true;
      const emp = row.employee || {};
      return `${emp.full_name || ""} ${emp.employee_code || row.employee_code || ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [allLwpRows, department, q]);

  const filterLeaveRow = useCallback(
    (row) => {
      const emp = row.employee || {};
      if (department && emp.department !== department) return false;
      if (!q) return true;
      return `${emp.full_name || ""} ${emp.employee_code || row.employee_code || ""} ${row.reason || ""}`
        .toLowerCase()
        .includes(q);
    },
    [department, q]
  );

  const filteredRequested = useMemo(
    () => requestedRows.filter(filterLeaveRow),
    [requestedRows, filterLeaveRow]
  );
  const filteredApproved = useMemo(
    () => approvedRows.filter(filterLeaveRow),
    [approvedRows, filterLeaveRow]
  );

  const counts = {
    all: allLwpRows.length,
    requested: requestedRows.length,
    approved: approvedRows.length,
  };

  const activeTabMeta = LWP_TABS.find((t) => t.id === tab) || LWP_TABS[0];

  const allLwpColumns = useMemo(
    () => [
      {
        key: "employee",
        label: "Employee",
        render: (r) => {
          const emp = r.employee || {};
          return (
            <div>
              <div className="font-medium text-ink">{emp.full_name || emp.employee_code || r.employee_code || "—"}</div>
              <div className="text-[11px] text-ink-muted">{emp.employee_code || r.employee_code || "—"}</div>
            </div>
          );
        },
      },
      {
        key: "type",
        label: "Type",
        render: (r) => r.type_label || leaveTypeLabel(leaveTypesByCode, r.leave_type_code) || "LWP",
      },
      {
        key: "date",
        label: "Date",
        render: (r) =>
          formatLeaveDateRange(r.from_date, r.to_date) ||
          formatDateDdMmYyyy(normalizeDbDate(r.from_date) || r.from_date) ||
          "—",
      },
      {
        key: "days",
        label: "Days(1/.5)",
        render: (r) => formatLwpDays(r.days),
      },
      {
        key: "status",
        label: "Status",
        render: (r) => <StatusChip label={statusLabel(r.status)} severity={statusSeverity(r.status)} />,
      },
      {
        key: "decision_by",
        label: "Approved / Rejected by",
        render: (r) => decisionByLabel(r),
      },
      {
        key: "submitted",
        label: "Submitted",
        render: (r) => formatTs(r.submitted_at),
      },
      {
        key: "decided",
        label: "Decided",
        render: (r) => formatTs(r.decided_at),
      },
    ],
    [leaveTypesByCode]
  );

  const requestColumns = useMemo(
    () => [
      {
        key: "employee",
        label: "Employee",
        render: (r) => {
          const emp = r.employee || {};
          return (
            <div>
              <div className="font-medium text-ink">{emp.full_name || emp.employee_code || r.employee_code || "—"}</div>
              <div className="text-[11px] text-ink-muted">{emp.employee_code || r.employee_code || "—"}</div>
            </div>
          );
        },
      },
      {
        key: "department",
        label: "Department",
        render: (r) => r.employee?.department || "—",
      },
      {
        key: "lwp_date",
        label: "LWP date",
        render: (r) =>
          formatLeaveDateRange(
            r.regularises_register_date || r.from_date,
            r.regularises_register_date || r.to_date
          ) || "—",
      },
      {
        key: "days",
        label: "Days(1/.5)",
        render: (r) => formatLwpDays(r.days),
      },
      {
        key: "type",
        label: "Apply as",
        render: (r) =>
          r.type_label ||
          `LWP → ${leaveTypeLabel(leaveTypesByCode, r.leave_type_code) || r.leave_type_code || "Leave"}`,
      },
      {
        key: "status",
        label: "Status",
        render: (r) => <StatusChip label={statusLabel(r.status)} severity={statusSeverity(r.status)} />,
      },
      {
        key: "requested_at",
        label: "Requested",
        render: (r) => formatTs(r.submitted_at || r.created_at),
      },
      ...(tab === "approved"
        ? [
            {
              key: "decided",
              label: "Approved",
              render: (r) => formatTs(r.decided_at),
            },
            {
              key: "approver",
              label: "Approved by",
              render: (r) => r.approver_name || "—",
            },
          ]
        : [
            {
              key: "approver_pending",
              label: "L1",
              render: (r) => r.approver_name || r.l1_manager_code || "—",
            },
          ]),
    ],
    [leaveTypesByCode, tab]
  );

  const allTableRows = useMemo(() => filteredAll.map((r) => ({ ...r, id: r.id })), [filteredAll]);
  const requestTableRows = useMemo(() => {
    const source = tab === "approved" ? filteredApproved : filteredRequested;
    return source.map((r) => ({ ...r, id: r.id }));
  }, [tab, filteredApproved, filteredRequested]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <KpiTile
          label="All LWP"
          value={loading ? "…" : String(counts.all)}
          sub="LWP with leave balance left"
          tone={tab === "all" ? "border-accent ring-2 ring-accent/30" : undefined}
          onClick={() => setTab("all")}
        />
        <KpiTile
          label="Requested"
          value={loading ? "…" : String(counts.requested)}
          sub="Awaiting L1 in Indus One"
          tone={tab === "requested" ? "border-amber-300 ring-2 ring-amber-200/60" : "border-amber-200 bg-amber-50/40"}
          onClick={() => setTab("requested")}
        />
        <KpiTile
          label="Approved"
          value={loading ? "…" : String(counts.approved)}
          sub="LWP converted to leave"
          tone={tab === "approved" ? "border-sky-300 ring-2 ring-sky-200/60" : "border-sky-200 bg-sky-50/40"}
          onClick={() => setTab("approved")}
        />
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="LWP views">
        {LWP_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={tabBtnClass(tab === t.id)}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            <span className="ml-1.5 text-[11px] opacity-80">
              ({loading ? "…" : t.id === "all" ? counts.all : t.id === "requested" ? counts.requested : counts.approved})
            </span>
          </button>
        ))}
      </div>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <SectionCard
        title={activeTabMeta.label}
        right={
          <div className="flex items-center gap-2">
            <StatusChip
              label={`${
                tab === "all"
                  ? filteredAll.length
                  : tab === "requested"
                    ? filteredRequested.length
                    : filteredApproved.length
              } shown`}
              severity="info"
            />
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              className="h-8 px-3 rounded-md border border-border text-xs font-semibold bg-white hover:bg-surface-sunken disabled:opacity-50"
            >
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        }
      >
        <p className="text-xs text-ink-muted mb-3">{activeTabMeta.description}</p>

        <FilterBar>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Month</label>
            <TinySelect value={monthValue} onChange={(e) => setMonthValue(e.target.value)} className="min-w-[180px]">
              {monthOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </TinySelect>
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Employee</label>
            <TinyInput
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name or code…"
              className="min-w-[200px]"
            />
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Department</label>
            <TinySelect value={department} onChange={(e) => setDepartment(e.target.value)} className="min-w-[160px]">
              <option value="">All departments</option>
              {departmentOptions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </TinySelect>
          </div>
        </FilterBar>

        {loading ? (
          <p className="text-sm text-ink-secondary py-8 text-center">Loading LWP from Daily Attendance Register…</p>
        ) : tab === "all" ? (
          allTableRows.length === 0 ? (
            <EmptyState
              title="No matching LWP"
              message="No LWP in this month for people who still have SL, CL, PL, or C-off balance."
            />
          ) : (
            <DenseTable
              columns={allLwpColumns}
              rows={allTableRows}
              density="comfortable"
              showSerialNumber
              serialLabel="S.No"
            />
          )
        ) : requestTableRows.length === 0 ? (
          <EmptyState
            title={
              tab === "requested"
                ? "No pending LWP regularisations"
                : "No approved LWP regularisations"
            }
            message={
              tab === "requested"
                ? "No Indus One convert-LWP applications are waiting for L1 for LWP dates in this month."
                : "No approved convert-LWP applications for LWP dates in this month."
            }
          />
        ) : (
          <DenseTable
            columns={requestColumns}
            rows={requestTableRows}
            density="comfortable"
            showSerialNumber
            serialLabel="S.No"
          />
        )}
      </SectionCard>
    </div>
  );
}

export default EmployeeLwpApprovalsInbox;
