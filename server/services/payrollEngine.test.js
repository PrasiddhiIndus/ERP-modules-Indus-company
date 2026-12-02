import { describe, expect, it } from "vitest";
import {
  calcEmployee,
  DEFAULT_RATES,
  solveBasicForCtc,
  standardComponents,
  monthlyCtc,
} from "./payrollEngine.js";

const GJ = [
  { from: 0, to: 12000, tax: 0 },
  { from: 12001, to: null, tax: 200 },
];
const MH = [
  { from: 0, to: 7500, tax: 0 },
  { from: 7501, to: 10000, tax: 175 },
  { from: 10001, to: null, tax: 200 },
];

function pay(overrides = {}) {
  return calcEmployee({
    basicMonthly: 18000,
    paidDays: 31,
    cycleDays: 31,
    otHours: 0,
    components: standardComponents(),
    rates: DEFAULT_RATES,
    ptApplicable: true,
    lwfApplicable: true,
    ptSlabs: GJ,
    lwf: { employeeAmt: 6, months: [6, 12] },
    month: 10,
    loans: [],
    ...overrides,
  });
}

describe("payroll engine", () => {
  it("pays full attendance with PF ceiling, ESI, and Gujarat PT", () => {
    const row = pay();
    expect(row.values.EBASIC).toBe(18000);
    expect(row.values.HRA).toBe(900);
    expect(row.values.CONV).toBe(1600);
    expect(row.gross).toBe(20500);
    expect(row.values.PF).toBe(1800);
    expect(row.values.ESI).toBe(154);
    expect(row.values.PT).toBe(200);
    expect(row.values.LWF).toBe(0);
    expect(row.net).toBe(20500 - 1800 - 154 - 200);
    expect(row.values.EPF_ER).toBe(1950);
    expect(row.values.ESI_ER).toBe(666);
  });

  it("prorates fixed and percent earnings on partial attendance", () => {
    const row = pay({ paidDays: 15, cycleDays: 30, basicMonthly: 30000 });
    expect(row.values.EBASIC).toBe(15000);
    expect(row.values.HRA).toBe(750);
    expect(row.values.CONV).toBe(800);
  });

  it("charges ESI at 21000 and stops at 21001", () => {
    const covered = calcEmployee({
      ...payArgs(20000),
      components: layoutWithout(["HRA", "CONV", "OT"]),
    });
    expect(covered.gross).toBe(20000);
    expect(covered.values.ESI).toBe(150);
    const edge = calcEmployee({
      ...payArgs(21000),
      components: layoutWithout(["HRA", "CONV", "OT"]),
    });
    expect(edge.values.ESI).toBe(158);
    const over = calcEmployee({
      ...payArgs(21001),
      components: layoutWithout(["HRA", "CONV", "OT"]),
    });
    expect(over.values.ESI).toBe(0);
    expect(over.values.ESI_ER).toBe(0);
  });

  it("caps PF wages at 15000", () => {
    const row = pay({ basicMonthly: 40000 });
    expect(row.values.EBASIC).toBe(40000);
    expect(row.values.PF).toBe(1800);
    expect(row.values.EPF_ER).toBe(1950);
  });

  it("applies Gujarat and Maharashtra PT slab edges", () => {
    expect(
      calcEmployee({
        ...payArgs(10000),
        ptApplicable: true,
        ptSlabs: GJ,
        components: layoutWithout(["HRA", "CONV", "OT"]),
      }).values.PT
    ).toBe(0);
    const justOver = calcEmployee({
      ...payArgs(12001),
      ptApplicable: true,
      ptSlabs: GJ,
      components: layoutWithout(["HRA", "CONV", "OT"]),
    });
    expect(justOver.values.PT).toBe(200);
    expect(ptOn(7500, MH)).toBe(0);
    expect(ptOn(7501, MH)).toBe(175);
    expect(ptOn(10000, MH)).toBe(175);
    expect(ptOn(10001, MH)).toBe(200);
  });

  it("adds Gujarat LWF only in June and December", () => {
    expect(pay({ month: 6 }).values.LWF).toBe(6);
    expect(pay({ month: 12 }).values.LWF).toBe(6);
    expect(pay({ month: 10 }).values.LWF).toBe(0);
  });

  it("recovers only the remaining loan balance", () => {
    const row = pay({ loans: [{ monthlyDeduction: 2000, balance: 500 }] });
    expect(row.values.ADV).toBe(500);
  });

  it("caps overtime hours and flags the extra hours", () => {
    const row = pay({ otHours: 10, otCapHours: 8, otMultiplier: 2 });
    const hourly = 18000 / 31 / 8;
    expect(row.values.OT).toBe(Math.round(8 * hourly * 2));
    expect(row.exceptions).toContain("OT capped");
  });

  it("back-solves basic so full-attendance CTC matches the target", () => {
    const input = {
      cycleDays: 30,
      components: standardComponents(),
      rates: DEFAULT_RATES,
      ptApplicable: true,
      ptSlabs: GJ,
      lwfApplicable: false,
      month: 4,
      allowanceCodes: [],
    };
    const basic = solveBasicForCtc(25000, input);
    expect(Math.abs(monthlyCtc(basic, input) - 25000)).toBeLessThanOrEqual(2);
  });
});

function layoutWithout(codes) {
  return standardComponents().map((comp) =>
    codes.includes(comp.code) ? { ...comp, enabled: false } : comp
  );
}

function payArgs(basic) {
  return {
    basicMonthly: basic,
    paidDays: 30,
    cycleDays: 30,
    otHours: 0,
    rates: DEFAULT_RATES,
    ptApplicable: false,
    lwfApplicable: false,
    month: 4,
    loans: [],
  };
}

function ptOn(grossBasic, slabs) {
  return calcEmployee({
    ...payArgs(grossBasic),
    ptApplicable: true,
    ptSlabs: slabs,
    components: layoutWithout(["HRA", "CONV", "OT", "ESI"]),
  }).values.PT;
}
