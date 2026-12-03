import { describe, expect, it } from "vitest";
import {
  canPunchSyncOverwriteExisting,
  filterUpsertsRespectingManualPriority,
  isWfhMarkSource,
} from "../shared/attendanceRegisterSync.mjs";
import {
  canonicalWfhLeaveCompositeMark,
  computeEmployeeRegisterSummary,
  mergeApprovedLeaveMarksIntoManualMarks,
  mergeApprovedWfhMarksIntoManualMarks,
  normalizeRegisterMarkForDb,
  registerCompositePaidLeaveSummaryCredit,
  registerMarkDisplayValue,
  registerPresentDayCredit,
  registerPresentDaySummaryCreditForCell,
  registerSummaryLeaveCredit,
  registerSummaryWfhCredit,
  REGISTER_MARK_HALF_WFH_ALONE,
} from "../src/lib/attendanceDaily.js";

describe("half-day WFH mark normalization", () => {
  it("stores P/WFH and WFH/{TYPE} without collapsing to L", () => {
    expect(normalizeRegisterMarkForDb("P/WFH")).toBe("P/WFH");
    expect(normalizeRegisterMarkForDb("WFH/P")).toBe("P/WFH");
    expect(normalizeRegisterMarkForDb("WFH/SL")).toBe("WFH/SL");
    expect(normalizeRegisterMarkForDb("SL/WFH")).toBe("WFH/SL");
    expect(canonicalWfhLeaveCompositeMark("CL/WFH")).toBe("WFH/CL");
  });
});

describe("half-day WFH credits (Indus One parity)", () => {
  it("counts full-day WFH as 1 present / 1 wfh / 0 leave", () => {
    expect(registerPresentDayCredit("WFH")).toBe(1);
    expect(registerSummaryWfhCredit("WFH")).toBe(1);
    expect(registerSummaryLeaveCredit("WFH")).toBe(0);
  });

  it("counts P/WFH as 1 Total present, 0.5 wfh, 0 leave", () => {
    expect(registerPresentDayCredit("P/WFH")).toBe(1);
    expect(registerPresentDaySummaryCreditForCell("P/WFH", { year: 2026, month: 12, day: 1 })).toBe(1);
    expect(registerSummaryWfhCredit("P/WFH")).toBe(0.5);
    expect(registerSummaryLeaveCredit("P/WFH")).toBe(0);
    expect(registerCompositePaidLeaveSummaryCredit("P/WFH")).toBe(0);
  });

  it("counts WFH/SL as 1 Total present, 0.5 wfh, 0.5 leave", () => {
    expect(registerPresentDaySummaryCreditForCell("WFH/SL", { year: 2026, month: 12, day: 1 })).toBe(1);
    expect(registerSummaryWfhCredit("WFH/SL")).toBe(0.5);
    expect(registerSummaryLeaveCredit("WFH/SL")).toBe(0.5);
    expect(registerCompositePaidLeaveSummaryCredit("WFH/SL")).toBe(1);
  });

  it("counts WFH/LWP as 0.5 Total present", () => {
    expect(registerCompositePaidLeaveSummaryCredit("WFH/LWP")).toBe(0.5);
    expect(registerPresentDaySummaryCreditForCell("WFH/LWP", { year: 2026, month: 12, day: 1 })).toBe(0.5);
  });

  it("preserves half-day leave + punch credits", () => {
    expect(registerPresentDaySummaryCreditForCell("P/CL", { year: 2026, month: 12, day: 1 })).toBe(1);
    expect(registerSummaryLeaveCredit("P/CL")).toBe(0.5);
    expect(registerSummaryWfhCredit("P/CL")).toBe(0);
  });

  it("aggregates employee summary portions once each", () => {
    const row = {
      empCode: "1001",
      department: "Admin",
      dayMarks: {
        1: "WFH",
        2: "P/WFH",
        3: "WFH/SL",
        4: "P/CL",
      },
    };
    const summary = computeEmployeeRegisterSummary(row, {}, 4, { year: 2026, month: 12 });
    expect(summary.wfh).toBe(2); // 1 + 0.5 + 0.5
    expect(summary.leave).toBe(1); // 0.5 + 0.5
    expect(summary.totalPresent).toBe(4); // 1 + 1 + 1 + 1
  });
});

describe("punch sync must not overwrite WFH ownership", () => {
  it("blocks approved WFH, P/WFH, and WFH/leave composites", () => {
    expect(
      canPunchSyncOverwriteExisting({ mark: "WFH", mark_source: "wfh", wfh_request_id: "w1" })
    ).toBe(false);
    expect(canPunchSyncOverwriteExisting({ mark: "P/WFH", mark_source: "wfh", wfh_request_id: "w1" })).toBe(
      false
    );
    expect(
      canPunchSyncOverwriteExisting({ mark: "WFH/SL", mark_source: "leave", leave_request_id: "l1", wfh_request_id: "w1" })
    ).toBe(false);
    expect(canPunchSyncOverwriteExisting({ mark: "P/WFH", mark_source: "punch" })).toBe(false);
  });

  it("still blocks manual WFH and allows punch P/HD", () => {
    expect(canPunchSyncOverwriteExisting({ mark: "WFH", mark_source: "manual" })).toBe(false);
    expect(canPunchSyncOverwriteExisting({ mark: "P", mark_source: "punch" })).toBe(true);
  });
});

describe("half-day WFH register overlay (ledger-only alone)", () => {
  it("shows distinguishable half-day WFH when no punch or leave exists", () => {
    const marks = mergeApprovedWfhMarksIntoManualMarks(
      {},
      { "10377": { 10: { portion: 0.5, wfh_request_id: "w1", applied_mark: "WFH" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(marks["10377"][10]).toBe(REGISTER_MARK_HALF_WFH_ALONE);
    expect(registerMarkDisplayValue(REGISTER_MARK_HALF_WFH_ALONE)).toBe("WFH | —");
    expect(normalizeRegisterMarkForDb(REGISTER_MARK_HALF_WFH_ALONE)).toBeNull();
    expect(registerSummaryWfhCredit(REGISTER_MARK_HALF_WFH_ALONE)).toBe(0.5);
    expect(registerPresentDayCredit(REGISTER_MARK_HALF_WFH_ALONE)).toBe(0.5);
    expect(registerSummaryLeaveCredit(REGISTER_MARK_HALF_WFH_ALONE)).toBe(0);
  });

  it("composes half WFH + punch as P/WFH", () => {
    const marks = mergeApprovedWfhMarksIntoManualMarks(
      { "10377": { 10: "P" } },
      { "10377": { 10: { portion: 0.5, wfh_request_id: "w1" } } },
      {
        monthKey: "2026-12",
        punches: [{ empCode: "10377", punchDate: "2026-12-10", punchTime: "09:00:00" }],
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
    expect(marks["10377"][10]).toBe("P/WFH");
  });

  it("composes half WFH + half leave as WFH/SL", () => {
    const marks = mergeApprovedWfhMarksIntoManualMarks(
      { "10377": { 10: "P/SL" } },
      { "10377": { 10: { portion: 0.5, wfh_request_id: "w1" } } },
      {
        monthKey: "2026-12",
        punches: [],
        registerRows: [
          {
            employee_code: "10377",
            register_date: "2026-12-10",
            mark: "P/SL",
            mark_source: "leave",
            leave_request_id: "l1",
          },
        ],
      }
    );
    expect(marks["10377"][10]).toBe("WFH/SL");
  });

  it("after half-day leave withdrawal keeps WFH½ and drops leave credit", () => {
    const registerRows = [
      {
        employee_code: "10377",
        register_date: "2026-12-10",
        mark: "WFH/SL",
        mark_source: "leave",
        leave_request_id: "l-wfh",
        wfh_request_id: "w1",
      },
    ];
    const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
      { "10377": { 10: "WFH/SL" } },
      {},
      { monthKey: "2026-12", punches: [], registerRows }
    );
    const afterWfh = mergeApprovedWfhMarksIntoManualMarks(
      afterLeave,
      { "10377": { 10: { portion: 0.5, wfh_request_id: "w1" } } },
      { monthKey: "2026-12", punches: [], registerRows }
    );
    expect(afterWfh["10377"][10]).toBe(REGISTER_MARK_HALF_WFH_ALONE);
    expect(registerSummaryLeaveCredit(afterWfh["10377"][10])).toBe(0);
    expect(registerSummaryWfhCredit(afterWfh["10377"][10])).toBe(0.5);
  });

  it("keeps full-day WFH and does not overwrite manual WFH", () => {
    const fromLedger = mergeApprovedWfhMarksIntoManualMarks(
      {},
      { "1001": { 2: { portion: 1, wfh_request_id: "w2" } } },
      { monthKey: "2026-12", punches: [], registerRows: [] }
    );
    expect(fromLedger["1001"][2]).toBe("WFH");

    const manualKept = mergeApprovedWfhMarksIntoManualMarks(
      { "1001": { 2: "WFH" } },
      { "1001": { 2: { portion: 0.5, wfh_request_id: "w3" } } },
      {
        monthKey: "2026-12",
        punches: [],
        registerRows: [
          {
            employee_code: "1001",
            register_date: "2026-12-02",
            mark: "WFH",
            mark_source: "manual",
          },
        ],
      }
    );
    expect(manualKept["1001"][2]).toBe("WFH");
  });
});

describe("manual vs approved WFH ownership separation", () => {
  it("detects WFH ownership from source or request id", () => {
    expect(isWfhMarkSource("wfh", null)).toBe(true);
    expect(isWfhMarkSource("manual", "req-1")).toBe(true);
    expect(isWfhMarkSource("manual", null)).toBe(false);
  });

  it("prevents non-WFH writers from replacing approved WFH rows", () => {
    const existing = [
      {
        employee_code: "1001",
        register_date: "2026-12-02",
        mark: "P/WFH",
        mark_source: "wfh",
        wfh_request_id: "w1",
        leave_request_id: null,
        tour_request_id: null,
      },
    ];
    const incoming = [
      {
        employee_code: "1001",
        register_date: "2026-12-02",
        mark: "WFH",
        mark_source: "manual",
        wfh_request_id: null,
      },
      {
        employee_code: "1001",
        register_date: "2026-12-02",
        mark: "P",
        mark_source: "punch",
        wfh_request_id: null,
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toEqual([]);
  });

  it("allows WFH-sourced recompose to update WFH-owned rows", () => {
    const existing = [
      {
        employee_code: "1001",
        register_date: "2026-12-02",
        mark: "WFH",
        mark_source: "wfh",
        wfh_request_id: "w1",
      },
    ];
    const incoming = [
      {
        employee_code: "1001",
        register_date: "2026-12-02",
        mark: "P/WFH",
        mark_source: "wfh",
        wfh_request_id: "w1",
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toHaveLength(1);
  });
});
