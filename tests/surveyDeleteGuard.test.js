import { describe, expect, it } from "vitest";
import { canPermanentlyDeleteSurvey } from "../src/lib/adminSurveysApi.js";

describe("canPermanentlyDeleteSurvey", () => {
  it("allows only empty drafts", () => {
    expect(
      canPermanentlyDeleteSurvey({
        status: "draft",
        summary: { assigned: 0, completed: 0 },
      })
    ).toBe(true);
  });

  it("blocks published, archived, or surveys with audience/responses", () => {
    expect(
      canPermanentlyDeleteSurvey({
        status: "published",
        summary: { assigned: 0, completed: 0 },
      })
    ).toBe(false);
    expect(
      canPermanentlyDeleteSurvey({
        status: "archived",
        summary: { assigned: 0, completed: 0 },
      })
    ).toBe(false);
    expect(
      canPermanentlyDeleteSurvey({
        status: "draft",
        summary: { assigned: 3, completed: 0 },
      })
    ).toBe(false);
    expect(
      canPermanentlyDeleteSurvey({
        status: "draft",
        summary: { assigned: 0, completed: 2 },
      })
    ).toBe(false);
  });
});
