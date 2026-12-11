import { describe, it, expect } from "vitest";
import {
  MANUAL_LWP_ADJUSTMENTS_2026_11,
  MANUAL_LWP_SKIP_CODES_2026_11,
  applyManualLwpToSalaryLine,
  enrichManualLwpAdjustment,
  findManualLwpAdjustment,
  lwpDaysFromManualVsSystem,
  manualLwpAdjustmentsForMonth,
  planPaidLeaveToLwpConversions,
} from "../src/pages/adminOperations/salaryAdmin/salaryManualLwpAdjustments.js";

describe("manual LWP adjustments (Nov 2026 yellow box)", () => {
  it("computes LWP as system − manual", () => {
    expect(lwpDaysFromManualVsSystem(23, 25)).toBe(2);
    expect(lwpDaysFromManualVsSystem(23.5, 25)).toBe(1.5);
    expect(lwpDaysFromManualVsSystem(23.5, 24)).toBe(0.5);
    expect(lwpDaysFromManualVsSystem(25, 25)).toBe(0);
  });

  it("lists only Nov 2026 yellow-box staff and skips C-00007 / 8976", () => {
    expect(manualLwpAdjustmentsForMonth(2026, 10)).toEqual([]);
    const list = manualLwpAdjustmentsForMonth(2026, 11);
    expect(list).toHaveLength(MANUAL_LWP_ADJUSTMENTS_2026_11.length);
    expect(list.map((r) => r.employee_code)).toEqual(
      expect.arrayContaining(["2653", "8975", "98", "8363", "10537", "10444", "8680"])
    );
    expect(MANUAL_LWP_SKIP_CODES_2026_11).toEqual(
      expect.arrayContaining(["C-00007", "8976"])
    );
    expect(findManualLwpAdjustment(2026, 11, "C-00007")).toBeNull();
    expect(findManualLwpAdjustment(2026, 11, "8976")).toBeNull();
    expect(findManualLwpAdjustment(2026, 11, "2653")?.lwp_days).toBe(2);
    expect(findManualLwpAdjustment(2026, 11, "98")?.manual_days).toBe(23.5);
  });

  it("stamps present_days + lwp_days on a salary line", () => {
    const adj = enrichManualLwpAdjustment({
      employee_code: "2653",
      manual_days: 23,
      system_days: 25,
      remark: "test",
    });
    const next = applyManualLwpToSalaryLine(
      { present_days: 25, total_days: 25, computed_json: {}, source_snapshot_json: {} },
      adj
    );
    expect(next.present_days).toBe(23);
    expect(next.lwp_days).toBe(2);
    expect(next.paid_days).toBe(23);
    expect(next.computed_json.lwp_days).toBe(2);
  });

  it("plans newest paid-leave days for LWP conversion", () => {
    const marks = {
      5: "P",
      10: "PL",
      12: "CL",
      20: "SL",
      21: "P",
      28: "PL",
    };
    const planned = planPaidLeaveToLwpConversions(marks, 2);
    expect(planned).toEqual([
      { day: 28, fromMark: "PL", toMark: "LWP", credit: 1 },
      { day: 20, fromMark: "SL", toMark: "LWP", credit: 1 },
    ]);
    expect(planPaidLeaveToLwpConversions(marks, 0)).toEqual([]);
    // 0.5 LWP must not consume a full paid-leave day.
    expect(planPaidLeaveToLwpConversions(marks, 0.5)).toEqual([]);
    expect(
      planPaidLeaveToLwpConversions({ ...marks, 27: "P/PL" }, 0.5)
    ).toEqual([{ day: 27, fromMark: "P/PL", toMark: "LWP", credit: 0.5 }]);
  });
});
