import { describe, it, expect } from "vitest";
import * as pettyCashApi from "../src/pages/adminOperations/pettyCash/pettyCashApi";

describe("Payment Mode field preserved; mistaken Payment Mode Master APIs absent", () => {
  it("keeps Payment Mode constants and voucher field wiring helpers", () => {
    expect(pettyCashApi.PAYMENT_MODES).toEqual(["Cash", "UPI", "Bank", "Other"]);
  });

  it("does not export mistaken Payment Mode Master CRUD APIs", () => {
    expect(pettyCashApi.createPaymentMode).toBeUndefined();
    expect(pettyCashApi.updatePaymentMode).toBeUndefined();
    expect(pettyCashApi.deletePaymentMode).toBeUndefined();
    expect(pettyCashApi.paymentModeWritePayload).toBeUndefined();
    expect(pettyCashApi.activePaymentModes).toBeUndefined();
  });

  it("keeps Payment By Master APIs for the separate people field", () => {
    expect(typeof pettyCashApi.createPaymentByPerson).toBe("function");
    expect(typeof pettyCashApi.updatePaymentByPerson).toBe("function");
    expect(typeof pettyCashApi.deletePaymentByPerson).toBe("function");
    expect(typeof pettyCashApi.paymentBySelectOptions).toBe("function");
    expect(typeof pettyCashApi.activeVendors).toBe("function");
  });
});
