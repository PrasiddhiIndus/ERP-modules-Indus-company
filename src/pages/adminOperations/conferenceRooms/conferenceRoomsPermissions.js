/**
 * Conference Rooms permissions (mirrors SQL helpers in
 * supabase/migrations/20261202110000_conference_rooms_booking.sql).
 */
import {
  CONFERENCE_ROOMS_ADMIN_KEY,
  CONFERENCE_ROOMS_MODULE_KEY,
  getEffectiveAllowedSubModules,
  isConferenceRoomsKey,
  normalizeAppRole,
  ROLES,
} from "../../../config/roles";

function isActive(profile) {
  return Boolean(profile) && profile.is_active !== false;
}

function isSuperAdmin(profile) {
  const role = normalizeAppRole(profile?.role);
  return role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO;
}

function grantedSubs(profile) {
  return getEffectiveAllowedSubModules(profile).map((k) => String(k));
}

/** Room CRUD + all-bookings admin. */
export function canManageConferenceRooms(profile) {
  if (!isActive(profile)) return false;
  if (isSuperAdmin(profile)) return true;
  return grantedSubs(profile).includes(CONFERENCE_ROOMS_ADMIN_KEY);
}

/** Open module, book rooms, view calendars / own bookings. */
export function canUseConferenceRooms(profile, accessibleModules = null) {
  if (!isActive(profile)) return false;
  if (isSuperAdmin(profile)) return true;
  if (canManageConferenceRooms(profile)) return true;
  if (accessibleModules?.has?.(CONFERENCE_ROOMS_MODULE_KEY)) return true;
  const mods = profile?.allowed_modules || [];
  if (Array.isArray(mods) && mods.map(String).includes(CONFERENCE_ROOMS_MODULE_KEY)) return true;
  return grantedSubs(profile).some(isConferenceRoomsKey);
}
