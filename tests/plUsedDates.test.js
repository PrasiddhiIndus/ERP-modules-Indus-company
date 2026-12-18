import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase.js", () => ({ supabase: {} }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    throw new Error("Real Supabase client blocked in tests");
  },
}));

const { buildPlUsedDateEntries, groupPlUsedDateEntries } = await import("../src/lib/leaveManagement.js");

describe("buildPlUsedDateEntries", () => {
  const registerRows = [
    { employee_code: "2086", register_date: "2026-12-10", mark: "PL", leave_request_id: "req-multi" },
    { employee_code: "2086", register_date: "2026-12-11", mark: "PL", leave_request_id: "req-multi" },
    { employee_code: "2086", register_date: "2026-12-12", mark: "P", leave_request_id: "req-multi" },
    { employee_code: "2086", register_date: "2026-11-10", mark: "P/PL", leave_request_id: "req-half" },
    { employee_code: "2086", register_date: "2026-11-18", mark: "LWP/PL" },
    { employee_code: "2086", register_date: "2026-10-05", mark: "CL" },
    { employee_code: "101", register_date: "2026-12-10", mark: "PL" },
  ];

  const approvedRequests = [
    {
      id: "req-multi",
      employee_code: "2086",
      leave_type_code: "PL",
      from_date: "2026-12-10",
      to_date: "2026-12-12",
      days: 3,
      status: "approved",
      applied_day_marks: [
        { date: "2026-12-10", mark: "PL" },
        { date: "2026-12-11", mark: "PL" },
        { date: "2026-12-12", mark: "PL" },
      ],
    },
    {
      id: "req-half",
      employee_code: "2086",
      leave_type_code: "PL",
      from_date: "2026-11-10",
      to_date: "2026-11-10",
      days: 0.5,
      status: "approved",
      applied_day_marks: [{ date: "2026-11-10", mark: "P/PL" }],
    },
    {
      id: "req-other",
      employee_code: "101",
      leave_type_code: "PL",
      from_date: "2026-12-10",
      to_date: "2026-12-10",
      days: 1,
      status: "approved",
    },
  ];

  const attendanceMarks = [
    {
      leave_request_id: "req-multi",
      employee_code: "2086",
      register_date: "2026-12-10",
      applied_mark: "PL",
      reverted: false,
    },
    {
      leave_request_id: "req-multi",
      employee_code: "2086",
      register_date: "2026-12-11",
      applied_mark: "PL",
      reverted: false,
    },
    {
      leave_request_id: "req-multi",
      employee_code: "2086",
      register_date: "2026-12-12",
      applied_mark: "PL",
      reverted: false,
    },
    {
      leave_request_id: "req-half",
      employee_code: "2086",
      register_date: "2026-11-10",
      applied_mark: "P/PL",
      reverted: false,
    },
  ];

  it("lists exact PL dates and keeps the total equal to counted PL days", () => {
    const result = buildPlUsedDateEntries({
      registerRows,
      approvedRequests,
      attendanceMarks,
      empCode: "2086",
      year: 2026,
    });

    expect(result.entries.map((entry) => entry.registerDate)).toEqual([
      "2026-11-10",
      "2026-11-18",
      "2026-12-10",
      "2026-12-11",
    ]);
    expect(result.totalDays).toBe(3);
    expect(result.entries.find((entry) => entry.registerDate === "2026-12-12")).toBeUndefined();
  });

  it("shows a half-day PL and a multi-day application range", () => {
    const result = buildPlUsedDateEntries({
      registerRows,
      approvedRequests,
      attendanceMarks,
      empCode: "2086",
      year: 2026,
    });

    const half = result.entries.find((entry) => entry.registerDate === "2026-11-10");
    expect(half).toMatchObject({ days: 0.5, halfDay: true, mark: "P/PL" });

    const multi = result.groups.find((group) => group.requestId === "req-multi");
    expect(multi).toMatchObject({
      applicationFrom: "2026-12-10",
      applicationTo: "2026-12-12",
      multiDay: true,
      totalDays: 2,
    });
    expect(multi.dates.map((entry) => entry.registerDate)).toEqual(["2026-12-10", "2026-12-11"]);
  });

  it("groups consecutive PL dates that have no linked application", () => {
    const groups = groupPlUsedDateEntries([
      { registerDate: "2026-06-03", days: 1, requestId: "", applicationFrom: "2026-06-03", applicationTo: "2026-06-03" },
      { registerDate: "2026-06-04", days: 1, requestId: "", applicationFrom: "2026-06-04", applicationTo: "2026-06-04" },
      { registerDate: "2026-06-06", days: 1, requestId: "", applicationFrom: "2026-06-06", applicationTo: "2026-06-06" },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].dates.map((entry) => entry.registerDate)).toEqual(["2026-06-03", "2026-06-04"]);
    expect(groups[0].totalDays).toBe(2);
    expect(groups[1].dates.map((entry) => entry.registerDate)).toEqual(["2026-06-06"]);
  });

  it("limits PL used dates to the selected month", () => {
    const result = buildPlUsedDateEntries({
      registerRows,
      approvedRequests,
      attendanceMarks,
      empCode: "2086",
      year: 2026,
      month: 12,
    });
    expect(result.entries.map((entry) => entry.registerDate)).toEqual(["2026-12-10", "2026-12-11"]);
    expect(result.totalDays).toBe(2);
  });

  it("ignores another employee's PL and a reverted deduction", () => {
    const result = buildPlUsedDateEntries({
      registerRows,
      approvedRequests,
      attendanceMarks: [
        ...attendanceMarks,
        {
          leave_request_id: "req-old",
          employee_code: "2086",
          register_date: "2026-09-01",
          applied_mark: "PL",
          reverted: true,
        },
      ],
      empCode: "2086",
      year: 2026,
    });
    expect(result.entries.some((entry) => entry.registerDate === "2026-09-01")).toBe(false);
    expect(result.entries.every((entry) => entry.requestId !== "req-other")).toBe(true);
  });
});

describe("groupPlUsedDateEntries", () => {
  it("keeps each counted date inside its application", () => {
    const groups = groupPlUsedDateEntries([
      {
        registerDate: "2026-12-10",
        days: 1,
        requestId: "req-multi",
        applicationFrom: "2026-12-10",
        applicationTo: "2026-12-12",
        multiDay: true,
      },
      {
        registerDate: "2026-12-11",
        days: 1,
        requestId: "req-multi",
        applicationFrom: "2026-12-10",
        applicationTo: "2026-12-12",
        multiDay: true,
      },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].dates).toHaveLength(2);
    expect(groups[0].totalDays).toBe(2);
  });
});
