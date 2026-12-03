import { describe, expect, it } from "vitest";
import {
  CONFERENCE_ROOMS_APP_PATH,
  isPathAllowed,
  ROLES,
} from "../src/config/roles.js";
import {
  canManageConferenceRooms,
  canUseConferenceRooms,
} from "../src/pages/adminOperations/conferenceRooms/conferenceRoomsPermissions.js";

describe("conference rooms access", () => {
  const emptyMods = new Set(["settings"]);
  const emptySubs = new Set();

  it("lets any signed-in path check open dashboard, book, and my bookings", () => {
    const exec = { role: ROLES.EXECUTIVE };
    expect(isPathAllowed(`${CONFERENCE_ROOMS_APP_PATH}/dashboard`, emptyMods, emptySubs, exec)).toBe(
      true
    );
    expect(isPathAllowed(`${CONFERENCE_ROOMS_APP_PATH}/book`, emptyMods, emptySubs, exec)).toBe(true);
    expect(
      isPathAllowed(`${CONFERENCE_ROOMS_APP_PATH}/my-bookings`, emptyMods, emptySubs, exec)
    ).toBe(true);
  });

  it("restricts Rooms & admin path to Super Admin tiers", () => {
    const adminPath = `${CONFERENCE_ROOMS_APP_PATH}/admin`;
    expect(
      isPathAllowed(adminPath, emptyMods, emptySubs, { role: ROLES.EXECUTIVE })
    ).toBe(false);
    expect(isPathAllowed(adminPath, emptyMods, emptySubs, { role: ROLES.ADMIN })).toBe(false);
    expect(
      isPathAllowed(adminPath, emptyMods, emptySubs, { role: ROLES.SUPER_ADMIN })
    ).toBe(true);
    expect(
      isPathAllowed(adminPath, emptyMods, emptySubs, { role: ROLES.SUPER_ADMIN_PRO })
    ).toBe(true);
  });

  it("canUse is open to active users; canManage is Super Admin only", () => {
    expect(canUseConferenceRooms({ role: ROLES.EXECUTIVE, is_active: true })).toBe(true);
    expect(canUseConferenceRooms({ role: ROLES.ADMIN, is_active: true })).toBe(true);
    expect(canUseConferenceRooms({ role: ROLES.EXECUTIVE, is_active: false })).toBe(false);

    expect(canManageConferenceRooms({ role: ROLES.EXECUTIVE, is_active: true })).toBe(false);
    expect(
      canManageConferenceRooms({
        role: ROLES.ADMIN,
        is_active: true,
        allowed_sub_modules: ["conferenceRooms.admin"],
      })
    ).toBe(false);
    expect(canManageConferenceRooms({ role: ROLES.SUPER_ADMIN, is_active: true })).toBe(true);
    expect(canManageConferenceRooms({ role: ROLES.SUPER_ADMIN_PRO, is_active: true })).toBe(true);
  });
});
