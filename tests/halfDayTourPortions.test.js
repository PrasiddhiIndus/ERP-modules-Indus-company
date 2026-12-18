import { describe, expect, it } from "vitest";
import {
  canPunchSyncOverwriteExisting,
  isRegisterTourCompositeMark,
} from "../shared/attendanceRegisterSync.mjs";
import {
  canTourSyncApplyToExisting,
  canonicalTourLeaveCompositeMark,
  canonicalTourWfhCompositeMark,
  computeEmployeeRegisterSummary,
  halfDayLeaveTypeFromCompositeMark,
  mergeApprovedLeaveMarksIntoManualMarks,
  mergeApprovedTourIntoRegisterView,
  mergeApprovedTourPortionsIntoManualMarks,
  mergeApprovedWfhMarksIntoManualMarks,
  normalizeRegisterMarkForDb,
  registerMarkCompositeDisplayParts,
  registerMarkDisplayValue,
  registerPlSlClLeaveDayWeight,
  registerPresentDayCredit,
  registerPresentDaySummaryCreditForCell,
  registerSummaryLeaveCredit,
  registerSummaryWfhCredit,
  resolveRegisterCellDisplayMark,
  REGISTER_MARK_HALF_TOUR_ALONE,
  REGISTER_MARK_HALF_WFH_ALONE,
} from "../src/lib/attendanceDaily.js";

describe("half-day tour mark normalization", () => {
  it("stores P/P(OD), P(OD)/{TYPE}, and P(OD)/WFH without collapsing to L", () => {
    expect(normalizeRegisterMarkForDb("P/P(OD)")).toBe("P/P(OD)");
    expect(normalizeRegisterMarkForDb("P(OD)/P")).toBe("P(OD)/P");
    expect(normalizeRegisterMarkForDb("P(OD)/SL")).toBe("P(OD)/SL");
    expect(normalizeRegisterMarkForDb("SL/P(OD)")).toBe("P(OD)/SL");
    expect(normalizeRegisterMarkForDb("P(OD)/WFH")).toBe("P(OD)/WFH");
    expect(normalizeRegisterMarkForDb("WFH/P(OD)")).toBe("P(OD)/WFH");
    expect(canonicalTourLeaveCompositeMark("CL/P(OD)")).toBe("P(OD)/CL");
    expect(canonicalTourWfhCompositeMark("WFH/P(OD)")).toBe("P(OD)/WFH");
    expect(isRegisterTourCompositeMark("P(OD)/PL")).toBe(true);
    expect(halfDayLeaveTypeFromCompositeMark("P(OD)/CL")).toBe("CL");
    expect(halfDayLeaveTypeFromCompositeMark("WFH/SL")).toBe("SL");
    expect(registerPlSlClLeaveDayWeight("P(OD)/CL", "CL")).toBe(0.5);
    expect(registerPlSlClLeaveDayWeight("WFH/CL", "CL")).toBe(0.5);
    expect(registerPlSlClLeaveDayWeight("LWP/CL", "CL")).toBe(0.5);
    expect(registerPlSlClLeaveDayWeight("LWP/SL", "SL")).toBe(0.5);
    expect(registerPlSlClLeaveDayWeight("LWP/PL", "PL")).toBe(0.5);
    expect(registerPlSlClLeaveDayWeight("LWP/CL", "SL")).toBe(0);
    expect(registerPlSlClLeaveDayWeight("P/P(OD)", "CL")).toBe(0);
  });

  it("never persists display-only half tour alone", () => {
    expect(normalizeRegisterMarkForDb(REGISTER_MARK_HALF_TOUR_ALONE)).toBeNull();
  });
});

describe("half-day tour credits (Indus One parity)", () => {
  it("counts full-day T / P(OD) as 1 present", () => {
    expect(registerPresentDayCredit("T")).toBe(1);
    expect(registerPresentDayCredit("P(OD)")).toBe(1);
  });

  it("counts P/P(OD) as 1 Total present", () => {
    expect(registerPresentDayCredit("P/P(OD)")).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("P/P(OD)", { year: 2026, month: 12, day: 1 })).toBe(1);
    expect(registerSummaryLeaveCredit("P/P(OD)")).toBe(0);
    expect(registerSummaryWfhCredit("P/P(OD)")).toBe(0);
  });

  it("counts P(OD)/SL as 1 Total present and 0.5 leave", () => {
    expect(registerPresentDaySummaryCreditForCell("P(OD)/SL", { year: 2026, month: 12, day: 1 })).toBe(1);
    expect(registerSummaryLeaveCredit("P(OD)/SL")).toBe(0.5);
  });

  it("counts P(OD)/LWP as 0.5 Total present", () => {
    expect(registerPresentDaySummaryCreditForCell("P(OD)/LWP", { year: 2026, month: 12, day: 1 })).toBe(
      0.5
    );
    expect(registerSummaryLeaveCredit("P(OD)/LWP")).toBe(0.5);
  });

  it("counts P(OD)/WFH as 1 Total present, 0.5 wfh, 0 leave", () => {
    expect(registerPresentDaySummaryCreditForCell("P(OD)/WFH", { year: 2026, month: 12, day: 1 })).toBe(
      1
    );
    expect(registerSummaryWfhCredit("P(OD)/WFH")).toBe(0.5);
    expect(registerSummaryLeaveCredit("P(OD)/WFH")).toBe(0);
  });

  it("counts half tour alone as 0.5 present", () => {
    expect(registerPresentDayCredit(REGISTER_MARK_HALF_TOUR_ALONE)).toBe(0.5);
    expect(registerMarkDisplayValue(REGISTER_MARK_HALF_TOUR_ALONE)).toBe("P(OD) | —");
    expect(registerSummaryLeaveCredit(REGISTER_MARK_HALF_TOUR_ALONE)).toBe(0);
  });

  it("aggregates employee summary portions once each", () => {
    const row = {
      empCode: "1001",
      department: "Admin",
      dayMarks: {
        1: "T",
        2: "P/P(OD)",
        3: "P(OD)/SL",
        4: "P(OD)/WFH",
        5: REGISTER_MARK_HALF_TOUR_ALONE,
      },
    };
    const summary = computeEmployeeRegisterSummary(row, {}, 5, { year: 2026, month: 12 });
    expect(summary.leave).toBe(0.5);
    expect(summary.wfh).toBe(0.5);
    expect(summary.totalPresent).toBe(4.5); // 1 + 1 + 1 + 1 + 0.5
  });
});

describe("punch sync must not overwrite tour ownership", () => {
  it("blocks tour composites and half tour alone", () => {
    expect(
      canPunchSyncOverwriteExisting({ mark: "T", mark_source: "tour", tour_request_id: "t1" })
    ).toBe(false);
    expect(
      canPunchSyncOverwriteExisting({ mark: "P/P(OD)", mark_source: "tour", tour_request_id: "t1" })
    ).toBe(false);
    expect(
      canPunchSyncOverwriteExisting({
        mark: "P(OD)/SL",
        mark_source: "leave",
        leave_request_id: "l1",
        tour_request_id: "t1",
      })
    ).toBe(false);
    expect(
      canPunchSyncOverwriteExisting({ mark: "P(OD)/WFH", mark_source: "tour", tour_request_id: "t1" })
    ).toBe(false);
  });
});

describe("full-day tour sync must not overwrite half-tour ledger cells", () => {
  it("blocks blank mark with tour_request_id (ledger-only half tour)", () => {
    expect(
      canTourSyncApplyToExisting({
        mark: null,
        mark_source: "tour",
        tour_request_id: "t1",
      })
    ).toBe(false);
  });

  it("blocks composed half-tour cells", () => {
    expect(
      canTourSyncApplyToExisting({ mark: "P/P(OD)", mark_source: "tour", tour_request_id: "t1" })
    ).toBe(false);
    expect(
      canTourSyncApplyToExisting({
        mark: REGISTER_MARK_HALF_TOUR_ALONE,
        mark_source: "tour",
        tour_request_id: "t1",
      })
    ).toBe(false);
  });
});

describe("half-day tour + leave cell display (same column)", () => {
  it("keeps P(OD)/{TYPE} for display — does not rewrite to P/{TYPE}", () => {
    for (const mark of ["P(OD)/CL", "P(OD)/SL", "P(OD)/PL", "P(OD)/LWP", "P(OD)/CO"]) {
      expect(resolveRegisterCellDisplayMark(mark, null)).toBe(mark);
      expect(resolveRegisterCellDisplayMark(mark, { punchIn: "09:00", punchOut: "18:00" })).toBe(mark);
      expect(resolveRegisterCellDisplayMark(mark, { punchIn: "14:00", punchOut: "18:00" })).toBe(mark);
    }
  });

  it("shows both P(OD) and leave type in the dual-cell parts", () => {
    const parts = registerMarkCompositeDisplayParts("P(OD)/CL");
    expect(parts).toMatchObject({
      present: "P(OD)",
      leave: "CL",
      combined: "P(OD)/CL",
      diagonal: true,
    });
    expect(registerMarkDisplayValue("P(OD)/CL")).toBe("P(OD) | CL");
  });

  it("still rewrites plain punch+leave composites for punch-window order", () => {
    expect(resolveRegisterCellDisplayMark("P/CL", { punchIn: "14:00", punchOut: "18:00" })).toBe("CL/P");
    expect(resolveRegisterCellDisplayMark("P/CL", { punchIn: "09:00", punchOut: "12:30" })).toBe("P/CL");
  });
});

describe("half-day tour register overlay (ledger-only alone)", () => {
  it("shows distinguishable half-day tour when no punch or leave exists", () => {
    const marks = mergeApprovedTourPortionsIntoManualMarks(
      {},
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1", applied_mark: "P(OD)" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(marks["10377"][10]).toBe(REGISTER_MARK_HALF_TOUR_ALONE);
  });

  it("composes half tour + punch as P/P(OD)", () => {
    const marks = mergeApprovedTourPortionsIntoManualMarks(
      { "10377": { 10: "P" } },
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      {
        monthKey: "2026-12",
        punches: [{ empCode: "10377", punchDate: "2026-12-10", punchTime: "09:00" }],
        registerRows: [],
      }
    );
    expect(marks["10377"][10]).toBe("P/P(OD)");
  });

  it("composes half tour + half leave as P(OD)/CL", () => {
    const marks = mergeApprovedTourPortionsIntoManualMarks(
      { "10377": { 10: "P/CL" } },
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(marks["10377"][10]).toBe("P(OD)/CL");
  });

  it("leave then tour composes P(OD)/CL; tour withdraw keeps CL; leave withdraw keeps tour half", () => {
    // Apply leave (CL) then half tour → P(OD)/CL
    const withLeave = mergeApprovedLeaveMarksIntoManualMarks(
      {},
      { "10377": { 10: "CL" } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(withLeave["10377"][10]).toBe("CL");
    const withTour = mergeApprovedTourPortionsIntoManualMarks(
      withLeave,
      { "10377": { 10: { portion: 0.5, tour_request_id: "t-order" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(withTour["10377"][10]).toBe("P(OD)/CL");

    // Withdraw tour → retain leave mark (CL), not stale P/CL
    const afterTourWithdraw = mergeApprovedTourPortionsIntoManualMarks(
      mergeApprovedLeaveMarksIntoManualMarks(
        { "10377": { 10: "P(OD)/CL" } },
        { "10377": { 10: "P(OD)/CL" } },
        { monthKey: "2026-12", punches: [], registerRows: [] }
      ),
      {},
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(afterTourWithdraw["10377"][10]).toBe("CL");
    expect(registerSummaryLeaveCredit(afterTourWithdraw["10377"][10])).toBe(1);

    // Stale ledger P/CL after tour withdraw (no punch) → CL
    const stale = mergeApprovedLeaveMarksIntoManualMarks(
      {},
      { "10377": { 10: "P/CL" } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(stale["10377"][10]).toBe("CL");

    // Withdraw leave → retain tour half only
    const afterLeaveWithdraw = mergeApprovedTourPortionsIntoManualMarks(
      mergeApprovedLeaveMarksIntoManualMarks(
        { "10377": { 10: "P(OD)/CL" } },
        {},
        {
          monthKey: "2026-12",
          punches: [],
          registerRows: [
            {
              employee_code: "10377",
              register_date: "2026-12-10",
              mark: "P(OD)/CL",
              mark_source: "leave",
              leave_request_id: "gone",
              tour_request_id: "t-order",
            },
          ],
        }
      ),
      { "10377": { 10: { portion: 0.5, tour_request_id: "t-order" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(afterLeaveWithdraw["10377"][10]).toBe(REGISTER_MARK_HALF_TOUR_ALONE);
    expect(registerSummaryLeaveCredit(afterLeaveWithdraw["10377"][10])).toBe(0);

    // Retry sync idempotent
    const again = mergeApprovedTourPortionsIntoManualMarks(
      afterLeaveWithdraw,
      { "10377": { 10: { portion: 0.5, tour_request_id: "t-order" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(again["10377"][10]).toBe(REGISTER_MARK_HALF_TOUR_ALONE);
  });

  it("tour then leave still composes P(OD)/CL; punch + leave stays P/CL", () => {
    const afterTour = mergeApprovedTourPortionsIntoManualMarks(
      {},
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
      afterTour,
      { "10377": { 10: "CL" } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    const composed = mergeApprovedTourPortionsIntoManualMarks(
      afterLeave,
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(composed["10377"][10]).toBe("P(OD)/CL");

    const withPunch = mergeApprovedLeaveMarksIntoManualMarks(
      { "10377": { 10: "P" } },
      { "10377": { 10: "CL" } },
      {
        monthKey: "2026-12",
        punches: [{ empCode: "10377", punchDate: "2026-12-10", punchTime: "09:00" }],
        registerRows: [],
      }
    );
    expect(withPunch["10377"][10]).toBe("P/CL");
  });

  it("after half-day leave withdrawal keeps P(OD) tour half only (no duplicate leave)", () => {
    const registerRows = [
      {
        employee_code: "10377",
        register_date: "2026-12-10",
        mark: "P(OD)/CL",
        mark_source: "leave",
        leave_request_id: "leave-1",
        tour_request_id: "t1",
      },
    ];
    // Withdrawn leave is absent from approvedLeaveMarks.
    const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
      { "10377": { 10: "P(OD)/CL" } },
      {},
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(afterLeave["10377"]?.[10]).toBeUndefined();

    const afterTour = mergeApprovedTourPortionsIntoManualMarks(
      afterLeave,
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(afterTour["10377"][10]).toBe(REGISTER_MARK_HALF_TOUR_ALONE);
    expect(registerPresentDaySummaryCreditForCell(afterTour["10377"][10], {
      year: 2026,
      month: 12,
      day: 10,
    })).toBe(0.5);
    expect(registerSummaryLeaveCredit(afterTour["10377"][10])).toBe(0);

    // Retry / second sync must not reintroduce leave or double-credit.
    const again = mergeApprovedTourPortionsIntoManualMarks(
      afterTour,
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(again["10377"][10]).toBe(REGISTER_MARK_HALF_TOUR_ALONE);
  });

  it("after half-day leave withdrawal with punch keeps P/P(OD)", () => {
    const registerRows = [
      {
        employee_code: "10377",
        register_date: "2026-12-10",
        mark: "P(OD)/SL",
        mark_source: "leave",
        leave_request_id: "leave-2",
        tour_request_id: "t2",
      },
    ];
    const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
      { "10377": { 10: "P(OD)/SL" } },
      {},
      { monthKey: "2026-12", punches: [], registerRows }
    );
    const afterTour = mergeApprovedTourPortionsIntoManualMarks(
      afterLeave,
      { "10377": { 10: { portion: 0.5, tour_request_id: "t2" } } },
      {
        monthKey: "2026-12",
        punches: [{ empCode: "10377", punchDate: "2026-12-10", punchTime: "09:15" }],
        registerRows,
      }
    );
    expect(afterTour["10377"][10]).toBe("P/P(OD)");
    expect(registerSummaryLeaveCredit(afterTour["10377"][10])).toBe(0);
    expect(
      registerPresentDaySummaryCreditForCell(afterTour["10377"][10], {
        year: 2026,
        month: 12,
        day: 10,
      })
    ).toBe(1);
  });

  it("composes half tour + half WFH as P(OD)/WFH", () => {
    const marks = mergeApprovedTourPortionsIntoManualMarks(
      { "10377": { 10: REGISTER_MARK_HALF_WFH_ALONE } },
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(marks["10377"][10]).toBe("P(OD)/WFH");
  });

  it("half-day P(OD) alone does not overwrite punch or leave half", () => {
    const withPunch = mergeApprovedTourPortionsIntoManualMarks(
      { "10377": { 10: "P" } },
      { "10377": { 10: { portion: 0.5, tour_request_id: "t-pod" } } },
      {
        monthKey: "2026-12",
        punches: [{ empCode: "10377", punchDate: "2026-12-10", punchTime: "09:00" }],
        registerRows: [
          {
            employee_code: "10377",
            register_date: "2026-12-10",
            mark: "P",
            mark_source: "punch",
          },
        ],
      }
    );
    expect(withPunch["10377"][10]).toBe("P/P(OD)");

    const withLeave = mergeApprovedTourPortionsIntoManualMarks(
      { "10377": { 10: "CL" } },
      { "10377": { 10: { portion: 0.5, tour_request_id: "t-pod" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(withLeave["10377"][10]).toBe("P(OD)/CL");
    expect(registerSummaryLeaveCredit(withLeave["10377"][10])).toBe(0.5);
    expect(
      registerPresentDaySummaryCreditForCell(withLeave["10377"][10], {
        year: 2026,
        month: 12,
        day: 10,
      })
    ).toBe(1);
  });

  it("after leave withdrawal with WFH keeps WFH half only (credits once)", () => {
    const registerRows = [
      {
        employee_code: "10377",
        register_date: "2026-12-10",
        mark: "WFH/CL",
        mark_source: "leave",
        leave_request_id: "leave-wfh",
        wfh_request_id: "w1",
      },
    ];
    const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
      { "10377": { 10: "WFH/CL" } },
      {},
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(afterLeave["10377"]?.[10]).toBeUndefined();

    const afterWfh = mergeApprovedWfhMarksIntoManualMarks(
      afterLeave,
      { "10377": { 10: { portion: 0.5, wfh_request_id: "w1" } } },
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(afterWfh["10377"][10]).toBe(REGISTER_MARK_HALF_WFH_ALONE);
    expect(registerSummaryLeaveCredit(afterWfh["10377"][10])).toBe(0);
    expect(registerSummaryWfhCredit(afterWfh["10377"][10])).toBe(0.5);
    expect(
      registerPresentDaySummaryCreditForCell(afterWfh["10377"][10], {
        year: 2026,
        month: 12,
        day: 10,
      })
    ).toBe(0.5);

    const again = mergeApprovedWfhMarksIntoManualMarks(
      afterWfh,
      { "10377": { 10: { portion: 0.5, wfh_request_id: "w1" } } },
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(again["10377"][10]).toBe(REGISTER_MARK_HALF_WFH_ALONE);
  });

  it("tour + WFH ledgers compose P(OD)/WFH even when tour_request_id is on the row", () => {
    const registerRows = [
      {
        employee_code: "10377",
        register_date: "2026-12-10",
        mark: null,
        mark_source: "tour",
        tour_request_id: "t1",
        wfh_request_id: null,
      },
    ];
    const afterWfh = mergeApprovedWfhMarksIntoManualMarks(
      {},
      { "10377": { 10: { portion: 0.5, wfh_request_id: "w1" } } },
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(afterWfh["10377"][10]).toBe(REGISTER_MARK_HALF_WFH_ALONE);

    const afterTour = mergeApprovedTourPortionsIntoManualMarks(
      afterWfh,
      { "10377": { 10: { portion: 0.5, tour_request_id: "t1" } } },
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(afterTour["10377"][10]).toBe("P(OD)/WFH");
    expect(registerSummaryWfhCredit(afterTour["10377"][10])).toBe(0.5);
    expect(registerSummaryLeaveCredit(afterTour["10377"][10])).toBe(0);
    expect(
      registerPresentDaySummaryCreditForCell(afterTour["10377"][10], {
        year: 2026,
        month: 12,
        day: 10,
      })
    ).toBe(1);
  });

  it("full-day tour overlay still paints T and skips half-day portion days", () => {
    const afterPortions = mergeApprovedTourPortionsIntoManualMarks(
      {},
      {
        "10377": {
          10: { portion: 0.5, tour_request_id: "t1" },
          11: { portion: 1, tour_request_id: "t2" },
        },
      },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    const merged = mergeApprovedTourIntoRegisterView(
      afterPortions,
      {},
      {
        marks: { "10377": { 10: "T", 11: "T" } },
        remarks: {},
      },
      {
        monthKey: "2026-12",
        tourPortions: {
          "10377": {
            10: { portion: 0.5, tour_request_id: "t1" },
            11: { portion: 1, tour_request_id: "t2" },
          },
        },
      }
    );
    expect(merged.marks["10377"][10]).toBe(REGISTER_MARK_HALF_TOUR_ALONE);
    expect(merged.marks["10377"][11]).toBe("T");
  });
});
