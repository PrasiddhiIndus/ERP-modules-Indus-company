import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isoExpenseDateBound } from "../src/pages/adminOperations/pettyCash/pettyCashApi";

const pageSource = readFileSync(
  fileURLToPath(new URL("../src/pages/adminOperations/pettyCash/DailyExpenseEntryPage.jsx", import.meta.url)),
  "utf8"
);

describe("Daily Expense Entry date filters", () => {
  it("keeps only YYYY-MM-DD strings for expense_date query bounds", () => {
    expect(isoExpenseDateBound("2026-12-17")).toBe("2026-12-17");
    expect(isoExpenseDateBound("2026-12-17T00:00:00")).toBe("2026-12-17");
    expect(isoExpenseDateBound("")).toBe("");
    expect(isoExpenseDateBound(null)).toBe("");
    expect(isoExpenseDateBound({ target: { value: "2026-12-01" } })).toBe("2026-12-01");
    expect(isoExpenseDateBound({ target: { value: "[object Object]" } })).toBe("");
    expect(String(isoExpenseDateBound({ foo: 1 }))).not.toBe("[object Object]");
    expect(isoExpenseDateBound({ foo: 1 })).toBe("");
  });

  it("reads FormDateInput change events as ISO dates on the From and To filters", () => {
    expect(pageSource).toContain("onChange={(next) => setFromDate(isoFromDateChange(next))}");
    expect(pageSource).toContain("onChange={(next) => setToDate(isoFromDateChange(next))}");
    expect(pageSource).not.toContain("onChange={setFromDate}");
    expect(pageSource).not.toContain("onChange={setToDate}");
    expect(pageSource).toContain("This month");
  });
});
