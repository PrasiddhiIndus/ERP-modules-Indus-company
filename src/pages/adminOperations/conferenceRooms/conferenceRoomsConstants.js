/**
 * Conference Rooms module constants (Phase 1 UI · Internal Utilities).
 * Path / permission keys live in roles.js — re-exported here for page imports.
 */
export {
  CONFERENCE_ROOMS_MODULE_KEY,
  CONFERENCE_ROOMS_SUBMODULE_KEY,
  CONFERENCE_ROOMS_APP_PATH,
} from "../../../config/roles";

/** Business day window for calendars and booking slots (minutes from midnight). */
export const DAY_START_MIN = 8 * 60;
export const DAY_END_MIN = 19 * 60;
/** Hard stop for meeting extensions. */
export const EXTEND_HARD_STOP_MIN = 20 * 60;

export const BOOKING_STATUS = {
  OK: "ok",
  CANCELLED: "cancelled",
};

export const ROOM_STATUS = {
  ACTIVE: "active",
  INACTIVE: "inactive",
};

export const LIFECYCLE = {
  UPCOMING: "upcoming",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};
