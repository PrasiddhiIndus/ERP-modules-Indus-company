/**
 * C/O (Compensatory Off) credit ledger — month-wise balances from Sep 2026 onward.
 */

import { normalizeAttendanceEmpCode } from "./attendanceDaily";
import { ensureAttendanceRulesLoaded, getCompOffStartDate } from "./attendanceRules";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Default C/O start month; the live value is "C/O counted from" in the Rules Console. */
export const COMP_OFF_START_MONTH_KEY = "2026-09";

/** First month included in C/O ledger (earlier months are not counted). */
export function compOffCutoffMonthKey() {
  return getCompOffStartDate().slice(0, 7) || COMP_OFF_START_MONTH_KEY;
}

/** Current calendar month (local) as YYYY-MM. */
export function compOffCurrentMonthKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/** All twelve calendar months for a year (Jan–Dec). */
export function allCalendarMonthKeysForYear(year) {
  return Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
}

/** True when the month is before the C/O data cutoff (no fetch / display). */
export function isCompOffMonthBeforeCutoff(monthKey, refDate = new Date()) {
  const cutoff = compOffCutoffMonthKey(refDate);
  const [cutoffY, cutoffM] = cutoff.split("-").map(Number);
  const [y, m] = String(monthKey).split("-").map(Number);
  if (y < cutoffY) return true;
  if (y === cutoffY && m < cutoffM) return true;
  return false;
}

/** Month keys from cutoff through December for the given year (data fetch scope). */
export function compOffMonthKeysForYear(year, refDate = new Date()) {
  return allCalendarMonthKeysForYear(year).filter((mk) => !isCompOffMonthBeforeCutoff(mk, refDate));
}

/** e.g. "Sep 2026" */
export function compOffMonthYearLabel(monthKey) {
  return `${compOffMonthLabel(monthKey)} ${String(monthKey).slice(0, 4)}`;
}

export function compOffMonthLabel(monthKey) {
  const m = Number(String(monthKey).slice(5, 7));
  if (!m || m < 1 || m > 12) return monthKey;
  return MONTH_NAMES[m - 1];
}

export async function fetchCompOffAvailableBalance(supabase, employeeCode, asOfDate = null) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  if (!code) return 0;
  const args = { p_employee_code: code };
  if (asOfDate) args.p_as_of = asOfDate;
  const { data, error } = await supabase.schema("indus_one").rpc("get_comp_off_available_balance", args);
  if (error) throw error;
  return Number(data || 0);
}

/** Normalize a credit ledger / table row into the shared client shape. */
export function normalizeCompOffCreditRow(row, fallbackEmployeeCode = "") {
  const creditAmount = Number(row?.credit_amount ?? row?.creditAmount ?? 0);
  const consumedAmount = Number(row?.consumed_amount ?? row?.consumedAmount ?? 0);
  const remainingAmount = Number(
    row?.remaining_amount ??
      row?.remainingAmount ??
      Math.max(0, creditAmount - consumedAmount)
  );
  const normalized = {
    id: row?.id,
    employeeCode:
      normalizeAttendanceEmpCode(row?.employee_code ?? row?.employeeCode) ||
      normalizeAttendanceEmpCode(fallbackEmployeeCode) ||
      "",
    earnedDate: row?.earned_date ?? row?.earnedDate ?? null,
    creditAmount,
    consumedAmount,
    remainingAmount,
    expiryDate: row?.expiry_date ?? row?.expiryDate ?? null,
    status: String(row?.status || ""),
    sourceType: row?.source_type ?? row?.sourceType ?? null,
  };
  normalized.displayStatus = String(
    row?.display_status || row?.displayStatus || mapCompOffCreditDisplayStatus({
      status: normalized.status,
      remaining_amount: normalized.remainingAmount,
      credit_amount: normalized.creditAmount,
      consumed_amount: normalized.consumedAmount,
      expiry_date: normalized.expiryDate,
    })
  );
  return normalized;
}

/**
 * Per-credit C/O ledger for one employee (earned date + Available / Used / Expired).
 * Source: indus_one.comp_off_credits via fetch_comp_off_credit_ledger.
 * @param {number|null} [year] — when set, only credits earned in that calendar year
 */
export async function fetchCompOffCreditLedger(supabase, employeeCode, year = null) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  if (!code) return [];
  const args = { p_employee_code: code };
  if (year != null && Number.isFinite(Number(year))) args.p_year = Number(year);
  const { data, error } = await supabase.schema("indus_one").rpc("fetch_comp_off_credit_ledger", args);
  if (error) throw error;
  return (data || []).map((row) => normalizeCompOffCreditRow(row, code));
}

/**
 * All C/O credits earned in a calendar year (same rows/rules as the detail ledger).
 * Used to drive the Manage Leave C/O summary grid so it matches the click-through.
 */
export async function fetchCompOffCreditsForYear(supabase, year) {
  const y = Number(year);
  if (!Number.isFinite(y)) return [];
  await ensureAttendanceRulesLoaded(supabase);
  const cutoff = getCompOffStartDate();
  const yearStart = `${y}-01-01`;
  const yearEnd = `${y}-12-31`;
  const fromDate = cutoff && cutoff > yearStart ? cutoff : yearStart;

  const { data, error } = await supabase
    .schema("indus_one")
    .from("comp_off_credits")
    .select(
      "id, employee_code, earned_date, credit_amount, consumed_amount, remaining_amount, expiry_date, status, source_type"
    )
    .gte("earned_date", fromDate)
    .lte("earned_date", yearEnd)
    .order("earned_date", { ascending: false });

  if (error) throw error;
  return (data || []).map((row) => normalizeCompOffCreditRow(row));
}

/**
 * Aggregate credit rows by earned-date month using the same Available/Used/Expired
 * rules as the detail modal (mapCompOffCreditDisplayStatus).
 *
 * @returns {Map<string, { earned: number, used: number, expired: number, available: number }>}
 *   key = `${empCode}|YYYY-MM`
 */
export function aggregateCompOffCreditsByEarnMonth(creditRows, asOfDate = null) {
  const byKey = new Map();
  for (const raw of creditRows || []) {
    const row = normalizeCompOffCreditRow(raw);
    const code = row.employeeCode;
    const earnedDate = row.earnedDate ? String(row.earnedDate).slice(0, 10) : "";
    if (!code || !earnedDate) continue;
    const mk = earnedDate.slice(0, 7);
    const key = `${code}|${mk}`;
    if (!byKey.has(key)) {
      byKey.set(key, { earned: 0, used: 0, expired: 0, available: 0 });
    }
    const cell = byKey.get(key);
    const status = mapCompOffCreditDisplayStatus(
      {
        status: row.status,
        remaining_amount: row.remainingAmount,
        credit_amount: row.creditAmount,
        consumed_amount: row.consumedAmount,
        expiry_date: row.expiryDate,
      },
      asOfDate
    );
    if (status === "Revoked") continue;

    // Earned always counts the original credit (detail "CO earned").
    cell.earned += Number(row.creditAmount || 0);

    if (status === "Available") {
      // Available to Apply — remaining usable on that earn-date credit.
      cell.available += Number(row.remainingAmount || 0);
      cell.used += Number(row.consumedAmount || 0);
    } else if (status === "Used") {
      cell.used += Number(row.creditAmount || 0);
    } else if (status === "Expired") {
      // Expired balance = remaining that can no longer be applied.
      cell.expired += Number(row.remainingAmount || 0);
      cell.used += Number(row.consumedAmount || 0);
    }
  }
  return byKey;
}

/** Map ledger row → Available | Used | Expired (Revoked kept for revoked credits). */
export function mapCompOffCreditDisplayStatus(row, asOfDate = null) {
  const status = String(row?.status || "").toLowerCase();
  const remaining = Number(
    row?.remaining_amount ?? Number(row?.credit_amount || 0) - Number(row?.consumed_amount || 0)
  );
  const expiry = row?.expiry_date ? String(row.expiry_date).slice(0, 10) : null;
  let asOf;
  if (!asOfDate) {
    // Asia/Kolkata calendar date without depending on browser TZ for display fallback.
    asOf = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  } else if (asOfDate instanceof Date) {
    asOf = asOfDate.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  } else {
    asOf = String(asOfDate).slice(0, 10);
  }
  if (status === "revoked") return "Revoked";
  if (status === "expired" || (remaining > 0 && expiry && expiry < asOf && status !== "consumed")) {
    return "Expired";
  }
  if (status === "consumed" || remaining <= 0) return "Used";
  return "Available";
}

export async function fetchCompOffMonthlySummary(supabase, year) {
  const [{ data, error }] = await Promise.all([
    supabase.schema("indus_one").rpc("fetch_comp_off_monthly_summary", {
      p_year: Number(year),
    }),
    ensureAttendanceRulesLoaded(supabase),
  ]);
  if (error) throw error;
  return data || [];
}

/** Set an employee's available C/O balance (admin manual adjustment). */
export async function saveCompOffAvailableBalance(supabase, employeeCode, targetBalance) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  if (!code) throw new Error("Employee code is required.");
  const target = Math.max(0, Number(targetBalance));
  if (!Number.isFinite(target)) throw new Error("Enter a valid balance.");
  const { data, error } = await supabase.schema("indus_one").rpc("set_comp_off_available_balance", {
    p_employee_code: code,
    p_target_balance: target,
    p_note: null,
  });
  if (error) throw error;
  return Number(data ?? target);
}

/**
 * Set remaining C/O for credits earned in a specific month (YYYY-MM).
 * Admin may set any Jan–Dec month in the current or a past calendar year.
 */
export async function saveCompOffMonthBalance(supabase, employeeCode, monthKey, targetRemaining) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  if (!code) throw new Error("Employee code is required.");
  const mk = String(monthKey || "").trim().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(mk)) throw new Error("Select a valid month.");
  const year = Number(mk.slice(0, 4));
  const currentYear = Number(compOffCurrentMonthKey().slice(0, 4));
  if (year > currentYear) throw new Error("Cannot set C/O balance for a future year.");
  const target = Math.max(0, Number(targetRemaining));
  if (!Number.isFinite(target)) throw new Error("Enter a valid balance.");
  const { data, error } = await supabase.schema("indus_one").rpc("set_comp_off_month_balance", {
    p_employee_code: code,
    p_month_key: mk,
    p_target_remaining: target,
    p_note: null,
  });
  if (error) throw error;
  return Number(data ?? target);
}

/** Month keys from cutoff through current month (for past-month balance entry). */
export function pastAndCurrentCompOffMonthKeys(refDate = new Date()) {
  const cutoff = compOffCutoffMonthKey(refDate);
  const current = compOffCurrentMonthKey(refDate);
  const [startY, startM] = cutoff.split("-").map(Number);
  const [endY, endM] = current.split("-").map(Number);
  const keys = [];
  let y = startY;
  let m = startM;
  while (y < endY || (y === endY && m <= endM)) {
    keys.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return keys;
}

/**
 * Set remaining C/O for many months at once (Jan–Dec of a year).
 * @param {Record<string, string|number>} monthAmounts map YYYY-MM → remaining
 * @returns {{ saved: string[], skipped: string[] }}
 */
export async function saveCompOffAllMonthBalances(supabase, employeeCode, monthAmounts) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  if (!code) throw new Error("Employee code is required.");
  const currentYear = Number(compOffCurrentMonthKey().slice(0, 4));
  const entries = Object.entries(monthAmounts || {})
    .map(([mk, raw]) => ({ mk: String(mk || "").trim().slice(0, 7), raw }))
    .filter(({ mk, raw }) => {
      if (!/^\d{4}-\d{2}$/.test(mk) || raw === "" || raw == null) return false;
      return Number(mk.slice(0, 4)) <= currentYear;
    });

  if (!entries.length) throw new Error("Enter a balance for at least one month.");

  const saved = [];
  const skipped = [];
  for (const { mk, raw } of entries) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) {
      skipped.push(mk);
      continue;
    }
    await saveCompOffMonthBalance(supabase, code, mk, n);
    saved.push(mk);
  }
  if (!saved.length) throw new Error("Enter a valid balance for at least one month.");
  return { saved, skipped };
}

/**
 * Merge employee list with C/O month cells.
 *
 * Prefer `creditRows` (same source as the detail modal). Month column =
 * Available to Apply for credits earned that month. Also exposes per-month
 * earned / used / expired so the grid stays aligned with the breakdown.
 *
 * Falls back to monthly summary RPC rows when credits are not provided.
 */
export function buildCompOffEmployeeRows(
  employees,
  summaryRows,
  year,
  refDate = new Date(),
  { creditRows = null } = {}
) {
  const allMonths = allCalendarMonthKeysForYear(year);
  const byEmpMonth = new Map();

  if (Array.isArray(creditRows)) {
    const aggregated = aggregateCompOffCreditsByEarnMonth(creditRows, refDate);
    for (const [key, cell] of aggregated.entries()) {
      byEmpMonth.set(key, {
        earned: Number(cell.earned || 0),
        used: Number(cell.used || 0),
        expired: Number(cell.expired || 0),
        // Available to Apply for that earn-month (matches detail Available remaining).
        available: Number(cell.available || 0),
        remaining: Number(cell.available || 0),
      });
    }
  } else {
    for (const row of summaryRows || []) {
      const code = normalizeAttendanceEmpCode(row.employee_code);
      if (!code) continue;
      // Prefer RPC `remaining` (earn-month usable). Never fall back to `earned`
      // — that inflated the summary vs Available credits in the detail view.
      const remaining = Number(row.remaining ?? 0);
      byEmpMonth.set(`${code}|${row.month_key}`, {
        earned: Number(row.earned || 0),
        used: Number(row.used || 0),
        expired: Number(row.expired || 0),
        available: remaining,
        remaining,
      });
    }
  }

  return (employees || []).map((emp) => {
    const code = normalizeAttendanceEmpCode(emp.empCode || emp.employee_code);
    const monthBalances = {};
    const monthStats = {};
    let availableNow = 0;

    for (const mk of allMonths) {
      const cell = byEmpMonth.get(`${code}|${mk}`) || {
        earned: 0,
        used: 0,
        expired: 0,
        available: 0,
        remaining: 0,
      };

      // Month column = Available to Apply for C/O earned that month.
      monthBalances[mk] = Number(cell.available || cell.remaining || 0);
      monthStats[mk] = {
        earned: Number(cell.earned || 0),
        used: Number(cell.used || 0),
        expired: Number(cell.expired || 0),
        available: Number(cell.available || cell.remaining || 0),
      };
      availableNow += Number(cell.available || cell.remaining || 0);
    }

    return {
      empCode: code,
      employeeName: emp.employeeName || emp.name || emp.full_name || "—",
      department: emp.department || emp.dept || "—",
      monthBalances,
      monthStats,
      availableNow,
    };
  });
}

function compareCompOffStringAsc(a, b) {
  const as = String(a ?? "").toLowerCase();
  const bs = String(b ?? "").toLowerCase();
  if (as === bs) return 0;
  return as < bs ? -1 : 1;
}

/** Sort C/O balance grid rows by employee field or month column (`m_YYYY-MM`). */
export function sortCompOffEmployeeRows(rows, field, direction = "asc") {
  if (!field || !rows?.length) return rows || [];
  const mul = direction === "desc" ? -1 : 1;
  const tieBreak = (a, b) => compareCompOffStringAsc(a.empCode, b.empCode);

  if (field.startsWith("m_")) {
    const mk = field.slice(2);
    return [...rows].sort((a, b) => {
      const av = a.monthBalances?.[mk];
      const bv = b.monthBalances?.[mk];
      const aNull = av == null;
      const bNull = bv == null;
      if (aNull && bNull) return tieBreak(a, b);
      if (aNull) return 1;
      if (bNull) return -1;
      const an = Number(av);
      const bn = Number(bv);
      if (an === bn) return tieBreak(a, b);
      return an < bn ? -mul : mul;
    });
  }

  if (field === "empCode" || field === "employeeName" || field === "department") {
    return [...rows].sort((a, b) => {
      const cmp = compareCompOffStringAsc(a[field], b[field]) * mul;
      return cmp !== 0 ? cmp : tieBreak(a, b);
    });
  }

  return rows;
}

export function formatCompOffError(err) {
  const msg = err?.message || String(err || "");
  if (/insufficient c\/o balance/i.test(msg)) {
    return "Insufficient C/O balance. Employee must earn C/O by working on Week Off, NH, or PH before marking CO.";
  }
  // Only the true “ledger not installed / schema not exposed” cases
  if (
    /schema must be exposed/i.test(msg) ||
    /could not find the table/i.test(msg) ||
    /relation ["']?indus_one\.comp_off_/i.test(msg) ||
    /relation ["']?comp_off_/i.test(msg)
  ) {
    return "C/O ledger is not available. Apply migrations 20260902150000_comp_off_credit_ledger.sql through 20260903100000_comp_off_restore_and_remaining.sql.";
  }
  if (/could not find the function.*set_comp_off_month_balance/i.test(msg)) {
    return "Month C/O balance is not set up yet. Apply migration 20261021140000_comp_off_set_month_balance_full_year.sql.";
  }
  if (
    /comp_off_manual_deduct_month_amount/i.test(msg) &&
    (/does not exist/i.test(msg) || /could not find the function/i.test(msg))
  ) {
    return "Month C/O deduct helper is missing. Apply migration 20261119103000_comp_off_manual_deduct_month_amount_ensure.sql.";
  }
  if (/could not find the function.*fetch_comp_off_credit_ledger/i.test(msg)) {
    return "C/O earned-date ledger is not set up yet. Apply migration 20261104130000_comp_off_earned_date_ledger_fetch.sql.";
  }
  return msg || "C/O balance operation failed.";
}

export function subscribeCompOffRealtime(supabase, onChange) {
  if (!supabase || typeof onChange !== "function") return () => {};
  const channel = supabase
    .channel("comp-off-balance-realtime")
    .on("postgres_changes", { event: "*", schema: "indus_one", table: "comp_off_credits" }, onChange)
    .on("postgres_changes", { event: "*", schema: "indus_one", table: "comp_off_deductions" }, onChange)
    .subscribe();
  return () => {
    supabase.removeChannel(channel);
  };
}
