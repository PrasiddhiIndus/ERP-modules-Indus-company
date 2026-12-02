import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase.js", () => ({ supabase: {} }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    throw new Error("Real Supabase client blocked in tests");
  },
}));

vi.mock("../src/lib/attendanceRules.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    ensureAttendanceRulesLoaded: vi.fn(async () => {}),
    isAutoHolidayFor: vi.fn(() => true),
  };
});

const {
  canAutoHolidayApplyToExisting,
  syncRegisterAutoHolidayMarks,
  REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
  REGISTER_MARK_SOURCE_AUTO_WO,
  REGISTER_MARK_NHPH,
} = await import("../src/lib/attendanceDaily.js");

const { filterUpsertsRespectingManualPriority } = await import(
  "../shared/attendanceRegisterSync.mjs"
);

describe("canAutoHolidayApplyToExisting — manual NH/PH override persistence", () => {
  it("allows writing NH/PH onto a blank cell", () => {
    expect(canAutoHolidayApplyToExisting(null)).toBe(true);
    expect(canAutoHolidayApplyToExisting({})).toBe(true);
    expect(canAutoHolidayApplyToExisting({ mark: "" })).toBe(true);
  });

  it("skips cells that are already auto_holiday NH/PH", () => {
    expect(
      canAutoHolidayApplyToExisting({
        mark: REGISTER_MARK_NHPH,
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
      })
    ).toBe(false);
  });

  it("stamps legacy NH/PH with empty source once", () => {
    expect(
      canAutoHolidayApplyToExisting({
        mark: "NH/PH",
        mark_source: "",
      })
    ).toBe(true);
  });

  it("replaces auto weekoff and punch Present on a holiday date", () => {
    expect(
      canAutoHolidayApplyToExisting({
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
      })
    ).toBe(true);
    expect(
      canAutoHolidayApplyToExisting({
        mark: "P",
        mark_source: "punch",
      })
    ).toBe(true);
  });

  it("never overwrites a manual Admin mark (the NH/PH snap-back bug)", () => {
    for (const mark of ["PL", "CL", "SL", "L", "LWP", "CO", "P", "HD", "T", "P(OD)", "WO"]) {
      expect(
        canAutoHolidayApplyToExisting({
          mark,
          mark_source: "manual",
        }),
        `manual ${mark}`
      ).toBe(false);
    }
    expect(
      canAutoHolidayApplyToExisting({
        mark: REGISTER_MARK_NHPH,
        mark_source: "manual",
      })
    ).toBe(false);
  });

  it("never overwrites leave-linked or tour-linked cells", () => {
    expect(
      canAutoHolidayApplyToExisting({
        mark: "PL",
        mark_source: "leave",
        leave_request_id: "req-1",
      })
    ).toBe(false);
    expect(
      canAutoHolidayApplyToExisting({
        mark: "T",
        mark_source: "tour",
        tour_request_id: "tour-1",
      })
    ).toBe(false);
  });

  it("does not fall through to overwrite other saved marks without a source", () => {
    // Previously returned true here and re-applied NH/PH over Admin edits.
    // Present-like marks (P, HD, P(OD)) remain overwriteable via isPunchMarkSource —
    // that is intentional holiday behaviour, not the snap-back bug.
    for (const mark of ["PL", "CL", "L", "LWP", "CO", "T", "WFH"]) {
      expect(
        canAutoHolidayApplyToExisting({
          mark,
          mark_source: null,
        }),
        mark
      ).toBe(false);
    }
  });
});

describe("concurrent holiday upsert vs mark_source=manual", () => {
  it("blocks auto_holiday NH/PH when the DB row is already manual", () => {
    const existing = [
      {
        employee_code: "8680",
        register_date: "2026-01-26",
        mark: "PL",
        mark_source: "manual",
      },
    ];
    const incoming = [
      {
        employee_code: "8680",
        register_date: "2026-01-26",
        mark: REGISTER_MARK_NHPH,
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toEqual([]);
  });

  it("allows auto_holiday only when the cell is not manual", () => {
    const existing = [
      {
        employee_code: "8680",
        register_date: "2026-01-26",
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
      },
    ];
    const incoming = [
      {
        employee_code: "8680",
        register_date: "2026-01-26",
        mark: REGISTER_MARK_NHPH,
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toHaveLength(1);
  });
});

describe("syncRegisterAutoHolidayMarks — fresh fetch + repeated sync", () => {
  function chainableQuery(result) {
    const builder = {
      select() {
        return builder;
      },
      gte() {
        return builder;
      },
      lte() {
        return builder;
      },
      eq() {
        return builder;
      },
      in() {
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      range() {
        return builder;
      },
      then(resolve, reject) {
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return builder;
  }

  function mockSupabaseRegister({ selectRows = [], upsertCalls }) {
    return {
      from(table) {
        if (table !== "admin_attendance_register") {
          return chainableQuery({ data: [], error: null });
        }
        return {
          select() {
            return chainableQuery({ data: selectRows, error: null });
          },
          upsert(rows) {
            upsertCalls.push(rows);
            return Promise.resolve({ data: rows, error: null });
          },
          delete() {
            return chainableQuery({ error: null });
          },
        };
      },
    };
  }

  it("reads DB rows (ignores stale existingRegisterRows) and does not re-apply NH/PH over manual", async () => {
    const upsertCalls = [];
    const supabase = mockSupabaseRegister({
      selectRows: [
        {
          employee_code: "8680",
          register_date: "2026-01-26",
          mark: "CO",
          mark_source: "manual",
          mark_remark: null,
          leave_request_id: null,
          tour_request_id: null,
        },
      ],
      upsertCalls,
    });

    // Stale cache still looks like auto NH/PH — must be ignored.
    const staleCache = [
      {
        employee_code: "8680",
        register_date: "2026-01-26",
        mark: REGISTER_MARK_NHPH,
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
      },
    ];

    const first = await syncRegisterAutoHolidayMarks(
      supabase,
      ["8680"],
      ["2026-01-26"],
      null,
      { existingRegisterRows: staleCache }
    );
    const second = await syncRegisterAutoHolidayMarks(
      supabase,
      ["8680"],
      ["2026-01-26"],
      null,
      { existingRegisterRows: staleCache }
    );

    expect(first.upserted).toBe(0);
    expect(second.upserted).toBe(0);
    expect(upsertCalls).toEqual([]);
  });
});
