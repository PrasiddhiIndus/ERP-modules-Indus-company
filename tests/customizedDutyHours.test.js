import { describe, expect, it } from "vitest";
import {
  attendanceCodesForSite,
  categorizeAttendanceRecord,
  computeEmployeeTotals,
  customDutyToDayCredit,
  customDutyToHours,
  formatCustomDutyValue,
  getDutyContribution,
  getRecordDutyContribution,
  parseCustomDutyValue,
  siteAllowsCustomizedDutyHours,
} from "../src/lib/siteAttendance/attendanceRules.js";
import { mapAttendanceMark } from "../src/lib/siteAttendance/import/markDictionary.js";
import { multiDesigHasDutyCode } from "../src/lib/siteAttendance/multiDesignation.js";

describe("customized duty hours", () => {
  const siteOff = { customized_duty_hours: false, duty_hours: 8, shift_type: "GENERAL" };
  const siteOn = { customized_duty_hours: true, duty_hours: 8, shift_type: "GENERAL", nh_ph_present: 1 };
  const site12 = { customized_duty_hours: true, duty_hours: 12, shift_type: "GENERAL", nh_ph_present: 1 };
  /** Grasim Industries Ltd. — production site settings (id 48). */
  const grasim = {
    customized_duty_hours: true,
    duty_hours: 8,
    shift_type: "GENERAL",
    site_name: "Grasim Industries Ltd.",
  };

  it("parses and formats custom duty values", () => {
    expect(parseCustomDutyValue("0.5")).toBe(0.5);
    expect(parseCustomDutyValue("0.75")).toBe(0.75);
    expect(parseCustomDutyValue("4")).toBe(4);
    expect(parseCustomDutyValue("4.1")).toBe(4.1);
    expect(parseCustomDutyValue("8")).toBe(8);
    expect(parseCustomDutyValue("P")).toBeNull();
    expect(parseCustomDutyValue("25")).toBeNull();
    expect(formatCustomDutyValue(0.75)).toBe("0.75");
    expect(formatCustomDutyValue(8)).toBe("8");
  });

  it("converts duty hours to day credit using site duty_hours (not raw hours as days)", () => {
    expect(customDutyToDayCredit("0.5", siteOn)).toBe(0.5);
    expect(customDutyToDayCredit("0.75", siteOn)).toBe(0.75);
    expect(customDutyToDayCredit("4", siteOn)).toBe(0.5);
    expect(customDutyToDayCredit("4.1", siteOn)).toBe(0.51);
    expect(customDutyToDayCredit("8", siteOn)).toBe(1);
    expect(customDutyToDayCredit("6", site12)).toBe(0.5);
    expect(customDutyToDayCredit("12", site12)).toBe(1);
    expect(customDutyToHours("4.1", siteOn)).toBe(4.1);
    expect(customDutyToHours("0.5", siteOn)).toBe(4);
  });

  it("only counts numeric duty when the site flag is on", () => {
    expect(siteAllowsCustomizedDutyHours(siteOn)).toBe(true);
    expect(getDutyContribution("0.75", siteOff)).toBe(0);
    expect(getDutyContribution("0.75", siteOn)).toBe(0.75);
    expect(getDutyContribution("4.1", siteOn)).toBe(0.51);
    expect(getDutyContribution("P", siteOn)).toBe(1);
    expect(getDutyContribution("HD", siteOn)).toBe(0.5);
    expect(getRecordDutyContribution({ att_code: "4", ot_hours: 0 }, siteOn)).toBe(0.5);
    expect(getRecordDutyContribution({ att_code: "8", ot_hours: 0 }, siteOn)).toBe(1);
  });

  it("keeps letter codes only in the dropdown list (Custom duty is a separate option)", () => {
    expect(attendanceCodesForSite(siteOff)).toEqual(attendanceCodesForSite(siteOn));
    expect(attendanceCodesForSite(siteOn)).toEqual(
      expect.arrayContaining(["", "P", "HD", "WO", "L"])
    );
    expect(attendanceCodesForSite(siteOn)).not.toContain("0.75");
    expect(attendanceCodesForSite(siteOn)).not.toContain("4");
  });

  it("rolls custom values into employee present totals as day credits", () => {
    const employee = { id: 1, joining_date: "2026-01-01", designation: "FIREMAN" };
    const days = [
      { dateString: "2026-11-01", date: new Date(2026, 10, 1) },
      { dateString: "2026-11-02", date: new Date(2026, 10, 2) },
      { dateString: "2026-11-03", date: new Date(2026, 10, 3) },
    ];
    const map = {
      "1_2026-11-01": { att_code: "0.5", ot_hours: 0 },
      "1_2026-11-02": { att_code: "0.75", ot_hours: 0 },
      "1_2026-11-03": { att_code: "8", ot_hours: 0 },
    };
    const totals = computeEmployeeTotals(
      employee,
      days,
      (id, date) => map[`${id}_${date}`],
      siteOn
    );
    // 0.5 d + 0.75 d + (8 h ÷ 8) = 2.25 days — not 9.25
    expect(totals.totalPresent).toBe(2.25);
  });

  it("Grasim Industries Ltd.: 9×P + custom duty 4.1 h → ~9.5 days (not 13.1)", () => {
    const employee = {
      id: 10076,
      joining_date: "2020-01-01",
      designation: "FIREMAN",
      full_name: "Grasim sample",
    };
    const days = [];
    const map = {};
    // 9 regular Present days
    for (let d = 1; d <= 9; d += 1) {
      const dateString = `2026-11-${String(d).padStart(2, "0")}`;
      days.push({ dateString, date: new Date(2026, 10, d) });
      map[`10076_${dateString}`] = { att_code: "P", ot_hours: 0 };
    }
    // 1 Custom Duty half-day entered as 4.1 hours (≈ 4 h 10 m display)
    days.push({ dateString: "2026-11-10", date: new Date(2026, 10, 10) });
    map["10076_2026-11-10"] = { att_code: "4.1", ot_hours: 0 };

    const totals = computeEmployeeTotals(
      employee,
      days,
      (id, date) => map[`${id}_${date}`],
      grasim
    );

    expect(customDutyToDayCredit("4.1", grasim)).toBe(0.51);
    expect(getDutyContribution("4.1", grasim)).toBe(0.51);
    // Must not treat 4.1 hours as 4.1 days (old bug → 13.1)
    expect(totals.totalPresent).not.toBe(13.1);
    expect(totals.totalPresent).toBe(9.51);
    // Business expectation quoted as ~9.5 days
    expect(Math.round(totals.totalPresent * 10) / 10).toBe(9.5);
  });

  it("combines HD letter marks with custom duty hours on 8 h and 12 h shifts", () => {
    const employee = { id: 2, joining_date: "2026-01-01", designation: "GUARD" };
    const days = [
      { dateString: "2026-11-01", date: new Date(2026, 10, 1) },
      { dateString: "2026-11-02", date: new Date(2026, 10, 2) },
      { dateString: "2026-11-03", date: new Date(2026, 10, 3) },
    ];
    const map8 = {
      "2_2026-11-01": { att_code: "P", ot_hours: 0 },
      "2_2026-11-02": { att_code: "HD", ot_hours: 0 },
      "2_2026-11-03": { att_code: "4", ot_hours: 0 },
    };
    expect(
      computeEmployeeTotals(employee, days, (id, date) => map8[`${id}_${date}`], siteOn).totalPresent
    ).toBe(2); // 1 + 0.5 + 0.5

    const map12 = {
      "2_2026-11-01": { att_code: "P", ot_hours: 0 },
      "2_2026-11-02": { att_code: "HD", ot_hours: 0 },
      "2_2026-11-03": { att_code: "6", ot_hours: 0 },
    };
    expect(
      computeEmployeeTotals(employee, days, (id, date) => map12[`${id}_${date}`], site12).totalPresent
    ).toBe(2); // 1 + 0.5 + (6/12)
  });

  it("categorizes custom duty by day credit (hours>1 become half/present after conversion)", () => {
    expect(categorizeAttendanceRecord({ att_code: "0.5" }, siteOn)).toBe("half");
    expect(categorizeAttendanceRecord({ att_code: "4.1" }, siteOn)).toBe("half");
    expect(categorizeAttendanceRecord({ att_code: "8" }, siteOn)).toBe("present");
    expect(categorizeAttendanceRecord({ att_code: "12" }, site12)).toBe("present");
    expect(multiDesigHasDutyCode("0.75")).toBe(true);
    expect(multiDesigHasDutyCode("4.1")).toBe(true);
  });

  it("maps numeric import marks only when customized duty is enabled", () => {
    expect(mapAttendanceMark("0.75", "GENERAL").kind).toBe("unknown");
    expect(mapAttendanceMark("0.75", "GENERAL", { customizedDutyHours: true })).toEqual(
      expect.objectContaining({ kind: "mapped", code: "0.75" })
    );
    expect(mapAttendanceMark("4", "GENERAL", { customizedDutyHours: true }).code).toBe("4");
    expect(mapAttendanceMark("4.1", "GENERAL", { customizedDutyHours: true }).code).toBe("4.1");
  });
});
