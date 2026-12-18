import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import {
  SectionCard,
  DenseTable,
  FilterBar,
  Modal,
  TinyInput,
  TinySelect,
  StatusChip,
} from "../../../components/erpUi";
import { supabase } from "../../../lib/supabase";
import { toast } from "../../../lib/toast";
import { useAuth } from "../../../contexts/AuthContext";
import { fetchActiveEmployees, fetchInactiveEmployeesWithDateOfLeaving, isInactiveEmployeeVisibleOnLeaveLedger, normalizeAttendanceEmpCode } from "../../../lib/attendanceDaily";
import { downloadLeaveBalanceSampleSheet, ledgerDisplayRowToEditForm } from "../../../lib/leaveLedgerExcel";
import { LeaveBalanceImportModal } from "./LeaveBalanceImportModal";
import EmployeeCoBalanceTab from "./EmployeeCoBalanceTab";
import { canEditLeaveBalances } from "./leaveBalanceAccess";
import {
  DEFAULT_ANNUAL_ENTITLEMENTS,
  buildLeaveBalanceDbRow,
  fetchLeaveBalancesForYear,
  fetchLeaveUsageBreakdownForLeaveManagement,
  fetchPlEncashPrefs,
  fetchPlUsedDatesForEmployee,
  fetchUsedLeaveDatesForEmployee,
  getUsedLeaveForMonth,
  getUsedLeaveThroughMonth,
  formatLeaveBalanceError,
  getLeaveCarryForwardRules,
  mergeSavedLeaveBalanceRow,
  syncLiveLeaveUsageFromRegister,
  subscribeLeaveUsageRealtime,
  upsertLeaveBalanceYearly,
  upsertLeaveCarryForwardRules,
  upsertPlEncashPrefs,
} from "../../../lib/leaveManagement";
import { isSupabaseRealtimeEnabled } from "../../../lib/supabaseConfig";
import { formatDateDdMmYyyy } from "../../../utils/dateDisplay";

const YEAR_DEFAULT = new Date().getFullYear();
const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
const LEDGER_MONTH_OPTIONS = [
  { value: "", label: "All months" },
  { value: "1", label: "January" },
  { value: "2", label: "February" },
  { value: "3", label: "March" },
  { value: "4", label: "April" },
  { value: "5", label: "May" },
  { value: "6", label: "June" },
  { value: "7", label: "July" },
  { value: "8", label: "August" },
  { value: "9", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
];

function parseLedgerMonth(value) {
  const month = Number(value);
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : 0;
}

function leaveLedgerAsOfDate(year, month) {
  if (!month) return new Date();
  const lastDay = new Date(Number(year), Number(month), 0);
  return Number.isNaN(lastDay.getTime()) ? new Date() : lastDay;
}

function ledgerMonthLabel(month) {
  return LEDGER_MONTH_OPTIONS.find((opt) => Number(opt.value) === Number(month))?.label || "";
}

function fmtUsedDays(v) {
  if (v == null) return "—";
  const n = Number(v || 0);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "—";
}

function usedLeaveBoxTone() {
  return "border-rose-200 bg-rose-50/80";
}
const LEAVE_TABS = [
  { id: "overview", label: "Overview & Rules" },
  { id: "ledger", label: "Yearly Balance Ledger" },
  { id: "coff", label: "C/O Balances" },
  { id: "encash", label: "PL Encashment Preferences" },
];

const LEDGER_SUB_TABS = [
  { id: "opening", label: "Opening" },
  { id: "used", label: "Used" },
  { id: "balance", label: "Balance" },
];

const LEDGER_LEAVE_TYPES = [
  { key: "cl", label: "CL", opening: "opening_cl", used: "used_cl", balance: "unused_cl" },
  { key: "pl", label: "PL", opening: "opening_pl", used: "used_pl", balance: "unused_pl" },
  { key: "sl", label: "SL", opening: "opening_sl", used: "used_sl", balance: "unused_sl" },
  { key: "sbel", label: "S BeL", opening: "opening_sbel", used: "used_sbel", balance: "unused_sbel" },
  { key: "spla", label: "SPLA", opening: "opening_spla", used: "used_spla", balance: "unused_spla" },
  { key: "splb", label: "SPLB", opening: "opening_splb", used: "used_splb", balance: "unused_splb" },
  { key: "splm", label: "SPLM", opening: "opening_splm", used: "used_splm", balance: "unused_splm" },
  { key: "coff", label: "C/OFF", opening: "opening_coff", used: "used_coff", balance: "unused_coff" },
  { key: "paternity", label: "Paternity", opening: "opening_paternity", used: "used_paternity", balance: "unused_paternity" },
];

const LEDGER_TAB_PREFIX = {
  opening: "opening",
  used: "used",
  balance: "balance",
};

const LEDGER_TAB_FIELD_KEYS = {
  opening: LEDGER_LEAVE_TYPES.map((t) => `opening_${t.key}`),
  used: LEDGER_LEAVE_TYPES.map((t) => `used_${t.key}`),
  balance: LEDGER_LEAVE_TYPES.map((t) => `balance_${t.key}`),
};

function mapLedgerLeaveFields(b = {}) {
  const out = {};
  for (const t of LEDGER_LEAVE_TYPES) {
    const opening = t.opening ? Number(b[t.opening] ?? 0) : 0;
    const used = t.used ? Number(b[t.used] ?? 0) : 0;
    out[`opening_${t.key}`] = opening;
    out[`used_${t.key}`] = used;
    out[`balance_${t.key}`] = t.balance ? Math.max(0, opening - used) : 0;
  }
  return out;
}

function fmtNum(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return "0";
  return Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : n.toFixed(1);
}

function ledgerDraftFromRow(row, tabId) {
  const prefix = LEDGER_TAB_PREFIX[tabId] || "opening";
  const draft = {};
  for (const t of LEDGER_LEAVE_TYPES) {
    draft[`${prefix}_${t.key}`] = Number(row[`${prefix}_${t.key}`] ?? 0);
  }
  return draft;
}

function ledgerSavePayloadFromDraft(row, draft, tabId, existingBalance = {}) {
  const payload = {
    ...ledgerDisplayRowToEditForm(row),
    pl_entitlement: Number(
      existingBalance.pl_entitlement ?? row.pl_entitlement ?? DEFAULT_ANNUAL_ENTITLEMENTS.PL
    ),
    sl_entitlement: Number(
      existingBalance.sl_entitlement ?? row.sl_entitlement ?? DEFAULT_ANNUAL_ENTITLEMENTS.SL
    ),
    cl_entitlement: Number(
      existingBalance.cl_entitlement ?? row.cl_entitlement ?? DEFAULT_ANNUAL_ENTITLEMENTS.CL
    ),
    opening_sbel: Number(existingBalance.opening_sbel ?? row.opening_sbel ?? 0),
    opening_spla: Number(existingBalance.opening_spla ?? row.opening_spla ?? 0),
    opening_splb: Number(existingBalance.opening_splb ?? row.opening_splb ?? 0),
    opening_splm: Number(existingBalance.opening_splm ?? row.opening_splm ?? 0),
    opening_coff: Number(existingBalance.opening_coff ?? row.opening_coff ?? 0),
    opening_paternity: Number(existingBalance.opening_paternity ?? row.opening_paternity ?? 0),
    used_sbel: Number(existingBalance.used_sbel ?? row.used_sbel ?? 0),
    used_spla: Number(existingBalance.used_spla ?? row.used_spla ?? 0),
    used_splb: Number(existingBalance.used_splb ?? row.used_splb ?? 0),
    used_splm: Number(existingBalance.used_splm ?? row.used_splm ?? 0),
    used_coff: Number(existingBalance.used_coff ?? row.used_coff ?? 0),
    used_paternity: Number(existingBalance.used_paternity ?? row.used_paternity ?? 0),
  };

  const prefix = LEDGER_TAB_PREFIX[tabId] || "opening";
  for (const t of LEDGER_LEAVE_TYPES) {
    const displayKey = `${prefix}_${t.key}`;
    if (draft[displayKey] === undefined || draft[displayKey] === "") continue;
    const val = Number(draft[displayKey]);
    if (!Number.isFinite(val)) continue;

    if (tabId === "opening" && t.opening) {
      payload[t.opening] = val;
    } else if (tabId === "used" && t.used) {
      payload[t.used] = val;
    } else if (tabId === "balance" && t.opening && t.used) {
      const usedVal = Number(payload[t.used] ?? row[`used_${t.key}`] ?? 0);
      payload[t.opening] = usedVal + val;
    }
  }

  return payload;
}

function MetricCard({ label, value, hint, tone = "bg-white" }) {
  return (
    <div className={`rounded-xl border border-gray-200 px-3 py-2.5 ${tone}`}>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums text-gray-900">{value}</p>
      {hint ? <p className="mt-1 text-[11px] text-gray-500">{hint}</p> : null}
    </div>
  );
}

function Pager({
  totalRows,
  pageSize,
  page,
  onPageChange,
  onPageSizeChange,
  label = "rows",
}) {
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const current = Math.min(page, totalPages);
  const from = totalRows ? (current - 1) * pageSize + 1 : 0;
  const to = Math.min(current * pageSize, totalRows);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50/70 px-3 py-2">
      <span className="text-[11px] text-gray-600">
        Showing {from}-{to} of {totalRows} {label}
      </span>
      <div className="flex items-center gap-2">
        <TinySelect value={pageSize} onChange={(e) => onPageSizeChange(Number(e.target.value))} className="w-[110px]">
          {PAGE_SIZE_OPTIONS.map((size) => (
            <option key={size} value={size}>
              {size} / page
            </option>
          ))}
        </TinySelect>
        <button
          type="button"
          onClick={() => onPageChange(1)}
          disabled={current <= 1}
          className="h-8 px-2 rounded border border-gray-300 bg-white text-xs disabled:opacity-50"
        >
          First
        </button>
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, current - 1))}
          disabled={current <= 1}
          className="h-8 px-3 rounded border border-gray-300 bg-white text-xs disabled:opacity-50"
        >
          Prev
        </button>
        <span className="text-[11px] text-gray-700">
          Page {current} / {totalPages}
        </span>
        <button
          type="button"
          onClick={() => onPageChange(Math.min(totalPages, current + 1))}
          disabled={current >= totalPages}
          className="h-8 px-3 rounded border border-gray-300 bg-white text-xs disabled:opacity-50"
        >
          Next
        </button>
        <button
          type="button"
          onClick={() => onPageChange(totalPages)}
          disabled={current >= totalPages}
          className="h-8 px-2 rounded border border-gray-300 bg-white text-xs disabled:opacity-50"
        >
          Last
        </button>
      </div>
    </div>
  );
}

export function EmployeeLeaveManagementPage() {
  const { userProfile, user } = useAuth();
  const canEditBalances = canEditLeaveBalances(userProfile, user);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState("overview");

  const [year, setYear] = useState(YEAR_DEFAULT);
  const [ledgerMonth, setLedgerMonth] = useState("");
  const selectedLedgerMonth = parseLedgerMonth(ledgerMonth);

  const [employees, setEmployees] = useState([]);
  const [inactiveEmployees, setInactiveEmployees] = useState([]);
  const [rules, setRules] = useState({
    pl_carry_forward_max: 7,
    sl_carry_forward_max: 8,
    cl_carry_forward_max: 0,
  });

  const [plEncashPrefs, setPlEncashPrefs] = useState({});
  const [balances, setBalances] = useState([]);
  const [registerUsageByCode, setRegisterUsageByCode] = useState({});
  const [registerUsageByEmpMonth, setRegisterUsageByEmpMonth] = useState({});

  const [search, setSearch] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [encashPage, setEncashPage] = useState(1);
  const [encashPageSize, setEncashPageSize] = useState(25);
  const [balancesPage, setBalancesPage] = useState(1);
  const [balancesPageSize, setBalancesPageSize] = useState(25);
  const [ledgerSubTab, setLedgerSubTab] = useState("opening");
  const [ledgerSort, setLedgerSort] = useState({ key: "empCode", direction: "asc" });
  const [ledgerEditingId, setLedgerEditingId] = useState(null);
  const [ledgerEditDraft, setLedgerEditDraft] = useState({});
  const ledgerEditDraftRef = useRef({});
  const [ledgerEditSaving, setLedgerEditSaving] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [realtimeLive, setRealtimeLive] = useState(false);
  const [usedDatesPopup, setUsedDatesPopup] = useState(null);
  const [usedDateRows, setUsedDateRows] = useState([]);
  const [usedPlGroups, setUsedPlGroups] = useState([]);
  const [usedDatesTotal, setUsedDatesTotal] = useState(0);
  const [usedDatesLoading, setUsedDatesLoading] = useState(false);
  const [usedDatesError, setUsedDatesError] = useState("");

  const loadBalances = useCallback(async ({ syncUsage = false, showLoading = syncUsage } = {}) => {
    try {
      if (showLoading) setLoading(true);
      setError("");
      const [rows, usage] = await Promise.all([
        fetchLeaveBalancesForYear(supabase, year),
        fetchLeaveUsageBreakdownForLeaveManagement(supabase, year),
      ]);
      setBalances(rows || []);
      setRegisterUsageByCode(usage?.yearTotals || {});
      setRegisterUsageByEmpMonth(usage?.byEmpMonth || {});
      // Used/unused only — never runs carry-forward / encash year-close logic.
      // Do this after the ledger is on screen so a slow upsert cannot blank the page.
      if (syncUsage) {
        try {
          await syncLiveLeaveUsageFromRegister(supabase, year);
          const [syncedRows, syncedUsage] = await Promise.all([
            fetchLeaveBalancesForYear(supabase, year),
            fetchLeaveUsageBreakdownForLeaveManagement(supabase, year),
          ]);
          setBalances(syncedRows || []);
          setRegisterUsageByCode(syncedUsage?.yearTotals || {});
          setRegisterUsageByEmpMonth(syncedUsage?.byEmpMonth || {});
        } catch (syncErr) {
          console.warn("Live leave usage sync skipped:", syncErr);
        }
      }
    } catch (e) {
      setError(formatLeaveBalanceError(e) || "Failed to load balances");
    } finally {
      if (showLoading) setLoading(false);
    }
  }, [year]);

  // Soft refresh for realtime (no full-year recount — avoids sync ↔ realtime loops).
  const reloadBalances = useCallback(
    () => loadBalances({ syncUsage: false, showLoading: false }),
    [loadBalances]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [emps, inactiveEmps, r, prefs] = await Promise.all([
          fetchActiveEmployees(supabase),
          fetchInactiveEmployeesWithDateOfLeaving(supabase),
          getLeaveCarryForwardRules(supabase),
          fetchPlEncashPrefs(supabase),
        ]);
        if (cancelled) return;

        setEmployees(emps || []);
        setInactiveEmployees(inactiveEmps || []);
        setRules({
          pl_carry_forward_max: Number(r.pl_carry_forward_max || 0),
          sl_carry_forward_max: Number(r.sl_carry_forward_max || 0),
          cl_carry_forward_max: Number(r.cl_carry_forward_max || 0),
        });
        setPlEncashPrefs(prefs || {});
      } catch (e) {
        if (!cancelled) setError(e?.message || "Failed to load leave management data");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (cancelled) return;
      await loadBalances({ syncUsage: false });
    })();
    return () => {
      cancelled = true;
    };
  }, [loadBalances]);

  useEffect(() => {
    setLedgerEditingId(null);
    setLedgerEditDraft({});
    ledgerEditDraftRef.current = {};
  }, [ledgerSubTab, year, ledgerMonth]);

  useEffect(() => {
    if (ledgerEditingId) return undefined;
    const unsubscribe = subscribeLeaveUsageRealtime(() => reloadBalances(), { year });
    setRealtimeLive(isSupabaseRealtimeEnabled());
    return () => {
      unsubscribe();
    };
  }, [ledgerEditingId, reloadBalances, year]);

  const saveRules = useCallback(async () => {
    setLoading(true);
    try {
      await upsertLeaveCarryForwardRules(supabase, {
        pl_carry_forward_max: Number(rules.pl_carry_forward_max),
        sl_carry_forward_max: Number(rules.sl_carry_forward_max),
      });
      const r = await getLeaveCarryForwardRules(supabase);
      setRules({
        pl_carry_forward_max: Number(r.pl_carry_forward_max || 0),
        sl_carry_forward_max: Number(r.sl_carry_forward_max || 0),
        cl_carry_forward_max: Number(r.cl_carry_forward_max || 0),
      });
      toast.success("Carry-forward rules saved.");
    } catch (e) {
      toast.error(e?.message || "Could not save carry forward rules");
    } finally {
      setLoading(false);
    }
  }, [rules.pl_carry_forward_max, rules.sl_carry_forward_max]);

  const savePrefs = useCallback(async () => {
    setLoading(true);
    try {
      await upsertPlEncashPrefs(supabase, plEncashPrefs);
      toast.success("PL encash preferences saved.");
    } catch (e) {
      toast.error(e?.message || "Could not save PL encash preferences");
    } finally {
      setLoading(false);
    }
  }, [plEncashPrefs]);

  const departmentOptions = useMemo(() => {
    const set = new Set();
    for (const e of [...(employees || []), ...(inactiveEmployees || [])]) {
      const d = String(e.department || "").trim();
      if (d) set.add(d);
    }
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }, [employees, inactiveEmployees]);

  /** Encash / sample sheets stay active-only. */
  const filteredEmployees = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (employees || []).filter((e) => {
      if (departmentFilter && String(e.department || "").trim() !== departmentFilter) return false;
      if (!needle) return true;
      const hay = [e.employeeName, e.empCode, e.employeeId, e.department].join(" ").toLowerCase();
      return hay.includes(needle);
    });
  }, [employees, search, departmentFilter]);

  /**
   * Yearly Balance Ledger: active + inactive through the calendar month after date of leaving
   * (hidden from the second month after leaving onward).
   */
  const ledgerEmployees = useMemo(() => {
    const activeCodes = new Set(
      (employees || []).map((e) => normalizeAttendanceEmpCode(e.empCode)).filter(Boolean)
    );
    const visibleInactive = (inactiveEmployees || [])
      .filter((e) => {
        const code = normalizeAttendanceEmpCode(e.empCode);
        if (!code || activeCodes.has(code)) return false;
        return isInactiveEmployeeVisibleOnLeaveLedger(
          e.dateOfLeaving,
          year,
          leaveLedgerAsOfDate(year, selectedLedgerMonth)
        );
      })
      .map((e) => ({ ...e, masterStatus: "Inactive" }));
    return [
      ...(employees || []).map((e) => ({ ...e, masterStatus: "Active" })),
      ...visibleInactive,
    ];
  }, [employees, inactiveEmployees, year, selectedLedgerMonth]);

  const filteredLedgerEmployees = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (ledgerEmployees || []).filter((e) => {
      if (departmentFilter && String(e.department || "").trim() !== departmentFilter) return false;
      if (!needle) return true;
      const hay = [e.employeeName, e.empCode, e.employeeId, e.department].join(" ").toLowerCase();
      return hay.includes(needle);
    });
  }, [ledgerEmployees, search, departmentFilter]);

  const balanceByCode = useMemo(() => {
    const out = {};
    for (const b of balances || []) {
      const code = normalizeAttendanceEmpCode(b.employee_code);
      if (!code) continue;
      out[code] = b;
    }
    return out;
  }, [balances]);

  const encashRows = useMemo(
    () =>
      filteredEmployees.map((e) => {
        const code = normalizeAttendanceEmpCode(e.empCode);
        return {
          id: code,
          empCode: code,
          employeeName: e.employeeName || "",
          encash_pl_on_carry_forward: !!plEncashPrefs[code],
        };
      }),
    [filteredEmployees, plEncashPrefs]
  );

  const balancesRows = useMemo(() => {
    // Active + inactive still within leaving month + 1 for the selected year/month.
    return (filteredLedgerEmployees || [])
      .map((e) => {
        const code = normalizeAttendanceEmpCode(e.empCode);
        if (!code) return null;
        const stored = balanceByCode[code] || {};
        const liveUsed = registerUsageByCode[code] || {};
        const yearUsed = {
          used_pl: Number(liveUsed.used_pl ?? stored.used_pl ?? 0),
          used_sl: Number(liveUsed.used_sl ?? stored.used_sl ?? 0),
          used_cl: Number(liveUsed.used_cl ?? stored.used_cl ?? 0),
          used_sbel: Number(liveUsed.used_sbel ?? stored.used_sbel ?? 0),
          used_spla: Number(liveUsed.used_spla ?? stored.used_spla ?? 0),
          used_splb: Number(liveUsed.used_splb ?? stored.used_splb ?? 0),
          used_splm: Number(liveUsed.used_splm ?? stored.used_splm ?? 0),
          used_coff: Number(liveUsed.used_coff ?? stored.used_coff ?? 0),
          used_paternity: Number(liveUsed.used_paternity ?? stored.used_paternity ?? 0),
        };
        const displayUsed = selectedLedgerMonth
          ? getUsedLeaveForMonth(registerUsageByEmpMonth, code, selectedLedgerMonth)
          : yearUsed;
        const balanceUsed = selectedLedgerMonth
          ? getUsedLeaveThroughMonth(registerUsageByEmpMonth, code, selectedLedgerMonth)
          : yearUsed;
        const usedFields = mapLedgerLeaveFields({ ...stored, ...displayUsed });
        const balanceFields = mapLedgerLeaveFields({ ...stored, ...balanceUsed });
        const b = { ...stored, ...displayUsed };
        return {
          id: code || e.empCode || e.employeeId || e.employeeName || "unknown-employee",
          empCode: code || e.empCode,
          employeeName: e.employeeName,
          department: e.department || "",
          masterStatus: e.masterStatus || "Active",
          dateOfLeaving: e.dateOfLeaving || "",
          ...usedFields,
          balance_cl: balanceFields.balance_cl,
          balance_pl: balanceFields.balance_pl,
          balance_sl: balanceFields.balance_sl,
          balance_sbel: balanceFields.balance_sbel,
          balance_spla: balanceFields.balance_spla,
          balance_splb: balanceFields.balance_splb,
          balance_splm: balanceFields.balance_splm,
          balance_coff: balanceFields.balance_coff,
          balance_paternity: balanceFields.balance_paternity,
          opening_pl: b.opening_pl ?? 0,
          used_pl: b.used_pl ?? 0,
          carried_pl: b.carried_pl ?? 0,
          expired_pl: b.expired_pl ?? 0,
          encashed_pl: b.encashed_pl ?? 0,
          opening_sl: b.opening_sl ?? 0,
          used_sl: b.used_sl ?? 0,
          carried_sl: b.carried_sl ?? 0,
          expired_sl: b.expired_sl ?? 0,
          opening_cl: b.opening_cl ?? 0,
          used_cl: b.used_cl ?? 0,
          carried_cl: b.carried_cl ?? 0,
          expired_cl: b.expired_cl ?? 0,
        };
      })
      .filter(Boolean)
      .sort((a, b) => String(a.empCode || "").localeCompare(String(b.empCode || ""), undefined, { numeric: true }));
  }, [filteredLedgerEmployees, balanceByCode, registerUsageByCode, registerUsageByEmpMonth, selectedLedgerMonth]);

  const ledgerRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const tabFields = LEDGER_TAB_FIELD_KEYS[ledgerSubTab] || [];
    const filtered = !needle
      ? balancesRows
      : balancesRows.filter((row) => {
          const hay = [row.empCode, row.employeeName, row.department, ...tabFields.map((k) => row[k])]
            .join(" ")
            .toLowerCase();
          return hay.includes(needle);
        });

    const toSortValue = (row, key) => {
      if (key === "empCode" || key === "employeeName" || key === "department") {
        return String(row[key] || "").toLowerCase();
      }
      return Number(row[key] || 0);
    };

    const sorted = [...filtered].sort((a, b) => {
      const av = toSortValue(a, ledgerSort.key);
      const bv = toSortValue(b, ledgerSort.key);
      if (av === bv) return 0;
      if (typeof av === "number" && typeof bv === "number") {
        return ledgerSort.direction === "asc" ? av - bv : bv - av;
      }
      return ledgerSort.direction === "asc"
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av));
    });

    return sorted;
  }, [balancesRows, search, ledgerSort, ledgerSubTab]);

  const encashTotalPages = Math.max(1, Math.ceil(encashRows.length / encashPageSize));
  const encashCurrentPage = Math.min(encashPage, encashTotalPages);
  const encashStartIndex = (encashCurrentPage - 1) * encashPageSize;
  const encashPageRows = encashRows.slice(encashStartIndex, encashStartIndex + encashPageSize);
  const encashFrom = encashRows.length ? encashStartIndex + 1 : 0;
  const encashTo = Math.min(encashStartIndex + encashPageSize, encashRows.length);

  const balancesTotalPages = Math.max(1, Math.ceil(ledgerRows.length / balancesPageSize));
  const balancesCurrentPage = Math.min(balancesPage, balancesTotalPages);
  const balancesStartIndex = (balancesCurrentPage - 1) * balancesPageSize;
  const balancesPageRows = ledgerRows.slice(balancesStartIndex, balancesStartIndex + balancesPageSize);
  const balancesFrom = ledgerRows.length ? balancesStartIndex + 1 : 0;
  const balancesTo = Math.min(balancesStartIndex + balancesPageSize, ledgerRows.length);

  const totalEncashSelected = useMemo(
    () => Object.values(plEncashPrefs || {}).filter(Boolean).length,
    [plEncashPrefs]
  );

  useEffect(() => {
    setEncashPage(1);
    setBalancesPage(1);
  }, [search, departmentFilter, year, ledgerMonth, encashPageSize, balancesPageSize]);

  useEffect(() => {
    setBalancesPage(1);
  }, [ledgerSort.key, ledgerSort.direction, ledgerSubTab]);

  useEffect(() => {
    const validKeys = new Set([
      "empCode",
      "employeeName",
      "department",
      ...(LEDGER_TAB_FIELD_KEYS[ledgerSubTab] || []),
    ]);
    if (!validKeys.has(ledgerSort.key)) {
      setLedgerSort({ key: "empCode", direction: "asc" });
    }
  }, [ledgerSubTab, ledgerSort.key]);

  const toggleLedgerSort = useCallback((key) => {
    setLedgerSort((prev) => {
      if (prev.key === key) {
        return { key, direction: prev.direction === "asc" ? "desc" : "asc" };
      }
      return { key, direction: "asc" };
    });
  }, []);

  const sortLabel = useCallback(
    (label, key) => (
      <button type="button" onClick={() => toggleLedgerSort(key)} className="inline-flex items-center gap-1 hover:text-gray-900">
        <span>{label}</span>
        <span className="text-[10px] text-gray-500">
          {ledgerSort.key === key ? (ledgerSort.direction === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    ),
    [ledgerSort.direction, ledgerSort.key, toggleLedgerSort]
  );

  const startLedgerEdit = useCallback((row) => {
    const draft = ledgerDraftFromRow(row, ledgerSubTab);
    ledgerEditDraftRef.current = draft;
    setLedgerEditingId(row.id);
    setLedgerEditDraft(draft);
  }, [ledgerSubTab]);

  const cancelLedgerEdit = useCallback(() => {
    setLedgerEditingId(null);
    setLedgerEditDraft({});
    ledgerEditDraftRef.current = {};
  }, []);

  const updateLedgerDraftField = useCallback((fieldKey, value) => {
    setLedgerEditDraft((prev) => {
      const next = { ...prev, [fieldKey]: value };
      ledgerEditDraftRef.current = next;
      return next;
    });
  }, []);

  const saveLedgerEdit = useCallback(
    async (row) => {
      setLedgerEditSaving(true);
      try {
        const code = normalizeAttendanceEmpCode(row.empCode);
        const payload = ledgerSavePayloadFromDraft(
          row,
          ledgerEditDraftRef.current,
          ledgerSubTab,
          balanceByCode[code] || {}
        );
        await upsertLeaveBalanceYearly(supabase, payload, year, { skipEntitlementRecalc: true });
        const savedRow = buildLeaveBalanceDbRow(payload, year);
        if (savedRow) {
          setBalances((prev) => mergeSavedLeaveBalanceRow(prev, savedRow));
        }
        setLedgerEditingId(null);
        setLedgerEditDraft({});
        ledgerEditDraftRef.current = {};
        toast.success("Ledger row saved.");
      } catch (e) {
        toast.error(formatLeaveBalanceError(e));
      } finally {
        setLedgerEditSaving(false);
      }
    },
    [balanceByCode, ledgerSubTab, year]
  );

  const openUsedLeaveDates = useCallback(
    async (row, leaveType) => {
      const empCode = normalizeAttendanceEmpCode(row?.empCode);
      if (!empCode || !leaveType?.key) return;
      const expectedUsed = Number(
        leaveType.key === "pl" ? row.used_pl ?? row[leaveType.used] ?? 0 : row[leaveType.used] ?? 0
      );
      setUsedDatesPopup({
        empCode,
        employeeName: row.employeeName || "—",
        leaveTypeKey: leaveType.key,
        leaveTypeLabel: leaveType.label,
        expectedUsed: Number.isFinite(expectedUsed) ? expectedUsed : 0,
      });
      setUsedDateRows([]);
      setUsedPlGroups([]);
      setUsedDatesTotal(0);
      setUsedDatesError("");
      setUsedDatesLoading(true);
      try {
        if (leaveType.key === "pl") {
          const result = await fetchPlUsedDatesForEmployee(supabase, {
            year,
            empCode,
            month: selectedLedgerMonth || 0,
          });
          const entries = result?.entries || [];
          setUsedDateRows(entries);
          setUsedPlGroups(result?.groups || []);
          setUsedDatesTotal(Number(result?.totalDays || 0));
        } else {
          const rows = await fetchUsedLeaveDatesForEmployee(supabase, {
            year,
            empCode,
            leaveTypeKey: leaveType.key,
            month: selectedLedgerMonth || 0,
          });
          setUsedDateRows(rows || []);
          setUsedDatesTotal(
            (rows || []).reduce((sum, entry) => sum + Number(entry.days || 0), 0)
          );
        }
      } catch (e) {
        setUsedDatesError(formatLeaveBalanceError(e) || "Failed to load used leave dates");
        setUsedDateRows([]);
        setUsedPlGroups([]);
        setUsedDatesTotal(0);
      } finally {
        setUsedDatesLoading(false);
      }
    },
    [selectedLedgerMonth, year]
  );

  const closeUsedLeaveDates = useCallback(() => {
    setUsedDatesPopup(null);
    setUsedDateRows([]);
    setUsedPlGroups([]);
    setUsedDatesTotal(0);
    setUsedDatesError("");
    setUsedDatesLoading(false);
  }, []);

  const numCol = useCallback(
    (key, label, minW = "min-w-[100px]", { clickableUsed = false, leaveType = null } = {}) => ({
      key,
      label: sortLabel(label, key),
      render: (r) => {
        if (ledgerEditingId === r.id) {
          return (
            <input
              type="number"
              step="0.5"
              value={ledgerEditDraft[key] ?? ""}
              onChange={(e) => updateLedgerDraftField(key, e.target.value)}
              disabled={ledgerEditSaving}
              className="mx-auto block h-5 w-11 max-w-[44px] rounded border border-gray-300 px-0.5 text-[10px] leading-tight text-center tabular-nums"
            />
          );
        }
        const value = Number(r[key] ?? 0);
        if (clickableUsed && leaveType && value > 0) {
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void openUsedLeaveDates(r, leaveType);
              }}
              className="mx-auto inline-flex min-w-[2rem] items-center justify-center rounded px-1 text-[11px] font-semibold tabular-nums text-accent underline-offset-2 hover:bg-accent/10 hover:underline"
              title={`View ${leaveType.label} used dates`}
            >
              {fmtNum(value)}
            </button>
          );
        }
        return fmtNum(r[key]);
      },
      headerClassName: `!text-center ${minW}`,
      cellClassName: `text-center tabular-nums ${minW}`,
    }),
    [
      ledgerEditDraft,
      ledgerEditSaving,
      ledgerEditingId,
      openUsedLeaveDates,
      sortLabel,
      updateLedgerDraftField,
    ]
  );

  const ledgerEmployeeColumns = useMemo(
    () => [
      {
        key: "empCode",
        label: sortLabel("Employee code", "empCode"),
        render: (r) => r.empCode || "—",
        headerClassName: "min-w-[130px]",
        cellClassName: "min-w-[130px]",
      },
      {
        key: "employeeName",
        label: sortLabel("Employee", "employeeName"),
        render: (r) => (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>{r.employeeName || "—"}</span>
            {r.masterStatus === "Inactive" ? <StatusChip label="Inactive" severity="medium" /> : null}
          </span>
        ),
        headerClassName: "min-w-[220px]",
        cellClassName: "min-w-[220px]",
      },
      {
        key: "department",
        label: sortLabel("Department", "department"),
        render: (r) => r.department || "—",
        headerClassName: "min-w-[140px]",
        cellClassName: "min-w-[140px]",
      },
    ],
    [sortLabel]
  );

  const ledgerActionsColumn = useMemo(
    () => ({
      key: "actions",
      label: "Actions",
      headerClassName: "min-w-[120px]",
      cellClassName: "min-w-[120px]",
      render: (r) => {
        if (!canEditBalances) return <span className="text-[11px] text-gray-400">View only</span>;
        if (selectedLedgerMonth && ledgerSubTab !== "opening") {
          return <span className="text-[11px] text-gray-400">Month view</span>;
        }
        if (ledgerEditingId === r.id) {
          return (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => saveLedgerEdit(r)}
                disabled={!r.empCode || ledgerEditSaving}
                className="text-[11px] font-semibold text-emerald-700 hover:underline disabled:opacity-50"
              >
                {ledgerEditSaving ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={cancelLedgerEdit}
                disabled={ledgerEditSaving}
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
            onClick={() => startLedgerEdit(r)}
            disabled={!r.empCode || loading || importOpen || !!ledgerEditingId}
            className="text-[11px] font-semibold text-blue-700 hover:underline disabled:opacity-50"
          >
            Edit
          </button>
        );
      },
    }),
    [
      cancelLedgerEdit,
      canEditBalances,
      importOpen,
      ledgerEditSaving,
      ledgerEditingId,
      ledgerSubTab,
      loading,
      saveLedgerEdit,
      selectedLedgerMonth,
      startLedgerEdit,
    ]
  );

  const ledgerLeaveColumnsForTab = useCallback(
    (tabId) =>
      LEDGER_LEAVE_TYPES.filter((t) => t.key !== "coff").map((t) =>
        numCol(`${LEDGER_TAB_PREFIX[tabId]}_${t.key}`, t.label, "min-w-[72px]", {
          clickableUsed: tabId === "used",
          leaveType: t,
        })
      ),
    [numCol]
  );

  const plUsedDatesColumn = useMemo(
    () => ({
      key: "plUsedDates",
      label: "PL Used Dates",
      headerClassName: "min-w-[120px]",
      cellClassName: "min-w-[120px]",
      render: (r) => {
        const used = Number(r.used_pl ?? 0);
        if (!(used > 0)) return <span className="text-[11px] text-gray-400">—</span>;
        return (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void openUsedLeaveDates(r, { key: "pl", label: "PL", used: "used_pl" });
            }}
            className="text-[11px] font-semibold text-blue-700 hover:underline"
            title="View PL used dates"
          >
            View dates
          </button>
        );
      },
    }),
    [openUsedLeaveDates]
  );

  const ledgerColumnsByTab = useMemo(
    () => {
      const actions = canEditBalances ? [ledgerActionsColumn] : [];
      return {
        opening: [...ledgerEmployeeColumns, ...ledgerLeaveColumnsForTab("opening"), ...actions],
        used: [
          ...ledgerEmployeeColumns,
          ...ledgerLeaveColumnsForTab("used"),
          plUsedDatesColumn,
          ...actions,
        ],
        balance: [...ledgerEmployeeColumns, ...ledgerLeaveColumnsForTab("balance"), ...actions],
      };
    },
    [canEditBalances, ledgerActionsColumn, ledgerEmployeeColumns, ledgerLeaveColumnsForTab, plUsedDatesColumn]
  );

  const ledgerMonthName = ledgerMonthLabel(selectedLedgerMonth);
  const ledgerPeriodLabel = selectedLedgerMonth ? `${year} · ${ledgerMonthName}` : String(year);

  const ledgerTabDescriptions = {
    opening: canEditBalances
      ? "Opening leave balances by type. Inactive employees appear through the month after their leaving date. Click Edit on a row to change values inline, then Save."
      : "Opening leave balances by type (read-only). Inactive employees appear through the month after their leaving date.",
    used: selectedLedgerMonth
      ? `Leave days used in ${ledgerMonthName} ${year} (from the attendance register). Click a used total to see the dates. PL Used Dates lists each PL day, including half-days and multi-day applications. Inactive employees appear through the month after their leaving date.`
      : canEditBalances
      ? "Leave days used during the year. Click a used total to see the dates. PL Used Dates lists each PL day for that employee. Inactive employees appear through the month after their leaving date. Click Edit on a row to adjust values inline, then Save."
      : "Leave days used during the year (read-only; updates automatically from the attendance register). Click a used total to see the dates. PL Used Dates lists each PL day for that employee. Inactive employees appear through the month after their leaving date.",
    balance: selectedLedgerMonth
      ? `Leave remaining at the end of ${ledgerMonthName} ${year} (opening minus used from January through ${ledgerMonthName}). Inactive employees appear through the month after their leaving date.`
      : canEditBalances
      ? "Current leave balance by type. Inactive employees appear through the month after their leaving date. Click Edit to adjust balance inline (opening is updated to match)."
      : "Current leave balance by type (read-only). Inactive employees appear through the month after their leaving date.",
  };

  const handleImportComplete = useCallback(
    async () => {
      await reloadBalances();
    },
    [reloadBalances]
  );

  const downloadSampleSheet = useCallback(() => {
    const rows = filteredEmployees
      .filter((e) => e.employeeName || e.empCode)
      .map((e) => ({
        empCode: normalizeAttendanceEmpCode(e.empCode) || e.empCode || "",
        employeeName: e.employeeName || "",
        department: e.department || "",
      }));
    downloadLeaveBalanceSampleSheet(year, rows);
  }, [filteredEmployees, year]);

  const exportLedgerToExcel = useCallback(() => {
    const tabPrefix = LEDGER_TAB_PREFIX[ledgerSubTab] || "opening";
    const rows = ledgerRows.map((r) => {
      const out = {
        "Employee Code": r.empCode || "",
        Employee: r.employeeName || "",
        Department: r.department || "",
      };
      for (const t of LEDGER_LEAVE_TYPES) {
        out[t.label] = Number(r[`${tabPrefix}_${t.key}`] || 0);
      }
      return out;
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `Leave Ledger ${ledgerPeriodLabel}`);
    const monthSuffix = selectedLedgerMonth ? `-${String(selectedLedgerMonth).padStart(2, "0")}` : "";
    XLSX.writeFile(wb, `leave-balance-ledger-${year}${monthSuffix}-${ledgerSubTab}.xlsx`);
  }, [ledgerPeriodLabel, ledgerRows, ledgerSubTab, selectedLedgerMonth, year]);

  const balanceTotals = useMemo(
    () =>
      balancesRows.reduce(
        (acc, r) => {
          acc.carried_pl += Number(r.carried_pl || 0);
          acc.carried_sl += Number(r.carried_sl || 0);
          acc.expired_pl += Number(r.expired_pl || 0);
          acc.expired_sl += Number(r.expired_sl || 0);
          acc.encashed_pl += Number(r.encashed_pl || 0);
          return acc;
        },
        { carried_pl: 0, carried_sl: 0, expired_pl: 0, expired_sl: 0, encashed_pl: 0 }
      ),
    [balancesRows]
  );

  return (
    <div className="space-y-4">
      <SectionCard
        title={`Leave Management · ${year}`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            {activeTab !== "ledger" ? (
              <>
                <div className="flex flex-col gap-0.5">
                  <label className="text-[10px] font-semibold text-gray-500 uppercase">Year</label>
                  <TinyInput
                    type="number"
                    value={year}
                    onChange={(e) => setYear(Number(e.target.value))}
                    className="w-[100px]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setYear(YEAR_DEFAULT)}
                  disabled={loading}
                  className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold disabled:opacity-60"
                >
                  Current Year
                </button>
              </>
            ) : null}
            {realtimeLive ? <StatusChip label="Live" severity="info" /> : null}
            {!canEditBalances ? <StatusChip label="View only" severity="medium" /> : null}
            <StatusChip label="Auto-synced from register" severity="high" />
          </div>
        }
      >
        {error ? <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</div> : null}

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <MetricCard
            label="Employees"
            value={activeTab === "ledger" ? filteredLedgerEmployees.length : filteredEmployees.length}
            hint={
              activeTab === "ledger"
                ? selectedLedgerMonth
                  ? `Active + inactive through ${ledgerMonthName} ${year}`
                  : "Active + inactive through month after leaving"
                : "After search / department filter"
            }
          />
          <MetricCard label="PL Encash Selected" value={totalEncashSelected} tone="bg-emerald-50/50" />
          <MetricCard label="PL Carry Cap" value={fmtNum(rules.pl_carry_forward_max)} />
          <MetricCard label="SL Carry Cap" value={fmtNum(rules.sl_carry_forward_max)} />
          <MetricCard label="Total PL Carried" value={fmtNum(balanceTotals.carried_pl)} tone="bg-blue-50/50" />
          <MetricCard label="Total PL Encashed" value={fmtNum(balanceTotals.encashed_pl)} tone="bg-purple-50/50" />
        </div>
        <div className="mt-4 rounded-xl border border-gray-200 bg-white p-2">
          <div className="flex flex-wrap gap-2">
            {LEAVE_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`h-9 px-3 rounded-lg text-xs font-semibold border transition ${
                  activeTab === tab.id
                    ? "bg-accent text-white border-accent"
                    : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {activeTab === "overview" && (
          <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
            <SectionCard title="Carry Forward Rules" className="xl:col-span-1" right={null}>
              <div className="space-y-3">
                <label className="block text-[11px] text-gray-600">
                  PL carry-forward max
                  <TinyInput
                    type="number"
                    step="0.5"
                    value={rules.pl_carry_forward_max}
                    onChange={(e) => setRules((p) => ({ ...p, pl_carry_forward_max: Number(e.target.value) }))}
                    className="mt-1 w-full"
                    disabled={loading}
                  />
                </label>
                <label className="block text-[11px] text-gray-600">
                  SL carry-forward max
                  <TinyInput
                    type="number"
                    step="0.5"
                    value={rules.sl_carry_forward_max}
                    onChange={(e) => setRules((p) => ({ ...p, sl_carry_forward_max: Number(e.target.value) }))}
                    className="mt-1 w-full"
                    disabled={loading}
                  />
                </label>
                <label className="block text-[11px] text-gray-600">
                  CL carry-forward max (fixed)
                  <TinyInput type="number" value={0} className="mt-1 w-full bg-gray-50" disabled />
                </label>
                <button
                  type="button"
                  onClick={saveRules}
                  disabled={loading}
                  className="h-8 w-full rounded-lg bg-gray-900 text-xs font-semibold text-white disabled:opacity-60"
                >
                  Save Rules
                </button>
              </div>
            </SectionCard>

            <SectionCard title="Processing Guide" className="xl:col-span-2" right={null}>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="text-xs font-semibold text-slate-800">How balances update</p>
                  <ol className="mt-2 space-y-1 text-[11px] text-slate-700 list-decimal list-inside">
                    <li>Set carry-forward caps (for year policy).</li>
                    <li>Maintain PL encashment preferences in the dedicated tab.</li>
                    <li>Mark leave (PL/CL/SL, etc.) on the daily attendance register.</li>
                    <li>Used and Balance tabs update automatically in realtime — no process button.</li>
                  </ol>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-3">
                  <p className="text-xs font-semibold text-indigo-900">Year quick stats</p>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] text-indigo-900">
                    <div>PL expired: {fmtNum(balanceTotals.expired_pl)}</div>
                    <div>SL carried: {fmtNum(balanceTotals.carried_sl)}</div>
                    <div>SL expired: {fmtNum(balanceTotals.expired_sl)}</div>
                    <div>Rows loaded: {balancesRows.length}</div>
                  </div>
                </div>
              </div>
            </SectionCard>
          </div>
        )}

        {activeTab === "ledger" && (
          <SectionCard title={`Yearly Leave Balance Ledger (${ledgerPeriodLabel})`} right={null} className="mt-4">
            <FilterBar>
              <div className="flex flex-col gap-0.5">
                <label className="text-[10px] font-semibold text-gray-500 uppercase">Search employee</label>
                <TinyInput
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Code, name, employee ID, department…"
                  className="min-w-[280px]"
                />
              </div>
              <div className="flex flex-col gap-0.5">
                <label className="text-[10px] font-semibold text-gray-500 uppercase">Department</label>
                <TinySelect
                  value={departmentFilter}
                  onChange={(e) => setDepartmentFilter(e.target.value)}
                  className="min-w-[180px]"
                >
                  <option value="">All departments</option>
                  {departmentOptions.map((dept) => (
                    <option key={dept} value={dept}>
                      {dept}
                    </option>
                  ))}
                </TinySelect>
              </div>
              <div className="flex flex-col gap-0.5">
                <label className="text-[10px] font-semibold text-gray-500 uppercase">Year</label>
                <TinyInput
                  type="number"
                  value={year}
                  onChange={(e) => setYear(Number(e.target.value))}
                  className="w-[120px]"
                />
              </div>
              <div className="flex flex-col gap-0.5">
                <label className="text-[10px] font-semibold text-gray-500 uppercase">Month</label>
                <TinySelect
                  value={ledgerMonth}
                  onChange={(e) => setLedgerMonth(e.target.value)}
                  className="min-w-[150px]"
                >
                  {LEDGER_MONTH_OPTIONS.map((opt) => (
                    <option key={opt.value || "all"} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </TinySelect>
              </div>
              <button
                type="button"
                onClick={() => setYear(YEAR_DEFAULT)}
                disabled={loading}
                className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold disabled:opacity-60"
              >
                Current Year
              </button>
            </FilterBar>

            <div className="mt-4 mb-4 flex flex-wrap gap-1 border-b border-gray-200 pb-2">
              {LEDGER_SUB_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLedgerSubTab(tab.id)}
                  className={`h-9 px-4 rounded-t-lg text-xs font-semibold border-b-2 transition ${
                    ledgerSubTab === tab.id
                      ? "border-accent text-accent bg-accent/5"
                      : "border-transparent text-gray-600 hover:text-gray-900 hover:bg-gray-50"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="space-y-3">
              <FilterBar>
                <button
                  type="button"
                  onClick={downloadSampleSheet}
                  disabled={loading}
                  className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold hover:bg-gray-50 disabled:opacity-60"
                >
                  Download Sample Sheet
                </button>
                {canEditBalances ? (
                  <button
                    type="button"
                    onClick={() => setImportOpen(true)}
                    disabled={loading}
                    className="h-8 px-3 rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-900 text-xs font-semibold hover:bg-indigo-100 disabled:opacity-60"
                  >
                    Import
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={exportLedgerToExcel}
                  className="h-8 px-3 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800"
                >
                  Export to Excel
                </button>
                <span className="text-[11px] text-gray-500">
                  Sorted by {ledgerSort.key} ({ledgerSort.direction})
                </span>
              </FilterBar>
              <p className="text-[11px] text-gray-500">{ledgerTabDescriptions[ledgerSubTab]}</p>
              <Pager
                totalRows={ledgerRows.length}
                pageSize={balancesPageSize}
                page={balancesCurrentPage}
                onPageChange={setBalancesPage}
                onPageSizeChange={setBalancesPageSize}
                label="employees"
              />
              <DenseTable
                rows={balancesPageRows}
                rowKey="id"
                frozenColumnCount={3}
                frozenColumnWidths={[130, 220, 140]}
                columns={ledgerColumnsByTab[ledgerSubTab] || []}
              />
              <LeaveBalanceImportModal
                open={importOpen && canEditBalances}
                year={year}
                employees={filteredEmployees}
                onClose={() => setImportOpen(false)}
                onImported={handleImportComplete}
              />
              <Modal
                open={!!usedDatesPopup}
                onClose={closeUsedLeaveDates}
                title={
                  usedDatesPopup
                    ? usedDatesPopup.leaveTypeKey === "pl"
                      ? `PL Used Dates · ${usedDatesPopup.employeeName} (${usedDatesPopup.empCode})`
                      : `${usedDatesPopup.leaveTypeLabel} used dates · ${usedDatesPopup.employeeName} (${usedDatesPopup.empCode})`
                    : "Used leave dates"
                }
                widthClass="max-w-4xl"
              >
                <p className="text-[11px] text-ink-muted mb-3">
                  {usedDatesPopup?.leaveTypeKey === "pl"
                    ? `Exact dates PL was used${
                        selectedLedgerMonth
                          ? ` in ${ledgerMonthLabel(selectedLedgerMonth)} ${year}`
                          : ` in ${year}`
                      }. Half-days count as 0.5. Multi-day applications show the application range and each date. The dates total matches PL Used.`
                    : `One box per day this leave was used${
                        selectedLedgerMonth
                          ? ` in ${ledgerMonthLabel(selectedLedgerMonth)} ${year}`
                          : ` in ${year}`
                      }, from the attendance register (same source as the Used total).`}
                </p>
                {usedDatesPopup?.leaveTypeKey === "pl" && !usedDatesLoading && !usedDatesError ? (
                  <p className="mb-3 text-xs font-semibold text-ink-strong">
                    PL Used {fmtUsedDays(usedDatesPopup.expectedUsed)} · Dates total {fmtUsedDays(usedDatesTotal)}
                    {Math.abs(Number(usedDatesTotal) - Number(usedDatesPopup.expectedUsed || 0)) < 0.001
                      ? " · Matches PL Used"
                      : ""}
                  </p>
                ) : null}
                {usedDatesError ? (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                    {usedDatesError}
                  </div>
                ) : null}
                {usedDatesLoading ? (
                  <div className="py-8 text-center text-xs text-gray-500">Loading used leave dates…</div>
                ) : usedDateRows.length === 0 && !usedDatesError ? (
                  <div className="py-8 text-center text-xs text-gray-500">
                    No {usedDatesPopup?.leaveTypeKey === "pl" ? "PL" : usedDatesPopup?.leaveTypeLabel || "leave"} used
                    {selectedLedgerMonth
                      ? ` in ${ledgerMonthLabel(selectedLedgerMonth)} ${year}`
                      : ` in ${year}`}{" "}
                    for this employee.
                  </div>
                ) : usedDatesPopup?.leaveTypeKey === "pl" ? (
                  <div className="space-y-3">
                    {(usedPlGroups.length ? usedPlGroups : [{ key: "all", dates: usedDateRows }]).map((group) => (
                      <div key={group.key} className="rounded-lg border border-rose-200 bg-rose-50/40 p-2.5">
                        <p className="text-xs font-semibold text-ink-strong">
                          {(() => {
                            const first = group.dates?.[0]?.registerDate || group.applicationFrom;
                            const last = group.dates?.[group.dates.length - 1]?.registerDate || group.applicationTo;
                            const from = group.applicationFrom && group.applicationTo && group.applicationFrom !== group.applicationTo
                              ? group.applicationFrom
                              : first;
                            const to = group.applicationFrom && group.applicationTo && group.applicationFrom !== group.applicationTo
                              ? group.applicationTo
                              : last;
                            return from && to && from !== to
                              ? `${formatDateDdMmYyyy(from)} – ${formatDateDdMmYyyy(to)}`
                              : formatDateDdMmYyyy(first);
                          })()}
                          {group.multiDay || (group.dates || []).length > 1 ? " · Multi-day" : ""}
                          {group.requestId && (group.multiDay || group.applicationFrom !== group.applicationTo)
                            ? " application"
                            : ""}
                          {group.halfDay ? " · Half day" : ""}
                          {" · "}
                          <span className="tabular-nums">{fmtUsedDays(group.totalDays ?? group.dates?.[0]?.days)}</span>
                          {" day(s)"}
                        </p>
                        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                          {(group.dates || []).map((entry) => (
                            <div
                              key={`${entry.registerDate}|${entry.mark}`}
                              className={`rounded-lg border px-2.5 py-2 shadow-sm ${usedLeaveBoxTone()}`}
                            >
                              <p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                                PL used date
                              </p>
                              <p className="mt-0.5 text-sm font-semibold tabular-nums text-ink-strong">
                                {entry.registerDate ? formatDateDdMmYyyy(entry.registerDate) : "—"}
                              </p>
                              <p className="mt-1.5 text-xs font-medium text-ink-strong">
                                {entry.halfDay ? "Half day · " : ""}
                                <span className="tabular-nums">{fmtUsedDays(entry.days)}</span>
                                {Number(entry.days) === 0.5 ? " day" : " day(s)"}
                              </p>
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <StatusChip label={entry.mark || "—"} severity="critical" />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                    {usedDateRows.map((entry) => (
                      <div
                        key={`${entry.registerDate}|${entry.mark}`}
                        className={`rounded-lg border px-2.5 py-2 shadow-sm ${usedLeaveBoxTone()}`}
                      >
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
                          Used date
                        </p>
                        <p className="mt-0.5 text-sm font-semibold tabular-nums text-ink-strong">
                          {entry.registerDate ? formatDateDdMmYyyy(entry.registerDate) : "—"}
                        </p>
                        <p className="mt-1.5 text-xs font-medium text-ink-strong">
                          {usedDatesPopup?.leaveTypeLabel || "Leave"} ·{" "}
                          <span className="tabular-nums">{fmtUsedDays(entry.days)}</span>
                          {Number(entry.days) === 0.5 ? " day" : " day(s)"}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <StatusChip label={entry.mark || "—"} severity="critical" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Modal>
              <Pager
                totalRows={ledgerRows.length}
                pageSize={balancesPageSize}
                page={balancesCurrentPage}
                onPageChange={setBalancesPage}
                onPageSizeChange={setBalancesPageSize}
                label="employees"
              />
            </div>
          </SectionCard>
        )}

        {activeTab === "coff" && (
          <EmployeeCoBalanceTab
            employees={employees}
            year={year}
            onYearChange={setYear}
            loadingEmployees={loading}
            canEditBalances={canEditBalances}
          />
        )}

        {activeTab === "encash" && (
          <SectionCard title="PL Encashment Preferences" className="mt-4" right={null}>
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <MetricCard label="Total Employees" value={encashRows.length} />
                <MetricCard label="Selected for Encash" value={totalEncashSelected} tone="bg-emerald-50/50" />
                <MetricCard label="Selected Year" value={year} />
              </div>
              <Pager
                totalRows={encashRows.length}
                pageSize={encashPageSize}
                page={encashCurrentPage}
                onPageChange={setEncashPage}
                onPageSizeChange={setEncashPageSize}
                label="employees"
              />
              <DenseTable
                rows={encashPageRows}
                rowKey="id"
                frozenColumnCount={2}
                frozenColumnWidths={[150, 220]}
                columns={[
                  { key: "empCode", label: "Employee code", render: (r) => r.empCode || "—" },
                  { key: "employeeName", label: "Employee", render: (r) => r.employeeName || "—" },
                  {
                    key: "encash_pl_on_carry_forward",
                    label: "Encash PL on carry forward",
                    cellClassName: "text-center",
                    render: (r) => (
                      <input
                        type="checkbox"
                        checked={!!r.encash_pl_on_carry_forward}
                        onChange={(e) => {
                          const code = r.empCode;
                          setPlEncashPrefs((p) => ({ ...p, [code]: e.target.checked }));
                        }}
                      />
                    ),
                  },
                ]}
              />
              <Pager
                totalRows={encashRows.length}
                pageSize={encashPageSize}
                page={encashCurrentPage}
                onPageChange={setEncashPage}
                onPageSizeChange={setEncashPageSize}
                label="employees"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={savePrefs}
                  disabled={loading}
                  className="h-8 px-3 rounded-lg bg-gray-900 text-white text-xs font-semibold disabled:opacity-60"
                >
                  Save Preferences
                </button>
              </div>
            </div>
          </SectionCard>
        )}
      </SectionCard>
    </div>
  );
}

