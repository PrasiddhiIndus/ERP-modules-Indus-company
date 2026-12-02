import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_RULE_VALUE_ROWS,
  RULE_KEYS,
  getCompOffStartDate,
  isThirdSaturdayWorkingDepartment,
  resetAttendanceRulesCache,
  resolveRuleValueFromRows,
  ruleDepartmentKey,
  setCachedRuleRows,
} from "../src/lib/attendanceRules.js";
import {
  isAutoWeekoffDate,
  isManualWoOnWorkingDayPresentCredit,
  isPaidThirdSaturdayWeekoffCell,
  isPaidThirdSaturdayWorkingDeptCell,
  isPlClSlOnPaidThirdSaturdayWeekoff,
  isProductionSaturdayWeekoffPresentCredit,
  registerPresentDayCreditForCell,
  registerPresentDaySummaryCreditForCell,
  registerSummaryLeaveCreditForCell,
} from "../src/lib/attendanceDaily.js";
import { compOffCutoffMonthKey } from "../src/lib/compOffBalance.js";
import {
  departmentHasOwnValue,
  formatRuleValue,
  parseFormValue,
  ruleHistory,
  summarizeRule,
  validateRuleEdit,
} from "../src/pages/adminOperations/rulesConsole/rulesModel.js";

const THIRD_SAT = "2026-10-17";
const SUNDAY = "2026-10-18";

const thirdSatRule = {
  rule_key: RULE_KEYS.thirdSaturdayOff,
  value_type: "boolean",
  default_value: true,
  allows_department: true,
};
const expiryRule = {
  rule_key: RULE_KEYS.coExpiryMonths,
  value_type: "number",
  default_value: 2,
  unit: "months",
  min_value: 1,
  max_value: 24,
};

function row(id, department, value, effective_from, extra = {}) {
  return { id, rule_key: RULE_KEYS.thirdSaturdayOff, department, value, effective_from, ...extra };
}

afterEach(() => resetAttendanceRulesCache());

describe("defaults match the behaviour before the Rules Console", () => {
  it("3rd Saturday is worked by the six plant / maintenance departments only", () => {
    for (const dept of ["Production", "Production-FTC", "Production - Neotech", "Production-Neotech", "R&M", "M&M", "Maintenance-FTC"]) {
      expect(isThirdSaturdayWorkingDepartment(dept), dept).toBe(true);
      expect(isAutoWeekoffDate(THIRD_SAT, dept), dept).toBe(false);
    }
    for (const dept of ["HR", "Finance", "Dahej-HR", "Maintenance"]) {
      expect(isThirdSaturdayWorkingDepartment(dept), dept).toBe(false);
      expect(isAutoWeekoffDate(THIRD_SAT, dept), dept).toBe(true);
    }
  });

  it("Sunday stays a weekly off for everyone", () => {
    expect(isAutoWeekoffDate(SUNDAY, "Production")).toBe(true);
  });

  it("C/O starts in Sep 2026", () => {
    expect(getCompOffStartDate()).toBe("2026-09-01");
    expect(compOffCutoffMonthKey()).toBe("2026-09");
  });

  it("default rows normalise department names", () => {
    expect(ruleDepartmentKey("Production - Neotech")).toBe("production-neotech");
    expect(DEFAULT_RULE_VALUE_ROWS.length).toBeGreaterThan(0);
  });

  it("Dahej HR spelling variants share one department key and keep weekly offs", () => {
    expect(ruleDepartmentKey("Dahej-HR")).toBe("dahej-hr");
    expect(ruleDepartmentKey("Dahej - HR")).toBe("dahej-hr");
    expect(ruleDepartmentKey("Dahej HR")).toBe("dahej-hr");
    for (const dept of ["Dahej-HR", "Dahej HR", "Dahej - HR"]) {
      expect(isAutoWeekoffDate(SUNDAY, dept), dept).toBe(true);
      expect(isAutoWeekoffDate(THIRD_SAT, dept), dept).toBe(true);
    }
  });
});

describe("resolver honours dates and department overrides", () => {
  const rows = [
    row(1, null, true, "2000-01-01"),
    row(2, "Production", false, "2000-01-01"),
    row(3, "HR", false, "2026-11-01"),
    row(4, "Production", null, "2026-12-01"),
  ];

  it("department value applies from its start date", () => {
    expect(resolveRuleValueFromRows(rows, RULE_KEYS.thirdSaturdayOff, { department: "HR", onDate: "2026-10-31" })).toBe(true);
    expect(resolveRuleValueFromRows(rows, RULE_KEYS.thirdSaturdayOff, { department: "HR", onDate: "2026-11-01" })).toBe(false);
  });

  it("a null department value returns to the company default", () => {
    expect(resolveRuleValueFromRows(rows, RULE_KEYS.thirdSaturdayOff, { department: "production", onDate: "2026-11-30" })).toBe(false);
    expect(resolveRuleValueFromRows(rows, RULE_KEYS.thirdSaturdayOff, { department: "production", onDate: "2026-12-01" })).toBe(true);
  });

  it("register helpers use the rule in force on the cell date", () => {
    setCachedRuleRows(rows);
    expect(isAutoWeekoffDate("2026-11-21", "HR")).toBe(false);
    expect(isAutoWeekoffDate(THIRD_SAT, "HR")).toBe(true);
    expect(isPaidThirdSaturdayWeekoffCell("WO", { year: 2026, month: 10, day: 17, department: "HR" })).toBe(true);
    expect(isPaidThirdSaturdayWeekoffCell("WO", { year: 2026, month: 11, day: 21, department: "HR" })).toBe(false);
  });

  it("worked 3rd Saturday does not credit Total present unless marked Present", () => {
    setCachedRuleRows(rows);
    const prod = { year: 2026, month: 10, day: 17, department: "Production" };
    const hr = { year: 2026, month: 10, day: 17, department: "HR" };
    // Free blank/WO credit for worked 3rd Saturday is removed.
    expect(isPaidThirdSaturdayWorkingDeptCell("", prod)).toBe(false);
    expect(isPaidThirdSaturdayWorkingDeptCell("WO", prod)).toBe(false);
    expect(isPaidThirdSaturdayWorkingDeptCell("P", prod)).toBe(false);
    expect(isPaidThirdSaturdayWorkingDeptCell("", hr)).toBe(false);
    expect(registerPresentDaySummaryCreditForCell("", prod)).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("WO", prod)).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("P", prod)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("T", prod)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("WO", { ...prod, day: 4 })).toBe(0); // Sunday WO
    expect(registerPresentDaySummaryCreditForCell("NH/PH", prod)).toBe(1); // NH/PH credit unchanged
    expect(registerPresentDaySummaryCreditForCell("WO", hr)).toBe(1); // office paid 3rd-Sat WO unchanged
  });

  it("Production Total present credits WO on non-3rd Saturdays only", () => {
    setCachedRuleRows(rows);
    // Oct 2026: Sat 3 / 10 / 17 / 24 / 31; Sun 4; 17 = 3rd Saturday.
    const prodSat = { year: 2026, month: 10, day: 3, department: "Production" };
    expect(isProductionSaturdayWeekoffPresentCredit("WO", prodSat)).toBe(true);
    expect(isProductionSaturdayWeekoffPresentCredit("WO", { ...prodSat, day: 24 })).toBe(true);
    expect(isProductionSaturdayWeekoffPresentCredit("WO", { ...prodSat, day: 17 })).toBe(false); // worked 3rd Sat
    expect(isProductionSaturdayWeekoffPresentCredit("WO", { ...prodSat, day: 4 })).toBe(false); // Sunday
    expect(isProductionSaturdayWeekoffPresentCredit("P", prodSat)).toBe(false);
    expect(isProductionSaturdayWeekoffPresentCredit("WO", { ...prodSat, department: "HR" })).toBe(false);
    expect(registerPresentDaySummaryCreditForCell("WO", prodSat)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("WO", { ...prodSat, day: 24 })).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("WO", { ...prodSat, day: 17 })).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("WO", { ...prodSat, day: 4 })).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("WO", { ...prodSat, department: "HR" })).toBe(0);
  });

  it("PL/CL/SL on paid 3rd-Saturday weekoff counts 1 in Total present only", () => {
    setCachedRuleRows(rows);
    // Oct 2026: 17 = 3rd Saturday (WO for HR); 18 = Sunday WO.
    const thirdSat = { year: 2026, month: 10, day: 17, department: "HR" };
    const sunday = { year: 2026, month: 10, day: 18, department: "HR" };
    expect(isPlClSlOnPaidThirdSaturdayWeekoff("PL", thirdSat)).toBe(true);
    expect(isPlClSlOnPaidThirdSaturdayWeekoff("CL", thirdSat)).toBe(true);
    expect(isPlClSlOnPaidThirdSaturdayWeekoff("SL", thirdSat)).toBe(true);
    expect(isPlClSlOnPaidThirdSaturdayWeekoff("PL", sunday)).toBe(false);
    expect(registerPresentDaySummaryCreditForCell("PL", thirdSat)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("PL", sunday)).toBe(0);
    // Leave tally still counts the PL mark; day-level present stays 0 on weekoff leave.
    expect(registerSummaryLeaveCreditForCell("PL", thirdSat)).toBe(1);
    expect(registerPresentDayCreditForCell("PL", thirdSat)).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("WO", thirdSat)).toBe(1);
  });

  it("manual WO on a working day credits 1 in Total present only", () => {
    setCachedRuleRows(rows);
    // Production works 3rd Saturday; Monday 5 Oct 2026 is always a working day.
    const workedThirdSat = { year: 2026, month: 10, day: 17, department: "Production", markSource: "manual" };
    const monday = { year: 2026, month: 10, day: 5, department: "HR", markSource: "manual" };
    const autoSunday = { year: 2026, month: 10, day: 4, department: "HR", markSource: "auto_wo" };
    const blankMonday = { year: 2026, month: 10, day: 5, department: "HR", markSource: "manual" };
    expect(isManualWoOnWorkingDayPresentCredit("WO", workedThirdSat)).toBe(true);
    expect(isManualWoOnWorkingDayPresentCredit("WO", monday)).toBe(true);
    expect(isManualWoOnWorkingDayPresentCredit("WO", autoSunday)).toBe(false);
    expect(isManualWoOnWorkingDayPresentCredit("WO", { ...monday, markSource: null })).toBe(false);
    expect(isManualWoOnWorkingDayPresentCredit("", blankMonday)).toBe(false);
    expect(registerPresentDaySummaryCreditForCell("WO", workedThirdSat)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("WO", monday)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("WO", autoSunday)).toBe(0);
    expect(registerPresentDaySummaryCreditForCell("", blankMonday)).toBe(0);
    // Day-level present credit stays unchanged (WO is not a present mark).
    expect(registerPresentDayCreditForCell("WO", monday)).toBe(0);
  });

  it("C/O start date follows the saved value", () => {
    setCachedRuleRows([{ id: 9, rule_key: RULE_KEYS.coStartDate, department: null, value: "2026-10-01", effective_from: "2000-01-01" }]);
    expect(compOffCutoffMonthKey()).toBe("2026-10");
  });
});

describe("Rules Console model", () => {
  const values = [
    row(1, null, true, "2000-01-01"),
    row(2, "Production", false, "2000-01-01"),
    row(3, "R&M", false, "2000-01-01"),
    row(4, "HR", false, "2026-11-01"),
  ];

  it("summarises company value, departments that differ and scheduled changes", () => {
    const s = summarizeRule(thirdSatRule, values, "2026-10-08");
    expect(s.companyValue).toBe(true);
    expect(s.differences.map((d) => d.department)).toEqual(["Production", "R&M"]);
    expect(s.scheduled.map((r) => r.department)).toEqual(["HR"]);
  });

  it("knows which departments have their own value", () => {
    expect(departmentHasOwnValue(values, RULE_KEYS.thirdSaturdayOff, "production", "2026-10-08")).toBe(true);
    expect(departmentHasOwnValue(values, RULE_KEYS.thirdSaturdayOff, "HR", "2026-10-08")).toBe(false);
  });

  it("formats values in plain language", () => {
    expect(formatRuleValue(thirdSatRule, false)).toBe("No");
    expect(formatRuleValue(expiryRule, 2)).toBe("2 months");
    expect(formatRuleValue({ value_type: "date" }, "2026-09-01")).toBe("01/09/2026");
    expect(formatRuleValue(thirdSatRule, null)).toBe("Company default");
  });

  it("validates edits", () => {
    const today = "2026-10-08";
    const ok = { department: null, value: 3, effectiveFrom: today, reason: "Policy update" };
    expect(validateRuleEdit(expiryRule, ok, today)).toEqual({});
    expect(validateRuleEdit(expiryRule, { ...ok, value: 30 }, today).value).toMatch(/between/);
    expect(validateRuleEdit(expiryRule, { ...ok, value: 1.5 }, today).value).toMatch(/whole/);
    expect(validateRuleEdit(expiryRule, { ...ok, effectiveFrom: "2026-10-01" }, today).effectiveFrom).toMatch(/today or later/);
    expect(validateRuleEdit(expiryRule, { ...ok, reason: "" }, today).reason).toBeTruthy();
    expect(validateRuleEdit(thirdSatRule, { ...ok, value: null }, today).value).toMatch(/needs a value/);
    expect(validateRuleEdit(thirdSatRule, { ...ok, department: "HR", value: null }, today)).toEqual({});
  });

  it("history leaves out the original setup rows", () => {
    const withChange = [...values, row(5, "HR", false, "2026-10-09", { created_at: "2026-10-08T10:00:00Z" })];
    expect(ruleHistory(thirdSatRule, withChange).map((h) => h.id)).toEqual([5, 4]);
  });

  it("parses form values", () => {
    expect(parseFormValue(thirdSatRule, "false")).toBe(false);
    expect(parseFormValue(thirdSatRule, "__inherit")).toBe(null);
    expect(parseFormValue(expiryRule, "4")).toBe(4);
  });
});
