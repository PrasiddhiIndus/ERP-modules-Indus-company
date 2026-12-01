import { describe, it, expect } from "vitest";
import {
  capPresentDaysToWorkingDays,
  presentDaysExceedWorkingDays,
  presentDaysFromRegisterMap,
  presentDaysFromRegisterTotal,
  calendarDaysInMonth,
  resolveLineWorkingDays,
  resolveSalaryMonthWorkingDays,
  salaryPresentDaysFromDayMarks,
  usesSalaryDay31Basis,
  workingDaysMonToSat,
} from "../src/pages/adminOperations/salaryAdmin/salaryMonthProcessing.js";
import { defaultPtForGross } from "../src/pages/adminOperations/salaryAdmin/salaryData.js";
import {
  attachRegisterRowSummaries,
  attendanceEmpCodeLookupVariants,
  buildMonthlyRegisterGrid,
  mergeApprovedLeaveMarksIntoManualMarks,
  normalizeRegisterMarkForDb,
  registerPresentDayCreditForCell,
  registerPresentDaySummaryCreditForCell,
} from "../src/lib/attendanceDaily.js";

describe("salary working-day slab", () => {
  it("counts Monday–Saturday only (Sundays excluded)", () => {
    expect(workingDaysMonToSat(2026, 1)).toBe(27);
    expect(workingDaysMonToSat(2026, 2)).toBe(24);
    expect(workingDaysMonToSat(2026, 8)).toBe(26);
    expect(workingDaysMonToSat(2024, 2)).toBe(25);
  });

  it("defaults to Mon–Sat and may raise up to calendar days (Dahej day-31)", () => {
    expect(calendarDaysInMonth(2026, 1)).toBe(31);
    expect(calendarDaysInMonth(2026, 2)).toBe(28);
    expect(calendarDaysInMonth(2026, 8)).toBe(31);
    // Default when unset / invalid
    expect(resolveSalaryMonthWorkingDays(2026, 1, null)).toBe(27);
    expect(resolveSalaryMonthWorkingDays(2026, 2, 0)).toBe(24);
    // May lower below Mon–Sat or raise up to calendar days
    expect(resolveSalaryMonthWorkingDays(2026, 1, 26)).toBe(26);
    expect(resolveSalaryMonthWorkingDays(2026, 1, 31)).toBe(31);
    expect(resolveSalaryMonthWorkingDays(2026, 8, 30)).toBe(30);
    expect(resolveSalaryMonthWorkingDays(2026, 8, 31)).toBe(31);
    // Never above calendar days
    expect(resolveSalaryMonthWorkingDays(2026, 2, 31)).toBe(28);
  });

  it("caps P.Days at the month slab", () => {
    expect(capPresentDaysToWorkingDays(31, 27)).toBe(27);
    expect(capPresentDaysToWorkingDays(28, 24)).toBe(24);
    expect(capPresentDaysToWorkingDays(26.5, 27)).toBe(26.5);
    expect(capPresentDaysToWorkingDays(null, 27)).toBe(null);
  });

  it("counts present and paid leave on working days and ignores Sundays", () => {
    const marks = {};
    for (let d = 1; d <= 31; d += 1) marks[d] = "P";
    expect(salaryPresentDaysFromDayMarks(marks, 2026, 1)).toBe(27);
    expect(salaryPresentDaysFromDayMarks(marks, 2026, 8)).toBe(26);

    const feb = {};
    for (let d = 1; d <= 28; d += 1) feb[d] = d % 7 === 1 ? "WO" : "P";
    expect(salaryPresentDaysFromDayMarks(feb, 2026, 2)).toBe(24);

    const withLeave = { ...feb, 3: "PL", 4: "CL" };
    expect(salaryPresentDaysFromDayMarks(withLeave, 2026, 2)).toBe(24);
  });

  it("counts 3rd-Saturday WO as paid only when that day is a week off", () => {
    // Sep 2026: Sundays 6/13/20/27, 3rd Saturday 19.
    const sep = {};
    for (let d = 1; d <= 30; d += 1) sep[d] = [6, 13, 19, 20, 27].includes(d) ? "WO" : "P";
    // HR: 3rd Saturday is WO → paid credit (26). Working depts: worked day → WO does not credit (25).
    expect(salaryPresentDaysFromDayMarks(sep, 2026, 9, "HR")).toBe(26);
    expect(salaryPresentDaysFromDayMarks(sep, 2026, 9, "Production")).toBe(25);
    expect(salaryPresentDaysFromDayMarks(sep, 2026, 9, "Maintenance-FTC")).toBe(25);
    // Working dept marked Present on 3rd Saturday still gets the day.
    const sepPresent = { ...sep, 19: "P" };
    expect(salaryPresentDaysFromDayMarks(sepPresent, 2026, 9, "Production")).toBe(26);
    expect(salaryPresentDaysFromDayMarks(sepPresent, 2026, 9, "Maintenance-FTC")).toBe(26);
  });
});

describe("CO on a weekly off or holiday in Total present", () => {
  const holidayDates = new Set(["2026-10-20"]);
  const project = { year: 2026, month: 10, department: "Project", employeeCode: "10372", holidayDates };

  it("counts CO as 0 on WO or NH/PH and as 1 on any other date", () => {
    // 4 Oct 2026 Sunday, 17 Oct 3rd Saturday (weekly off for Project), 20 Oct holiday, 7 Oct Wednesday.
    expect(registerPresentDaySummaryCreditForCell("CO", { ...project, day: 4 })).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("CO", { ...project, day: 17 })).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("P/CO", { ...project, day: 4 })).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("CO/P", { ...project, day: 20 })).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("CO", { ...project, day: 7 })).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("P/CO", { ...project, day: 7 })).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("CO/P", { ...project, day: 26 })).toBe(1);
    // Day-level present credit and a plain NH/PH mark stay as they were.
    expect(registerPresentDayCreditForCell("CO", { ...project, day: 4 })).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("NH/PH", { ...project, day: 20 })).toBe(1);
  });

  it("keeps 10372 October Total present at 27 (CO days are working days)", () => {
    const dayMarks = {};
    for (let d = 1; d <= 31; d += 1) dayMarks[d] = "T";
    dayMarks[7] = "CO";
    dayMarks[17] = "WO";
    dayMarks[20] = "NH/PH";
    dayMarks[24] = "CO";
    dayMarks[25] = "WO";
    dayMarks[26] = "CO";
    dayMarks[27] = "SL";
    const [row] = attachRegisterRowSummaries(
      [{ empCode: "10372", employeeName: "Rathod Vijay", department: "Project", dayMarks }],
      {},
      31,
      { year: 2026, month: 10, holidayDates }
    );
    expect(row.summary.totalPresent).toBe(27);
  });
});

describe("salary P.Days from register Total present", () => {
  it("flags P.Days only when they are above working days", () => {
    expect(presentDaysExceedWorkingDays({ present_days: 28 }, 27)).toBe(true);
    expect(presentDaysExceedWorkingDays({ present_days: 27 }, 27)).toBe(false);
    expect(presentDaysExceedWorkingDays({ present_days: "" }, 27)).toBe(false);
  });

  it("uses a fixed 31-day basis for Dahej codes 8962, FTC-66, V-00002", () => {
    expect(usesSalaryDay31Basis("8962")).toBe(true);
    expect(usesSalaryDay31Basis("ftc-66")).toBe(true);
    expect(usesSalaryDay31Basis({ employee_code: "V-00002" })).toBe(true);
    expect(usesSalaryDay31Basis("2086")).toBe(false);
    expect(resolveLineWorkingDays("8962", 27)).toBe(31);
    expect(resolveLineWorkingDays({ employee_code: "FTC-66" }, 26)).toBe(31);
    expect(resolveLineWorkingDays({ employee_code: "V-00002" }, 27)).toBe(31);
    expect(resolveLineWorkingDays("2086", 27)).toBe(27);
    // 31 present is OK for day-31 staff even when month Working days is 27
    expect(
      presentDaysExceedWorkingDays({ employee_code: "8962", present_days: 31 }, 27)
    ).toBe(false);
    expect(
      presentDaysExceedWorkingDays({ employee_code: "2086", present_days: 31 }, 27)
    ).toBe(true);
  });

  it("keeps the register Total present for that month, including a half day", () => {
    expect(presentDaysFromRegisterTotal(26.5)).toBe(26.5);
    expect(presentDaysFromRegisterTotal(28)).toBe(28);
    expect(presentDaysFromRegisterTotal(null)).toBe(0);
  });

  it("matches September Total present when Sunday work is included", () => {
    const dayMarks = {};
    for (let d = 1; d <= 30; d += 1) dayMarks[d] = [6, 13, 19, 20, 27].includes(d) ? "WO" : "P";
    dayMarks[6] = "P";
    dayMarks[13] = "P(OD)";
    const [row] = attachRegisterRowSummaries(
      [{ empCode: "1001", employeeName: "A", department: "HR", dayMarks }],
      {},
      30,
      { year: 2026, month: 9 }
    );
    expect(row.summary.totalPresent).toBe(28);
    expect(presentDaysFromRegisterTotal(row.summary.totalPresent)).toBe(28);
  });

  it("does not let another employee’s badge id overwrite a short employee_code", () => {
    // Smitha code 2 (27) must not pick up Bijal badge 00002 (22.5).
    const rows = [
      { empCode: "2", employeeId: "00215", totalPresent: 27 },
      { empCode: "10199", employeeId: "00002", totalPresent: 22.5 },
      { empCode: "97", employeeId: "00009", totalPresent: 27 },
      { empCode: "8995", employeeId: "00097", totalPresent: 7 },
      { empCode: "272", employeeId: "00030", totalPresent: 27 },
      { empCode: "A-00011", employeeId: "00272", totalPresent: 3 },
    ];
    const map = {};
    for (const row of rows) {
      const value = presentDaysFromRegisterTotal(row.totalPresent);
      for (const variant of attendanceEmpCodeLookupVariants(row.empCode)) {
        map[variant] = value;
      }
    }
    expect(presentDaysFromRegisterMap(map, "2")).toBe(27);
    expect(presentDaysFromRegisterMap(map, "97")).toBe(27);
    expect(presentDaysFromRegisterMap(map, "272")).toBe(27);
    expect(presentDaysFromRegisterMap(map, "10199")).toBe(22.5);
    expect(presentDaysFromRegisterMap(map, "8995")).toBe(7);
    expect(presentDaysFromRegisterMap(map, "A-00011")).toBe(3);
  });
});

describe("salary processing P Tax on Gross W", () => {
  it("is ₹0 at ₹11,999 and ₹200 from ₹12,000 upward", () => {
    expect(defaultPtForGross(0)).toBe(0);
    expect(defaultPtForGross(11999)).toBe(0);
    expect(defaultPtForGross(12000)).toBe(200);
    expect(defaultPtForGross(45000)).toBe(200);
  });
});

describe("register Total present", () => {
  it("credits paid 3rd-Saturday WO for office; worked-dept blank needs Present", () => {
    const emps = [
      { empCode: "1001", employeeName: "A", department: "HR" },
      { empCode: "1002", employeeName: "B", department: "R&M" },
    ];
    const { rows, daysInMonth } = buildMonthlyRegisterGrid([], emps, { year: 2026, month: 9 });
    const [hr, rm] = attachRegisterRowSummaries(rows, {}, daysInMonth, { year: 2026, month: 9 });
    expect(hr.dayMarks[19]).toBe("WO");
    expect(hr.summary.totalPresent).toBe(1);
    expect(rm.dayMarks[19]).toBe("");
    expect(rm.summary.totalPresent).toBe(0);

    const [rmPresent] = attachRegisterRowSummaries(
      [{ ...rm, dayMarks: { ...rm.dayMarks, 19: "P" } }],
      {},
      daysInMonth,
      { year: 2026, month: 9 }
    );
    expect(rmPresent.summary.totalPresent).toBe(1);
  });

  it("credits manual WO on working days and ignores auto WO / blank", () => {
    // Oct 2026: Mon 5 working; Sun 4 week off; Production works 3rd Sat 17.
    const rows = [
      {
        empCode: "2001",
        employeeName: "A",
        department: "HR",
        dayMarks: { 4: "WO", 5: "WO", 6: "P" },
      },
      {
        empCode: "2002",
        employeeName: "B",
        department: "Production",
        dayMarks: { 17: "WO" },
      },
    ];
    const [hr, prod] = attachRegisterRowSummaries(rows, {}, 31, {
      year: 2026,
      month: 10,
      markSources: {
        2001: { 4: "auto_wo", 5: "manual" },
        2002: { 17: "manual" },
      },
    });
    expect(hr.summary.totalPresent).toBe(2); // manual Mon WO + P; auto Sunday WO ignored
    expect(prod.summary.totalPresent).toBe(1); // manual WO on worked 3rd Saturday
    expect(salaryPresentDaysFromDayMarks({ 5: "WO", 6: "P" }, 2026, 10, "HR")).toBe(1); // no markSource → no manual WO credit
  });
});

describe("worked WO / NH/PH does not add P days (from Oct 2026)", () => {
  // Oct 2026: Sundays 4/11/18/25, 3rd Saturday 17 (paid WO for HR).
  const octMarks = () => {
    const dayMarks = {};
    for (let d = 1; d <= 31; d += 1) dayMarks[d] = [4, 11, 17, 18, 25].includes(d) ? "WO" : "P";
    dayMarks[4] = "P";
    dayMarks[11] = "P(OD)";
    return dayMarks;
  };

  it("worked Sundays add nothing to Total present", () => {
    const rows = [{ empCode: "1001", employeeName: "A", department: "HR", dayMarks: octMarks() }];
    const [row] = attachRegisterRowSummaries(rows, {}, 31, { year: 2026, month: 10 });
    // 26 Mon–Sat worked + paid 3rd-Saturday WO = 27; worked Sundays 4/11 add nothing.
    expect(row.summary.totalPresent).toBe(27);
  });

  it("worked paid 3rd Saturday still counts like the WO (1), excluded dept counts as work day", () => {
    const [a, b] = attachRegisterRowSummaries(
      [
        { empCode: "1", employeeName: "A", department: "HR", dayMarks: { 17: "P" } },
        { empCode: "2", employeeName: "B", department: "Production", dayMarks: { 17: "P" } },
      ],
      {},
      31,
      { year: 2026, month: 10 }
    );
    expect(a.summary.totalPresent).toBe(1);
    expect(b.summary.totalPresent).toBe(1);
  });

  it("worked NH/PH counts like the holiday, not as an extra present day", () => {
    const [row] = attachRegisterRowSummaries(
      [{ empCode: "1", employeeName: "A", department: "HR", dayMarks: { 2: "P", 5: "HD" } }],
      {},
      31,
      { year: 2026, month: 10, holidayDates: new Set(["2026-10-02"]) }
    );
    expect(row.summary.totalPresent).toBe(1.5);
  });

  it("does not change months before Oct 2026", () => {
    const dayMarks = {};
    for (let d = 1; d <= 30; d += 1) dayMarks[d] = [6, 13, 19, 20, 27].includes(d) ? "WO" : "P";
    dayMarks[6] = "P";
    dayMarks[13] = "P(OD)";
    const rows = [{ empCode: "1001", employeeName: "A", department: "HR", dayMarks }];
    const [row] = attachRegisterRowSummaries(rows, {}, 30, { year: 2026, month: 9 });
    expect(row.summary.totalPresent).toBe(28);
  });
});

describe("approved comp-off (C/O) leave", () => {
  it("normalizes Indus One C/O aliases to CO instead of L", () => {
    expect(normalizeRegisterMarkForDb("C/O")).toBe("CO");
    expect(normalizeRegisterMarkForDb("comp off")).toBe("CO");
    expect(normalizeRegisterMarkForDb("Compensatory Off")).toBe("CO");
    expect(normalizeRegisterMarkForDb("CO")).toBe("CO");
  });

  it("shows approved C/O as CO over a saved manual CO and counts it present", () => {
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { 7838: { 7: "CO", 8: "CO" } },
      { 7838: { 7: "C/O", 8: "C/O" } },
      { monthKey: "2026-09" }
    );
    expect(merged["7838"][7]).toBe("CO");
    expect(merged["7838"][8]).toBe("CO");

    const { rows, daysInMonth } = buildMonthlyRegisterGrid(
      [],
      [{ empCode: "7838", employeeName: "X", department: "NFPA" }],
      { year: 2026, month: 9, manualMarks: merged }
    );
    const [row] = attachRegisterRowSummaries(rows, merged, daysInMonth, { year: 2026, month: 9 });
    expect(row.dayMarks[7]).toBe("CO");
    expect(row.summary.leave).toBe(0);
  });

  it("stores P/CO when approved CO has punch (2661 / 08-10 half-day consume)", () => {
    const punches = [{ empCode: "2661", punchDate: "2026-10-08" }];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { 2661: { 8: "P" } },
      { 2661: { 8: "CO" } },
      { monthKey: "2026-10", punches }
    );
    expect(merged["2661"][8]).toBe("P/CO");
  });
});
