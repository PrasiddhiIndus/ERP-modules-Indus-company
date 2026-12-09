import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase.js", () => ({ supabase: {} }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    throw new Error("Real Supabase client blocked in tests");
  },
}));

const {
  enumerateLeaveDatesWithSandwich,
  enumerateApprovedLeaveRegisterDates,
  isStrictLeaveSandwichOffDate,
  isHalfDayLeaveRequest,
  registerMarkBlocksWoSandwich,
  registerFlanksBlockWoSandwich,
  isCoPairedSandwichCompositeMark,
  mergeApprovedLeaveMarksIntoManualMarks,
  isThirdSaturdayOfMonth,
} = await import("../src/lib/attendanceDaily.js");

describe("enumerateLeaveDatesWithSandwich", () => {
  it("includes Sunday between Friday and Monday for full-day leave", () => {
    // Fri 2026-10-02 … Mon 2026-10-05 (Sun 4th is weekoff)
    expect(enumerateLeaveDatesWithSandwich("2026-10-02", "2026-10-05")).toEqual([
      "2026-10-02",
      "2026-10-03",
      "2026-10-04",
      "2026-10-05",
    ]);
  });

  it("does not sandwich Sunday when the leave request is half-day", () => {
    // Sat 2026-10-03 … Mon 2026-10-05 — Sunday must stay out for half-day
    expect(
      enumerateLeaveDatesWithSandwich("2026-10-03", "2026-10-05", { halfDay: true })
    ).toEqual(["2026-10-03", "2026-10-05"]);
    expect(
      enumerateLeaveDatesWithSandwich("2026-10-03", "2026-10-05", { days: 0.5 })
    ).toEqual(["2026-10-03", "2026-10-05"]);
  });

  it("half-day single day is unchanged", () => {
    expect(enumerateLeaveDatesWithSandwich("2026-10-05", "2026-10-05", { halfDay: true })).toEqual([
      "2026-10-05",
    ]);
  });

  it("excludes trailing 3rd Saturday from sandwich day-count (balance policy unchanged)", () => {
    // Emp 2086 example: Fri 2026-11-20 … Sat 2026-11-21 (3rd Saturday)
    expect(isThirdSaturdayOfMonth(2026, 11, 21)).toBe(true);
    expect(enumerateLeaveDatesWithSandwich("2026-11-20", "2026-11-21")).toEqual(["2026-11-20"]);
  });
});

describe("enumerateApprovedLeaveRegisterDates (register display)", () => {
  it("shows approved PL on Fri + 3rd Saturday (emp 2086 Nov 2026 case)", () => {
    expect(isThirdSaturdayOfMonth(2026, 11, 21)).toBe(true);
    // Sandwich day-count still drops the trailing 3rd Sat — display must not.
    expect(enumerateLeaveDatesWithSandwich("2026-11-20", "2026-11-21")).toEqual(["2026-11-20"]);
    expect(
      enumerateApprovedLeaveRegisterDates("2026-11-20", "2026-11-21", {
        monthFrom: "2026-11-01",
        monthTo: "2026-11-30",
      })
    ).toEqual(["2026-11-20", "2026-11-21"]);
  });

  it("shows leave on a 3rd-Saturday-only approved request", () => {
    expect(enumerateLeaveDatesWithSandwich("2026-11-21", "2026-11-21")).toEqual([]);
    expect(
      enumerateApprovedLeaveRegisterDates("2026-11-21", "2026-11-21", {
        monthFrom: "2026-11-01",
        monthTo: "2026-11-30",
      })
    ).toEqual(["2026-11-21"]);
  });

  it("still includes sandwiched Sunday for Fri–Mon display", () => {
    expect(
      enumerateApprovedLeaveRegisterDates("2026-10-02", "2026-10-05", {
        monthFrom: "2026-10-01",
        monthTo: "2026-10-31",
      })
    ).toEqual(["2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05"]);
  });

  it("half-day display keeps working-day anchors only", () => {
    expect(
      enumerateApprovedLeaveRegisterDates("2026-10-03", "2026-10-05", {
        halfDay: true,
        monthFrom: "2026-10-01",
        monthTo: "2026-10-31",
      })
    ).toEqual(["2026-10-03", "2026-10-05"]);
  });

  it("merged register shows PL over WO on the 3rd Saturday", () => {
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { "2086": { 20: "P", 21: "WO" } },
      { "2086": { 20: "PL", 21: "PL" } },
      { monthKey: "2026-11" }
    );
    expect(merged["2086"][20]).toBe("PL");
    expect(merged["2086"][21]).toBe("PL");
  });
});

describe("isStrictLeaveSandwichOffDate", () => {
  it("is true only for offs strictly between working-day anchors", () => {
    // Fri–Mon: Sunday sandwiched
    expect(isStrictLeaveSandwichOffDate("2026-10-04", "2026-10-02", "2026-10-05")).toBe(true);
    // Fri + 3rd Sat: Sat is an endpoint, not a sandwich fill
    expect(isStrictLeaveSandwichOffDate("2026-11-21", "2026-11-20", "2026-11-21")).toBe(false);
    expect(isStrictLeaveSandwichOffDate("2026-11-20", "2026-11-20", "2026-11-21")).toBe(false);
  });
});

describe("isHalfDayLeaveRequest", () => {
  it("detects days = 0.5", () => {
    expect(isHalfDayLeaveRequest({ days: 0.5 })).toBe(true);
    expect(isHalfDayLeaveRequest({ days: "0.5" })).toBe(true);
    expect(isHalfDayLeaveRequest({ days: 1 })).toBe(false);
    expect(isHalfDayLeaveRequest({})).toBe(false);
  });
});

describe("registerMarkBlocksWoSandwich", () => {
  it("blocks half-day composites, P(OD), and punch-sourced Present", () => {
    expect(registerMarkBlocksWoSandwich("P/PL")).toBe(true);
    expect(registerMarkBlocksWoSandwich("P/SL")).toBe(true);
    expect(registerMarkBlocksWoSandwich("P/CL")).toBe(true);
    expect(registerMarkBlocksWoSandwich("HD")).toBe(true);
    expect(registerMarkBlocksWoSandwich("P(OD)")).toBe(true);
    expect(registerMarkBlocksWoSandwich("P", "punch")).toBe(true);
  });

  it("does not block manual Present, tour, or full-day leave", () => {
    // Bare P with no source is treated as punch by isPunchMarkSource (DB-aligned).
    expect(registerMarkBlocksWoSandwich("P", "manual")).toBe(false);
    expect(registerMarkBlocksWoSandwich("PL")).toBe(false);
    expect(registerMarkBlocksWoSandwich("WO")).toBe(false);
    expect(registerMarkBlocksWoSandwich("T")).toBe(false);
  });

  it("skips WO between anchors when a flank blocks", () => {
    // Fri 2026-10-09 … Mon 2026-10-12 (Sun 11th weekoff) — Fri is P/PL
    expect(
      enumerateLeaveDatesWithSandwich("2026-10-09", "2026-10-12", {
        blocksWoSandwichAnchor: (iso) => iso === "2026-10-09",
      })
    ).toEqual(["2026-10-09", "2026-10-10", "2026-10-12"]);
  });

  it("Sat CO + Mon P/Leave|P(OD)|OD/Leave composites do not block WO sandwich", () => {
    expect(isCoPairedSandwichCompositeMark("P/PL")).toBe(true);
    expect(isCoPairedSandwichCompositeMark("P(OD)")).toBe(true);
    expect(isCoPairedSandwichCompositeMark("P(OD)/PL")).toBe(true);
    expect(isCoPairedSandwichCompositeMark("PL/P(OD)")).toBe(true);
    expect(isCoPairedSandwichCompositeMark("P/P(OD)")).toBe(true);
    expect(isCoPairedSandwichCompositeMark("PL")).toBe(false);

    // Sat CO + Mon P/PL → allow sandwich
    expect(registerFlanksBlockWoSandwich("CO", null, "P/PL", null)).toBe(false);
    expect(registerFlanksBlockWoSandwich("CO", null, "P(OD)", null)).toBe(false);
    expect(registerFlanksBlockWoSandwich("CO", null, "P(OD)/CL", null)).toBe(false);
    expect(registerFlanksBlockWoSandwich("CO", null, "CL/P(OD)", null)).toBe(false);
    // Unrelated flanks still block
    expect(registerFlanksBlockWoSandwich("P/PL", null, "PL", null)).toBe(true);
    expect(registerFlanksBlockWoSandwich("P", "punch", "PL", null)).toBe(true);

    // Sat 2026-10-03 CO … Sun WO … Mon 2026-10-05 P/PL — Sunday stays in sandwich set
    expect(
      enumerateLeaveDatesWithSandwich("2026-10-03", "2026-10-05", {
        blocksWoSandwichPair: (amin, amax) =>
          registerFlanksBlockWoSandwich(
            amin === "2026-10-03" ? "CO" : null,
            null,
            amax === "2026-10-05" ? "P/PL" : null,
            null
          ),
      })
    ).toEqual(["2026-10-03", "2026-10-04", "2026-10-05"]);
  });
});
