import { describe, expect, it } from "vitest";
import {
  arrangeLwpDeductions,
  arrangeLwpEarnings,
  payslipUsesArrearLayout,
  slipFigureModel,
} from "../src/pages/admin/employeeMaster/PayslipTemplate.jsx";
import { applyPreviousLwpArrears, buildPayslipFromLine } from "../src/lib/salaryPayslips.js";
import { arrearPaise, lwpArrearsFromPreviousLine } from "../src/lib/salaryLwpCalc.js";

describe("LWP salary slip figures", () => {
  it("reads a tilde or a trailing minus as a negative amount with no tilde in the text", () => {
    for (const raw of ["~1868.70", "~1,868.70", "1,868.70-", "1868.70-"]) {
      const model = slipFigureModel(raw);
      expect(model.negative).toBe(true);
      expect(model.text).toBe("1,868.70");
      expect(model.text).not.toMatch(/[~-]/);
    }
  });

  it("keeps a positive amount as digits only", () => {
    const model = slipFigureModel(8972);
    expect(model.negative).toBe(false);
    expect(model.text).toBe("8,972.00");
    expect(model.text).not.toMatch(/[~-]/);
  });
});

describe("buildPayslipFromLine LWP fields", () => {
  it("keeps monthly rates and LWP days so the slip can show Arr lines", () => {
    const slip = buildPayslipFromLine(
      { pay_year: 2026, pay_month: 10, month_key: "2026-10", id: "r" },
      {
        employee_master_id: "1",
        employee_code: "5616",
        basic_full: 14250,
        basic_earned: 8972,
        conveyance_full: 4863,
        conveyance_earned: 3062,
        lwp_days: 10,
        computed_json: {
          extra_earnings: [{ label: "Arrears of HRA", earned: 500 }],
        },
      }
    );
    expect(slip.basic_full).toBe(14250);
    expect(slip.conveyance_full).toBe(4863);
    expect(slip.lwp_days).toBe(10);
    expect(slip.extra_earnings).toEqual([{ label: "Arrears of HRA", amount: 500 }]);
  });

  it("stores previous adjustment days as a minus and keeps the PF arrear", () => {
    const slip = buildPayslipFromLine(
      { pay_year: 2026, pay_month: 11, month_key: "2026-11", id: "r" },
      {
        employee_master_id: "1",
        lwp_days: 0,
        prev_adj_days: 10,
        computed_json: { pf_arrear: 201 },
      }
    );
    expect(slip.lwp_days).toBe(0);
    expect(slip.prev_adj_days).toBe(-10);
    expect(slip.pf_arrear).toBe(201);
  });

  it("stamps present days and weekly off from the attendance register summary", () => {
    const slip = buildPayslipFromLine(
      { pay_year: 2026, pay_month: 11, month_key: "2026-11", id: "r", month_days: 25 },
      {
        employee_master_id: "1",
        employee_code: "9001",
        present_days: 23,
        lwp_days: 0,
      },
      {
        registerSummary: {
          totalPresent: 23,
          weekoff: 5,
          leave: 2,
          lwp: 0,
          calendarDays: 30,
        },
      }
    );
    expect(slip.present_days).toBe(23);
    expect(slip.weekly_off).toBe(5);
    expect(slip.leave_days).toBe(2);
    expect(slip.register_present_days).toBe(23);
    expect(slip.calendar_days).toBe(30);
  });
});

describe("which slip to print", () => {
  it("keeps the original slip when the month only has LWP", () => {
    expect(
      payslipUsesArrearLayout({
        lwp_days: 10,
        basic_earned: 8972,
        extra_earnings: [],
      })
    ).toBe(false);
  });

  it("uses the arrear slip when previous adjustment days or arrear lines are present", () => {
    expect(payslipUsesArrearLayout({ lwp_days: 0, prev_adj_days: -10 })).toBe(true);
    expect(
      payslipUsesArrearLayout({
        lwp_days: 0,
        extra_earnings: [{ label: "Arrears of Basic", amount: 1724 }],
      })
    ).toBe(true);
    expect(payslipUsesArrearLayout({ pf_arrear: 201 })).toBe(true);
  });
});

describe("arrangeLwpEarnings", () => {
  it("does not rewrite the LWP month into a full rate plus a cut", () => {
    const rows = [
      { label: "Basic", amount: 8972 },
      { label: "HRA", amount: 3589 },
    ];
    expect(arrangeLwpEarnings(rows, { basic_full: 14250, hra_full: 5700, lwp_days: 10 })).toEqual([
      { label: "Basic", amount: 8972 },
      { label: "HRA", amount: 3589 },
    ]);
  });

  it("places a stored arrear on the row under its component as Arr.", () => {
    const rows = [
      { label: "Basic", amount: 8972 },
      { label: "Arrears of Basic", amount: 1724 },
      { label: "HRA", amount: 3589 },
    ];
    const out = arrangeLwpEarnings(rows);
    expect(out.map((r) => [r.label, r.amount, Boolean(r.tilde)])).toEqual([
      ["Basic", 8972, false],
      ["Arr. Basic", 1724, true],
      ["HRA", 3589, false],
    ]);
  });

  it("keeps a negative arrear and still writes Arr.", () => {
    const rows = [
      { label: "Basic", amount: 14250 },
      { label: "Arrears of Basic", amount: "1,724.00-" },
    ];
    const out = arrangeLwpEarnings(rows);
    expect(out.map((r) => [r.label, r.amount])).toEqual([
      ["Basic", 14250],
      ["Arr. Basic", -1724],
    ]);
  });

  it("drops zero rows and keeps an arrear that has no current amount", () => {
    const rows = [
      { label: "Basic", amount: 0 },
      { label: "Arrears of Conveyance Allowance", amount: 684 },
      { label: "Medical Allowance", amount: 1574 },
    ];
    expect(arrangeLwpEarnings(rows).map((r) => [r.label, r.amount])).toEqual([
      ["Medical Allowance", 1574],
      ["Arr. Conveyance", 684],
    ]);
  });
});

describe("previous month LWP becomes this month's arrears", () => {
  const octoberLine = {
    lwp_days: 10,
    total_days: 27,
    basic_full: 14250,
    hra_full: 5700,
    conveyance_full: 4863,
    stat_bonus_full: 1186,
    medical_full: 2500,
    computed_json: { annexure: { ee_pf_full: 1710, ee_esic_full: 106 } },
  };

  it("keeps paise and does not round the arrear to a rupee", () => {
    expect(arrearPaise(14250, 10, 27)).toBe(5277.78);
    expect(arrearPaise(1710, 10, 27)).toBe(633.33);
    expect(arrearPaise(5700, 10, 27)).toBe(2111.11);
  });

  it("October with LWP stays the original slip; November carries Prev. adj. days −10", () => {
    expect(lwpArrearsFromPreviousLine({ lwp_days: 0, total_days: 26, basic_full: 14250 })).toBeNull();
    expect(payslipUsesArrearLayout({ lwp_days: 10, extra_earnings: [] })).toBe(false);

    const november = applyPreviousLwpArrears(
      {
        lwp_days: 0,
        gross_wages: 28499,
        total_ded: 7016,
        net_salary: 21483,
        bank_amount: 21483,
        extra_earnings: [],
      },
      octoberLine
    );
    expect(november.lwp_days).toBe(0);
    expect(november.prev_adj_days).toBe(-10);
    expect(november.pf_arrear).toBe(633.33);
    expect(november.extra_earnings.find((row) => row.label === "Arrears of Basic").amount).toBe(5277.78);
    expect(payslipUsesArrearLayout(november)).toBe(true);

    const december = applyPreviousLwpArrears(
      { lwp_days: 0, gross_wages: 28499, total_ded: 7016, net_salary: 21483, extra_earnings: [] },
      { lwp_days: 0, total_days: 26, basic_full: 14250 }
    );
    expect(december.prev_adj_days).toBeUndefined();
    expect(payslipUsesArrearLayout(december)).toBe(false);
  });
});

describe("arrangeLwpDeductions", () => {
  it("places Arr. PF under Employee PF and skips empty deduction heads", () => {
    const rows = [
      { label: "Employee PF", amount: 1077 },
      { label: "ESIC", amount: 0 },
      { label: "Professional tax", amount: 200 },
      { label: "Loan", amount: 0 },
    ];
    const out = arrangeLwpDeductions(rows, { pf_arrear: 201 });
    expect(out.map((r) => [r.label, r.amount])).toEqual([
      ["Employee PF", 1077],
      ["Arr. PF", 201],
      ["Professional tax", 200],
    ]);
  });
});
