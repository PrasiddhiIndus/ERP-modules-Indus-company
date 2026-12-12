import { describe, it, expect } from "vitest";
import {
  HALF_DAY_EARLY_OUT_BEFORE,
  HALF_DAY_LATE_IN_AFTER,
  HALF_DAY_RULES_V2_START_MONTH,
  canPunchSyncOverwriteExisting,
  filterPresentRegisterRowsRespectingMarks,
  isHalfDayRulesV2Month,
  punchesToPresentRegisterRows,
  registerMarkFromPunchWindow,
} from "../shared/attendanceRegisterSync.mjs";
import {
  registerPresentDayCredit,
  resolveRegisterPurplePresentDisplay,
} from "../src/lib/attendanceDaily.js";

const DEC = "2026-12-09";
const NOV = "2026-11-09";

describe("half-day punch rules v2 (from 2026-12)", () => {
  it("gates v2 from December 2026 with fixed late-in / early-out times", () => {
    expect(HALF_DAY_RULES_V2_START_MONTH).toBe("2026-12");
    expect(HALF_DAY_LATE_IN_AFTER).toBe("10:30");
    expect(HALF_DAY_EARLY_OUT_BEFORE).toBe("15:00");
    expect(isHalfDayRulesV2Month("2026-12-01")).toBe(true);
    expect(isHalfDayRulesV2Month("2026-12-31")).toBe(true);
    expect(isHalfDayRulesV2Month("2027-01-01")).toBe(true);
    expect(isHalfDayRulesV2Month("2026-11-30")).toBe(false);
    expect(isHalfDayRulesV2Month(null)).toBe(false);
  });

  it("marks HD when first punch is after 10:30", () => {
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:31", punchOut: "18:00", onDate: DEC })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "11:00", punchOut: "18:00", onDate: DEC })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "13:15", punchOut: "18:00", onDate: DEC })
    ).toBe("HD");
  });

  it("marks HD when last punch is before 15:00", () => {
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "14:59", onDate: DEC })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "13:00", onDate: DEC })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "11:45", onDate: DEC })
    ).toBe("HD");
  });

  it("uses exclusive boundaries at 10:30 and 15:00", () => {
    // IN at 10:30 exactly is not "after 10:30"
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:30", punchOut: "18:00", onDate: DEC })
    ).toBe("P");
    // OUT at 15:00 exactly is not "before 15:00"
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "15:00", onDate: DEC })
    ).toBe("P");
    // Both boundaries OK → full Present
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:30", punchOut: "15:00", onDate: DEC })
    ).toBe("P");
  });

  it("marks HD when either condition is true", () => {
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:31", punchOut: "14:00", onDate: DEC })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:31", punchOut: "18:00", onDate: DEC })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "14:00", onDate: DEC })
    ).toBe("HD");
  });

  it("keeps full-day window as Present", () => {
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "18:00", onDate: DEC })
    ).toBe("P");
    expect(
      registerMarkFromPunchWindow({ punchIn: "08:30", punchOut: "15:01", onDate: DEC })
    ).toBe("P");
  });

  it("evaluates single punch: late in → HD; morning only → P", () => {
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "", onDate: DEC })
    ).toBe("P");
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:30", punchOut: "", onDate: DEC })
    ).toBe("P");
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:31", punchOut: "", onDate: DEC })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "11:00", punchOut: "", onDate: DEC })
    ).toBe("HD");
  });

  it("derives marks from multiple punches via first/last of the day", () => {
    const rows = punchesToPresentRegisterRows([
      { empCode: "201", punchDate: DEC, punchTime: "10:31" },
      { empCode: "201", punchDate: DEC, punchTime: "12:00" },
      { empCode: "201", punchDate: DEC, punchTime: "18:00" },
      { empCode: "202", punchDate: DEC, punchTime: "09:00" },
      { empCode: "202", punchDate: DEC, punchTime: "12:30" },
      { empCode: "202", punchDate: DEC, punchTime: "14:45" },
      { empCode: "203", punchDate: DEC, punchTime: "09:15" },
      { empCode: "203", punchDate: DEC, punchTime: "12:00" },
      { empCode: "203", punchDate: DEC, punchTime: "18:10" },
      { empCode: "204", punchDate: DEC, punchTime: "09:00" },
    ]);
    const byCode = Object.fromEntries(rows.map((r) => [r.employee_code, r.mark]));
    expect(byCode["201"]).toBe("HD"); // late in
    expect(byCode["202"]).toBe("HD"); // early out
    expect(byCode["203"]).toBe("P"); // full window
    expect(byCode["204"]).toBe("P"); // single morning punch
    expect(rows.every((r) => r.mark_source === "punch")).toBe(true);
  });

  it("preserves legacy HD logic for months before 2026-12", () => {
    // Legacy: out ≤ 13:00 → HD; out < 12:00 → purple P; late in alone → P
    expect(
      registerMarkFromPunchWindow({ punchIn: "08:30", punchOut: "13:00", onDate: NOV })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "08:30", punchOut: "11:45", onDate: NOV })
    ).toBe("P");
    expect(
      registerMarkFromPunchWindow({ punchIn: "13:15", punchOut: "18:00", onDate: NOV })
    ).toBe("P");
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "14:59", onDate: NOV })
    ).toBe("P"); // early-out-before-15:00 is v2-only
    expect(
      registerMarkFromPunchWindow({ punchIn: "10:31", punchOut: "18:00", onDate: NOV })
    ).toBe("P"); // late-in-after-10:30 is v2-only

    const legacyRows = punchesToPresentRegisterRows([
      { empCode: "101", punchDate: NOV, punchTime: "08:30" },
      { empCode: "101", punchDate: NOV, punchTime: "13:00" },
      { empCode: "102", punchDate: NOV, punchTime: "10:31" },
      { empCode: "102", punchDate: NOV, punchTime: "18:00" },
    ]);
    const byCode = Object.fromEntries(legacyRows.map((r) => [r.employee_code, r.mark]));
    expect(byCode["101"]).toBe("HD");
    expect(byCode["102"]).toBe("P");
  });

  it("does not overwrite manual, leave, or composite marks during punch sync", () => {
    const candidates = punchesToPresentRegisterRows([
      { empCode: "301", punchDate: DEC, punchTime: "11:00" },
      { empCode: "301", punchDate: DEC, punchTime: "18:00" },
      { empCode: "302", punchDate: DEC, punchTime: "09:00" },
      { empCode: "302", punchDate: DEC, punchTime: "14:00" },
      { empCode: "303", punchDate: DEC, punchTime: "11:00" },
      { empCode: "304", punchDate: DEC, punchTime: "09:00" },
      { empCode: "304", punchDate: DEC, punchTime: "18:00" },
    ]);
    expect(candidates.map((r) => r.mark)).toEqual(["HD", "HD", "HD", "P"]);

    const marksByEmpDay = {
      "301": { 9: { mark: "CL", mark_source: "manual" } },
      "302": { 9: { mark: "P/CL", mark_source: "leave", leave_request_id: "lv1" } },
      "303": { 9: { mark: "P/WFH", mark_source: "wfh", wfh_request_id: "w1" } },
      "304": { 9: { mark: "P", mark_source: "punch" } },
    };
    const allowed = filterPresentRegisterRowsRespectingMarks(candidates, marksByEmpDay);
    expect(allowed.map((r) => r.employee_code)).toEqual(["304"]);

    expect(canPunchSyncOverwriteExisting({ mark: "HD", mark_source: "manual" })).toBe(false);
    expect(canPunchSyncOverwriteExisting({ mark: "P/SL", mark_source: "leave", leave_request_id: "x" })).toBe(
      false
    );
    expect(canPunchSyncOverwriteExisting({ mark: "P", mark_source: "punch" })).toBe(true);
    expect(canPunchSyncOverwriteExisting({ mark: "HD", mark_source: "punch" })).toBe(true);
  });

  it("keeps HD present credit at 0.5 and single-punch blue only for Present", () => {
    expect(registerPresentDayCredit("HD")).toBe(0.5);
    expect(registerPresentDayCredit("P")).toBe(1);

    // Late single punch → HD: no sky-blue Present styling
    expect(
      resolveRegisterPurplePresentDisplay({
        mark: "HD",
        punchInfo: { punchCount: 1, punchIn: "11:00", punchOut: "" },
        year: 2026,
        month: 12,
      })
    ).toBe(false);

    // Morning single punch → P: still sky-blue from Dec 2026
    expect(
      resolveRegisterPurplePresentDisplay({
        mark: "P",
        punchInfo: { punchCount: 1, punchIn: "09:15", punchOut: "" },
        year: 2026,
        month: 12,
      })
    ).toBe(true);
  });

  it("does not apply v2 when onDate is omitted (call-site legacy default)", () => {
    expect(registerMarkFromPunchWindow({ punchIn: "10:31", punchOut: "18:00" })).toBe("P");
    expect(registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "14:00" })).toBe("P");
    expect(registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "13:00" })).toBe("HD");
  });
});
