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
    isAutoWeeklyOffDay: vi.fn(() => true),
    isWeeklyOffCandidateDate: vi.fn((iso) => {
      const d = String(iso || "").slice(0, 10);
      if (d === "2026-11-21") return true; // 3rd Saturday
      return actual.isWeeklyOffCandidateDate(iso);
    }),
  };
});

const {
  buildMonthlyRegisterGrid,
  canAutoWeekoffApplyToExisting,
  dbRowsToManualMarkSources,
  patchRegisterRowInCache,
  syncRegisterAutoWeekoffMarks,
  REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
  REGISTER_MARK_SOURCE_AUTO_WO,
  REGISTER_MARK_NHPH,
} = await import("../src/lib/attendanceDaily.js");

const { canPunchSyncOverwriteExisting, filterUpsertsRespectingManualPriority } = await import(
  "../shared/attendanceRegisterSync.mjs"
);

describe("canAutoWeekoffApplyToExisting — manual WO / NH/PH override persistence", () => {
  it("allows writing WO onto a blank cell", () => {
    expect(canAutoWeekoffApplyToExisting(null)).toBe(true);
    expect(canAutoWeekoffApplyToExisting({})).toBe(true);
    expect(canAutoWeekoffApplyToExisting({ mark: "" })).toBe(true);
  });

  it("never refills WO over a manual blank override tombstone", () => {
    expect(
      canAutoWeekoffApplyToExisting({
        mark: null,
        mark_source: "manual",
      })
    ).toBe(false);
    expect(
      canAutoWeekoffApplyToExisting({
        mark: "",
        mark_source: "manual",
      })
    ).toBe(false);
  });

  it("skips cells that are already auto_wo", () => {
    expect(
      canAutoWeekoffApplyToExisting({
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
      })
    ).toBe(false);
  });

  it("stamps legacy WO with empty source once", () => {
    expect(
      canAutoWeekoffApplyToExisting({
        mark: "WO",
        mark_source: "",
      })
    ).toBe(true);
  });

  it("never overwrites a manual Admin mark (the WO snap-back bug)", () => {
    for (const mark of [
      "PL",
      "CL",
      "SL",
      "L",
      "LWP",
      "CO",
      "P",
      "HD",
      "T",
      "P(OD)",
      "WO",
      REGISTER_MARK_NHPH,
    ]) {
      expect(
        canAutoWeekoffApplyToExisting({
          mark,
          mark_source: "manual",
        }),
        `manual ${mark}`
      ).toBe(false);
    }
  });

  it("never overwrites leave-linked, tour-linked, WFH, punch, or NH/PH cells", () => {
    expect(
      canAutoWeekoffApplyToExisting({
        mark: "PL",
        mark_source: "leave",
        leave_request_id: "req-1",
      })
    ).toBe(false);
    expect(
      canAutoWeekoffApplyToExisting({
        mark: "T",
        mark_source: "tour",
        tour_request_id: "tour-1",
      })
    ).toBe(false);
    expect(
      canAutoWeekoffApplyToExisting({
        mark: "WFH",
        mark_source: "wfh",
        wfh_request_id: "wfh-1",
      })
    ).toBe(false);
    expect(
      canAutoWeekoffApplyToExisting({
        mark: "P",
        mark_source: "punch",
      })
    ).toBe(false);
    expect(
      canAutoWeekoffApplyToExisting({
        mark: REGISTER_MARK_NHPH,
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
      })
    ).toBe(false);
  });

  it("does not fall through to overwrite other saved marks without a source", () => {
    for (const mark of ["PL", "CL", "L", "LWP", "CO", "T", "WFH", REGISTER_MARK_NHPH, "P(OD)"]) {
      expect(
        canAutoWeekoffApplyToExisting({
          mark,
          mark_source: null,
        }),
        mark
      ).toBe(false);
    }
  });
});

describe("concurrent weekoff upsert vs mark_source=manual", () => {
  it("blocks auto_wo when the DB row is already manual", () => {
    const existing = [
      {
        employee_code: "101",
        register_date: "2026-07-05",
        mark: "PL",
        mark_source: "manual",
      },
    ];
    const incoming = [
      {
        employee_code: "101",
        register_date: "2026-07-05",
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toEqual([]);
  });

  it("blocks auto_wo when Admin manually changed NH/PH", () => {
    const existing = [
      {
        employee_code: "202",
        register_date: "2026-01-26",
        mark: REGISTER_MARK_NHPH,
        mark_source: "manual",
      },
    ];
    const incoming = [
      {
        employee_code: "202",
        register_date: "2026-01-26",
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toEqual([]);
  });

  it("allows auto_wo only when the cell is not manual", () => {
    const existing = [
      {
        employee_code: "101",
        register_date: "2026-07-05",
        mark: "",
        mark_source: null,
      },
    ];
    const incoming = [
      {
        employee_code: "101",
        register_date: "2026-07-05",
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toHaveLength(1);
  });
});

describe("syncRegisterAutoWeekoffMarks — fresh fetch + repeated sync", () => {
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

  it("reads DB rows (ignores stale existingRegisterRows) and does not re-apply WO over manual", async () => {
    const upsertCalls = [];
    const supabase = mockSupabaseRegister({
      selectRows: [
        {
          employee_code: "101",
          register_date: "2026-07-05",
          mark: "CL",
          mark_source: "manual",
          mark_remark: null,
          leave_request_id: null,
          tour_request_id: null,
          wfh_request_id: null,
        },
      ],
      upsertCalls,
    });

    // Stale cache still looks like auto WO — must be ignored.
    const staleCache = [
      {
        employee_code: "101",
        register_date: "2026-07-05",
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
      },
    ];

    const first = await syncRegisterAutoWeekoffMarks(
      supabase,
      ["101"],
      ["2026-07-05"],
      null,
      { existingRegisterRows: staleCache }
    );
    const second = await syncRegisterAutoWeekoffMarks(
      supabase,
      ["101"],
      ["2026-07-05"],
      null,
      { existingRegisterRows: staleCache }
    );

    expect(first.upserted).toBe(0);
    expect(second.upserted).toBe(0);
    expect(upsertCalls).toEqual([]);
  });

  it("does not re-apply WO over a manually saved NH/PH cell", async () => {
    const upsertCalls = [];
    const supabase = mockSupabaseRegister({
      selectRows: [
        {
          employee_code: "202",
          register_date: "2026-07-12",
          mark: REGISTER_MARK_NHPH,
          mark_source: "manual",
          mark_remark: null,
          leave_request_id: null,
          tour_request_id: null,
          wfh_request_id: null,
        },
      ],
      upsertCalls,
    });

    const result = await syncRegisterAutoWeekoffMarks(supabase, ["202"], ["2026-07-12"], null, {
      existingRegisterRows: [
        {
          employee_code: "202",
          register_date: "2026-07-12",
          mark: "WO",
          mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
        },
      ],
    });

    expect(result.upserted).toBe(0);
    expect(upsertCalls).toEqual([]);
  });
});

describe("emp 9724 / 2026-11-21 — ghost auto WO editable override", () => {
  const emp = {
    empCode: "9724",
    employeeName: "Aman Kumar",
    department: "Human Resource",
    dateOfJoining: "2025-10-27",
  };

  it("injects WO when there is no DB row on the 3rd Saturday", () => {
    const { rows } = buildMonthlyRegisterGrid([], [emp], {
      year: 2026,
      month: 11,
      manualMarks: {},
      markSources: {},
    });
    expect(rows[0].dayMarks[21]).toBe("WO");
  });

  it("keeps a manual PL override instead of reinjecting WO after edit", () => {
    const { rows } = buildMonthlyRegisterGrid([], [emp], {
      year: 2026,
      month: 11,
      manualMarks: { "9724": { 21: "PL" } },
      markSources: { "9724": { 21: "manual" } },
    });
    expect(rows[0].dayMarks[21]).toBe("PL");
  });

  it("does not reinject WO after Admin clears the ghost cell (manual blank source)", () => {
    const { rows } = buildMonthlyRegisterGrid([], [emp], {
      year: 2026,
      month: 11,
      manualMarks: {},
      markSources: { "9724": { 21: "manual" } },
    });
    expect(rows[0].dayMarks[21]).toBe("");
  });

  it("loads manual blank mark_source from DB rows with null mark", () => {
    const sources = dbRowsToManualMarkSources([
      {
        employee_code: "9724",
        register_date: "2026-11-21",
        mark: null,
        mark_source: "manual",
      },
    ]);
    expect(sources["9724"][21]).toBe("manual");
  });

  it("keeps manual blank rows in the register cache after clear", () => {
    const patched = patchRegisterRowInCache(
      [
        {
          employee_code: "9724",
          register_date: "2026-11-21",
          mark: "WO",
          mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
        },
      ],
      {
        employee_code: "9724",
        register_date: "2026-11-21",
        mark: null,
        mark_source: "manual",
      }
    );
    expect(patched).toHaveLength(1);
    expect(patched[0].mark).toBeNull();
    expect(patched[0].mark_source).toBe("manual");
  });

  it("blocks auto WO sync over the manual blank tombstone for 9724", async () => {
    const upsertCalls = [];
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
    const supabase = {
      from(table) {
        if (table !== "admin_attendance_register") {
          return chainableQuery({ data: [], error: null });
        }
        return {
          select() {
            return chainableQuery({
              data: [
                {
                  employee_code: "9724",
                  register_date: "2026-11-21",
                  mark: null,
                  mark_source: "manual",
                  mark_remark: null,
                  leave_request_id: null,
                  tour_request_id: null,
                  wfh_request_id: null,
                },
              ],
              error: null,
            });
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

    const result = await syncRegisterAutoWeekoffMarks(supabase, ["9724"], ["2026-11-21"], null, {
      departmentByCode: { "9724": "Human Resource" },
    });
    expect(result.upserted).toBe(0);
    expect(upsertCalls).toEqual([]);
  });

  it("still allows biometric punch to fill a manual blank cleared weekoff", () => {
    expect(
      canPunchSyncOverwriteExisting({
        mark: null,
        mark_source: "manual",
      })
    ).toBe(true);
    expect(
      canPunchSyncOverwriteExisting({
        mark: "PL",
        mark_source: "manual",
      })
    ).toBe(false);
  });
});
