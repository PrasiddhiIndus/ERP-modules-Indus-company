import { parseDateOnlyLocal } from "./dateFormat";
import { assignmentOverlapsRange, getRange, personVisibleInRange } from "./salaryCycle";

export const GENERAL_CODES = ["", "P", "HD", "WO", "L", "NH-PH", "CO"];
export const ABCG_CODES = ["", "A", "B", "C", "G", "HD", "WO", "L", "CO"];

/** Sentinel used in the attendance dropdown for free-form numeric entry (“Custom duty”). */
export const CUSTOM_DUTY_OPTION = "__custom__";

export function codesForShiftType(shiftType) {
  return shiftType === "ABCG" ? ABCG_CODES : GENERAL_CODES;
}

export function siteAllowsCustomizedDutyHours(site) {
  return site?.customized_duty_hours === true;
}

/**
 * Parse a free-form duty value from an attendance cell (e.g. "0.5", "0.75", "4", "8", "4.1").
 * Letter codes never parse as custom duty.
 * Stored values may be day fractions (≤ 1) or duty hours (> 1).
 */
export function parseCustomDutyValue(code) {
  const raw = String(code ?? "").trim();
  if (!raw || /[A-Za-z]/.test(raw)) return null;
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 24) return null;
  return Math.round(n * 100) / 100;
}

/** Normalize a custom duty number for storage in att_code. */
export function formatCustomDutyValue(value) {
  const n = parseCustomDutyValue(value);
  if (n == null) return "";
  if (Number.isInteger(n)) return String(n);
  return String(n);
}

export function isCustomDutyCode(code, site) {
  if (!siteAllowsCustomizedDutyHours(site)) return false;
  return parseCustomDutyValue(code) != null;
}

/**
 * Convert a custom-duty cell value into attendance-day credit.
 *
 * Convention (Customized Duty Hours sites):
 * - value ≤ 1  → already a day fraction (0.5, 0.75, 0.51, …)
 * - value > 1  → duty hours ÷ site duty_hours (8 or 12)
 *
 * Example (8 h shift): 4.1 hours → 4.1 / 8 = 0.51 day (not 4.1 days).
 */
export function customDutyToDayCredit(codeOrNumber, site) {
  const value = parseCustomDutyValue(codeOrNumber);
  if (value == null) return null;
  if (value <= 1) return value;
  const dutyHours = getSiteDutyHours(site);
  if (dutyHours <= 0) return null;
  return roundDutyTotal(value / dutyHours);
}

/** Hours represented by a custom-duty cell (for display). Day fractions convert back via site hours. */
export function customDutyToHours(codeOrNumber, site) {
  const value = parseCustomDutyValue(codeOrNumber);
  if (value == null) return null;
  if (value > 1) return value;
  return roundDutyTotal(value * getSiteDutyHours(site));
}

/**
 * Site Master NH/PH day factor. Blank/invalid → default 1; 0 is kept as 0.
 */
export function resolveNhPhFactor(raw, fallback = 1) {
  if (raw === null || raw === undefined) return fallback;
  const text = String(raw).trim();
  if (!text) return fallback;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

export function getDutyContribution(code, site, dateString) {
  const nh = dateString ? isNhPhDay(site, dateString) : false;
  const presentFactor = nh ? resolveNhPhFactor(site?.nh_ph_present) : 1;
  if (siteAllowsCustomizedDutyHours(site)) {
    const dayCredit = customDutyToDayCredit(code, site);
    if (dayCredit != null) return roundDutyTotal(dayCredit * presentFactor);
  }
  const normalized = (code || "").trim().toUpperCase();
  if (normalized === "P" || normalized === "A" || normalized === "B" || normalized === "C" || normalized === "G") {
    return presentFactor;
  }
  if (normalized === "HD") return roundDutyTotal(0.5 * presentFactor);
  return 0;
}

/** Dropdown letter codes for a site (custom duty is a separate free-form option in the UI). */
export function attendanceCodesForSite(site) {
  return codesForShiftType(site?.shift_type);
}

/** Site duty-day length used when converting OT hours → duty units (8 or 12). */
export function getSiteDutyHours(site) {
  return Number(site?.duty_hours) === 12 ? 12 : 8;
}

/** Hard cap for OT hours on any site. */
export const MAX_OT_HOURS = 16;

/**
 * Custom OT billing uses a fixed 8-hour equivalent day for Total OT
 * (OT Hours ÷ 8), independent of the site's duty_hours setting.
 */
export const CUSTOM_OT_EQUIVALENT_HOURS = 8;

/** Custom OT sites may store fractional hours (e.g. 3.78); other modes stay whole hours. */
export function siteAllowsDecimalOt(site) {
  return site?.custom_ot === true;
}

/**
 * Parse OT input for persistence / import.
 * - Custom OT: keep up to 2 decimal places (e.g. 3.78)
 * - Regular OT / OT in hours: whole hours only (existing behaviour)
 * Always clamps to 0…MAX_OT_HOURS.
 */
export function parseOtHours(value, site) {
  const raw = String(value ?? "").trim().replace(/,/g, "");
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const capped = Math.min(n, MAX_OT_HOURS);
  if (siteAllowsDecimalOt(site)) {
    return Math.round(capped * 100) / 100;
  }
  return Math.floor(capped) || 0;
}

/** Convert accumulated OT hours → equivalent OT days for Custom OT (hours ÷ 8). */
export function customOtHoursToDays(otHours) {
  const hours = Number(otHours) || 0;
  if (hours <= 0) return 0;
  return roundDutyTotal(hours / CUSTOM_OT_EQUIVALENT_HOURS);
}

/**
 * Convert OT into duty units for totals.
 * - regular_ot sites: any OT hours on a day count as 1 duty
 * - custom_ot sites: hours / 8 (billing equivalent days)
 * - otherwise: hours / site duty_hours (8 or 12)
 */
export function getOtDutyContribution(otHours, site) {
  const hours = Number(otHours) || 0;
  if (hours <= 0) return 0;
  if (site?.regular_ot === true) return 1;
  if (siteAllowsDecimalOt(site)) return hours / CUSTOM_OT_EQUIVALENT_HOURS;
  return hours / getSiteDutyHours(site);
}

/** Attendance mark duty + OT duty for one record (designation-scoped row). */
export function getRecordDutyContribution(record, site) {
  if (!record) return 0;
  const dateString = record.att_date || record.dateString || null;
  return getDutyContribution(record.att_code, site, dateString) + getOtDutyContribution(record.ot_hours, site);
}

export function roundDutyTotal(value) {
  const n = Number(value) || 0;
  return Math.round(n * 100) / 100;
}

export function normalizeNhPhDateList(raw) {
  if (!raw || !Array.isArray(raw)) return [];
  const set = new Set();
  for (const entry of raw) {
    let s = "";
    if (typeof entry === "string") s = entry.split("T")[0];
    else if (entry && typeof entry === "object" && entry.date) s = String(entry.date).split("T")[0];
    if (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) set.add(s);
  }
  return Array.from(set).sort();
}

export function isNhPhDay(site, dateString) {
  if (!site || !Array.isArray(site.nh_ph_dates)) return false;
  const key = String(dateString).split("T")[0];
  const list = normalizeNhPhDateList(site.nh_ph_dates);
  return list.includes(key);
}

export function getDateVisibility(dayDate, cycleYear) {
  const dayDateNormalized = new Date(dayDate);
  dayDateNormalized.setHours(0, 0, 0, 0);
  const jan1st = new Date(cycleYear, 0, 1);
  jan1st.setHours(0, 0, 0, 0);
  if (dayDateNormalized >= jan1st) {
    return { visible: true, editable: true };
  }
  return { visible: false, editable: false };
}

/** Last working day (inactive/leaving date). Days after this are closed on the grid. */
export function personInactiveDate(person) {
  if (!person?.leaving_date) return null;
  return parseDateOnlyLocal(person.leaving_date);
}

export function canMarkAttendance(employee, assignment, dayDate) {
  if (!employee) return false;
  if (employee.is_active === false && !personInactiveDate(employee)) return false;

  const joiningDate = parseDateOnlyLocal(employee.joining_date);
  if (joiningDate && dayDate < joiningDate) return false;

  const leavingDate = personInactiveDate(employee);
  if (leavingDate && dayDate > leavingDate) return false;

  if (assignment && assignment.to_date) {
    const assignmentEndDate = new Date(assignment.to_date);
    assignmentEndDate.setHours(0, 0, 0, 0);
    if (dayDate > assignmentEndDate) return false;
  }

  return true;
}

/**
 * Cell is closed (blank grey, non-editable): before joining or after inactive/leaving date.
 * Does not delete saved attendance — callers only hide/disable display.
 */
export function isInactiveCellClosed(employee, dayDate) {
  if (!employee) return true;
  const leave = personInactiveDate(employee);
  if (leave && dayDate > leave) return true;
  const join = parseDateOnlyLocal(employee.joining_date);
  if (join && dayDate < join) return true;
  return false;
}

export function isRowEditingRestricted(employee) {
  if (!employee) return true;
  if (employee.is_active === false && !personInactiveDate(employee)) return true;
  return false;
}

export function siteAssignmentOverlapsMonth(assignment, year, month) {
  const startDay = 1;
  const endDay = 31;
  const range = getRange(year, month, startDay, endDay);
  return assignmentOverlapsRange(assignment, range);
}

export function isOpenSiteAssignment(assignment) {
  return assignment && (assignment.to_date == null || assignment.to_date === "");
}

export function buildSiteRosterFromAssignments(assignmentsData, year, month, startDay = 1, endDay = 31) {
  const range = getRange(year, month, startDay, endDay);
  const byPerson = new Map();
  (assignmentsData || []).forEach((assignment) => {
    if (!assignmentOverlapsRange(assignment, range)) return;
    const personId = assignment.person_id;
    const existing = byPerson.get(personId);
    const open = isOpenSiteAssignment(assignment);
    if (!existing) {
      byPerson.set(personId, { personId, assignment, hasOpenAssignment: open });
      return;
    }
    if (open && !existing.hasOpenAssignment) {
      byPerson.set(personId, { personId, assignment, hasOpenAssignment: true });
    }
  });
  return Array.from(byPerson.values());
}

/**
 * Show on the month grid when the salary cycle overlaps employment.
 * Inactive without a leaving date never appears. With a leaving date, the person
 * appears in the leaving month (cells after that date are closed) and is hidden
 * from later months.
 */
export function personIsVisibleInAttendanceMonth(person, year, month, hasOpenAssignment = false, startDay = 1, endDay = 31) {
  const range = getRange(year, month, startDay, endDay);
  if (person?.is_active === false && !personInactiveDate(person)) return false;
  return personVisibleInRange(person, range);
}

export function applySandwichOnMap(attendanceMap, personId, changedDate, days, sandwichRule) {
  if (!sandwichRule) return { map: attendanceMap, updates: [] };
  const dayIndex = days.findIndex((d) => d.dateString === changedDate);
  if (dayIndex < 1 || dayIndex >= days.length - 1) return { map: attendanceMap, updates: [] };

  const updates = [];
  const key = (id, date) => `${id}_${date}`;
  const codeOf = (record) => (record ? record.att_code : "") || "";

  const convert = (dateStr) => {
    const k = key(personId, dateStr);
    const rec = attendanceMap[k];
    if (!rec) return;
    updates.push({ record: rec, att_code: "L" });
  };

  const prevDay = days[dayIndex - 1];
  const nextDay = days[dayIndex + 1];
  const prevCode = codeOf(attendanceMap[key(personId, prevDay.dateString)]);
  const currentCode = codeOf(attendanceMap[key(personId, changedDate)]);
  const nextCode = codeOf(attendanceMap[key(personId, nextDay.dateString)]);

  if (prevCode === "L" && currentCode === "NH-PH" && nextCode === "L") convert(changedDate);
  if (prevCode === "L" && currentCode === "WO" && nextCode === "L") convert(changedDate);

  if (currentCode === "L") {
    if (dayIndex >= 2) {
      const prevPrevDay = days[dayIndex - 2];
      const prevPrevCode = codeOf(attendanceMap[key(personId, prevPrevDay.dateString)]);
      if (prevPrevCode === "L" && prevCode === "NH-PH" && currentCode === "L") convert(prevDay.dateString);
      if (prevPrevCode === "L" && prevCode === "WO" && currentCode === "L") convert(prevDay.dateString);
    }
    if (dayIndex < days.length - 2) {
      const nextNextDay = days[dayIndex + 2];
      const nextNextCode = codeOf(attendanceMap[key(personId, nextNextDay.dateString)]);
      if (currentCode === "L" && nextCode === "NH-PH" && nextNextCode === "L") convert(nextDay.dateString);
      if (currentCode === "L" && nextCode === "WO" && nextNextCode === "L") convert(nextDay.dateString);
    }
  }

  const nextMap = { ...attendanceMap };
  updates.forEach((u) => {
    const k = key(personId, u.record.att_date);
    nextMap[k] = { ...u.record, att_code: "L" };
  });
  return { map: nextMap, updates };
}

export function computeEmployeeTotals(employee, visibleDays, getRecord, site) {
  const joiningDate = parseDateOnlyLocal(employee.joining_date);
  let totalPresent = 0;
  let totalLeave = 0;
  let totalWeekoff = 0;
  let appliedWeekoff = 0;
  let totalNH_PH = 0;
  let totalOtHours = 0;
  let totalOtDaysRegular = 0;
  let weekoffTowardTotalPresent = 0;
  let totalCO = 0;
  const regularOt = site?.regular_ot === true;
  const customOt = siteAllowsDecimalOt(site);

  visibleDays.forEach((dayInfo) => {
    const record = getRecord(employee.id, dayInfo.dateString, employee.grid_designation || employee.designation);
    const dayDate = new Date(dayInfo.date);
    dayDate.setHours(0, 0, 0, 0);
    if (isInactiveCellClosed(employee, dayDate)) return;
    if (joiningDate && dayDate < joiningDate) return;

    const addOt = () => {
      const hours = Number(record?.ot_hours) || 0;
      if (hours <= 0) return;
      if (regularOt) totalOtDaysRegular += 1;
      else totalOtHours += hours;
    };

    if (!record || !record.att_code) {
      if (record && record.ot_hours) addOt();
      return;
    }

    const rawCode = String(record.att_code || "").trim();
    const code = rawCode.toUpperCase();
    const customDutyDays = siteAllowsCustomizedDutyHours(site)
      ? customDutyToDayCredit(rawCode, site)
      : null;
    const nh = isNhPhDay(site, dayInfo.dateString);
    // On NH/PH calendar dates, Site Master factors replace the default day value (1 / 0.5).
    const presentFactor = nh ? resolveNhPhFactor(site?.nh_ph_present) : 1;
    const leaveFactor = nh ? resolveNhPhFactor(site?.nh_ph_leave) : 1;
    const weekoffFactor = nh ? resolveNhPhFactor(site?.nh_ph_weekoff) : 1;

    if (nh && (code || customDutyDays != null)) {
      let weightage = 0;
      if (customDutyDays != null) {
        weightage = customDutyDays * presentFactor;
      } else if (code === "P" || code === "A" || code === "B" || code === "C" || code === "G") {
        weightage = presentFactor;
      } else if (code === "HD") {
        weightage = presentFactor * 0.5 + leaveFactor * 0.5;
      } else if (code === "L") {
        weightage = leaveFactor;
      } else if (code === "WO") {
        weightage = weekoffFactor;
      } else if (code === "CO") {
        weightage = presentFactor;
      }
      totalNH_PH += weightage;
    }

    if (customDutyDays != null) {
      totalPresent += customDutyDays * presentFactor;
    } else if (code === "P" || code === "A" || code === "B" || code === "C" || code === "G") {
      totalPresent += presentFactor;
    } else if (code === "HD") {
      totalPresent += 0.5 * presentFactor;
      totalLeave += 0.5 * leaveFactor;
    } else if (code === "L") {
      totalLeave += leaveFactor;
    } else if (code === "WO") {
      totalWeekoff += weekoffFactor;
      appliedWeekoff += weekoffFactor;
      if (site && site.weekoff_counts_as_present === true && !nh) {
        weekoffTowardTotalPresent += weekoffFactor;
      }
    } else if (code === "CO") {
      totalCO++;
      totalPresent += presentFactor;
    }

    if (record.ot_hours) addOt();
  });

  const roundedHours = Math.round(totalOtHours * 100) / 100;
  // Custom OT: Total OT = OT Hours ÷ 8 (equivalent days). Other modes keep prior meaning of totalOT.
  const totalOT = regularOt
    ? totalOtDaysRegular
    : customOt
      ? customOtHoursToDays(roundedHours)
      : roundedHours;

  return {
    totalPresent: roundDutyTotal(totalPresent + weekoffTowardTotalPresent),
    totalLeave: roundDutyTotal(totalLeave),
    totalWeekoff: roundDutyTotal(totalWeekoff),
    appliedWeekoff: roundDutyTotal(appliedWeekoff),
    totalNH_PH: roundDutyTotal(totalNH_PH),
    totalOtHours: regularOt ? 0 : roundedHours,
    totalOT,
    totalCO,
  };
}

export function categorizeAttendanceRecord(record, siteConfig) {
  const raw = String(record?.att_code || "").trim();
  if (siteAllowsCustomizedDutyHours(siteConfig)) {
    const days = customDutyToDayCredit(raw, siteConfig);
    if (days != null) {
      if (days <= 0) return "other";
      if (days < 1) return "half";
      return "present";
    }
  }
  const code = raw.toUpperCase();
  if (["P", "A", "B", "C", "G"].includes(code)) return "present";
  if (code === "HD") return "half";
  if (code === "L") return "leave";
  if (code === "WO") return "weekoff";
  if (code === "NH-PH") return "holiday";
  if (code === "CO") return "coff";
  if (siteConfig) return "other";
  return "other";
}

export function emptyMetrics() {
  return { present: 0, half: 0, leave: 0, weekoff: 0, holiday: 0, coff: 0, other: 0, otHours: 0, duty: 0 };
}

export function addMetrics(target, source) {
  Object.keys(target).forEach((k) => {
    target[k] += source[k] || 0;
  });
  return target;
}
