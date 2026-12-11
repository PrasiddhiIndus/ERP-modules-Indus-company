import { describe, it, expect } from "vitest";
import {
  attachRegisterRowSummaries,
  buildPunchLookupByEmpDate,
  isRegisterSinglePunchBluePresent,
  registerPresentDayCreditForCell,
  registerPresentDaySummaryCreditForCell,
  resolveRegisterMarkCellColors,
  resolveRegisterPurplePresentDisplay,
  shouldRenderPodAsPresentGreen,
  SINGLE_PUNCH_BLUE_PRESENT_START_MONTH,
  REGISTER_MARK_HALF_WFH_ALONE,
  REGISTER_BULK_BUTTON_CLASS,
} from "../src/lib/attendanceDaily.js";

describe("single-punch sky-blue Present (from 2026-12)", () => {
  it("starts in the configured month", () => {
    expect(SINGLE_PUNCH_BLUE_PRESENT_START_MONTH).toBe("2026-12");
    expect(isRegisterSinglePunchBluePresent("P", { year: 2026, month: 11, punchCount: 1 })).toBe(
      false
    );
    expect(isRegisterSinglePunchBluePresent("P", { year: 2026, month: 12, punchCount: 1 })).toBe(
      true
    );
  });

  it("applies only to plain P with exactly one punch — never P(OD)/tour", () => {
    const ctx = { year: 2026, month: 12, punchCount: 1 };
    expect(isRegisterSinglePunchBluePresent("P", ctx)).toBe(true);
    expect(isRegisterSinglePunchBluePresent("P(OD)", ctx)).toBe(false);
    expect(isRegisterSinglePunchBluePresent("T", ctx)).toBe(false);
    expect(isRegisterSinglePunchBluePresent("P", { ...ctx, punchCount: 2 })).toBe(false);
    expect(isRegisterSinglePunchBluePresent("P/CL", ctx)).toBe(false);
  });

  it("credits 1 Total Present for single-punch blue P from Dec 2026 (multi-punch unchanged)", () => {
    const blue = { year: 2026, month: 12, day: 7, punchCount: 1 };
    expect(registerPresentDayCreditForCell("P", blue)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("P", blue)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("P(OD)", blue)).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("T", blue)).toBe(1);
    // Prior months keep full credit even with one punch.
    expect(
      registerPresentDaySummaryCreditForCell("P", { year: 2026, month: 11, day: 7, punchCount: 1 })
    ).toBe(1);
    // Two punches keep full credit in the start month.
    expect(
      registerPresentDaySummaryCreditForCell("P", { year: 2026, month: 12, day: 7, punchCount: 2 })
    ).toBe(1);
  });

  it("uses sky-blue for single-punch P and Present green for solid P(OD) from start month", () => {
    expect(
      resolveRegisterPurplePresentDisplay({
        mark: "P",
        punchInfo: { punchCount: 1, punchIn: "09:00" },
        year: 2026,
        month: 12,
      })
    ).toBe(true);
    expect(
      resolveRegisterPurplePresentDisplay({
        mark: "P",
        punchInfo: { punchCount: 2, punchIn: "09:00", punchOut: "18:00" },
        year: 2026,
        month: 12,
      })
    ).toBe(false);
    expect(
      resolveRegisterPurplePresentDisplay({
        mark: "P(OD)",
        punchInfo: { punchCount: 1, punchIn: "09:00" },
        year: 2026,
        month: 12,
      })
    ).toBe(false);

    expect(shouldRenderPodAsPresentGreen("P(OD)", { year: 2026, month: 12 })).toBe(true);
    expect(shouldRenderPodAsPresentGreen("T", { year: 2026, month: 12 })).toBe(true);
    expect(shouldRenderPodAsPresentGreen("P(OD)", { year: 2026, month: 11 })).toBe(false);

    expect(resolveRegisterMarkCellColors("P", { purplePresent: true }).bg).toBe("#0ea5e9");
    expect(resolveRegisterMarkCellColors("P(OD)", { podPresentGreen: true }).bg).toBe("#1a7a1a");
    expect(resolveRegisterMarkCellColors("T", { podPresentGreen: true }).bg).toBe("#1a7a1a");
    expect(resolveRegisterMarkCellColors("P(OD)").bg).toBe("#9a2a9a");
  });

  it("keeps prior-month unusual-window blue display (not punch-count based)", () => {
    expect(
      resolveRegisterPurplePresentDisplay({
        mark: "P",
        punchInfo: { punchCount: 1, punchIn: "09:00" },
        year: 2026,
        month: 11,
      })
    ).toBe(false);
    expect(
      resolveRegisterPurplePresentDisplay({
        mark: "P",
        punchInfo: { punchCount: 2, punchIn: "12:30", punchOut: "18:00" },
        year: 2026,
        month: 11,
      })
    ).toBe(true);
  });

  it("counts single-punch and multi-punch Present as 1 in Total present from Dec 2026", () => {
    // Wednesday 2026-12-09 — working day, not Sunday/WO edge cases.
    const dayMarks = { 9: "P" };
    const punches = [{ empCode: "1001", punchDate: "2026-12-09", punchTime: "09:15" }];
    const punchByEmpDate = buildPunchLookupByEmpDate(punches);
    expect(punchByEmpDate.get("1001|2026-12-09")?.punchCount).toBe(1);

    const [row] = attachRegisterRowSummaries(
      [{ empCode: "1001", employeeName: "Test", department: "HR", dayMarks }],
      {},
      31,
      { year: 2026, month: 12, punchByEmpDate }
    );
    expect(row.summary.totalPresent).toBe(1);

    const [withTwoPunches] = attachRegisterRowSummaries(
      [{ empCode: "1001", employeeName: "Test", department: "HR", dayMarks }],
      {},
      31,
      {
        year: 2026,
        month: 12,
        punchByEmpDate: buildPunchLookupByEmpDate([
          { empCode: "1001", punchDate: "2026-12-09", punchTime: "09:15" },
          { empCode: "1001", punchDate: "2026-12-09", punchTime: "18:00" },
        ]),
      }
    );
    expect(withTwoPunches.summary.totalPresent).toBe(1);

    const [podPriority] = attachRegisterRowSummaries(
      [{ empCode: "1001", employeeName: "Test", department: "HR", dayMarks: { 9: "P(OD)" } }],
      {},
      31,
      { year: 2026, month: 12, punchByEmpDate }
    );
    expect(podPriority.summary.totalPresent).toBe(1);

    // Prior month: single punch still credits 1 (historical behaviour unchanged).
    const [historical] = attachRegisterRowSummaries(
      [{ empCode: "1001", employeeName: "Test", department: "HR", dayMarks: { 9: "P" } }],
      {},
      30,
      {
        year: 2026,
        month: 11,
        punchByEmpDate: buildPunchLookupByEmpDate([
          { empCode: "1001", punchDate: "2026-11-09", punchTime: "09:15" },
        ]),
      }
    );
    expect(historical.summary.totalPresent).toBe(1);
  });
});

describe("WFH cell colour uses Present green", () => {
  const presentGreen = "#1a7a1a";

  it("solid WFH and half-WFH alone match Present green", () => {
    expect(resolveRegisterMarkCellColors("WFH").bg).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors("WFH").border).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors(REGISTER_MARK_HALF_WFH_ALONE).bg).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors(REGISTER_MARK_HALF_WFH_ALONE).topLeft).toBe(presentGreen);
  });

  it("WFH halves in composites use Present green (not info blue)", () => {
    expect(resolveRegisterMarkCellColors("P/WFH").bottomRight).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors("P(OD)/WFH").bottomRight).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors("WFH/SL").topLeft).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors("WFH/CL").topLeft).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors("WFH/PL").topLeft).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors("WFH/LWP").topLeft).toBe(presentGreen);
  });

  it("Mark WFH bulk button uses Present success styling", () => {
    expect(REGISTER_BULK_BUTTON_CLASS.WFH).toContain("bg-success");
    expect(REGISTER_BULK_BUTTON_CLASS.WFH).not.toContain("bg-info");
  });

  it("keeps single-punch Present sky-blue distinct from WFH green", () => {
    expect(resolveRegisterMarkCellColors("P", { purplePresent: true }).bg).toBe("#0ea5e9");
    expect(resolveRegisterMarkCellColors("WFH").bg).toBe(presentGreen);
    expect(resolveRegisterMarkCellColors("P").bg).toBe(presentGreen);
  });
});
