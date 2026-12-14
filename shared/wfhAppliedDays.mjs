/**
 * WFH applied-day count (ERP + Indus One — keep in sync with
 * Indus-one/src/indus-one/utils/wfhAppliedDays.ts).
 *
 * `wfh_requests.days` is a *per-date portion* (0.5 or 1.0), not a calendar total.
 * Applied days = eligible working dates in [from, to] × portion.
 * Eligible excludes weekly offs (default: Sunday + 3rd Saturday) and NH/PH.
 */

/** @param {string|null|undefined} value */
export function normalizeWfhIsoDate(value) {
  if (value == null) return null;
  const s = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return s;
}

/** True when `day` is the 3rd Saturday of its calendar month (1-based day). */
export function isThirdSaturdayOfMonth(year, month, day) {
  if (new Date(year, month - 1, day).getDay() !== 6) return false;
  let saturdays = 0;
  for (let d = 1; d <= day; d += 1) {
    if (new Date(year, month - 1, d).getDay() === 6) saturdays += 1;
  }
  return saturdays === 3;
}

/**
 * Default Employee Master weekly-off: Sunday + 3rd Saturday.
 * (Custom patterns can be supplied via `isNonWorkingDate` / `weeklyOffPattern`.)
 */
export function isDefaultWfhWeeklyOffDate(isoDate) {
  const d = normalizeWfhIsoDate(isoDate);
  if (!d) return false;
  const year = Number(d.slice(0, 4));
  const month = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  return (
    new Date(year, month - 1, day).getDay() === 0 || isThirdSaturdayOfMonth(year, month, day)
  );
}

/**
 * @param {string} isoDate
 * @param {'sun_3rd_sat'|'sun_only'|'third_sat_only'|'none'} [pattern]
 */
export function isWfhWeeklyOffDate(isoDate, pattern = "sun_3rd_sat") {
  const d = normalizeWfhIsoDate(isoDate);
  if (!d) return false;
  const year = Number(d.slice(0, 4));
  const month = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  const dow = new Date(year, month - 1, day).getDay();
  switch (pattern) {
    case "none":
      return false;
    case "sun_only":
      return dow === 0;
    case "third_sat_only":
      return isThirdSaturdayOfMonth(year, month, day);
    case "sun_3rd_sat":
    default:
      return dow === 0 || isThirdSaturdayOfMonth(year, month, day);
  }
}

/** @param {string|null|undefined} fromDate @param {string|null|undefined} toDate */
export function enumerateWfhDates(fromDate, toDate) {
  const from = normalizeWfhIsoDate(fromDate);
  const to = normalizeWfhIsoDate(toDate);
  if (!from || !to || from > to) return [];
  const out = [];
  const cur = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  while (cur <= end) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, "0");
    const day = String(cur.getDate()).padStart(2, "0");
    out.push(`${y}-${m}-${day}`);
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

function holidaySetHas(holidayDates, iso) {
  if (!holidayDates || !iso) return false;
  if (holidayDates instanceof Set) return holidayDates.has(iso);
  if (Array.isArray(holidayDates)) {
    return holidayDates.some((h) => normalizeWfhIsoDate(h) === iso);
  }
  return false;
}

/**
 * Non-working for WFH day count: weekly off and/or NH/PH.
 * @param {string} isoDate
 * @param {{
 *   holidayDates?: Set<string>|string[]|null,
 *   weeklyOffPattern?: 'sun_3rd_sat'|'sun_only'|'third_sat_only'|'none',
 *   applyHolidays?: boolean,
 *   isNonWorkingDate?: (iso: string) => boolean,
 * }} [options]
 */
export function isWfhNonWorkingDate(isoDate, options = {}) {
  const iso = normalizeWfhIsoDate(isoDate);
  if (!iso) return true;
  if (typeof options.isNonWorkingDate === "function") {
    return Boolean(options.isNonWorkingDate(iso));
  }
  const pattern = options.weeklyOffPattern || "sun_3rd_sat";
  if (isWfhWeeklyOffDate(iso, pattern)) return true;
  if (options.applyHolidays === false) return false;
  return holidaySetHas(options.holidayDates, iso);
}

/**
 * Per-date portion only. Legacy rows may store a calendar span (≥2) in `days`;
 * those must not be treated as a multiplier — full-day portion is always 1.
 */
export function wfhDayPortion(days) {
  const n = Number(days);
  if (Number.isFinite(n) && n > 0 && n < 1) return 0.5;
  return 1;
}

/**
 * @param {{ from_date?: string, to_date?: string, days?: number|string|null }} row
 * @param {{
 *   holidayDates?: Set<string>|string[]|null,
 *   weeklyOffPattern?: 'sun_3rd_sat'|'sun_only'|'third_sat_only'|'none',
 *   applyHolidays?: boolean,
 *   isNonWorkingDate?: (iso: string) => boolean,
 * }} [options]
 */
export function computeWfhAppliedDays(row, options = {}) {
  const portion = wfhDayPortion(row?.days);
  if (portion < 1) return 0.5;

  const from = normalizeWfhIsoDate(row?.from_date);
  const to = normalizeWfhIsoDate(row?.to_date);
  if (!from || !to) return portion;

  const working = enumerateWfhDates(from, to).filter(
    (iso) => !isWfhNonWorkingDate(iso, options)
  );
  return working.length;
}
