/**
 * Admin Salary — LWP proration + regularisation arrears (pure functions).
 *
 * Go-live (proration_basis = calendar_days):
 *   paid_days = calendar_days − lwp_days
 *   earned    = ROUND(rate × paid_days / calendar_days, 0)
 *
 * Pre-go-live months keep working_days basis; arrears use the ORIGINAL month's
 * basis + divisor + component rates from the processed line.
 *
 * LWP-reg Unpaid/Paid rows use settle_via = 'arrear_lines' so Salary Processing
 * expands them into "Arrears of <Component>" instead of a lump credit.
 */

export const PRORATION_BASIS_WORKING_DAYS = "working_days";
export const PRORATION_BASIS_CALENDAR_DAYS = "calendar_days";

export const SETTLE_VIA_LUMP = "lump";
export const SETTLE_VIA_ARREAR_LINES = "arrear_lines";

const DAY_EPS = 1e-6;

export function round0(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

/** Paise only. Salary “round off” is whole rupees; arrear lines on the slip keep 2 decimals. */
export function round2(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

/** rate × LWP days / working days, in paise. No whole-rupee round off. */
export function arrearPaise(rate, days, divisorDays) {
  const full = num(rate);
  const d = num(days);
  const div = num(divisorDays);
  if (!(full > 0) || !(d > 0) || !(div > 0)) return 0;
  return round2((full * d) / div);
}

export function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Calendar days in YYYY-MM (or year + month 1–12). */
export function calendarDaysInYm(yearOrYm, monthMaybe) {
  if (monthMaybe == null && typeof yearOrYm === "string") {
    const m = String(yearOrYm).slice(0, 7).match(/^(\d{4})-(\d{2})$/);
    if (!m) return 0;
    return calendarDaysInYm(Number(m[1]), Number(m[2]));
  }
  const y = Number(yearOrYm);
  const m = Number(monthMaybe);
  if (!Number.isFinite(y) || m < 1 || m > 12) return 0;
  return new Date(y, m, 0).getDate();
}

/** Normalize month key to YYYY-MM (same as start_month / end_month). */
export function normalizeMonthKey(monthKey) {
  const s = String(monthKey || "").trim().slice(0, 7);
  return /^\d{4}-\d{2}$/.test(s) ? s : "";
}

export function normalizeProrationBasis(basis) {
  const b = String(basis || "").trim().toLowerCase();
  if (b === PRORATION_BASIS_CALENDAR_DAYS) return PRORATION_BASIS_CALENDAR_DAYS;
  return PRORATION_BASIS_WORKING_DAYS;
}

export function normalizeSettleVia(settleVia) {
  const s = String(settleVia || "").trim().toLowerCase();
  if (s === SETTLE_VIA_ARREAR_LINES) return SETTLE_VIA_ARREAR_LINES;
  return SETTLE_VIA_LUMP;
}

/**
 * paid_days for calendar-day LWP proration.
 * Never negative; half days allowed (e.g. 29.5).
 */
export function computePaidDays(monthDays, lwpDays) {
  const md = num(monthDays);
  const lwp = Math.max(0, num(lwpDays));
  if (md <= 0) return 0;
  return Math.max(0, Math.round((md - lwp) * 10) / 10);
}

/**
 * One component: ROUND(rate × paidDays / monthDays, 0).
 * When paidDays === monthDays (LWP 0), returns ROUND(rate) so LWP 0 is bit-stable.
 */
export function prorateComponent(rate, paidDays, monthDays) {
  const full = num(rate);
  const paid = num(paidDays);
  const md = num(monthDays);
  if (md <= 0 || full === 0) return 0;
  if (paid <= 0) return 0;
  if (Math.abs(paid - md) < DAY_EPS) return round0(full);
  return round0((full * paid) / md);
}

/**
 * @param {Record<string, number>} rates — full monthly component rates keyed by label
 * @returns {Record<string, number>} earned amounts
 */
export function prorateComponents(rates, paidDays, monthDays) {
  const out = {};
  for (const [label, rate] of Object.entries(rates || {})) {
    if (!label) continue;
    out[label] = prorateComponent(rate, paidDays, monthDays);
  }
  return out;
}

/**
 * Current-month LWP proration (go-live Option A).
 * @returns {{ monthDays, lwpDays, paidDays, earned, prorationBasis }}
 */
export function computeCalendarLwpProration({ rates, monthDays, lwpDays }) {
  const md = num(monthDays);
  const lwp = Math.max(0, num(lwpDays));
  const paid = computePaidDays(md, lwp);
  return {
    prorationBasis: PRORATION_BASIS_CALENDAR_DAYS,
    monthDays: md,
    lwpDays: lwp,
    paidDays: paid,
    earned: prorateComponents(rates, paid, md),
  };
}

/**
 * Resolve divisor days for arrears from the ORIGINAL month's basis.
 * - calendar_days → calendar days of original_month
 * - working_days → working/total days stored on that month's line
 */
export function resolveArrearDivisor({
  prorationBasis,
  originalMonthKey,
  workingDays = null,
  calendarDays = null,
}) {
  const basis = normalizeProrationBasis(prorationBasis);
  if (basis === PRORATION_BASIS_CALENDAR_DAYS) {
    const cal =
      calendarDays != null && Number(calendarDays) > 0
        ? num(calendarDays)
        : calendarDaysInYm(originalMonthKey);
    return { basis, divisorDays: cal };
  }
  const wd = num(workingDays);
  if (wd > 0) return { basis, divisorDays: wd };
  const cal = calendarDaysInYm(originalMonthKey);
  return { basis, divisorDays: cal };
}

/**
 * Build "Arrears of <Component>" lines from original full rates + arrear days + divisor.
 * @param {Record<string, number>} componentRates — full monthly rates from ORIGINAL processed line
 * @returns {{ lines: Array<{ label: string, component: string, amount: number }>, total: number }}
 */
export function computeArrearLines({ componentRates, arrearDays, divisorDays }) {
  const days = Math.max(0, num(arrearDays));
  const div = num(divisorDays);
  const lines = [];
  let total = 0;
  if (days <= 0 || div <= 0) return { lines, total: 0 };

  for (const [component, rate] of Object.entries(componentRates || {})) {
    if (!component) continue;
    const amount = prorateComponent(rate, days, div);
    if (amount <= 0) continue;
    lines.push({
      component,
      label: `Arrears of ${component}`,
      amount,
    });
    total += amount;
  }
  return { lines, total: round0(total) };
}

/**
 * Expected arrear ₹ total (for Unpaid/Paid.amount visibility) — same as sum of lines.
 */
export function computeExpectedArrearAmount(args) {
  return computeArrearLines(args).total;
}

/** YYYY-MM of a date-like value, or "". */
export function yearMonthOfDate(dateLike) {
  const s = String(dateLike || "").trim();
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * True when DOJ or date of leaving falls inside the pay month — salary already
 * prorates via present_days (pre-DOJ / post-exit contribute 0). Option A must not
 * replace that path; legacy working−present also conflates inactive days with LWP.
 */
export function isPartialServiceMonth(monthKey, dateOfJoining = null, dateOfLeaving = null) {
  const mk = normalizeMonthKey(monthKey);
  if (!mk) return false;
  const dojYm = yearMonthOfDate(dateOfJoining);
  const dolYm = yearMonthOfDate(dateOfLeaving);
  if (dojYm && dojYm === mk) return true;
  if (dolYm && dolYm === mk) return true;
  return false;
}

/**
 * Which proration path a month should use from go-live onward.
 * Partial service (joiner/exit) months keep the existing present/working path.
 */
export function resolveGoLiveProrationBasis(monthKey, dateOfJoining = null, dateOfLeaving = null) {
  if (isPartialServiceMonth(monthKey, dateOfJoining, dateOfLeaving)) {
    return PRORATION_BASIS_WORKING_DAYS;
  }
  return PRORATION_BASIS_CALENDAR_DAYS;
}

/**
 * Recompute each component with the OLD basis: ROUND(rate × (working − derivedLwp) / working)
 * and compare to stored earned. Off by more than ₹1 on any component → fail.
 *
 * @returns {{ ok: true } | { ok: false, error: string, mismatches: Array<{component, expected, stored, diff}> }}
 */
export function verifyLegacyProrationSelfCheck({
  componentRates,
  earnedAmounts,
  workingDays,
  derivedLwpDays,
  toleranceRupees = 1,
}) {
  const w = num(workingDays);
  const lwp = Math.max(0, num(derivedLwpDays));
  if (!(w > 0)) {
    return { ok: false, error: "Self-check failed: working days missing.", mismatches: [] };
  }
  const paid = Math.max(0, Math.round((w - lwp) * 10) / 10);
  const mismatches = [];
  for (const [component, rate] of Object.entries(componentRates || {})) {
    if (!component) continue;
    const stored = earnedAmounts?.[component];
    if (stored == null || stored === "") continue;
    const expected = prorateComponent(rate, paid, w);
    const diff = Math.abs(expected - num(stored));
    if (diff > toleranceRupees + DAY_EPS) {
      mismatches.push({ component, expected, stored: num(stored), diff });
    }
  }
  if (mismatches.length) {
    const detail = mismatches
      .map((m) => `${m.component}: expected ${m.expected}, stored ${m.stored} (Δ${m.diff})`)
      .join("; ");
    return {
      ok: false,
      error: `Legacy LWP self-check failed (recomputed earned off by more than ₹${toleranceRupees}): ${detail}`,
      mismatches,
    };
  }
  return { ok: true, mismatches: [] };
}

/**
 * Pre-go-live / legacy: derive LWP days that were deducted on a stored line.
 *
 * Old code path (salaryMonthProcessing.recomputeLineFromEdits):
 *   earned = ROUND(full × present_days / total_days)
 * Present days come from the Daily Attendance Register Total present:
 *   - Paid leave (PL/CL/SL/…), NH/PH, P, CO, WFH → count as present
 *   - Full LWP → 0; normal WO → 0; Sundays excluded from the Mon–Sat salary loop
 *   - Days before DOJ → 0 present (see registerPresentDaySummaryCreditForCell)
 *
 * Therefore working − present is NOT pure LWP when the employee joined/left mid-month
 * (inactive days sit in the shortfall). Those months are blocked unless lwp_days was stored.
 *
 * When derivation is used, verifyLegacyProrationSelfCheck must pass or we return null.
 *
 * @returns {number|null}
 */
export function deriveLegacyLwpDaysFromLine(line, opts = {}) {
  if (!line || typeof line !== "object") return null;

  const storedLwp = line.lwp_days;
  const basis = normalizeProrationBasis(line.proration_basis);
  const monthKey =
    normalizeMonthKey(opts.monthKey || line.month_key || line.original_month) ||
    normalizeMonthKey(line.start_month);

  // Explicit post-go-live / stored LWP wins.
  if (storedLwp != null && storedLwp !== "") {
    if (basis === PRORATION_BASIS_CALENDAR_DAYS || num(storedLwp) > 0 || opts.allowStoredZero) {
      return Math.max(0, num(storedLwp));
    }
  }

  // Joiner / exit month: working−present conflates inactive days with LWP — do not guess.
  const doj = opts.dateOfJoining ?? line.date_of_joining;
  const dol = opts.dateOfLeaving ?? line.date_of_leaving ?? line.date_of_exit;
  if (monthKey && isPartialServiceMonth(monthKey, doj, dol)) {
    return null;
  }

  const present = line.present_days;
  const working =
    line.total_days != null && line.total_days !== ""
      ? line.total_days
      : line.working_days != null && line.working_days !== ""
        ? line.working_days
        : line.month_days;

  if (present == null || present === "" || working == null || working === "") {
    return null;
  }
  const p = num(present);
  const w = num(working);
  if (!(w > 0) || !Number.isFinite(p)) return null;

  const derived = Math.max(0, Math.round((w - p) * 10) / 10);

  const rates =
    opts.componentRates ||
    extractFullComponentRates(line, opts.componentRateKeys || null);
  const earned =
    opts.earnedAmounts ||
    extractEarnedComponentAmounts(line, opts.componentRateKeys || null);

  if (Object.keys(rates).length && Object.keys(earned).length) {
    const check = verifyLegacyProrationSelfCheck({
      componentRates: rates,
      earnedAmounts: earned,
      workingDays: w,
      derivedLwpDays: derived,
    });
    if (!check.ok) return null;
  }

  return derived;
}

/** Earned amounts from a processed line (for self-check). */
export function extractEarnedComponentAmounts(line, onlyKeys = null) {
  if (!line || typeof line !== "object") return {};
  const cj = line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const pick = (...vals) => {
    for (const v of vals) {
      if (v != null && v !== "" && Number.isFinite(Number(v))) return num(v);
    }
    return null;
  };
  const candidates = {
    Basic: pick(line.basic_earned, cj.basic_earned),
    HRA: pick(line.hra_earned, cj.hra_earned),
    "Special Allowance": pick(
      line.special_earned,
      line.special_allowance,
      cj.special_earned
    ),
    Uniform: pick(line.uniform_earned, cj.uniform_earned),
    Telephone: pick(line.telephone_earned, cj.telephone_earned),
    "Conveyance Allowance": pick(line.conveyance_earned, cj.conveyance_earned),
    "Medical Allowance": pick(line.medical_earned, cj.medical_earned),
    "Advance Against Statutory Bonus": pick(line.stat_bonus_earned, cj.stat_bonus_earned),
    "Performance Incentive": pick(line.perf_incentive_earned, cj.perf_incentive_earned),
  };
  const extras = Array.isArray(cj.extra_earnings) ? cj.extra_earnings : [];
  for (const row of extras) {
    const label = String(row?.label || "").trim();
    if (!label) continue;
    const earned = pick(row.earned, row.amount);
    if (earned != null) candidates[label] = earned;
  }
  const allow = onlyKeys ? new Set(onlyKeys) : null;
  const out = {};
  for (const [k, v] of Object.entries(candidates)) {
    if (v == null) continue;
    if (allow && !allow.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Max days still regularisable for an original month.
 * @returns {{ ok: true, remaining: number, originalLwp: number } | { ok: false, error: string }}
 */
export function remainingRegularisableDays({
  line,
  alreadyRegularisedDays = 0,
  dateOfJoining = null,
  dateOfLeaving = null,
  monthKey = null,
}) {
  const doj = dateOfJoining ?? line?.date_of_joining;
  const dol = dateOfLeaving ?? line?.date_of_leaving ?? line?.date_of_exit;
  const mk =
    normalizeMonthKey(monthKey || line?.month_key || line?.original_month) ||
    normalizeMonthKey(line?.start_month);

  // Prefer an explicit stored LWP (incl. calendar go-live rows).
  const stored = line?.lwp_days;
  const basis = normalizeProrationBasis(line?.proration_basis);
  if (stored != null && stored !== "" && (basis === PRORATION_BASIS_CALENDAR_DAYS || num(stored) > 0)) {
    const originalLwp = Math.max(0, num(stored));
    const already = Math.max(0, num(alreadyRegularisedDays));
    const remaining = Math.max(0, Math.round((originalLwp - already) * 10) / 10);
    return { ok: true, remaining, originalLwp };
  }

  if (mk && isPartialServiceMonth(mk, doj, dol)) {
    return {
      ok: false,
      error:
        "Cannot regularise LWP for this joiner/exit month: deducted LWP was not stored on the salary line, and deriving it from present/working days would mix inactive (pre-joining / post-exit) days with LWP.",
    };
  }

  const present = line?.present_days;
  const working =
    line?.total_days != null && line.total_days !== ""
      ? line.total_days
      : line?.working_days != null && line.working_days !== ""
        ? line.working_days
        : line?.month_days;

  if (present == null || present === "" || working == null || working === "") {
    return {
      ok: false,
      error:
        "Cannot regularise LWP for this month: deducted LWP days are not stored on the salary line, and present/working days are missing so the old shortfall cannot be derived.",
    };
  }

  const p = num(present);
  const w = num(working);
  if (!(w > 0) || !Number.isFinite(p)) {
    return {
      ok: false,
      error:
        "Cannot regularise LWP for this month: deducted LWP days are not stored, and present/working days are invalid.",
    };
  }

  const derived = Math.max(0, Math.round((w - p) * 10) / 10);
  const rates = extractFullComponentRates(line);
  const earned = extractEarnedComponentAmounts(line);
  if (Object.keys(rates).length && Object.keys(earned).length) {
    const check = verifyLegacyProrationSelfCheck({
      componentRates: rates,
      earnedAmounts: earned,
      workingDays: w,
      derivedLwpDays: derived,
    });
    if (!check.ok) {
      return { ok: false, error: check.error, mismatches: check.mismatches };
    }
  }

  const already = Math.max(0, num(alreadyRegularisedDays));
  const remaining = Math.max(0, Math.round((derived - already) * 10) / 10);
  return { ok: true, remaining, originalLwp: derived };
}

/**
 * Validate a regularisation request before creating an Unpaid/Paid ledger row.
 * Cumulative: alreadyRegularisedDays + request ≤ original LWP.
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function validateRegularisationRequest({
  days,
  line,
  alreadyRegularisedDays = 0,
  alreadyApplied = false,
  dateOfJoining = null,
  dateOfLeaving = null,
  monthKey = null,
}) {
  if (alreadyApplied) {
    return { ok: false, error: "This LWP regularisation has already been applied and cannot be paid twice." };
  }
  const req = num(days);
  if (!(req > 0)) {
    return { ok: false, error: "Regularisation days must be greater than zero." };
  }
  const rem = remainingRegularisableDays({
    line,
    alreadyRegularisedDays,
    dateOfJoining,
    dateOfLeaving,
    monthKey,
  });
  if (!rem.ok) return rem;
  if (req - rem.remaining > DAY_EPS) {
    return {
      ok: false,
      error: `Cannot regularise ${req} day(s): only ${rem.remaining} LWP day(s) were deducted in the original month (of ${rem.originalLwp}).`,
    };
  }
  return { ok: true };
}

/**
 * Option A month proration for a full-service employee.
 * Joiner/exit months must NOT call this — keep present/working path unchanged.
 */
export function computeGoLiveMonthProration({
  rates,
  monthKey,
  calendarDays,
  lwpDays,
  dateOfJoining = null,
  dateOfLeaving = null,
}) {
  const mk = normalizeMonthKey(monthKey);
  if (isPartialServiceMonth(mk, dateOfJoining, dateOfLeaving)) {
    return {
      ok: false,
      error:
        "Joiner/exit month: use existing present/working-days proration (unchanged). Option A calendar−LWP does not apply.",
      prorationBasis: PRORATION_BASIS_WORKING_DAYS,
    };
  }
  const md = calendarDays != null ? num(calendarDays) : calendarDaysInYm(mk);
  const lwp = Math.max(0, num(lwpDays));
  const result = computeCalendarLwpProration({ rates, monthDays: md, lwpDays: lwp });
  return { ok: true, ...result };
}

/**
 * Whether a Unpaid/Paid row should become arrear component lines (not lump credit).
 * Held rows are never expanded.
 */
export function shouldExpandAsArrearLines(row) {
  if (!row) return false;
  const status = String(row.status || "").toLowerCase();
  if (status === "hold" || status === "held") return false;
  if (status === "closed") return false;
  if (normalizeSettleVia(row.settle_via) !== SETTLE_VIA_ARREAR_LINES) return false;
  if (!row.source_leave_request_id && !row.original_month && !row.lwp_days) {
    // Still allow if settle_via is set explicitly.
  }
  return true;
}

/**
 * Exclude LWP-reg arrear_lines rows from the generic Unpaid/Paid signed credit.
 */
export function unpaidPaidFeedsLumpCredit(row) {
  if (!row) return false;
  if (shouldExpandAsArrearLines(row)) return false;
  return true;
}

/**
 * Full arrear payload for one open LWP-reg ledger row + original processed line.
 */
export function buildArrearsFromLedgerAndLine({
  ledgerRow,
  originalLine,
  componentRateKeys = null,
}) {
  if (!shouldExpandAsArrearLines(ledgerRow)) {
    return { ok: false, error: "Ledger row is not expandable as arrear lines.", lines: [], total: 0 };
  }
  const days = num(ledgerRow.lwp_days != null ? ledgerRow.lwp_days : ledgerRow.days);
  if (!(days > 0)) {
    return { ok: false, error: "Ledger row has no LWP days to pay as arrears.", lines: [], total: 0 };
  }

  const originalMonth =
    normalizeMonthKey(ledgerRow.original_month) ||
    normalizeMonthKey(originalLine?.month_key) ||
    "";

  const basis = normalizeProrationBasis(
    originalLine?.proration_basis || ledgerRow.proration_basis
  );
  const { divisorDays } = resolveArrearDivisor({
    prorationBasis: basis,
    originalMonthKey: originalMonth,
    workingDays: originalLine?.total_days ?? originalLine?.working_days ?? originalLine?.month_days,
    calendarDays: originalLine?.month_days_calendar ?? calendarDaysInYm(originalMonth),
  });
  if (!(divisorDays > 0)) {
    return { ok: false, error: "Cannot resolve original month divisor for arrears.", lines: [], total: 0 };
  }

  const rates = extractFullComponentRates(originalLine, componentRateKeys);
  if (!Object.keys(rates).length) {
    return { ok: false, error: "Original month line has no component rates for arrears.", lines: [], total: 0 };
  }

  const { lines, total } = computeArrearLines({
    componentRates: rates,
    arrearDays: days,
    divisorDays,
  });
  return {
    ok: true,
    lines,
    total,
    arrearDays: days,
    divisorDays,
    prorationBasis: basis,
    originalMonth,
  };
}

/**
 * Pull full monthly component rates from a processed Admin Salary line.
 * Prefers *_full fields / source snapshot; falls back to earned only when LWP was 0
 * (earned === full). Callers for arrears should pass the locked original line.
 */
export function extractFullComponentRates(line, onlyKeys = null) {
  if (!line || typeof line !== "object") return {};
  const cj = line.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};

  const pick = (...vals) => {
    for (const v of vals) {
      if (v != null && v !== "" && Number.isFinite(Number(v))) return num(v);
    }
    return null;
  };

  const candidates = {
    Basic: pick(line.basic_full, cj.basic_full, snap.basic_full, line.basic_earned),
    HRA: pick(line.hra_full, cj.hra_full, snap.hra_full, line.hra_earned),
    "Special Allowance": pick(
      line.special_full,
      cj.special_full,
      snap.special_full,
      line.special_allowance,
      line.special_earned
    ),
    Uniform: pick(line.uniform_full, cj.uniform_full, snap.uniform_full),
    Telephone: pick(line.telephone_full, cj.telephone_full, snap.telephone_full),
    "Conveyance Allowance": pick(
      line.conveyance_full,
      cj.conveyance_full,
      snap.conveyance_full,
      line.conveyance_earned
    ),
    "Medical Allowance": pick(
      line.medical_full,
      cj.medical_full,
      snap.medical_full,
      line.medical_earned
    ),
    "Advance Against Statutory Bonus": pick(
      line.stat_bonus_full,
      cj.stat_bonus_full,
      snap.stat_bonus_full,
      line.stat_bonus_earned
    ),
    "Performance Incentive": pick(
      line.perf_incentive_full,
      cj.perf_incentive_full,
      snap.perf_incentive_full,
      line.perf_incentive_earned
    ),
  };

  // Extra Part A components from annexure snapshot
  const extras = Array.isArray(cj.extra_earnings)
    ? cj.extra_earnings
    : Array.isArray(snap.extra_earnings)
      ? snap.extra_earnings
      : [];
  for (const row of extras) {
    const label = String(row?.label || "").trim();
    if (!label) continue;
    const full = pick(row.full, row.monthly, row.amount, row.earned);
    if (full != null) candidates[label] = full;
  }

  const allow = onlyKeys ? new Set(onlyKeys) : null;
  const out = {};
  for (const [k, v] of Object.entries(candidates)) {
    if (v == null || v <= 0) continue;
    if (allow && !allow.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function lineBags(line) {
  const cj = line?.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  const ax =
    cj.annexure && typeof cj.annexure === "object"
      ? cj.annexure
      : snap.annexure && typeof snap.annexure === "object"
        ? snap.annexure
        : {};
  return { cj, snap, ax };
}

function pickNum(...vals) {
  for (const v of vals) {
    if (v == null || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** LWP days stored on a processed month line. 0 when that month had none. */
export function lwpDaysOnLine(line) {
  const { cj, snap } = lineBags(line);
  const n = pickNum(line?.lwp_days, cj.lwp_days, snap.lwp_days);
  return n != null && n > 0 ? n : 0;
}

/** Working-day divisor used when that month’s salary was prorated. */
export function arrearDivisorDays(line) {
  const { cj, snap } = lineBags(line);
  const n = pickNum(
    line?.total_days,
    cj.total_days,
    snap.total_days,
    line?.working_days,
    line?.month_days,
    cj.month_days
  );
  if (n != null && n > 0) return n;
  const mk = String(line?.month_key || cj.pay_month_key || snap.pay_month_key || "").slice(0, 7);
  return calendarDaysInYm(mk) || 0;
}

function fullRate(full, earned, lwp, divisor) {
  if (full != null && full > 0) return full;
  const paid = num(divisor) - num(lwp);
  if (earned != null && earned > 0 && paid > 0 && num(lwp) > 0) return (earned * num(divisor)) / paid;
  return 0;
}

/**
 * Next month’s arrear slip from the previous month’s LWP.
 * Returns null when the previous month had no LWP — that month keeps the original slip.
 * Amounts are paise (rate × LWP days / working days), not rounded to a rupee.
 */
export function lwpArrearsFromPreviousLine(previousLine) {
  if (!previousLine) return null;
  const lwp = lwpDaysOnLine(previousLine);
  if (!(lwp > 0)) return null;
  const divisor = arrearDivisorDays(previousLine);
  if (!(divisor > 0)) return null;
  const { cj, snap, ax } = lineBags(previousLine);
  const specs = [
    ["Basic", "basic_full", "basic_earned"],
    ["HRA", "hra_full", "hra_earned"],
    ["Conveyance Allowance", "conveyance_full", "conveyance_earned"],
    ["Advance Against Statutory Bonus", "stat_bonus_full", "stat_bonus_earned"],
    ["Medical Allowance", "medical_full", "medical_earned"],
    ["Special Allowance", "special_full", "special_allowance"],
    ["Performance Incentive", "perf_incentive_full", "perf_incentive_earned"],
  ];
  const earnings = [];
  for (const [label, fullKey, earnedKey] of specs) {
    const rate = fullRate(
      pickNum(previousLine[fullKey], cj[fullKey], snap[fullKey], ax[fullKey]),
      pickNum(previousLine[earnedKey], cj[earnedKey], snap[earnedKey]),
      lwp,
      divisor
    );
    const amount = arrearPaise(rate, lwp, divisor);
    if (amount > 0) earnings.push({ label: `Arrears of ${label}`, amount });
  }
  const pfArrear = arrearPaise(
    fullRate(
      pickNum(ax.ee_pf_full, cj.ee_pf_full, previousLine.ee_pf_full, cj.emp_pf_full),
      pickNum(previousLine.emp_pf, cj.emp_pf),
      lwp,
      divisor
    ),
    lwp,
    divisor
  );
  const esicArrear = arrearPaise(
    fullRate(
      pickNum(ax.ee_esic_full, cj.ee_esic_full, previousLine.ee_esic_full),
      pickNum(previousLine.emp_esic, cj.emp_esic),
      lwp,
      divisor
    ),
    lwp,
    divisor
  );
  return {
    prevAdjDays: -Math.abs(lwp),
    lwpDays: lwp,
    divisorDays: divisor,
    earnings,
    pfArrear,
    esicArrear,
  };
}
