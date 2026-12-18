import { describe, expect, it, vi } from "vitest";
import {
  applyEmployee8140PlPunchUsageMarks,
  applyEmployee8140PunchLeaveDisplayMarks,
  assertPunchLeaveWriteIsEmployee8140,
  isPunchLeaveAdjustmentEmployee,
  leaveDaysFromApprovedRequests,
  persistEmployee8140PunchLeaveAdjustments,
  planEmployee8140LeaveBalanceRestores,
  planEmployee8140PunchLeaveAdjustments,
} from "../src/lib/punchLeaveAdjustment8140.js";

const punches8140 = [
  { empCode: "8140", punchDate: "2026-12-11", punchTime: "09:48:00" },
  { empCode: "8140", punchDate: "2026-12-11", punchTime: "19:08:00" },
  { empCode: "8140", punchDate: "2026-12-05", punchTime: "09:07:00" },
];

const multiDayPl = {
  id: "req-pl",
  employee_code: "8140",
  leave_type_code: "PL",
  from_date: "2026-12-10",
  to_date: "2026-12-12",
  days: 3,
  status: "approved",
  paid_leave_days: 3,
  applied_day_marks: [
    { date: "2026-12-10", mark: "PL", paid_amount: 1 },
    { date: "2026-12-11", mark: "PL", paid_amount: 1 },
    { date: "2026-12-12", mark: "PL", paid_amount: 1 },
  ],
};

const halfDayCl = {
  id: "req-cl",
  employee_code: "8140",
  leave_type_code: "CL",
  from_date: "2026-12-05",
  to_date: "2026-12-05",
  days: 0.5,
  status: "approved",
  paid_leave_days: 0.5,
  applied_day_marks: [{ date: "2026-12-05", mark: "P/CL", paid_amount: 0.5 }],
};

describe("employee 8140 punch and leave adjustment", () => {
  it("recognises only employee 8140", () => {
    expect(isPunchLeaveAdjustmentEmployee("8140")).toBe(true);
    expect(isPunchLeaveAdjustmentEmployee("08140")).toBe(true);
    expect(isPunchLeaveAdjustmentEmployee("8141")).toBe(false);
    expect(isPunchLeaveAdjustmentEmployee("2653")).toBe(false);
  });

  it("restores only the punched day of a multi-day paid leave and uses the punch mark", () => {
    const leaveDays = leaveDaysFromApprovedRequests([multiDayPl, halfDayCl], {
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
    });
    const plan = planEmployee8140PunchLeaveAdjustments({
      employeeCode: "8140",
      leaveDays,
      punches: punches8140,
      registerRows: [
        { employee_code: "8140", register_date: "2026-12-10", mark: "PL", mark_source: "leave" },
        { employee_code: "8140", register_date: "2026-12-11", mark: "PL", mark_source: "leave" },
        { employee_code: "8140", register_date: "2026-12-12", mark: "PL", mark_source: "leave" },
        { employee_code: "8140", register_date: "2026-12-05", mark: "P", mark_source: "punch" },
      ],
    });

    const punched = plan.adjustments.find((row) => row.date === "2026-12-11");
    const half = plan.adjustments.find((row) => row.date === "2026-12-05");
    expect(plan.adjustments.map((row) => row.date).sort()).toEqual(["2026-12-05", "2026-12-11"]);
    expect(punched.expectedMark).toBe("P");
    expect(punched.restoreDays).toBe(1);
    expect(punched.deductionDays).toBe(0);
    expect(half.expectedMark).toBe("P/CL");
    expect(half.restoreDays).toBe(0);
    expect(half.deductionDays).toBe(0.5);
    expect(planEmployee8140LeaveBalanceRestores(plan)).toEqual([
      {
        employeeCode: "8140",
        date: "2026-12-11",
        leaveType: "PL",
        restoreDays: 1,
        requestId: "req-pl",
      },
    ]);

    const alreadyRestored = planEmployee8140PunchLeaveAdjustments({
      employeeCode: "8140",
      leaveDays,
      punches: punches8140,
      registerRows: [
        { employee_code: "8140", register_date: "2026-12-11", mark: "PL", mark_source: "leave" },
      ],
      alreadyRestoredByDate: { "2026-12-11": 1 },
    });
    expect(alreadyRestored.adjustments.find((row) => row.date === "2026-12-11").restoreDays).toBe(0);
  });

  it("uses the December half-day punch rule for a late first punch", () => {
    const plan = planEmployee8140PunchLeaveAdjustments({
      employeeCode: "8140",
      leaveDays: leaveDaysFromApprovedRequests([
        {
          ...multiDayPl,
          applied_day_marks: [{ date: "2026-12-11", mark: "PL", paid_amount: 1 }],
        },
      ]),
      punches: [
        { empCode: "8140", punchDate: "2026-12-11", punchTime: "10:45:00" },
        { empCode: "8140", punchDate: "2026-12-11", punchTime: "18:10:00" },
      ],
      registerRows: [
        { employee_code: "8140", register_date: "2026-12-11", mark: "PL", mark_source: "leave" },
      ],
    });
    expect(plan.adjustments[0].expectedMark).toBe("HD");
    expect(plan.adjustments[0].restoreDays).toBe(1);
  });

  it("does not plan any change for another employee", () => {
    const otherRequest = { ...multiDayPl, employee_code: "2653" };
    const leaveDays = leaveDaysFromApprovedRequests([otherRequest]);
    expect(leaveDays).toEqual([]);

    const plan = planEmployee8140PunchLeaveAdjustments({
      employeeCode: "2653",
      leaveDays: [
        {
          employeeCode: "2653",
          date: "2026-12-11",
          leaveType: "PL",
          halfDay: false,
          multiDay: true,
          paidAmount: 1,
        },
      ],
      punches: [{ empCode: "2653", punchDate: "2026-12-11", punchTime: "09:00:00" }],
      registerRows: [{ employee_code: "2653", register_date: "2026-12-11", mark: "PL", mark_source: "leave" }],
    });
    expect(plan.applied).toBe(false);
    expect(plan.adjustments).toEqual([]);
    expect(planEmployee8140LeaveBalanceRestores(plan)).toEqual([]);
  });

  it("changes only employee 8140 display marks", () => {
    const marks = {
      8140: { 10: "PL", 11: "PL", 12: "PL", 5: "P" },
      2653: { 11: "PL" },
    };
    const next = applyEmployee8140PunchLeaveDisplayMarks(
      marks,
      [
        {
          employeeCode: "8140",
          date: "2026-12-11",
          expectedMark: "P",
          reason: "Multi-day paid leave with a punch restores only this day.",
        },
        {
          employeeCode: "8140",
          date: "2026-12-05",
          expectedMark: "P/CL",
          reason: "Half-day leave stays. Punch covers the other half.",
        },
        {
          employeeCode: "2653",
          date: "2026-12-11",
          expectedMark: "P",
          reason: "should be ignored",
        },
      ],
      "2026-12"
    );

    expect(next["8140"]).toEqual({ 10: "PL", 11: "P", 12: "PL", 5: "P/CL" });
    expect(next["2653"]).toEqual({ 11: "PL" });
    expect(marks["2653"]).toEqual({ 11: "PL" });
    expect(marks["8140"]["11"]).toBe("PL");
  });

  it("refuses writes for any other employee and refuses unapproved persistence", async () => {
    expect(() =>
      assertPunchLeaveWriteIsEmployee8140([{ employee_code: "8140", register_date: "2026-12-11" }])
    ).not.toThrow();
    expect(() =>
      assertPunchLeaveWriteIsEmployee8140([{ employee_code: "2653", register_date: "2026-12-11" }])
    ).toThrow(/8140/);

    const supabase = { from: vi.fn() };
    await expect(
      persistEmployee8140PunchLeaveAdjustments(
        supabase,
        {
          applied: true,
          adjustments: [
            {
              employeeCode: "8140",
              date: "2026-12-11",
              expectedMark: "P",
              changed: true,
              restoreDays: 1,
            },
          ],
        },
        { approved: false }
      )
    ).rejects.toThrow(/explicit approval/);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("drops the punched PL day from 8140 used marks and leaves other employees unchanged", () => {
    const leaveDays = leaveDaysFromApprovedRequests([multiDayPl], {
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
    });
    const registerRows = [
      { employee_code: "8140", register_date: "2026-12-10", mark: "PL" },
      { employee_code: "8140", register_date: "2026-12-11", mark: "PL" },
      { employee_code: "8140", register_date: "2026-12-12", mark: "PL" },
      { employee_code: "2653", register_date: "2026-12-11", mark: "PL" },
    ];
    const plan = planEmployee8140PunchLeaveAdjustments({
      employeeCode: "8140",
      leaveDays,
      punches: punches8140,
      registerRows,
    });
    const adjusted = applyEmployee8140PlPunchUsageMarks(registerRows, plan.adjustments);
    expect(adjusted.find((row) => row.employee_code === "8140" && row.register_date === "2026-12-11").mark).toBe("P");
    expect(adjusted.find((row) => row.employee_code === "8140" && row.register_date === "2026-12-10").mark).toBe("PL");
    expect(adjusted.find((row) => row.employee_code === "8140" && row.register_date === "2026-12-12").mark).toBe("PL");
    expect(adjusted.find((row) => row.employee_code === "2653").mark).toBe("PL");
  });
});
