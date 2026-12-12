import { describe, expect, it } from "vitest";
import {
  canPunchSyncOverwriteExisting,
  filterPresentRegisterRowsRespectingMarks,
  punchesToPresentRegisterRows,
  registerMarkFromPunchWindow,
} from "../shared/attendanceRegisterSync.mjs";
import {
  canTourSyncApplyToExisting,
  finalizeRegisterMarksAndRemarks,
  mergeApprovedTourIntoRegisterView,
  mergeApprovedTourPortionsIntoManualMarks,
  registerPresentDayCredit,
  resolveRegisterCellDisplayMark,
  REGISTER_POD_PUNCH_FIRST,
  REGISTER_POD_PUNCH_SECOND,
} from "../src/lib/attendanceDaily.js";

/** Wednesday in Dec 2026 — v2 HD rules apply. */
const DEC_DAY = 9;
const DEC_DATE = "2026-12-09";
const DEC_MONTH = "2026-12";
const EMP = "5501";

/** Late IN after 10:30 (and ≥ 12:00 → office second half → P(OD)/P). */
const LATE_IN_PUNCHES = [
  { empCode: EMP, punchDate: DEC_DATE, punchTime: "13:15" },
  { empCode: EMP, punchDate: DEC_DATE, punchTime: "18:00" },
];

/** Early OUT before 15:00 with out ≤ 13:00 → office first half → P/P(OD). */
const EARLY_OUT_PUNCHES = [
  { empCode: EMP, punchDate: DEC_DATE, punchTime: "09:00" },
  { empCode: EMP, punchDate: DEC_DATE, punchTime: "12:30" },
];

/** Early OUT before 15:00 but after legacy 13:00 cutoff — still HD under v2. */
const EARLY_OUT_AFTER_NOON_PUNCHES = [
  { empCode: EMP, punchDate: DEC_DATE, punchTime: "09:00" },
  { empCode: EMP, punchDate: DEC_DATE, punchTime: "14:30" },
];

function punchHdRow(punches) {
  const rows = punchesToPresentRegisterRows(punches);
  expect(rows).toHaveLength(1);
  expect(rows[0].mark).toBe("HD");
  expect(rows[0].mark_source).toBe("punch");
  expect(rows[0].register_date).toBe(DEC_DATE);
  return rows[0];
}

function punchInfoFromPunches(punches) {
  const times = punches.map((p) => String(p.punchTime).slice(0, 5)).sort();
  return {
    punchIn: times[0] || "",
    punchOut: times.length >= 2 ? times[times.length - 1] : "",
    punchCount: punches.length,
  };
}

describe("Dec 2026 HD + POD interaction (regression)", () => {
  it("confirms late-IN and early-OUT punch windows produce HD under v2", () => {
    expect(
      registerMarkFromPunchWindow({ punchIn: "13:15", punchOut: "18:00", onDate: DEC_DATE })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "12:30", onDate: DEC_DATE })
    ).toBe("HD");
    expect(
      registerMarkFromPunchWindow({ punchIn: "09:00", punchOut: "14:30", onDate: DEC_DATE })
    ).toBe("HD");
  });

  describe("1) punch sync generates HD first, then POD approved", () => {
    it("full-day POD over late-IN HD displays P(OD)/P (office second half)", () => {
      const hd = punchHdRow(LATE_IN_PUNCHES);
      // Tour sync must not overwrite punch-sourced HD in the register DB.
      expect(
        canTourSyncApplyToExisting({
          mark: hd.mark,
          mark_source: hd.mark_source,
          leave_request_id: null,
        })
      ).toBe(false);

      const afterPortions = mergeApprovedTourPortionsIntoManualMarks(
        { [EMP]: { [DEC_DAY]: "HD" } },
        { [EMP]: { [DEC_DAY]: { portion: 1, tour_request_id: "tour-late-in" } } },
        { monthKey: DEC_MONTH, punches: LATE_IN_PUNCHES, registerRows: [hd] }
      );
      expect(afterPortions[EMP][DEC_DAY]).toBe("T");

      const { marks } = mergeApprovedTourIntoRegisterView(
        afterPortions,
        {},
        { marks: { [EMP]: { [DEC_DAY]: "T" } }, remarks: {} },
        {
          monthKey: DEC_MONTH,
          punches: LATE_IN_PUNCHES,
          registerRows: [hd],
          tourPortions: { [EMP]: { [DEC_DAY]: { portion: 1, tour_request_id: "tour-late-in" } } },
        }
      );
      expect(marks[EMP][DEC_DAY]).toBe("T");

      const display = resolveRegisterCellDisplayMark(
        marks[EMP][DEC_DAY],
        punchInfoFromPunches(LATE_IN_PUNCHES),
        { employeeCode: EMP, onDate: DEC_DATE }
      );
      expect(display).toBe(REGISTER_POD_PUNCH_FIRST); // P(OD)/P
      expect(registerPresentDayCredit(display)).toBe(1);
      expect(registerPresentDayCredit("HD")).toBe(0.5);
      // Punch-derived HD row source remains punch (overlay is view-only).
      expect(hd.mark_source).toBe("punch");
      expect(hd.mark).toBe("HD");
    });

    it("full-day POD over early-OUT HD (≤13:00) displays P/P(OD) (office first half)", () => {
      const hd = punchHdRow(EARLY_OUT_PUNCHES);
      expect(canTourSyncApplyToExisting({ mark: "HD", mark_source: "punch" })).toBe(false);

      const finalized = finalizeRegisterMarksAndRemarks({
        marks: { [EMP]: { [DEC_DAY]: "HD" } },
        remarks: {},
        tourData: { marks: { [EMP]: { [DEC_DAY]: "T" } }, remarks: {} },
        registerRows: [hd],
        punches: EARLY_OUT_PUNCHES,
        monthKey: DEC_MONTH,
        tourPortions: { [EMP]: { [DEC_DAY]: { portion: 1, tour_request_id: "tour-early-out" } } },
      });
      expect(finalized.marks[EMP][DEC_DAY]).toBe("T");

      const display = resolveRegisterCellDisplayMark(
        finalized.marks[EMP][DEC_DAY],
        punchInfoFromPunches(EARLY_OUT_PUNCHES),
        { employeeCode: EMP, onDate: DEC_DATE }
      );
      expect(display).toBe(REGISTER_POD_PUNCH_SECOND); // P/P(OD)
      expect(registerPresentDayCredit(display)).toBe(1);
      expect(hd.mark).toBe("HD");
      expect(hd.mark_source).toBe("punch");
    });

    it("full-day POD over early-OUT HD (14:30) still composites; punch HD row intact", () => {
      const hd = punchHdRow(EARLY_OUT_AFTER_NOON_PUNCHES);
      const afterPortions = mergeApprovedTourPortionsIntoManualMarks(
        { [EMP]: { [DEC_DAY]: "HD" } },
        { [EMP]: { [DEC_DAY]: { portion: 1, tour_request_id: "tour-1430" } } },
        {
          monthKey: DEC_MONTH,
          punches: EARLY_OUT_AFTER_NOON_PUNCHES,
          registerRows: [hd],
        }
      );
      expect(afterPortions[EMP][DEC_DAY]).toBe("T");

      const display = resolveRegisterCellDisplayMark(
        "T",
        punchInfoFromPunches(EARLY_OUT_AFTER_NOON_PUNCHES),
        { employeeCode: EMP, onDate: DEC_DATE }
      );
      // out 14:30 is not first-half under legacy 13:00 window → default P(OD)/P
      expect(display).toBe(REGISTER_POD_PUNCH_FIRST);
      expect(registerPresentDayCredit(display)).toBe(1);
      expect(hd.mark_source).toBe("punch");
    });

    it("half-day POD over punch HD composes P/P(OD) with full present credit", () => {
      const hd = punchHdRow(LATE_IN_PUNCHES);
      const marks = mergeApprovedTourPortionsIntoManualMarks(
        { [EMP]: { [DEC_DAY]: "HD" } },
        { [EMP]: { [DEC_DAY]: { portion: 0.5, tour_request_id: "tour-half" } } },
        { monthKey: DEC_MONTH, punches: LATE_IN_PUNCHES, registerRows: [hd] }
      );
      expect(marks[EMP][DEC_DAY]).toBe("P/P(OD)");
      expect(registerPresentDayCredit(marks[EMP][DEC_DAY])).toBe(1);
      expect(canPunchSyncOverwriteExisting({ mark: "P/P(OD)", mark_source: "tour", tour_request_id: "tour-half" })).toBe(
        false
      );
      expect(hd.mark).toBe("HD");
      expect(hd.mark_source).toBe("punch");
    });
  });

  describe("2) POD approved first, then punch sync generates HD", () => {
    it("full-day POD then late-IN punches: punch sync skips; display is P(OD)/P", () => {
      const tourRow = {
        employee_code: EMP,
        register_date: DEC_DATE,
        mark: "T",
        mark_source: "tour",
        tour_request_id: "tour-first-late",
        leave_request_id: null,
      };
      expect(canPunchSyncOverwriteExisting(tourRow)).toBe(false);

      const hdCandidates = punchesToPresentRegisterRows(LATE_IN_PUNCHES);
      expect(hdCandidates[0].mark).toBe("HD");
      const allowed = filterPresentRegisterRowsRespectingMarks(hdCandidates, {
        [EMP]: {
          [DEC_DAY]: {
            mark: "T",
            mark_source: "tour",
            tour_request_id: "tour-first-late",
          },
        },
      });
      expect(allowed).toHaveLength(0);

      const finalized = finalizeRegisterMarksAndRemarks({
        marks: { [EMP]: { [DEC_DAY]: "T" } },
        remarks: {},
        tourData: { marks: { [EMP]: { [DEC_DAY]: "T" } }, remarks: {} },
        registerRows: [tourRow],
        punches: LATE_IN_PUNCHES,
        monthKey: DEC_MONTH,
        tourPortions: {
          [EMP]: { [DEC_DAY]: { portion: 1, tour_request_id: "tour-first-late" } },
        },
      });
      expect(finalized.marks[EMP][DEC_DAY]).toBe("T");

      const display = resolveRegisterCellDisplayMark(
        finalized.marks[EMP][DEC_DAY],
        punchInfoFromPunches(LATE_IN_PUNCHES),
        { employeeCode: EMP, onDate: DEC_DATE }
      );
      expect(display).toBe(REGISTER_POD_PUNCH_FIRST);
      expect(registerPresentDayCredit(display)).toBe(1);
      expect(tourRow.mark).toBe("T");
      expect(tourRow.mark_source).toBe("tour");
      expect(tourRow.tour_request_id).toBe("tour-first-late");
    });

    it("full-day POD then early-OUT punches: punch sync skips; display is P/P(OD)", () => {
      const tourRow = {
        employee_code: EMP,
        register_date: DEC_DATE,
        mark: "T",
        mark_source: "tour",
        tour_request_id: "tour-first-early",
      };
      expect(canPunchSyncOverwriteExisting(tourRow)).toBe(false);

      const hdCandidates = punchesToPresentRegisterRows(EARLY_OUT_PUNCHES);
      expect(hdCandidates[0].mark).toBe("HD");
      expect(
        filterPresentRegisterRowsRespectingMarks(hdCandidates, {
          [EMP]: {
            [DEC_DAY]: { mark: "T", mark_source: "tour", tour_request_id: "tour-first-early" },
          },
        })
      ).toHaveLength(0);

      const display = resolveRegisterCellDisplayMark(
        "T",
        punchInfoFromPunches(EARLY_OUT_PUNCHES),
        { employeeCode: EMP, onDate: DEC_DATE }
      );
      expect(display).toBe(REGISTER_POD_PUNCH_SECOND);
      expect(registerPresentDayCredit(display)).toBe(1);
      expect(tourRow.mark_source).toBe("tour");
    });

    it("half-day POD ledger then late-IN punches compose P/P(OD); punch cannot overwrite", () => {
      const tourHalfRow = {
        employee_code: EMP,
        register_date: DEC_DATE,
        mark: null,
        mark_source: "tour",
        tour_request_id: "tour-half-first",
      };
      expect(canTourSyncApplyToExisting(tourHalfRow)).toBe(false);

      const marks = mergeApprovedTourPortionsIntoManualMarks(
        {},
        { [EMP]: { [DEC_DAY]: { portion: 0.5, tour_request_id: "tour-half-first" } } },
        { monthKey: DEC_MONTH, punches: LATE_IN_PUNCHES, registerRows: [tourHalfRow] }
      );
      expect(marks[EMP][DEC_DAY]).toBe("P/P(OD)");
      expect(registerPresentDayCredit(marks[EMP][DEC_DAY])).toBe(1);

      const hdCandidates = punchesToPresentRegisterRows(LATE_IN_PUNCHES);
      expect(hdCandidates[0].mark).toBe("HD");
      expect(
        canPunchSyncOverwriteExisting({
          mark: "P/P(OD)",
          mark_source: "tour",
          tour_request_id: "tour-half-first",
        })
      ).toBe(false);
      expect(
        filterPresentRegisterRowsRespectingMarks(hdCandidates, {
          [EMP]: {
            [DEC_DAY]: {
              mark: "P/P(OD)",
              mark_source: "tour",
              tour_request_id: "tour-half-first",
            },
          },
        })
      ).toHaveLength(0);
    });
  });

  it("preserves present credit rules for HD alone vs POD+punch composites", () => {
    expect(registerPresentDayCredit("HD")).toBe(0.5);
    expect(registerPresentDayCredit("T")).toBe(1);
    expect(registerPresentDayCredit("P(OD)")).toBe(1);
    expect(registerPresentDayCredit(REGISTER_POD_PUNCH_FIRST)).toBe(1);
    expect(registerPresentDayCredit(REGISTER_POD_PUNCH_SECOND)).toBe(1);
    expect(registerPresentDayCredit("P/P(OD)")).toBe(1);
  });
});
