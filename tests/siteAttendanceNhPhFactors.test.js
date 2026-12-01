import { describe, expect, it } from "vitest";
import {
  computeEmployeeTotals,
  getDutyContribution,
  resolveNhPhFactor,
} from "../src/lib/siteAttendance/attendanceRules.js";

describe("resolveNhPhFactor", () => {
  it("keeps zero, defaults blank/invalid to 1", () => {
    expect(resolveNhPhFactor(0)).toBe(0);
    expect(resolveNhPhFactor("0")).toBe(0);
    expect(resolveNhPhFactor("")).toBe(1);
    expect(resolveNhPhFactor(null)).toBe(1);
    expect(resolveNhPhFactor(undefined)).toBe(1);
    expect(resolveNhPhFactor("  ")).toBe(1);
    expect(resolveNhPhFactor("x")).toBe(1);
    expect(resolveNhPhFactor(-1)).toBe(1);
    expect(resolveNhPhFactor("2")).toBe(2);
    expect(resolveNhPhFactor(1.5)).toBe(1.5);
  });
});

describe("NH/PH Site Master factors on attendance totals", () => {
  const employee = { id: 1, joining_date: "2025-01-01", designation: "FIREMAN" };
  const holiday = "2026-01-26";
  const workday = "2026-01-27";
  const days = [
    { dateString: holiday, date: new Date(2026, 0, 26) },
    { dateString: workday, date: new Date(2026, 0, 27) },
  ];

  const site = {
    nh_ph_dates: [{ date: holiday, remarks: "Republic Day" }],
    nh_ph_present: 2,
    nh_ph_leave: 0,
    nh_ph_weekoff: 1.5,
    weekoff_counts_as_present: false,
  };

  it("uses NH/PH if Present for P on a holiday (P column + NH/PH total)", () => {
    const map = {
      [`1_${holiday}`]: { att_code: "P", ot_hours: 0 },
      [`1_${workday}`]: { att_code: "P", ot_hours: 0 },
    };
    const totals = computeEmployeeTotals(employee, days, (id, d) => map[`${id}_${d}`], site);
    expect(totals.totalPresent).toBe(3); // 2 on NH + 1 on workday
    expect(totals.totalNH_PH).toBe(2);
    expect(getDutyContribution("P", site, holiday)).toBe(2);
    expect(getDutyContribution("P", site, workday)).toBe(1);
  });

  it("uses NH/PH if Leave (including zero) for L on a holiday", () => {
    const map = {
      [`1_${holiday}`]: { att_code: "L", ot_hours: 0 },
      [`1_${workday}`]: { att_code: "L", ot_hours: 0 },
    };
    const totals = computeEmployeeTotals(employee, days, (id, d) => map[`${id}_${d}`], site);
    expect(totals.totalLeave).toBe(1); // 0 on NH + 1 on workday
    expect(totals.totalNH_PH).toBe(0);
  });

  it("uses NH/PH if Week-off for WO on a holiday", () => {
    const map = {
      [`1_${holiday}`]: { att_code: "WO", ot_hours: 0 },
      [`1_${workday}`]: { att_code: "WO", ot_hours: 0 },
    };
    const totals = computeEmployeeTotals(employee, days, (id, d) => map[`${id}_${d}`], site);
    expect(totals.totalWeekoff).toBe(2.5); // 1.5 + 1
    expect(totals.appliedWeekoff).toBe(2.5);
    expect(totals.totalNH_PH).toBe(1.5);
  });

  it("treats blank Site Master factors as default 1 without breaking non-NH days", () => {
    const blankSite = {
      nh_ph_dates: [holiday],
      nh_ph_present: "",
      nh_ph_leave: null,
      nh_ph_weekoff: undefined,
    };
    const map = {
      [`1_${holiday}`]: { att_code: "P", ot_hours: 0 },
      [`1_${workday}`]: { att_code: "P", ot_hours: 0 },
    };
    const totals = computeEmployeeTotals(employee, days, (id, d) => map[`${id}_${d}`], blankSite);
    expect(totals.totalPresent).toBe(2);
    expect(totals.totalNH_PH).toBe(1);
  });
});
