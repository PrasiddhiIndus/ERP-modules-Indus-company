import { describe, expect, it } from "vitest";
import {
  computeEmployeeRegisterSummary,
  registerSummaryLwpCredit,
} from "../src/lib/attendanceDaily.js";

describe("registerSummaryLwpCredit", () => {
  it("counts full LWP as 1", () => {
    expect(registerSummaryLwpCredit("LWP")).toBe(1);
    expect(registerSummaryLwpCredit("lwp")).toBe(1);
  });

  it("counts punch and LWP composites as 0.5", () => {
    expect(registerSummaryLwpCredit("P/LWP")).toBe(0.5);
    expect(registerSummaryLwpCredit("LWP/P")).toBe(0.5);
    expect(registerSummaryLwpCredit("LWP/PL")).toBe(0.5);
    expect(registerSummaryLwpCredit("LWP/SL")).toBe(0.5);
    expect(registerSummaryLwpCredit("LWP/CL")).toBe(0.5);
  });

  it("counts WFH/LWP and P(OD)/LWP halves as 0.5", () => {
    expect(registerSummaryLwpCredit("WFH/LWP")).toBe(0.5);
    expect(registerSummaryLwpCredit("P(OD)/LWP")).toBe(0.5);
  });

  it("ignores non-LWP marks", () => {
    expect(registerSummaryLwpCredit("P")).toBe(0);
    expect(registerSummaryLwpCredit("PL")).toBe(0);
    expect(registerSummaryLwpCredit("P/CL")).toBe(0);
    expect(registerSummaryLwpCredit("WFH")).toBe(0);
    expect(registerSummaryLwpCredit("WFH/SL")).toBe(0);
    expect(registerSummaryLwpCredit("")).toBe(0);
  });

  it("aggregates employee LWP summary with day fractions", () => {
    const row = {
      empCode: "1001",
      department: "Admin",
      dayMarks: {
        1: "LWP",
        2: "P/LWP",
        3: "LWP/PL",
        4: "WFH/LWP",
        5: "P(OD)/LWP",
        6: "P",
      },
    };
    const summary = computeEmployeeRegisterSummary(row, {}, 6, { year: 2026, month: 12 });
    expect(summary.lwp).toBe(3); // 1 + 0.5 + 0.5 + 0.5 + 0.5
  });
});
