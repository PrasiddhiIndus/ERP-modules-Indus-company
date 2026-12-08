import { describe, expect, it } from "vitest";
import {
  ROLES,
  canSeeSubModule,
  getAccessibleModules,
  getAccessibleSubModulePaths,
  isPathAllowed,
} from "../src/config/roles.js";
import { getItSupportModuleOptionsForUser } from "../src/pages/itSupport/itSupportModuleOptions.js";

const fleetUser = {
  role: ROLES.EXECUTIVE,
  team: null,
  email: "hr.ievpl@indusfire.com",
  allowed_modules: ["fleet"],
  allowed_sub_modules: ["commercialRm.po-at-glance"],
};

function raiseOptions(profile) {
  const mods = getAccessibleModules(profile);
  return getItSupportModuleOptionsForUser(
    profile,
    mods,
    { email: profile.email },
    getAccessibleSubModulePaths(profile),
    { probationReviews: false }
  );
}

describe("raise ticket modules follow stored access", () => {
  it("legacy fleet grant is Fleet Management only, plus the ticked R&M page", () => {
    const mods = getAccessibleModules(fleetUser);
    expect(mods.has("operations")).toBe(false);
    expect(canSeeSubModule(fleetUser, mods, "operations.fleet")).toBe(true);
    expect(canSeeSubModule(fleetUser, mods, "operations.manpower")).toBe(false);
    expect(
      isPathAllowed(
        "/app/fire-tender-vehicle-management",
        mods,
        getAccessibleSubModulePaths(fleetUser),
        fleetUser
      )
    ).toBe(true);

    const options = raiseOptions(fleetUser).map((m) => ({
      label: m.label,
      pages: (m.subModules || []).map((p) => p.label),
    }));

    expect(options).toEqual([
      { label: "General / not module-specific", pages: [] },
      { label: "R&M", pages: ["PO At Glance"] },
      { label: "Site Operations", pages: ["Fleet Management"] },
    ]);
  });
});
