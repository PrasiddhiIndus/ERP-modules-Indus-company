import { describe, expect, it } from "vitest";
import {
  FNF_STATUS,
  acceptedRecords,
  accessStatusFor,
  checklistComplete,
  employmentStatusFor,
  mapHrExitCase,
  pendingChecklistLabels,
} from "../src/lib/hrExitFnf.js";

const approvedRow = {
  id: "11111111-1111-1111-1111-111111111111",
  request_number: "EXO-20261218-1001-01",
  employee_code: "1001",
  employee_name: "Ananya Mehta",
  department: "Design",
  designation: "Product Designer",
  hod_name: "Priya Shah",
  resignation_date: "2026-12-12",
  reason: "Relocation",
  reason_remark: "Family move",
  proposed_last_working_day: "2027-01-11",
  final_last_working_day: "2027-01-11",
  status: "approved",
  decided_by_name: "Priya Shah",
  decided_at: "2026-12-14T09:00:00.000Z",
  hod_note: "Approved",
  fnf_status: "initiated",
  salary_settled: false,
  slips_processed: false,
  recoveries_settled: false,
  settlement_completed: false,
  exit_documents_issued: false,
  master_status: "Active",
  employment_status: "Active",
  profile_active: true,
  events: [
    { event: "submitted", actor_name: "Ananya Mehta", created_at: "2026-12-12T10:00:00.000Z", note: "" },
    { event: "approved", actor_name: "Priya Shah", created_at: "2026-12-14T09:00:00.000Z", note: "Approved" },
  ],
};

describe("HR exit F&F mapping", () => {
  it("maps a My Indus resignation and keeps employment active after HOD approval", () => {
    const row = mapHrExitCase(approvedRow);
    expect(row.employeeCode).toBe("1001");
    expect(row.reason).toBe("Relocation — Family move");
    expect(row.resignationStatus).toBe("approved");
    expect(row.fnfStatus).toBe(FNF_STATUS.INITIATED);
    expect(row.hodDecisionBy).toBe("Priya Shah");
    expect(employmentStatusFor(row)).toBe("Active");
    expect(accessStatusFor(row)).toBe("Active");
    expect(acceptedRecords([row])).toHaveLength(1);
    expect(row.history.map((item) => item.title)).toEqual([
      "Resignation submitted in My Indus",
      "HOD approved resignation",
    ]);
  });

  it("keeps a pending resignation off the accepted list", () => {
    const row = mapHrExitCase({ ...approvedRow, status: "pending", decided_at: null, decided_by_name: "", fnf_status: null });
    expect(row.fnfStatus).toBeNull();
    expect(employmentStatusFor(row)).toBe("Active");
    expect(acceptedRecords([row])).toHaveLength(0);
  });

  it("blocks completion until every settlement check is done, then marks inactive", () => {
    const row = mapHrExitCase(approvedRow);
    expect(checklistComplete(row)).toBe(false);
    expect(pendingChecklistLabels(row)).toContain("Official relieving and exit documents issued");

    const done = mapHrExitCase({
      ...approvedRow,
      fnf_status: "completed",
      salary_settled: true,
      slips_processed: true,
      recoveries_settled: true,
      settlement_completed: true,
      exit_documents_issued: true,
      master_status: "Inactive",
      profile_active: false,
    });
    expect(checklistComplete(done)).toBe(true);
    expect(employmentStatusFor(done)).toBe("Inactive");
    expect(accessStatusFor(done)).toBe("Revoked");
  });
});
