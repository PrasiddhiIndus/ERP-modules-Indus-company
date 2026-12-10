import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../src/lib/supabase.js", () => ({ supabase: {} }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    throw new Error("Real Supabase client blocked in tests");
  },
}));

const apiMock = vi.hoisted(() => ({
  fetchApiWithAuth: vi.fn(async () => ({ ok: false, status: 503, error: "down" })),
}));

vi.mock("../src/lib/apiBase.js", () => apiMock);

const {
  ADMIN_LEAVE_REQUESTS_REGISTER_SELECT,
  ADMIN_LEAVE_REQUESTS_SANDWICH_SELECT,
  LMS_LEAVE_REQUESTS_REGISTER_SELECT,
  fetchApprovedLeaveMarksForMonth,
} = await import("../src/lib/attendanceDaily.js");

/** Admin-only columns that must never appear on LMS leave_requests selects (PostgREST 400). */
const LMS_FORBIDDEN_COLUMNS = [
  "employee_master_id",
  "paid_leave_days",
  "lwp_days",
  "applied_day_marks",
];

describe("LMS leave_requests register select (PostgREST 400 regression)", () => {
  beforeEach(() => {
    apiMock.fetchApiWithAuth.mockResolvedValue({ ok: false, status: 503, error: "down" });
  });

  it("omits admin-only columns that are missing on indus_one.leave_requests", () => {
    for (const col of LMS_FORBIDDEN_COLUMNS) {
      expect(LMS_LEAVE_REQUESTS_REGISTER_SELECT).not.toMatch(new RegExp(`\\b${col}\\b`));
    }
  });

  it("still selects the fields the register overlay needs from LMS rows", () => {
    for (const col of [
      "id",
      "employee_code",
      "leave_type_code",
      "leave_type",
      "from_date",
      "to_date",
      "status",
      "overall_status",
    ]) {
      expect(LMS_LEAVE_REQUESTS_REGISTER_SELECT).toMatch(new RegExp(`\\b${col}\\b`));
    }
  });

  it("keeps richer columns on admin_leave_requests selects only", () => {
    for (const col of LMS_FORBIDDEN_COLUMNS) {
      expect(ADMIN_LEAVE_REQUESTS_REGISTER_SELECT).toMatch(new RegExp(`\\b${col}\\b`));
    }
    expect(ADMIN_LEAVE_REQUESTS_SANDWICH_SELECT).toMatch(/\bapplied_day_marks\b/);
  });

  it("uses the LMS-safe select when falling back to direct Supabase for the register month", async () => {
    const lmsSelects = [];
    const supabase = {
      schema(name) {
        expect(name).toBe("indus_one");
        return {
          from(table) {
            if (table === "leave_requests") {
              return {
                select(cols) {
                  lmsSelects.push(cols);
                  return {
                    lte() {
                      return this;
                    },
                    gte() {
                      return Promise.resolve({ data: [], error: null });
                    },
                  };
                },
              };
            }
            return {
              select() {
                return {
                  lte() {
                    return this;
                  },
                  gte() {
                    return Promise.resolve({ data: [], error: null });
                  },
                };
              },
            };
          },
        };
      },
    };

    await fetchApprovedLeaveMarksForMonth(supabase, "2026-11-01", "2026-12-27", {
      holidayDates: new Set(),
    });

    expect(lmsSelects).toEqual([LMS_LEAVE_REQUESTS_REGISTER_SELECT]);
    for (const col of LMS_FORBIDDEN_COLUMNS) {
      expect(lmsSelects[0]).not.toMatch(new RegExp(`\\b${col}\\b`));
    }
  });

  it("loads approved LMS leave into the month overlay without admin-only fields", async () => {
    const lmsRows = [
      {
        id: "lms-1",
        employee_code: "8981",
        leave_type_code: "SL",
        leave_type: "Sick Leave (SL)",
        from_date: "2026-11-25",
        to_date: "2026-11-25",
        days: 0.5,
        status: "approved",
        overall_status: null,
        reason: "Leave",
      },
    ];

    function chainable(result) {
      const builder = {
        select(cols) {
          if (cols === LMS_LEAVE_REQUESTS_REGISTER_SELECT || String(cols).includes("leave_type")) {
            builder._lms = true;
          }
          return builder;
        },
        lte() {
          return builder;
        },
        gte() {
          return builder;
        },
        in() {
          return builder;
        },
        eq() {
          return builder;
        },
        then(resolve, reject) {
          const payload = builder._lms
            ? { data: lmsRows, error: null }
            : result;
          return Promise.resolve(payload).then(resolve, reject);
        },
      };
      return builder;
    }

    const supabase = {
      schema() {
        return {
          from(table) {
            if (table === "leave_requests") {
              return chainable({ data: lmsRows, error: null });
            }
            return chainable({ data: [], error: null });
          },
        };
      },
    };

    const marks = await fetchApprovedLeaveMarksForMonth(supabase, "2026-11-01", "2026-11-30", {
      holidayDates: new Set(),
    });
    expect(marks["8981"][25]).toBe("SL");
  });
});
