import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";

vi.mock("../src/lib/supabase", () => ({ supabase: {} }));

const {
  ACTIVATION_FIELDS,
  candidateDocumentStatuses,
  draftNextStep,
  isMissingOnboardingError,
  legacyDocChecklistKey,
  missingActivationFields,
  summariseDocuments,
  validateOnboardingDetails,
} = await import("../src/lib/employeeOnboarding.js");
const { employeesWithBirthdayToday, isOnboardingStatus } = await import("../src/utils/employeeMasterReminders.js");

const complete = {
  status: "Onboarding",
  employment_type: "permanent",
  date_of_joining: "2026-12-15",
  department: "Admin",
  designation: "Executive",
  personal_no: "9876543210",
  aadhar_no: "123412341234",
  pan_card_no: "ABCDE1234F",
  bank_account_no: "0012345",
  ifsc_code: "SBIN0001234",
  l1_manager_code: "IFSPL-1",
};
const types = [
  { key: "aadhaar", label: "Aadhaar", required: true },
  { key: "pan", label: "PAN", required: true },
  { key: "photo", label: "Photo", required: false },
];

describe("onboarding details", () => {
  it("asks only for mandatory details that are still blank", () => {
    expect(missingActivationFields(complete)).toEqual([]);
    expect(missingActivationFields({ ...complete, ifsc_code: " ", designation: "Pending" }).map((f) => f.key)).toEqual([
      "designation",
      "ifsc_code",
    ]);
  });

  it("uses the same mandatory list as the database", () => {
    const sql = readFileSync("supabase/migrations/20261203160000_recruitment_onboarding_employee_draft.sql", "utf8");
    const body = sql.split("FUNCTION public.admin_onboarding_missing_fields(")[1].split("AS f(pos")[0];
    expect([...body.matchAll(/\(\d+, '(\w+)'/g)].map((m) => m[1])).toEqual(ACTIVATION_FIELDS.map((f) => f.key));
  });

  it("checks number formats without requiring every field", () => {
    expect(validateOnboardingDetails({ aadhar_no: "1234 1234 1234", pan_card_no: "abcde1234f" })).toBe("");
    expect(validateOnboardingDetails({ aadhar_no: "1234" })).toMatch(/Aadhaar/);
    expect(validateOnboardingDetails({ pan_card_no: "1234" })).toMatch(/PAN/);
    expect(validateOnboardingDetails({ ifsc_code: "SBIN1" })).toMatch(/IFSC/);
    expect(validateOnboardingDetails({ personal_no: "98765" })).toMatch(/mobile/);
  });
});

describe("onboarding documents", () => {
  it("does not count an uploaded document as missing", () => {
    const out = summariseDocuments(types, new Map([["aadhaar", "submitted"], ["pan", "verified"]]));
    expect(out).toMatchObject({ total: 2, verified: 1, missing: [], rejected: [], complete: false });
    expect(out.toReview.map((t) => t.key)).toEqual(["aadhaar"]);
  });

  it("is complete when every required document is verified", () => {
    expect(summariseDocuments(types, new Map([["aadhaar", "verified"], ["pan", "verified"]])).complete).toBe(true);
    expect(summariseDocuments(types).missing).toHaveLength(2);
  });

  it("counts recruitment uploads of a candidate without an employee record", () => {
    const statuses = candidateDocumentStatuses({ documents: [{ key: "aadhaar", status: "verified" }, { key: "pan", status: "submitted" }] });
    expect(summariseDocuments(types, statuses)).toMatchObject({ verified: 1, missing: [], uploaded: 2 });
    expect(candidateDocumentStatuses(undefined).size).toBe(0);
  });

  it("maps older joining papers to the checklist", () => {
    expect(legacyDocChecklistKey("bank_proof")).toBe("bank");
    expect(legacyDocChecklistKey("experience")).toBe("prev_employment");
    expect(legacyDocChecklistKey("pan")).toBe("pan");
  });
});

describe("onboarding next step", () => {
  const verified = summariseDocuments(types, new Map([["aadhaar", "verified"], ["pan", "verified"]]));
  const step = (employee, stage, documents = verified) => draftNextStep({ employee, candidate: { stage }, documents });

  it("goes details, rejected documents, conversion", () => {
    expect(step({ ...complete, pan_card_no: "" }, "joined").stage).toBe("Details");
    expect(step(complete, "offer_accepted", summariseDocuments(types, new Map([["pan", "rejected"]]))).stage).toBe("Documents");
    expect(step(complete, "offer_accepted", summariseDocuments(types)).stage).toBe("Convert");
    expect(step(complete, "joined").stage).toBe("Convert");
  });
});

describe("onboarding status", () => {
  it("keeps people who have not joined out of employee reminders", () => {
    expect(isOnboardingStatus("Onboarding")).toBe(true);
    expect(isOnboardingStatus("Onboarding Cancelled")).toBe(true);
    expect(isOnboardingStatus("Active")).toBe(false);
    const today = new Date(2026, 11, 3);
    const person = { id: 1, full_name: "A", date_of_birth: "1990-12-03" };
    expect(employeesWithBirthdayToday([{ ...person, status: "Active" }], today)).toHaveLength(1);
    expect(employeesWithBirthdayToday([{ ...person, status: "Onboarding" }], today)).toHaveLength(0);
  });

  it("recognises a database without the update", () => {
    expect(isMissingOnboardingError({ code: "PGRST202" })).toBe(true);
    expect(isMissingOnboardingError({ code: "42501", message: "permission denied" })).toBe(false);
  });
});
