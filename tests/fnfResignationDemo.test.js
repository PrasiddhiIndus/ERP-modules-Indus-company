import { describe, expect, it } from "vitest";
import {
  FNF_STATUS,
  RESIGNATION_STATUS,
  acceptedRecords,
  accessStatusFor,
  applyHodDecision,
  createSeedState,
  demoKpis,
  employmentStatusFor,
  raisedRecords,
  setChecklistItem,
  setFnfStatus,
} from "../src/pages/adminOperations/employee/fnfResignationDemo.js";

describe("F&F resignation demo workflow", () => {
  it("seeds three isolated demo profiles and never uses live employee codes", () => {
    const state = createSeedState();
    const rows = raisedRecords(state);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.demo && String(row.employeeCode).startsWith("DEMO-FF-"))).toBe(true);
    expect(demoKpis(state)).toEqual({ pending: 1, accepted: 2, inProgress: 2, completed: 0 });
  });

  it("keeps employment Active after HOD approval and moves the case to Accepted", () => {
    const seed = createSeedState();
    const { state, error } = applyHodDecision(seed, "demo-ff-01", {
      decision: RESIGNATION_STATUS.APPROVED,
      comment: "Approved for demo",
      decidedAt: "2026-12-18T08:00:00.000Z",
    });
    expect(error).toBe("");
    const row = state.records.find((item) => item.id === "demo-ff-01");
    expect(row.resignationStatus).toBe(RESIGNATION_STATUS.APPROVED);
    expect(row.fnfStatus).toBe(FNF_STATUS.INITIATED);
    expect(employmentStatusFor(row)).toBe("Active");
    expect(accessStatusFor(row)).toBe("Active");
    expect(acceptedRecords(state).some((item) => item.id === "demo-ff-01")).toBe(true);
    expect(state.notifications[0].audience).toBe("HR Manager");
  });

  it("keeps a rejected resignation on Raised with Active employment", () => {
    const seed = createSeedState();
    const { state, error } = applyHodDecision(seed, "demo-ff-01", {
      decision: RESIGNATION_STATUS.REJECTED,
      decidedAt: "2026-12-18T08:00:00.000Z",
    });
    expect(error).toBe("");
    const row = state.records.find((item) => item.id === "demo-ff-01");
    expect(row.resignationStatus).toBe(RESIGNATION_STATUS.REJECTED);
    expect(row.fnfStatus).toBeNull();
    expect(employmentStatusFor(row)).toBe("Active");
    expect(acceptedRecords(state).some((item) => item.id === "demo-ff-01")).toBe(false);
  });

  it("blocks Completed until every settlement check is done, then marks Inactive", () => {
    let state = createSeedState();
    const blocked = setFnfStatus(state, "demo-ff-03", FNF_STATUS.COMPLETED, "2026-12-18T09:00:00.000Z");
    expect(blocked.error).toMatch(/Official relieving and exit documents issued/);

    const checked = setChecklistItem(state, "demo-ff-03", "exitDocumentsIssued", true, "2026-12-18T09:05:00.000Z");
    expect(checked.error).toBe("");
    state = checked.state;

    const held = setFnfStatus(state, "demo-ff-03", FNF_STATUS.HELD, "2026-12-18T09:06:00.000Z");
    expect(held.error).toBe("");
    expect(employmentStatusFor(held.state.records.find((item) => item.id === "demo-ff-03"))).toBe("Active");

    const done = setFnfStatus(held.state, "demo-ff-03", FNF_STATUS.COMPLETED, "2026-12-18T09:10:00.000Z");
    expect(done.error).toBe("");
    const row = done.state.records.find((item) => item.id === "demo-ff-03");
    expect(row.fnfStatus).toBe(FNF_STATUS.COMPLETED);
    expect(employmentStatusFor(row)).toBe("Inactive");
    expect(accessStatusFor(row)).toBe("Revoked");
  });
});
