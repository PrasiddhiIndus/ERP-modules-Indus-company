/** Daily attendance register — pair raw punches into per-employee per-day rows. */

import { formatDateDdMmYyyy } from "../utils/dateDisplay";
import { TOKENS } from "../theme/tokens";

import {
  filterChangedRegisterUpserts,
  filterPresentRegisterRowsRespectingMarks,
  filterUpsertsRespectingManualPriority,
  isLeaveMarkSource,
  isLwpRegularisationMarkSource,
  isManualMarkSource,
  isPunchMarkSource,
  isRegisterTourCompositeMark,
  isRegisterWfhLeaveCompositeMark,
  isTourMarkSource,
  isWfhMarkSource,
  isPurplePresentPunch as isPurplePresentPunchWithin,
  marksByEmpDayFromRegisterDbRows,
  punchesToPresentRegisterRows,
  registerDateRangeFromRows,
  REGISTER_TOUR_COMPOSITE_MARKS,
  REGISTER_WFH_LEAVE_COMPOSITE_MARKS,
} from "../../shared/attendanceRegisterSync.mjs";

export {
  isWfhMarkSource,
  isLeaveMarkSource,
  isLwpRegularisationMarkSource,
  isRegisterWfhLeaveCompositeMark,
  isRegisterTourCompositeMark,
  REGISTER_TOUR_COMPOSITE_MARKS,
  REGISTER_WFH_LEAVE_COMPOSITE_MARKS,
};
import {
  dropInOutSlotsWhenGranularExists,
  timeToMinutes,
} from "../../shared/attendancePunchSync.mjs";
import {
  attendanceTimesFor,
  ensureAttendanceRulesLoaded,
  isAutoHolidayFor,
  isAutoWeeklyOffDay,
  isThirdSaturdayWorkingDepartment,
  isWeeklyOffCandidateDate,
  isWeeklyOffDay,
  ruleDepartmentKey,
} from "./attendanceRules";

export { timeToMinutes, attendanceTimesFor };

/**
 * Purple P from the day's first / last punch. With `employeeCode` (and optionally `department`,
 * `onDate`) the employee's Rules Console timings apply; otherwise the built-in times.
 */
export function isPurplePresentPunch(punch = {}, { employeeCode = null, department = null, onDate = null } = {}) {
  if (!employeeCode) return isPurplePresentPunchWithin(punch);
  const t = attendanceTimesFor({ employeeCode, department, onDate });
  return isPurplePresentPunchWithin(punch, {
    firstFrom: t.purpleFirstFrom,
    firstTo: t.purpleFirstTo,
    lastBefore: t.purpleLastBefore,
  });
}

export const REGISTER_MARK_SOURCE_AUTO_WO = "auto_wo";
export const REGISTER_MARK_SOURCE_AUTO_HOLIDAY = "auto_holiday";
export const REGISTER_MARK_SOURCE_TOUR = "tour";
/** Converted LWP → paid leave (Indus One regularisation); distinct cell colour. */
export const REGISTER_MARK_SOURCE_LWP_REG = "lwp_regularisation";

/** Teal palette for regularised LWP days (still shows PL/SL/CL/CO text). */
export const REGISTER_LWP_REGULARISED_CELL_COLORS = {
  bg: "#0f766e",
  border: "#115e59",
  text: "white",
};

/**
 * Departments that work on 3rd Saturday — no auto WO for that day
 * (blank if no punch, like a normal working day).
 * Set in Admin → Rules Console (weekly off pattern); `isoDate` picks the
 * rule in force on that day (defaults to today).
 */
export function isThirdSaturdayWeekoffExcludedDepartment(department, isoDate = null) {
  return isThirdSaturdayWorkingDepartment(department, isoDate);
}

export const INDUS_ONE_TOUR_TABLES = {
  adminRequests: "admin_tour_requests",
  lmsRequests: "tour_requests",
  attendanceMarks: "admin_tour_attendance_marks",
};

export const ATTENDANCE_PUNCH_TABLE = "erp_attendance_punches";
export const ATTENDANCE_REGISTER_TABLE = "admin_attendance_register";
export const EMPLOYEE_MASTER_TABLE = "admin_ifsp_employee_master";
/** DB column: eTimeOffice punch / attendance join key (not employee_id). */
export const EMPLOYEE_MASTER_CODE_COL = "employee_code";
export const REGISTER_MARK_UPSERT_CHUNK = 200;
/** Fixed columns before day 1 in register export (S.No, Machine ID, Emp code, Name, Dept, Designation). */
export const REGISTER_EXPORT_DAY_COL_OFFSET = 6;
export const PUNCH_FETCH_CHUNK = 1000;
export const REGISTER_FETCH_CHUNK = 1000;
export const REGISTER_FETCH_TIMEOUT_MS = 60000;
export const ABSENT_GRID_CAP = 5000;

export const STORAGE_KEYS = {
  expectedIn: "adminAttendance.expectedIn",
  expectedOut: "adminAttendance.expectedOut",
  registerMarks: "adminAttendance.registerMarks",
};

/** Stored mark code for national holiday / public holiday. */
export const REGISTER_MARK_NHPH = "NH/PH";
/** Display-only mark for days after the employee's last working day (daily register). */
export const REGISTER_MARK_LEFT = "Left";

/** Daily register grid — dropdown options (clear + P, L, WO, NH/PH). */
export const REGISTER_STATUS_OPTIONS = [
  { value: "", label: "—" },
  { value: "P", label: "Present (P)" },
  { value: "P(OD)", label: "Present On Duty (P(OD))" },
  { value: "L", label: "Leave (L)" },
  { value: "WO", label: "Weekoff (WO)" },
  { value: REGISTER_MARK_NHPH, label: "NH/PH" },
];

/** Leave types under L in the register mark picker submenu. */
export const REGISTER_LEAVE_SUBMENU_OPTIONS = [
  { value: "L", label: "L — Leave" },
  { value: "PL", label: "PL — Paid Leave" },
  { value: "CL", label: "CL — Casual Leave" },
  { value: "SL", label: "SL — Sick Leave" },
  { value: "SPLA", label: "SPLA" },
  { value: "SPLB", label: "SPLB" },
  { value: "SBEL", label: "SBEL" },
  { value: "PTL", label: "PTL — Paternity Leave" },
  { value: "ML", label: "ML — Maternity Leave" },
];

/**
 * Half-day composite marks stored in DB: Present first (P/SL, P/CL, P/PL).
 * Leave-first order (SL/P, CL/P, PL/P, LWP/P) is display-only from punch window.
 */
export const REGISTER_HALF_DAY_COMPOSITE_MARKS = new Set([
  "P/SL",
  "P/CL",
  "P/PL",
  "P/LWP",
  "P/CO",
  "P/SPLA",
  "P/SPLB",
  "P/WFH",
  "P/P(OD)",
  "P(OD)/P",
  "P(OD)/SL",
  "P(OD)/CL",
  "P(OD)/PL",
  "P(OD)/LWP",
  "P(OD)/CO",
  "P(OD)/SPLA",
  "P(OD)/SPLB",
  "P(OD)/WFH",
]);
/** Display-only leave-first half-day composites (never persisted). */
export const REGISTER_HALF_DAY_LEAVE_FIRST_MARKS = new Set([
  "SL/P",
  "CL/P",
  "PL/P",
  "LWP/P",
  "CO/P",
  "SPLA/P",
  "SPLB/P",
  "WFH/P",
]);

/**
 * Display-only: approved half-day WFH with no punch/leave yet (ledger-only in Indus One).
 * Never persisted — distinguish from full-day `WFH`.
 */
export const REGISTER_MARK_HALF_WFH_ALONE = "WFH½";

/**
 * Display-only: approved half-day tour with no punch/leave/WFH yet (ledger-only in Indus One).
 * Never persisted — distinguish from full-day `T` / `P(OD)`.
 */
export const REGISTER_MARK_HALF_TOUR_ALONE = "T½";

/** Half Day submenu under the register mark picker. */
export const REGISTER_HALF_DAY_SUBMENU_OPTIONS = [
  { value: "HD", label: "HD — Half Day" },
  { value: "P/SL", label: "Present + Sick Leave" },
  { value: "P/CL", label: "Present + Casual Leave" },
  { value: "P/PL", label: "Present + Paid Leave" },
  { value: "P/CO", label: "Present + Comp Off" },
];

/**
 * LWP composites: 0.5 present + 0.5 typed leave (PL/SL/CL balance).
 * Stored as LWP/PL | LWP/SL | LWP/CL.
 */
export const REGISTER_LWP_COMPOSITE_MARKS = new Set(["LWP/PL", "LWP/SL", "LWP/CL"]);

/** LWP submenu under the register mark picker. */
export const REGISTER_LWP_SUBMENU_OPTIONS = [
  { value: "LWP", label: "LWP — Leave Without Pay" },
  { value: "LWP/PL", label: "LWP + PL" },
  { value: "LWP/SL", label: "LWP + SL" },
  { value: "LWP/CL", label: "LWP + CL" },
];

/** Marks that use the red closed-cell box (L + leave submenu codes only). */
export const REGISTER_LEAVE_RED_CELL_MARKS = new Set([
  "L",
  "PL",
  "CL",
  "SL",
  "SPLA",
  "SPLB",
  "SPLM",
  "SBEL",
  "PTL",
  "ML",
  "LWP",
]);

/** Primary register mark picker rows (Leave / Half Day / LWP open submenus). */
export const REGISTER_PRIMARY_MARK_OPTIONS = [
  { value: "", label: "—" },
  { value: "P", label: "P — Present" },
  { value: "P(OD)", label: "P(OD) — Present on Duty" },
  { value: "L", label: "L — Leave", hasSubmenu: true },
  { value: "HD", label: "Half Day", hasSubmenu: true, submenuKey: "halfDay" },
  { value: "LWP", label: "LWP — Leave Without Pay", hasSubmenu: true, submenuKey: "lwp" },
  { value: "WO", label: "WO — Weekly Off" },
  { value: REGISTER_MARK_NHPH, label: "NH/PH" },
  { value: "CO", label: "CO — Compensatory Off" },
  { value: "WFH", label: "WFH — Work From Home" },
  { value: REGISTER_MARK_LEFT, label: "Left — Left organization" },
];

/** Canonical P/SL | P/CL | P/PL | P/LWP | P/SPLA | P/SPLB | P/WFH (case-insensitive half). */
export function canonicalRegisterCompositeMark(mark) {
  const compact = String(mark ?? "")
    .trim()
    .replace(/\s+/g, "");
  const match = compact.match(/^P\/(SL|CL|PL|LWP|CO|SPLA|SPLB|WFH)$/i);
  if (!match) return null;
  return `P/${match[1].toUpperCase()}`;
}

/** Canonical SL/P | CL/P | PL/P | LWP/P | CO/P | SPLA/P | SPLB/P | WFH/P (display-only leave-first). */
export function canonicalRegisterLeaveFirstCompositeMark(mark) {
  const compact = String(mark ?? "")
    .trim()
    .replace(/\s+/g, "");
  const match = compact.match(/^(SL|CL|PL|LWP|CO|SPLA|SPLB|WFH)\/P$/i);
  if (!match) return null;
  return `${match[1].toUpperCase()}/P`;
}

/** Canonical WFH/SL | WFH/CL | … (half WFH + half leave; Indus One composed form). */
export function canonicalWfhLeaveCompositeMark(mark) {
  const compact = String(mark ?? "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
  const match = compact.match(/^WFH\/(SL|CL|PL|LWP|CO|SPLA|SPLB)$/);
  if (match) return `WFH/${match[1]}`;
  const rev = compact.match(/^(SL|CL|PL|LWP|CO|SPLA|SPLB)\/WFH$/);
  if (rev) return `WFH/${rev[1]}`;
  return null;
}

/** Canonical P(OD)/SL | … (half tour + half leave; Indus One composed form). */
export function canonicalTourLeaveCompositeMark(mark) {
  const compact = String(mark ?? "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
  const match = compact.match(/^P\(OD\)\/(SL|CL|PL|LWP|CO|SPLA|SPLB)$/);
  if (match) return `P(OD)/${match[1]}`;
  const rev = compact.match(/^(SL|CL|PL|LWP|CO|SPLA|SPLB)\/P\(OD\)$/);
  if (rev) return `P(OD)/${rev[1]}`;
  return null;
}

/** Canonical P(OD)/WFH (half tour + half WFH). */
export function canonicalTourWfhCompositeMark(mark) {
  const compact = String(mark ?? "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
  if (compact === "P(OD)/WFH" || compact === "WFH/P(OD)") return "P(OD)/WFH";
  return null;
}

/** Leave type from either P/CL or CL/P style half-day composite. */
export function halfDayLeaveTypeFromCompositeMark(mark) {
  const presentFirst = canonicalRegisterCompositeMark(mark);
  if (presentFirst) return presentFirst.slice(2);
  const leaveFirst = canonicalRegisterLeaveFirstCompositeMark(mark);
  if (leaveFirst) return leaveFirst.slice(0, leaveFirst.indexOf("/"));
  const tourLeave = canonicalTourLeaveCompositeMark(mark);
  if (tourLeave) return tourLeave.slice(6);
  const wfhLeave = canonicalWfhLeaveCompositeMark(mark);
  if (wfhLeave) return wfhLeave.slice(4);
  return null;
}

/**
 * Leave balance / deductible weight for PL / SL / CL register marks.
 * Full PL|CL|SL = 1; P/PL|P/CL|P/SL, LWP/PL|LWP/CL|LWP/SL, and display-only
 * leave-first / tour / WFH composites = 0.5.
 */
export function registerPlSlClLeaveDayWeight(mark, leaveType) {
  const type = String(leaveType || "").trim().toUpperCase();
  if (!["PL", "SL", "CL"].includes(type)) return 0;
  const raw = String(mark ?? "").trim();
  if (!raw) return 0;
  if (raw.toUpperCase() === type) return 1;
  const lwpComposite = canonicalRegisterLwpCompositeMark(raw);
  if (lwpComposite === `LWP/${type}`) return 0.5;
  const leaveHalf = halfDayLeaveTypeFromCompositeMark(raw);
  return leaveHalf === type ? 0.5 : 0;
}

/** Canonical LWP/SL | LWP/CL | LWP/PL. */
export function canonicalRegisterLwpCompositeMark(mark) {
  const m = String(mark ?? "").trim();
  const match = m.match(/^LWP\/(SL|CL|PL)$/i);
  if (!match) return null;
  return `LWP/${match[1].toUpperCase()}`;
}

export function isRegisterCompositeHalfDayMark(mark) {
  return (
    canonicalRegisterCompositeMark(mark) != null ||
    canonicalRegisterLeaveFirstCompositeMark(mark) != null ||
    canonicalWfhLeaveCompositeMark(mark) != null ||
    canonicalTourLeaveCompositeMark(mark) != null ||
    canonicalTourWfhCompositeMark(mark) != null ||
    isRegisterPodPunchCombinedMark(mark)
  );
}

export function isRegisterLwpCompositeMark(mark) {
  return canonicalRegisterLwpCompositeMark(mark) != null;
}

/** Leave type half of a composite mark (e.g. P/SL → SL, CL/P → CL, LWP/PL → PL), or null. */
export function compositeLeaveTypeFromMark(mark) {
  const leaveHalf = halfDayLeaveTypeFromCompositeMark(mark);
  if (leaveHalf) return leaveHalf;
  const lwp = canonicalRegisterLwpCompositeMark(mark);
  if (lwp) return lwp.slice(4);
  return null;
}

/**
 * Which office half the biometric window covers.
 * @returns {"first"|"second"|null}
 */
export function inferOfficeHalfFromPunch(punchInfo = {}, times = {}) {
  const punchIn = String(punchInfo?.punchIn || "").trim();
  const punchOut = String(punchInfo?.punchOut || "").trim();
  if (!punchIn) return null;

  const firstFrom = times.purpleFirstFrom || "12:00";
  const lastBefore = times.purpleLastBefore || "12:00";
  const halfDayCutoff = times.halfDayCutoff || "13:00";

  const inMin = timeToMinutes(punchIn);
  const outMin = timeToMinutes(punchOut);
  const afternoonStart = timeToMinutes(firstFrom);
  const noon = timeToMinutes(lastBefore);
  const cutoff = timeToMinutes(halfDayCutoff);

  if (inMin != null && afternoonStart != null && inMin >= afternoonStart) return "second";
  if (outMin != null) {
    if (cutoff != null && outMin <= cutoff) return "first";
    if (noon != null && outMin < noon) return "first";
  }
  return null;
}

/** Display-only: POD first half + machine Present second half. Never persisted. */
export const REGISTER_POD_PUNCH_FIRST = "P(OD)/P";
/** Display-only: machine Present first half + POD second half. Never persisted. */
export const REGISTER_POD_PUNCH_SECOND = "P/P(OD)";
/** Display-only leave-first: approved CO first half + machine Present second half. */
export const REGISTER_CO_PUNCH_FIRST = "CO/P";
/** Present + CO half day (persisted as P/CO; same token used for display). */
export const REGISTER_CO_PUNCH_SECOND = "P/CO";

export function isRegisterPodOrTourMark(mark) {
  const m = String(mark ?? "").trim();
  return m === "P(OD)" || m === "T";
}

export function isRegisterPodPunchCombinedMark(mark) {
  const m = String(mark ?? "").trim();
  return m === REGISTER_POD_PUNCH_FIRST || m === REGISTER_POD_PUNCH_SECOND;
}

export function isRegisterCoMark(mark) {
  const m = String(mark ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
  return (
    m === "CO" ||
    m === "C/O" ||
    m === "COMP" ||
    m === "COMP OFF" ||
    m === "COMP-OFF" ||
    m === "COMPOFF" ||
    m === "COMPENSATORY OFF"
  );
}

/** Full-day CO or half-day P/CO — used when dropping stale leave-sourced CO cells. */
function isRegisterCoLeaveOverlayMark(mark) {
  if (isRegisterCoMark(mark)) return true;
  const canonical = normalizeRegisterMarkForDb(mark);
  return canonical === "CO" || canonical === "P/CO";
}

export function isRegisterCoPunchCombinedMark(mark) {
  const m = String(mark ?? "").trim();
  return m === REGISTER_CO_PUNCH_FIRST || m === REGISTER_CO_PUNCH_SECOND;
}

/**
 * When approved POD/tour and biometric punches share a date, pick display order from punch window.
 * Afternoon punch-in → POD first (`P(OD)/P`). Early out / morning window → POD second (`P/P(OD)`).
 * Returns null when not a combined case. Never write these marks to the DB.
 */
export function resolvePodPunchCombinedDisplayMark(mark, punchInfo = {}, times = {}) {
  if (!isRegisterPodOrTourMark(mark)) return null;
  if (!String(punchInfo?.punchIn || "").trim()) return null;
  const officeHalf = inferOfficeHalfFromPunch(punchInfo, times);
  // Office second half → POD first; office first half → POD second; full day → POD first.
  if (officeHalf === "first") return REGISTER_POD_PUNCH_SECOND;
  return REGISTER_POD_PUNCH_FIRST;
}

/**
 * When approved CO and biometric punches share a date, pick display order from punch window.
 * Same half logic as POD+P. Never write these marks to the DB.
 */
export function resolveCoPunchCombinedDisplayMark(mark, punchInfo = {}, times = {}) {
  if (!isRegisterCoMark(mark)) return null;
  if (!String(punchInfo?.punchIn || "").trim()) return null;
  const officeHalf = inferOfficeHalfFromPunch(punchInfo, times);
  if (officeHalf === "first") return REGISTER_CO_PUNCH_SECOND;
  return REGISTER_CO_PUNCH_FIRST;
}

/**
 * Half-day leave composites (P/CL …) — diagonal order from punch window.
 * Office first half → `P/CL`; office second half → display-only `CL/P`.
 * Never persists leave-first marks.
 * Never rewrites tour/WFH composites (P(OD)/{TYPE}, P(OD)/WFH, WFH/{TYPE}) — those
 * already encode both halves for the Daily Register diagonal cell.
 */
export function resolveHalfDayLeaveCombinedDisplayMark(mark, punchInfo = {}, times = {}) {
  if (
    canonicalTourLeaveCompositeMark(mark) ||
    canonicalTourWfhCompositeMark(mark) ||
    canonicalWfhLeaveCompositeMark(mark)
  ) {
    return null;
  }
  const fromComposite = halfDayLeaveTypeFromCompositeMark(mark);
  if (!fromComposite) return null;

  const officeHalf = inferOfficeHalfFromPunch(punchInfo, times);
  if (officeHalf === "second") return `${fromComposite}/P`;
  // Present first (stored form) when office is first half, or no clear half / no punch.
  return `P/${fromComposite}`;
}

/** Resolve cell display mark (POD+P, CO+P, or half-day leave+P). Stored mark unchanged. */
export function resolveRegisterCellDisplayMark(
  storedMark,
  punchInfo,
  { employeeCode = null, department = null, onDate = null } = {}
) {
  const times = attendanceTimesFor({ employeeCode, department, onDate });
  return (
    resolvePodPunchCombinedDisplayMark(storedMark, punchInfo, times) ||
    resolveCoPunchCombinedDisplayMark(storedMark, punchInfo, times) ||
    resolveHalfDayLeaveCombinedDisplayMark(storedMark, punchInfo, times) ||
    storedMark
  );
}

/** Dual register cell parts (P/CL → P+CL, CL/P → CL+P, P(OD)/P → POD+P, CO/P → CO+P). */
export function registerMarkCompositeDisplayParts(mark) {
  const m = String(mark ?? "").trim();
  if (m === REGISTER_POD_PUNCH_FIRST) {
    return {
      present: "P(OD)",
      leave: "P",
      combined: REGISTER_POD_PUNCH_FIRST,
      diagonal: true,
      podFirst: true,
    };
  }
  if (m === REGISTER_POD_PUNCH_SECOND) {
    return {
      present: "P",
      leave: "P(OD)",
      combined: REGISTER_POD_PUNCH_SECOND,
      diagonal: true,
      podFirst: false,
    };
  }
  if (m === REGISTER_CO_PUNCH_FIRST) {
    return {
      present: "CO",
      leave: "P",
      combined: REGISTER_CO_PUNCH_FIRST,
      diagonal: true,
      coFirst: true,
    };
  }
  if (m === REGISTER_CO_PUNCH_SECOND) {
    return {
      present: "P",
      leave: "CO",
      combined: REGISTER_CO_PUNCH_SECOND,
      diagonal: true,
      coFirst: false,
    };
  }
  if (isRegisterHalfWfhAloneMark(m)) {
    return {
      present: "WFH",
      leave: "—",
      combined: REGISTER_MARK_HALF_WFH_ALONE,
      diagonal: true,
      wfhHalfAlone: true,
    };
  }
  if (isRegisterHalfTourAloneMark(m)) {
    return {
      present: "P(OD)",
      leave: "—",
      combined: REGISTER_MARK_HALF_TOUR_ALONE,
      diagonal: true,
      tourHalfAlone: true,
    };
  }
  const tourWfh = canonicalTourWfhCompositeMark(mark);
  if (tourWfh) {
    return {
      present: "P(OD)",
      leave: "WFH",
      combined: tourWfh,
      diagonal: true,
      tourFirst: true,
    };
  }
  const tourLeave = canonicalTourLeaveCompositeMark(mark);
  if (tourLeave) {
    return {
      present: "P(OD)",
      leave: tourLeave.slice(6),
      combined: tourLeave,
      diagonal: true,
      tourFirst: true,
    };
  }
  const leaveFirst = canonicalRegisterLeaveFirstCompositeMark(mark);
  if (leaveFirst) {
    const leaveType = leaveFirst.slice(0, leaveFirst.indexOf("/"));
    return {
      present: leaveType,
      leave: "P",
      combined: leaveFirst,
      diagonal: true,
      leaveFirst: true,
    };
  }
  const halfDay = canonicalRegisterCompositeMark(mark);
  if (halfDay) {
    return {
      present: "P",
      leave: halfDay.slice(2),
      combined: halfDay,
      diagonal: true,
      presentFirst: true,
    };
  }
  const wfhLeave = canonicalWfhLeaveCompositeMark(mark);
  if (wfhLeave) {
    return {
      present: "WFH",
      leave: wfhLeave.slice(4),
      combined: wfhLeave,
      diagonal: true,
      wfhFirst: true,
    };
  }
  const lwp = canonicalRegisterLwpCompositeMark(mark);
  if (lwp) {
    return { present: "LWP", leave: lwp.slice(4), combined: lwp };
  }
  return null;
}

/** Tour marks are stored as T but displayed like P(OD) in the register grid. */
export function isRegisterTourMark(mark) {
  return String(mark ?? "").trim() === "T";
}

/** Closed-cell / export label (T → P(OD); combined POD/leave+P use pipe form). */
export function registerMarkDisplayValue(mark) {
  const m = String(mark ?? "").trim();
  if (!m) return "-";
  if (m === REGISTER_POD_PUNCH_FIRST) return "P(OD) | P";
  if (m === REGISTER_POD_PUNCH_SECOND) return "P | P(OD)";
  if (m === REGISTER_CO_PUNCH_FIRST) return "CO | P";
  if (m === REGISTER_CO_PUNCH_SECOND) return "P | CO";
  if (isRegisterHalfWfhAloneMark(m)) return "WFH | —";
  if (isRegisterHalfTourAloneMark(m)) return "P(OD) | —";
  if (isRegisterTourMark(m)) return "P(OD)";
  const tourWfh = canonicalTourWfhCompositeMark(m);
  if (tourWfh) return "P(OD) | WFH";
  const tourLeave = canonicalTourLeaveCompositeMark(m);
  if (tourLeave) return `P(OD) | ${tourLeave.slice(6)}`;
  const leaveFirst = canonicalRegisterLeaveFirstCompositeMark(m);
  if (leaveFirst) {
    const leaveType = leaveFirst.slice(0, leaveFirst.indexOf("/"));
    return `${leaveType} | P`;
  }
  const halfDay = canonicalRegisterCompositeMark(m);
  if (halfDay) return `P | ${halfDay.slice(2)}`;
  const wfhLeave = canonicalWfhLeaveCompositeMark(m);
  if (wfhLeave) return `WFH | ${wfhLeave.slice(4)}`;
  const lwp = canonicalRegisterLwpCompositeMark(m);
  if (lwp) return lwp;
  return m;
}

export function registerMarkOptionLabel(value) {
  if (!value) return "—";
  if (isRegisterLeftMark(value)) return "Left";
  if (value === REGISTER_POD_PUNCH_FIRST) return "P(OD) | P — POD + Present";
  if (value === REGISTER_POD_PUNCH_SECOND) return "P | P(OD) — Present + POD";
  if (value === REGISTER_CO_PUNCH_FIRST) return "CO | P — Comp-off + Present";
  if (value === REGISTER_CO_PUNCH_SECOND) return "P | CO — Present + Comp-off";
  const leaveFirst = canonicalRegisterLeaveFirstCompositeMark(value);
  if (leaveFirst) {
    const leaveType = leaveFirst.slice(0, leaveFirst.indexOf("/"));
    return `${leaveType} | P — Leave + Present`;
  }
  if (isRegisterTourMark(value)) return "P(OD) — Present on Duty";
  const lwpOpt = REGISTER_LWP_SUBMENU_OPTIONS.find((o) => o.value === value);
  if (lwpOpt) return lwpOpt.label;
  const halfDay = REGISTER_HALF_DAY_SUBMENU_OPTIONS.find((o) => o.value === value);
  if (halfDay) return halfDay.label;
  const leave = REGISTER_LEAVE_SUBMENU_OPTIONS.find((o) => o.value === value);
  if (leave) return leave.label;
  const primary = REGISTER_PRIMARY_MARK_OPTIONS.find((o) => o.value === value);
  if (primary) return primary.label;
  return String(value);
}

export function isRegisterNhphMark(mark) {
  return mark === REGISTER_MARK_NHPH || mark === "NHPH";
}

export function isRegisterPresentMark(mark) {
  return mark === "P" || mark === "P(OD)";
}

/** Marks that support an optional cell remark (P(OD), Tour). */
export function isRegisterCommentMark(mark) {
  return mark === "P(OD)" || mark === "T";
}

/** Marks that count toward monthly present-day totals (payroll / register summary). */
const REGISTER_PRESENT_CREDIT_MARKS = new Set(["P", "P(OD)", "T", "CO", "WFH"]);

/** LWP — leave without pay (full day, P/LWP|LWP/P punch half, or LWP/PL|SL|CL composite). */
export function isRegisterLwpMark(mark) {
  const m = String(mark ?? "").trim();
  return m === "LWP" || m === "P/LWP" || m === "LWP/P" || isRegisterLwpCompositeMark(m);
}

/** Whether mark is a leave type for register summary tallies. */
export function isRegisterSummaryLeaveMark(mark) {
  const m = String(mark ?? "").trim();
  if (!m) return false;
  const upper = m.toUpperCase().replace(/\s+/g, "");
  // P/WFH and tour+punch / tour+WFH are not leave tallies.
  if (upper === "P/WFH" || upper === "WFH/P") return false;
  if (upper === "P/P(OD)" || upper === "P(OD)/P") return false;
  if (canonicalTourWfhCompositeMark(m)) return false;
  if (m === "A") return true;
  if (m === "HD" || isRegisterLwpMark(m)) return true;
  if (canonicalWfhLeaveCompositeMark(m) || isRegisterWfhLeaveCompositeMark(m)) return true;
  if (canonicalTourLeaveCompositeMark(m)) return true;
  if (isRegisterCompositeHalfDayMark(m) || isRegisterLwpCompositeMark(m)) return true;
  if (REGISTER_LEAVE_RED_CELL_MARKS.has(m)) return true;
  return false;
}

/**
 * Present-summary display credit for P/PL, P/CL, P/SL — count as 1 present day in Total present.
 * P/LWP (punch + LWP) stays 0.5. Leave balance deduction remains 0.5 via
 * registerPlSlClLeaveDayWeight / leaveDayFraction for paid leave halves.
 * WFH/SL|CL|PL → 1; WFH/LWP → 0.5; P/WFH is not paid leave (handled in present credit).
 */
export function registerCompositePaidLeaveSummaryCredit(mark) {
  const wfhLeave = canonicalWfhLeaveCompositeMark(mark);
  if (wfhLeave) return wfhLeave === "WFH/LWP" ? 0.5 : 1;
  const tourLeave = canonicalTourLeaveCompositeMark(mark);
  if (tourLeave) return tourLeave === "P(OD)/LWP" ? 0.5 : 1;
  if (canonicalTourWfhCompositeMark(mark)) return 0;
  const leaveHalf = halfDayLeaveTypeFromCompositeMark(mark);
  if (!leaveHalf) return 0;
  // Punch + LWP is half present (not full present like P/PL).
  if (leaveHalf === "LWP") return 0.5;
  // P/WFH is present+WFH (not paid leave).
  if (leaveHalf === "WFH") return 0;
  // Present-first or leave-first paid leave composites count as 1 in Total present display.
  return 1;
}

/** Leave-day credit for register summary (HD / P/* / LWP/* half-day marks = 0.5; full leave = 1). */
export function registerSummaryLeaveCredit(mark) {
  const m = String(mark ?? "").trim();
  const canonical = normalizeRegisterMarkForDb(m) || m;
  if (!isRegisterSummaryLeaveMark(m) && !isRegisterSummaryLeaveMark(canonical)) return 0;
  const eff = canonical || m;
  const upper = String(eff).toUpperCase().replace(/\s+/g, "");
  // WFH/{TYPE} or P(OD)/{TYPE}: leave portion only (0.5).
  if (canonicalWfhLeaveCompositeMark(eff) || canonicalWfhLeaveCompositeMark(m)) return 0.5;
  if (canonicalTourLeaveCompositeMark(eff) || canonicalTourLeaveCompositeMark(m)) return 0.5;
  if (upper === "P/WFH" || upper === "WFH/P") return 0;
  if (upper === "P/P(OD)" || upper === "P(OD)/P" || canonicalTourWfhCompositeMark(eff)) return 0;
  if (
    eff === "HD" ||
    isRegisterCompositeHalfDayMark(eff) ||
    isRegisterCompositeHalfDayMark(m) ||
    isRegisterLwpCompositeMark(eff) ||
    isRegisterLwpCompositeMark(m)
  ) {
    return 0.5;
  }
  return 1;
}

/** WFH portion credit for summary (separate from Total Present / Leave). */
export function registerSummaryWfhCredit(mark) {
  const raw = String(mark ?? "").trim();
  if (raw === REGISTER_MARK_HALF_WFH_ALONE) return 0.5;
  const compact = raw.replace(/\s+/g, "").toUpperCase();
  if (!compact) return 0;
  if (compact === "WFH" || compact === "WFH(OD)") return 1;
  if (compact === "P/WFH" || compact === "WFH/P") return 0.5;
  if (canonicalTourWfhCompositeMark(compact)) return 0.5;
  if (canonicalWfhLeaveCompositeMark(compact)) return 0.5;
  return 0;
}

/**
 * LWP portion credit for register summary (separate from Leave / WFH / Total present).
 * Full LWP = 1; punch/tour/WFH halves and LWP/PL|SL|CL composites = 0.5.
 */
export function registerSummaryLwpCredit(mark) {
  const raw = String(mark ?? "").trim();
  if (!raw) return 0;
  const compact = raw.replace(/\s+/g, "").toUpperCase();
  if (compact === "LWP") return 1;
  if (compact === "P/LWP" || compact === "LWP/P") return 0.5;
  if (isRegisterLwpCompositeMark(compact) || isRegisterLwpCompositeMark(raw)) return 0.5;
  const wfhLeave = canonicalWfhLeaveCompositeMark(compact) || canonicalWfhLeaveCompositeMark(raw);
  if (wfhLeave === "WFH/LWP") return 0.5;
  const tourLeave = canonicalTourLeaveCompositeMark(compact) || canonicalTourLeaveCompositeMark(raw);
  if (tourLeave === "P(OD)/LWP") return 0.5;
  return 0;
}

export function isRegisterHalfWfhAloneMark(mark) {
  return String(mark ?? "").trim() === REGISTER_MARK_HALF_WFH_ALONE;
}

export function isRegisterHalfTourAloneMark(mark) {
  return String(mark ?? "").trim() === REGISTER_MARK_HALF_TOUR_ALONE;
}

/**
 * Present-day credit for one register cell (0, 0.5, or 1).
 * P / P(OD) / T / CO / WFH / NH/PH, and paid leave types (PL, CL, SL, SPLA, SPLB, SBEL, PTL, ML, …)
 * count as present; full LWP does not. HD / P/* / LWP/* composites = 0.5; WO does not.
 */
export function registerPresentDayCredit(mark) {
  const raw = String(mark ?? "").trim();
  if (!raw) return 0;
  if (isRegisterNhphMark(raw)) return 1;
  // Combined POD/CO + punch is still one present day.
  if (isRegisterPodPunchCombinedMark(raw) || isRegisterCoPunchCombinedMark(raw)) return 1;
  if (raw === "P(OD)") return 1;
  if (REGISTER_PRESENT_CREDIT_MARKS.has(raw)) return 1;
  // Ledger-only half WFH / half tour (no punch yet): count the 0.5 portion once.
  if (isRegisterHalfWfhAloneMark(raw) || isRegisterHalfTourAloneMark(raw)) return 0.5;
  const upper = raw.toUpperCase().replace(/\s+/g, "");
  // Half WFH + punch → full present day (0.5 WFH + 0.5 punch), Indus One parity.
  if (upper === "P/WFH" || upper === "WFH/P") return 1;
  if (canonicalTourWfhCompositeMark(raw)) return 1;
  const tourLeaveCredit = registerCompositePaidLeaveSummaryCredit(raw);
  if (tourLeaveCredit > 0 && canonicalTourLeaveCompositeMark(raw)) return tourLeaveCredit;
  const wfhLeaveCredit = registerCompositePaidLeaveSummaryCredit(raw);
  if (wfhLeaveCredit > 0 && canonicalWfhLeaveCompositeMark(raw)) return wfhLeaveCredit;
  const canonical = normalizeRegisterMarkForDb(raw);
  if (canonical && REGISTER_PRESENT_CREDIT_MARKS.has(canonical)) return 1;
  // LWP + PL/SL/CL → half present (and 0.5 leave balance via leave limits).
  if (isRegisterLwpCompositeMark(raw) || isRegisterLwpCompositeMark(canonical)) return 0.5;
  // Punch + LWP (P/LWP) and other P/* half-day composites → 0.5 present.
  if (
    raw === "HD" ||
    canonical === "HD" ||
    isRegisterCompositeHalfDayMark(raw) ||
    isRegisterCompositeHalfDayMark(canonical)
  ) {
    if (upper === "P/WFH" || upper === "WFH/P") return 1;
    return 0.5;
  }
  // Full-day LWP only (not P/LWP — handled above as composite).
  if (raw === "LWP" || canonical === "LWP") return 0;
  if (isRegisterSummaryLeaveMark(raw) || (canonical && isRegisterSummaryLeaveMark(canonical))) return 1;
  return 0;
}

/**
 * PL / CL / SL on a weekly off — still leave on the grid, but do not count as a
 * present/paid day (Sunday / weekoff PL must not inflate Total present).
 */
const WEEKOFF_ZERO_PRESENT_LEAVE_MARKS = new Set(["PL", "CL", "SL"]);

export function isPlClSlOnWeekoffDate(mark, { year, month, day, department, employeeCode = null } = {}) {
  const m = String(mark ?? "").trim().toUpperCase();
  if (!WEEKOFF_ZERO_PRESENT_LEAVE_MARKS.has(m)) return false;
  if (!year || !month || !day) return false;
  const iso = registerDateFromDay(monthKeyFromParts(year, month), day);
  return isWeeklyOffDate(iso, department, employeeCode);
}

/**
 * Single-punch sky-blue Present display starts this month.
 * From this month onward the cell stays sky-blue (#0ea5e9) and still credits 1 to Total Present.
 * Earlier months keep the prior unusual-window blue display and full present credit.
 */
export const SINGLE_PUNCH_BLUE_PRESENT_START_MONTH = "2026-12";

export function isSinglePunchBluePresentMonth(year, month) {
  if (!year || !month) return false;
  return monthKeyFromParts(year, month) >= SINGLE_PUNCH_BLUE_PRESENT_START_MONTH;
}

/**
 * Plain stored P with exactly one biometric punch on that date (from start month).
 * P(OD) / tour / composites never qualify — display stays green Present / existing dual tones.
 * Does not rewrite stored marks or punch rows.
 */
export function isRegisterSinglePunchBluePresent(mark, { year, month, punchCount } = {}) {
  if (!isSinglePunchBluePresentMonth(year, month)) return false;
  if (String(mark ?? "").trim() !== "P") return false;
  return Number(punchCount) === 1;
}

/** From the single-punch start month, solid P(OD)/T cells use Present green (#1a7a1a). */
export function shouldRenderPodAsPresentGreen(mark, { year, month } = {}) {
  if (!isSinglePunchBluePresentMonth(year, month)) return false;
  return isRegisterPodOrTourMark(mark);
}

/**
 * Whether a closed Present cell should use sky-blue (`P_PURPLE`) styling.
 * From start month: exactly one biometric punch. Earlier months: unusual punch window.
 * Never for P(OD)/tour or dual/composite display marks.
 */
export function resolveRegisterPurplePresentDisplay({
  mark,
  displayMark = null,
  punchInfo = null,
  year = null,
  month = null,
  employeeCode = null,
  department = null,
  onDate = null,
} = {}) {
  const stored = String(mark ?? "").trim();
  const shown = String(displayMark ?? mark ?? "").trim();
  if (!stored || stored !== "P") return false;
  if (isRegisterPodOrTourMark(shown)) return false;
  if (
    isRegisterPodPunchCombinedMark(shown) ||
    isRegisterCoPunchCombinedMark(shown) ||
    isRegisterCompositeHalfDayMark(shown) ||
    canonicalTourLeaveCompositeMark(shown) ||
    canonicalTourWfhCompositeMark(shown) ||
    canonicalWfhLeaveCompositeMark(shown)
  ) {
    return false;
  }
  if (isSinglePunchBluePresentMonth(year, month)) {
    return Number(punchInfo?.punchCount) === 1;
  }
  return isPurplePresentPunch(
    { punchIn: punchInfo?.punchIn, punchOut: punchInfo?.punchOut },
    { employeeCode, department, onDate }
  );
}

/** Present credit for a day cell (PL/CL/SL on weekoff → 0). Single-punch blue P still credits 1. */
export function registerPresentDayCreditForCell(mark, ctx = {}) {
  if (isPlClSlOnWeekoffDate(mark, ctx)) return 0;
  return registerPresentDayCredit(mark);
}

/** Leave credit: count the leave mark as shown (incl. PL/CL/SL on WO / Sunday). */
export function registerSummaryLeaveCreditForCell(mark, _ctx = {}) {
  return registerSummaryLeaveCredit(mark);
}

/**
 * PL/CL/SL on a 3rd-Saturday weekly off — Total present only credits 1 (same as paid
 * 3rd-Saturday WO). Leave tally, day-level present, sandwich, and WO marks unchanged.
 */
export function isPlClSlOnPaidThirdSaturdayWeekoff(mark, ctx = {}) {
  if (!isPlClSlOnWeekoffDate(mark, ctx)) return false;
  const { year, month, day } = ctx;
  if (!year || !month || !day) return false;
  return isThirdSaturdayOfMonth(year, month, day);
}

/**
 * 3rd-Saturday WO is a paid day (salary slab counts Mon–Sat) when the 3rd Saturday is a
 * weekly off for the employee (Rules Console weekly off pattern). Employees who work it
 * (by default Production / R&M / M&M / Maintenance-FTC) are never credited here.
 */
export function isPaidThirdSaturdayWeekoffCell(mark, { year, month, day, department, employeeCode = null } = {}) {
  if (String(mark ?? "").trim() !== "WO") return false;
  if (!year || !month || !day) return false;
  if (!isThirdSaturdayOfMonth(year, month, day)) return false;
  const iso = registerDateFromDay(monthKeyFromParts(year, month), day);
  return isWeeklyOffDate(iso, department, employeeCode);
}

/**
 * Formerly credited blank/WO on a worked 3rd Saturday as present.
 * That free credit is removed: when 3rd Saturday is not a weekly off for the employee,
 * Total present only counts an actual Present mark (P / P(OD) / tour / etc.).
 * Kept as an exported stub so older call sites keep a stable false result.
 */
export function isPaidThirdSaturdayWorkingDeptCell() {
  return false;
}

/** Production (and Production-* variants) for Total present Saturday WO credit only. */
function isProductionDepartmentForPresentCredit(department) {
  const key = ruleDepartmentKey(department);
  return Boolean(key && (key === "production" || key.startsWith("production-")));
}

/**
 * Total present only: Production department WO on a Saturday credits 1, except the
 * 3rd Saturday when that day is not a weekly off (worked day — only Present counts).
 * Paid 3rd-Saturday weekoff WO is handled by isPaidThirdSaturdayWeekoffCell instead.
 * Does not change Sunday WO, other departments, marks, or C/O / auto-WO logic.
 */
export function isProductionSaturdayWeekoffPresentCredit(mark, { year, month, day, department } = {}) {
  if (String(mark ?? "").trim() !== "WO") return false;
  if (!year || !month || !day) return false;
  if (!isProductionDepartmentForPresentCredit(department)) return false;
  if (new Date(year, month - 1, day).getDay() !== 6) return false;
  // Worked 3rd Saturday: no present credit from a WO/blank cell — Present mark required.
  if (isThirdSaturdayOfMonth(year, month, day)) return false;
  return true;
}

/**
 * Total present only: Admin-entered WO on a day that is a working day for the employee
 * (weekly-off config does not treat it as week off) credits 1.
 * Auto-generated WO, blank cells, and WO on actual weekly offs are excluded here
 * (paid 3rd-Saturday weekoff WO still uses isPaidThirdSaturdayWeekoffCell).
 */
export function isManualWoOnWorkingDayPresentCredit(mark, ctx = {}) {
  if (String(mark ?? "").trim() !== "WO") return false;
  const { year, month, day, department, employeeCode = null, markSource = null } = ctx;
  if (!year || !month || !day) return false;
  if (!isManualMarkSource(markSource)) return false;
  const iso = registerDateFromDay(monthKeyFromParts(year, month), day);
  if (!iso) return false;
  if (isWeeklyOffDate(iso, department, employeeCode)) return false;
  return true;
}

/**
 * CO, P/CO, or CO/P taken on a weekly off or NH/PH date.
 * Total present credits 0. The same marks on any other date stay at 1.
 */
function isCoOnWoNhPhDate(mark, ctx = {}) {
  const raw = String(mark ?? "").trim();
  const isCo =
    isRegisterCoMark(raw) ||
    isRegisterCoPunchCombinedMark(raw) ||
    halfDayLeaveTypeFromCompositeMark(raw) === "CO";
  if (!isCo) return false;
  const { year, month, day, department, employeeCode = null, holidayDates = null } = ctx;
  if (!year || !month || !day) return false;
  const iso = registerDateFromDay(monthKeyFromParts(year, month), day);
  if (!iso) return false;
  if (isWeeklyOffDate(iso, department, employeeCode)) return true;
  return Boolean(holidayDates?.has?.(iso) && isAutoHolidayFor(iso, { employeeCode, department }));
}

/**
 * Present credit for register summary Total present column only.
 * P/PL, P/CL, P/SL count as 1 (display); 3rd-Saturday WO counts as 1 only when that day
 * is a weekly off for the employee. Worked 3rd Saturday credits only actual Present marks.
 * PL/CL/SL on that paid 3rd-Saturday weekoff also counts as 1 (Total present only).
 * Manual WO on any working day for that employee also counts as 1 (Total present only).
 * CO / P/CO / CO/P on a weekly off or NH/PH date count as 0; on any other date they count as 1.
 * Days strictly before DOJ never credit.
 * Does not change day-level present/absent logic or compensatory-off balance deduction.
 */
export function registerPresentDaySummaryCreditForCell(mark, ctx = {}) {
  const { year, month, day, dateOfJoining = null } = ctx;
  if (dateOfJoining && year && month && day) {
    const iso = registerDateFromDay(monthKeyFromParts(year, month), day);
    if (iso && isRegisterDayBeforeJoining(iso, dateOfJoining)) return 0;
  }
  // Salary payroll: regularised LWP days are paid as next-month arrears, not in M's P.Days
  // (avoids double pay when the original LWP month was already short).
  if (
    ctx.excludeLwpRegularisationFromPresent &&
    isLwpRegularisationMarkSource(ctx.markSource)
  ) {
    return 0;
  }
  // Single-punch sky-blue P (start month+): display-only colour; still credits 1 via present marks.
  if (isCoOnWoNhPhDate(mark, ctx)) return 0;
  if (isPaidThirdSaturdayWeekoffCell(mark, ctx)) return 1;
  if (isPaidThirdSaturdayWorkingDeptCell(mark, ctx)) return 1;
  if (isProductionSaturdayWeekoffPresentCredit(mark, ctx)) return 1;
  if (isManualWoOnWorkingDayPresentCredit(mark, ctx)) return 1;
  if (isPlClSlOnPaidThirdSaturdayWeekoff(mark, ctx)) return 1;
  const compositeCredit = registerCompositePaidLeaveSummaryCredit(mark);
  if (compositeCredit > 0) return compositeCredit;
  return registerPresentDayCreditForCell(mark, ctx);
}

/** Whether a mark counts as a present day (incl. CO, T). */
export function isRegisterEffectivePresentMark(mark) {
  return registerPresentDayCredit(mark) > 0;
}

/** Human-readable status for a single day cell (present / unmarked / leave / …). */
export function registerMarkStatusLabel(mark) {
  if (isRegisterTourMark(mark)) return "Present (OD)";
  if (isRegisterPresentMark(mark)) return mark === "P(OD)" ? "Present (OD)" : "Present";
  if (!mark) return "Unmarked";
  const opt = REGISTER_STATUS_OPTIONS.find((o) => o.value === mark);
  return opt?.label || mark;
}

/**
 * Present vs marked-other vs unmarked for one calendar day across register rows.
 * Unmarked = no punch and no stored mark (blank cell).
 * Single-punch blue P (start month+) still counts as present (display colour only).
 */
export function computeDayAttendanceBreakdown(rows, day, { year, month, punchByEmpDate = null } = {}) {
  const presentEmployees = [];
  const markedOtherEmployees = [];
  const unmarkedEmployees = [];
  const allEmployees = [];
  const iso =
    year && month && day ? registerDateFromDay(monthKeyFromParts(year, month), day) : "";
  for (const row of rows || []) {
    const dayMark = row.dayMarks?.[day] || "";
    const entry = { ...row, dayMark };
    allEmployees.push(entry);
    const empCode = normalizeAttendanceEmpCode(row.empCode);
    const punchCount = iso
      ? Number(punchByEmpDate?.get?.(`${empCode}|${iso}`)?.punchCount ?? 0)
      : 0;
    if (registerPresentDayCreditForCell(dayMark, { year, month, day, punchCount }) > 0) {
      presentEmployees.push(entry);
    } else if (!dayMark) unmarkedEmployees.push(entry);
    else markedOtherEmployees.push(entry);
  }
  return {
    total: allEmployees.length,
    present: presentEmployees.length,
    absent: markedOtherEmployees.length,
    unmarked: unmarkedEmployees.length,
    presentEmployees,
    absentEmployees: markedOtherEmployees,
    unmarkedEmployees,
    allEmployees,
  };
}

/** Resolve inclusive day-of-month range inside a month from ISO dates. */
export function resolveBulkDayRange(monthKey, fromIso, toIso) {
  if (!monthKey || !fromIso?.startsWith(monthKey) || !toIso?.startsWith(monthKey)) return null;
  const dayFrom = dayOfMonthFromIsoDate(fromIso);
  const dayTo = dayOfMonthFromIsoDate(toIso);
  if (!dayFrom || !dayTo) return null;
  return { dayFrom: Math.min(dayFrom, dayTo), dayTo: Math.max(dayFrom, dayTo) };
}

/** Filter employees for bulk picker (any day in range matching the filter). */
export function employeeMatchesBulkMarkFilter(row, { dayFrom, dayTo, filter = "all" }) {
  if (!filter || filter === "all") return true;
  for (let day = dayFrom; day <= dayTo; day += 1) {
    const mark = row.dayMarks?.[day] || "";
    if (filter === "present" && isRegisterEffectivePresentMark(mark)) return true;
    if (filter === "unmarked" && !mark) return true;
    if (filter === "marked" && mark) return true;
  }
  return false;
}

/** Values allowed by admin_attendance_register_mark_check (Supabase). */
export const REGISTER_MARKS_DB_ALLOWED = new Set([
  "P",
  "P(OD)",
  "T",
  "L",
  "WO",
  REGISTER_MARK_NHPH,
  "HD",
  "WFH",
  "PL",
  "CL",
  "SL",
  "SPLA",
  "SPLB",
  "SPLM",
  "SBEL",
  "CO",
  "PTL",
  "ML",
  "LWP",
  REGISTER_MARK_LEFT,
  "P/SL",
  "P/CL",
  "P/PL",
  "P/LWP",
  "P/CO",
  "P/SPLA",
  "P/SPLB",
  "P/WFH",
  "P/P(OD)",
  "P(OD)/P",
  "P(OD)/SL",
  "P(OD)/CL",
  "P(OD)/PL",
  "P(OD)/LWP",
  "P(OD)/CO",
  "P(OD)/SPLA",
  "P(OD)/SPLB",
  "P(OD)/WFH",
  "LWP/PL",
  "LWP/SL",
  "LWP/CL",
  "WFH/SL",
  "WFH/CL",
  "WFH/PL",
  "WFH/LWP",
  "WFH/CO",
  "WFH/SPLA",
  "WFH/SPLB",
]);

/**
 * Map UI / legacy marks to a value the DB check constraint accepts.
 * Preserves specific leave codes (PL, CL, SL, …) for register display and limits.
 * @returns {string|null} canonical mark, or null to delete the cell
 */
const REGISTER_COMP_OFF_ALIASES = new Set([
  "CO",
  "C/O",
  "COMP",
  "COMP OFF",
  "COMP-OFF",
  "COMPOFF",
  "COMPENSATORY OFF",
]);

export function normalizeRegisterMarkForDb(mark) {
  const m = String(mark ?? "").trim();
  if (!m) return null;
  // Display-only half WFH / half tour alone — never persist (ledger-only until recompose).
  if (isRegisterHalfWfhAloneMark(m) || isRegisterHalfTourAloneMark(m)) return null;
  const halfDay = canonicalRegisterCompositeMark(m);
  if (halfDay) return halfDay;
  // Display-only leave-first → persist Present-first (DB check constraint).
  const leaveFirst = canonicalRegisterLeaveFirstCompositeMark(m);
  if (leaveFirst) return `P/${leaveFirst.slice(0, leaveFirst.indexOf("/"))}`;
  const tourLeave = canonicalTourLeaveCompositeMark(m);
  if (tourLeave) return tourLeave;
  const tourWfh = canonicalTourWfhCompositeMark(m);
  if (tourWfh) return tourWfh;
  if (isRegisterPodPunchCombinedMark(m)) return m === REGISTER_POD_PUNCH_FIRST ? REGISTER_POD_PUNCH_FIRST : REGISTER_POD_PUNCH_SECOND;
  const wfhLeave = canonicalWfhLeaveCompositeMark(m);
  if (wfhLeave) return wfhLeave;
  const lwpComposite = canonicalRegisterLwpCompositeMark(m);
  if (lwpComposite) return lwpComposite;
  if (isRegisterNhphMark(m)) return REGISTER_MARK_NHPH;
  if (isRegisterLeftMark(m)) return REGISTER_MARK_LEFT;
  if (m === "P(OD)") return "P(OD)";
  if (REGISTER_MARKS_DB_ALLOWED.has(m)) return m;
  // Indus One stores comp-off leave as C/O (same aliases as indus_one.admin_leave_normalize_register_mark).
  if (REGISTER_COMP_OFF_ALIASES.has(m.toUpperCase().replace(/\s+/g, " "))) return "CO";
  if (m === "A" || m === "LEAVE") return "L";
  return "L";
}

/** True when an approved leave request is compensatory off (any common leave_type alias). */
export function isCompOffLeaveTypeCode(leaveTypeCode) {
  const upper = String(leaveTypeCode ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
  if (!upper) return false;
  if (REGISTER_COMP_OFF_ALIASES.has(upper)) return true;
  return normalizeRegisterMarkForDb(upper) === "CO";
}

/** Stable leave_request_id|ISO key for reverted-day exclusion (UUID string compare). */
function leaveRequestDayKey(leaveRequestId, isoDate) {
  const id = leaveRequestId == null ? "" : String(leaveRequestId);
  const iso = normalizeDbDate(isoDate) || "";
  return id && iso ? `${id}|${iso}` : "";
}

/** Dates listed on leave request applied_day_marks JSON (authoritative withdraw trim). */
function appliedDayMarkDateSet(req) {
  const rows = req?.applied_day_marks;
  if (!Array.isArray(rows) || !rows.length) return null;
  const dates = new Set();
  for (const row of rows) {
    const iso = normalizeDbDate(row?.date);
    if (iso) dates.add(iso);
  }
  return dates.size ? dates : null;
}

/**
 * Date-range gap-fill must never invent C/O or resurrect a reverted leave mark day.
 * @returns {boolean}
 */
export function canGapFillApprovedLeaveOverlayDay(
  isoDate,
  { leaveTypeCode, proposedMark, leaveRequestId, revertedDayKeys } = {}
) {
  if (isCompOffLeaveTypeCode(leaveTypeCode)) return false;
  if (isRegisterCoLeaveOverlayMark(proposedMark)) return false;
  const key = leaveRequestDayKey(leaveRequestId, isoDate);
  if (key && revertedDayKeys instanceof Set && revertedDayKeys.has(key)) return false;
  return true;
}

/**
 * Punch+CO fill may only cover days still intended as C/O (not reverted / not trimmed
 * out of applied_day_marks after a partial withdraw).
 * @returns {boolean}
 */
export function canPunchFillCompOffDay(
  isoDate,
  { leaveRequestId, revertedDayKeys, appliedDates } = {}
) {
  const iso = normalizeDbDate(isoDate);
  if (!iso) return false;
  const key = leaveRequestDayKey(leaveRequestId, iso);
  if (key && revertedDayKeys instanceof Set && revertedDayKeys.has(key)) return false;
  if (appliedDates instanceof Set && appliedDates.size > 0 && !appliedDates.has(iso)) return false;
  return true;
}

/** Summary table rows (order + labels for month totals). */
export const REGISTER_SUMMARY_ROWS = [
  { key: "P", label: "Present (P)", tone: "text-emerald-700" },
  { key: "L", label: "Leave (L)", tone: "text-red-700" },
  { key: "leave", label: "Leave (all codes)", tone: "text-red-700", computed: true },
  { key: "WO", label: "Weekoff (WO)", tone: "text-yellow-700" },
  { key: REGISTER_MARK_NHPH, label: "NH/PH", tone: "text-orange-700" },
  { key: "blank", label: "Unmarked", tone: "text-gray-600" },
];

/** L plus legacy leave codes still stored in older rows. */
export const REGISTER_LEAVE_MARKS = new Set([
  "A",
  "HD",
  "LWP",
  ...REGISTER_LEAVE_RED_CELL_MARKS,
  ...REGISTER_HALF_DAY_COMPOSITE_MARKS,
  ...REGISTER_LWP_COMPOSITE_MARKS,
]);

/** Shared palette — closed cell box + bulk Mark P/L/WO/NH/PH buttons. */
export const REGISTER_MARK_PALETTE = {
  present: { bg: "#1a7a1a", border: "#1a7a1a", hover: "#1a7a1a" },
  leave: { bg: "#c62818", border: "#c62818", hover: "#c62818" },
  weekoff: { bg: "#c9a000", border: "#c9a000", hover: "#c9a000" },
  nhph: { bg: "#ff7a29", border: "#ff7a29", hover: "#ff7a29" },
  empty: { bg: TOKENS.surfaceSunken, border: TOKENS.borderStrong, text: TOKENS.textSecondary },
};

export const REGISTER_BULK_BUTTON_CLASS = {
  P: "bg-success hover:bg-accent-deep text-white",
  "P(OD)": "bg-info hover:bg-info text-white",
  L: "bg-critical hover:bg-critical text-white",
  LWP: "bg-critical hover:bg-critical text-white",
  WFH: "bg-success hover:bg-accent-deep text-white",
  PL: "bg-critical hover:bg-critical text-white",
  CL: "bg-critical hover:bg-critical text-white",
  SL: "bg-critical hover:bg-critical text-white",
  SPLA: "bg-critical hover:bg-critical text-white",
  SPLB: "bg-critical hover:bg-critical text-white",
  SBEL: "bg-critical hover:bg-critical text-white",
  PTL: "bg-critical hover:bg-critical text-white",
  ML: "bg-critical hover:bg-critical text-white",
  WO: "bg-warning hover:bg-warning text-gray-900",
  [REGISTER_MARK_NHPH]: "bg-warning hover:bg-warning text-white",
  [REGISTER_MARK_LEFT]: "bg-neutral-state hover:bg-ink-secondary text-white",
};

const REGISTER_MARK_WRAPPER_BASE = "min-w-[58px] rounded-md border shadow-sm";

/** Per-mark colors for closed cells only (dropdown list stays neutral). */
export const REGISTER_MARK_CELL_COLORS = {
  P: { bg: "#1a7a1a", border: "#1a7a1a", text: "white" },
  /**
   * Sky-blue Present (display-only). From 2026-12: single biometric punch.
   * Earlier months: unusual punch window (afternoon first / last before noon).
   */
  P_PURPLE: { bg: "#0ea5e9", border: "#0ea5e9", text: "white" },
  "P(OD)": { bg: "#9a2a9a", border: "#9a2a9a", text: "white" },
  T: { bg: "#9a2a9a", border: "#9a2a9a", text: "white" },
  L: { bg: "#c62818", border: "#c62818", text: "white" },
  WO: { bg: "#c9a000", border: "#c9a000", text: "white" },
  [REGISTER_MARK_NHPH]: { bg: "#ff7a29", border: "#ff7a29", text: "white" },
  NHPH: { bg: "#ff7a29", border: "#ff7a29", text: "white" },
  CO: { bg: "#1a7a1a", border: "#1a7a1a", text: "white" },
  HD: { bg: "#ff7a29", border: "#ff7a29", text: "white" },
  /** Diagonal: Present first half (green) + leave second half (red). */
  "P/SL": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "P/CL": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "P/PL": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "P/LWP": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "P/SPLA": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "P/SPLB": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  /** Diagonal: Present first half + WFH second half (Indus One P/WFH). WFH uses Present green. */
  "P/WFH": {
    bg: "#1a7a1a",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#1a7a1a",
  },
  /** Display-only half-day WFH alone (no punch/leave yet). */
  [REGISTER_MARK_HALF_WFH_ALONE]: {
    bg: "#1a7a1a",
    border: TOKENS.borderStrong,
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: TOKENS.surfaceSunken,
  },
  /** Display-only half-day tour alone (no punch/leave/WFH yet). */
  [REGISTER_MARK_HALF_TOUR_ALONE]: {
    bg: "#9a2a9a",
    border: TOKENS.borderStrong,
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: TOKENS.surfaceSunken,
  },
  "P(OD)/WFH": {
    bg: "#9a2a9a",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#1a7a1a",
  },
  "P(OD)/SL": {
    bg: "#9a2a9a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#c62818",
  },
  "P(OD)/CL": {
    bg: "#9a2a9a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#c62818",
  },
  "P(OD)/PL": {
    bg: "#9a2a9a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#c62818",
  },
  "P(OD)/LWP": {
    bg: "#9a2a9a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#c62818",
  },
  "P(OD)/CO": {
    bg: "#9a2a9a",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#1a7a1a",
  },
  "P(OD)/SPLA": {
    bg: "#9a2a9a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#c62818",
  },
  "P(OD)/SPLB": {
    bg: "#9a2a9a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#c62818",
  },
  "WFH/SL": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "WFH/CL": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "WFH/PL": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "WFH/LWP": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "WFH/CO": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "WFH/SPLA": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  "WFH/SPLB": {
    bg: "#1a7a1a",
    border: "#c62818",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#c62818",
  },
  /** Diagonal display-only: leave first half (red) + Present second half (green). */
  "SL/P": {
    bg: "#c62818",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#c62818",
    bottomRight: "#1a7a1a",
  },
  "CL/P": {
    bg: "#c62818",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#c62818",
    bottomRight: "#1a7a1a",
  },
  "PL/P": {
    bg: "#c62818",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#c62818",
    bottomRight: "#1a7a1a",
  },
  "LWP/P": {
    bg: "#c62818",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#c62818",
    bottomRight: "#1a7a1a",
  },
  "SPLA/P": {
    bg: "#c62818",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#c62818",
    bottomRight: "#1a7a1a",
  },
  "SPLB/P": {
    bg: "#c62818",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#c62818",
    bottomRight: "#1a7a1a",
  },
  /** Display-only WFH first + Present second; WFH uses Present green. */
  "WFH/P": {
    bg: "#1a7a1a",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#1a7a1a",
  },
  "LWP/PL": { bg: "#c62818", border: "#c62818", text: "white", dual: true },
  "LWP/SL": { bg: "#c62818", border: "#c62818", text: "white", dual: true },
  "LWP/CL": { bg: "#c62818", border: "#c62818", text: "white", dual: true },
  /** Diagonal POD + Present (display-only). */
  [REGISTER_POD_PUNCH_FIRST]: {
    bg: "#9a2a9a",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#9a2a9a",
    bottomRight: "#1a7a1a",
  },
  [REGISTER_POD_PUNCH_SECOND]: {
    bg: "#1a7a1a",
    border: "#9a2a9a",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#9a2a9a",
  },
  /** Diagonal CO + Present (display-only). */
  [REGISTER_CO_PUNCH_FIRST]: {
    bg: "#1a7a1a",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#1a7a1a",
  },
  [REGISTER_CO_PUNCH_SECOND]: {
    bg: "#1a7a1a",
    border: "#1a7a1a",
    text: "white",
    diagonal: true,
    topLeft: "#1a7a1a",
    bottomRight: "#1a7a1a",
  },
  WFH: { bg: "#1a7a1a", border: "#1a7a1a", text: "white" },
  [REGISTER_MARK_LEFT]: { bg: TOKENS.textMuted, border: TOKENS.textSecondary, text: "white" },
};

export function resolveRegisterMarkCellColors(
  mark,
  { purplePresent = false, podPresentGreen = false, lwpRegularised = false } = {}
) {
  const m = String(mark ?? "").trim();
  if (!m) return null;
  // Regularised LWP days keep the leave/present letter but use a distinct teal.
  if (lwpRegularised) {
    const base = (() => {
      if (isRegisterPodPunchCombinedMark(m) || isRegisterCoPunchCombinedMark(m)) {
        return REGISTER_MARK_CELL_COLORS[m];
      }
      const halfDay = canonicalRegisterCompositeMark(m);
      if (halfDay) return REGISTER_MARK_CELL_COLORS[halfDay];
      if (REGISTER_MARK_CELL_COLORS[m]) return REGISTER_MARK_CELL_COLORS[m];
      if (REGISTER_LEAVE_RED_CELL_MARKS.has(m)) return REGISTER_MARK_CELL_COLORS.L;
      return null;
    })();
    if (base?.diagonal) {
      return {
        ...base,
        topLeft: REGISTER_LWP_REGULARISED_CELL_COLORS.bg,
        bottomRight: REGISTER_LWP_REGULARISED_CELL_COLORS.bg,
        bg: REGISTER_LWP_REGULARISED_CELL_COLORS.bg,
        border: REGISTER_LWP_REGULARISED_CELL_COLORS.border,
        text: "white",
      };
    }
    return { ...REGISTER_LWP_REGULARISED_CELL_COLORS };
  }
  if (isRegisterPodPunchCombinedMark(m) || isRegisterCoPunchCombinedMark(m)) {
    return REGISTER_MARK_CELL_COLORS[m];
  }
  if (m === "P" && purplePresent) return REGISTER_MARK_CELL_COLORS.P_PURPLE;
  // P(OD) priority: solid on-duty / tour cells use Present green from start month.
  if ((m === "P(OD)" || m === "T") && podPresentGreen) return REGISTER_MARK_CELL_COLORS.P;
  if (m === "T") return REGISTER_MARK_CELL_COLORS["P(OD)"];
  // Tour / WFH dual marks before P/* rewrite paths (same diagonal palette keys).
  const tourLeave = canonicalTourLeaveCompositeMark(m);
  if (tourLeave && REGISTER_MARK_CELL_COLORS[tourLeave]) return REGISTER_MARK_CELL_COLORS[tourLeave];
  const tourWfh = canonicalTourWfhCompositeMark(m);
  if (tourWfh && REGISTER_MARK_CELL_COLORS[tourWfh]) return REGISTER_MARK_CELL_COLORS[tourWfh];
  const wfhLeave = canonicalWfhLeaveCompositeMark(m);
  if (wfhLeave && REGISTER_MARK_CELL_COLORS[wfhLeave]) return REGISTER_MARK_CELL_COLORS[wfhLeave];
  const leaveFirst = canonicalRegisterLeaveFirstCompositeMark(m);
  if (leaveFirst) return REGISTER_MARK_CELL_COLORS[leaveFirst];
  const halfDay = canonicalRegisterCompositeMark(m);
  if (halfDay) return REGISTER_MARK_CELL_COLORS[halfDay];
  const lwpComposite = canonicalRegisterLwpCompositeMark(m);
  if (lwpComposite) return REGISTER_MARK_CELL_COLORS[lwpComposite];
  if (REGISTER_LEAVE_RED_CELL_MARKS.has(m)) return REGISTER_MARK_CELL_COLORS.L;
  if (isRegisterNhphMark(m)) return REGISTER_MARK_CELL_COLORS[REGISTER_MARK_NHPH];
  if (REGISTER_MARK_CELL_COLORS[m]) return REGISTER_MARK_CELL_COLORS[m];
  return null;
}

/** Inner select — transparent; color comes from wrapper only (open list stays neutral via CSS). */
export const REGISTER_MARK_SELECT_INNER =
  "register-mark-select w-full h-8 px-1 text-[11px] font-semibold text-center appearance-none cursor-pointer bg-transparent border-0 focus:outline-none focus:ring-0";

export function isRegisterLeaveMark(mark) {
  return REGISTER_LEAVE_MARKS.has(mark);
}

export function isRegisterLeftMark(mark) {
  return String(mark ?? "").trim() === REGISTER_MARK_LEFT;
}

/** True when register date is strictly after the employee's last working day (date_of_leaving). */
export function isRegisterDayAfterLeaving(registerDateIso, dateOfLeaving) {
  const leaving = normalizeDbDate(dateOfLeaving);
  const date = normalizeDbDate(registerDateIso);
  if (!leaving || !date) return false;
  return date > leaving;
}

/** True when register date is strictly before the employee's date of joining (DOJ). */
export function isRegisterDayBeforeJoining(registerDateIso, dateOfJoining) {
  const doj = normalizeDbDate(dateOfJoining);
  const date = normalizeDbDate(registerDateIso);
  if (!doj || !date) return false;
  return date < doj;
}

/**
 * Resolve DOJ from an employee / master row (several field names used across loaders).
 * Returns YYYY-MM-DD or "".
 */
export function resolveEmployeeDateOfJoining(emp) {
  if (!emp || typeof emp !== "object") return "";
  return (
    normalizeDbDate(emp.dateOfJoining) ||
    normalizeDbDate(emp.date_of_joining) ||
    normalizeDbDate(emp.joiningDate) ||
    normalizeDbDate(emp.joining_date) ||
    ""
  );
}

/** WO / NH·PH marks that must not count before DOJ. */
export function isRegisterPreJoiningExcludedMark(mark) {
  const m = String(mark ?? "").trim();
  return m === "WO" || isRegisterNhphMark(m);
}

/** Colored box behind the closed cell only (pair with registerMarkCellInlineStyle). */
export function registerMarkCellWrapperClass(value, options) {
  if (!resolveRegisterMarkCellColors(value, options)) {
    return `${REGISTER_MARK_WRAPPER_BASE} border-gray-300 bg-gray-100`;
  }
  return REGISTER_MARK_WRAPPER_BASE;
}

export function registerMarkSelectTextClass(value, options) {
  if (!value) return "text-gray-600";
  const colors = resolveRegisterMarkCellColors(value, options);
  if (colors?.text === "dark") return "text-gray-900";
  if (colors) return "text-white";
  return "text-gray-600";
}

/** Inline styles for mark cells (Tailwind arbitrary hex is unreliable for all marks). */
export function registerMarkCellInlineStyle(value, options) {
  const colors = resolveRegisterMarkCellColors(value, options);
  if (!colors) return undefined;
  if (colors.diagonal) {
    const topLeft = colors.topLeft || colors.bg;
    const bottomRight = colors.bottomRight || colors.border;
    return {
      backgroundImage: `linear-gradient(135deg, ${topLeft} 0%, ${topLeft} 48%, ${bottomRight} 52%, ${bottomRight} 100%)`,
      borderColor: colors.border,
    };
  }
  if (colors.dual) {
    return {
      backgroundImage: `linear-gradient(90deg, #1a7a1a 50%, #c62818 50%)`,
      borderColor: colors.border,
    };
  }
  return { backgroundColor: colors.bg, borderColor: colors.border };
}

/** @deprecated Use registerMarkCellWrapperClass + REGISTER_MARK_SELECT_INNER */
export function registerMarkCellClass(value) {
  return `${registerMarkCellWrapperClass(value)} ${REGISTER_MARK_SELECT_INNER} ${registerMarkSelectTextClass(value)}`;
}

export function dayOfMonthFromIsoDate(isoDate) {
  const d = normalizeDbDate(isoDate);
  if (!d) return null;
  return Number(d.slice(8, 10));
}

export function defaultBulkDateForMonth(monthKey) {
  const today = isoDateToday();
  if (today.startsWith(monthKey)) return today;
  return `${monthKey}-01`;
}

export function isoMonthToday() {
  return isoDateToday().slice(0, 7);
}

export function daysInCalendarMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

export function monthKeyFromParts(year, month) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function parseMonthValue(monthValue) {
  const raw = String(monthValue || "").trim();
  const match = raw.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { year, month, monthKey: monthKeyFromParts(year, month) };
}

export function monthDateRange(monthValue) {
  const parsed = parseMonthValue(monthValue);
  if (!parsed) return null;
  const { year, month, monthKey } = parsed;
  const daysInMonth = daysInCalendarMonth(year, month);
  const pad = (n) => String(n).padStart(2, "0");
  return {
    year,
    month,
    monthKey,
    daysInMonth,
    fromDate: `${monthKey}-01`,
    toDate: `${monthKey}-${pad(daysInMonth)}`,
  };
}

/**
 * Canonical emp code for attendance (matches eTimeOffice / raw punches).
 * Numeric codes drop leading zeros (09750 → 9750).
 */
export function normalizeAttendanceEmpCode(code) {
  const s = String(code ?? "").trim();
  if (!s) return "";
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? String(n) : s;
  }
  return s;
}

/** DB filter variants so 9750 still matches legacy 09750 / 009750 rows. */
export function attendanceEmpCodeLookupVariants(code) {
  const raw = String(code ?? "").trim();
  const n = normalizeAttendanceEmpCode(raw);
  if (!n) return [];
  const variants = new Set([n]);
  if (raw) variants.add(raw);
  if (/^\d+$/.test(n)) {
    for (const width of [4, 5, 6, 7, 8]) {
      if (n.length < width) variants.add(n.padStart(width, "0"));
    }
  }
  return [...variants];
}

/**
 * Canonical grid key for a register/punch employee code.
 * Aligns legacy padded numeric codes and master-map aliases to one row key.
 */
export function resolveRegisterGridEmpCode(code, masterCodeMap = null) {
  const raw = String(code ?? "").trim();
  const norm = normalizeAttendanceEmpCode(raw);
  if (!norm) return "";
  if (masterCodeMap?.size) {
    let mapped = masterCodeMap.get(norm) || masterCodeMap.get(raw);
    if (!mapped) {
      const lower = norm.toLowerCase();
      for (const [key, value] of masterCodeMap.entries()) {
        if (String(key).toLowerCase() === lower) {
          mapped = value;
          break;
        }
      }
    }
    if (mapped) return normalizeAttendanceEmpCode(mapped);
  }
  return norm;
}

/** Filter value for punch queries: ALL or canonical emp code. */
export function resolveAttendanceEmpCodeFilter(empCode) {
  const trimmed = String(empCode ?? "").trim();
  if (!trimmed || trimmed.toUpperCase() === "ALL") return "ALL";
  return normalizeAttendanceEmpCode(trimmed);
}

export function buildPresentKeysFromPunches(punches) {
  const keys = new Set();
  for (const punch of punches) {
    const empCode = normalizeAttendanceEmpCode(punch.empCode);
    const punchDate = normalizeDbDate(punch.punchDate);
    if (!empCode || !punchDate) continue;
    keys.add(`${empCode}|${punchDate}`);
  }
  return keys;
}

/**
 * One row per active employee; dayMarks[1..n] hold register codes (P, A, WO, …).
 * manualMarks[empCode][day] overrides auto Present from raw punches.
 * markSources[empCode][day] (optional) distinguishes auto_wo from manual so
 * WO-excluded depts stay blank on 3rd Saturday unless an Admin set the mark.
 */
export function buildMonthlyRegisterGrid(
  punches,
  activeEmployees,
  { year, month, manualMarks = {}, markSources = null, applyLeavingDisplay = false } = {}
) {
  const daysInMonth = daysInCalendarMonth(year, month);
  const presentKeys = buildPresentKeysFromPunches(punches);
  const pad = (n) => String(n).padStart(2, "0");
  const monthPrefix = monthKeyFromParts(year, month);

  const employees = [...activeEmployees].sort((a, b) =>
    String(a.empCode).localeCompare(String(b.empCode), undefined, { numeric: true })
  );

  const rows = employees.map((emp) => {
    const code = normalizeAttendanceEmpCode(emp.empCode);
    const overrides = manualMarks[code] || {};
    const sources = markSources?.[code] || {};
    const dateOfLeaving = normalizeDbDate(emp.dateOfLeaving || emp.date_of_leaving) || "";
    const dateOfJoining = resolveEmployeeDateOfJoining(emp);
    const dayMarks = {};

    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${monthPrefix}-${pad(day)}`;
      let mark = "";
      const manual = overrides[day];
      const hasPunch = presentKeys.has(`${code}|${iso}`);
      // Before DOJ: never apply punches, stored WO/NH·PH, or auto week-offs (incl. 3rd Saturday).
      if (dateOfJoining && isRegisterDayBeforeJoining(iso, dateOfJoining)) {
        dayMarks[day] = "";
        continue;
      }
      if (manual != null && manual !== "") {
        mark = manual;
      } else if (hasPunch) {
        mark = "P";
      } else if (isAutoWeekoffDate(iso, emp.department, code)) {
        // Skip injection when Admin cleared this auto-off (manual blank override in markSources).
        // Emp 9724 / 2026-11-21: ghost WO with no DB row must not snap back after clear.
        const src = String(sources[day] ?? "").trim().toLowerCase();
        if (!isManualMarkSource(src)) {
          mark = "WO";
        }
      }
      // A day that is no longer an auto weekly off for this employee (e.g. a department
      // that works the 3rd Saturday) — blank (or P if punched), not WO.
      // Manual / leave / tour marks stay so Admin can edit the cell like a normal day.
      if (
        mark === "WO" &&
        isWeeklyOffCandidateDate(iso) &&
        !isAutoWeekoffDate(iso, emp.department, code)
      ) {
        const src = String(sources[day] ?? "").trim().toLowerCase();
        const keepEditable =
          isManualMarkSource(src) ||
          isLeaveMarkSource(src) ||
          isTourMarkSource(src);
        if (!keepEditable) {
          mark = hasPunch ? "P" : "";
        }
      }
      if (applyLeavingDisplay && dateOfLeaving && isRegisterDayAfterLeaving(iso, dateOfLeaving)) {
        mark = REGISTER_MARK_LEFT;
      }
      dayMarks[day] = mark;
    }

    return {
      id: code || `id:${emp.employeeId}`,
      empCode: code,
      employeeId: emp.employeeId || "",
      employeeName: emp.employeeName,
      department: emp.department || "",
      designation: emp.designation || "",
      dateOfLeaving,
      dateOfJoining,
      dayMarks,
    };
  });

  return { rows, daysInMonth, year, month, monthKey: monthPrefix };
}

export function readStoredRegisterMarks(monthKey) {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEYS.registerMarks) || "{}");
    return all[monthKey] && typeof all[monthKey] === "object" ? all[monthKey] : {};
  } catch {
    return {};
  }
}

export function writeStoredRegisterMarks(monthKey, marksByEmp) {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEYS.registerMarks) || "{}");
    all[monthKey] = marksByEmp;
    localStorage.setItem(STORAGE_KEYS.registerMarks, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

/** Merge DB marks with local pending marks (local fills gaps only). */
export function mergeRegisterMarksWithLocal(dbMarks, localMarks) {
  const merged = { ...(dbMarks || {}) };
  for (const [empCode, days] of Object.entries(localMarks || {})) {
    const code = normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    if (!merged[code]) merged[code] = {};
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      if (!Number.isFinite(day)) continue;
      const canonical = normalizeRegisterMarkForDb(mark);
      if (!canonical) continue;
      if (merged[code][day] == null || merged[code][day] === "") {
        merged[code][day] = canonical;
      }
    }
  }
  return merged;
}

function registerMarkRowPriority(row) {
  if (isManualMarkSource(row?.mark_source)) return 3;
  if (isLeaveMarkSource(row?.mark_source, row?.leave_request_id)) return 2;
  if (isWfhMarkSource(row?.mark_source, row?.wfh_request_id)) return 2;
  if (isTourMarkSource(row?.mark_source, row?.tour_request_id)) return 2;
  if (isPunchMarkSource(row?.mark, row?.mark_source)) return 1;
  return 0;
}

export function registerDateFromDay(monthKey, day) {
  return `${monthKey}-${String(day).padStart(2, "0")}`;
}

/** Column header in grid: calendar day/month (e.g. 01/05). */
export function registerDayTableLabel(monthKey, day) {
  return formatDateDdMmYyyy(registerDateFromDay(monthKey, day)) || String(day);
}

/** Export headers: dd-mm-yyyy per day. */
export function registerDayExportHeaders(monthKey, daysInMonth) {
  return Array.from({ length: daysInMonth }, (_, i) =>
    formatDateDdMmYyyy(registerDateFromDay(monthKey, i + 1))
  );
}

/** DB rows → manualMarks[empCode][dayNumber]. */
export function dbRowsToManualMarks(rows, masterCodeMap = null) {
  const marks = {};
  const priority = {};
  for (const row of rows || []) {
    const code = resolveRegisterGridEmpCode(row.employee_code, masterCodeMap);
    const day = dayOfMonthFromIsoDate(row.register_date);
    const mark = normalizeRegisterMarkForDb(row.mark);
    if (!code || !day || !mark) continue;
    const rowPri = registerMarkRowPriority(row);
    const prevPri = priority[code]?.[day] ?? -1;
    if (rowPri < prevPri) continue;
    if (!marks[code]) marks[code] = {};
    if (!priority[code]) priority[code] = {};
    marks[code][day] = mark;
    priority[code][day] = rowPri;
  }
  return marks;
}

/** DB rows → markSources[empCode][dayNumber] (aligned with dbRowsToManualMarks priority). */
export function dbRowsToManualMarkSources(rows, masterCodeMap = null) {
  const sources = {};
  const priority = {};
  for (const row of rows || []) {
    const code = resolveRegisterGridEmpCode(row.employee_code, masterCodeMap);
    const day = dayOfMonthFromIsoDate(row.register_date);
    const mark = normalizeRegisterMarkForDb(row.mark);
    if (!code || !day) continue;
    // Include manual blank overrides (null/empty mark + mark_source=manual) so grid
    // injection and auto WO/NH·PH sync keep Admin clears after refresh.
    if (!mark && !isManualMarkSource(row?.mark_source)) continue;
    const rowPri = registerMarkRowPriority(row);
    const prevPri = priority[code]?.[day] ?? -1;
    if (rowPri < prevPri) continue;
    if (!sources[code]) sources[code] = {};
    if (!priority[code]) priority[code] = {};
    sources[code][day] = String(row.mark_source ?? "").trim().toLowerCase() || null;
    priority[code][day] = rowPri;
  }
  return sources;
}

/** DB rows -> manualRemarks[empCode][dayNumber] (P(OD) / T comments). */
export function dbRowsToManualRemarks(rows, masterCodeMap = null) {
  const remarks = {};
  const priority = {};
  for (const row of rows || []) {
    const code = resolveRegisterGridEmpCode(row.employee_code, masterCodeMap);
    const day = dayOfMonthFromIsoDate(row.register_date);
    const mark = normalizeRegisterMarkForDb(row.mark);
    const remark = String(row.mark_remark || "").trim();
    if (!code || !day || !isRegisterCommentMark(mark) || !remark) continue;
    const rowPri = registerMarkRowPriority(row);
    const prevPri = priority[code]?.[day] ?? -1;
    if (rowPri < prevPri) continue;
    if (!remarks[code]) remarks[code] = {};
    if (!priority[code]) priority[code] = {};
    remarks[code][day] = remark;
    priority[code][day] = rowPri;
  }
  return remarks;
}

/** Update a prefetched register row cache after a cell save (keeps tour sync from stale reads). */
export function patchRegisterRowInCache(rows, patch) {
  const list = [...(rows || [])];
  const employee_code = String(patch?.employee_code ?? "").trim();
  const register_date = normalizeDbDate(patch?.register_date);
  if (!employee_code || !register_date) return list;
  const normCode = normalizeAttendanceEmpCode(employee_code);
  const idx = list.findIndex(
    (row) =>
      normalizeAttendanceEmpCode(row.employee_code) === normCode &&
      normalizeDbDate(row.register_date) === register_date
  );
  const nextRow = {
    ...(idx >= 0 ? list[idx] : {}),
    employee_code,
    register_date,
    // Use !== undefined so Admin clear can set mark: null (manual blank override).
    mark: patch.mark !== undefined ? patch.mark : idx >= 0 ? list[idx].mark : null,
    mark_remark:
      patch.mark_remark !== undefined
        ? patch.mark_remark
        : idx >= 0
          ? list[idx].mark_remark
          : null,
    mark_source:
      patch.mark_source !== undefined
        ? patch.mark_source
        : idx >= 0
          ? list[idx].mark_source
          : "manual",
    leave_request_id:
      patch.leave_request_id !== undefined
        ? patch.leave_request_id
        : idx >= 0
          ? list[idx].leave_request_id
          : null,
    tour_request_id:
      patch.tour_request_id !== undefined
        ? patch.tour_request_id
        : idx >= 0
          ? list[idx].tour_request_id
          : null,
  };
  // Keep manual blank overrides in cache (Admin cleared auto WO/NH·PH); drop other empties.
  if (!nextRow.mark && !isManualMarkSource(nextRow.mark_source)) {
    if (idx >= 0) list.splice(idx, 1);
    return list;
  }
  if (idx >= 0) list[idx] = nextRow;
  else list.push(nextRow);
  return list;
}

/** Keep in-memory manual edits when a later fetch races the save. */
export function mergeManualRowsIntoRegisterCache(fetchedRows, cachedRows) {
  let next = [...(fetchedRows || [])];
  for (const row of cachedRows || []) {
    if (!isManualMarkSource(row?.mark_source)) continue;
    next = patchRegisterRowInCache(next, row);
  }
  return next;
}

export function manualMarksToDbRows(marksByEmp, monthKey) {
  const rows = [];
  for (const [empCode, days] of Object.entries(marksByEmp || {})) {
    const code = normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const m = normalizeRegisterMarkForDb(mark);
      if (!m) continue;
      const day = Number(dayKey);
      if (!Number.isFinite(day) || day < 1 || day > 31) continue;
      rows.push({
        employee_code: code,
        register_date: registerDateFromDay(monthKey, day),
        month_key: monthKey,
        mark: m,
        updated_at: new Date().toISOString(),
      });
    }
  }
  return rows;
}

const REGISTER_ROW_SELECT_VARIANTS = [
  "employee_code,register_date,mark,mark_remark,mark_source,leave_request_id,tour_request_id,wfh_request_id",
  "employee_code,register_date,mark,mark_remark,mark_source,leave_request_id,tour_request_id",
  "employee_code,register_date,mark,mark_remark,mark_source,leave_request_id",
  "employee_code,register_date,mark,mark_remark,mark_source",
  "employee_code,register_date,mark,mark_remark",
  "employee_code,register_date,mark",
];

function isRetryableRegisterQueryError(error) {
  if (!error) return false;
  const msg = String(error.message || "").toLowerCase();
  const code = String(error.code || "");
  const status = Number(error.status || error.statusCode || 0);
  if (status === 500 || status === 502 || status === 503 || status === 504) return true;
  if (code === "PGRST204" || code === "42703" || code === "PGRST202" || code === "PGRST106") return true;
  if (msg.includes("does not exist")) return true;
  if (msg.includes("could not find")) return true;
  if (msg.includes("schema cache")) return true;
  if (msg.includes("statement timeout") || msg.includes("canceling statement")) return true;
  if (msg.includes("timed out") || msg.includes("timeout")) return true;
  return false;
}

/** When the range is a full calendar month, prefer month_key (indexed) over register_date scan. */
export function resolveRegisterFetchMonthKey({ fromDate, toDate, monthKey } = {}) {
  if (monthKey) return monthKey;
  if (!fromDate || !toDate || fromDate.length < 10 || toDate.length < 10) return null;
  const mk = fromDate.slice(0, 7);
  if (!toDate.startsWith(mk) || !fromDate.endsWith("-01")) return null;
  const [year, month] = mk.split("-").map(Number);
  if (!year || !month) return null;
  const lastDay = daysInCalendarMonth(year, month);
  const expectedTo = `${mk}-${String(lastDay).padStart(2, "0")}`;
  return toDate === expectedTo ? mk : null;
}

function registerFetchAbortSignal() {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(REGISTER_FETCH_TIMEOUT_MS);
  }
  return undefined;
}

function applyRegisterFetchAbortSignal(query) {
  const signal = registerFetchAbortSignal();
  if (signal && typeof query.abortSignal === "function") {
    return query.abortSignal(signal);
  }
  return query;
}

function applyRegisterRowsKeyset(query, afterDate, afterEmployeeCode) {
  if (!afterDate || afterEmployeeCode == null || afterEmployeeCode === "") {
    return query;
  }
  const d = String(afterDate).slice(0, 10);
  const c = String(afterEmployeeCode);
  return query.or(`register_date.gt.${d},and(register_date.eq.${d},employee_code.gt.${c})`);
}

function sortRegisterRowsByDateAndCode(rows) {
  return [...(rows || [])].sort((a, b) => {
    const dateCmp = String(a?.register_date || "").localeCompare(String(b?.register_date || ""));
    if (dateCmp !== 0) return dateCmp;
    return String(a?.employee_code || "").localeCompare(String(b?.employee_code || ""));
  });
}

/** Keyset pagination over a date window — replaces up to 31 sequential per-day round trips. */
async function fetchRegisterMarkRowsRangeKeyset(
  supabase,
  { select, fromDate, toDate, monthKey, useMonthKey }
) {
  const all = [];
  let afterDate = null;
  let afterEmployeeCode = null;

  while (true) {
    let query = supabase
      .from(ATTENDANCE_REGISTER_TABLE)
      .select(select)
      .gte("register_date", fromDate)
      .lte("register_date", toDate)
      .order("register_date", { ascending: true })
      .order("employee_code", { ascending: true })
      .limit(REGISTER_FETCH_CHUNK);

    if (useMonthKey && monthKey) {
      query = query.eq("month_key", monthKey);
    }

    query = applyRegisterRowsKeyset(query, afterDate, afterEmployeeCode);
    query = applyRegisterFetchAbortSignal(query);

    const { data, error } = await query;
    if (error) return { rows: null, error };

    const chunk = data || [];
    all.push(...chunk);
    if (chunk.length < REGISTER_FETCH_CHUNK) {
      return { rows: all, error: null };
    }

    const last = chunk[chunk.length - 1];
    afterDate = last?.register_date;
    afterEmployeeCode = last?.employee_code;
    if (!afterDate || afterEmployeeCode == null || afterEmployeeCode === "") {
      return { rows: all, error: null };
    }
  }
}

async function fetchRegisterMarkRowsForSingleDay(supabase, { select, day, monthKey, useMonthKey }) {
  const all = [];
  let afterEmployeeCode = null;

  while (true) {
    let query = supabase
      .from(ATTENDANCE_REGISTER_TABLE)
      .select(select)
      .eq("register_date", day)
      .order("employee_code", { ascending: true })
      .limit(REGISTER_FETCH_CHUNK);
    if (useMonthKey && monthKey) query = query.eq("month_key", monthKey);
    if (afterEmployeeCode) query = query.gt("employee_code", afterEmployeeCode);
    query = applyRegisterFetchAbortSignal(query);

    const { data, error } = await query;
    if (error) return { rows: null, error };
    const chunk = data || [];
    all.push(...chunk);
    if (chunk.length < REGISTER_FETCH_CHUNK) return { rows: all, error: null };
    afterEmployeeCode = chunk[chunk.length - 1]?.employee_code;
    if (!afterEmployeeCode) return { rows: all, error: null };
  }
}

async function fetchRegisterMarkRowsForSelectPerDay(supabase, { select, fromDate, toDate, monthKey, useMonthKey }) {
  const days = enumerateDates(fromDate, toDate);
  const results = await Promise.all(
    days.map((day) =>
      fetchRegisterMarkRowsForSingleDay(supabase, {
        select,
        day,
        monthKey,
        useMonthKey,
      })
    )
  );
  for (const result of results) {
    if (result.error) return { rows: null, error: result.error };
  }
  return { rows: sortRegisterRowsByDateAndCode(results.flatMap((r) => r.rows || [])), error: null };
}

async function fetchRegisterMarkRowsForSelect(supabase, { select, fromDate, toDate, monthKey, useMonthKey }) {
  const keysetResult = await fetchRegisterMarkRowsRangeKeyset(supabase, {
    select,
    fromDate,
    toDate,
    monthKey,
    useMonthKey,
  });
  if (!keysetResult.error) return keysetResult;
  if (!isRetryableRegisterQueryError(keysetResult.error)) return keysetResult;

  return fetchRegisterMarkRowsForSelectPerDay(supabase, {
    select,
    fromDate,
    toDate,
    monthKey,
    useMonthKey,
  });
}

/** Paginated read — keyset over the date range (fallback: parallel per-day chunks). */
export async function fetchRegisterMarkRowsInRange(supabase, { fromDate, toDate, monthKey } = {}) {
  const resolvedMonthKey = resolveRegisterFetchMonthKey({ fromDate, toDate, monthKey });
  const filterModes = resolvedMonthKey ? [true, false] : [false];

  for (const select of REGISTER_ROW_SELECT_VARIANTS) {
    for (const useMonthKey of filterModes) {
      const { rows, error } = await fetchRegisterMarkRowsForSelect(supabase, {
        select,
        fromDate,
        toDate,
        monthKey: resolvedMonthKey,
        useMonthKey,
      });
      if (!error) return rows;
      if (!isRetryableRegisterQueryError(error)) throw error;
    }
  }

  throw new Error("Unable to load attendance register marks for the selected period.");
}

export async function fetchRegisterMarksForMonth(
  supabase,
  { fromDate, toDate },
  { masterCodeMap = null, rows: prefetchedRows = null } = {}
) {
  const rows = prefetchedRows ?? (await fetchRegisterMarkRowsInRange(supabase, { fromDate, toDate }));
  return {
    rows,
    marks: dbRowsToManualMarks(rows, masterCodeMap),
    remarks: dbRowsToManualRemarks(rows, masterCodeMap),
    markSources: dbRowsToManualMarkSources(rows, masterCodeMap),
  };
}

function registerMarkFromApprovedLeaveType(leaveTypeCode) {
  const upper = String(leaveTypeCode || "L").trim().toUpperCase();
  return normalizeRegisterMarkForDb(upper) || "L";
}

/** True when mark is full or composite LWP (unpaid), including punch half P/LWP|LWP/P. */
function isRegisterLwpDisplayMark(mark) {
  const m = normalizeRegisterMarkForDb(mark) || String(mark ?? "").trim();
  const raw = String(mark ?? "").trim();
  return (
    m === "LWP" ||
    m === "P/LWP" ||
    raw === "LWP/P" ||
    REGISTER_LWP_COMPOSITE_MARKS.has(m)
  );
}

/** Paid leave types that must not overwrite a stored LWP (sandwich / partial LWP). */
function isPaidLeaveOverlayMark(mark) {
  const m = normalizeRegisterMarkForDb(mark) || String(mark ?? "").trim();
  return m === "PL" || m === "CL" || m === "SL" || m === "P/PL" || m === "P/CL" || m === "P/SL";
}

/** When approval recorded all unpaid days, overlay must use LWP — not leave_type (PL). */
function requestIsAllLwp(req) {
  const lwp = Number(req?.lwp_days);
  const paid = Number(req?.paid_leave_days);
  return Number.isFinite(lwp) && lwp > 0 && (!Number.isFinite(paid) || paid <= 0);
}

/** Per-date mark from applied_day_marks jsonb, if present. */
function markFromAppliedDayMarks(req, isoDate) {
  const rows = req?.applied_day_marks;
  if (!Array.isArray(rows) || !isoDate) return null;
  const hit = rows.find((r) => normalizeDbDate(r?.date) === isoDate);
  if (!hit) return null;
  return normalizeRegisterMarkForDb(hit.mark) || null;
}

function overlayMarkForLeaveRequestDay(req, isoDate, appliedMark = null) {
  const typeMark = registerMarkFromApprovedLeaveType(req?.leave_type_code);
  const fromAppliedJson = markFromAppliedDayMarks(req, isoDate);
  const fromRow = normalizeRegisterMarkForDb(appliedMark);
  // Stale L from old normalize collapsing P/SPLA|P/SPLB → L — restore leave type.
  if (
    (typeMark === "SPLA" || typeMark === "SPLB") &&
    (!fromAppliedJson || fromAppliedJson === "L") &&
    (!fromRow || fromRow === "L")
  ) {
    return typeMark;
  }
  if (fromAppliedJson) return fromAppliedJson;
  if (fromRow) {
    // Stale applied_mark=PL on an all-LWP request → still show LWP
    if (requestIsAllLwp(req) && isPaidLeaveOverlayMark(fromRow)) return "LWP";
    return fromRow;
  }
  if (requestIsAllLwp(req)) return "LWP";
  return typeMark;
}

function addLeaveMark(marks, employeeCode, registerDate, mark) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  const day = dayOfMonthFromIsoDate(registerDate);
  const canonical = normalizeRegisterMarkForDb(mark);
  if (!code || !day || !canonical) return false;
  if (!marks[code]) marks[code] = {};
  marks[code][day] = canonical;
  return true;
}

function leaveTypeCodeFromLeaveRow(row) {
  return String(row?.leave_type_code ?? row?.leave_type ?? "").trim();
}

/**
 * Columns on `indus_one.leave_requests` (LMS) safe for PostgREST select.
 * Do not include admin-only columns (`employee_master_id`, `paid_leave_days`,
 * `lwp_days`, `applied_day_marks`) — they cause HTTP 400 on LMS fetches.
 */
export const LMS_LEAVE_REQUESTS_REGISTER_SELECT =
  "id, employee_code, user_id, leave_type_code, leave_type, from_date, to_date, days, status, overall_status, reason";

/** Richer admin leave row for register overlay / sandwich (admin_leave_requests). */
export const ADMIN_LEAVE_REQUESTS_REGISTER_SELECT =
  "id, employee_code, employee_master_id, user_id, leave_type_code, from_date, to_date, days, status, overall_status, reason, paid_leave_days, lwp_days, applied_day_marks";

export const ADMIN_LEAVE_REQUESTS_SANDWICH_SELECT =
  "id, employee_code, from_date, to_date, leave_type_code, status, overall_status, days, paid_leave_days, lwp_days, applied_day_marks";


function isLeaveRequestFullyApproved(row) {
  const overall = String(row?.overall_status ?? "")
    .trim()
    .toLowerCase();
  const status = String(row?.status ?? "")
    .trim()
    .toLowerCase();
  const terminal = ["approved", "rejected", "cancelled", "withdrawn"];
  const effective = terminal.includes(overall) ? overall : status;
  return effective === "approved";
}

/**
 * Fetch approved leave marks for the daily register (read-only).
 * Merges admin_leave_requests + LMS leave_requests (approved only).
 * Prefer per-day applied marks; fill any gaps from the leave date range + type.
 * Punch priority is applied later via mergeApprovedLeaveMarksIntoManualMarks.
 * When `punches` is provided, approved C/O days that leave-apply skipped due to a
 * biometric punch are still filled with CO so the register can show CO+P.
 */
export async function fetchApprovedLeaveMarksForMonth(
  supabase,
  fromDate,
  toDate,
  { punches = [], holidayDates = null } = {}
) {
  const marks = {};
  if (!fromDate || !toDate) return marks;
  let holidaySet = holidayDates;
  if (!holidaySet) {
    try {
      const { fetchNationalPublicHolidayDatesInRange } = await import("./nationalPublicHolidays");
      const dates = await fetchNationalPublicHolidayDatesInRange(supabase, fromDate, toDate);
      holidaySet = new Set(dates || []);
    } catch (err) {
      console.warn("Holiday dates for leave sandwich overlay unavailable:", err?.message || err);
      holidaySet = new Set();
    }
  } else if (!(holidaySet instanceof Set)) {
    holidaySet = new Set((holidayDates || []).map(normalizeDbDate).filter(Boolean));
  }

  const codesMatch = (a, b) => {
    const left = normalizeAttendanceEmpCode(a);
    const right = normalizeAttendanceEmpCode(b);
    return left && right && left === right;
  };

  const approvedById = new Map();

  const ingestApprovedRequests = (rows) => {
    for (const req of rows || []) {
      if (!isLeaveRequestFullyApproved(req)) continue;
      const id = req.id;
      if (!id) continue;
      const existing = approvedById.get(id);
      const leave_type_code = leaveTypeCodeFromLeaveRow(req) || leaveTypeCodeFromLeaveRow(existing) || "";
      const employee_code =
        normalizeAttendanceEmpCode(req.employee_code) ||
        normalizeAttendanceEmpCode(existing?.employee_code) ||
        "";
      approvedById.set(id, {
        ...(existing || {}),
        ...req,
        id,
        employee_code,
        leave_type_code,
        user_id: req.user_id || existing?.user_id || null,
        employee_master_id: req.employee_master_id ?? existing?.employee_master_id ?? null,
        reason: String(req.reason || existing?.reason || "").trim(),
        days: req.days ?? existing?.days ?? null,
        paid_leave_days: req.paid_leave_days ?? existing?.paid_leave_days ?? null,
        lwp_days: req.lwp_days ?? existing?.lwp_days ?? null,
        applied_day_marks: req.applied_day_marks ?? existing?.applied_day_marks ?? null,
      });
    }
  };

  const requestOverlapsMonth = (req) => {
    const reqFrom = normalizeDbDate(req.from_date);
    const reqTo = normalizeDbDate(req.to_date);
    if (!reqFrom || !reqTo) return false;
    return reqFrom <= toDate && reqTo >= fromDate;
  };

  // Prefer HR admin API (service role) so all employees' leave is visible — same RLS
  // bypass as the leave inbox. Fall back to direct Supabase if API is unavailable.
  let loadedFromApi = false;
  try {
    const { fetchApiWithAuth } = await import("./apiBase");
    // Server returns only requests overlapping this window (same rule as requestOverlapsMonth).
    const rangeQuery = `from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`;
    const result = await fetchApiWithAuth(`/api/admin/leave-requests?${rangeQuery}`);
    if (result.ok && (Array.isArray(result.data?.lmsRows) || Array.isArray(result.data?.adminRows))) {
      ingestApprovedRequests((result.data.adminRows || []).filter(requestOverlapsMonth));
      ingestApprovedRequests((result.data.lmsRows || []).filter(requestOverlapsMonth));
      loadedFromApi = true;
    } else if (result.status === 401 || result.status === 403) {
      console.warn("Leave API not authorized for register overlay; using Supabase:", result.error);
    }
  } catch (err) {
    console.warn("Leave API unavailable for register overlay; using Supabase:", err?.message || err);
  }

  if (!loadedFromApi) {
    const [adminRes, lmsRes] = await Promise.all([
      supabase
        .schema("indus_one")
        .from("admin_leave_requests")
        .select(ADMIN_LEAVE_REQUESTS_REGISTER_SELECT)
        .lte("from_date", toDate)
        .gte("to_date", fromDate),
      supabase
        .schema("indus_one")
        .from("leave_requests")
        .select(LMS_LEAVE_REQUESTS_REGISTER_SELECT)
        .lte("from_date", toDate)
        .gte("to_date", fromDate),
    ]);

    if (adminRes.error && lmsRes.error) {
      if (isAttendanceAuthError(adminRes.error) && isAttendanceAuthError(lmsRes.error)) {
        console.warn(
          "Leave requests unavailable for register overlay (session or access):",
          adminRes.error.message,
          lmsRes.error.message
        );
      } else {
        throw adminRes.error;
      }
    } else {
      if (!adminRes.error) ingestApprovedRequests(adminRes.data);
      if (!lmsRes.error) ingestApprovedRequests(lmsRes.data);
      else if (!adminRes.error) {
        console.warn("LMS leave_requests fetch failed; using admin_leave_requests only:", lmsRes.error.message);
      }
    }
  }

  // Resolve missing employee_code via Employee Master (user_id / master id).
  const missingCodeReqs = [...approvedById.values()].filter((r) => !normalizeAttendanceEmpCode(r.employee_code));
  if (missingCodeReqs.length) {
    const userIds = [...new Set(missingCodeReqs.map((r) => r.user_id).filter(Boolean))];
    const masterIds = [...new Set(missingCodeReqs.map((r) => r.employee_master_id).filter(Boolean))];
    const byUserId = new Map();
    const byMasterId = new Map();
    if (userIds.length) {
      const { data, error } = await supabase
        .from(EMPLOYEE_MASTER_TABLE)
        .select("id, user_id, employee_code")
        .in("user_id", userIds);
      if (!error) {
        for (const row of data || []) {
          if (row.user_id) byUserId.set(row.user_id, row);
        }
      }
    }
    if (masterIds.length) {
      const { data, error } = await supabase
        .from(EMPLOYEE_MASTER_TABLE)
        .select("id, user_id, employee_code")
        .in("id", masterIds);
      if (!error) {
        for (const row of data || []) {
          if (row.id != null) byMasterId.set(row.id, row);
        }
      }
    }
    for (const req of missingCodeReqs) {
      const master =
        (req.employee_master_id != null ? byMasterId.get(req.employee_master_id) : null) ||
        (req.user_id ? byUserId.get(req.user_id) : null);
      const code = normalizeAttendanceEmpCode(master?.employee_code);
      if (!code) continue;
      approvedById.set(req.id, { ...req, employee_code: code });
    }
  }

  // Drop requests we still cannot place on the register.
  for (const [id, req] of [...approvedById.entries()]) {
    if (!normalizeAttendanceEmpCode(req.employee_code)) approvedById.delete(id);
  }

  if (!approvedById.size) return marks;

  // C/O consumes the comp-off ledger only on the days the DB applied (non-reverted)
  // attendance marks. Those rows are authoritative for C/O; never infer sandwich
  // Sundays or reverted days from the request range. Punch days are filled below
  // when punches are supplied (leave-apply historically skipped writing CO there).
  const compOffRequestIds = [...approvedById.values()]
    .filter((req) => isCompOffLeaveTypeCode(req.leave_type_code))
    .map((req) => req.id);
  const compOffIdSet = new Set(compOffRequestIds.map((id) => String(id)));
  let compOffMarksAuthoritative = false;
  /** @type {Set<string>} leave_request_id|ISO — never gap-fill / punch-fill these days */
  const revertedLeaveDayKeys = new Set();
  if (compOffRequestIds.length) {
    const compOffRows = [];
    let compOffFetchFailed = false;
    for (let i = 0; i < compOffRequestIds.length; i += 100) {
      const { data, error } = await supabase
        .schema("indus_one")
        .from("admin_leave_attendance_marks")
        .select("leave_request_id, employee_code, register_date, applied_mark, reverted")
        .in("leave_request_id", compOffRequestIds.slice(i, i + 100));
      if (error) {
        console.warn("C/O attendance marks fetch failed; non-reverted applied marks only (no C/O date-range fill):", error.message);
        compOffFetchFailed = true;
        break;
      }
      compOffRows.push(...(data || []));
    }
    if (!compOffFetchFailed) {
      compOffMarksAuthoritative = true;
      for (const row of compOffRows) {
        const date = normalizeDbDate(row.register_date);
        if (!date) continue;
        const dayKey = leaveRequestDayKey(row.leave_request_id, date);
        if (row.reverted) {
          if (dayKey) revertedLeaveDayKeys.add(dayKey);
          continue;
        }
        if (date < fromDate || date > toDate) continue;
        const req =
          approvedById.get(row.leave_request_id) ||
          approvedById.get(String(row.leave_request_id));
        if (!req) continue;
        const empCode = normalizeAttendanceEmpCode(req.employee_code);
        if (!empCode) continue;
        if (row.employee_code && !codesMatch(empCode, row.employee_code)) continue;
        addLeaveMark(marks, empCode, date, row.applied_mark || "CO");
      }
    }
  }
  // Never date-range gap-fill C/O — only non-reverted leave_attendance_marks (and
  // punch+CO below) may paint CO. Prevents withdrawn days from resurfacing when the
  // leave from→to / applied_day_marks JSON still lists them, or when CO fetch fails.
  const skipCompOffRequest = (req) => isCompOffLeaveTypeCode(req?.leave_type_code);

  // Applied marks are best-effort. Do not send hundreds of leave IDs in one GET
  // `.in(...)` — that URL is too long and Supabase returns 500. Filter by month
  // here; date-range fill below covers any remaining gaps (never for C/O).
  // Include reverted rows so gap-fill can exclude withdrawn days for all leave types.
  const { data: applied, error: appliedErr } = await supabase
    .schema("indus_one")
    .from("admin_leave_attendance_marks")
    .select(
      "leave_request_id, employee_code, register_date, applied_mark, previous_mark, reverted"
    )
    .gte("register_date", fromDate)
    .lte("register_date", toDate);

  if (appliedErr) {
    console.warn("Leave attendance marks fetch failed; using leave date ranges:", appliedErr.message);
  } else {
    const presentKeysForApplied = buildPresentKeysFromPunches(punches || []);
    const appliedWorking = [];
    const deferredWoSandwich = [];
    for (const row of applied || []) {
      const req =
        approvedById.get(row.leave_request_id) ||
        approvedById.get(String(row.leave_request_id));
      if (!req) continue;
      const iso = normalizeDbDate(row.register_date);
      if (row.reverted) {
        const dayKey = leaveRequestDayKey(row.leave_request_id, iso);
        if (dayKey) revertedLeaveDayKeys.add(dayKey);
        continue;
      }
      if (skipCompOffRequest(req) && compOffMarksAuthoritative) continue;
      const empCode = normalizeAttendanceEmpCode(req.employee_code);
      if (!empCode) continue;
      if (row.employee_code && !codesMatch(empCode, row.employee_code)) continue;
      const prevOff = String(row.previous_mark ?? "").trim().toUpperCase();
      const reqFrom = normalizeDbDate(req.from_date);
      const reqTo = normalizeDbDate(req.to_date);
      // Only defer true sandwiched offs (between working-day anchors). Leave on a
      // request endpoint that is a weekoff / 3rd Saturday must still show (e.g. PL
      // Fri + 3rd Sat — Sat is approved leave, not a sandwich fill).
      const wasWoSandwich =
        Boolean(iso) &&
        reqFrom &&
        reqTo &&
        isStrictLeaveSandwichOffDate(iso, reqFrom, reqTo, holidaySet) &&
        (prevOff === "WO" || prevOff === "NH/PH" || prevOff === "NHPH");
      if (wasWoSandwich) deferredWoSandwich.push({ row, req, empCode, iso });
      else appliedWorking.push({ row, req, empCode, iso });
    }
    for (const { row, req, empCode, iso } of appliedWorking) {
      const mark = overlayMarkForLeaveRequestDay(req, iso, row.applied_mark);
      addLeaveMark(marks, empCode, row.register_date, mark);
    }
    const flankBlocksWo = (empCode, iso) => {
      const step = (dir) => {
        const d = new Date(`${iso}T12:00:00`);
        for (let i = 0; i < 21; i += 1) {
          d.setDate(d.getDate() + dir);
          const next = d.toISOString().slice(0, 10);
          if (!isLeaveSandwichableOffDate(next, holidaySet)) return next;
        }
        return null;
      };
      const leftIso = step(-1);
      const rightIso = step(1);
      const leftDay = leftIso ? dayOfMonthFromIsoDate(leftIso) : null;
      const rightDay = rightIso ? dayOfMonthFromIsoDate(rightIso) : null;
      const leftMark = leftDay ? marks[empCode]?.[leftDay] : null;
      const rightMark = rightDay ? marks[empCode]?.[rightDay] : null;
      // Sat CO + Mon P/OD|Leave/OD|OD/Leave|P/Leave: allow sandwich (incl. punch on Mon).
      if (isRegisterCoMark(leftMark) && isCoPairedSandwichCompositeMark(rightMark)) return false;
      if (isRegisterCoMark(rightMark) && isCoPairedSandwichCompositeMark(leftMark)) return false;
      if (registerMarkBlocksWoSandwich(leftMark)) return true;
      if (registerMarkBlocksWoSandwich(rightMark)) return true;
      const norm = normalizeAttendanceEmpCode(empCode);
      if (leftIso && presentKeysForApplied.has(`${norm}|${leftIso}`)) return true;
      if (rightIso && presentKeysForApplied.has(`${norm}|${rightIso}`)) return true;
      return false;
    };
    for (const { row, req, empCode, iso } of deferredWoSandwich) {
      // Skip stale sandwich leave on WO when a flank is half-day / P/PL / punch / P(OD).
      if (flankBlocksWo(empCode, iso)) continue;
      const mark = overlayMarkForLeaveRequestDay(req, iso, row.applied_mark);
      addLeaveMark(marks, empCode, row.register_date, mark);
    }
  }

  // Fill any days still missing from the approved leave date range (partial applied marks,
  // invalid applied_mark, or attendance-marks not yet written after approval).
  // Prefer applied_day_marks / all-LWP allocation — never paint PL solely from leave_type
  // when the request was approved as unpaid.
  // Half-day requests store the base leave type (CL/PL/SL); merge promotes to P/CL when
  // the Admin cell is HD or a machine punch exists that day.
  // Full-day display uses every calendar day in from→to (incl. weekly off / 3rd Saturday).
  // Sandwich enumeration is leave-balance / WO-fill only — not register display.
  // Never gap-fill C/O or any day with a reverted leave_attendance_marks row.
  for (const req of approvedById.values()) {
    if (skipCompOffRequest(req)) continue;
    const empCode = normalizeAttendanceEmpCode(req.employee_code);
    const reqFrom = normalizeDbDate(req.from_date);
    const reqTo = normalizeDbDate(req.to_date);
    if (!empCode || !reqFrom || !reqTo) continue;
    const windowFrom = reqFrom < fromDate ? fromDate : reqFrom;
    const windowTo = reqTo > toDate ? toDate : reqTo;
    for (const iso of enumerateApprovedLeaveRegisterDates(reqFrom, reqTo, {
      monthFrom: windowFrom,
      monthTo: windowTo,
      halfDay: isHalfDayLeaveRequest(req),
      days: req.days,
      holidayDates: holidaySet,
    })) {
      const day = dayOfMonthFromIsoDate(iso);
      if (day && marks[empCode]?.[day]) continue;
      const mark = overlayMarkForLeaveRequestDay(req, iso, null);
      if (!mark) continue;
      if (
        !canGapFillApprovedLeaveOverlayDay(iso, {
          leaveTypeCode: req.leave_type_code,
          proposedMark: mark,
          leaveRequestId: req.id,
          revertedDayKeys: revertedLeaveDayKeys,
        })
      ) {
        continue;
      }
      addLeaveMark(marks, empCode, iso, mark);
    }
  }

  // Leave-apply skips writing CO when a punch exists. Still surface CO on those
  // request days so the register can show CO+P (reverted / withdrawn days stay excluded).
  if (compOffMarksAuthoritative && punches?.length) {
    const presentKeys = buildPresentKeysFromPunches(punches);
    for (const req of approvedById.values()) {
      if (!compOffIdSet.has(String(req?.id))) continue;
      const empCode = normalizeAttendanceEmpCode(req.employee_code);
      const reqFrom = normalizeDbDate(req.from_date);
      const reqTo = normalizeDbDate(req.to_date);
      if (!empCode || !reqFrom || !reqTo) continue;
      const windowFrom = reqFrom < fromDate ? fromDate : reqFrom;
      const windowTo = reqTo > toDate ? toDate : reqTo;
      // When applied_day_marks was trimmed after a partial withdraw, only those dates
      // remain eligible for punch+CO — prevents resurrecting reverted siblings.
      const appliedDates = appliedDayMarkDateSet(req);
      for (const iso of enumerateLeaveDatesWithSandwich(reqFrom, reqTo, {
        halfDay: isHalfDayLeaveRequest(req),
        days: req.days,
        holidayDates: holidaySet,
        blocksWoSandwichAnchor: (iso) => {
          const day = dayOfMonthFromIsoDate(iso);
          const cellMark = day ? marks[empCode]?.[day] : null;
          if (registerMarkBlocksWoSandwich(cellMark)) return true;
          return presentKeys.has(`${normalizeAttendanceEmpCode(empCode)}|${iso}`);
        },
      })) {
        if (iso < windowFrom || iso > windowTo) continue;
        if (
          !canPunchFillCompOffDay(iso, {
            leaveRequestId: req.id,
            revertedDayKeys: revertedLeaveDayKeys,
            appliedDates,
          })
        ) {
          continue;
        }
        const day = dayOfMonthFromIsoDate(iso);
        if (day && marks[empCode]?.[day]) continue;
        const punchKey = `${normalizeAttendanceEmpCode(empCode)}|${iso}`;
        if (!presentKeys.has(punchKey)) continue;
        if (!attendanceTimesFor({ employeeCode: empCode, onDate: iso }).punchOverridesLeave) {
          continue;
        }
        addLeaveMark(marks, empCode, iso, "CO");
      }
    }
  }

  return marks;
}

function buildApprovedLeaveDaySet(approvedLeaveMarks) {
  const byCode = new Map();
  for (const [empCode, days] of Object.entries(approvedLeaveMarks || {})) {
    const code = normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    const daySet = new Set();
    for (const dayKey of Object.keys(days || {})) {
      const day = Number(dayKey);
      if (Number.isFinite(day)) daySet.add(day);
    }
    byCode.set(code, daySet);
  }
  return byCode;
}

function isRegisterHalfDayAttendanceMark(mark) {
  const m = String(mark ?? "").trim();
  return m === "HD" || isRegisterCompositeHalfDayMark(m);
}

/** Leave codes from Indus One / leave ledger (not HD attendance). */
function isIndusOneApprovedLeaveDisplayMark(mark) {
  const m = normalizeRegisterMarkForDb(mark) || String(mark ?? "").trim();
  if (!m) return false;
  if (isRegisterCompositeHalfDayMark(m)) return true;
  if (REGISTER_LWP_COMPOSITE_MARKS.has(m)) return true;
  if (REGISTER_LEAVE_RED_CELL_MARKS.has(m)) return true;
  return false;
}

function buildLeaveSourcedDaySet(registerRows, masterCodeMap = null) {
  const byCode = new Map();
  for (const row of registerRows || []) {
    if (!isLeaveMarkSource(row?.mark_source, row?.leave_request_id)) continue;
    const mark = normalizeRegisterMarkForDb(row.mark);
    if (isRegisterHalfDayAttendanceMark(mark)) continue;
    const code = resolveRegisterGridEmpCode(row.employee_code, masterCodeMap);
    const day = dayOfMonthFromIsoDate(row.register_date);
    if (!code || !day) continue;
    if (!byCode.has(code)) byCode.set(code, new Set());
    byCode.get(code).add(day);
  }
  return byCode;
}

function buildManualSourcedDaySet(registerRows, masterCodeMap = null) {
  const byCode = new Map();
  for (const row of registerRows || []) {
    if (!isManualMarkSource(row?.mark_source)) continue;
    const code = resolveRegisterGridEmpCode(row.employee_code, masterCodeMap);
    const day = dayOfMonthFromIsoDate(row.register_date);
    if (!code || !day) continue;
    if (!byCode.has(code)) byCode.set(code, new Set());
    byCode.get(code).add(day);
  }
  return byCode;
}

/**
 * Stamp saved Admin manual register rows (`mark_source = manual`) as the final cell value.
 * Manual override scope: after leave / WFH / tour overlays, re-assert the stored manual mark
 * so refresh and background sync cannot show a different overlay on that cell.
 * Punch-sourced rows are never rewritten here (they are not manual).
 */
export function applyManualRegisterRowsToMarks(marks, registerRows, masterCodeMap = null) {
  const next = {};
  for (const [code, days] of Object.entries(marks || {})) {
    const gridCode = resolveRegisterGridEmpCode(code, masterCodeMap) || normalizeAttendanceEmpCode(code);
    if (!gridCode) continue;
    if (!next[gridCode]) next[gridCode] = {};
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      if (!Number.isFinite(day)) continue;
      next[gridCode][day] = mark;
    }
  }
  for (const row of registerRows || []) {
    if (!isManualMarkSource(row?.mark_source)) continue;
    const code = resolveRegisterGridEmpCode(row.employee_code, masterCodeMap);
    const day = dayOfMonthFromIsoDate(row.register_date);
    const canonical = normalizeRegisterMarkForDb(row.mark);
    if (!code || !day) continue;
    if (!next[code]) next[code] = {};
    if (canonical) next[code][day] = canonical;
    else delete next[code][day];
  }
  return next;
}

function compositeHalfDayLeaveMark(mark) {
  const m = normalizeRegisterMarkForDb(mark) || String(mark ?? "").trim().toUpperCase();
  if (!m) return null;
  if (isRegisterCompositeHalfDayMark(m)) return m;
  if (m === "CL") return "P/CL";
  if (m === "PL") return "P/PL";
  if (m === "SL") return "P/SL";
  // Punch + LWP leave → P/LWP (0.5). Do not map other leave types here.
  if (m === "LWP") return "P/LWP";
  // Punch / half-day CO → P/CO (0.5), same pattern as other leave composites.
  if (m === "CO") return "P/CO";
  // Birthday / anniversary special leave (requires punch) → P/SPLA | P/SPLB.
  if (m === "SPLA") return "P/SPLA";
  if (m === "SPLB") return "P/SPLB";
  return null;
}

/**
 * Merge approved Indus One leave into register marks for Daily Attendance Register display.
 * Indus One approved leave overlays blank / auto WO / leave-sourced cells.
 * Manual override scope: cells with `mark_source = manual` (Admin edit) are never painted
 * by this overlay — including WO, P(OD), leave types, HD, and other Admin marks.
 * Exception: stored LWP is kept when the overlay would paint PL/CL/SL — otherwise a SQL/DB
 * LWP fix (e.g. NH/PH sandwiched between LWP) is immediately overwritten on refresh because
 * leave gap-fill uses leave_type_code (PL) and admin_leave_attendance_marks may still say PL.
 * Machine punch Present (P) still wins over full-day leave (except approved CO, kept for
 * CO+P display, and LWP → P/LWP at 0.5); approved half-day leave (P/CL, P/PL, P/SL)
 * wins over punch Present / HD when the cell is not manual. Punch sync is unchanged.
 */
export function mergeApprovedLeaveMarksIntoManualMarks(
  manualMarks,
  approvedLeaveMarks,
  { punches = [], monthKey, registerRows = null, masterCodeMap = null } = {}
) {
  const presentKeys = buildPresentKeysFromPunches(punches);
  const approvedByCode = buildApprovedLeaveDaySet(approvedLeaveMarks);
  const leaveSourcedByCode = buildLeaveSourcedDaySet(registerRows, masterCodeMap);
  const manualSourcedByCode = buildManualSourcedDaySet(registerRows, masterCodeMap);

  // Always re-key onto the same grid codes the register UI uses, so leave overlay
  // lands on the same cell as a saved Admin HD (not a parallel alias key).
  const next = {};
  for (const [rawCode, days] of Object.entries(manualMarks || {})) {
    const code =
      resolveRegisterGridEmpCode(rawCode, masterCodeMap) || normalizeAttendanceEmpCode(rawCode);
    if (!code) continue;
    const approvedDays = approvedByCode.get(code) || approvedByCode.get(normalizeAttendanceEmpCode(rawCode));
    const leaveSourcedDays =
      leaveSourcedByCode.get(code) || leaveSourcedByCode.get(normalizeAttendanceEmpCode(rawCode));
    if (!next[code]) next[code] = {};
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      if (!Number.isFinite(day)) continue;
      const leaveSourced = leaveSourcedDays?.has(day);
      // Withdrawn leave half on a tour/WFH composite: drop the stale leave half so
      // tour/WFH portion overlay can recompose (P(OD)/CL → tour alone, WFH/CL → WFH alone).
      // Do this even when registerRows are loaded — DB may lag until recompose finishes.
      if (!approvedDays?.has(day)) {
        if (canonicalTourLeaveCompositeMark(mark) || canonicalWfhLeaveCompositeMark(mark)) {
          continue;
        }
      }
      const unapprovedLeave =
        !isRegisterHalfDayAttendanceMark(mark) &&
        (leaveSourced || (isRegisterLeaveMark(mark) && !approvedDays?.has(day)));
      // Drop unapproved leave when overlay marks are the only source (no register rows).
      // Also drop leave-sourced C/O that is no longer in approvedLeaveMarks even when
      // register rows are loaded — reverted/withdrawn CO must not linger on refresh.
      if (unapprovedLeave && !approvedDays?.has(day)) {
        if (!registerRows?.length) continue;
        if (leaveSourced && isRegisterCoLeaveOverlayMark(mark)) continue;
      }
      next[code][day] = mark;
    }
  }

  for (const [empCode, days] of Object.entries(approvedLeaveMarks || {})) {
    const code =
      resolveRegisterGridEmpCode(empCode, masterCodeMap) || normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    if (!next[code]) next[code] = {};
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      let canonical = normalizeRegisterMarkForDb(mark);
      if (!Number.isFinite(day) || !canonical) continue;
      // Admin manual override: never replace the stored mark with leave overlay.
      if (manualSourcedByCode.get(code)?.has(day)) continue;
      const iso = monthKey ? registerDateFromDay(monthKey, day) : null;
      const existing = next[code][day];
      const punchKey = iso ? `${normalizeAttendanceEmpCode(code)}|${iso}` : null;
      const hasPunch =
        Boolean(punchKey && presentKeys.has(punchKey)) &&
        attendanceTimesFor({ employeeCode: code, onDate: iso }).punchOverridesLeave;
      const existingIsHd = existing === "HD";

      // Stale leave-ledger composites (P/CL, P(OD)/CL, WFH/CL) after tour/punch/WFH
      // withdraw: keep the leave type only. Tour/WFH overlays recompose when active;
      // punch path below rebuilds P/{TYPE} when a biometric half exists.
      if (!hasPunch) {
        const staleTourLeave = canonicalTourLeaveCompositeMark(canonical);
        const staleWfhLeave = canonicalWfhLeaveCompositeMark(canonical);
        const stalePresentLeave = canonicalRegisterCompositeMark(canonical);
        if (staleTourLeave) canonical = staleTourLeave.slice(6);
        else if (staleWfhLeave) canonical = staleWfhLeave.slice(4);
        else if (stalePresentLeave) canonical = stalePresentLeave.slice(2);
      }

      // C/O is for working days only (same rule as validateCoMark). Never paint CO /
      // P/CO (or punch half P/CO) over a saved weekoff or holiday — that caused
      // emp 9694 Dec-6 WO to snap back to CO after refresh when a stale leave
      // attendance mark still said CO. PL/CL/SL sandwich onto WO / NH·PH is unchanged.
      if (
        isRegisterCoLeaveOverlayMark(canonical) &&
        (existing === "WO" || isRegisterNhphMark(existing))
      ) {
        continue;
      }

      // Punch / Admin HD + leave type → P/{TYPE} (including when cell already shows Present).
      const halfComposite = compositeHalfDayLeaveMark(canonical);
      if (halfComposite && (existingIsHd || hasPunch)) {
        canonical = halfComposite;
      }

      // Full-day leave: biometric punch Present still wins — except half-day composites
      // (P/PL|P/CL|P/SL|P/CO|P/LWP|P/SPLA|P/SPLB), which win over punch Present / HD.
      if (hasPunch) {
        if (isRegisterCompositeHalfDayMark(canonical)) {
          next[code][day] = canonical;
          continue;
        }
        continue;
      }

      // Stored LWP (register / partial-LWP / sandwich repair) must not be painted
      // back to PL/CL/SL by leave_type gap-fill or stale applied_mark rows.
      if (isRegisterLwpDisplayMark(existing) && isPaidLeaveOverlayMark(canonical)) {
        continue;
      }

      // Auto WO / blank / leave-sourced cells remain overridable by approved leave
      // (including legitimate sandwich leave on week-off). Manual cells were skipped above.
      next[code][day] = canonical;
    }
  }

  return next;
}

/**
 * Approved WFH ledger portions for the month (Indus One source of truth).
 * Half-day WFH alone may have no register row until punch/leave recomposes.
 * Shape: { [empCode]: { [dayNumber]: { portion, wfh_request_id, applied_mark } } }
 */
export async function fetchApprovedWfhMarksForMonth(supabase, fromDate, toDate) {
  const marks = {};
  if (!fromDate || !toDate || !supabase) return marks;

  const ingestRows = (rows) => {
    for (const row of rows || []) {
      const code = normalizeAttendanceEmpCode(row.employee_code);
      const date = normalizeDbDate(row.register_date);
      if (!code || !date) continue;
      const day = dayOfMonthFromIsoDate(date);
      if (!day) continue;
      const portion = Number(row.portion);
      if (!Number.isFinite(portion) || portion <= 0) continue;
      if (!marks[code]) marks[code] = {};
      // Prefer first row (RPC orders by created_at DESC).
      if (marks[code][day]) continue;
      marks[code][day] = {
        portion: portion >= 1 ? 1 : 0.5,
        wfh_request_id: row.wfh_request_id ?? null,
        applied_mark: String(row.applied_mark || "").trim() || "WFH",
      };
    }
  };

  try {
    const { data, error } = await supabase.rpc("fetch_approved_wfh_marks_for_register", {
      p_from: fromDate,
      p_to: toDate,
    });
    if (error) throw error;
    ingestRows(data);
    return marks;
  } catch (err) {
    console.warn(
      "Approved WFH marks RPC unavailable for register overlay:",
      err?.message || err
    );
  }

  try {
    const { fetchApiWithAuth } = await import("./apiBase");
    const rangeQuery = `from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`;
    const result = await fetchApiWithAuth(`/api/admin/wfh-attendance-marks?${rangeQuery}`);
    if (result.ok && Array.isArray(result.data?.rows)) {
      ingestRows(result.data.rows);
    }
  } catch (err) {
    console.warn("WFH marks API unavailable for register overlay:", err?.message || err);
  }

  return marks;
}

function leaveTypeForWfhCompose(mark) {
  const wfhLeave = canonicalWfhLeaveCompositeMark(mark);
  if (wfhLeave) return wfhLeave.slice(4);
  const half = halfDayLeaveTypeFromCompositeMark(mark);
  if (half && half !== "WFH") return half;
  const raw = String(mark ?? "").trim().toUpperCase();
  if (["SL", "CL", "PL", "LWP", "CO", "SPLA", "SPLB"].includes(raw)) return raw;
  return null;
}

/**
 * Overlay approved WFH portions onto register/grid marks.
 * - Full-day portion → `WFH` when cell is blank / punch-derived.
 * - Half + punch → `P/WFH`
 * - Half + half leave → `WFH/{TYPE}`
 * - Half alone (no punch/leave) → display-only `WFH½` (ledger-only in DB).
 * Never overwrites manual HR marks or already-composed WFH cells.
 */
export function mergeApprovedWfhMarksIntoManualMarks(
  manualMarks,
  approvedWfhMarks,
  { punches = [], monthKey, registerRows = null, masterCodeMap = null } = {}
) {
  const next = {};
  for (const [rawCode, days] of Object.entries(manualMarks || {})) {
    const code =
      resolveRegisterGridEmpCode(rawCode, masterCodeMap) || normalizeAttendanceEmpCode(rawCode);
    if (!code) continue;
    if (!next[code]) next[code] = {};
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      if (!Number.isFinite(day)) continue;
      next[code][day] = mark;
    }
  }

  if (!approvedWfhMarks || !Object.keys(approvedWfhMarks).length) return next;

  const presentKeys = buildPresentKeysFromPunches(punches);
  const sourcesByCode = {};
  for (const row of registerRows || []) {
    const code =
      resolveRegisterGridEmpCode(row.employee_code, masterCodeMap) ||
      normalizeAttendanceEmpCode(row.employee_code);
    const day = dayOfMonthFromIsoDate(row.register_date);
    if (!code || !day) continue;
    if (!sourcesByCode[code]) sourcesByCode[code] = {};
    sourcesByCode[code][day] = {
      mark_source: row.mark_source ?? null,
      wfh_request_id: row.wfh_request_id ?? null,
      leave_request_id: row.leave_request_id ?? null,
      tour_request_id: row.tour_request_id ?? null,
    };
  }

  for (const [empCode, days] of Object.entries(approvedWfhMarks || {})) {
    const code =
      resolveRegisterGridEmpCode(empCode, masterCodeMap) || normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    if (!next[code]) next[code] = {};
    for (const [dayKey, info] of Object.entries(days || {})) {
      const day = Number(dayKey);
      if (!Number.isFinite(day) || !info) continue;
      const portion = Number(info.portion) >= 1 ? 1 : 0.5;
      const existing = String(next[code][day] ?? "").trim();
      const existingUpper = existing.toUpperCase().replace(/\s+/g, "");
      const meta = sourcesByCode[code]?.[day];
      const iso = monthKey ? registerDateFromDay(monthKey, day) : null;
      const punchKey = iso ? `${normalizeAttendanceEmpCode(code)}|${iso}` : null;
      const hasPunch =
        Boolean(punchKey && presentKeys.has(punchKey)) ||
        existing === "P" ||
        existing === "HD" ||
        existingUpper === "P/WFH" ||
        existingUpper === "WFH/P";

      if (isManualMarkSource(meta?.mark_source)) continue;
      // Full-day tour ownership wins exclusively. Half-day tour may co-own with
      // half WFH (P(OD)/WFH) — do not skip the WFH ledger paint in that case.
      if (portion >= 1 && isTourMarkSource(meta?.mark_source, meta?.tour_request_id)) continue;
      if (
        isTourMarkSource(meta?.mark_source, meta?.tour_request_id) &&
        (existing === "T" || existing === "P(OD)" || isRegisterTourCompositeMark(existing))
      ) {
        continue;
      }

      // Already composed / full WFH on register — keep (count once).
      if (existingUpper === "WFH" && portion >= 1) continue;
      if (existingUpper === "P/WFH" || existingUpper === "WFH/P") continue;
      if (canonicalWfhLeaveCompositeMark(existing)) continue;
      if (canonicalTourWfhCompositeMark(existing)) continue;
      if (isRegisterHalfWfhAloneMark(existing) && portion < 1) continue;

      if (portion >= 1) {
        if (!existing || existing === "P" || existing === "HD") {
          next[code][day] = "WFH";
        }
        continue;
      }

      const leaveType = leaveTypeForWfhCompose(existing);
      if (leaveType) {
        next[code][day] = `WFH/${leaveType}`;
        continue;
      }
      if (hasPunch) {
        next[code][day] = "P/WFH";
        continue;
      }
      if (
        !existing ||
        existing === "A" ||
        isRegisterHalfTourAloneMark(existing) ||
        (isTourMarkSource(meta?.mark_source, meta?.tour_request_id) && !existing)
      ) {
        // Half tour alone / blank tour-owned cell: leave WFH½ so tour overlay can
        // compose P(OD)/WFH without inventing a full-day mark.
        next[code][day] = REGISTER_MARK_HALF_WFH_ALONE;
      }
    }
  }

  return next;
}

function leaveTypeForTourCompose(mark) {
  const tourLeave = canonicalTourLeaveCompositeMark(mark);
  if (tourLeave) return tourLeave.slice(6);
  const half = halfDayLeaveTypeFromCompositeMark(mark);
  if (half && half !== "WFH") return half;
  const raw = String(mark ?? "").trim().toUpperCase();
  if (["SL", "CL", "PL", "LWP", "CO", "SPLA", "SPLB"].includes(raw)) return raw;
  return null;
}

/**
 * Overlay approved tour portions onto register/grid marks (Indus One parity).
 * - Full-day portion → `T` when cell is blank / convertible.
 * - Half + punch → `P/P(OD)`
 * - Half + half leave → `P(OD)/{TYPE}`
 * - Half + half WFH → `P(OD)/WFH`
 * - Half alone (no punch/leave/WFH) → display-only `T½` (ledger-only in DB).
 * Never overwrites manual HR marks or already-composed tour cells.
 */
export function mergeApprovedTourPortionsIntoManualMarks(
  manualMarks,
  approvedTourPortions,
  { punches = [], monthKey, registerRows = null, masterCodeMap = null } = {}
) {
  const next = {};
  for (const [rawCode, days] of Object.entries(manualMarks || {})) {
    const code =
      resolveRegisterGridEmpCode(rawCode, masterCodeMap) || normalizeAttendanceEmpCode(rawCode);
    if (!code) continue;
    if (!next[code]) next[code] = {};
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      if (!Number.isFinite(day)) continue;
      next[code][day] = mark;
    }
  }

  if (!approvedTourPortions || !Object.keys(approvedTourPortions).length) return next;

  const presentKeys = buildPresentKeysFromPunches(punches);
  const sourcesByCode = {};
  for (const row of registerRows || []) {
    const code =
      resolveRegisterGridEmpCode(row.employee_code, masterCodeMap) ||
      normalizeAttendanceEmpCode(row.employee_code);
    const day = dayOfMonthFromIsoDate(row.register_date);
    if (!code || !day) continue;
    if (!sourcesByCode[code]) sourcesByCode[code] = {};
    sourcesByCode[code][day] = {
      mark_source: row.mark_source ?? null,
      tour_request_id: row.tour_request_id ?? null,
      leave_request_id: row.leave_request_id ?? null,
      wfh_request_id: row.wfh_request_id ?? null,
      mark: row.mark ?? null,
    };
  }

  for (const [empCode, days] of Object.entries(approvedTourPortions || {})) {
    const code =
      resolveRegisterGridEmpCode(empCode, masterCodeMap) || normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    if (!next[code]) next[code] = {};
    for (const [dayKey, info] of Object.entries(days || {})) {
      const day = Number(dayKey);
      if (!Number.isFinite(day) || !info) continue;
      const portion = Number(info.portion) >= 1 ? 1 : 0.5;
      const existing = String(next[code][day] ?? "").trim();
      const existingUpper = existing.toUpperCase().replace(/\s+/g, "");
      const meta = sourcesByCode[code]?.[day];
      const iso = monthKey ? registerDateFromDay(monthKey, day) : null;
      const punchKey = iso ? `${normalizeAttendanceEmpCode(code)}|${iso}` : null;
      const hasPunch =
        Boolean(punchKey && presentKeys.has(punchKey)) ||
        existing === "P" ||
        existing === "HD" ||
        existingUpper === "P/P(OD)" ||
        existingUpper === "P(OD)/P";

      if (isManualMarkSource(meta?.mark_source)) continue;

      // Already composed tour / full T / P(OD) — keep.
      if ((existing === "T" || existing === "P(OD)") && portion >= 1) continue;
      if (isRegisterTourCompositeMark(existing) || isRegisterPodPunchCombinedMark(existing)) continue;
      if (isRegisterHalfTourAloneMark(existing) && portion < 1) continue;

      if (portion >= 1) {
        if (!existing || existing === "P" || existing === "HD") {
          next[code][day] = "T";
        }
        continue;
      }

      const leaveType = leaveTypeForTourCompose(existing);
      if (leaveType) {
        // Half tour + leave type (CL) or stale P/CL → always P(OD)/{TYPE}.
        next[code][day] = `P(OD)/${leaveType}`;
        continue;
      }
      if (
        existing === "WFH" ||
        isRegisterHalfWfhAloneMark(existing) ||
        existingUpper === "P/WFH" ||
        existingUpper === "WFH/P" ||
        canonicalWfhLeaveCompositeMark(existing)
      ) {
        // Half tour + half WFH wins over plain WFH / P/WFH when both ledgers active.
        if (canonicalWfhLeaveCompositeMark(existing)) {
          // Prefer leave half already on cell; tour+leave takes precedence only when no leave type.
          continue;
        }
        next[code][day] = "P(OD)/WFH";
        continue;
      }
      if (hasPunch) {
        next[code][day] = "P/P(OD)";
        continue;
      }
      if (!existing || existing === "A") {
        next[code][day] = REGISTER_MARK_HALF_TOUR_ALONE;
      }
    }
  }

  return next;
}

/**
 * Approved tour ledger portions for the month (Indus One source of truth).
 * Shape: { [empCode]: { [dayNumber]: { portion, tour_request_id, applied_mark } } }
 */
export async function fetchApprovedTourPortionsForMonth(supabase, fromDate, toDate) {
  const marks = {};
  if (!fromDate || !toDate || !supabase) return marks;

  const ingestRows = (rows) => {
    for (const row of rows || []) {
      const code = normalizeAttendanceEmpCode(row.employee_code);
      const date = normalizeDbDate(row.register_date);
      const day = dayOfMonthFromIsoDate(date);
      if (!code || !day) continue;
      const portion = Number(row.portion);
      if (!Number.isFinite(portion) || portion <= 0) continue;
      if (!marks[code]) marks[code] = {};
      // First row wins (RPC ordered by created_at DESC).
      if (marks[code][day]) continue;
      marks[code][day] = {
        portion: portion >= 1 ? 1 : 0.5,
        tour_request_id: row.tour_request_id ?? null,
        applied_mark: String(row.applied_mark || "").trim() || "P(OD)",
      };
    }
  };

  try {
    const { data, error } = await supabase.rpc("fetch_approved_tour_portions_for_register", {
      p_from: fromDate,
      p_to: toDate,
    });
    if (!error) {
      ingestRows(data);
      return marks;
    }
    console.warn(
      "Approved tour portions RPC unavailable for register overlay:",
      error?.message || error
    );
  } catch (err) {
    console.warn("Approved tour portions RPC failed:", err?.message || err);
  }

  // Direct ledger read fallback (when RPC not deployed yet).
  try {
    const { data, error } = await supabase
      .schema("indus_one")
      .from("admin_tour_attendance_marks")
      .select("employee_code, register_date, portion, tour_request_id, applied_mark, reverted")
      .gte("register_date", fromDate)
      .lte("register_date", toDate)
      .eq("reverted", false);
    if (!error) ingestRows(data);
  } catch (err) {
    console.warn("Tour portion ledger fallback failed:", err?.message || err);
  }

  return marks;
}

/** Leave overlay then WFH portion overlay (ERP Daily Register parity with Indus One ledgers). */
export function mergeApprovedLeaveAndWfhIntoManualMarks(
  manualMarks,
  approvedLeaveMarks,
  approvedWfhMarks,
  options = {}
) {
  const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
    manualMarks,
    approvedLeaveMarks,
    options
  );
  return mergeApprovedWfhMarksIntoManualMarks(afterLeave, approvedWfhMarks, options);
}

/** Tour cell comment from approved tour request (location + reason). */
export function tourLocationFromRow(row) {
  return String(
    row?.location ?? row?.destination ?? row?.place ?? row?.tour_location ?? ""
  ).trim();
}

export function tourReasonFromRow(row) {
  return String(row?.reason ?? row?.purpose ?? row?.remarks ?? "").trim();
}

export function formatTourRegisterRemark(location, reason) {
  const loc = String(location ?? "").trim();
  const reas = String(reason ?? "").trim();
  if (loc && reas) return `${loc} — ${reas}`;
  return loc || reas || "";
}

export function formatTourRegisterRemarkFromRow(row) {
  return formatTourRegisterRemark(tourLocationFromRow(row), tourReasonFromRow(row));
}

function tourMetaFromRequestRow(row, tourRequestId = null) {
  return {
    tour_request_id: tourRequestId ?? row?.id ?? null,
    location: tourLocationFromRow(row),
    reason: tourReasonFromRow(row),
  };
}

function addTourMark(marks, remarks, employeeCode, registerDate, remark) {
  const code = normalizeAttendanceEmpCode(employeeCode);
  const day = dayOfMonthFromIsoDate(registerDate);
  if (!code || !day) return;
  // Tours always display as T (LMS may store applied_mark as P(OD) in admin_tour_attendance_marks).
  if (!marks[code]) marks[code] = {};
  marks[code][day] = "T";
  const text = String(remark ?? "").trim();
  if (text) {
    if (!remarks[code]) remarks[code] = {};
    remarks[code][day] = text;
  }
}

const TOUR_TABLE_SCHEMAS = ["indus_one", "public"];

const ADMIN_TOUR_REQUEST_RANGE_SELECTS = [
  "id, employee_code, from_date, to_date, status",
  "id, employee_code, from_date, to_date, destination, purpose, remarks, status",
  "id, employee_code, from_date, to_date, location, reason, remarks, status",
  "id, employee_code, emp_code, from_date, to_date, location, reason, remarks, status",
];

const LMS_TOUR_REQUEST_RANGE_SELECTS = [
  "id, employee_code, from_date, to_date, status",
  "id, employee_code, from_date, to_date, destination, purpose, remarks, status",
  "id, employee_code, from_date, to_date, location, reason, destination, purpose, remarks, status",
  "id, employee_code, emp_code, from_date, to_date, destination, purpose, remarks, status",
];

const ADMIN_TOUR_META_SELECTS = [
  "id",
  "id, destination, purpose, remarks",
  "id, location, reason, remarks",
  "id, location, reason, destination, purpose, remarks",
];

const LMS_TOUR_META_SELECTS = [
  "id",
  "id, destination, purpose, remarks",
  "id, location, reason, destination, purpose, remarks",
  "id, location, reason, destination, purpose, place, tour_location, remarks",
];

function isStatementTimeoutError(error) {
  if (!error) return false;
  const msg = String(error.message || "").toLowerCase();
  return msg.includes("statement timeout") || msg.includes("canceling statement");
}

function isRetryableTourQueryError(error) {
  if (!error) return false;
  // Never retry timeouts — each attempt burns ~8s and floods the Network tab.
  if (isStatementTimeoutError(error)) return false;
  const msg = String(error.message || "").toLowerCase();
  const code = String(error.code || "");
  if (code === "PGRST204" || code === "42703" || code === "PGRST202" || code === "PGRST106") return true;
  if (msg.includes("does not exist")) return true;
  if (msg.includes("could not find")) return true;
  if (msg.includes("schema cache")) return true;
  if (msg.includes("invalid schema")) return true;
  return false;
}

async function queryTourTableWithFallback(supabase, table, selectVariants, applyFilters) {
  for (const select of selectVariants) {
    for (const schema of TOUR_TABLE_SCHEMAS) {
      let query = supabase.schema(schema).from(table).select(select);
      query = applyFilters(query);
      const result = await query;
      if (!result.error) return result.data || [];
      if (!isRetryableTourQueryError(result.error)) return [];
    }
  }
  return [];
}

async function fetchTourRequestMetaByIds(supabase, ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  const map = {};
  if (!unique.length) return map;

  const adminRows = await queryTourTableWithFallback(
    supabase,
    INDUS_ONE_TOUR_TABLES.adminRequests,
    ADMIN_TOUR_META_SELECTS,
    (q) => q.in("id", unique)
  );
  for (const row of adminRows) {
    if (row?.id) map[row.id] = row;
  }

  const missing = unique.filter((id) => !map[id]);
  if (missing.length) {
    const lmsRows = await queryTourTableWithFallback(
      supabase,
      INDUS_ONE_TOUR_TABLES.lmsRequests,
      LMS_TOUR_META_SELECTS,
      (q) => q.in("id", missing)
    );
    for (const row of lmsRows) {
      if (row?.id) map[row.id] = row;
    }
  }
  return map;
}

function isApprovedTourStatus(status) {
  return String(status ?? "").trim().toLowerCase() === "approved";
}

function tourRequestEmployeeCode(row) {
  return normalizeAttendanceEmpCode(row?.employee_code || row?.emp_code || "");
}

function mergeTourMarksIntoAccumulator(targetMarks, targetRemarks, sourceMarks, sourceRemarks) {
  for (const [empCode, days] of Object.entries(sourceMarks || {})) {
    const code = normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    if (!targetMarks[code]) targetMarks[code] = {};
    Object.assign(targetMarks[code], days || {});
    const remarkDays = sourceRemarks?.[code] || sourceRemarks?.[empCode];
    if (remarkDays) {
      if (!targetRemarks[code]) targetRemarks[code] = {};
      Object.assign(targetRemarks[code], remarkDays);
    }
  }
}

async function fetchApprovedTourRequestsForRange(supabase, fromDate, toDate) {
  const byId = new Map();
  const tableSelects = {
    [INDUS_ONE_TOUR_TABLES.adminRequests]: ADMIN_TOUR_REQUEST_RANGE_SELECTS,
    [INDUS_ONE_TOUR_TABLES.lmsRequests]: LMS_TOUR_REQUEST_RANGE_SELECTS,
  };

  const entries = Object.entries(tableSelects);
  const tableResults = await Promise.all(
    entries.map(([table, selects]) =>
      queryTourTableWithFallback(supabase, table, selects, (q) =>
        q.lte("from_date", toDate).gte("to_date", fromDate)
      )
    )
  );

  for (let i = 0; i < entries.length; i += 1) {
    for (const row of tableResults[i] || []) {
      if (!row?.id || !isApprovedTourStatus(row.status)) continue;
      const employee_code = tourRequestEmployeeCode(row);
      if (!byId.has(row.id)) {
        byId.set(row.id, { ...row, employee_code: employee_code || row.employee_code || row.emp_code });
      }
    }
  }
  return [...byId.values()];
}

async function fetchTourAttendanceMarksForRange(supabase, fromDate, toDate) {
  for (const schema of TOUR_TABLE_SCHEMAS) {
    const { data, error } = await supabase
      .schema(schema)
      .from(INDUS_ONE_TOUR_TABLES.attendanceMarks)
      .select("employee_code, register_date, tour_request_id, reverted")
      .eq("reverted", false)
      .gte("register_date", fromDate)
      .lte("register_date", toDate);
    if (!error) return data || [];
    if (!isRetryableTourQueryError(error)) return [];
  }
  return [];
}

function expandApprovedTourRequestsToMarks(requests, fromDate, toDate) {
  const marks = {};
  const remarks = {};
  for (const req of requests || []) {
    if (!isApprovedTourStatus(req.status)) continue;
    const empCode = tourRequestEmployeeCode(req);
    if (!empCode) continue;
    const remark = formatTourRegisterRemarkFromRow(req);
    const reqFrom = normalizeDbDate(req.from_date);
    const reqTo = normalizeDbDate(req.to_date);
    if (!reqFrom || !reqTo) continue;
    const windowFrom = reqFrom < fromDate ? fromDate : reqFrom;
    const windowTo = reqTo > toDate ? toDate : reqTo;
    for (const iso of enumerateDates(windowFrom, windowTo)) {
      addTourMark(marks, remarks, empCode, iso, remark);
    }
  }
  return { marks, remarks };
}

async function buildApprovedTourMarksFromSources(supabase, fromDate, toDate) {
  const marks = {};
  const remarks = {};

  const [approved, applied] = await Promise.all([
    fetchApprovedTourRequestsForRange(supabase, fromDate, toDate),
    fetchTourAttendanceMarksForRange(supabase, fromDate, toDate),
  ]);

  const fromRequests = expandApprovedTourRequestsToMarks(approved, fromDate, toDate);
  mergeTourMarksIntoAccumulator(marks, remarks, fromRequests.marks, fromRequests.remarks);

  if (applied.length) {
    const meta = await fetchTourRequestMetaByIds(
      supabase,
      applied.map((row) => row.tour_request_id)
    );
    for (const row of applied) {
      const tour = meta[row.tour_request_id];
      const remark = formatTourRegisterRemarkFromRow(tour);
      addTourMark(marks, remarks, row.employee_code, row.register_date, remark);
    }
  }

  return { marks, remarks };
}

async function buildApprovedTourMetaForRange(supabase, fromDate, toDate) {
  const byEmpDate = {};
  const addMeta = (rawCode, registerDate, meta) => {
    const code = normalizeAttendanceEmpCode(rawCode);
    const date = normalizeDbDate(registerDate);
    if (!code || !date) return;
    if (!byEmpDate[code]) byEmpDate[code] = {};
    byEmpDate[code][date] = meta;
  };

  const approved = await fetchApprovedTourRequestsForRange(supabase, fromDate, toDate);
  for (const req of approved) {
    const code = tourRequestEmployeeCode(req);
    if (!code) continue;
    const reqFrom = normalizeDbDate(req.from_date);
    const reqTo = normalizeDbDate(req.to_date);
    if (!reqFrom || !reqTo) continue;
    const windowFrom = reqFrom < fromDate ? fromDate : reqFrom;
    const windowTo = reqTo > toDate ? toDate : reqTo;
    for (const iso of enumerateDates(windowFrom, windowTo)) {
      addMeta(code, iso, tourMetaFromRequestRow(req));
    }
  }

  const applied = await fetchTourAttendanceMarksForRange(supabase, fromDate, toDate);
  if (applied.length) {
    const meta = await fetchTourRequestMetaByIds(
      supabase,
      applied.map((row) => row.tour_request_id)
    );
    for (const row of applied) {
      const tour = meta[row.tour_request_id];
      addMeta(row.employee_code, row.register_date, tourMetaFromRequestRow(tour, row.tour_request_id));
    }
  }

  return { byEmpDate };
}

function isTourRegisterRpcMissing(error) {
  if (!error) return false;
  const code = String(error.code || "");
  const msg = String(error.message || "").toLowerCase();
  return (
    code === "PGRST202" ||
    code === "42883" ||
    msg.includes("could not find the function") ||
    msg.includes("function public.fetch_approved_tour_marks_for_register") ||
    msg.includes("does not exist")
  );
}

/**
 * Daily Register tour source: SECURITY DEFINER RPC (bypasses slow RLS on tour tables).
 * Same rows the register has used since fetch_approved_tour_marks_for_register landed.
 * @returns {{ rows: Array|null, missing: boolean }}
 *   rows=null + missing=false → RPC failed (do not hammer direct table scans)
 *   rows=null + missing=true → RPC not deployed; caller may use table fallback
 */
async function loadTourRegisterRpcRows(supabase, fromDate, toDate) {
  try {
    const { data, error } = await supabase.rpc("fetch_approved_tour_marks_for_register", {
      p_from_date: fromDate,
      p_to_date: toDate,
    });
    if (!error) return { rows: data || [], missing: false };
    if (isTourRegisterRpcMissing(error)) return { rows: null, missing: true };
    console.warn("Tour register RPC failed:", error.message);
    return { rows: null, missing: false };
  } catch (err) {
    if (isTourRegisterRpcMissing(err)) return { rows: null, missing: true };
    console.warn("Tour register RPC failed:", err?.message || err);
    return { rows: null, missing: false };
  }
}

function tourMarksFromRegisterRpcRows(rows) {
  const marks = {};
  const remarks = {};
  for (const row of rows || []) {
    const remark = formatTourRegisterRemark(row.location, row.reason);
    addTourMark(marks, remarks, row.employee_code, row.register_date, remark);
  }
  return { marks, remarks };
}

function tourMetaFromRegisterRpcRows(rows) {
  const byEmpDate = {};
  for (const row of rows || []) {
    const code = normalizeAttendanceEmpCode(row.employee_code);
    const date = normalizeDbDate(row.register_date);
    if (!code || !date) continue;
    if (!byEmpDate[code]) byEmpDate[code] = {};
    byEmpDate[code][date] = {
      location: String(row.location || "").trim(),
      reason: String(row.reason || "").trim(),
      tour_request_id: row.tour_request_id ?? null,
    };
  }
  return { byEmpDate };
}

/**
 * Approved tours for the daily register (read-only).
 * Prefers SECURITY DEFINER RPC; same overlay marks/remarks. Direct table reads only
 * if the RPC is not deployed (avoids admin_tour_requests statement-timeout 500s).
 */
export async function fetchApprovedTourMarksForMonth(supabase, fromDate, toDate) {
  if (!fromDate || !toDate) return { marks: {}, remarks: {} };

  const rpc = await loadTourRegisterRpcRows(supabase, fromDate, toDate);
  if (rpc.rows) return tourMarksFromRegisterRpcRows(rpc.rows);
  if (!rpc.missing) return { marks: {}, remarks: {} };

  try {
    return await buildApprovedTourMarksFromSources(supabase, fromDate, toDate);
  } catch (err) {
    console.warn("fetchApprovedTourMarksForMonth failed:", err);
    return { marks: {}, remarks: {} };
  }
}

/**
 * Re-apply approved tours to register state (realtime refresh).
 */
export async function refreshApprovedToursOnRegister(supabase, monthMeta, options = {}) {
  const {
    punches = [],
    approvedLeaveMarks = {},
    approvedWfhMarks: approvedWfhMarksOption = null,
    masterCodeMap = null,
    existingRegisterRows = null,
  } = options;
  if (!monthMeta?.fromDate || !monthMeta?.toDate) {
    return { marks: {}, remarks: {} };
  }

  const [tourData, tourPortions] = await Promise.all([
    fetchApprovedTourMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate),
    fetchApprovedTourPortionsForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch(
      () => ({})
    ),
  ]);

  await syncApprovedToursToRegister(supabase, monthMeta.fromDate, monthMeta.toDate, {
    masterCodeMap,
    existingRegisterRows,
    tourPortions,
  });

  const registerRows = await fetchRegisterMarkRowsInRange(supabase, {
    fromDate: monthMeta.fromDate,
    toDate: monthMeta.toDate,
  });

  const registerData = buildRegisterMonthViewFromPrefetched(monthMeta, registerRows, masterCodeMap);
  const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
    registerData?.marks || {},
    approvedLeaveMarks,
    {
      punches,
      monthKey: monthMeta.monthKey,
      registerRows,
      masterCodeMap,
    }
  );
  const approvedWfhMarks =
    approvedWfhMarksOption ??
    (await fetchApprovedWfhMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch(
      () => ({})
    ));
  const afterWfh = mergeApprovedWfhMarksIntoManualMarks(afterLeave, approvedWfhMarks, {
    punches,
    monthKey: monthMeta.monthKey,
    registerRows,
    masterCodeMap,
  });
  const merged = finalizeRegisterMarksAndRemarks({
    marks: afterWfh,
    remarks: registerData?.remarks || {},
    tourData,
    registerRows,
    masterCodeMap,
    punches,
    monthKey: monthMeta.monthKey,
    tourPortions,
  });
  return { ...merged, registerRows };
}


/**
 * Merge approved full-day tour T marks + comments into register view.
 * Half-day tour portions are handled by mergeApprovedTourPortionsIntoManualMarks.
 * Manual marks win. Leave overlay wins over tour.
 */
export function mergeApprovedTourIntoRegisterView(
  manualMarks,
  manualRemarks,
  tourData,
  {
    punches: _punches = [],
    monthKey: _monthKey = null,
    registerRows = null,
    masterCodeMap = null,
    tourPortions = null,
  } = {}
) {
  const tourMarks = tourData?.marks || {};
  const tourRemarks = tourData?.remarks || {};
  const manualSourcedByCode = buildManualSourcedDaySet(registerRows, masterCodeMap);
  const nextMarks = {};
  for (const [code, days] of Object.entries(manualMarks || {})) {
    nextMarks[code] = { ...(days || {}) };
  }
  const nextRemarks = { ...(manualRemarks || {}) };

  for (const [empCode, days] of Object.entries(tourMarks)) {
    const code =
      resolveRegisterGridEmpCode(empCode, masterCodeMap) || normalizeAttendanceEmpCode(empCode);
    if (!code) continue;
    if (!nextMarks[code]) nextMarks[code] = {};
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      const canonical = normalizeRegisterMarkForDb(mark);
      if (!Number.isFinite(day) || canonical !== "T") continue;
      // Half-day ledger portion owns the cell via portion overlay — do not paint full T.
      const portionInfo =
        tourPortions?.[code]?.[day] ||
        tourPortions?.[normalizeAttendanceEmpCode(empCode)]?.[day] ||
        tourPortions?.[empCode]?.[day];
      if (portionInfo && Number(portionInfo.portion) > 0 && Number(portionInfo.portion) < 1) {
        continue;
      }
      if (manualSourcedByCode.get(code)?.has(day)) continue;
      const existing = nextMarks[code][day];
      // Keep Indus One leave overlay over tour T.
      if (isIndusOneApprovedLeaveDisplayMark(existing)) continue;
      // Keep composed half-tour / POD / WFH overlays.
      if (
        existing === "P(OD)" ||
        isRegisterTourCompositeMark(existing) ||
        isRegisterPodPunchCombinedMark(existing) ||
        isRegisterHalfTourAloneMark(existing) ||
        isRegisterHalfWfhAloneMark(existing) ||
        canonicalWfhLeaveCompositeMark(existing) ||
        canonicalTourWfhCompositeMark(existing)
      ) {
        continue;
      }
      const tourRemark = String(tourRemarks[code]?.[day] || tourRemarks[empCode]?.[day] || "").trim();
      const existingRemark = String(nextRemarks[code]?.[day] || "").trim();
      nextMarks[code][day] = "T";
      if (!nextRemarks[code]) nextRemarks[code] = {};
      if (tourRemark) {
        nextRemarks[code][day] = tourRemark;
      } else if (existingRemark) {
        nextRemarks[code][day] = existingRemark;
      } else {
        delete nextRemarks[code][day];
      }
    }
  }

  return { marks: nextMarks, remarks: nextRemarks };
}

/**
 * Ensure T / P(OD) cells always carry mark_remark from DB rows or approved tour overlay.
 */
export function ensureCommentRemarksForRegisterMarks(
  remarks,
  marks,
  registerRows,
  tourRemarks = {},
  masterCodeMap = null
) {
  const next = {};
  for (const [code, days] of Object.entries(remarks || {})) {
    next[code] = { ...(days || {}) };
  }
  const fromDb = dbRowsToManualRemarks(registerRows, masterCodeMap);

  for (const [code, days] of Object.entries(marks || {})) {
    const normCode = normalizeAttendanceEmpCode(code);
    if (!normCode) continue;
    for (const [dayKey, mark] of Object.entries(days || {})) {
      const day = Number(dayKey);
      const canonical = normalizeRegisterMarkForDb(mark);
      if (!Number.isFinite(day) || !isRegisterCommentMark(canonical)) continue;

      const dbText = String(fromDb[normCode]?.[day] || fromDb[code]?.[day] || "").trim();
      const tourText = String(
        tourRemarks[normCode]?.[day] || tourRemarks[code]?.[day] || ""
      ).trim();
      const existing = String(next[normCode]?.[day] || next[code]?.[day] || "").trim();
      const resolved = dbText || tourText || existing;
      if (!resolved) continue;

      if (!next[normCode]) next[normCode] = {};
      next[normCode][day] = resolved;
    }
  }
  return next;
}

/** Merge tour portion + full-day overlays then hydrate comment marks from DB + tour tables. */
export function finalizeRegisterMarksAndRemarks({
  marks,
  remarks,
  tourData,
  registerRows,
  masterCodeMap = null,
  punches = [],
  monthKey,
  tourPortions = null,
}) {
  const afterPortions = mergeApprovedTourPortionsIntoManualMarks(marks, tourPortions || {}, {
    punches,
    monthKey,
    registerRows,
    masterCodeMap,
  });
  const merged = mergeApprovedTourIntoRegisterView(afterPortions, remarks, tourData, {
    punches,
    monthKey,
    registerRows,
    masterCodeMap,
    tourPortions,
  });
  const marksWithManual = applyManualRegisterRowsToMarks(merged.marks, registerRows, masterCodeMap);
  return {
    marks: marksWithManual,
    remarks: ensureCommentRemarksForRegisterMarks(
      merged.remarks,
      marksWithManual,
      registerRows,
      tourData?.remarks,
      masterCodeMap
    ),
  };
}

/**
 * Whether approved-tour sync may write/link a tour onto an existing register cell.
 * Auto NH/PH is linkable (keep mark, set tour_request_id) so C/O can earn on holidays.
 */
export function canTourSyncApplyToExisting(existing) {
  // Half-tour ledger-only ownership (mark NULL + tour_request_id): never overwrite with full T.
  if (
    existing &&
    !String(existing.mark ?? "").trim() &&
    isTourMarkSource(existing.mark_source, existing.tour_request_id)
  ) {
    return false;
  }
  if (!existing?.mark) return true;
  if (isManualMarkSource(existing.mark_source)) return false;
  if (isWfhMarkSource(existing.mark_source, existing.wfh_request_id)) return false;
  if (isPunchMarkSource(existing.mark, existing.mark_source)) return false;
  const mark = String(existing.mark ?? "").trim();
  if (isRegisterTourCompositeMark(mark) || isRegisterPodPunchCombinedMark(mark)) return false;
  if (isRegisterHalfTourAloneMark(mark) || isRegisterHalfWfhAloneMark(mark)) return false;
  if (mark === "P") return false;
  if (mark === "T" && String(existing.mark_remark ?? "").trim()) return false;
  // LMS tour approval often writes P(OD); convert those cells to T on sync.
  if (mark === "P(OD)") return true;
  if (mark === "T" && !String(existing.mark_remark ?? "").trim()) return true;
  // Tour on a scheduled weekoff: store T (grid already shows it) so C/O is earned.
  if (mark === "WO") {
    if (String(existing.mark_remark ?? "").trim()) return false;
    const src = String(existing.mark_source ?? "").trim().toLowerCase();
    return src === REGISTER_MARK_SOURCE_AUTO_WO || !src;
  }
  // Tour on auto holiday: keep NH/PH, link tour_request_id so weekoff-cell C/O earn runs.
  if (isRegisterNhphMark(mark)) {
    if (String(existing.mark_remark ?? "").trim()) return false;
    const src = String(existing.mark_source ?? "").trim().toLowerCase();
    return src === REGISTER_MARK_SOURCE_AUTO_HOLIDAY || src === "auto" || !src;
  }
  if (isTourMarkSource(existing.mark_source, existing.tour_request_id)) {
    return !String(existing.mark_remark ?? "").trim();
  }
  if (isLeaveMarkSource(existing.mark_source, existing.leave_request_id)) return true;
  return false;
}

/**
 * Upsert approved full-day tour days onto the register.
 * Half-day tours stay ledger-owned (Indus One recompose); never paint full T over them.
 * Blank / convertible cells become T; auto NH/PH keeps the holiday mark and links
 * tour_request_id so indus_one.comp_off_earn_for_tour_weekoff_cell can credit C/O.
 * Runs after punch sync so machine Present wins when both exist.
 */
export async function syncApprovedToursToRegister(supabase, fromDate, toDate, options = {}) {
  const masterCodeMap = options.masterCodeMap ?? null;
  const tourRows = await fetchApprovedTourRegisterUpserts(supabase, fromDate, toDate);
  if (!tourRows.length) return { upserted: 0, skipped: 0, candidates: 0 };

  const tourPortions =
    options.tourPortions ??
    (await fetchApprovedTourPortionsForMonth(supabase, fromDate, toDate).catch(() => ({})));

  const existingRows = await fetchRegisterMarkRowsInRange(supabase, {
    fromDate,
    toDate,
    monthKey: resolveRegisterFetchMonthKey({ fromDate, toDate }),
  });

  const existingByKey = new Map();
  for (const row of existingRows || []) indexRegisterRowByEmpDate(existingByKey, row);

  const toUpsert = [];
  let skipped = 0;
  for (const row of tourRows) {
    const normCode = normalizeAttendanceEmpCode(row.employee_code);
    const dbCode = toRegisterDbEmployeeCode(row.employee_code, masterCodeMap);
    const date = normalizeDbDate(row.register_date);
    if (!normCode || !dbCode || !date) {
      skipped += 1;
      continue;
    }
    const day = dayOfMonthFromIsoDate(date);
    const portionInfo = tourPortions?.[normCode]?.[day];
    // Half-day tour: Indus One ledger + recompose owns the cell — skip full-day T sync.
    if (portionInfo && Number(portionInfo.portion) > 0 && Number(portionInfo.portion) < 1) {
      skipped += 1;
      continue;
    }
    const existing = lookupRegisterRow(existingByKey, normCode, dbCode, date);
    if (!canTourSyncApplyToExisting(existing)) {
      skipped += 1;
      continue;
    }
    const existingMark = String(existing?.mark ?? "").trim();
    const keepNhph = Boolean(existing && isRegisterNhphMark(existingMark));
    toUpsert.push({
      ...row,
      employee_code: dbCode,
      register_date: date,
      month_key: date.slice(0, 7),
      mark: keepNhph ? REGISTER_MARK_NHPH : "T",
      mark_source: keepNhph
        ? existing.mark_source || REGISTER_MARK_SOURCE_AUTO_HOLIDAY
        : REGISTER_MARK_SOURCE_TOUR,
      updated_at: new Date().toISOString(),
    });
  }

  if (toUpsert.length) {
    await upsertRegisterMarksBatch(supabase, toUpsert, { masterCodeMap });
  }

  return {
    upserted: toUpsert.length,
    skipped,
    candidates: tourRows.length,
  };
}

/**
 * Whether leave sandwich sync may convert an existing cell to leave.
 * Auto WO / auto NH·PH / blank always. Leave-sourced LWP may be replaced when
 * restoring paid Taken Leave (PL/CL/SL) that was wrongly stamped LWP.
 */
export function canLeaveSandwichApplyToExisting(existing, { allowReplaceLwp = false } = {}) {
  if (!existing?.mark) return true;
  if (String(existing.mark_remark ?? "").trim()) return false;
  if (isTourMarkSource(existing.mark_source, existing.tour_request_id)) return false;
  if (isManualMarkSource(existing.mark_source)) return false;
  if (isPunchMarkSource(existing.mark, existing.mark_source)) return false;
  const mark = String(existing.mark ?? "").trim();
  const src = String(existing.mark_source ?? "").trim().toLowerCase();
  if (isLeaveMarkSource(existing.mark_source, existing.leave_request_id)) {
    return Boolean(allowReplaceLwp && mark.toUpperCase() === "LWP");
  }
  if (mark === "WO") {
    return src === REGISTER_MARK_SOURCE_AUTO_WO || src === "auto" || !src;
  }
  if (isRegisterNhphMark(mark)) {
    return src === REGISTER_MARK_SOURCE_AUTO_HOLIDAY || src === "auto" || !src;
  }
  if (allowReplaceLwp && mark.toUpperCase() === "LWP") return true;
  return false;
}

/**
 * Persist approved leave onto sandwiched auto WO / NH·PH cells so the register
 * (and leave-balance sync from register marks) counts those days — not display-only overlay.
 * Call after auto WO / holiday sync.
 */
export async function syncApprovedLeaveSandwichToRegister(supabase, fromDate, toDate, options = {}) {
  const masterCodeMap = options.masterCodeMap ?? null;
  const holidayDates =
    options.holidayDates instanceof Set
      ? options.holidayDates
      : new Set((options.holidayDates || []).map(normalizeDbDate).filter(Boolean));

  if (!fromDate || !toDate) return { upserted: 0, skipped: 0, candidates: 0 };

  const approvedById = new Map();
  const ingest = (rows) => {
    for (const req of rows || []) {
      if (!isLeaveRequestFullyApproved(req)) continue;
      if (!req.id) continue;
      const prev = approvedById.get(req.id);
      const code =
        normalizeAttendanceEmpCode(req.employee_code) ||
        normalizeAttendanceEmpCode(prev?.employee_code);
      approvedById.set(req.id, {
        ...(prev || {}),
        ...req,
        employee_code: code || normalizeAttendanceEmpCode(req.employee_code),
        leave_type_code: leaveTypeCodeFromLeaveRow(req) || leaveTypeCodeFromLeaveRow(prev),
      });
    }
  };

  try {
    const [adminRes, lmsRes] = await Promise.all([
      supabase
        .schema("indus_one")
        .from("admin_leave_requests")
        .select(ADMIN_LEAVE_REQUESTS_SANDWICH_SELECT)
        .lte("from_date", toDate)
        .gte("to_date", fromDate),
      supabase
        .schema("indus_one")
        .from("leave_requests")
        .select(LMS_LEAVE_REQUESTS_REGISTER_SELECT)
        .lte("from_date", toDate)
        .gte("to_date", fromDate),
    ]);
    if (!adminRes.error) ingest(adminRes.data);
    if (!lmsRes.error) ingest(lmsRes.data);
  } catch (err) {
    console.warn("Leave sandwich sync: request fetch failed:", err?.message || err);
    return { upserted: 0, skipped: 0, candidates: 0 };
  }

  if (!approvedById.size) return { upserted: 0, skipped: 0, candidates: 0 };

  const spanFrom = fromDate;
  const spanTo = toDate;
  const existingRows = await resolveExistingRegisterRowsForDateSpan(
    supabase,
    { fromDate: spanFrom, toDate: spanTo },
    options.existingRegisterRows
  );
  const existingByKey = new Map();
  for (const row of existingRows || []) indexRegisterRowByEmpDate(existingByKey, row);

  const toUpsert = [];
  let skipped = 0;
  let candidates = 0;

  for (const req of approvedById.values()) {
    const empCode = normalizeAttendanceEmpCode(req.employee_code);
    const reqFrom = normalizeDbDate(req.from_date);
    const reqTo = normalizeDbDate(req.to_date);
    if (!empCode || !reqFrom || !reqTo) continue;
    if (isHalfDayLeaveRequest(req)) continue;

    const dates = enumerateLeaveDatesWithSandwich(reqFrom, reqTo, {
      halfDay: false,
      days: req.days,
      holidayDates,
      blocksWoSandwichPair: (amin, amax) => {
        const dbCode = toRegisterDbEmployeeCode(empCode, masterCodeMap) || empCode;
        const left = lookupRegisterRow(existingByKey, empCode, dbCode, amin);
        const right = lookupRegisterRow(existingByKey, empCode, dbCode, amax);
        return registerFlanksBlockWoSandwich(
          left?.mark,
          left?.mark_source,
          right?.mark,
          right?.mark_source
        );
      },
    });

    for (const iso of dates) {
      if (iso < fromDate || iso > toDate) continue;
      // Only touch sandwichable offs (WO / NH·PH), not ordinary working leave days.
      if (!isLeaveSandwichableOffDate(iso, holidayDates)) continue;

      const dbCode = toRegisterDbEmployeeCode(empCode, masterCodeMap) || empCode;
      const existing = lookupRegisterRow(existingByKey, empCode, dbCode, iso);
      const existingMark = String(existing?.mark ?? "").trim();
      const isOffCell =
        existingMark === "WO" ||
        isRegisterNhphMark(existingMark) ||
        existingMark.toUpperCase() === "LWP" ||
        !existingMark;
      if (!isOffCell) continue;

      // Extra WO guard: skip if either flanking working cell blocks sandwich.
      if (isDefaultWeekoffDate(iso) || existingMark === "WO") {
        const leftIso = (() => {
          const d = new Date(`${iso}T12:00:00`);
          for (let i = 0; i < 21; i += 1) {
            d.setDate(d.getDate() - 1);
            const prev = d.toISOString().slice(0, 10);
            if (!isLeaveSandwichableOffDate(prev, holidayDates)) return prev;
          }
          return null;
        })();
        const rightIso = (() => {
          const d = new Date(`${iso}T12:00:00`);
          for (let i = 0; i < 21; i += 1) {
            d.setDate(d.getDate() + 1);
            const next = d.toISOString().slice(0, 10);
            if (!isLeaveSandwichableOffDate(next, holidayDates)) return next;
          }
          return null;
        })();
        const leftRow = leftIso
          ? lookupRegisterRow(existingByKey, empCode, dbCode, leftIso)
          : null;
        const rightRow = rightIso
          ? lookupRegisterRow(existingByKey, empCode, dbCode, rightIso)
          : null;
        if (
          registerFlanksBlockWoSandwich(
            leftRow?.mark,
            leftRow?.mark_source,
            rightRow?.mark,
            rightRow?.mark_source
          )
        ) {
          skipped += 1;
          continue;
        }
      }

      candidates += 1;
      // Paid Taken Leave may replace wrongly stamped LWP on sandwich offs.
      const allowReplaceLwp = !requestIsAllLwp(req);
      if (!canLeaveSandwichApplyToExisting(existing, { allowReplaceLwp })) {
        skipped += 1;
        continue;
      }

      const mark = overlayMarkForLeaveRequestDay(req, iso, null);
      if (!mark || mark === "CO" || mark === "LWP") {
        // Never persist LWP from sandwich sync when restoring paid leave.
        if (mark === "LWP" && allowReplaceLwp) {
          const paidMark = registerMarkFromApprovedLeaveType(req.leave_type_code);
          if (!paidMark || paidMark === "LWP") {
            skipped += 1;
            continue;
          }
          toUpsert.push({
            employee_code: dbCode,
            register_date: iso,
            month_key: iso.slice(0, 7),
            mark: paidMark,
            mark_source: "leave",
            leave_request_id: req.id,
            tour_request_id: null,
            updated_at: new Date().toISOString(),
          });
          continue;
        }
        skipped += 1;
        continue;
      }

      toUpsert.push({
        employee_code: dbCode,
        register_date: iso,
        month_key: iso.slice(0, 7),
        mark,
        mark_source: "leave",
        leave_request_id: req.id,
        tour_request_id: null,
        updated_at: new Date().toISOString(),
      });
    }
  }

  // Prefer later leave if two requests claim the same cell (stable by sort).
  const byKey = new Map();
  for (const row of toUpsert) {
    byKey.set(`${normalizeAttendanceEmpCode(row.employee_code)}|${row.register_date}`, row);
  }
  const uniqueUpserts = [...byKey.values()];

  if (uniqueUpserts.length) {
    await upsertRegisterMarksBatch(supabase, uniqueUpserts, { masterCodeMap });
    try {
      const { reconcileLeaveBalancesForRegisterMutations } = await import("./leaveManagement");
      await reconcileLeaveBalancesForRegisterMutations(supabase, uniqueUpserts);
    } catch (err) {
      console.warn("Leave balance sync after sandwich persist failed:", err?.message || err);
    }
  }

  return {
    upserted: uniqueUpserts.length,
    skipped,
    candidates,
  };
}

async function fetchApprovedTourRegisterUpserts(supabase, fromDate, toDate) {
  const { byEmpDate } = await fetchApprovedTourMetaForRange(supabase, fromDate, toDate);
  const rows = [];
  for (const [code, dates] of Object.entries(byEmpDate)) {
    for (const [registerDate, meta] of Object.entries(dates)) {
      rows.push({
        employee_code: code,
        register_date: registerDate,
        mark_remark: formatTourRegisterRemark(meta?.location, meta?.reason) || null,
        tour_request_id: meta?.tour_request_id ?? null,
        leave_request_id: null,
      });
    }
  }
  return rows;
}

async function fetchApprovedTourMetaForRange(supabase, fromDate, toDate) {
  // Same RPC as the overlay — syncApprovedToursToRegister used to always scan
  // admin_tour_requests under RLS and timed out (~8s / HTTP 500).
  const rpc = await loadTourRegisterRpcRows(supabase, fromDate, toDate);
  if (rpc.rows) return tourMetaFromRegisterRpcRows(rpc.rows);
  if (!rpc.missing) return { byEmpDate: {} };
  try {
    return await buildApprovedTourMetaForRange(supabase, fromDate, toDate);
  } catch (err) {
    console.warn("Tour meta fallback failed:", err?.message || err);
    return { byEmpDate: {} };
  }
}

/** All register mark rows for a calendar year (leave limits, CO validation, alerts). */
export async function fetchRegisterMarksForYear(supabase, year, masterCodeMap = null) {
  const y = Number(year) || new Date().getFullYear();
  const monthRanges = [];
  for (let month = 1; month <= 12; month += 1) {
    const range = monthDateRange(monthKeyFromParts(y, month));
    if (range) monthRanges.push(range);
  }
  const monthRowSets = await Promise.all(
    monthRanges.map((range) =>
      fetchRegisterMarkRowsInRange(supabase, {
        fromDate: range.fromDate,
        toDate: range.toDate,
        monthKey: range.monthKey,
      })
    )
  );
  const rows = monthRowSets.flat();
  return rows.map((row) => ({
    employee_code: resolveRegisterGridEmpCode(row.employee_code, masterCodeMap),
    register_date: String(normalizeDbDate(row.register_date) || "").slice(0, 10),
    mark: row.mark,
    mark_source: row.mark_source ?? null,
    mark_remark: row.mark_remark ?? null,
  }));
}

/** Register marks for one employee in a calendar year (fast leave-balance sync path). */
export async function fetchRegisterMarksForEmployeeYear(supabase, employeeCode, year, options = {}) {
  const { extraCodes = [], masterCodeMap = null } = options;
  const code = normalizeAttendanceEmpCode(employeeCode);
  const y = Number(year);
  if (!code || !Number.isFinite(y) || y < 1900) return [];
  const variants = new Set(attendanceEmpCodeLookupVariants(code));
  for (const extra of extraCodes || []) {
    for (const v of attendanceEmpCodeLookupVariants(extra)) variants.add(v);
  }
  if (masterCodeMap?.size) {
    const mapped =
      masterCodeMap.get(code) ||
      masterCodeMap.get(String(employeeCode ?? "").trim()) ||
      null;
    if (mapped) {
      const mappedRaw = String(mapped).trim();
      if (mappedRaw) {
        variants.add(mappedRaw);
        for (const v of attendanceEmpCodeLookupVariants(mappedRaw)) variants.add(v);
      }
    }
  }
  const variantList = [...variants].filter(Boolean);
  if (!variantList.length) return [];
  const fromDate = `${y}-01-01`;
  const toDate = `${y}-12-31`;
  const { data, error } = await applyRegisterFetchAbortSignal(
    supabase
      .from(ATTENDANCE_REGISTER_TABLE)
      .select("employee_code,register_date,mark,mark_source,mark_remark")
      .in("employee_code", variantList)
      .gte("register_date", fromDate)
      .lte("register_date", toDate)
  );
  if (error) throw error;
  return (data || []).map((row) => ({
    employee_code: code,
    register_date: String(normalizeDbDate(row.register_date) || "").slice(0, 10),
    mark: row.mark,
    mark_source: row.mark_source ?? null,
    mark_remark: row.mark_remark ?? null,
  }));
}

/** True when `day` is the 3rd Saturday of `year`/`month` (1-based). */
export function isThirdSaturdayOfMonth(year, month, day) {
  if (new Date(year, month - 1, day).getDay() !== 6) return false;
  let saturdays = 0;
  for (let d = 1; d <= day; d += 1) {
    if (new Date(year, month - 1, d).getDay() === 6) saturdays += 1;
  }
  return saturdays === 3;
}

/** Weekly off for the employee on that day (Rules Console weekly off pattern). */
export function isWeeklyOffDate(isoDate, department, employeeCode = null) {
  const d = normalizeDbDate(isoDate);
  if (!d) return false;
  return isWeeklyOffDay(d, { employeeCode, department: department ?? null });
}

/** Weekly off that the register marks automatically (weekly off pattern + "Mark weekly offs automatically"). */
export function isAutoWeekoffDate(isoDate, department, employeeCode = null) {
  const d = normalizeDbDate(isoDate);
  if (!d) return false;
  return isAutoWeeklyOffDay(d, { employeeCode, department: department ?? null });
}

/** Sunday or 3rd Saturday, regardless of rules — used by leave logic until leave rules are wired. */
function isDefaultWeekoffDate(isoDate) {
  const d = normalizeDbDate(isoDate);
  if (!d) return false;
  const year = Number(d.slice(0, 4));
  const month = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  return new Date(year, month - 1, day).getDay() === 0 || isThirdSaturdayOfMonth(year, month, day);
}

/** Days the register sync visits (any possible weekly off) for the viewed month and the following month. */
export function listAutoWeekoffDatesForMonthAndNext(monthMeta) {
  if (!monthMeta?.year || !monthMeta?.month) return [];
  const { year, month } = monthMeta;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const dates = [];
  for (const { y, m } of [
    { y: year, m: month },
    { y: nextYear, m: nextMonth },
  ]) {
    const monthKey = monthKeyFromParts(y, m);
    const dim = daysInCalendarMonth(y, m);
    for (let day = 1; day <= dim; day += 1) {
      const iso = registerDateFromDay(monthKey, day);
      if (isWeeklyOffCandidateDate(iso)) dates.push(iso);
    }
  }
  return dates;
}

/**
 * Whether auto WO may be written on a scheduled weekoff date.
 * Replaces blank cells only (plus a one-time stamp for legacy WO with empty source).
 * Never overwrites manual Admin edits (including blank manual overrides that clear a
 * ghost/auto WO), leave, tour, WFH, punch Present, NH/PH, or any other saved mark —
 * a prior fallthrough `return true` re-applied WO over valid manual overrides after
 * save/refresh (Daily Attendance Register).
 */
export function canAutoWeekoffApplyToExisting(existing) {
  const srcEarly = String(existing?.mark_source ?? "").trim().toLowerCase();
  // Manual blank tombstone (mark null/empty + mark_source=manual) must block auto WO refill.
  if (isManualMarkSource(srcEarly)) return false;
  if (!existing?.mark) return true;
  if (String(existing.mark_remark ?? "").trim()) return false;
  if (isLeaveMarkSource(existing.mark_source, existing.leave_request_id)) return false;
  if (isWfhMarkSource(existing.mark_source, existing.wfh_request_id)) return false;
  if (isTourMarkSource(existing.mark_source, existing.tour_request_id)) return false;
  const src = srcEarly;
  if (isManualMarkSource(src)) return false;
  const mark = String(existing.mark ?? "").trim();
  // Already auto-WO — skip re-upsert (noop writes burned Realtime quota).
  if (mark === "WO" && src === REGISTER_MARK_SOURCE_AUTO_WO) return false;
  // Legacy WO with empty source: one write to stamp mark_source=auto_wo.
  if (mark === "WO" && !src) return true;
  // Machine punch / present-like cells always win over auto weekoff.
  if (isPunchMarkSource(mark, existing.mark_source)) return false;
  // Anything else (NH/PH, PL/CL/L/CO/T/P(OD)/Admin edits without a recognised source, …)
  // must not be overwritten — otherwise WO “snaps back” after a manual change.
  return false;
}

/**
 * Whether a stored auto WO may be cleared (e.g. 3rd Saturday for WO-excluded depts).
 * Never clears leave, tour, manual, punch, or remarked cells.
 */
function canClearStaleAutoWeekoff(existing) {
  if (!existing?.mark) return false;
  if (String(existing.mark).trim() !== "WO") return false;
  if (String(existing.mark_remark ?? "").trim()) return false;
  if (isLeaveMarkSource(existing.mark_source, existing.leave_request_id)) return false;
  if (isWfhMarkSource(existing.mark_source, existing.wfh_request_id)) return false;
  if (isTourMarkSource(existing.mark_source, existing.tour_request_id)) return false;
  const src = String(existing.mark_source ?? "").trim().toLowerCase();
  if (isManualMarkSource(src)) return false;
  if (isPunchMarkSource(existing.mark, existing.mark_source)) return false;
  return src === REGISTER_MARK_SOURCE_AUTO_WO || !src;
}

function indexRegisterRowByEmpDate(existingByKey, row) {
  const date = normalizeDbDate(row.register_date);
  if (!date) return;
  const raw = String(row.employee_code ?? "").trim();
  const norm = normalizeAttendanceEmpCode(raw);
  if (norm) existingByKey.set(`${norm}|${date}`, row);
  if (raw && raw !== norm) existingByKey.set(`${raw}|${date}`, row);
}

function lookupRegisterRow(existingByKey, normCode, dbCode, register_date) {
  return (
    existingByKey.get(`${normCode}|${register_date}`) ||
    (dbCode !== normCode ? existingByKey.get(`${dbCode}|${register_date}`) : undefined)
  );
}

/**
 * Reuse a caller's register cache only when it covers the full date span;
 * otherwise fetch so auto WO/holiday do not treat out-of-range days as blank.
 */
async function resolveExistingRegisterRowsForDateSpan(supabase, { fromDate, toDate }, cachedRows) {
  if (!fromDate || !toDate) return cachedRows || [];
  if (!cachedRows?.length) {
    return fetchRegisterMarkRowsInRange(supabase, { fromDate, toDate });
  }
  let minDate = null;
  let maxDate = null;
  for (const row of cachedRows) {
    const d = normalizeDbDate(row.register_date);
    if (!d) continue;
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
  }
  if (minDate && maxDate && minDate <= fromDate && maxDate >= toDate) {
    return cachedRows;
  }
  return fetchRegisterMarkRowsInRange(supabase, { fromDate, toDate });
}

/**
 * Apply WO on each employee's auto weekly offs among `weekoffDates` (Rules Console weekly off pattern).
 * Skips leave, manual marks, and punch Present; punch sync runs afterward and may overwrite WO.
 * Days that are not an auto weekly off for the employee have any prior auto WO cleared.
 */
export async function syncRegisterAutoWeekoffMarks(
  supabase,
  employeeCodes,
  weekoffDates,
  masterCodeMap = null,
  options = {}
) {
  const codes = [...new Set((employeeCodes || []).map(normalizeAttendanceEmpCode).filter(Boolean))];
  const dates = [...new Set((weekoffDates || []).map(normalizeDbDate).filter(Boolean))].sort();
  if (!codes.length || !dates.length) return { upserted: 0, failed: 0, cleared: 0 };
  await ensureAttendanceRulesLoaded(supabase);

  const departmentByCode = options.departmentByCode || {};
  const dateOfJoiningByCode = options.dateOfJoiningByCode || {};
  const resolveDepartment = (normCode, dbCode) =>
    departmentByCode[normCode] ?? departmentByCode[dbCode] ?? "";
  const resolveJoining = (normCode, dbCode) =>
    normalizeDbDate(dateOfJoiningByCode[normCode] ?? dateOfJoiningByCode[dbCode]) || "";

  const fromDate = dates[0];
  const toDate = dates[dates.length - 1];
  // Always read fresh rows (ignore in-memory cache). A stale cache that still
  // shows auto WO — or misses a concurrent manual save — would treat the cell as
  // blank/auto and write WO back over the Admin override.
  const existingRows = await fetchRegisterMarkRowsInRange(supabase, {
    fromDate,
    toDate,
    monthKey: resolveRegisterFetchMonthKey({ fromDate, toDate }),
  });

  const existingByKey = new Map();
  for (const row of existingRows || []) indexRegisterRowByEmpDate(existingByKey, row);

  const upserts = [];
  const deletes = [];
  let failed = 0;
  for (const normCode of codes) {
    if (masterCodeMap?.size && !masterCodeMap.has(normCode)) {
      failed += dates.length;
      continue;
    }
    const dbCode = toRegisterDbEmployeeCode(normCode, masterCodeMap);
    if (!dbCode) continue;
    const department = resolveDepartment(normCode, dbCode);
    const dateOfJoining = resolveJoining(normCode, dbCode);
    for (const register_date of dates) {
      const existing = lookupRegisterRow(existingByKey, normCode, dbCode, register_date);
      // Before DOJ: never write auto WO; clear leftover auto offs only.
      // Never delete Admin manual overrides (same priority as apply path).
      if (dateOfJoining && isRegisterDayBeforeJoining(register_date, dateOfJoining)) {
        if (isManualMarkSource(existing?.mark_source)) continue;
        const preMark = String(existing?.mark ?? "").trim();
        if (
          canClearStaleAutoWeekoff(existing) ||
          preMark === "WO" ||
          isRegisterNhphMark(preMark)
        ) {
          if (existing?.mark) deletes.push({ employee_code: dbCode, register_date });
        }
        continue;
      }
      if (!isAutoWeekoffDate(register_date, department, normCode)) {
        if (canClearStaleAutoWeekoff(existing)) {
          deletes.push({ employee_code: dbCode, register_date });
        }
        continue;
      }
      if (!canAutoWeekoffApplyToExisting(existing)) continue;
      upserts.push({
        employee_code: dbCode,
        register_date,
        month_key: register_date.slice(0, 7),
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
        leave_request_id: null,
        updated_at: new Date().toISOString(),
      });
    }
  }

  let cleared = 0;
  if (deletes.length) {
    try {
      await deleteRegisterMarksBatch(supabase, deletes, masterCodeMap);
      cleared = deletes.length;
    } catch {
      for (const row of deletes) {
        try {
          await deleteRegisterMarksBatch(supabase, [row], masterCodeMap);
          cleared += 1;
        } catch {
          failed += 1;
        }
      }
    }
  }

  if (!upserts.length) return { upserted: 0, failed, cleared };

  let upserted = 0;
  for (let i = 0; i < upserts.length; i += REGISTER_MARK_UPSERT_CHUNK) {
    const chunk = upserts.slice(i, i + REGISTER_MARK_UPSERT_CHUNK);
    try {
      await upsertRegisterMarksBatch(supabase, chunk, { masterCodeMap });
      upserted += chunk.length;
    } catch {
      for (const row of chunk) {
        try {
          await upsertRegisterMarksBatch(supabase, [row], { masterCodeMap });
          upserted += 1;
        } catch {
          failed += 1;
        }
      }
    }
  }
  return { upserted, failed, cleared };
}

/**
 * Whether configured NH/PH may be written on a holiday date.
 * Replaces blank cells, punch-only Present/HD, and auto weekoff only.
 * Never overwrites manual Admin edits, leave, tour, or any other saved mark —
 * a prior bug used `return true` as a fallback, which re-applied NH/PH over
 * valid manual overrides after save/refresh (Daily Attendance Register).
 */
export function canAutoHolidayApplyToExisting(existing) {
  const srcEarly = String(existing?.mark_source ?? "").trim().toLowerCase();
  // Manual blank tombstone must block auto NH/PH refill after Admin clears a holiday cell.
  if (isManualMarkSource(srcEarly)) return false;
  if (!existing?.mark) return true;
  if (String(existing.mark_remark ?? "").trim()) return false;
  if (isLeaveMarkSource(existing.mark_source, existing.leave_request_id)) return false;
  if (isWfhMarkSource(existing.mark_source, existing.wfh_request_id)) return false;
  if (isTourMarkSource(existing.mark_source, existing.tour_request_id)) return false;
  const src = srcEarly;
  if (isManualMarkSource(src)) return false;
  const mark = String(existing.mark ?? "").trim();
  // Already auto-holiday — skip re-upsert.
  if (isRegisterNhphMark(mark) && src === REGISTER_MARK_SOURCE_AUTO_HOLIDAY) return false;
  // Legacy NH/PH with empty source: one write to stamp mark_source=auto_holiday.
  if (isRegisterNhphMark(mark) && !src) return true;
  // Holiday replaces auto weekoff on the same calendar date.
  if (mark === "WO" && (src === REGISTER_MARK_SOURCE_AUTO_WO || !src)) return true;
  // Holiday mark replaces raw punch Present/HD on the holiday date.
  if (isPunchMarkSource(mark, existing.mark_source)) return true;
  // Anything else (PL/CL/L/CO/T/P(OD)/Admin edits without a recognised source, …)
  // must not be overwritten — otherwise NH/PH “snaps back” after a manual change.
  return false;
}

/**
 * Apply NH/PH on configured national/public holiday dates for every register employee.
 */
export async function syncRegisterAutoHolidayMarks(
  supabase,
  employeeCodes,
  holidayDates,
  masterCodeMap = null,
  options = {}
) {
  const codes = [...new Set((employeeCodes || []).map(normalizeAttendanceEmpCode).filter(Boolean))];
  const dates = [...new Set((holidayDates || []).map(normalizeDbDate).filter(Boolean))].sort();
  if (!codes.length || !dates.length) return { upserted: 0, failed: 0, cleared: 0 };
  await ensureAttendanceRulesLoaded(supabase);

  const fromDate = dates[0];
  const toDate = dates[dates.length - 1];
  // Always read fresh rows (ignore in-memory cache). A stale cache that still
  // shows NH/PH — or misses a concurrent manual save — would treat the cell as
  // blank/auto and write NH/PH back over the Admin override.
  const existingRows = await fetchRegisterMarkRowsInRange(supabase, {
    fromDate,
    toDate,
    monthKey: resolveRegisterFetchMonthKey({ fromDate, toDate }),
  });

  const existingByKey = new Map();
  for (const row of existingRows || []) indexRegisterRowByEmpDate(existingByKey, row);

  const departmentByCode = options.departmentByCode || {};
  const dateOfJoiningByCode = options.dateOfJoiningByCode || {};
  const upserts = [];
  const deletes = [];
  let failed = 0;
  for (const normCode of codes) {
    if (masterCodeMap?.size && !masterCodeMap.has(normCode)) {
      failed += dates.length;
      continue;
    }
    const dbCode = toRegisterDbEmployeeCode(normCode, masterCodeMap);
    if (!dbCode) continue;
    const department = departmentByCode[normCode] ?? departmentByCode[dbCode] ?? "";
    const dateOfJoining =
      normalizeDbDate(dateOfJoiningByCode[normCode] ?? dateOfJoiningByCode[dbCode]) || "";
    for (const register_date of dates) {
      const existing = lookupRegisterRow(existingByKey, normCode, dbCode, register_date);
      // Before DOJ: never write auto NH/PH; clear leftover holiday offs.
      // Never delete Admin manual overrides (same priority as apply path).
      if (dateOfJoining && isRegisterDayBeforeJoining(register_date, dateOfJoining)) {
        if (isManualMarkSource(existing?.mark_source)) continue;
        const preMark = String(existing?.mark ?? "").trim();
        if (canClearStaleAutoHoliday(existing) || isRegisterNhphMark(preMark) || preMark === "WO") {
          if (existing?.mark) deletes.push({ employee_code: dbCode, register_date });
        }
        continue;
      }
      if (!isAutoHolidayFor(register_date, { employeeCode: normCode, department })) {
        if (canClearStaleAutoHoliday(existing)) deletes.push({ employee_code: dbCode, register_date });
        continue;
      }
      if (!canAutoHolidayApplyToExisting(existing)) continue;
      upserts.push({
        employee_code: dbCode,
        register_date,
        month_key: register_date.slice(0, 7),
        mark: REGISTER_MARK_NHPH,
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
        leave_request_id: null,
        updated_at: new Date().toISOString(),
      });
    }
  }

  let cleared = 0;
  for (const row of deletes) {
    try {
      await deleteRegisterMarksBatch(supabase, [row], masterCodeMap);
      cleared += 1;
    } catch {
      failed += 1;
    }
  }

  if (!upserts.length) return { upserted: 0, failed, cleared };

  let upserted = 0;
  for (let i = 0; i < upserts.length; i += REGISTER_MARK_UPSERT_CHUNK) {
    const chunk = upserts.slice(i, i + REGISTER_MARK_UPSERT_CHUNK);
    try {
      await upsertRegisterMarksBatch(supabase, chunk, { masterCodeMap });
      upserted += chunk.length;
    } catch {
      for (const row of chunk) {
        try {
          await upsertRegisterMarksBatch(supabase, [row], { masterCodeMap });
          upserted += 1;
        } catch {
          failed += 1;
        }
      }
    }
  }
  return { upserted, failed, cleared };
}

/** Auto NH/PH that may be removed when holidays no longer apply to the employee. */
function canClearStaleAutoHoliday(existing) {
  if (!existing?.mark) return false;
  if (!isRegisterNhphMark(String(existing.mark).trim())) return false;
  if (String(existing.mark_remark ?? "").trim()) return false;
  if (isLeaveMarkSource(existing.mark_source, existing.leave_request_id)) return false;
  if (isTourMarkSource(existing.mark_source, existing.tour_request_id)) return false;
  const src = String(existing.mark_source ?? "").trim().toLowerCase();
  if (isManualMarkSource(src)) return false;
  return src === REGISTER_MARK_SOURCE_AUTO_HOLIDAY || !src;
}

/**
 * Upsert Present (P) or Half Day (HD) from punches into the register.
 * With `respectManualMarks`, only overwrites blank, punch-sourced, and WO cells.
 */
export async function syncRegisterMarksFromPunches(supabase, punches, options = {}) {
  // Default true: punch sync overwrites leave marks but never manual HR entries.
  const { respectManualMarks = true, fromDate: fromOverride, toDate: toOverride } = options;
  const masterCodeMap = options.masterCodeMap ?? null;
  await ensureAttendanceRulesLoaded(supabase);
  const departmentByCode = options.departmentByCode ?? null;
  const dateOfJoiningByCode = options.dateOfJoiningByCode ?? null;
  const candidateRows = punchesToPresentRegisterRows(punches, {
    timesFor: (employeeCode, onDate) =>
      attendanceTimesFor({ employeeCode, department: departmentByCode?.[employeeCode] ?? null, onDate }),
  }).map((row) => ({
    ...row,
    employee_code: toRegisterDbEmployeeCode(row.employee_code, masterCodeMap),
  }));
  if (!candidateRows.length) {
    return { upserted: 0, skipped: 0, candidates: 0 };
  }

  let toUpsert = candidateRows;
  if (dateOfJoiningByCode && typeof dateOfJoiningByCode === "object") {
    toUpsert = toUpsert.filter((row) => {
      const code = normalizeAttendanceEmpCode(row.employee_code);
      const doj =
        normalizeDbDate(dateOfJoiningByCode[code] ?? dateOfJoiningByCode[row.employee_code]) || "";
      if (!doj) return true;
      return !isRegisterDayBeforeJoining(row.register_date, doj);
    });
  }
  const range = registerDateRangeFromRows(candidateRows);
  const fromDate = fromOverride || range.fromDate;
  const toDate = toOverride || range.toDate;

  if (respectManualMarks && fromDate && toDate) {
    const existingRows =
      options.existingRegisterRows ??
      (await fetchRegisterMarkRowsInRange(supabase, { fromDate, toDate }));
    const marksByEmpDay = marksByEmpDayFromRegisterDbRows(existingRows, normalizeRegisterMarkForDb);
    toUpsert = filterPresentRegisterRowsRespectingMarks(candidateRows, marksByEmpDay);
  }

  if (toUpsert.length) {
    await upsertRegisterMarksBatch(supabase, toUpsert, { masterCodeMap });

    // Reconcile leave balances for unique (employee, year) pairs — run serially in background
    // to avoid flooding the browser with parallel requests when many employees are punched at once.
    const affectedPairs = new Map();
    for (const row of toUpsert) {
      const code = normalizeAttendanceEmpCode(row.employee_code);
      const date = normalizeDbDate(row.register_date);
      if (!code || !date) continue;
      const year = date.slice(0, 4);
      if (!affectedPairs.has(code)) affectedPairs.set(code, new Set());
      affectedPairs.get(code).add(year);
    }
    if (affectedPairs.size > 0) {
      (async () => {
        try {
          const { syncEmployeeYearlyLeaveFromRegister } = await import("./leaveManagement");
          for (const [code, years] of affectedPairs) {
            for (const year of years) {
              await syncEmployeeYearlyLeaveFromRegister(supabase, code, Number(year));
            }
          }
        } catch (err) {
          console.warn("Leave balance sync after punch register sync failed:", err);
        }
      })();
    }
  }

  return {
    upserted: toUpsert.length,
    skipped: candidateRows.length - toUpsert.length,
    candidates: candidateRows.length,
  };
}

/** Include active master employees plus inactive employees for the viewed month (DOL month). */
export function buildRegisterEmployeeList(
  activeEmployees,
  inactiveEmployees,
  { registerCodes: _registerCodes = [], masterCodeMap = null, fromDate = null, toDate = null } = {}
) {
  const byCode = new Map();
  const includeForMonth = (emp) => {
    if (!fromDate || !toDate) return true;
    return isEmployeeRelevantForRegisterMonth(emp?.dateOfLeaving, fromDate, toDate);
  };
  for (const e of activeEmployees || []) {
    if (!includeForMonth(e)) continue;
    if (!hasRegisterDisplayIdentity(e)) continue;
    const code = resolveRegisterGridEmpCode(e.empCode, masterCodeMap);
    if (code) byCode.set(code, { ...e, empCode: code, masterStatus: "Active" });
  }
  for (const e of inactiveEmployees || []) {
    const code = resolveRegisterGridEmpCode(e.empCode, masterCodeMap);
    if (!code || byCode.has(code)) continue;
    if (!includeForMonth(e)) continue;
    if (!hasRegisterDisplayIdentity(e)) continue;
    byCode.set(code, { ...e, empCode: code, masterStatus: "Inactive" });
  }
  return [...byCode.values()].sort((a, b) =>
    String(a.empCode).localeCompare(String(b.empCode), undefined, { numeric: true })
  );
}

/** @deprecated Use buildRegisterEmployeeList — kept for callers that still merge punch orphans. */
export function mergeActiveEmployeesWithPunches(activeEmployees, punches) {
  const punchCodes = (punches || [])
    .map((p) => normalizeAttendanceEmpCode(p.empCode ?? p.employee_code))
    .filter(Boolean);
  return buildRegisterEmployeeList(activeEmployees, [], { punchCodes, registerCodes: punchCodes });
}

export async function upsertRegisterMarksBatch(supabase, rows, options = {}) {
  const { masterCodeMap = null, syncLeaveBalances = false } = options;
  const normalized = (rows || [])
    .map((row) => {
      const employee_code = toRegisterDbEmployeeCode(row.employee_code, masterCodeMap);
      const mark = normalizeRegisterMarkForDb(row.mark);
      const manualBlank =
        !mark && isManualMarkSource(row.mark_source) && Object.prototype.hasOwnProperty.call(row, "mark");
      if (!employee_code || (!mark && !manualBlank)) return null;
      const payload = { ...row, employee_code, mark: mark || null };
      if (mark && isRegisterCommentMark(mark)) {
        payload.mark_remark = String(row.mark_remark ?? "").trim() || null;
      } else if (Object.prototype.hasOwnProperty.call(row, "mark_remark")) {
        payload.mark_remark = String(row.mark_remark ?? "").trim() || null;
      } else {
        delete payload.mark_remark;
      }
      return payload;
    })
    .filter(Boolean);
  if (!normalized.length) return;

  // Diff-before-write: skip rows that already match on meaningful columns.
  const existingRows = await fetchExistingRegisterRowsForUpsertDiff(supabase, normalized);
  const changed = filterUpsertsRespectingManualPriority(
    filterChangedRegisterUpserts(normalized, existingRows),
    existingRows
  );
  if (!changed.length) return;

  for (let i = 0; i < changed.length; i += REGISTER_MARK_UPSERT_CHUNK) {
    const chunk = changed.slice(i, i + REGISTER_MARK_UPSERT_CHUNK);
    const { error } = await supabase.from(ATTENDANCE_REGISTER_TABLE).upsert(chunk, {
      onConflict: "employee_code,register_date",
    });
    if (error) throw error;
  }
  if (syncLeaveBalances) {
    try {
      const { reconcileLeaveBalancesForRegisterMutations } = await import("./leaveManagement");
      await reconcileLeaveBalancesForRegisterMutations(supabase, changed);
    } catch (err) {
      console.warn("Leave balance sync after register batch failed:", err);
    }
  }
}

/** Fetch existing register rows for the emp+date keys about to be upserted. */
async function fetchExistingRegisterRowsForUpsertDiff(supabase, rows) {
  const dates = [
    ...new Set((rows || []).map((r) => normalizeDbDate(r.register_date)).filter(Boolean)),
  ];
  const codes = [
    ...new Set((rows || []).map((r) => String(r.employee_code ?? "").trim()).filter(Boolean)),
  ];
  if (!dates.length || !codes.length) return [];

  const select =
    "employee_code,register_date,mark,mark_source,mark_remark,leave_request_id,tour_request_id,wfh_request_id";
  const out = [];
  const CODE_CHUNK = 200;
  for (let i = 0; i < codes.length; i += CODE_CHUNK) {
    const codeChunk = codes.slice(i, i + CODE_CHUNK);
    const { data, error } = await supabase
      .from(ATTENDANCE_REGISTER_TABLE)
      .select(select)
      .in("employee_code", codeChunk)
      .in("register_date", dates);
    if (error) throw error;
    out.push(...(data || []));
  }
  return out;
}

export async function deleteRegisterMarksBatch(supabase, deletes, masterCodeMap = null, options = {}) {
  const { syncLeaveBalances = false } = options;
  for (const { employee_code, register_date } of deletes) {
    const date = normalizeDbDate(register_date);
    if (!date) continue;
    const variants = new Set([
      ...attendanceEmpCodeLookupVariants(employee_code),
      toRegisterDbEmployeeCode(employee_code, masterCodeMap),
      normalizeAttendanceEmpCode(employee_code),
      String(employee_code ?? "").trim(),
    ].filter(Boolean));
    const { error } = await supabase
      .from(ATTENDANCE_REGISTER_TABLE)
      .delete()
      .in("employee_code", [...variants])
      .eq("register_date", date);
    if (error) throw error;
  }
  if (syncLeaveBalances && (deletes || []).length) {
    try {
      const { reconcileLeaveBalancesForRegisterMutations } = await import("./leaveManagement");
      await reconcileLeaveBalancesForRegisterMutations(supabase, deletes);
    } catch (err) {
      console.warn("Leave balance sync after register delete failed:", err);
    }
  }
}

export async function upsertRegisterMark(
  supabase,
  empCode,
  registerDate,
  mark,
  markRemark = "",
  masterCodeMap = null
) {
  const normCode = normalizeAttendanceEmpCode(empCode);
  const dbCode = toRegisterDbEmployeeCode(normCode, masterCodeMap) || normCode;
  const date = normalizeDbDate(registerDate);
  if (!normCode || !date) {
    throw new Error("Employee code and register date are required to save attendance.");
  }
  const syncOpts = { dbEmployeeCode: dbCode, masterCodeMap };

  // Approved WFH ownership must not be cleared/overwritten by manual HR edits.
  let existingOwned = null;
  {
    const { data: ownershipRows, error: ownershipError } = await supabase
      .from(ATTENDANCE_REGISTER_TABLE)
      .select("employee_code,mark,mark_source,wfh_request_id")
      .eq("register_date", date)
      .in("employee_code", [...new Set([dbCode, normCode].filter(Boolean))]);
    if (ownershipError) throw ownershipError;
    existingOwned = (ownershipRows || []).find(
      (row) =>
        normalizeAttendanceEmpCode(row.employee_code) === normCode ||
        String(row.employee_code || "").trim() === dbCode
    );
    if (existingOwned && isWfhMarkSource(existingOwned.mark_source, existingOwned.wfh_request_id)) {
      throw new Error(
        "This date has an approved WFH request. Cancel or reject that request in Indus One before changing the register mark."
      );
    }
  }

  const canonical = normalizeRegisterMarkForDb(mark);
  if (!canonical) {
    // Clearing an auto WO / NH·PH cell (including display-injected ghost WO with no DB row)
    // must persist a manual blank override. Plain delete lets grid injection + auto sync
    // snap the off mark back (emp 9724 on 2026-11-21).
    await ensureAttendanceRulesLoaded(supabase);
    const existingMark = String(existingOwned?.mark ?? "").trim();
    const existingSrc = String(existingOwned?.mark_source ?? "").trim().toLowerCase();
    const clearAutoOff =
      existingMark === "WO" ||
      isRegisterNhphMark(existingMark) ||
      existingSrc === REGISTER_MARK_SOURCE_AUTO_WO ||
      existingSrc === REGISTER_MARK_SOURCE_AUTO_HOLIDAY ||
      isAutoWeekoffDate(date, null, normCode);
    if (clearAutoOff) {
      await upsertRegisterMarksBatch(
        supabase,
        [
          {
            employee_code: normCode,
            register_date: date,
            month_key: date.slice(0, 7),
            mark: null,
            mark_source: "manual",
            leave_request_id: null,
            tour_request_id: null,
            wfh_request_id: null,
            mark_remark: null,
            updated_at: new Date().toISOString(),
          },
        ],
        { masterCodeMap }
      );
      const { data: savedBlankRows, error: blankVerifyError } = await supabase
        .from(ATTENDANCE_REGISTER_TABLE)
        .select("employee_code,register_date,mark,mark_source")
        .eq("register_date", date)
        .in("employee_code", [...new Set([dbCode, normCode].filter(Boolean))]);
      if (blankVerifyError) throw blankVerifyError;
      const savedBlank = (savedBlankRows || []).find(
        (row) =>
          normalizeAttendanceEmpCode(row.employee_code) === normCode ||
          String(row.employee_code || "").trim() === dbCode
      );
      if (!savedBlank || !isManualMarkSource(savedBlank.mark_source) || normalizeRegisterMarkForDb(savedBlank.mark)) {
        throw new Error(
          "Attendance mark was not cleared. Refresh the register and try again, or check that you can edit attendance."
        );
      }
    } else {
      await deleteRegisterMarksBatch(
        supabase,
        [{ employee_code: normCode, register_date: date }],
        masterCodeMap
      );
    }
    try {
      const { reconcileLeaveBalanceForRegisterMark } = await import("./leaveManagement");
      await reconcileLeaveBalanceForRegisterMark(supabase, normCode, date, syncOpts);
    } catch (err) {
      console.warn("Leave balance sync after register mark clear failed:", err);
    }
    return;
  }
  await upsertRegisterMarksBatch(
    supabase,
    [
      {
        employee_code: normCode,
        register_date: date,
        month_key: date.slice(0, 7),
        mark: canonical,
        mark_remark: isRegisterCommentMark(canonical) ? String(markRemark || "").trim() || null : null,
        mark_source: "manual",
        leave_request_id: null,
        tour_request_id: null,
        wfh_request_id: null,
        updated_at: new Date().toISOString(),
      },
    ],
    { masterCodeMap }
  );

  const { data: savedRows, error: verifyError } = await supabase
    .from(ATTENDANCE_REGISTER_TABLE)
    .select("employee_code,register_date,mark,mark_source")
    .eq("register_date", date)
    .in("employee_code", [...new Set([dbCode, normCode].filter(Boolean))]);
  if (verifyError) {
    console.warn("[attendance-register] manual save verify failed", {
      employee_code: dbCode,
      register_date: date,
      mark: canonical,
      error: verifyError.message,
    });
    throw verifyError;
  }
  const saved = (savedRows || []).find(
    (row) =>
      normalizeAttendanceEmpCode(row.employee_code) === normCode ||
      String(row.employee_code || "").trim() === dbCode
  );
  if (!saved || normalizeRegisterMarkForDb(saved.mark) !== canonical || !isManualMarkSource(saved.mark_source)) {
    const err = new Error(
      "Attendance mark was not saved. Refresh the register and try again, or check that you can edit attendance."
    );
    console.warn("[attendance-register] manual save did not persist", {
      employee_code: dbCode,
      register_date: date,
      mark: canonical,
      saved,
    });
    throw err;
  }

  // Always recount yearly used/unused for this employee (PL→P, CL mark, clear, etc.).
  try {
    const { reconcileLeaveBalanceForRegisterMark } = await import("./leaveManagement");
    await reconcileLeaveBalanceForRegisterMark(supabase, normCode, date, syncOpts);
  } catch (err) {
    console.warn("Leave balance sync after register mark failed:", err);
  }
}

/** One-time: copy browser marks to Supabase when DB is empty for the month. */
export async function migrateLocalRegisterMarksToDb(supabase, monthKey, fromDate, toDate) {
  const local = readStoredRegisterMarks(monthKey);
  const rows = manualMarksToDbRows(local, monthKey);
  if (!rows.length) return false;
  await upsertRegisterMarksBatch(supabase, rows);
  return true;
}

export async function loadRegisterMarksForMonth(supabase, monthMeta, options = {}) {
  const { masterCodeMap = null, prefetchedRows = null, punches = [] } = options;
  const range = {
    fromDate: monthMeta.fromDate,
    toDate: monthMeta.toDate,
  };
  let data = await fetchRegisterMarksForMonth(supabase, range, {
    masterCodeMap,
    rows: prefetchedRows,
  });
  const hasDb = (data.rows || []).length > 0 || Object.keys(data.marks || {}).length > 0;
  const local = readStoredRegisterMarks(monthMeta.monthKey);
  const hasLocal = Object.keys(local).length > 0;
  if (!hasDb && hasLocal) {
    await migrateLocalRegisterMarksToDb(supabase, monthMeta.monthKey, monthMeta.fromDate, monthMeta.toDate);
    data = await fetchRegisterMarksForMonth(supabase, range, { masterCodeMap });
  } else if (hasLocal) {
    data = {
      ...data,
      marks: mergeRegisterMarksWithLocal(data.marks, local),
    };
  }

  // Same leave/tour overlay as refreshApprovedToursOnRegister — required on normal load
  // so Indus One approved leave (e.g. P/CL) overrides stored Admin marks (e.g. HD).
  try {
    if (!monthMeta?.fromDate || !monthMeta?.toDate) return data;
    const [approvedLeaveMarks, approvedWfhMarks, tourData, tourPortions] = await Promise.all([
      fetchApprovedLeaveMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate, {
        punches: punches || [],
      }),
      fetchApprovedWfhMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch((err) => {
        console.warn("WFH overlay on register load unavailable:", err?.message || err);
        return {};
      }),
      fetchApprovedTourMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate),
      fetchApprovedTourPortionsForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch((err) => {
        console.warn("Tour portion overlay on register load unavailable:", err?.message || err);
        return {};
      }),
    ]);
    const registerRows = data.rows || [];
    const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(data.marks || {}, approvedLeaveMarks, {
      punches: punches || [],
      monthKey: monthMeta.monthKey,
      registerRows,
      masterCodeMap,
    });
    const afterWfh = mergeApprovedWfhMarksIntoManualMarks(afterLeave, approvedWfhMarks, {
      punches: punches || [],
      monthKey: monthMeta.monthKey,
      registerRows,
      masterCodeMap,
    });
    const finalized = finalizeRegisterMarksAndRemarks({
      marks: afterWfh,
      remarks: data.remarks || {},
      tourData,
      registerRows,
      masterCodeMap,
      punches: punches || [],
      monthKey: monthMeta.monthKey,
      tourPortions,
    });
    return {
      ...data,
      marks: finalized.marks,
      remarks: finalized.remarks,
      markSources: dbRowsToManualMarkSources(registerRows, masterCodeMap),
    };
  } catch (err) {
    console.warn(
      "Leave/tour overlay on register load failed; using raw register marks:",
      err?.message || err
    );
    return data;
  }
}

/** Fast path: build month marks/remarks from already-fetched register rows (no extra network). */
export function buildRegisterMonthViewFromPrefetched(monthMeta, prefetchedRows, masterCodeMap = null) {
  const rows = prefetchedRows || [];
  const data = {
    rows,
    marks: dbRowsToManualMarks(rows, masterCodeMap),
    remarks: dbRowsToManualRemarks(rows, masterCodeMap),
    markSources: dbRowsToManualMarkSources(rows, masterCodeMap),
  };
  const local = readStoredRegisterMarks(monthMeta.monthKey);
  if (Object.keys(local).length) {
    data.marks = mergeRegisterMarksWithLocal(data.marks, local);
    // Browser-only overlay marks behave as Admin/manual for 3rd-Saturday editability.
    for (const [rawCode, days] of Object.entries(local || {})) {
      const code = normalizeAttendanceEmpCode(rawCode);
      if (!code) continue;
      if (!data.markSources[code]) data.markSources[code] = {};
      for (const [dayKey, mark] of Object.entries(days || {})) {
        const day = Number(dayKey);
        if (!Number.isFinite(day) || mark == null || mark === "") continue;
        if (!data.markSources[code][day]) data.markSources[code][day] = "manual";
      }
    }
  }
  return data;
}

/** Background: migrate browser-only marks to Supabase when DB month is empty. */
export async function migrateLocalRegisterMarksIfEmptyMonth(supabase, monthMeta, prefetchedRows = []) {
  const hasDb = (prefetchedRows || []).length > 0;
  const local = readStoredRegisterMarks(monthMeta.monthKey);
  if (hasDb || !Object.keys(local).length) return false;
  await migrateLocalRegisterMarksToDb(
    supabase,
    monthMeta.monthKey,
    monthMeta.fromDate,
    monthMeta.toDate
  );
  return true;
}

/**
 * Monthly attendance totals per employee (for payroll).
 * Same day grid and Total present as the Daily Attendance Register for that calendar month:
 * stored marks, approved leave, tours, punches, week-off rules, leaving dates, and holidays.
 */
export async function fetchMonthlyRegisterPayrollTotals(supabase, monthValue, { empCode = "ALL" } = {}) {
  const monthMeta = monthDateRange(monthValue);
  if (!monthMeta) return { monthMeta: null, rows: [] };

  const [
    punches,
    activeEmployees,
    inactiveEmployees,
    manualMarks,
    approvedLeaveMarks,
    approvedWfhMarks,
    tourData,
    tourPortions,
    holidayDates,
  ] = await Promise.all([
      fetchAttendancePunchesInRange(supabase, {
        fromDate: monthMeta.fromDate,
        toDate: monthMeta.toDate,
        empCode,
      }),
      fetchActiveEmployees(supabase),
      fetchInactiveEmployeesWithDateOfLeaving(supabase).catch(() => []),
      fetchRegisterMarksForMonth(supabase, {
        fromDate: monthMeta.fromDate,
        toDate: monthMeta.toDate,
      }),
      fetchApprovedLeaveMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch((err) => {
        console.warn("Payroll totals: approved leave marks unavailable", err);
        return {};
      }),
      fetchApprovedWfhMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch((err) => {
        console.warn("Payroll totals: approved WFH marks unavailable", err);
        return {};
      }),
      fetchApprovedTourMarksForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch((err) => {
        console.warn("Payroll totals: approved tour marks unavailable", err);
        return { marks: {}, remarks: {} };
      }),
      fetchApprovedTourPortionsForMonth(supabase, monthMeta.fromDate, monthMeta.toDate).catch((err) => {
        console.warn("Payroll totals: approved tour portions unavailable", err);
        return {};
      }),
      import("./nationalPublicHolidays.js")
        .then((mod) =>
          mod.fetchNationalPublicHolidayDatesInRange(supabase, monthMeta.fromDate, monthMeta.toDate)
        )
        .catch((err) => {
          console.warn("Payroll totals: holiday dates unavailable", err);
          return [];
        }),
    ]);

  const seen = new Set();
  let emps = [];
  for (const emp of [...(activeEmployees || []), ...(inactiveEmployees || [])]) {
    if (
      emp?.dateOfLeaving &&
      !isEmployeeRelevantForRegisterMonth(emp.dateOfLeaving, monthMeta.fromDate, monthMeta.toDate)
    ) {
      continue;
    }
    const code = normalizeAttendanceEmpCode(emp?.empCode);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    emps.push(emp);
  }
  const codeFilter = normalizeAttendanceEmpCode(empCode);
  if (codeFilter && String(empCode || "").trim().toUpperCase() !== "ALL") {
    emps = emps.filter((e) => e.empCode === codeFilter);
  }

  const registerRows = manualMarks.rows || [];
  const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(manualMarks.marks || {}, approvedLeaveMarks, {
    punches,
    monthKey: monthMeta.monthKey,
    registerRows,
  });
  const afterWfh = mergeApprovedWfhMarksIntoManualMarks(afterLeave, approvedWfhMarks, {
    punches,
    monthKey: monthMeta.monthKey,
    registerRows,
  });
  const finalized = finalizeRegisterMarksAndRemarks({
    marks: afterWfh,
    remarks: manualMarks.remarks || {},
    tourData,
    registerRows,
    punches,
    monthKey: monthMeta.monthKey,
    tourPortions,
  });
  const holidaySet = new Set((holidayDates || []).map((d) => String(d || "").slice(0, 10)).filter(Boolean));

  const { rows, daysInMonth } = buildMonthlyRegisterGrid(punches, emps, {
    year: monthMeta.year,
    month: monthMeta.month,
    manualMarks: finalized.marks || {},
    markSources: manualMarks.markSources || {},
    applyLeavingDisplay: true,
  });

  const withSummary = attachRegisterRowSummaries(rows, finalized.marks || {}, daysInMonth, {
    year: monthMeta.year,
    month: monthMeta.month,
    holidayDates: holidaySet,
    markSources: manualMarks.markSources || {},
    // Payroll uses this path: regularised LWP is paid via next-month Unpaid/Paid arrears.
    excludeLwpRegularisationFromPresent: true,
    punchByEmpDate: buildPunchLookupByEmpDate(punches),
  });

  return {
    monthMeta,
    daysInMonth,
    rows: withSummary.map((row) => ({
      empCode: row.empCode,
      employeeId: row.employeeId,
      employeeName: row.employeeName,
      department: row.department,
      designation: row.designation,
      dateOfJoining: row.dateOfJoining || "",
      summary: row.summary,
      dayMarks: row.dayMarks,
    })),
  };
}

/**
 * From this month on, P / P(OD) / tour / HD worked on a WO or NH/PH date is not
 * counted in Total present — the day is credited as WO / NH/PH (C/O earning is unchanged).
 * Sunday work (P on Sunday WO) therefore adds 0 to Total present.
 * Earlier months keep the old totals.
 *
 * Exception — Dahej-HR: work on a weekly off still counts in Total present (31-day
 * months stay full when every day is worked). C/O earning is unchanged (still WO days).
 */
export const OFF_DAY_WORK_EXCLUDED_FROM_PRESENT_START_MONTH = "2026-10";
const OFF_DAY_WORK_MARKS = new Set(["P", "P(OD)", "T", "HD"]);

/** Total present only: Dahej-HR keeps P/P(OD) credit on weekly offs (department key, no emp codes). */
export function offDayWorkCountsTowardPresent(department) {
  return ruleDepartmentKey(department) === "dahej-hr";
}

function isOffDayWorkExcludedFromPresentMonth(year, month) {
  if (!year || !month) return false;
  return monthKeyFromParts(year, month) >= OFF_DAY_WORK_EXCLUDED_FROM_PRESENT_START_MONTH;
}

function totalPresentCreditMark(mark, { year, month, day, department, employeeCode = null, holidayDates }) {
  if (!OFF_DAY_WORK_MARKS.has(String(mark ?? "").trim())) return mark;
  const iso = registerDateFromDay(monthKeyFromParts(year, month), day);
  if (!iso) return mark;
  if (holidayDates?.has(iso) && isAutoHolidayFor(iso, { employeeCode, department })) return REGISTER_MARK_NHPH;
  // Dahej-HR: keep present credit on WO work days (C/O still uses weekly-off rules).
  if (offDayWorkCountsTowardPresent(department)) return mark;
  if (isWeeklyOffDate(iso, department, employeeCode)) return "WO";
  return mark;
}

export function computeEmployeeRegisterSummary(
  row,
  manualMarksForEmp = {},
  daysInMonth,
  {
    year,
    month,
    holidayDates = null,
    markSourcesForEmp = null,
    excludeLwpRegularisationFromPresent = false,
    punchByEmpDate = null,
  } = {}
) {
  const summary = { leave: 0, weekoff: 0, appliedWo: 0, nhph: 0, ot: 0, wfh: 0, lwp: 0, totalPresent: 0 };
  const excludeOffDayWork = isOffDayWorkExcludedFromPresentMonth(year, month);
  const dateOfJoining = resolveEmployeeDateOfJoining(row);
  const empCode = normalizeAttendanceEmpCode(row.empCode);
  for (let day = 1; day <= daysInMonth; day += 1) {
    const mark = row.dayMarks[day] || "";
    const iso = year && month ? registerDateFromDay(monthKeyFromParts(year, month), day) : "";
    // Pre-DOJ days never count (WO / NH·PH and any leftover marks).
    if (dateOfJoining && iso && isRegisterDayBeforeJoining(iso, dateOfJoining)) {
      continue;
    }
    const punchCount = iso
      ? Number(punchByEmpDate?.get?.(`${empCode}|${iso}`)?.punchCount ?? 0)
      : 0;
    const cellCtx = {
      year,
      month,
      day,
      department: row.department,
      employeeCode: row.empCode || null,
      holidayDates,
      dateOfJoining,
      markSource: markSourcesForEmp?.[day] ?? markSourcesForEmp?.[String(day)] ?? null,
      excludeLwpRegularisationFromPresent,
      punchCount,
    };
    const presentMark = excludeOffDayWork
      ? totalPresentCreditMark(mark, { ...cellCtx, holidayDates })
      : mark;
    summary.totalPresent += registerPresentDaySummaryCreditForCell(presentMark, cellCtx);
    summary.leave += registerSummaryLeaveCreditForCell(mark, cellCtx);
    summary.wfh += registerSummaryWfhCredit(mark);
    summary.lwp += registerSummaryLwpCredit(mark);
    if (mark === "WO") {
      summary.weekoff += 1;
      if (manualMarksForEmp[day] === "WO") summary.appliedWo += 1;
    }
    if (isRegisterNhphMark(mark)) summary.nhph += 1;
  }
  return summary;
}

export function attachRegisterRowSummaries(
  rows,
  manualMarks,
  daysInMonth,
  {
    year,
    month,
    holidayDates = null,
    markSources = null,
    excludeLwpRegularisationFromPresent = false,
    punchByEmpDate = null,
  } = {}
) {
  return rows.map((row) => ({
    ...row,
    summary: computeEmployeeRegisterSummary(row, manualMarks[row.empCode] || {}, daysInMonth, {
      year,
      month,
      holidayDates,
      markSourcesForEmp: markSources?.[row.empCode] || null,
      excludeLwpRegularisationFromPresent,
      punchByEmpDate,
    }),
  }));
}

export function computeRegisterSummaryFooter(rows) {
  const footer = { leave: 0, weekoff: 0, appliedWo: 0, nhph: 0, ot: 0, wfh: 0, lwp: 0, totalPresent: 0 };
  for (const row of rows) {
    const s = row.summary;
    if (!s) continue;
    footer.leave += s.leave;
    footer.weekoff += s.weekoff;
    footer.appliedWo += s.appliedWo;
    footer.nhph += s.nhph;
    footer.ot += s.ot;
    footer.wfh += s.wfh ?? 0;
    footer.lwp += s.lwp ?? 0;
    footer.totalPresent += s.totalPresent;
  }
  return footer;
}

/** Off-day marks that Admin may replace in the Daily Register without Override. */
function isRegisterBulkFreelyReplaceableMark(mark) {
  const m = normalizeRegisterMarkForDb(mark) || String(mark ?? "").trim();
  return m === "WO" || isRegisterNhphMark(m);
}

export function applyBulkRegisterMarks(manualMarks, gridRows, { empCodes, dayFrom, dayTo, mark, overwrite = false }) {
  const next = { ...manualMarks };
  const rowByCode = new Map(
    gridRows.map((r) => [normalizeAttendanceEmpCode(r.empCode), r])
  );
  const clearMark = mark == null || mark === "";

  for (const rawCode of empCodes) {
    const code = normalizeAttendanceEmpCode(rawCode);
    if (!code || !rowByCode.has(code)) continue;
    const empMarks = { ...(next[code] || {}) };
    const rowMarks = rowByCode.get(code)?.dayMarks || {};

    for (let day = dayFrom; day <= dayTo; day += 1) {
      const manualCurrent = empMarks[day] || "";
      const displayed = rowMarks[day] || "";
      const current = manualCurrent || displayed;
      // Blank and WO / NH·PH may always be replaced; other marks need Override.
      if (!overwrite && current !== "" && !isRegisterBulkFreelyReplaceableMark(current)) {
        continue;
      }
      if (clearMark) {
        delete empMarks[day];
      } else {
        empMarks[day] = mark;
      }
    }

    if (Object.keys(empMarks).length) next[code] = empMarks;
    else delete next[code];
  }

  return next;
}

export function computeMonthlyRegisterKpis(rows, daysInMonth, { year = null, month = null } = {}) {
  const totals = { P: 0, L: 0, WO: 0, [REGISTER_MARK_NHPH]: 0, blank: 0 };
  const y = Number(year);
  const m = Number(month);
  const hasYm = Number.isFinite(y) && m >= 1 && m <= 12;
  for (const row of rows) {
    const dateOfJoining = normalizeDbDate(row.dateOfJoining) || "";
    for (let day = 1; day <= daysInMonth; day += 1) {
      if (hasYm && dateOfJoining) {
        const iso = registerDateFromDay(monthKeyFromParts(y, m), day);
        if (iso && isRegisterDayBeforeJoining(iso, dateOfJoining)) continue;
      }
      const mark = row.dayMarks[day] || "";
      if (mark === "P" || mark === "P(OD)") totals.P += 1;
      else if (mark === "WO") totals.WO += 1;
      else if (isRegisterNhphMark(mark)) totals[REGISTER_MARK_NHPH] += 1;
      else if (isRegisterSummaryLeaveMark(mark)) totals.L += registerSummaryLeaveCredit(mark);
      else if (!mark) totals.blank += 1;
      else totals.blank += 1;
    }
  }
  totals.leave = totals.L;
  return totals;
}

export function getRegisterSummaryCount(kpis, row) {
  if (row.key === "leave") return kpis.leave ?? 0;
  return kpis[row.key] ?? 0;
}

const REGISTER_SUMMARY_HEADERS = ["Leave", "Weekoff", "Applied WO", "NH/PH", "OT", "WFH", "LWP", "Total present"];

function summaryCellsForRow(row) {
  const s = row.summary || {};
  return [
    s.leave ?? 0,
    s.weekoff ?? 0,
    s.appliedWo ?? 0,
    s.nhph ?? 0,
    s.ot ?? 0,
    s.wfh ?? 0,
    s.lwp ?? 0,
    s.totalPresent ?? 0,
  ];
}

function summaryFooterCells(footer) {
  return [
    footer.leave,
    footer.weekoff,
    footer.appliedWo,
    footer.nhph,
    footer.ot,
    footer.wfh ?? 0,
    footer.lwp ?? 0,
    footer.totalPresent,
  ];
}

export const REGISTER_EMPLOYEE_SORT_KEYS = new Set([
  "employeeId",
  "empCode",
  "employeeName",
  "department",
  "designation",
]);

/** Sort register grid rows by fixed employee columns (Machine ID, code, name, dept, designation). */
export function compareRegisterEmployeeSort(a, b, field, direction = "asc") {
  if (!REGISTER_EMPLOYEE_SORT_KEYS.has(field)) return 0;
  const asc = direction === "asc";
  const mul = asc ? 1 : -1;
  if (field === "empCode") {
    return (
      mul *
      String(a?.empCode ?? "").localeCompare(String(b?.empCode ?? ""), undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );
  }
  const as = String(a?.[field] ?? "").toLowerCase();
  const bs = String(b?.[field] ?? "").toLowerCase();
  if (as === bs) return 0;
  return as < bs ? -mul : mul;
}

export function sortRegisterEmployeeRows(rows, field, direction = "asc") {
  if (!field || !REGISTER_EMPLOYEE_SORT_KEYS.has(field)) return rows || [];
  return [...(rows || [])].sort((a, b) => compareRegisterEmployeeSort(a, b, field, direction));
}

export function buildMonthlyRegisterCsv(rows, daysInMonth, monthKey) {
  const dayHeaders = monthKey ? registerDayExportHeaders(monthKey, daysInMonth) : [];
  const header = [
    "S.No",
    "Machine ID",
    "Employee code",
    "Employee Name",
    "Department",
    "Designation",
    ...(dayHeaders.length ? dayHeaders : Array.from({ length: daysInMonth }, (_, i) => `d${i + 1}`)),
    ...REGISTER_SUMMARY_HEADERS,
  ];
  const lines = rows.map((row, rowIdx) => {
    const days = Array.from({ length: daysInMonth }, (_, i) => row.dayMarks[i + 1] || "");
    return [
      rowIdx + 1,
      row.employeeId,
      row.empCode,
      row.employeeName,
      row.department || "",
      row.designation || "",
      ...days,
      ...summaryCellsForRow(row),
    ]
      .map(csvEscape)
      .join(",");
  });
  const footer = computeRegisterSummaryFooter(rows);
  const footerLine = ["Total", "", "", "", "", "", ...Array(daysInMonth).fill(""), ...summaryFooterCells(footer)]
    .map(csvEscape)
    .join(",");
  return [header.map(csvEscape).join(","), ...lines, footerLine].join("\r\n");
}

/** Map `${empCode}|${isoDate}` → punch in/out / hours / count for register cells. */
export function buildPunchLookupByEmpDate(punches) {
  const map = new Map();
  for (const row of pairPunchesToDailyRows(punches || [])) {
    const empCode = normalizeAttendanceEmpCode(row.empCode);
    const punchDate = normalizeDbDate(row.punchDate);
    if (!empCode || !punchDate) continue;
    map.set(`${empCode}|${punchDate}`, {
      punchIn: row.punchIn || "",
      punchOut: row.punchOut || "",
      workedHours: row.workedHours || "",
      workedMinutes: row.workedMinutes,
      punchInStatus: row.punchInStatus || "",
      punchCount: Number(row.punchCount) || 0,
    });
  }
  return map;
}

/** Excel fill for late punch-in only. */
const REGISTER_EXPORT_FILL_LATE_PUNCH_IN = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFFEE2E2" },
};

/** Excel fill for Tour (T) and Present on Duty P(OD) — same color. */
const REGISTER_EXPORT_FILL_TOUR_OR_POD = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFCCFBF1" },
};

/** @returns {"latePunchIn"|"tourOrPod"|"podPunchCombined"|"halfDayLeave"|""} */
export function registerExportDayCellTone(mark, punchInfo) {
  const m = String(mark || "").trim();
  if (!m) return "";

  if (isRegisterPodPunchCombinedMark(m) || isRegisterCoPunchCombinedMark(m)) {
    return "podPunchCombined";
  }
  if (isRegisterPodOrTourMark(m) && punchInfo?.punchIn) return "podPunchCombined";
  if (isRegisterCoMark(m) && punchInfo?.punchIn) return "podPunchCombined";
  if (isRegisterCompositeHalfDayMark(m)) return "halfDayLeave";
  if (m === "T" || m === "P(OD)") return "tourOrPod";

  if (m !== "P" || !punchInfo) return "";
  if (String(punchInfo.punchInStatus || "").toLowerCase() === "late") return "latePunchIn";
  return "";
}

const REGISTER_EXPORT_FILL_POD_PUNCH = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFE9D5FF" },
};

const REGISTER_EXPORT_FILL_HALF_DAY_LEAVE = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFFECACA" },
};

function applyRegisterExportCellStyle(cell, tone) {
  if (tone === "latePunchIn") {
    cell.fill = REGISTER_EXPORT_FILL_LATE_PUNCH_IN;
    cell.font = { color: { argb: "FF991B1B" } };
    return;
  }
  if (tone === "podPunchCombined") {
    cell.fill = REGISTER_EXPORT_FILL_POD_PUNCH;
    cell.font = { color: { argb: "FF6B21A8" } };
    return;
  }
  if (tone === "halfDayLeave") {
    cell.fill = REGISTER_EXPORT_FILL_HALF_DAY_LEAVE;
    cell.font = { color: { argb: "FF991B1B" } };
    return;
  }
  if (tone === "tourOrPod") {
    cell.fill = REGISTER_EXPORT_FILL_TOUR_OR_POD;
    cell.font = { color: { argb: "FF0F766E" } };
  }
}

/** @deprecated Use registerExportDayCellTone */
export function registerExportPunchCellTone(mark, punchInfo) {
  return registerExportDayCellTone(mark, punchInfo);
}

function applyRegisterExportPunchCellStyle(cell, tone) {
  applyRegisterExportCellStyle(cell, tone);
}

function formatRegisterExportWorkedHours(punchInfo) {
  if (!punchInfo) return "—";
  const minutes = punchInfo.workedMinutes;
  if (minutes != null && Number.isFinite(minutes) && minutes >= 0) {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    if (h === 0) return `${m}m`;
    return `${h}h ${String(m).padStart(2, "0")}m`;
  }
  const label = String(punchInfo.workedHours || "").trim();
  if (!label || label === "—") return "—";
  const match = label.match(/^(\d+)h\s+(\d+)m$/);
  if (match) return `${match[1]}h ${String(match[2]).padStart(2, "0")}m`;
  return label;
}

/** Day cell for register export when punch detail is requested (mark P + in/out/hrs). */
export function formatRegisterDayExportCell(mark, punchInfo) {
  const m = String(mark || "").trim();
  if (!m) return "";
  if (m !== "P") return m;
  if (!punchInfo) return m;
  return [
    m,
    `In : ${punchInfo.punchIn || "—"}`,
    `Out : ${punchInfo.punchOut || "—"}`,
    `Hrs: ${formatRegisterExportWorkedHours(punchInfo)}`,
  ].join("\r\n");
}

function resolveRegisterExportDayCell(row, day, monthKey, punchByEmpDate, { includePunchDetail = false } = {}) {
  const mark = String(row.dayMarks?.[day] || "").trim();
  if (!mark) return "";
  const iso = registerDateFromDay(monthKey, day);
  const empCode = normalizeAttendanceEmpCode(row.empCode);
  const punchInfo =
    iso && empCode && punchByEmpDate ? punchByEmpDate.get(`${empCode}|${iso}`) : null;
  const displayMark = resolveRegisterCellDisplayMark(mark, punchInfo, {
    employeeCode: empCode,
    department: row.department,
    onDate: iso,
  });
  const exportMark = registerMarkDisplayValue(displayMark);
  if (exportMark === "-") return "";
  if (
    isRegisterPodPunchCombinedMark(displayMark) ||
    isRegisterCoPunchCombinedMark(displayMark) ||
    isRegisterCompositeHalfDayMark(displayMark)
  ) {
    return exportMark;
  }
  if (!includePunchDetail || !punchByEmpDate || mark !== "P") return exportMark;
  if (!iso || !empCode) return mark;
  return formatRegisterDayExportCell(mark, punchInfo);
}

async function downloadMonthlyRegisterExcelWithPunchWrap(rows, daysInMonth, monthKey, punchByEmpDate, fileName) {
  const ExcelJS = (await import("exceljs")).default;
  const dayHeaders = registerDayExportHeaders(monthKey, daysInMonth);
  const header = [
    "S.No",
    "Machine ID",
    "Employee code",
    "Employee Name",
    "Department",
    "Designation",
    ...dayHeaders,
    ...REGISTER_SUMMARY_HEADERS,
  ];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Register");
  const headerRow = ws.addRow(header);
  headerRow.font = { bold: true };
  headerRow.alignment = { vertical: "middle", horizontal: "center", wrapText: true };

  const dayColStart = REGISTER_EXPORT_DAY_COL_OFFSET + 1;

  rows.forEach((row, rowIdx) => {
    const excelRow = ws.addRow([
      rowIdx + 1,
      row.employeeId,
      row.empCode,
      row.employeeName,
      row.department || "",
      row.designation || "",
      ...Array.from({ length: daysInMonth }, (_, i) =>
        resolveRegisterExportDayCell(row, i + 1, monthKey, punchByEmpDate, {
          includePunchDetail: true,
        })
      ),
      ...summaryCellsForRow(row),
    ]);
    excelRow.height = 62;
    for (let day = 1; day <= daysInMonth; day += 1) {
      const cell = excelRow.getCell(dayColStart + day - 1);
      cell.alignment = { vertical: "top", wrapText: true };
      const dayMark = row.dayMarks?.[day];
      const iso = registerDateFromDay(monthKey, day);
      const empCode = normalizeAttendanceEmpCode(row.empCode);
      const punchInfo =
        iso && empCode && punchByEmpDate ? punchByEmpDate.get(`${empCode}|${iso}`) : null;
      const displayMark = resolveRegisterCellDisplayMark(dayMark, punchInfo, {
        employeeCode: empCode,
        department: row.department,
        onDate: iso,
      });
      const tone = registerExportDayCellTone(displayMark, punchInfo);
      if (tone) applyRegisterExportCellStyle(cell, tone);
      const comment = String(row.dayRemarks?.[day] || "").trim();
      if (comment && isRegisterCommentMark(dayMark)) {
        cell.note = comment;
      }
    }
  });

  const footer = computeRegisterSummaryFooter(rows);
  const footerRow = ws.addRow(["Total", "", "", "", "", "", ...Array(daysInMonth).fill(""), ...summaryFooterCells(footer)]);
  footerRow.font = { bold: true };

  ws.columns = [
    { width: 6 },
    { width: 12 },
    { width: 14 },
    { width: 22 },
    { width: 16 },
    { width: 18 },
    ...Array.from({ length: daysInMonth }, () => ({ width: 14 })),
    ...Array.from({ length: REGISTER_SUMMARY_HEADERS.length }, () => ({ width: 12 })),
  ];

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export async function downloadMonthlyRegisterExcel(rows, daysInMonth, monthKey, options = {}) {
  const XLSX = await import("xlsx");
  const punchByEmpDate = options.punchByEmpDate || null;
  const includePunchDetail = Boolean(options.includePunchDetail);
  const fileName =
    options.fileName ||
    (includePunchDetail
      ? `daily-attendance-register-with-punch-${monthKey}.xlsx`
      : `daily-attendance-register-${monthKey}.xlsx`);

  if (includePunchDetail && punchByEmpDate) {
    await downloadMonthlyRegisterExcelWithPunchWrap(rows, daysInMonth, monthKey, punchByEmpDate, fileName);
    return;
  }

  const dayHeaders = registerDayExportHeaders(monthKey, daysInMonth);
  const header = [
    "S.No",
    "Machine ID",
    "Employee code",
    "Employee Name",
    "Department",
    "Designation",
    ...dayHeaders,
    ...REGISTER_SUMMARY_HEADERS,
  ];
  const data = rows.map((row, rowIdx) => [
    rowIdx + 1,
    row.employeeId,
    row.empCode,
    row.employeeName,
    row.department || "",
    row.designation || "",
    ...Array.from({ length: daysInMonth }, (_, i) =>
      resolveRegisterExportDayCell(row, i + 1, monthKey, punchByEmpDate, {
        includePunchDetail: false,
      })
    ),
    ...summaryCellsForRow(row),
  ]);
  const footer = computeRegisterSummaryFooter(rows);
  data.push(["Total", "", "", "", "", "", ...Array(daysInMonth).fill(""), ...summaryFooterCells(footer)]);
  const ws = XLSX.utils.aoa_to_sheet([header, ...data]);
  rows.forEach((row, rowIdx) => {
    const dayRemarks = row.dayRemarks || {};
    for (let day = 1; day <= daysInMonth; day += 1) {
      const comment = String(dayRemarks[day] || "").trim();
      if (!comment) continue;
      const dayMark = row.dayMarks?.[day];
      if (!isRegisterCommentMark(dayMark)) continue;
      const excelRowIndex = rowIdx + 1;
      const excelColIndex = REGISTER_EXPORT_DAY_COL_OFFSET + (day - 1);
      const cellAddress = XLSX.utils.encode_cell({ r: excelRowIndex, c: excelColIndex });
      if (!ws[cellAddress]) ws[cellAddress] = { v: registerMarkDisplayValue(dayMark), t: "s" };
      if (!ws[cellAddress].c) ws[cellAddress].c = [];
      ws[cellAddress].c.hidden = true;
      ws[cellAddress].c.push({ a: "INDUS OS", t: comment });
    }
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Register");
  XLSX.writeFile(wb, fileName);
}

/** Full row including JSON payload (sync / export). */
const PUNCH_SELECT =
  "id,punch_key,employee_code,employee_name,punch_date,punch_time,device_name,direction,status,synced_at,source_payload";

/** Fast list query — no source_payload (large jsonb). */
export const PUNCH_LIST_SELECT =
  "id,punch_key,employee_code,employee_name,punch_date,punch_time,device_name,direction,status,synced_at";

export function normalizeDbDate(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const slash = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (slash) {
    const [, dd, mm, yyyy] = slash;
    return `${yyyy}-${mm}-${dd}`;
  }
  const dash = raw.match(/^(\d{2})-(\d{2})-(\d{4})/);
  if (dash) {
    const [, dd, mm, yyyy] = dash;
    return `${yyyy}-${mm}-${dd}`;
  }
  const isoPrefix = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoPrefix) return `${isoPrefix[1]}-${isoPrefix[2]}-${isoPrefix[3]}`;
  return null;
}

export function normalizeDbTime(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/\b(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return `${match[1]}:${match[2]}:${match[3] || "00"}`;
}

export function mapDbPunchToViewRow(row) {
  const sourcePunchDate = row.source_payload?.PunchDate || row.source_payload?.PunchDateTime || "";
  const punchTime = row.punch_time || normalizeDbTime(sourcePunchDate) || normalizeDbTime(row.punch_date);
  return {
    id: row.id || row.punch_key,
    punchKey: row.punch_key || "",
    empCode: normalizeAttendanceEmpCode(row.employee_code),
    employeeName: row.employee_name || "",
    punchDate: row.punch_date || "",
    punchTime: punchTime ? String(punchTime).slice(0, 5) : "",
    deviceName: row.device_name || "",
    direction: row.direction || "",
    status: row.status || "",
    syncedAt: row.synced_at || "",
  };
}

export function isoDateToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function isoDateDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function readStoredShiftTimes() {
  try {
    return {
      expectedIn: localStorage.getItem(STORAGE_KEYS.expectedIn) || "09:00",
      expectedOut: localStorage.getItem(STORAGE_KEYS.expectedOut) || "18:00",
    };
  } catch {
    return { expectedIn: "09:00", expectedOut: "18:00" };
  }
}

export function writeStoredShiftTimes({ expectedIn, expectedOut }) {
  try {
    if (expectedIn) localStorage.setItem(STORAGE_KEYS.expectedIn, expectedIn);
    if (expectedOut) localStorage.setItem(STORAGE_KEYS.expectedOut, expectedOut);
  } catch {
    /* ignore */
  }
}

export function normalizeDirection(value) {
  const v = String(value || "")
    .trim()
    .toLowerCase();
  if (["in", "i", "1", "punch in", "punchin"].includes(v)) return "in";
  if (["out", "o", "0", "punch out", "punchout"].includes(v)) return "out";
  return "";
}

export function formatWorkedMinutes(minutes) {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return "—";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/** Standard day: 8.5h minimum; above 9h flagged as long day (reports / analytics). */
export const WORKING_HOURS_SHORT_THRESHOLD_MIN = 8.5 * 60;
export const WORKING_HOURS_LONG_THRESHOLD_MIN = 9 * 60;

/** @returns {"short"|"long"|""} */
export function workingHoursHighlightTone(workedMinutes) {
  if (workedMinutes == null || !Number.isFinite(workedMinutes)) return "";
  if (workedMinutes < WORKING_HOURS_SHORT_THRESHOLD_MIN) return "short";
  if (workedMinutes > WORKING_HOURS_LONG_THRESHOLD_MIN) return "long";
  return "";
}

export function workingHoursRowClass(workedMinutes) {
  const tone = workingHoursHighlightTone(workedMinutes);
  if (tone === "short") return "bg-red-100 text-red-950";
  if (tone === "long") return "bg-amber-100 text-amber-950";
  return "";
}

export function weekdayShort(isoDate) {
  if (!isoDate) return "";
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-IN", { weekday: "short" });
}

export function enumerateDates(fromDate, toDate) {
  const from = normalizeDbDate(fromDate);
  const to = normalizeDbDate(toDate);
  if (!from || !to || from > to) return [];
  const out = [];
  const cur = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  while (cur <= end) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, "0");
    const d = String(cur.getDate()).padStart(2, "0");
    out.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

/**
 * True when the date is a sandwichable off for leave gap-fill:
 * Sunday / 3rd Saturday (default weekoff) or a configured NH/PH date.
 * Matches DB admin_leave_date_is_sandwichable_off for within-request overlay.
 */
export function isLeaveSandwichableOffDate(isoDate, holidayDates = null) {
  if (isDefaultWeekoffDate(isoDate)) return true;
  if (!holidayDates) return false;
  const iso = normalizeDbDate(isoDate);
  if (!iso) return false;
  if (holidayDates instanceof Set) return holidayDates.has(iso);
  if (Array.isArray(holidayDates)) return holidayDates.map(normalizeDbDate).includes(iso);
  return false;
}

/**
 * Flanking working-day mark/punch that must block sandwiching a week-off (WO).
 * Matches DB admin_leave_date_blocks_wo_sandwich: half-day / P/PL|P/SL|P/CL,
 * machine punch, or P(OD) (incl. P(OD)+P). Does not alter NH/PH sandwich.
 */
export function registerMarkBlocksWoSandwich(mark, markSource = null) {
  const m = String(mark ?? "").trim();
  if (!m) return false;
  // Half-day leave composites — e.g. emp 8680 on 2026-10-10 P/PL before Sunday WO
  if (m === "HD" || m === "P/PL" || m === "P/CL" || m === "P/SL") return true;
  if (m === "PL/P" || m === "CL/P" || m === "SL/P") return true;
  // P(OD) and P(OD)+P combined display marks
  if (m === "P(OD)" || isRegisterPodPunchCombinedMark(m)) return true;
  // Machine punch (punch-sourced Present) — not bare manual P
  if (isPunchMarkSource(m, markSource)) return true;
  return false;
}

/**
 * Monday-side composites that still allow WO sandwich when the other flank is full-day CO.
 * Covers P/OD, Leave/OD, OD/Leave, P/Leave and equivalent stored/display forms
 * (P(OD), P(OD)+P, P(OD)/PL|CL|SL, P/PL|CL|SL, leave-first mirrors, HD, T).
 */
export function isCoPairedSandwichCompositeMark(mark) {
  const m = String(mark ?? "").trim();
  if (!m) return false;
  if (m === "HD" || m === "P/PL" || m === "P/CL" || m === "P/SL") return true;
  if (m === "PL/P" || m === "CL/P" || m === "SL/P") return true;
  if (m === "P(OD)" || m === "T" || isRegisterPodPunchCombinedMark(m)) return true;
  if (canonicalTourLeaveCompositeMark(m)) return true;
  return false;
}

/**
 * Pair-aware WO sandwich flank check. Same as OR of {@link registerMarkBlocksWoSandwich},
 * except full-day CO on one flank + P/OD|Leave/OD|OD/Leave|P/Leave composite on the
 * other does not block (Sat CO … Sun WO … Mon composite — existing sandwich still applies).
 * All other flank combinations keep the prior block rules unchanged.
 */
export function registerFlanksBlockWoSandwich(
  leftMark,
  leftSource = null,
  rightMark,
  rightSource = null
) {
  if (isRegisterCoMark(leftMark) && isCoPairedSandwichCompositeMark(rightMark)) return false;
  if (isRegisterCoMark(rightMark) && isCoPairedSandwichCompositeMark(leftMark)) return false;
  return (
    registerMarkBlocksWoSandwich(leftMark, leftSource) ||
    registerMarkBlocksWoSandwich(rightMark, rightSource)
  );
}

/**
 * True when `iso` is a weekoff/NH·PH strictly between the first and last working
 * day of a leave request (a sandwich fill day — not an approved leave endpoint).
 */
export function isStrictLeaveSandwichOffDate(iso, fromDate, toDate, holidayDates = null) {
  const day = normalizeDbDate(iso);
  const reqFrom = normalizeDbDate(fromDate);
  const reqTo = normalizeDbDate(toDate);
  if (!day || !reqFrom || !reqTo) return false;
  if (!isLeaveSandwichableOffDate(day, holidayDates)) return false;
  const anchors = enumerateDates(reqFrom, reqTo).filter(
    (d) => !isLeaveSandwichableOffDate(d, holidayDates)
  );
  if (anchors.length < 2) return false;
  return day > anchors[0] && day < anchors[anchors.length - 1];
}

/**
 * Calendar days of an approved leave request to show on the Daily Attendance Register.
 * Full-day leave: every date from→to (including weekly off / 3rd Saturday / NH·PH in range).
 * Half-day leave: working-day anchors only (same as sandwich policy — no off-day fill).
 * Does not change leave-balance sandwich counting (`enumerateLeaveDatesWithSandwich`).
 *
 * @param {string} fromDate
 * @param {string} toDate
 * @param {{
 *   monthFrom?: string,
 *   monthTo?: string,
 *   halfDay?: boolean,
 *   days?: number,
 *   holidayDates?: Set<string>|string[],
 * }} [options]
 */
export function enumerateApprovedLeaveRegisterDates(fromDate, toDate, options = {}) {
  const reqFrom = normalizeDbDate(fromDate);
  const reqTo = normalizeDbDate(toDate);
  if (!reqFrom || !reqTo) return [];
  const monthFrom = normalizeDbDate(options?.monthFrom) || reqFrom;
  const monthTo = normalizeDbDate(options?.monthTo) || reqTo;
  const windowFrom = reqFrom < monthFrom ? monthFrom : reqFrom;
  const windowTo = reqTo > monthTo ? monthTo : reqTo;
  if (windowFrom > windowTo) return [];
  const halfDay = Boolean(options?.halfDay) || Number(options?.days) === 0.5;
  if (halfDay) {
    return enumerateLeaveDatesWithSandwich(reqFrom, reqTo, {
      halfDay: true,
      days: options?.days,
      holidayDates: options?.holidayDates ?? null,
    }).filter((iso) => iso >= windowFrom && iso <= windowTo);
  }
  return enumerateDates(windowFrom, windowTo);
}

/**
 * Leave attendance dates mirroring DB sandwich policy (within-request):
 * include all non-off days, plus WO / NH·PH strictly between the first and last
 * leave working day — unless either side is a half-day leave (no sandwich).
 * WO is also skipped when either flanking working day blocks sandwich
 * (half-day / P/PL|P/SL|P/CL / punch / P(OD)), unless {@link blocksWoSandwichPair}
 * allows the Sat-CO + Mon composite exception.
 *
 * @param {string} fromDate
 * @param {string} toDate
 * @param {{
 *   halfDay?: boolean,
 *   days?: number,
 *   holidayDates?: Set<string>|string[],
 *   blocksWoSandwichAnchor?: (iso: string) => boolean,
 *   blocksWoSandwichPair?: (amin: string, amax: string) => boolean,
 * }} [options]
 */
export function enumerateLeaveDatesWithSandwich(fromDate, toDate, options = {}) {
  const all = enumerateDates(fromDate, toDate);
  if (!all.length) return [];
  const halfDay = Boolean(options?.halfDay) || Number(options?.days) === 0.5;
  const holidayDates = options?.holidayDates ?? null;
  const isOff = (iso) => isLeaveSandwichableOffDate(iso, holidayDates);
  const anchors = all.filter((iso) => !isOff(iso));
  if (!anchors.length) return [];
  // Half-day leave never sandwiches a week-off / holiday (matches admin_leave_working_dates).
  if (halfDay) return anchors;
  const amin = anchors[0];
  const amax = anchors[anchors.length - 1];
  const blockWo =
    typeof options?.blocksWoSandwichPair === "function"
      ? Boolean(options.blocksWoSandwichPair(amin, amax))
      : typeof options?.blocksWoSandwichAnchor === "function" &&
        (Boolean(options.blocksWoSandwichAnchor(amin)) ||
          Boolean(options.blocksWoSandwichAnchor(amax)));
  return all.filter((iso) => {
    if (!isOff(iso)) return true;
    if (!(iso > amin && iso < amax)) return false;
    // WO between anchors: skip when flanks block (punch / half-day / P(OD) / P/*).
    if (blockWo && isDefaultWeekoffDate(iso)) return false;
    return true;
  });
}

/** Count of leave days including sandwiched WO / NH·PH (full-day requests). */
export function countLeaveDaysWithSandwich(fromDate, toDate, options = {}) {
  if (Boolean(options?.halfDay) || Number(options?.days) === 0.5) {
    return 0.5;
  }
  return enumerateLeaveDatesWithSandwich(fromDate, toDate, options).length;
}

/** True when an approved leave request is half-day (days = 0.5). */
export function isHalfDayLeaveRequest(req) {
  return Number(req?.days) === 0.5;
}

export function comparePunchInStatus(punchIn, expectedIn, graceMinutes = 0) {
  const inMin = timeToMinutes(punchIn);
  const expMin = timeToMinutes(expectedIn);
  if (inMin == null || expMin == null) return "—";
  return inMin > expMin + (Number(graceMinutes) || 0) ? "Late" : "On time";
}

export function comparePunchOutStatus(punchOut, expectedOut) {
  const outMin = timeToMinutes(punchOut);
  const expMin = timeToMinutes(expectedOut);
  if (outMin == null || expMin == null) return "—";
  if (outMin < expMin) return "Early";
  if (outMin > expMin) return "Late";
  return "On time";
}

function sortPunchesByTime(punches) {
  return [...punches].sort((a, b) => {
    const ta = timeToMinutes(a.punchTime) ?? 0;
    const tb = timeToMinutes(b.punchTime) ?? 0;
    return ta - tb;
  });
}

function pickInOutTimes(sortedPunches) {
  let punchIn = "";
  let punchOut = "";
  let incomplete = false;
  const remarks = [];

  if (sortedPunches.length === 1) {
    punchIn = sortedPunches[0].punchTime;
    incomplete = true;
    remarks.push("No punch out");
  } else if (sortedPunches.length >= 2) {
    punchIn = sortedPunches[0].punchTime;
    punchOut = sortedPunches[sortedPunches.length - 1].punchTime;
    if (sortedPunches.length > 2) remarks.push(`Multiple punches (${sortedPunches.length})`);
  }

  if (punchIn && !punchOut) {
    incomplete = true;
    if (!remarks.some((r) => r.includes("No punch out"))) remarks.push("No punch out");
  }

  if (punchIn && punchOut) {
    const inM = timeToMinutes(punchIn);
    const outM = timeToMinutes(punchOut);
    if (inM != null && outM != null && outM < inM) {
      incomplete = true;
      remarks.push("Out before in (same day)");
    }
  }

  let workedMinutes = null;
  if (punchIn && punchOut && !incomplete) {
    const inM = timeToMinutes(punchIn);
    const outM = timeToMinutes(punchOut);
    if (inM != null && outM != null && outM >= inM) workedMinutes = outM - inM;
  } else if (punchIn && punchOut) {
    const inM = timeToMinutes(punchIn);
    const outM = timeToMinutes(punchOut);
    if (inM != null && outM != null && outM >= inM) workedMinutes = outM - inM;
  }

  if (incomplete && !remarks.length) remarks.push("Incomplete");

  return { punchIn, punchOut, workedMinutes, incomplete, remarks };
}

/** Without `expectedIn` / `expectedOut`, each employee's shift times and grace from the Rules Console apply. */
export function pairPunchesToDailyRows(punches, { expectedIn = null, expectedOut = null, graceMinutes = null } = {}) {
  const groups = new Map();
  // Ignore InOut day-summary slots when real punches exist for that calendar day.
  const dayWisePunches = dropInOutSlotsWhenGranularExists(punches || []);

  for (const punch of dayWisePunches) {
    const empCode = normalizeAttendanceEmpCode(punch.empCode);
    const punchDate = normalizeDbDate(punch.punchDate);
    if (!empCode || !punchDate) continue;
    const key = `${empCode}|${punchDate}`;
    if (!groups.has(key)) {
      groups.set(key, {
        empCode,
        employeeName: punch.employeeName || "",
        punchDate,
        punches: [],
      });
    }
    const g = groups.get(key);
    if (punch.employeeName && !g.employeeName) g.employeeName = punch.employeeName;
    g.punches.push(punch);
  }

  const rows = [];
  for (const g of groups.values()) {
    const sorted = sortPunchesByTime(g.punches);
    const { punchIn, punchOut, workedMinutes, incomplete, remarks } = pickInOutTimes(sorted);
    const punchCount = sorted.length;
    const shift =
      expectedIn && expectedOut && graceMinutes != null
        ? null
        : attendanceTimesFor({ employeeCode: g.empCode, onDate: g.punchDate });

    rows.push({
      id: `${g.empCode}|${g.punchDate}`,
      empCode: g.empCode,
      employeeName: g.employeeName,
      punchDate: g.punchDate,
      day: weekdayShort(g.punchDate),
      punchIn,
      punchOut,
      workedMinutes,
      workedHours: formatWorkedMinutes(workedMinutes),
      present: "Yes",
      punchInStatus: comparePunchInStatus(
        punchIn,
        expectedIn || shift.shiftStart,
        graceMinutes ?? shift?.graceMinutes ?? 0
      ),
      punchOutStatus: comparePunchOutStatus(punchOut, expectedOut || shift.shiftEnd),
      punchCount,
      remarks: remarks.join("; ") || (incomplete ? "Incomplete" : ""),
      department: "",
      isAbsent: false,
    });
  }

  return rows;
}

export function masterMatchCode(employee) {
  return normalizeAttendanceEmpCode(employee?.[EMPLOYEE_MASTER_CODE_COL]);
}

export function mapMasterEmployee(row) {
  const rawCode = String(row[EMPLOYEE_MASTER_CODE_COL] ?? "").trim();
  const empCode = masterMatchCode(row);
  return {
    empCode,
    /** Exact master employee_code for register FK upserts (preserves leading zeros). */
    registerEmpCode: rawCode || empCode,
    employeeName: row.full_name || row.name || "",
    department: row.department || "",
    designation: row.designation || "",
    dateOfJoining: resolveEmployeeDateOfJoining(row),
    dateOfLeaving: normalizeDbDate(row.date_of_leaving || row.dateOfLeaving) || "",
    employeeId: row.employee_id || "",
    employeeType: String(row.employee_type ?? "").trim().toLowerCase() || "in_house",
  };
}

/** IFSPL in-house master rows (default / empty treated as in-house). */
export function isInHouseMasterEmployee(employee) {
  const value = String(employee?.employeeType ?? employee?.employee_type ?? "")
    .trim()
    .toLowerCase();
  if (!value) return true;
  return value === "in_house";
}

/** Daily register shows only employees with both name and department. */
export function hasRegisterDisplayIdentity(employee) {
  return Boolean(
    String(employee?.employeeName || "").trim() && String(employee?.department || "").trim()
  );
}

/** In-house + has name and department (daily attendance register roster). */
export function isDailyRegisterRosterEmployee(employee) {
  return isInHouseMasterEmployee(employee) && hasRegisterDisplayIdentity(employee);
}

/** Register every lookup variant → exact master employee_code (FK-safe upserts). */
export function addMasterCodeToMap(map, rawCode) {
  const raw = String(rawCode ?? "").trim();
  if (!raw) return;
  for (const variant of attendanceEmpCodeLookupVariants(raw)) {
    map.set(variant, raw);
  }
  map.set(normalizeAttendanceEmpCode(raw), raw);
}

/** normalized emp code → exact employee_code on Employee Master (for register FK). */
export function buildMasterRegisterCodeMap(employees) {
  const map = new Map();
  for (const e of employees || []) {
    const raw = String(e.registerEmpCode ?? e.empCode ?? "").trim();
    if (raw) addMasterCodeToMap(map, raw);
  }
  return map;
}

/** Load active + inactive master codes (for register FK upserts). */
export async function fetchMasterRegisterCodeMap(supabase) {
  const { data, error } = await supabase
    .from(EMPLOYEE_MASTER_TABLE)
    .select("employee_code")
    .in("status", ["Active", "Inactive"]);
  if (error) throw error;
  const map = new Map();
  for (const row of data || []) {
    addMasterCodeToMap(map, row.employee_code);
  }
  return map;
}

/** All normalized codes for register sync (master employees only). */
export function collectRegisterEmployeeCodes(employees) {
  const codes = new Set();
  for (const e of employees || []) {
    const n = normalizeAttendanceEmpCode(e.empCode);
    if (n) codes.add(n);
  }
  return [...codes];
}

export function toRegisterDbEmployeeCode(code, masterCodeMap) {
  const norm = normalizeAttendanceEmpCode(code);
  if (!norm) return "";
  return masterCodeMap?.get(norm) || norm;
}

export function mergeAbsentRows(dailyRows, activeEmployees, fromDate, toDate) {
  const dates = enumerateDates(fromDate, toDate);
  const presentKeys = new Set(dailyRows.map((r) => `${r.empCode}|${r.punchDate}`));
  const absentRows = [];

  for (const date of dates) {
    for (const emp of activeEmployees) {
      const code = emp.empCode;
      if (!code) continue;
      const key = `${code}|${date}`;
      if (presentKeys.has(key)) continue;
      absentRows.push({
        id: `absent|${code}|${date}`,
        empCode: code,
        employeeId: emp.employeeId || "",
        employeeName: emp.employeeName,
        punchDate: date,
        day: weekdayShort(date),
        punchIn: "",
        punchOut: "",
        workedMinutes: null,
        workedHours: "—",
        present: "No",
        punchInStatus: "—",
        punchOutStatus: "—",
        punchCount: 0,
        remarks: "Absent",
        department: emp.department || "",
        isAbsent: true,
      });
    }
  }

  return [...dailyRows, ...absentRows];
}

export function estimateAbsentGridSize(fromDate, toDate, employeeCount) {
  const days = enumerateDates(fromDate, toDate).length;
  return days * employeeCount;
}

export function computeDailyKpis(rows) {
  const present = rows.filter((r) => r.present === "Yes").length;
  const absent = rows.filter((r) => r.isAbsent || r.present === "No").length;
  const lateIn = rows.filter((r) => r.punchInStatus === "Late").length;
  const earlyOut = rows.filter((r) => r.punchOutStatus === "Early").length;
  const incomplete = rows.filter((r) => r.remarks && /incomplete|no punch out/i.test(r.remarks)).length;
  const withHours = rows.filter((r) => r.workedMinutes != null && r.workedMinutes > 0);
  const avgMinutes =
    withHours.length > 0
      ? Math.round(withHours.reduce((s, r) => s + r.workedMinutes, 0) / withHours.length)
      : null;

  return { present, absent, lateIn, earlyOut, incomplete, avgHours: formatWorkedMinutes(avgMinutes) };
}

export function getDailySortValue(row, sortKey) {
  switch (sortKey) {
    case "punchDate":
      return row.punchDate || "";
    case "empCode":
      return String(row.empCode || "").toLowerCase();
    case "employeeName":
      return String(row.employeeName || "").toLowerCase();
    case "punchIn":
      return row.punchIn || "";
    case "punchOut":
      return row.punchOut || "";
    case "workedHours":
      return row.workedMinutes ?? -1;
    case "present":
      return row.present || "";
    default:
      return String(row[sortKey] || "").toLowerCase();
  }
}

function applyPunchFilters(query, { fromDate, toDate, empCode, search }) {
  if (fromDate) query = query.gte("punch_date", fromDate);
  if (toDate) query = query.lte("punch_date", toDate);
  const rawCode = String(empCode || "").trim();
  if (rawCode && rawCode.toUpperCase() !== "ALL") {
    const variants = attendanceEmpCodeLookupVariants(rawCode);
    if (variants.length === 1) query = query.eq("employee_code", variants[0]);
    else if (variants.length) query = query.in("employee_code", variants);
  }
  const term = String(search || "").trim();
  if (term) {
    const q = `%${term.replace(/%/g, "")}%`;
    query = query.or(
      `employee_code.ilike.${q},employee_name.ilike.${q},device_name.ilike.${q},direction.ilike.${q},status.ilike.${q}`
    );
  }
  return query;
}

function applyPunchSort(query, sortKey, sortDir) {
  const asc = sortDir === "asc";
  switch (sortKey) {
    case "empCode":
      return query.order("employee_code", { ascending: asc, nullsFirst: false });
    case "employeeName":
      return query.order("employee_name", { ascending: asc, nullsFirst: false });
    case "deviceName":
      return query.order("device_name", { ascending: asc, nullsFirst: false });
    case "status":
      return query.order("status", { ascending: asc, nullsFirst: false });
    case "punchDateTime":
    default:
      return query
        .order("punch_date", { ascending: asc, nullsFirst: false })
        .order("punch_time", { ascending: asc, nullsFirst: false });
  }
}

/**
 * Paginated read from erp_attendance_punches (display path — no API call).
 */
export async function fetchAttendancePunchesPage(supabase, options = {}) {
  const {
    fromDate,
    toDate,
    empCode = "ALL",
    page = 1,
    pageSize = 50,
    search = "",
    sortKey = "punchDateTime",
    sortDir = "desc",
  } = options;

  const safePage = Math.max(1, page);
  const safeSize = Math.min(200, Math.max(1, pageSize));
  const from = (safePage - 1) * safeSize;
  const to = from + safeSize - 1;

  let query = supabase.from(ATTENDANCE_PUNCH_TABLE).select(PUNCH_LIST_SELECT, { count: "exact" });
  query = applyPunchFilters(query, { fromDate, toDate, empCode, search });
  query = applyPunchSort(query, sortKey, sortDir);
  query = query.range(from, to);

  const { data, error, count } = await query;
  if (error) throw error;

  return {
    rows: (data || []).map(mapDbPunchToViewRow),
    total: count ?? 0,
    page: safePage,
    pageSize: safeSize,
  };
}

export async function fetchAttendancePunchesInRange(supabase, { fromDate, toDate, empCode }) {
  const all = [];
  let afterDate = null;
  let afterId = null;

  while (true) {
    let query = supabase
      .from(ATTENDANCE_PUNCH_TABLE)
      .select(PUNCH_LIST_SELECT)
      .order("punch_date", { ascending: true })
      .order("id", { ascending: true })
      .limit(PUNCH_FETCH_CHUNK);

    if (fromDate) query = query.gte("punch_date", fromDate);
    if (toDate) query = query.lte("punch_date", toDate);
    const rawCode = String(empCode || "").trim();
    if (rawCode && rawCode.toUpperCase() !== "ALL") {
      const variants = attendanceEmpCodeLookupVariants(rawCode);
      if (variants.length === 1) query = query.eq("employee_code", variants[0]);
      else if (variants.length) query = query.in("employee_code", variants);
    }

    if (afterDate && afterId) {
      const d = String(afterDate).slice(0, 10);
      query = query.or(`punch_date.gt.${d},and(punch_date.eq.${d},id.gt.${afterId})`);
    }

    const { data, error } = await query;
    if (error) throw error;
    const chunk = (data || []).map(mapDbPunchToViewRow);
    all.push(...chunk);
    if (chunk.length < PUNCH_FETCH_CHUNK) break;

    const last = data[data.length - 1];
    afterDate = last?.punch_date;
    afterId = last?.id;
    if (!afterDate || !afterId) break;
  }

  all.sort((a, b) => {
    const dateCmp = String(a.punchDate || "").localeCompare(String(b.punchDate || ""));
    if (dateCmp !== 0) return dateCmp;
    return String(a.punchTime || "").localeCompare(String(b.punchTime || ""));
  });

  return all;
}

export async function fetchActiveEmployees(supabase) {
  const [{ data, error }] = await Promise.all([
    supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select(
        "employee_code,employee_id,full_name,department,designation,status,date_of_joining,date_of_leaving,employee_type"
      )
      .eq("status", "Active"),
    ensureAttendanceRulesLoaded(supabase),
  ]);
  if (error) throw error;
  return (data || []).map(mapMasterEmployee).filter((e) => e.employeeId || e.empCode);
}

const ATTENDANCE_NAME_LOOKUP_SELECT =
  "employee_code,employee_id,full_name,department,designation,status,date_of_joining,date_of_leaving,employee_type";
const ATTENDANCE_NAME_LOOKUP_CHUNK = 1000;

/**
 * Employee Master rows for attendance display names.
 * Includes every status so punches for leavers still resolve to master `full_name`.
 */
export async function fetchEmployeesForAttendanceNameLookup(supabase) {
  const rows = [];
  let from = 0;
  await ensureAttendanceRulesLoaded(supabase);
  while (true) {
    const { data, error } = await supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select(ATTENDANCE_NAME_LOOKUP_SELECT)
      .order("employee_code", { ascending: true })
      .range(from, from + ATTENDANCE_NAME_LOOKUP_CHUNK - 1);
    if (error) throw error;
    const chunk = data || [];
    rows.push(...chunk);
    if (chunk.length < ATTENDANCE_NAME_LOOKUP_CHUNK) break;
    from += ATTENDANCE_NAME_LOOKUP_CHUNK;
  }
  return rows.map(mapMasterEmployee).filter((e) => e.empCode);
}

/** Inactive employees with date of leaving — for register when DOL falls in or after the viewed month. */
export async function fetchInactiveEmployeesWithDateOfLeaving(supabase) {
  const [{ data, error }] = await Promise.all([
    supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select(
        "employee_code,employee_id,full_name,department,designation,status,date_of_joining,date_of_leaving,employee_type"
      )
      .eq("status", "Inactive")
      .not("date_of_leaving", "is", null),
    ensureAttendanceRulesLoaded(supabase),
  ]);
  if (error) throw error;
  return (data || []).map(mapMasterEmployee).filter((e) => e.empCode && e.dateOfLeaving);
}

/**
 * Whether an employee should appear in the daily register for the selected month.
 * - No DOL: include (still employed).
 * - DOL on/after month start: include (through leaving month).
 * - DOL before month start: exclude (left in a prior month).
 */
export function isEmployeeRelevantForRegisterMonth(dateOfLeaving, fromDate, toDate) {
  const from = normalizeDbDate(fromDate);
  const to = normalizeDbDate(toDate);
  if (!from || !to) return false;
  const dol = normalizeDbDate(dateOfLeaving);
  if (!dol) return true;
  return dol >= from;
}

/** Inactive master row — only when DOL is set and the month is on/before the leaving month. */
export function isInactiveEmployeeRelevantForRegisterMonth(dateOfLeaving, fromDate, toDate) {
  const dol = normalizeDbDate(dateOfLeaving);
  if (!dol) return false;
  return isEmployeeRelevantForRegisterMonth(dol, fromDate, toDate);
}

/**
 * Leave Balance Ledger: inactive employees stay visible through the calendar month
 * after their date of leaving; hidden from the second month after leaving onward.
 *
 * Example: left 2026-09-05 → visible in Sep and Oct 2026; hidden from Nov 2026.
 * When viewing a past ledger year, include if the leaving window overlaps that year.
 */
export function isInactiveEmployeeVisibleOnLeaveLedger(dateOfLeaving, ledgerYear, asOfDate = new Date()) {
  const dol = normalizeDbDate(dateOfLeaving);
  if (!dol) return false;

  const leaveY = Number(dol.slice(0, 4));
  const leaveM = Number(dol.slice(5, 7));
  if (!leaveY || !leaveM) return false;

  let lastVisibleY = leaveY;
  let lastVisibleM = leaveM + 1;
  if (lastVisibleM > 12) {
    lastVisibleM = 1;
    lastVisibleY += 1;
  }

  const year = Number(ledgerYear);
  if (!Number.isFinite(year)) return false;
  // Leaving window must touch the selected ledger year
  if (leaveY !== year && lastVisibleY !== year) return false;

  const asOf = asOfDate instanceof Date ? asOfDate : new Date(asOfDate);
  if (Number.isNaN(asOf.getTime())) return false;

  // Historical year view: keep them for that year's ledger
  if (asOf.getFullYear() > year) return true;

  const asOfY = asOf.getFullYear();
  const asOfM = asOf.getMonth() + 1;
  if (asOfY < lastVisibleY) return true;
  if (asOfY > lastVisibleY) return false;
  return asOfM <= lastVisibleM;
}

/** Inactive (removed/deactivated) employees still on master — shown when they have month activity. */
export async function fetchInactiveEmployeesFromMaster(supabase) {
  const [{ data, error }] = await Promise.all([
    supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select(
        "employee_code,employee_id,full_name,department,designation,status,date_of_joining,date_of_leaving,employee_type"
      )
      .eq("status", "Inactive"),
    ensureAttendanceRulesLoaded(supabase),
  ]);
  if (error) throw error;
  return (data || []).map(mapMasterEmployee).filter((e) => e.empCode);
}

/** Active in-house employees with name + department (daily attendance register). */
export async function fetchActiveEmployeesForRegister(supabase) {
  const all = await fetchActiveEmployees(supabase);
  return all.filter((e) => e.empCode && isDailyRegisterRosterEmployee(e));
}

/** Inactive in-house leavers with name + department (daily attendance register). */
export async function fetchInactiveEmployeesWithDateOfLeavingForRegister(supabase) {
  const all = await fetchInactiveEmployeesWithDateOfLeaving(supabase);
  return all.filter((e) => e.empCode && isDailyRegisterRosterEmployee(e));
}

function isAttendanceAuthError(err) {
  const msg = String(err?.message || err?.error || "");
  const code = String(err?.code || "");
  const status = Number(err?.status || err?.statusCode || 0);
  return (
    status === 401 ||
    status === 403 ||
    code === "PGRST301" ||
    code === "42501" ||
    /JWT expired|invalid jwt|not authenticated|unauthorized|permission denied|row-level security/i.test(
      msg
    )
  );
}

/**
 * Turn Supabase/PostgREST errors into actionable attendance messages.
 */
export function formatAttendanceSupabaseError(err) {
  const msg = String(err?.message || "");
  const code = String(err?.code || "");
  const details = String(err?.details || "");

  if (isAttendanceAuthError(err)) {
    return "Session expired or you do not have attendance access. Sign out, sign in again, then retry.";
  }

  if (code === "PGRST205" || /schema cache|relation.*does not exist/i.test(msg)) {
    return "Attendance register is not available yet. Contact your system administrator.";
  }

  if (
    code === "23503" ||
    /foreign key constraint/i.test(msg) ||
    /violates foreign key/i.test(msg) ||
    /employee_code_fkey/i.test(msg)
  ) {
    if (/comp_off_deductions_register_id|register_id_fkey|comp_off/i.test(msg + details)) {
      return (
        "Could not update C/O balance when clearing this mark. Apply migration " +
        "20260903100000_comp_off_restore_and_remaining.sql, then try again."
      );
    }
    return (
      "This employee code is not on Employee Master (or employee_code is empty there). " +
      "Open Employee Master, set employee_code to the same value as eTimeOffice / raw attendance (e.g. 9750), then save the mark again."
    );
  }

  // Business-rule triggers also use check_violation (23514); show their message.
  if (
    /biometric punch|consecutive days|Birthday or Anniversary|Half Day and Present/i.test(msg) ||
    /biometric punch|consecutive days|Birthday or Anniversary|Half Day and Present/i.test(details)
  ) {
    return (msg || details).trim();
  }

  if (code === "23514" || /admin_attendance_register_mark_check/i.test(msg)) {
    return "Invalid attendance mark. Check the selected mark and try again.";
  }

  if (code === "409" && /employee_code_fkey/i.test(msg)) {
    return (
      "Employee code not found on Employee Master. Add or fix employee_code on the employee record, then retry."
    );
  }

  return msg || details || "Unable to complete attendance operation.";
}

export function attachDepartments(dailyRows, activeEmployees) {
  const deptByCode = new Map(activeEmployees.map((e) => [e.empCode, e.department || ""]));
  return dailyRows.map((r) => ({
    ...r,
    department: r.department || deptByCode.get(r.empCode) || "",
  }));
}

export function attachMasterFields(dailyRows, masterEmployees) {
  const byCode = new Map((masterEmployees || []).map((e) => [e.empCode, e]));
  return (dailyRows || []).map((r) => {
    const master = byCode.get(r.empCode);
    return {
      ...r,
      employeeName: master?.employeeName || r.employeeName || "",
      department: r.department || master?.department || "",
      designation: master?.designation || "",
      employeeId: master?.employeeId || r.employeeId || "",
    };
  });
}

const CSV_COLUMNS = [
  { key: "empCode", label: "Emp code" },
  { key: "employeeName", label: "Employee" },
  { key: "department", label: "Department" },
  { key: "punchDate", label: "Date" },
  { key: "day", label: "Day" },
  { key: "punchIn", label: "Punch in" },
  { key: "punchOut", label: "Punch out" },
  { key: "workedHours", label: "Worked hours" },
  { key: "present", label: "Present" },
  { key: "punchInStatus", label: "Punch-in status" },
  { key: "punchOutStatus", label: "Punch-out status" },
  { key: "punchCount", label: "Punch count" },
  { key: "remarks", label: "Remarks" },
];

function csvEscape(value) {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildDailyAttendanceCsv(rows) {
  const header = CSV_COLUMNS.map((c) => csvEscape(c.label)).join(",");
  const lines = rows.map((row) => CSV_COLUMNS.map((c) => csvEscape(row[c.key])).join(","));
  return [header, ...lines].join("\r\n");
}

export function downloadCsv(content, filename) {
  const blob = new Blob(["\uFEFF" + content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function buildDailyRegisterRows(punches, activeEmployees, options) {
  const {
    fromDate,
    toDate,
    expectedIn = "09:00",
    expectedOut = "18:00",
    showAbsent = false,
    empCodeFilter = "",
  } = options;

  let daily = pairPunchesToDailyRows(punches, { expectedIn, expectedOut });
  daily = attachDepartments(daily, activeEmployees);

  let employees = activeEmployees;
  const codeFilter = normalizeAttendanceEmpCode(empCodeFilter);
  if (codeFilter && String(empCodeFilter || "").trim().toUpperCase() !== "ALL") {
    employees = employees.filter((e) => e.empCode === codeFilter);
    daily = daily.filter((r) => r.empCode === codeFilter);
  }

  if (showAbsent) {
    const gridSize = estimateAbsentGridSize(fromDate, toDate, employees.length);
    if (gridSize > ABSENT_GRID_CAP) {
      return {
        rows: daily,
        gridTooLarge: true,
        gridSize,
        cap: ABSENT_GRID_CAP,
      };
    }
    daily = mergeAbsentRows(daily, employees, fromDate, toDate);
    daily = attachDepartments(daily, activeEmployees);
  }

  daily.sort((a, b) => {
    const d = (b.punchDate || "").localeCompare(a.punchDate || "");
    if (d !== 0) return d;
    return String(a.empCode).localeCompare(String(b.empCode));
  });

  return { rows: daily, gridTooLarge: false, gridSize: 0, cap: ABSENT_GRID_CAP };
}
