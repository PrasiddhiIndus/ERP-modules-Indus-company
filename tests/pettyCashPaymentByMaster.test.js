import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/supabase", () => {
  const chain = {
    select: vi.fn(function select() {
      return this;
    }),
    ilike: vi.fn(function ilike() {
      return this;
    }),
    order: vi.fn(function order() {
      return this;
    }),
    limit: vi.fn(function limit() {
      return Promise.resolve({
        data: [
          { id: 101, full_name: "Rahul Sharma", status: "Active" },
          { id: 102, full_name: "Rahul Verma", status: "Active" },
          { id: 103, full_name: "Old Rahul", status: "Inactive" },
        ],
        error: null,
      });
    }),
  };
  return {
    supabase: {
      from: vi.fn(() => chain),
    },
  };
});

import {
  activePaymentByPeople,
  createPaymentByPerson,
  PAYMENT_MODES,
  paymentByEmployeeMasterId,
  paymentBySelectOptions,
  paymentByWritePayload,
  searchEmployeeNamesForPaymentBy,
} from "../src/pages/adminOperations/pettyCash/pettyCashApi";

describe("petty cash Payment By Master from Employee Master", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps Payment Mode options unchanged and separate", () => {
    expect(PAYMENT_MODES).toEqual(["Cash", "UPI", "Bank", "Other"]);
  });

  it("builds payloads with employee_master_id link (no employee record duplication)", () => {
    expect(
      paymentByWritePayload({ name: "  Rahul Sharma  ", employeeMasterId: 101, isActive: true })
    ).toEqual({
      name: "Rahul Sharma",
      employee_master_id: 101,
      is_active: true,
    });
  });

  it("stores custom Payment By names without an Employee Master link", () => {
    expect(paymentByEmployeeMasterId(null)).toBeNull();
    expect(paymentByEmployeeMasterId("")).toBeNull();
    expect(
      paymentByWritePayload({ name: "  Night Shift Cash  ", employeeMasterId: null, isActive: true })
    ).toEqual({
      name: "Night Shift Cash",
      employee_master_id: null,
      is_active: true,
    });
  });

  it("requires a Payment By name before save", () => {
    expect(() => createPaymentByPerson({ name: "   " })).toThrow("Payment By name is required.");
  });

  it("searches Employee Master and returns names only (no codes)", async () => {
    const rows = await searchEmployeeNamesForPaymentBy("rahul", {
      excludeEmployeeMasterIds: [102],
    });
    expect(rows.every((r) => r.name && r.employeeMasterId)).toBe(true);
    expect(rows.map((r) => r.name)).toEqual(["Rahul Sharma"]);
    expect(rows.every((r) => !("employeeCode" in r) && !("code" in r))).toBe(true);
  });

  it("does not suggest until callers pass a typed term of length ≥ 2", async () => {
    expect(await searchEmployeeNamesForPaymentBy("")).toEqual([]);
    expect(await searchEmployeeNamesForPaymentBy("r")).toEqual([]);
  });

  it("Payment By dropdown options use selected master people names only", () => {
    const people = [
      { id: 1, name: "Rahul Sharma", employee_master_id: 101, is_active: true },
      { id: 2, name: "Priya Nair", employee_master_id: 102, is_active: false },
      { id: 3, name: "Night Shift Cash", employee_master_id: null, is_active: true },
    ];
    expect(activePaymentByPeople(people).map((p) => p.name)).toEqual(["Rahul Sharma", "Night Shift Cash"]);
    expect(paymentBySelectOptions(people).map((p) => p.name)).toEqual(["Rahul Sharma", "Night Shift Cash"]);
    expect(paymentBySelectOptions(people, "Legacy Person")[0].name).toBe("Legacy Person");
    for (const mode of PAYMENT_MODES) {
      expect(paymentBySelectOptions(people).map((p) => p.name)).not.toContain(mode);
    }
  });
});
