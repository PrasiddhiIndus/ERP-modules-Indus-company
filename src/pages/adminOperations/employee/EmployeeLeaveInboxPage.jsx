import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchLeaveRequests,
  fetchLeaveTypes,
  formatLeaveDateRange,
  LEAVE_STATUS_FILTER_OPTIONS,
  leaveTypeLabel,
  subscribeLeaveInboxRealtime,
} from "../../../lib/adminLeaveRequests";
import { countLeaveDaysWithSandwich } from "../../../lib/attendanceDaily";
import { fetchNationalPublicHolidayDatesInRange } from "../../../lib/nationalPublicHolidays";
import { fetchEmployeeMasterDepartments } from "../../../lib/employeeMasterDepartments";
import { supabase } from "../../../lib/supabase";
import { isSupabaseRealtimeEnabled } from "../../../lib/supabaseConfig";
import { formatDateTimeDdMmYyyy } from "../../../utils/dateDisplay";

import {
  SectionCard,
  DenseTable,
  FilterBar,
  TinyInput,
  TinySelect,
  StatusChip,
  KpiTile,
  PageTaskHeader,
  CollapsibleHelp,
} from "../../../components/erpUi";
import { RegisterDepartmentFilter } from "./RegisterDepartmentFilter";
import {
  ALL_MONTHS,
  applyMonthToDateRange,
  buildApprovalMonthOptions,
} from "./approvalMonthFilter";
import { EmployeeWfhApprovalsInbox } from "./EmployeeWfhInboxPage";
import { EmployeeLwpApprovalsInbox } from "./EmployeeLwpApprovalsInbox";

const APPROVAL_MODE_LEAVE = "leave";
const APPROVAL_MODE_LWP = "lwp";
const APPROVAL_MODE_WFH = "wfh";

const PAGE_SIZES = [25, 50, 100];
const SEARCH_DEBOUNCE_MS = 400;
const REALTIME_DEBOUNCE_MS = 1500;

const STATUS_KPI = [
  { id: "pending", label: "Pending", tone: "border-amber-200 bg-amber-50/40" },
  { id: "approved", label: "Approved", tone: "border-sky-200 bg-sky-50/40" },
  { id: "rejected", label: "Rejected", tone: "border-red-200 bg-red-50/40" },
  { id: "withdrawn", label: "Withdrawn", tone: "border-gray-200" },
  { id: "all", label: "All requests", tone: "border-accent/20 bg-indigo-50/30" },
];

function statusFilterLabel(value) {
  return LEAVE_STATUS_FILTER_OPTIONS.find((o) => o.value === value)?.label || value;
}

function formatTs(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return formatDateTimeDdMmYyyy(d);
}

function statusDisplayLabel(status) {
  const s = String(status || "").toLowerCase();
  if (s === "approved") return "Approved";
  if (s === "rejected") return "Rejected";
  // Indus One: status cancelled/withdrawn → label Withdrawn (overall may still be REJECTED).
  if (s === "cancelled" || s === "canceled" || s === "withdrawn" || s === "withdraw") {
    return "Withdrawn";
  }
  return "Pending";
}

function statusChipSeverity(status) {
  const s = String(status || "").toLowerCase();
  if (s === "approved") return "info";
  if (s === "rejected") return "critical";
  if (s === "cancelled" || s === "canceled" || s === "withdrawn" || s === "withdraw") return "neutral";
  return "warning";
}

/** Who decided; name only for approved/rejected. Blank while pending or withdrawn/cancelled. */
function decisionByLabel(row) {
  const status = String(row?.status || "").toLowerCase();
  if (status !== "approved" && status !== "rejected") return "—";
  const name = String(row?.approver_name || "").trim();
  if (!name) return "—";
  if (status === "approved") return `Approved by ${name}`;
  return `Rejected by ${name}`;
}

/**
 * Leave approvals inbox (Indus One leave_requests view).
 * @param {{ hidePageHeader?: boolean, fixedLeaveType?: string, pageTitle?: string, pageSubtitle?: string }} props
 */
export function EmployeeLeaveApprovalsInbox({
  hidePageHeader = false,
  fixedLeaveType = "",
  pageTitle = "Leave request approval",
  pageSubtitle = "View leave requests from Indus One. Status shows Pending, Approved, or Rejected, including who approved or rejected each request.",
} = {}) {
  const lockedLeaveType = String(fixedLeaveType || "").trim();
  const [statusFilter, setStatusFilter] = useState("all");
  const [realtimeLive, setRealtimeLive] = useState(false);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [statusCounts, setStatusCounts] = useState(null);
  const [leaveTypes, setLeaveTypes] = useState({ rows: [], byCode: {} });
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const [empSearch, setEmpSearch] = useState("");
  const [empSearchDebounced, setEmpSearchDebounced] = useState("");
  const [leaveTypeFilter, setLeaveTypeFilter] = useState(lockedLeaveType);
  const [selectedDepartments, setSelectedDepartments] = useState([]);
  const [departmentOptions, setDepartmentOptions] = useState([]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [monthFilter, setMonthFilter] = useState(ALL_MONTHS);
  const monthOptions = useMemo(() => buildApprovalMonthOptions(), []);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  /** NH/PH dates for sandwich day counts on the Days column. */
  const [holidayDates, setHolidayDates] = useState(() => new Set());

  useEffect(() => {
    if (lockedLeaveType) setLeaveTypeFilter(lockedLeaveType);
  }, [lockedLeaveType]);

  const loadSeqRef = useRef(0);
  // First load after opening the page always re-reads; later filter/page changes reuse the
  // 30s inbox cache. Refresh button and realtime events force a fresh read.
  const firstLoadRef = useRef(true);

  useEffect(() => {
    const t = window.setTimeout(() => setEmpSearchDebounced(empSearch.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [empSearch]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const types = await fetchLeaveTypes();
        if (!cancelled) setLeaveTypes(types);
      } catch {
        /* optional */
      }
      try {
        const depts = await fetchEmployeeMasterDepartments(supabase);
        if (!cancelled) setDepartmentOptions(depts);
      } catch {
        if (!cancelled) setDepartmentOptions([]);
      }
      try {
        // Wide window so open leave ranges (incl. next month) sandwich NH/PH correctly.
        const y = new Date().getFullYear();
        const dates = await fetchNationalPublicHolidayDatesInRange(
          supabase,
          `${y - 1}-01-01`,
          `${y + 1}-12-31`
        );
        if (!cancelled) setHolidayDates(new Set(dates || []));
      } catch {
        if (!cancelled) setHolidayDates(new Set());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadRequests = useCallback(
    async ({ silent = false, force = false } = {}) => {
      const seq = ++loadSeqRef.current;
      const forceRefresh = force || firstLoadRef.current;
      firstLoadRef.current = false;
      if (!silent) {
        setInitialLoading(true);
        setError("");
      } else {
        setRefreshing(true);
      }

      try {
        const range = applyMonthToDateRange(monthFilter, fromDate, toDate);
        const result = await fetchLeaveRequests({
          status: statusFilter,
          empSearch: empSearchDebounced,
          leaveType: leaveTypeFilter,
          fromDate: range.fromDate,
          toDate: range.toDate,
          departments: selectedDepartments,
          page,
          pageSize,
          // Re-read on open, realtime and manual refresh so status matches leave_requests.
          // Approve/reject/withdraw already invalidate the cache in adminLeaveRequests.js.
          forceRefresh,
          // Convert-LWP applications are shown under LWP Approvals only.
          excludeRequestKinds: ["lwp_regularisation"],
          activeEmployeesOnly: true,
        });
        if (seq !== loadSeqRef.current) return;
        setRows(result.rows);
        setTotal(result.total);
        if (result.statusCounts) setStatusCounts(result.statusCounts);
      } catch (e) {
        if (seq !== loadSeqRef.current) return;
        if (!silent) {
          setRows([]);
          setTotal(0);
        }
        setError(e?.message || "Failed to load leave requests.");
      } finally {
        if (seq === loadSeqRef.current) {
          setInitialLoading(false);
          setRefreshing(false);
        }
      }
    },
    [
      statusFilter,
      empSearchDebounced,
      leaveTypeFilter,
      monthFilter,
      fromDate,
      toDate,
      selectedDepartments,
      page,
      pageSize,
    ]
  );

  useEffect(() => {
    loadRequests({ silent: false });
  }, [loadRequests]);

  useEffect(() => {
    let debounce = null;
    const scheduleReload = () => {
      if (debounce) window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        loadRequests({ silent: true, force: true });
      }, REALTIME_DEBOUNCE_MS);
    };

    const unsubscribe = subscribeLeaveInboxRealtime(scheduleReload);
    setRealtimeLive(isSupabaseRealtimeEnabled());

    return () => {
      if (debounce) window.clearTimeout(debounce);
      unsubscribe();
    };
  }, [loadRequests]);

  const resetFilters = () => {
    setEmpSearch("");
    setEmpSearchDebounced("");
    setLeaveTypeFilter(lockedLeaveType || "");
    setSelectedDepartments([]);
    setMonthFilter(ALL_MONTHS);
    setFromDate("");
    setToDate("");
    setPage(1);
  };

  const changeStatusFilter = (value) => {
    setStatusFilter(value);
    setPage(1);
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, totalPages);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const tableRows = useMemo(
    () =>
      rows.map((r) => {
        const emp = r.employee || {};
        const status = String(r.status || "").toLowerCase();
        const storedDays = Number(r.days ?? 0);
        const sandwichDays = countLeaveDaysWithSandwich(r.from_date, r.to_date, {
          days: r.days,
          holidayDates,
        });
        // Always derive Days from the current from/to dates (incl. sandwich WO/NH·PH).
        // Do not Math.max with stored days — after a reschedule the stored value can be stale
        // and would keep showing the previous duration.
        const days =
          Number.isFinite(sandwichDays) && sandwichDays > 0
            ? sandwichDays
            : storedDays;
        return {
          id: r.id,
          empDisplay: emp.full_name || emp.employee_code || r.employee_code || "—",
          empCode: emp.employee_code || r.employee_code || "—",
          department: emp.department || "—",
          leaveLabel: leaveTypeLabel(leaveTypes.byCode, r.leave_type_code),
          dateRange: formatLeaveDateRange(r.from_date, r.to_date),
          days,
          reason: r.reason,
          status,
          submitted_at: r.submitted_at,
          decided_at: r.decided_at,
          decisionBy: decisionByLabel(r),
        };
      }),
    [rows, leaveTypes.byCode, holidayDates]
  );

  const showTable = !initialLoading || rows.length > 0;
  const isEmpty = !initialLoading && rows.length === 0;

  return (
    <div className="space-y-4">
      {!hidePageHeader ? (
        <PageTaskHeader
          title={pageTitle}
          subtitle={pageSubtitle}
        >
          {realtimeLive ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Live updates
            </span>
          ) : null}
          {refreshing ? (
            <span className="text-[11px] text-gray-500 tabular-nums">Updating…</span>
          ) : null}
        </PageTaskHeader>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {realtimeLive ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Live updates
            </span>
          ) : null}
          {refreshing ? (
            <span className="text-[11px] text-gray-500 tabular-nums">Updating…</span>
          ) : null}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        {STATUS_KPI.map((kpi) => (
          <KpiTile
            key={kpi.id}
            label={kpi.label}
            value={statusCounts ? statusCounts[kpi.id] ?? "—" : "…"}
            tone={`${kpi.tone} ${statusFilter === kpi.id ? "ring-2 ring-accent/40" : ""}`}
            onClick={() => changeStatusFilter(kpi.id)}
            sub={statusFilter === kpi.id ? "Filtered" : "Click to filter"}
          />
        ))}
      </div>

      <SectionCard
        title={`Requests · ${statusFilterLabel(statusFilter)}`}
        right={
          <StatusChip
            label={`${total} shown`}
            severity={statusFilter === "pending" ? "warning" : "info"}
          />
        }
      >
        <FilterBar>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Status</label>
            <TinySelect
              value={statusFilter}
              onChange={(e) => changeStatusFilter(e.target.value)}
              className="min-w-[150px]"
            >
              {LEAVE_STATUS_FILTER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                  {statusCounts && o.value !== "all" ? ` (${statusCounts[o.value] ?? 0})` : ""}
                  {statusCounts && o.value === "all" ? ` (${statusCounts.all ?? 0})` : ""}
                </option>
              ))}
            </TinySelect>
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Employee</label>
            <TinyInput
              value={empSearch}
              onChange={(e) => {
                setEmpSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Name or code…"
              className="min-w-[200px]"
            />
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Department</label>
            <RegisterDepartmentFilter
              options={departmentOptions}
              selected={selectedDepartments}
              onChange={(next) => {
                setSelectedDepartments(next);
                setPage(1);
              }}
            />
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Leave type</label>
            {lockedLeaveType ? (
              <TinyInput
                value={leaveTypeLabel(leaveTypes.byCode, lockedLeaveType) || lockedLeaveType}
                readOnly
                disabled
                className="min-w-[140px]"
              />
            ) : (
              <TinySelect
                value={leaveTypeFilter}
                onChange={(e) => {
                  setLeaveTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="min-w-[140px]"
              >
                <option value="">All types</option>
                {leaveTypes.rows.map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.label || t.code}
                  </option>
                ))}
              </TinySelect>
            )}
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">Month</label>
            <TinySelect
              value={monthFilter}
              onChange={(e) => {
                setMonthFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-[150px]"
            >
              {monthOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </TinySelect>
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">From</label>
            <TinyInput
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="flex flex-col gap-0.5">
            <label className="text-[10px] font-semibold text-gray-500 uppercase">To</label>
            <TinyInput
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <button
            type="button"
            onClick={resetFilters}
            className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => {
              loadRequests({ silent: true, force: true });
            }}
            disabled={initialLoading && !rows.length}
            className="h-8 px-3 rounded-lg border border-accent/30 bg-accent/5 text-xs font-semibold text-accent hover:bg-accent/10 disabled:opacity-60"
          >
            Refresh
          </button>
        </FilterBar>

        <CollapsibleHelp label="about this list">
          This screen lists leave requests for all employees (not only your own). Approvals and
          rejections are recorded in Indus One; Pending, Approved, and Rejected statuses are shown
          here with the person who took the decision when available.
        </CollapsibleHelp>

        {error ? (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {error}
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-600">
          <span>
            Page {currentPage} / {totalPages} · {total} request(s)
          </span>
          <TinySelect
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="w-[110px]"
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </TinySelect>
        </div>

        <div
          className={`mt-2 relative rounded-lg transition-opacity duration-200 ${
            refreshing ? "opacity-90" : "opacity-100"
          }`}
        >
          {initialLoading && !rows.length ? (
            <div className="rounded-lg border border-gray-200 bg-gray-50/80 px-4 py-12 text-center text-sm text-gray-500">
              Loading leave requests…
            </div>
          ) : null}

          {isEmpty ? (
            <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50/50 px-4 py-10 text-center">
              <p className="text-sm font-medium text-gray-800">No requests in this view</p>
              <p className="text-xs text-gray-500 mt-1">
                Try another status filter or clear search dates.
              </p>
            </div>
          ) : null}

          {showTable && !isEmpty ? (
            <DenseTable
              rows={tableRows}
              rowKey="id"
              onRowClick={undefined}
              columns={[
                {
                  key: "emp",
                  label: "Employee",
                  render: (r) => (
                    <div>
                      <div className="font-medium text-gray-900">{r.empDisplay}</div>
                      <div className="text-[10px] text-gray-500">
                        {r.empCode}
                        {r.department !== "—" ? ` · ${r.department}` : ""}
                      </div>
                    </div>
                  ),
                },
                { key: "leaveLabel", label: "Type" },
                { key: "dateRange", label: "Dates" },
                {
                  key: "days",
                  label: "Days",
                  cellClassName: "text-right tabular-nums",
                  render: (r) => Number(r.days ?? 0),
                },
                {
                  key: "reason",
                  label: "Reason",
                  render: (r) => (
                    <span className="line-clamp-2 max-w-[220px]" title={r.reason || ""}>
                      {r.reason || "—"}
                    </span>
                  ),
                },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => (
                    <StatusChip
                      label={statusDisplayLabel(r.status)}
                      severity={statusChipSeverity(r.status)}
                    />
                  ),
                },
                {
                  key: "decisionBy",
                  label: "Approved / Rejected by",
                  render: (r) => (
                    <div className="text-[11px] text-gray-800 max-w-[180px] font-medium">
                      {r.decisionBy}
                    </div>
                  ),
                },
                {
                  key: "submitted_at",
                  label: "Submitted",
                  render: (r) => formatTs(r.submitted_at),
                },
                {
                  key: "decided_at",
                  label: "Decided",
                  render: (r) => formatTs(r.decided_at),
                },
              ]}
            />
          ) : null}
        </div>

        {!isEmpty ? (
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              disabled={currentPage <= 1 || initialLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold disabled:opacity-50"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={currentPage >= totalPages || initialLoading}
              onClick={() => setPage((p) => p + 1)}
              className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold disabled:opacity-50"
            >
              Next
            </button>
          </div>
        ) : null}
      </SectionCard>
    </div>
  );
}

/** Combined Leave / LWP / WFH approvals page — same route and access as Leave Approvals. */
export function EmployeeLeavesPage() {
  const [mode, setMode] = useState(APPROVAL_MODE_LEAVE);

  return (
    <div className="space-y-4">
      <PageTaskHeader
        title="Leave/LWP/WFH Approvals"
        subtitle="View leave, LWP, and WFH requests from active employees. Switch the list below; approvals stay in Indus One."
      >
        <div className="flex flex-col gap-0.5">
          <label className="text-[10px] font-semibold text-gray-500 uppercase">Show</label>
          <TinySelect
            value={mode}
            onChange={(e) => setMode(e.target.value)}
            className="min-w-[200px]"
            aria-label="Approval type"
          >
            <option value={APPROVAL_MODE_LEAVE}>Leave Approvals</option>
            <option value={APPROVAL_MODE_LWP}>LWP Approvals</option>
            <option value={APPROVAL_MODE_WFH}>WFH Approvals</option>
          </TinySelect>
        </div>
      </PageTaskHeader>

      {mode === APPROVAL_MODE_WFH ? (
        <EmployeeWfhApprovalsInbox key="wfh" hidePageHeader />
      ) : mode === APPROVAL_MODE_LWP ? (
        <EmployeeLwpApprovalsInbox key="lwp" />
      ) : (
        <EmployeeLeaveApprovalsInbox key="leave" hidePageHeader />
      )}
    </div>
  );
}
