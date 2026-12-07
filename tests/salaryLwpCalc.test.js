import { describe, expect, it } from "vitest";
import {
  PRORATION_BASIS_CALENDAR_DAYS,
  PRORATION_BASIS_WORKING_DAYS,
  SETTLE_VIA_ARREAR_LINES,
  SETTLE_VIA_LUMP,
  buildArrearsFromLedgerAndLine,
  calendarDaysInYm,
  computeArrearLines,
  computeCalendarLwpProration,
  computeExpectedArrearAmount,
  computeGoLiveMonthProration,
  computePaidDays,
  deriveLegacyLwpDaysFromLine,
  extractFullComponentRates,
  isPartialServiceMonth,
  normalizeMonthKey,
  prorateComponent,
  remainingRegularisableDays,
  resolveArrearDivisor,
  resolveGoLiveProrationBasis,
  shouldExpandAsArrearLines,
  unpaidPaidFeedsLumpCredit,
  validateRegularisationRequest,
  verifyLegacyProrationSelfCheck,
} from "../src/lib/salaryLwpCalc.js";

/** Spec fixture rates */
const RATES = {
  Basic: 25667,
  HRA: 18000,
  Uniform: 1500,
  Telephone: 1000,
};

/** Oct 2026 slip (LWP 0) — earned === full when no LWP */
const OCT_2026_RATES = {
  Basic: 37809,
  HRA: 15124,
  "Special Allowance": 22685,
};

describe("salaryLwpCalc — calendar month helpers", () => {
  it("counts calendar days and normalizes YYYY-MM", () => {
    expect(calendarDaysInYm(2026, 7)).toBe(31);
    expect(calendarDaysInYm(2026, 8)).toBe(31);
    expect(calendarDaysInYm(2026, 10)).toBe(31);
    expect(calendarDaysInYm("2026-02")).toBe(28);
    expect(normalizeMonthKey("2026-10-15")).toBe("2026-10");
    expect(normalizeMonthKey("bad")).toBe("");
  });
});

describe("salaryLwpCalc — current month proration (Option A)", () => {
  it("1) July 31d, LWP 1.5 → Basic 24425, HRA 17129, Uniform 1427, Telephone 952", () => {
    const r = computeCalendarLwpProration({
      rates: RATES,
      monthDays: 31,
      lwpDays: 1.5,
    });
    expect(r.paidDays).toBe(29.5);
    expect(r.earned.Basic).toBe(24425);
    expect(r.earned.HRA).toBe(17129);
    expect(r.earned.Uniform).toBe(1427);
    expect(r.earned.Telephone).toBe(952);
  });

  it("2a) August 31d, LWP 5 → Basic 21527", () => {
    const r = computeCalendarLwpProration({
      rates: RATES,
      monthDays: 31,
      lwpDays: 5,
    });
    expect(r.paidDays).toBe(26);
    expect(r.earned.Basic).toBe(21527);
    expect(prorateComponent(18000, 26, 31)).toBe(15097);
  });

  it("3) LWP 0 → bit-identical to full monthly rates (Oct 2026 slip components)", () => {
    const r = computeCalendarLwpProration({
      rates: OCT_2026_RATES,
      monthDays: 31,
      lwpDays: 0,
    });
    expect(r.paidDays).toBe(31);
    expect(r.earned.Basic).toBe(37809);
    expect(r.earned.HRA).toBe(15124);
    expect(r.earned["Special Allowance"]).toBe(22685);
    // Identity path: paid === monthDays must not float-corrupt
    expect(prorateComponent(37809, 31, 31)).toBe(37809);
    expect(computePaidDays(31, 0)).toBe(31);
  });
});

describe("salaryLwpCalc — arrears of components", () => {
  it("2b) 1.5 July days regularised → Arrears of Basic 1242, HRA 871, Uniform 73, Telephone 48", () => {
    const { lines, total } = computeArrearLines({
      componentRates: RATES,
      arrearDays: 1.5,
      divisorDays: 31,
    });
    const byLabel = Object.fromEntries(lines.map((l) => [l.label, l.amount]));
    expect(byLabel["Arrears of Basic"]).toBe(1242);
    expect(byLabel["Arrears of HRA"]).toBe(871);
    expect(byLabel["Arrears of Uniform"]).toBe(73);
    expect(byLabel["Arrears of Telephone"]).toBe(48);
    expect(total).toBe(1242 + 871 + 73 + 48);
    expect(computeExpectedArrearAmount({ componentRates: RATES, arrearDays: 1.5, divisorDays: 31 })).toBe(
      total
    );
  });

  it("uses original month divisor from working_days basis when that was how the month was paid", () => {
    const { divisorDays, basis } = resolveArrearDivisor({
      prorationBasis: PRORATION_BASIS_WORKING_DAYS,
      originalMonthKey: "2026-10",
      workingDays: 26,
    });
    expect(basis).toBe(PRORATION_BASIS_WORKING_DAYS);
    expect(divisorDays).toBe(26);
    // Same 1.5 days against a 26-day working divisor differs from calendar 31
    expect(prorateComponent(25667, 1.5, 26)).toBe(1481);
    expect(prorateComponent(25667, 1.5, 31)).toBe(1242);
  });

  it("calendar_days arrears use calendar divisor of original_month", () => {
    const { divisorDays, basis } = resolveArrearDivisor({
      prorationBasis: PRORATION_BASIS_CALENDAR_DAYS,
      originalMonthKey: "2026-07",
    });
    expect(basis).toBe(PRORATION_BASIS_CALENDAR_DAYS);
    expect(divisorDays).toBe(31);
  });
});

describe("salaryLwpCalc — regularisation guards", () => {
  const julyLineCalendar = {
    proration_basis: PRORATION_BASIS_CALENDAR_DAYS,
    lwp_days: 1.5,
    present_days: 29.5,
    month_days: 31,
    total_days: 31,
    basic_full: 25667,
    hra_full: 18000,
  };

  it("4) same regularisation applied twice → rejected", () => {
    const once = validateRegularisationRequest({
      days: 1.5,
      line: julyLineCalendar,
      alreadyRegularisedDays: 0,
    });
    expect(once.ok).toBe(true);

    const twice = validateRegularisationRequest({
      days: 1.5,
      line: julyLineCalendar,
      alreadyRegularisedDays: 1.5,
    });
    expect(twice.ok).toBe(false);
    expect(twice.error).toMatch(/only 0/i);

    const appliedFlag = validateRegularisationRequest({
      days: 1.5,
      line: julyLineCalendar,
      alreadyApplied: true,
    });
    expect(appliedFlag.ok).toBe(false);
    expect(appliedFlag.error).toMatch(/already been applied/i);
  });

  it("5) regularising more days than original LWP → rejected", () => {
    const res = validateRegularisationRequest({
      days: 2,
      line: julyLineCalendar,
      alreadyRegularisedDays: 0,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Cannot regularise 2/);
    expect(res.error).toMatch(/1\.5/);
  });

  it("pre-go-live: derives LWP shortfall from present/working when lwp_days unset", () => {
    const legacy = {
      proration_basis: PRORATION_BASIS_WORKING_DAYS,
      present_days: 24,
      total_days: 26,
    };
    expect(deriveLegacyLwpDaysFromLine(legacy)).toBe(2);
    const rem = remainingRegularisableDays({ line: legacy, alreadyRegularisedDays: 0.5 });
    expect(rem.ok).toBe(true);
    expect(rem.originalLwp).toBe(2);
    expect(rem.remaining).toBe(1.5);
  });

  it("pre-go-live: blocks when present/working cannot be derived", () => {
    const broken = { proration_basis: PRORATION_BASIS_WORKING_DAYS };
    expect(deriveLegacyLwpDaysFromLine(broken)).toBeNull();
    const res = validateRegularisationRequest({ days: 1, line: broken });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Cannot regularise LWP for this month/);
    expect(res.error).toMatch(/cannot be derived/i);
  });
});

describe("salaryLwpCalc — settle_via arrear_lines vs lump", () => {
  it("expands arrear_lines open rows; skips hold and lump", () => {
    expect(
      shouldExpandAsArrearLines({
        settle_via: SETTLE_VIA_ARREAR_LINES,
        status: "open",
        lwp_days: 1.5,
      })
    ).toBe(true);
    expect(
      shouldExpandAsArrearLines({
        settle_via: SETTLE_VIA_ARREAR_LINES,
        status: "hold",
        lwp_days: 1.5,
      })
    ).toBe(false);
    expect(
      shouldExpandAsArrearLines({
        settle_via: SETTLE_VIA_LUMP,
        status: "open",
        amount: 1000,
      })
    ).toBe(false);
  });

  it("generic Unpaid/Paid credit excludes arrear_lines rows", () => {
    expect(
      unpaidPaidFeedsLumpCredit({
        settle_via: SETTLE_VIA_ARREAR_LINES,
        status: "open",
        lwp_days: 1,
      })
    ).toBe(false);
    expect(
      unpaidPaidFeedsLumpCredit({
        settle_via: SETTLE_VIA_LUMP,
        status: "open",
        kind: "company_owes",
        monthly_amount: 500,
      })
    ).toBe(true);
  });

  it("buildArrearsFromLedgerAndLine uses original line full rates + calendar divisor", () => {
    const ledger = {
      settle_via: SETTLE_VIA_ARREAR_LINES,
      status: "open",
      lwp_days: 1.5,
      original_month: "2026-07",
      source_leave_request_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    };
    const originalLine = {
      proration_basis: PRORATION_BASIS_CALENDAR_DAYS,
      month_days: 31,
      basic_full: 25667,
      hra_full: 18000,
      computed_json: {
        extra_earnings: [
          { label: "Uniform", full: 1500 },
          { label: "Telephone", full: 1000 },
        ],
      },
    };
    const built = buildArrearsFromLedgerAndLine({ ledgerRow: ledger, originalLine });
    expect(built.ok).toBe(true);
    expect(built.divisorDays).toBe(31);
    const byLabel = Object.fromEntries(built.lines.map((l) => [l.label, l.amount]));
    expect(byLabel["Arrears of Basic"]).toBe(1242);
    expect(byLabel["Arrears of HRA"]).toBe(871);
    expect(byLabel["Arrears of Uniform"]).toBe(73);
    expect(byLabel["Arrears of Telephone"]).toBe(48);
  });
});

describe("salaryLwpCalc — extractFullComponentRates", () => {
  it("prefers *_full over earned", () => {
    const rates = extractFullComponentRates({
      basic_full: 25667,
      basic_earned: 24425,
      hra_full: 18000,
      hra_earned: 17129,
    });
    expect(rates.Basic).toBe(25667);
    expect(rates.HRA).toBe(18000);
  });
});

describe("salaryLwpCalc — multi-month arrears (own rates + divisor)", () => {
  it("30-day and 31-day originals in one run use each month's rates and divisor after a revision", () => {
    const aprilRates = { Basic: 30000, HRA: 12000 }; // 30-day month
    const mayRates = { Basic: 33000, HRA: 13200 }; // revision mid-year; 31-day month

    const april = computeArrearLines({
      componentRates: aprilRates,
      arrearDays: 1,
      divisorDays: resolveArrearDivisor({
        prorationBasis: PRORATION_BASIS_CALENDAR_DAYS,
        originalMonthKey: "2026-04",
      }).divisorDays,
    });
    const may = computeArrearLines({
      componentRates: mayRates,
      arrearDays: 1,
      divisorDays: resolveArrearDivisor({
        prorationBasis: PRORATION_BASIS_CALENDAR_DAYS,
        originalMonthKey: "2026-05",
      }).divisorDays,
    });

    expect(april.divisorDays ?? resolveArrearDivisor({
      prorationBasis: PRORATION_BASIS_CALENDAR_DAYS,
      originalMonthKey: "2026-04",
    }).divisorDays).toBe(30);
    expect(calendarDaysInYm("2026-04")).toBe(30);
    expect(calendarDaysInYm("2026-05")).toBe(31);

    const aprilBy = Object.fromEntries(april.lines.map((l) => [l.label, l.amount]));
    const mayBy = Object.fromEntries(may.lines.map((l) => [l.label, l.amount]));
    expect(aprilBy["Arrears of Basic"]).toBe(prorateComponent(30000, 1, 30));
    expect(mayBy["Arrears of Basic"]).toBe(prorateComponent(33000, 1, 31));
    expect(aprilBy["Arrears of Basic"]).not.toBe(mayBy["Arrears of Basic"]);

    // Same payload shape Salary Processing would emit when settling both in one pay month
    const juneLedgerApril = {
      settle_via: SETTLE_VIA_ARREAR_LINES,
      status: "open",
      lwp_days: 1,
      original_month: "2026-04",
    };
    const juneLedgerMay = {
      settle_via: SETTLE_VIA_ARREAR_LINES,
      status: "open",
      lwp_days: 1,
      original_month: "2026-05",
    };
    const builtApr = buildArrearsFromLedgerAndLine({
      ledgerRow: juneLedgerApril,
      originalLine: {
        proration_basis: PRORATION_BASIS_CALENDAR_DAYS,
        month_days: 30,
        basic_full: 30000,
        hra_full: 12000,
      },
    });
    const builtMay = buildArrearsFromLedgerAndLine({
      ledgerRow: juneLedgerMay,
      originalLine: {
        proration_basis: PRORATION_BASIS_CALENDAR_DAYS,
        month_days: 31,
        basic_full: 33000,
        hra_full: 13200,
      },
    });
    expect(builtApr.ok && builtMay.ok).toBe(true);
    expect(builtApr.divisorDays).toBe(30);
    expect(builtMay.divisorDays).toBe(31);
    expect(builtApr.lines.find((l) => l.component === "Basic").amount).toBe(
      prorateComponent(30000, 1, 30)
    );
    expect(builtMay.lines.find((l) => l.component === "Basic").amount).toBe(
      prorateComponent(33000, 1, 31)
    );
  });
});

describe("salaryLwpCalc — partial regularisation cumulative cap", () => {
  const line = {
    proration_basis: PRORATION_BASIS_CALENDAR_DAYS,
    lwp_days: 1.5,
    present_days: 29.5,
    month_days: 31,
    total_days: 31,
  };

  it("1.0 of 1.5 now, 0.5 later → second allowed; a third rejected", () => {
    const first = validateRegularisationRequest({
      days: 1.0,
      line,
      alreadyRegularisedDays: 0,
    });
    expect(first.ok).toBe(true);

    const second = validateRegularisationRequest({
      days: 0.5,
      line,
      alreadyRegularisedDays: 1.0,
    });
    expect(second.ok).toBe(true);

    const third = validateRegularisationRequest({
      days: 0.5,
      line,
      alreadyRegularisedDays: 1.5,
    });
    expect(third.ok).toBe(false);
    expect(third.error).toMatch(/only 0/i);
  });

  it("half-day only (LWP 0.5) → one 0.5 allowed, another rejected", () => {
    const half = {
      proration_basis: PRORATION_BASIS_CALENDAR_DAYS,
      lwp_days: 0.5,
      month_days: 31,
      total_days: 31,
    };
    expect(validateRegularisationRequest({ days: 0.5, line: half }).ok).toBe(true);
    expect(
      validateRegularisationRequest({
        days: 0.5,
        line: half,
        alreadyRegularisedDays: 0.5,
      }).ok
    ).toBe(false);
    const earned = computeCalendarLwpProration({
      rates: { Basic: 31000 },
      monthDays: 31,
      lwpDays: 0.5,
    });
    expect(earned.paidDays).toBe(30.5);
    expect(earned.earned.Basic).toBe(prorateComponent(31000, 30.5, 31));
  });
});

describe("salaryLwpCalc — joiner / exit months", () => {
  it("detects partial service month and keeps working_days path", () => {
    expect(isPartialServiceMonth("2026-07", "2026-07-15", null)).toBe(true);
    expect(isPartialServiceMonth("2026-07", "2026-01-01", "2026-07-20")).toBe(true);
    expect(isPartialServiceMonth("2026-08", "2026-07-15", null)).toBe(false);
    expect(resolveGoLiveProrationBasis("2026-07", "2026-07-15")).toBe(
      PRORATION_BASIS_WORKING_DAYS
    );
    expect(resolveGoLiveProrationBasis("2026-08", "2026-07-15")).toBe(
      PRORATION_BASIS_CALENDAR_DAYS
    );
  });

  it("joiner month with LWP → Option A blocked; legacy derive blocked without stored lwp_days (no double cut)", () => {
    const goLive = computeGoLiveMonthProration({
      rates: RATES,
      monthKey: "2026-07",
      calendarDays: 31,
      lwpDays: 2,
      dateOfJoining: "2026-07-10",
    });
    expect(goLive.ok).toBe(false);
    expect(goLive.prorationBasis).toBe(PRORATION_BASIS_WORKING_DAYS);

    // Joining mid-month: present shortfall includes pre-DOJ days — not pure LWP.
    const joinerLegacy = {
      month_key: "2026-07",
      date_of_joining: "2026-07-10",
      proration_basis: PRORATION_BASIS_WORKING_DAYS,
      present_days: 16, // e.g. active days only
      total_days: 27,
    };
    expect(deriveLegacyLwpDaysFromLine(joinerLegacy)).toBeNull();
    const rem = remainingRegularisableDays({
      line: joinerLegacy,
      monthKey: "2026-07",
      dateOfJoining: "2026-07-10",
    });
    expect(rem.ok).toBe(false);
    expect(rem.error).toMatch(/joiner\/exit/i);

    // With explicit stored LWP for active days only, regularisation is allowed (no inactive double-up).
    const withStored = { ...joinerLegacy, lwp_days: 2 };
    expect(deriveLegacyLwpDaysFromLine(withStored, { allowStoredZero: true })).toBe(2);
    expect(
      validateRegularisationRequest({
        days: 2,
        line: withStored,
        monthKey: "2026-07",
        dateOfJoining: "2026-07-10",
      }).ok
    ).toBe(true);
  });
});

describe("salaryLwpCalc — legacy self-check", () => {
  it("passes when stored earned matches rate × (working − derived_lwp) / working", () => {
    const working = 26;
    const derivedLwp = 2;
    const paid = 24;
    const rates = { Basic: 26000, HRA: 13000 };
    const earned = {
      Basic: prorateComponent(26000, paid, working),
      HRA: prorateComponent(13000, paid, working),
    };
    const check = verifyLegacyProrationSelfCheck({
      componentRates: rates,
      earnedAmounts: earned,
      workingDays: working,
      derivedLwpDays: derivedLwp,
    });
    expect(check.ok).toBe(true);

    const line = {
      proration_basis: PRORATION_BASIS_WORKING_DAYS,
      present_days: paid,
      total_days: working,
      basic_full: 26000,
      basic_earned: earned.Basic,
      hra_full: 13000,
      hra_earned: earned.HRA,
    };
    expect(deriveLegacyLwpDaysFromLine(line)).toBe(2);
  });

  it("blocks when any component is off by more than ₹1", () => {
    const working = 26;
    const paid = 24;
    const rates = { Basic: 26000 };
    const badEarned = { Basic: prorateComponent(26000, paid, working) + 50 }; // deliberately wrong
    const check = verifyLegacyProrationSelfCheck({
      componentRates: rates,
      earnedAmounts: badEarned,
      workingDays: working,
      derivedLwpDays: 2,
    });
    expect(check.ok).toBe(false);
    expect(check.error).toMatch(/self-check failed/i);

    const line = {
      month_key: "2026-06",
      proration_basis: PRORATION_BASIS_WORKING_DAYS,
      present_days: paid,
      total_days: working,
      basic_full: 26000,
      basic_earned: badEarned.Basic,
      date_of_joining: "2020-01-01",
    };
    expect(deriveLegacyLwpDaysFromLine(line)).toBeNull();
    const rem = remainingRegularisableDays({ line, monthKey: "2026-06" });
    expect(rem.ok).toBe(false);
    expect(rem.error).toMatch(/self-check failed/i);
    expect(
      validateRegularisationRequest({ days: 1, line, monthKey: "2026-06" }).ok
    ).toBe(false);
  });
});
