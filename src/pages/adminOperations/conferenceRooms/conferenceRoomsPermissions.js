/**
 * Conference Rooms permissions (mirrors SQL helpers in
 * supabase/migrations/20261202150000_conference_rooms_open_access.sql).
 */
import { normalizeAppRole, ROLES } from "../../../config/roles";

function isActive(profile) {
  return Boolean(profile) && profile.is_active !== false;
}

function isSuperAdmin(profile) {
  const role = normalizeAppRole(profile?.role);
  return role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO;
}

/** Rooms & admin (room CRUD + all bookings) — Super Admin only. */
export function canManageConferenceRooms(profile) {
  if (!isActive(profile)) return false;
  return isSuperAdmin(profile);
}

/** Dashboard, Book a room, My bookings — every active signed-in user. */
export function canUseConferenceRooms(profile, _accessibleModules = null) {
  return isActive(profile);
}
