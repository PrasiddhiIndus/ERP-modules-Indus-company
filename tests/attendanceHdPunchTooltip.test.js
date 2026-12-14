/**
 * Admin → Daily Attendance Register: Half Day (HD) marks show the day's actual In / Out punch times on hover.
 * Display only — attendance calculations, punch sync and manual overrides must be untouched.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  HD_NO_PUNCH_DATA, HD_PUNCH_NOT_RECORDED, formatPunchTime12h, hdPunchTooltipText, isRegisterHdMark,
} from "../src/pages/adminOperations/employee/hdPunchTooltip.js";
import { buildPunchLookupByEmpDate, mapDbPunchToViewRow } from "../src/lib/attendanceDaily.js";

const PAGE = readFileSync("src/pages/adminOperations/employee/EmployeeAttendanceDailyPage.jsx", "utf8").replace(/\r\n/g, "\n");

describe("time formatting", () => {
  it("formats 24-hour punch times as 12-hour", () => {
    expect(formatPunchTime12h("10:45")).toBe("10:45 AM");
    expect(formatPunchTime12h("14:30")).toBe("2:30 PM");
    expect(formatPunchTime12h("12:00")).toBe("12:00 PM");
    expect(formatPunchTime12h("00:05")).toBe("12:05 AM");
    expect(formatPunchTime12h("09:07:33")).toBe("9:07 AM");
    expect(formatPunchTime12h("2:30 pm")).toBe("2:30 PM");
  });

  it("leaves unrecognised text as it is and returns empty for nothing", () => {
    expect(formatPunchTime12h("")).toBe("");
    expect(formatPunchTime12h(null)).toBe("");
    expect(formatPunchTime12h("25:00")).toBe("25:00");
    expect(formatPunchTime12h("n/a")).toBe("n/a");
  });
});

describe("tooltip text", () => {
  it("both punches", () => {
    expect(hdPunchTooltipText({ punchIn: "10:45", punchOut: "14:30", punchCount: 2 })).toBe("In: 10:45 AM | Out: 2:30 PM");
  });

  it("only one punch: shows it and 'Not Recorded' for the other", () => {
    expect(hdPunchTooltipText({ punchIn: "10:45", punchOut: "", punchCount: 1 })).toBe(`In: 10:45 AM | Out: ${HD_PUNCH_NOT_RECORDED}`);
    expect(hdPunchTooltipText({ punchIn: "", punchOut: "14:30" })).toBe(`In: ${HD_PUNCH_NOT_RECORDED} | Out: 2:30 PM`);
  });

  it("no punch data: clear fallback", () => {
    expect(hdPunchTooltipText(null)).toBe(HD_NO_PUNCH_DATA);
    expect(hdPunchTooltipText(undefined)).toBe(HD_NO_PUNCH_DATA);
    expect(hdPunchTooltipText({ punchIn: "", punchOut: "", punchCount: 0 })).toBe(HD_NO_PUNCH_DATA);
  });

  it("works with the register's real punch lookup (existing punch records)", () => {
    // Same path as the register: DB punch rows → mapDbPunchToViewRow → buildPunchLookupByEmpDate.
    const lookup = buildPunchLookupByEmpDate([
      { id: 1, employee_code: "10377", punch_date: "2026-12-10", punch_time: "10:45:00" },
      { id: 2, employee_code: "10377", punch_date: "2026-12-10", punch_time: "14:30:00" },
      { id: 3, employee_code: "10378", punch_date: "2026-12-10", punch_time: "11:02:00" },
    ].map(mapDbPunchToViewRow));
    const both = lookup.get("10377|2026-12-10");
    const single = lookup.get("10378|2026-12-10");
    expect(hdPunchTooltipText(both)).toBe("In: 10:45 AM | Out: 2:30 PM");
    expect(hdPunchTooltipText(single)).toBe(`In: 11:02 AM | Out: ${HD_PUNCH_NOT_RECORDED}`);
    expect(hdPunchTooltipText(lookup.get("10379|2026-12-10"))).toBe(HD_NO_PUNCH_DATA);
  });
});

describe("applies only to HD marks", () => {
  it("HD stored or displayed", () => {
    expect(isRegisterHdMark("HD", "HD")).toBe(true);
    expect(isRegisterHdMark("HD", "")).toBe(true);
    expect(isRegisterHdMark(" HD ", undefined)).toBe(true);
  });

  it("not other marks, including composite half-day marks (they keep their own hover text)", () => {
    for (const m of ["", "P", "A", "WO", "PL", "LWP", "P(OD)", "T", "P/SL", "P/CL", "SL/P", "P(OD)/PL", "hd"]) {
      expect(isRegisterHdMark(m, m), m).toBe(false);
    }
  });
});

describe("register wiring (display only)", () => {
  it("uses the existing register tooltip styling for HD cells", () => {
    expect(PAGE).toContain('<RegisterHoverTooltip text={hdPunchTip} heading={HD_TOOLTIP_HEADING} dataAttr="hd-punch">');
    // POD comments still use the same tooltip, unchanged.
    expect(PAGE).toContain("<RegisterHoverTooltip text={comment} heading={markLabel}>");
    expect(PAGE).toContain("pointer-events-none fixed z-[10050] max-w-[280px] rounded-md border border-gray-700 bg-gray-900");
  });

  it("reads the punch info the cell already has; comments keep priority; native title is not doubled", () => {
    expect(PAGE).toContain(
      "const hdPunchTip = !hasComment && isRegisterHdMark(value, displayMark) ? hdPunchTooltipText(punchInfo) : \"\";",
    );
    expect(PAGE).toContain("const cellHoverTitle = hdPunchTip\n            ? undefined\n            : hasComment ? comment : regularisedTitle || combinedTitle || skyBluePunchTitle;");
  });

  it("does not touch marks, punch sync or calculations", () => {
    const helper = readFileSync("src/pages/adminOperations/employee/hdPunchTooltip.js", "utf8");
    expect(helper).not.toMatch(/supabase|import /);
    // HD tooltip values are only computed for and passed to the tooltip / title, never to a write path.
    const lines = PAGE.split("\n").filter((l) => /hdPunchTip/.test(l));
    for (const l of lines) expect(l).toMatch(/const hdPunchTip =|const cellHoverTitle = hdPunchTip|\) : hdPunchTip \? \(|<RegisterHoverTooltip text=\{hdPunchTip\}/);
    expect(PAGE).not.toMatch(/handleMarkChange\([^)]*hdPunch/);
    expect(PAGE).not.toMatch(/syncRegisterMarksFromPunches\([^)]*hdPunch/);
  });
});

/**
 * End-to-end on the register's own data path, as the page runs it:
 *   erp_attendance_punches rows (PUNCH_LIST_SELECT columns; punch_date = date, punch_time = time)
 *   → mapDbPunchToViewRow → buildPunchLookupByEmpDate → key `${normalizeAttendanceEmpCode(row.empCode)}|${cellDate}`
 *   → hdPunchTooltipText.
 * Rows mirror live register data: alphanumeric (V-00001) and numeric codes, PostgREST "HH:MM:SS" times,
 * several punches per day, unsorted input, single punches, and several dates per employee.
 */
describe("HD tooltip shows actual punch timings for multiple employees and dates", () => {
  let n = 0;
  const punch = (code, date, time) => ({
    id: `p-${++n}`,
    punch_key: `${code}|${date}|${time}|${n}`,
    employee_code: code,
    employee_name: `Emp ${code}`,
    punch_date: date,
    punch_time: time,
    device_name: "eTimeOffice",
    direction: null,
    status: null,
    synced_at: "2026-12-14T05:00:00+00:00",
  });

  const DB_ROWS = [
    // 01 Dec
    punch("V-00001", "2026-12-01", "10:58:00"), // unsorted on purpose
    punch("V-00001", "2026-12-01", "08:50:00"),
    punch("N-00013", "2026-12-01", "08:39:00"),
    punch("N-00013", "2026-12-01", "11:02:00"), // middle punch ignored
    punch("N-00013", "2026-12-01", "13:16:00"),
    punch("11144", "2026-12-01", "08:54:00"),
    punch("11144", "2026-12-01", "13:21:00"),
    punch("14", "2026-12-01", "10:39:00"),
    punch("14", "2026-12-01", "18:16:00"),
    // 02 Dec
    punch("8929", "2026-12-02", "13:26:00"),
    punch("8929", "2026-12-02", "18:26:00"),
    punch("V-00001", "2026-12-02", "11:33:00"), // single punch
    // 03 Dec — same employees, other dates
    punch("14", "2026-12-03", "07:22:00"),
    punch("14", "2026-12-03", "13:15:00"),
    punch("11144", "2026-12-03", "12:57:00"),
    punch("11144", "2026-12-03", "19:10:00"),
    // 31 Dec — month end, and a single late punch
    punch("C-00005", "2026-12-31", "14:05:00"),
  ];

  // HD cells as the grid renders them: grid row code (master code) + cell date from registerDateFromDay.
  const HD_CELLS = [
    ["V-00001", "2026-12", 1, "In: 8:50 AM | Out: 10:58 AM"],
    ["N-00013", "2026-12", 1, "In: 8:39 AM | Out: 1:16 PM"],
    ["11144", "2026-12", 1, "In: 8:54 AM | Out: 1:21 PM"],
    ["14", "2026-12", 1, "In: 10:39 AM | Out: 6:16 PM"],
    ["8929", "2026-12", 2, "In: 1:26 PM | Out: 6:26 PM"],
    ["V-00001", "2026-12", 2, `In: 11:33 AM | Out: ${HD_PUNCH_NOT_RECORDED}`],
    ["14", "2026-12", 3, "In: 7:22 AM | Out: 1:15 PM"],
    ["11144", "2026-12", 3, "In: 12:57 PM | Out: 7:10 PM"],
    ["C-00005", "2026-12", 31, `In: 2:05 PM | Out: ${HD_PUNCH_NOT_RECORDED}`],
    ["8929", "2026-12", 3, HD_NO_PUNCH_DATA], // HD on a day with no punch rows
  ];

  it("each HD cell gets that employee's first IN and last OUT for that date", async () => {
    const A = await import("../src/lib/attendanceDaily.js");
    const lookup = A.buildPunchLookupByEmpDate(DB_ROWS.map(A.mapDbPunchToViewRow));
    for (const [gridCode, monthKey, day, expected] of HD_CELLS) {
      const cellDate = A.registerDateFromDay(monthKey, day);
      const info = lookup.get(`${A.normalizeAttendanceEmpCode(gridCode)}|${cellDate}`);
      expect(hdPunchTooltipText(info), `${gridCode} ${cellDate}`).toBe(expected);
    }
  });

  it("no employee or date borrows another's timings", async () => {
    const A = await import("../src/lib/attendanceDaily.js");
    const lookup = A.buildPunchLookupByEmpDate(DB_ROWS.map(A.mapDbPunchToViewRow));
    const tips = HD_CELLS.filter(([, , , e]) => e !== HD_NO_PUNCH_DATA).map(([c, m, d]) =>
      hdPunchTooltipText(lookup.get(`${A.normalizeAttendanceEmpCode(c)}|${A.registerDateFromDay(m, d)}`)),
    );
    // Same employee, different dates → different timings.
    expect(tips[3]).not.toBe(tips[6]); // 14 on 01 vs 03 Dec
    expect(tips[2]).not.toBe(tips[7]); // 11144 on 01 vs 03 Dec
    // Neighbouring date has nothing.
    expect(lookup.get("8929|2026-12-03")).toBeUndefined();
  });

  it("legacy zero-padded punch codes still match the grid row", async () => {
    const A = await import("../src/lib/attendanceDaily.js");
    const lookup = A.buildPunchLookupByEmpDate(
      [punch("08929", "2026-12-04", "09:05:00"), punch("08929", "2026-12-04", "13:40:00")].map(A.mapDbPunchToViewRow),
    );
    expect(hdPunchTooltipText(lookup.get(`${A.normalizeAttendanceEmpCode("8929")}|2026-12-04`))).toBe("In: 9:05 AM | Out: 1:40 PM");
  });

  it("date and time are used as stored (plain date / time, IST) — no timezone shift at day boundaries", async () => {
    const A = await import("../src/lib/attendanceDaily.js");
    const lookup = A.buildPunchLookupByEmpDate(
      [punch("77", "2026-12-05", "00:10:00"), punch("77", "2026-12-05", "23:55:00")].map(A.mapDbPunchToViewRow),
    );
    expect(hdPunchTooltipText(lookup.get("77|2026-12-05"))).toBe("In: 12:10 AM | Out: 11:55 PM");
    expect(lookup.get("77|2026-12-04")).toBeUndefined();
    expect(lookup.get("77|2026-12-06")).toBeUndefined();
  });

  it("the register fetches punch_date and punch_time from erp_attendance_punches", async () => {
    const A = await import("../src/lib/attendanceDaily.js");
    expect(A.ATTENDANCE_PUNCH_TABLE).toBe("erp_attendance_punches");
    expect(A.PUNCH_LIST_SELECT.split(",")).toEqual(expect.arrayContaining(["employee_code", "punch_date", "punch_time"]));
    expect(PAGE).toContain("const punchByEmpDate = useMemo(() => buildPunchLookupByEmpDate(punches), [punches]);");
    expect(PAGE).toContain("punchByEmpDate.get(`${normalizeAttendanceEmpCode(row.empCode)}|${cellDate}`)");
  });
});
