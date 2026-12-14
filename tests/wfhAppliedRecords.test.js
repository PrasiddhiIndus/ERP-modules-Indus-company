import { describe, expect, it } from "vitest";
import {
  computeWfhAppliedDays,
  isHalfDayWfhRequest,
  resolveWfhApproverName,
} from "../src/lib/adminWfhRequests.js";
import {
  computeWfhAppliedDays as computeWfhAppliedDaysShared,
  wfhDayPortion,
} from "../shared/wfhAppliedDays.mjs";

describe("computeWfhAppliedDays", () => {
  it("returns 0.5 for half-day WFH (portion days < 1)", () => {
    expect(
      computeWfhAppliedDays({
        from_date: "2026-12-01",
        to_date: "2026-12-01",
        days: 0.5,
      })
    ).toBe(0.5);
    expect(isHalfDayWfhRequest({ days: 0.5 })).toBe(true);
  });

  it("does not treat full-day portion 1 as half-day", () => {
    expect(isHalfDayWfhRequest({ days: 1 })).toBe(false);
    expect(isHalfDayWfhRequest({ days: 1.0 })).toBe(false);
  });

  it("counts Mon–Fri full-day WFH as 5 (excludes weekend WO)", () => {
    // 2026-12-07 Mon … 2026-12-11 Fri
    expect(
      computeWfhAppliedDays({
        from_date: "2026-12-07",
        to_date: "2026-12-11",
        days: 1,
      })
    ).toBe(5);
  });

  it("excludes Sunday week-off inside a range", () => {
    // Fri Dec 4 – Mon Dec 7 → Fri, Sat, Mon = 3 (Sun excluded; Dec 5 is not 3rd Sat)
    expect(
      computeWfhAppliedDays({
        from_date: "2026-12-04",
        to_date: "2026-12-07",
        days: 1,
      })
    ).toBe(3);
  });

  it("excludes configured NH/PH holiday dates", () => {
    expect(
      computeWfhAppliedDays(
        { from_date: "2026-12-09", to_date: "2026-12-09", days: 1 },
        { holidayDates: new Set(["2026-12-09"]) }
      )
    ).toBe(0);

    expect(
      computeWfhAppliedDays(
        { from_date: "2026-12-07", to_date: "2026-12-09", days: 1 },
        { holidayDates: ["2026-12-08"] }
      )
    ).toBe(2);
  });

  it("excludes 3rd Saturday week-off", () => {
    // Dec 2026 3rd Saturday = 19
    expect(
      computeWfhAppliedDays({
        from_date: "2026-12-18",
        to_date: "2026-12-21",
        days: 1,
      })
    ).toBe(2); // Fri 18 + Mon 21 (Sat 19 WO, Sun 20 WO)
  });

  it("defaults missing portion to 1 and uses date span", () => {
    expect(
      computeWfhAppliedDays({
        from_date: "2026-12-07",
        to_date: "2026-12-07",
      })
    ).toBe(1);
  });

  it("does not use calendar-day span as if days were totals", () => {
    // Bug regression: old wfhDaysLabel returned row.days (1) for a 5-day range
    const row = { from_date: "2026-12-07", to_date: "2026-12-11", days: 1 };
    expect(computeWfhAppliedDays(row)).toBe(5);
    expect(computeWfhAppliedDays(row)).not.toBe(1);
  });

  describe("Dec 2026 Applied Records ranges (Sun + 3rd Sat WO)", () => {
    // Dec 2026: 1 Tue … 5 Sat (working), 6 Sun WO, 11 Fri … 12 Sat, 13 Sun WO, 19 = 3rd Sat.

    it("01/12/2026 – 05/12/2026 → 5 eligible working days", () => {
      expect(
        computeWfhAppliedDays({
          from_date: "2026-12-01",
          to_date: "2026-12-05",
          days: 1,
        })
      ).toBe(5);
    });

    it("06/12/2026 – 10/12/2026 → 4 eligible days (excludes Sunday 6th)", () => {
      expect(
        computeWfhAppliedDays({
          from_date: "2026-12-06",
          to_date: "2026-12-10",
          days: 1,
        })
      ).toBe(4);
    });

    it("11/12/2026 – 15/12/2026 → 4 eligible days (excludes Sunday 13th)", () => {
      expect(
        computeWfhAppliedDays({
          from_date: "2026-12-11",
          to_date: "2026-12-15",
          days: 1,
        })
      ).toBe(4);
    });

    it("ignores legacy calendar totals stored in days (≥2)", () => {
      // Historical rows sometimes stored (to−from)+1 in `days`. Must not multiply.
      expect(
        computeWfhAppliedDays({
          from_date: "2026-12-06",
          to_date: "2026-12-10",
          days: 5,
        })
      ).toBe(4);
      expect(wfhDayPortion(5)).toBe(1);
      expect(
        computeWfhAppliedDaysShared({
          from_date: "2026-12-11",
          to_date: "2026-12-15",
          days: 5,
        })
      ).toBe(4);
    });

    it("does not count calendar days when a Saturday is working", () => {
      // 01–05 includes Sat 5 (not 3rd Sat) — eligible 5, not Mon–Fri-only 4
      expect(
        computeWfhAppliedDays({
          from_date: "2026-12-01",
          to_date: "2026-12-05",
          days: 1,
        })
      ).not.toBe(4);
    });

    it("excludes NH/PH inside Dec 2026 sample range", () => {
      expect(
        computeWfhAppliedDays(
          { from_date: "2026-12-06", to_date: "2026-12-10", days: 1 },
          { holidayDates: ["2026-12-08"] }
        )
      ).toBe(3); // Sun 6 WO + Tue 8 PH → Mon, Wed, Thu
    });

    it("half-day stays 0.5 even when to_date differs", () => {
      expect(
        computeWfhAppliedDays({
          from_date: "2026-12-07",
          to_date: "2026-12-10",
          days: 0.5,
        })
      ).toBe(0.5);
    });

    it("sun_only pattern counts Saturdays including 3rd Saturday", () => {
      expect(
        computeWfhAppliedDays(
          { from_date: "2026-12-18", to_date: "2026-12-21", days: 1 },
          { weeklyOffPattern: "sun_only" }
        )
      ).toBe(3); // Fri 18, Sat 19, Mon 21 (Sun 20 off)
    });
  });
});

describe("resolveWfhApproverName", () => {
  const byCode = {
    "10935": { full_name: "Shilpa Thakur", employee_code: "10935" },
    "8108": { full_name: "Bavle Siddharth", employee_code: "8108" },
  };

  it("uses stored non-numeric approver_name", () => {
    expect(
      resolveWfhApproverName({ approver_name: "Shilpa Thakur", l1_manager_code: "10935" }, byCode)
    ).toBe("Shilpa Thakur");
  });

  it("resolves l1_manager_code via Employee Master (not the code itself)", () => {
    expect(resolveWfhApproverName({ l1_manager_code: "10935" }, byCode)).toBe("Shilpa Thakur");
    expect(resolveWfhApproverName({ l1_manager_code: "8108" }, byCode)).toBe("Bavle Siddharth");
  });

  it("resolves when approver_name was mistakenly stored as a code", () => {
    expect(resolveWfhApproverName({ approver_name: "10935" }, byCode)).toBe("Shilpa Thakur");
  });

  it("prefers approver_employee_code mapping", () => {
    expect(
      resolveWfhApproverName(
        { l1_manager_code: "9999", approver_employee_code: "8108" },
        byCode
      )
    ).toBe("Bavle Siddharth");
  });

  it("returns null instead of a bare code when mapping is missing", () => {
    expect(resolveWfhApproverName({ l1_manager_code: "9999" }, byCode)).toBeNull();
    expect(resolveWfhApproverName({ approver_name: "9999" }, {})).toBeNull();
  });
});
