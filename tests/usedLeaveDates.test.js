import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase.js", () => ({ supabase: {} }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    throw new Error("Real Supabase client blocked in tests");
  },
}));

const { buildUsedLeaveDateEntriesFromRegisterRows } = await import("../src/lib/leaveManagement.js");

describe("buildUsedLeaveDateEntriesFromRegisterRows", () => {
  const rows = [
    { employee_code: "2086", register_date: "2026-11-20", mark: "PL" },
    { employee_code: "2086", register_date: "2026-11-21", mark: "PL" },
    { employee_code: "2086", register_date: "2026-11-10", mark: "P/PL" },
    { employee_code: "2086", register_date: "2026-10-05", mark: "CL" },
    { employee_code: "2086", register_date: "2026-12-03", mark: "LWP/CL" },
    { employee_code: "101", register_date: "2026-11-20", mark: "PL" },
    { employee_code: "2086", register_date: "2026-11-22", mark: "P" },
  ];

  it("lists PL used dates with day weights for one employee", () => {
    expect(
      buildUsedLeaveDateEntriesFromRegisterRows(rows, { empCode: "2086", leaveTypeKey: "pl" })
    ).toEqual([
      { registerDate: "2026-11-10", mark: "P/PL", days: 0.5 },
      { registerDate: "2026-11-20", mark: "PL", days: 1 },
      { registerDate: "2026-11-21", mark: "PL", days: 1 },
    ]);
  });

  it("respects the ledger month filter", () => {
    expect(
      buildUsedLeaveDateEntriesFromRegisterRows(rows, {
        empCode: "2086",
        leaveTypeKey: "pl",
        month: 11,
      })
    ).toEqual([
      { registerDate: "2026-11-10", mark: "P/PL", days: 0.5 },
      { registerDate: "2026-11-20", mark: "PL", days: 1 },
      { registerDate: "2026-11-21", mark: "PL", days: 1 },
    ]);
    expect(
      buildUsedLeaveDateEntriesFromRegisterRows(rows, {
        empCode: "2086",
        leaveTypeKey: "cl",
        month: 10,
      })
    ).toEqual([{ registerDate: "2026-10-05", mark: "CL", days: 1 }]);
  });

  it("counts LWP/CL as half a CL day in used-leave totals", () => {
    expect(
      buildUsedLeaveDateEntriesFromRegisterRows(rows, {
        empCode: "2086",
        leaveTypeKey: "cl",
      })
    ).toEqual([
      { registerDate: "2026-10-05", mark: "CL", days: 1 },
      { registerDate: "2026-12-03", mark: "LWP/CL", days: 0.5 },
    ]);
  });

  it("ignores other leave types and other employees", () => {
    expect(
      buildUsedLeaveDateEntriesFromRegisterRows(rows, { empCode: "2086", leaveTypeKey: "sl" })
    ).toEqual([]);
    expect(
      buildUsedLeaveDateEntriesFromRegisterRows(rows, { empCode: "101", leaveTypeKey: "pl" })
    ).toEqual([{ registerDate: "2026-11-20", mark: "PL", days: 1 }]);
  });
});
