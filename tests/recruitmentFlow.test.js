import { describe, expect, it } from "vitest";
import { PIPELINE_STAGES, candidateStatusMeta, offerMeta } from "../src/pages/adminOperations/recruitment/recruitmentConfig";
import { isConvertible, isLetterDue, isConverted, isSkippedOffer, journeySteps, nextAction, withEmployee } from "../src/pages/adminOperations/recruitment/recruitmentFlow";

const at = (stage, extra = {}) => ({ stage, outcome: "", ...extra });

describe("next pending action", () => {
  it("is defined for every open stage and empty once nothing is left", () => {
    PIPELINE_STAGES.forEach((s) => expect(nextAction(at(s.key)), s.key).not.toBe(""));
    expect(nextAction(at("employee_created", { appointmentStatus: "signed" }))).toBe("");
    expect(nextAction(at("offer", { outcome: "offer_declined" }))).toBe("");
  });

  it("goes joining date, conversion, then appointment letter", () => {
    expect(nextAction(at("offer_accepted"))).toBe("Set the date of joining");
    expect(nextAction(at("offer_accepted", { expectedJoining: "2026-12-10" }))).toBe("Convert to Employee Master");
    expect(nextAction(at("employee_created"))).toMatch(/^Generate/);
    expect(nextAction(at("employee_created", { appointmentStatus: "cancelled" }))).toMatch(/^Generate/);
    expect(nextAction(at("employee_created", { appointmentStatus: "generated" }))).toMatch(/^Send/);
    expect(nextAction(at("employee_created", { appointmentStatus: "viewed" }))).toMatch(/^Awaiting/);
  });

  it("lets people on the earlier route convert from where they are", () => {
    ["offer_accepted", "appointment", "documents", "ready_to_join", "joined"].forEach((s) => expect(isConvertible(at(s)), s).toBe(true));
    ["selected", "offer", "employee_created"].forEach((s) => expect(isConvertible(at(s)), s).toBe(false));
    expect(isConvertible(at("joined", { outcome: "no_show" }))).toBe(false);
    expect(isLetterDue(at("employee_created", { appointmentStatus: "signed" }))).toBe(false);
    expect(isLetterDue(at("employee_created"))).toBe(true);
  });
});

describe("already in Employee Master", () => {
  const employee = { employeeMasterId: 7, employeeId: "00007", employeeCode: "E7" };

  it("is converted with the employee code, whatever stage the row still shows", () => {
    ["offer_accepted", "appointment", "documents", "ready_to_join", "joined"].forEach((stage) => {
      const row = withEmployee({ stage, outcome: null, employee_code: null, employee_master_id: 7 }, employee);
      expect(isConvertible(row), stage).toBe(false);
      expect(isConverted(row), stage).toBe(true);
      expect(nextAction(row), stage).not.toMatch(/Convert|date of joining/);
      expect(candidateStatusMeta({ stage: row.stage, employeeCode: row.employee_code }).label).toBe("Converted · E7");
    });
  });

  it("shows the code as it is in Employee Master now and keeps the stored one when the record is gone", () => {
    const row = { stage: "employee_created", outcome: null, employee_code: "OLD", employee_master_id: 7 };
    expect(withEmployee(row, employee).employee_code).toBe("E7");
    expect(withEmployee(row, { employeeMasterId: null, employeeCode: null })).toMatchObject({ employee_code: "OLD", employee_master_id: 7 });
  });

  it("leaves closed candidates and everybody else alone", () => {
    const closed = { stage: "joined", outcome: "cancelled" };
    expect(withEmployee(closed, employee)).toBe(closed);
    const open = { stage: "joined", outcome: null };
    expect(withEmployee(open, undefined)).toBe(open);
  });
});

describe("journey", () => {
  const labels = (c) => journeySteps(c).map((s) => `${s.label}:${s.state}`);

  it("ends with conversion and the appointment letter", () => {
    expect(labels(at("offer_accepted")).slice(-3)).toEqual(["Offer Accepted:active", "Employee Created:todo", "Appointment Letter:todo"]);
    expect(labels(at("employee_created")).slice(-2)).toEqual(["Employee Created:done", "Appointment Letter:active"]);
    expect(labels(at("employee_created", { appointmentStatus: "signed" })).slice(-1)).toEqual(["Appointment Letter:done"]);
  });

  it("shows an earlier-route stage only while somebody is in it", () => {
    expect(labels(at("documents", { appointmentStatus: "signed" }))).toContain("Documents:active");
    expect(labels(at("employee_created")).some((l) => l.startsWith("Documents"))).toBe(false);
  });

  it("shows a skipped offer as skipped, not accepted", () => {
    const steps = labels(at("offer_accepted", { offerSkipped: true }));
    expect(steps).toContain("Offer Skipped:active");
    expect(steps.some((l) => l.startsWith("Offer:"))).toBe(false);
    expect(candidateStatusMeta(at("offer_accepted", { offerSkipped: true })).label).toBe("Offer Skipped");
    expect(isSkippedOffer({ status: "accepted", generatedOn: null, generatedDoc: null })).toBe(true);
    expect(isSkippedOffer({ status: "accepted", generatedOn: "2026-12-01" })).toBe(false);
    expect(offerMeta({ status: "accepted", skipped: true }).label).toBe("Skipped");
    expect(offerMeta({ status: "accepted" }).label).toBe("Accepted");
  });
});
