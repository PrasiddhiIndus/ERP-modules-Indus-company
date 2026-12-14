/**
 * Admin → Daily Attendance Register: hover text for Half Day (HD) marks showing that day's actual punch
 * times from the existing punch lookup (buildPunchLookupByEmpDate → { punchIn, punchOut, punchCount }).
 * Display only — nothing here changes marks, calculations, punch sync or manual overrides.
 */

export const HD_TOOLTIP_HEADING = "Half Day (HD) — punch times";
export const HD_PUNCH_NOT_RECORDED = "Not Recorded";
export const HD_NO_PUNCH_DATA = "No punch records found for this date.";

/** True only for the plain HD mark (stored or displayed); composite half-day marks keep their own hover text. */
export function isRegisterHdMark(value, displayMark) {
  return String(value ?? "").trim() === "HD" || String(displayMark ?? "").trim() === "HD";
}

/** "10:45" / "14:30:00" → "10:45 AM" / "2:30 PM". Unrecognised text is returned as it is. */
export function formatPunchTime12h(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?$/);
  if (!m) return s;
  let h = Number(m[1]);
  const min = m[2];
  if (m[3]) {
    const pm = m[3].toUpperCase() === "PM";
    if (h < 1 || h > 12) return s;
    return `${h}:${min} ${pm ? "PM" : "AM"}`;
  }
  if (h > 23 || Number(min) > 59) return s;
  const suffix = h >= 12 ? "PM" : "AM";
  h %= 12;
  if (h === 0) h = 12;
  return `${h}:${min} ${suffix}`;
}

/**
 * Tooltip body for one HD cell.
 *   both punches → "In: 10:45 AM | Out: 2:30 PM"
 *   one punch    → the time it has, and "Not Recorded" for the other
 *   none         → HD_NO_PUNCH_DATA
 */
export function hdPunchTooltipText(punchInfo) {
  const inT = formatPunchTime12h(punchInfo?.punchIn);
  const outT = formatPunchTime12h(punchInfo?.punchOut);
  if (!inT && !outT) return HD_NO_PUNCH_DATA;
  return `In: ${inT || HD_PUNCH_NOT_RECORDED} | Out: ${outT || HD_PUNCH_NOT_RECORDED}`;
}
