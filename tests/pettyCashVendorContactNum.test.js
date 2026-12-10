import { describe, it, expect } from "vitest";
import { cleanContactNum, vendorWritePayload } from "../src/pages/adminOperations/pettyCash/pettyCashApi";

describe("petty cash vendor contact_num", () => {
  it("trims contact number and stores empty as null", () => {
    expect(cleanContactNum(" 98765 43210 ")).toBe("98765 43210");
    expect(cleanContactNum("")).toBeNull();
    expect(cleanContactNum("   ")).toBeNull();
    expect(cleanContactNum(null)).toBeNull();
    expect(cleanContactNum(undefined)).toBeNull();
  });

  it("includes contact_num on create payload with active flag", () => {
    expect(
      vendorWritePayload({ name: "  ABC Stationery  ", contactNum: " 9988776655 ", isActive: true })
    ).toEqual({
      name: "ABC Stationery",
      contact_num: "9988776655",
      is_active: true,
    });
  });

  it("allows clearing contact_num on update without touching omitted fields", () => {
    expect(vendorWritePayload({ contactNum: "" })).toEqual({ contact_num: null });
    expect(vendorWritePayload({ name: "Vendor X", isActive: false })).toEqual({
      name: "Vendor X",
      is_active: false,
    });
  });
});
