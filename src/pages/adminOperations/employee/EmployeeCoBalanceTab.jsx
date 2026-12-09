import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DenseTable,
  FilterBar,
  Modal,
  SectionCard,
  StatusChip,
  TinyInput,
  TinySelect,
} from "../../../components/erpUi";
import { supabase } from "../../../lib/supabase";
import { toast } from "../../../lib/toast";
import {
  allCalendarMonthKeysForYear,
  buildCompOffEmployeeRows,
  compOffMonthLabel,
  compOffMonthYearLabel,
  compOffCutoffMonthKey,
  compOffCurrentMonthKey,
  fetchCompOffCreditLedger,
  fetchCompOffCreditsForYear,
  fetchCompOffMonthlySummary,
  formatCompOffError,
  saveCompOffAllMonthBalances,
  sortCompOffEmployeeRows,
  subscribeCompOffRealtime,
} from "../../../lib/compOffBalance";
import { normalizeAttendanceEmpCode } from "../../../lib/attendanceDaily";
import { formatDateDdMmYyyy } from "../../../utils/dateDisplay";

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

function fmtCell(v) {
  if (v == null) return "—";
  const n = Number(v || 0);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "—";
}

function coffBoxTone(status) {
  if (status === "Available") return "border-teal-200 bg-teal-50/80";
  if (status === "Used") return "border-slate-200 bg-slate-50";
  if (status === "Expired") return "border-amber-200 bg-amber-50/80";
  if (status === "Revoked") return "border-rose-200 bg-rose-50/70";
  return "border-border bg-surface-sunken/50";
}

function coffStatusSeverity(status) {
  if (status === "Available") return "info";
  if (status === "Expired") return "warning";
  if (status === "Revoked") return "critical";
  return "neutral";
}

export default function EmployeeCoBalanceTab({
  employees,
  year,
  onYearChange,
  loadingEmployees,
  canEditBalances = false,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [summaryRows, setSummaryRows] = useState([]);
  const [yearCreditRows, setYearCreditRows] = useState([]);
  const [search, setSearch] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState({ field: "empCode", direction: "asc" });
  const [editingCode, setEditingCode] = useState(null);
  const [editDrafts, setEditDrafts] = useState({});
  const editDraftsRef = useRef({});
  const [editSaving, setEditSaving] = useState(false);
  const [selectedEmp, setSelectedEmp] = useState(null);
  const [creditRows, setCreditRows] = useState([]);
  const [creditsLoading, setCreditsLoading] = useState(false);
  const [creditsError, setCreditsError] = useState("");
  const realtimeTimerRef = useRef(null);

  const monthKeys = useMemo(() => allCalendarMonthKeysForYear(year), [year]);
  const cutoffLabel = compOffCutoffMonthKey();
  const currentMonthKey = compOffCurrentMonthKey();
  /** All Jan–Dec columns for the selected year (past/current years only). */
  const editableMonthKeys = useMemo(() => {
    const currentYear = Number(currentMonthKey.slice(0, 4));
    if (Number(year) > currentYear) return [];
    return monthKeys;
  }, [currentMonthKey, monthKeys, year]);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      // Prefer year credit ledger (same source as the detail modal). Fall back to
      // monthly summary RPC if the table select is unavailable.
      try {
        const credits = await fetchCompOffCreditsForYear(supabase, year);
        setYearCreditRows(credits);
        setSummaryRows([]);
      } catch (creditErr) {
        console.warn("C/O year credits fetch failed; using monthly summary:", creditErr?.message || creditErr);
        const rows = await fetchCompOffMonthlySummary(supabase, year);
        setSummaryRows(rows);
        setYearCreditRows([]);
      }
    } catch (err) {
      setError(formatCompOffError(err));
      setSummaryRows([]);
      setYearCreditRows([]);
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  // Soft realtime: refresh summary shortly after credit/deduction changes (debounced).
  useEffect(() => {
    const unsub = subscribeCompOffRealtime(supabase, () => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      realtimeTimerRef.current = setTimeout(() => {
        void loadSummary();
      }, 600);
    });
    return () => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      unsub();
    };
  }, [loadSummary]);

  const patchYearCreditsForEmployee = useCallback((empCode, rows) => {
    const code = normalizeAttendanceEmpCode(empCode);
    if (!code) return;
    setYearCreditRows((prev) => {
      const others = (prev || []).filter(
        (r) => normalizeAttendanceEmpCode(r.employeeCode) !== code
      );
      return [...others, ...(rows || [])];
    });
  }, []);

  const loadCredits = useCallback(async (empCode) => {
    if (!empCode) {
      setCreditRows([]);
      setCreditsError("");
      return;
    }
    setCreditsLoading(true);
    setCreditsError("");
    try {
      const rows = await fetchCompOffCreditLedger(supabase, empCode, year);
      setCreditRows(rows);
      // Keep the main grid in lockstep with the detail breakdown.
      patchYearCreditsForEmployee(empCode, rows);
    } catch (err) {
      setCreditRows([]);
      setCreditsError(formatCompOffError(err));
    } finally {
      setCreditsLoading(false);
    }
  }, [patchYearCreditsForEmployee, year]);

  useEffect(() => {
    if (selectedEmp?.empCode) void loadCredits(selectedEmp.empCode);
    else {
      setCreditRows([]);
      setCreditsError("");
    }
  }, [selectedEmp?.empCode, loadCredits]);

  const selectEmployee = useCallback((row) => {
    if (!row?.empCode) return;
    setSelectedEmp((prev) =>
      prev?.empCode === row.empCode
        ? null
        : { empCode: row.empCode, employeeName: row.employeeName, department: row.department }
    );
  }, []);

  const gridRows = useMemo(
    () =>
      buildCompOffEmployeeRows(employees, summaryRows, year, new Date(), {
        creditRows: yearCreditRows.length ? yearCreditRows : null,
      }),
    [employees, summaryRows, year, yearCreditRows]
  );

  const departmentOptions = useMemo(() => {
    const set = new Set(gridRows.map((r) => r.department).filter((d) => d && d !== "—"));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [gridRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return gridRows.filter((row) => {
      if (departmentFilter && row.department !== departmentFilter) return false;
      if (!q) return true;
      return (
        String(row.empCode || "").toLowerCase().includes(q) ||
        String(row.employeeName || "").toLowerCase().includes(q) ||
        String(row.department || "").toLowerCase().includes(q)
      );
    });
  }, [gridRows, search, departmentFilter]);

  const sortedRows = useMemo(
    () => sortCompOffEmployeeRows(filteredRows, sort.field, sort.direction),
    [filteredRows, sort.field, sort.direction]
  );

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return sortedRows.slice(start, start + pageSize);
  }, [sortedRows, currentPage, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [search, departmentFilter, year, pageSize, sort.field, sort.direction]);

  const renderSortIndicator = useCallback(
    (key) => {
      const active = sort.field === key;
      const ascActive = active && sort.direction === "asc";
      const descActive = active && sort.direction === "desc";
      return (
        <span className="inline-flex items-center gap-0.5 ml-0.5 text-[9px] align-middle leading-none">
          <span className={ascActive ? "text-accent" : "text-gray-300"}>▲</span>
          <span className={descActive ? "text-accent" : "text-gray-300"}>▼</span>
        </span>
      );
    },
    [sort.direction, sort.field]
  );

  const toggleSort = useCallback((key) => {
    setSort((prev) =>
      prev.field === key
        ? { field: key, direction: prev.direction === "asc" ? "desc" : "asc" }
        : { field: key, direction: "asc" }
    );
  }, []);

  const sortableHeader = useCallback(
    (key, label, align = "left") => (
      <button
        type="button"
        onClick={() => toggleSort(key)}
        className={`inline-flex items-center font-semibold hover:text-accent w-full ${
          align === "center" ? "justify-center text-center" : "text-left"
        }`}
      >
        {label}
        {renderSortIndicator(key)}
      </button>
    ),
    [renderSortIndicator, toggleSort]
  );

  const cancelEdit = useCallback(() => {
    setEditingCode(null);
    setEditDrafts({});
    editDraftsRef.current = {};
  }, []);

  const startEdit = useCallback(
    (row) => {
      const drafts = {};
      for (const mk of editableMonthKeys) {
        const v = row.monthBalances?.[mk];
        drafts[mk] = v == null || v === "" ? "" : String(Number(v));
      }
      editDraftsRef.current = drafts;
      setEditDrafts(drafts);
      setEditingCode(row.empCode);
    },
    [editableMonthKeys]
  );

  const setMonthDraft = useCallback((mk, value) => {
    editDraftsRef.current = { ...editDraftsRef.current, [mk]: value };
    setEditDrafts((prev) => ({ ...prev, [mk]: value }));
  }, []);

  const saveEdit = useCallback(
    async (row) => {
      setEditSaving(true);
      setError("");
      try {
        const { saved } = await saveCompOffAllMonthBalances(
          supabase,
          row.empCode,
          editDraftsRef.current
        );
        cancelEdit();
        await loadSummary();
        toast.success(`C/O balances saved for ${saved.length} month(s).`);
      } catch (err) {
        const msg = formatCompOffError(err);
        toast.error(msg);
        setError(msg);
      } finally {
        setEditSaving(false);
      }
    },
    [cancelEdit, loadSummary]
  );

  const tableLoading = loading || loadingEmployees;

  const renderMonthCell = useCallback(
    (row, mk) => {
      const isEditing = editingCode === row.empCode && editableMonthKeys.includes(mk);
      if (isEditing && canEditBalances) {
        return (
          <input
            type="number"
            min="0"
            step="0.5"
            value={editDrafts[mk] ?? ""}
            onChange={(e) => setMonthDraft(mk, e.target.value)}
            onClick={(e) => e.stopPropagation()}
            disabled={editSaving}
            aria-label={`${compOffMonthYearLabel(mk)} available to apply`}
            className="h-6 w-12 max-w-[52px] rounded border border-gray-300 px-1 text-[11px] leading-tight text-center tabular-nums"
          />
        );
      }
      const stats = row.monthStats?.[mk];
      const title = stats
        ? `${compOffMonthYearLabel(mk)} · Earned ${fmtCell(stats.earned)} · Used ${fmtCell(stats.used)} · Expired ${fmtCell(stats.expired)} · Available to Apply ${fmtCell(stats.available)}`
        : `${compOffMonthYearLabel(mk)} available to apply`;
      return (
        <span title={title} className="tabular-nums">
          {fmtCell(row.monthBalances?.[mk])}
        </span>
      );
    },
    [canEditBalances, editDrafts, editSaving, editableMonthKeys, editingCode, setMonthDraft]
  );

  const columns = useMemo(() => {
    const base = [
      {
        key: "empCode",
        label: "Code",
        className: "whitespace-nowrap font-mono text-[11px]",
        headerRender: () => sortableHeader("empCode", "Code"),
      },
      {
        key: "employeeName",
        label: "Employee",
        className: "min-w-[140px]",
        headerRender: () => sortableHeader("employeeName", "Employee"),
      },
      {
        key: "department",
        label: "Department",
        className: "whitespace-nowrap",
        headerRender: () => sortableHeader("department", "Department"),
      },
    ];

    for (const mk of monthKeys) {
      const colKey = `m_${mk}`;
      const isCurrentMonth = mk === currentMonthKey;
      base.push({
        key: colKey,
        label: compOffMonthLabel(mk),
        className: `text-center tabular-nums min-w-[2.5rem] ${
          isCurrentMonth ? "text-gray-900 font-medium" : "text-gray-900"
        }`,
        headerRender: () => sortableHeader(colKey, compOffMonthLabel(mk), "center"),
        render: (r) => renderMonthCell(r, mk),
      });
    }

    if (canEditBalances) {
      base.push({
        key: "actions",
        label: "Actions",
        className: "whitespace-nowrap min-w-[100px]",
        render: (r) => {
          if (editingCode === r.empCode) {
            return (
              <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => saveEdit(r)}
                  disabled={!r.empCode || editSaving}
                  className="text-[11px] font-semibold text-emerald-700 hover:underline disabled:opacity-50"
                >
                  {editSaving ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  onClick={cancelEdit}
                  disabled={editSaving}
                  className="text-[11px] font-semibold text-gray-600 hover:underline disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            );
          }
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                startEdit(r);
              }}
              disabled={!r.empCode || tableLoading || !!editingCode}
              className="text-[11px] font-semibold text-accent hover:underline disabled:opacity-50"
            >
              Edit
            </button>
          );
        },
      });
    }

    return base;
  }, [
    canEditBalances,
    cancelEdit,
    currentMonthKey,
    editSaving,
    editingCode,
    monthKeys,
    renderMonthCell,
    saveEdit,
    sortableHeader,
    startEdit,
    tableLoading,
  ]);

  return (
    <SectionCard
      title={`C/O Balances (${year})`}
      className="mt-4"
      right={
        <span className="text-[11px] text-ink-muted max-w-xs text-right hidden sm:inline">
          Click a row to see earned-date boxes for that employee.
        </span>
      }
    >
      <p className="text-xs text-gray-600 mb-3">
        Each month shows <strong>Available to Apply</strong> for C/O <strong>earned in that month</strong> (same
        credit ledger as the detail view). Hover a cell for Earned / Used / Expired / Available. Marking CO reduces
        that month&apos;s available value; credits are not copied into later months. Unused amounts expire 2 months
        after the earning date unless the employee is set to never expire. System earning still starts from{" "}
        <strong>{compOffMonthYearLabel(cutoffLabel)}</strong>. Click an employee row to open each earned-date box.
        {canEditBalances ? (
          <>
            {" "}
            <strong>Edit</strong> opens text boxes for all 12 months, then <strong>Save</strong>.
          </>
        ) : null}
      </p>

      {error ? (
        <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {error}
        </div>
      ) : null}

      <FilterBar>
        <div className="flex flex-col gap-0.5">
          <label className="text-[10px] font-semibold text-gray-500 uppercase">Search</label>
          <TinyInput
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Code, name, department…"
            className="min-w-[240px]"
          />
        </div>
        <div className="flex flex-col gap-0.5">
          <label className="text-[10px] font-semibold text-gray-500 uppercase">Department</label>
          <TinySelect
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="min-w-[160px]"
          >
            <option value="">All</option>
            {departmentOptions.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </TinySelect>
        </div>
        <div className="flex flex-col gap-0.5">
          <label className="text-[10px] font-semibold text-gray-500 uppercase">Year</label>
          <TinyInput
            type="number"
            value={year}
            onChange={(e) => onYearChange(Number(e.target.value))}
            className="w-[100px]"
          />
        </div>
        <button
          type="button"
          onClick={loadSummary}
          disabled={tableLoading}
          className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold disabled:opacity-60 self-end"
        >
          Refresh
        </button>
      </FilterBar>

      <div className="mt-3 overflow-x-auto">
        {tableLoading ? (
          <div className="py-10 text-center text-xs text-gray-500">Loading C/O balances…</div>
        ) : pagedRows.length === 0 ? (
          <div className="py-10 text-center text-xs text-gray-500">No employees match the current filters.</div>
        ) : (
          <DenseTable
            columns={columns}
            rows={pagedRows}
            rowKey="empCode"
            scrollMaxHeight="calc(100dvh - 20rem)"
            onRowClick={selectEmployee}
            activeRowId={selectedEmp?.empCode || null}
          />
        )}
      </div>

      <Modal
        open={!!selectedEmp}
        onClose={() => setSelectedEmp(null)}
        title={
          selectedEmp
            ? `C/O earned dates · ${selectedEmp.employeeName || "—"} (${selectedEmp.empCode})`
            : "C/O earned dates"
        }
        widthClass="max-w-4xl"
      >
        <p className="text-[11px] text-ink-muted mb-3">
          One box per day a compensatory off was earned in {year}. Status: Available, Used, or Expired.
        </p>
        {creditsError ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {creditsError}
          </div>
        ) : null}
        {creditsLoading ? (
          <div className="py-8 text-center text-xs text-gray-500">Loading earned C/O dates…</div>
        ) : creditRows.length === 0 && !creditsError ? (
          <div className="py-8 text-center text-xs text-gray-500">
            No C/O credits earned in {year} for this employee.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {creditRows.map((c) => {
              const status = c.displayStatus || "Available";
              const earned = Number(c.creditAmount || 0);
              const remaining = Number(c.remainingAmount || 0);
              return (
                <div
                  key={c.id}
                  className={`rounded-lg border px-2.5 py-2 shadow-sm ${coffBoxTone(status)}`}
                  title={
                    c.expiryDate
                      ? `Expires ${formatDateDdMmYyyy(c.expiryDate)} · Remaining ${fmtCell(remaining)}`
                      : undefined
                  }
                >
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Earned date</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums text-ink-strong">
                    {c.earnedDate ? formatDateDdMmYyyy(c.earnedDate) : "—"}
                  </p>
                  <p className="mt-1.5 text-xs font-medium text-ink-strong">
                    CO earned · <span className="tabular-nums">{fmtCell(earned)}</span>
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <StatusChip label={status} severity={coffStatusSeverity(status)} />
                    {status === "Available" && remaining !== earned ? (
                      <span className="text-[10px] text-ink-muted tabular-nums">Left {fmtCell(remaining)}</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-600">
        <span>
          {sortedRows.length} employee(s) · C/O data from {compOffMonthYearLabel(cutoffLabel)} onward
          {editingCode ? ` · Editing ${editingCode}` : ""}
        </span>
        <div className="flex items-center gap-2">
          <TinySelect value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className="w-[100px]">
            {PAGE_SIZE_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s} / page
              </option>
            ))}
          </TinySelect>
          <button
            type="button"
            disabled={currentPage <= 1 || !!editingCode}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="h-7 px-2 rounded border border-gray-300 bg-white disabled:opacity-50"
          >
            Prev
          </button>
          <span>
            Page {currentPage} / {totalPages}
          </span>
          <button
            type="button"
            disabled={currentPage >= totalPages || !!editingCode}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="h-7 px-2 rounded border border-gray-300 bg-white disabled:opacity-50"
          >
            Next
          </button>
        </div>
      </div>
    </SectionCard>
  );
}
