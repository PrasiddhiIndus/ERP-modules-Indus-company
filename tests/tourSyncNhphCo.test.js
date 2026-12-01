import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase.js", () => ({ supabase: {} }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    throw new Error("Real Supabase client blocked in tests");
  },
}));

const {
  canTourSyncApplyToExisting,
  REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
  REGISTER_MARK_SOURCE_AUTO_WO,
  REGISTER_MARK_NHPH,
} = await import("../src/lib/attendanceDaily.js");

describe("canTourSyncApplyToExisting — NH/PH tour link", () => {
  it("allows linking an approved tour onto a clean auto_holiday NH/PH cell", () => {
    expect(
      canTourSyncApplyToExisting({
        mark: REGISTER_MARK_NHPH,
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
        mark_remark: null,
        tour_request_id: null,
      })
    ).toBe(true);
  });

  it("allows NH/PH with empty mark_source (legacy holiday cell)", () => {
    expect(
      canTourSyncApplyToExisting({
        mark: "NH/PH",
        mark_source: "",
        mark_remark: null,
        tour_request_id: null,
      })
    ).toBe(true);
  });

  it("blocks NH/PH that already has a remark (already linked / commented)", () => {
    expect(
      canTourSyncApplyToExisting({
        mark: "NH/PH",
        mark_source: REGISTER_MARK_SOURCE_AUTO_HOLIDAY,
        mark_remark: "Pakhajan — Site work",
        tour_request_id: null,
      })
    ).toBe(false);
  });

  it("blocks manual NH/PH", () => {
    expect(
      canTourSyncApplyToExisting({
        mark: "NH/PH",
        mark_source: "manual",
        mark_remark: null,
        tour_request_id: null,
      })
    ).toBe(false);
  });

  it("still allows clean auto_wo and refuses remarked WO", () => {
    expect(
      canTourSyncApplyToExisting({
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
        mark_remark: null,
      })
    ).toBe(true);
    expect(
      canTourSyncApplyToExisting({
        mark: "WO",
        mark_source: REGISTER_MARK_SOURCE_AUTO_WO,
        mark_remark: "Site work",
      })
    ).toBe(false);
  });

  it("still refuses plain Present", () => {
    expect(canTourSyncApplyToExisting({ mark: "P", mark_source: "punch" })).toBe(false);
  });
});
