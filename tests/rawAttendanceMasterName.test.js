import { describe, expect, it } from "vitest";
import { attachMasterFields } from "../src/lib/attendanceDaily.js";
import { pageRawAttendancePunchRows } from "../src/lib/attendanceReports.js";

describe("raw attendance employee names from Employee Master", () => {
  it("prefers master full name over the punch-table name", () => {
    const rows = attachMasterFields(
      [{ empCode: "1112", employeeName: "ETIME NAME", department: "" }],
      [{ empCode: "1112", employeeName: "Master Full Name", department: "Ops", designation: "Tech", employeeId: "E1" }]
    );
    expect(rows[0].employeeName).toBe("Master Full Name");
    expect(rows[0].department).toBe("Ops");
  });

  it("keeps the punch name only when Employee Master has no match", () => {
    const rows = attachMasterFields(
      [{ empCode: "9999", employeeName: "Unmatched Punch Name", department: "" }],
      [{ empCode: "1112", employeeName: "Master Full Name", department: "Ops" }]
    );
    expect(rows[0].employeeName).toBe("Unmatched Punch Name");
  });

  it("searches and sorts punch rows by the attached master name", () => {
    const named = attachMasterFields(
      [
        {
          id: "1",
          empCode: "20",
          employeeName: "Zed Punch",
          punchDate: "2026-12-16",
          punchTime: "09:10",
          deviceName: "Gate",
          direction: "IN",
          status: "OK",
        },
        {
          id: "2",
          empCode: "11",
          employeeName: "Ann Punch",
          punchDate: "2026-12-16",
          punchTime: "08:50",
          deviceName: "Gate",
          direction: "IN",
          status: "OK",
        },
      ],
      [
        { empCode: "20", employeeName: "Ravi Kumar", department: "Ops" },
        { empCode: "11", employeeName: "Anita Sharma", department: "HR" },
      ]
    );

    const searched = pageRawAttendancePunchRows(named, { search: "ravi", page: 1, pageSize: 50 });
    expect(searched.total).toBe(1);
    expect(searched.rows[0].employeeName).toBe("Ravi Kumar");

    const sorted = pageRawAttendancePunchRows(named, {
      sortKey: "employeeName",
      sortDir: "asc",
      page: 1,
      pageSize: 50,
    });
    expect(sorted.rows.map((r) => r.employeeName)).toEqual(["Anita Sharma", "Ravi Kumar"]);
  });
});
