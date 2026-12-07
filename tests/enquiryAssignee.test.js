import { describe, it, expect } from "vitest";
import {
  assigneeOptionValue,
  assigneeSelectSourceOptions,
  buildAssigneeSelectOptions,
  codeKey,
  filterAssigneeOptionsByName,
  isAssigneeField,
  normalizeAssigneeCandidates,
  resolveAssigneeDisplayName,
} from "../src/pages/maintenance/enquiryRegister/enquiryAssignee.js";

const candidates = [
  { full_name: "Asha Patel", employee_code: "1042" },
  { full_name: "Ravi Shah", employee_code: "0881" },
];

describe("enquiryAssignee", () => {
  it("normalizes numeric employee codes", () => {
    expect(codeKey("0881")).toBe("881");
    expect(codeKey("1042")).toBe("1042");
  });

  it("prefers employee_code for storage", () => {
    expect(assigneeOptionValue(candidates[0])).toBe("1042");
    expect(assigneeOptionValue({ full_name: "Only Name" })).toBe("Only Name");
  });

  it("resolves stored code or legacy name to display name", () => {
    expect(resolveAssigneeDisplayName("1042", candidates)).toBe("Asha Patel");
    expect(resolveAssigneeDisplayName("0881", candidates)).toBe("Ravi Shah");
    expect(resolveAssigneeDisplayName("881", candidates)).toBe("Ravi Shah");
    expect(resolveAssigneeDisplayName("Asha Patel", candidates)).toBe("Asha Patel");
    expect(resolveAssigneeDisplayName("Unknown", candidates)).toBe("Unknown");
    expect(
      resolveAssigneeDisplayName("1042", [{ value: "1042", label: "Asha Patel", employee_code: "1042" }])
    ).toBe("Asha Patel");
  });

  it("detects Assigned Person fields by field_key or kind", () => {
    expect(isAssigneeField({ field_key: "assigned_to_person" })).toBe(true);
    expect(isAssigneeField({ field_key: "priority" }, "assigned_to_person")).toBe(true);
    expect(isAssigneeField({ field_key: "priority" }, "priority")).toBe(false);
  });

  it("normalizes RPC rows and wraps a single object response", () => {
    expect(normalizeAssigneeCandidates(candidates)).toHaveLength(2);
    expect(normalizeAssigneeCandidates({ full_name: "Solo", employee_code: "9" })).toEqual([
      { full_name: "Solo", employee_code: "9" },
    ]);
  });

  it("uses all Employee Master candidates as select source (not only ticked options)", () => {
    const source = assigneeSelectSourceOptions(candidates, [{ value: "1042" }]);
    expect(source.map((o) => o.value).sort()).toEqual(["0881", "1042"]);
    const opts = buildAssigneeSelectOptions(source, candidates);
    expect(opts.map((o) => o.value).sort()).toEqual(["0881", "1042"]);
    expect(opts.find((o) => o.value === "1042").label).toBe("Asha Patel");
  });

  it("builds select options with code values and name labels", () => {
    const opts = buildAssigneeSelectOptions(
      [{ value: "1042" }, { value: "Ravi Shah" }],
      candidates
    );
    expect(opts.map((o) => o.value).sort()).toEqual(["0881", "1042"]);
    expect(opts.find((o) => o.value === "1042").label).toBe("Asha Patel");
    expect(opts.find((o) => o.value === "0881").label).toBe("Ravi Shah");
  });

  it("filters assignee options by case-insensitive partial name", () => {
    const opts = buildAssigneeSelectOptions(
      assigneeSelectSourceOptions(candidates, []),
      candidates
    );
    expect(filterAssigneeOptionsByName(opts, "")).toEqual([]);
    expect(filterAssigneeOptionsByName(opts, "   ")).toEqual([]);
    expect(filterAssigneeOptionsByName(opts, "asha").map((o) => o.value)).toEqual(["1042"]);
    expect(filterAssigneeOptionsByName(opts, "RAVI").map((o) => o.label)).toEqual(["Ravi Shah"]);
    expect(filterAssigneeOptionsByName(opts, "xyz")).toEqual([]);
  });
});
