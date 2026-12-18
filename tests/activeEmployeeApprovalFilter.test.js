import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  filterRequestsToActiveEmployees,
  requestBelongsToActiveEmployee,
} from "../src/lib/activeEmployeeRequestFilter.js";

const keys = {
  masterIds: new Set([11, "11"]),
  userIds: new Set(["user-active"]),
  employeeCodes: new Set(["1001", "V-9"]),
};

const leavePage = readFileSync(
  fileURLToPath(new URL("../src/pages/adminOperations/employee/EmployeeLeaveInboxPage.jsx", import.meta.url)),
  "utf8"
);
const wfhPage = readFileSync(
  fileURLToPath(new URL("../src/pages/adminOperations/employee/EmployeeWfhInboxPage.jsx", import.meta.url)),
  "utf8"
);
const lwpPage = readFileSync(
  fileURLToPath(new URL("../src/pages/adminOperations/employee/EmployeeLwpApprovalsInbox.jsx", import.meta.url)),
  "utf8"
);

describe("Leave/LWP/WFH approvals show active employees only", () => {
  it("keeps a request when the employee master id is Active", () => {
    expect(requestBelongsToActiveEmployee({ employee_master_id: 11, user_id: "user-left" }, keys)).toBe(true);
  });

  it("hides a leaver even if the employee code was later reused", () => {
    expect(
      requestBelongsToActiveEmployee(
        { employee_master_id: 22, user_id: "user-left", employee_code: "1001" },
        keys
      )
    ).toBe(false);
  });

  it("matches LMS rows by active user id when master id is missing", () => {
    expect(requestBelongsToActiveEmployee({ user_id: "user-active" }, keys)).toBe(true);
    expect(requestBelongsToActiveEmployee({ user_id: "user-left" }, keys)).toBe(false);
  });

  it("matches a code-only row only when that code belongs to an Active employee", () => {
    expect(requestBelongsToActiveEmployee({ employee_code: "01001" }, keys)).toBe(true);
    expect(requestBelongsToActiveEmployee({ employee_code: "2002" }, keys)).toBe(false);
  });

  it("drops inactive rows from the approval list", () => {
    const rows = filterRequestsToActiveEmployees(
      [
        { id: "a", employee_master_id: 11 },
        { id: "b", employee_master_id: 22 },
        { id: "c", user_id: "user-active" },
      ],
      keys
    );
    expect(rows.map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("asks Leave, LWP, and WFH approval screens for active employees only", () => {
    expect(leavePage).toContain("activeEmployeesOnly: true");
    expect(wfhPage).toContain("activeEmployeesOnly: true");
    expect(lwpPage).toContain("activeEmployeesOnly: true");
    expect(lwpPage).not.toContain("fetchInactiveEmployeesWithDateOfLeavingForRegister");
  });
});
