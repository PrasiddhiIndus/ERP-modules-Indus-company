/**
 * Conference Rooms Supabase API (RPCs + thin helpers).
 */
import { supabase } from "../../../lib/supabase";
import { addDays, todayStr } from "./conferenceRoomsUtils";

function throwIf(error, fallback = "Something went wrong") {
  if (!error) return;
  const msg = String(error.message || error.details || fallback);
  const err = new Error(msg);
  err.code = error.code;
  err.cause = error;
  throw err;
}

function asArray(data) {
  if (Array.isArray(data)) return data;
  if (data == null) return [];
  return data;
}

export function conferenceRoomsErrorMessage(err) {
  const msg = String(err?.message || err || "");
  if (/permission|access|not authenticated/i.test(msg)) {
    return "You do not have access to Conference Rooms. Ask an administrator to grant it in User Management.";
  }
  if (/schema cache|could not find.*function|PGRST202/i.test(msg)) {
    return "Conference Rooms database is not deployed yet. Apply the latest migration and try again.";
  }
  return msg || "Request failed. Try again.";
}

export async function getMyIdentity() {
  const { data, error } = await supabase.rpc("cr_get_my_identity");
  throwIf(error);
  return data;
}

export async function listRooms() {
  const { data, error } = await supabase.rpc("cr_list_rooms");
  throwIf(error);
  return asArray(data);
}

export async function upsertRoom(payload) {
  const { data, error } = await supabase.rpc("cr_upsert_room", {
    p_id: payload.id || null,
    p_name: payload.name,
    p_capacity: Number(payload.capacity),
    p_location: payload.location || "",
    p_facilities: payload.facilities || [],
    p_status: payload.status || "active",
  });
  throwIf(error);
  return data;
}

export async function setRoomStatus(id, status) {
  const { data, error } = await supabase.rpc("cr_set_room_status", {
    p_id: id,
    p_status: status,
  });
  throwIf(error);
  return data;
}

export async function deleteRoom(id) {
  const { data, error } = await supabase.rpc("cr_delete_room", {
    p_id: id,
  });
  throwIf(error);
  return data;
}

export async function listBookableEmployees() {
  const { data, error } = await supabase.rpc("cr_list_bookable_employees");
  throwIf(error);
  return asArray(data);
}

export async function listBookingsInRange(fromDate, toDate) {
  const { data, error } = await supabase.rpc("cr_list_bookings", {
    p_from: fromDate,
    p_to: toDate,
  });
  throwIf(error);
  return asArray(data);
}

/** Default calendar window: 7 days back, 21 days forward. */
export async function listCalendarBookings(anchor = todayStr()) {
  return listBookingsInRange(addDays(anchor, -7), addDays(anchor, 21));
}

export async function listMyBookings() {
  const { data, error } = await supabase.rpc("cr_list_my_bookings");
  throwIf(error);
  return asArray(data);
}

export async function listAllBookings() {
  const { data, error } = await supabase.rpc("cr_list_all_bookings");
  throwIf(error);
  return asArray(data);
}

export async function createBooking({
  roomId,
  date,
  start,
  end,
  title,
  purpose,
  participantIds,
}) {
  const { data, error } = await supabase.rpc("cr_create_booking", {
    p_room_id: roomId,
    p_date: date,
    p_start: start,
    p_end: end,
    p_title: title,
    p_purpose: purpose || "",
    p_participant_ids: participantIds,
  });
  throwIf(error);
  return data;
}

export async function updateBooking({
  id,
  roomId,
  date,
  start,
  end,
  title,
  purpose,
  participantIds,
}) {
  const { data, error } = await supabase.rpc("cr_update_booking", {
    p_id: id,
    p_room_id: roomId,
    p_date: date,
    p_start: start,
    p_end: end,
    p_title: title,
    p_purpose: purpose || "",
    p_participant_ids: participantIds,
  });
  throwIf(error);
  return data;
}

export async function cancelBooking(id) {
  const { data, error } = await supabase.rpc("cr_cancel_booking", { p_id: id });
  throwIf(error);
  return data;
}

export async function extendBooking(id, mins) {
  const { data, error } = await supabase.rpc("cr_extend_booking", {
    p_id: id,
    p_mins: mins,
  });
  throwIf(error);
  return data;
}

export async function resolveExtension(requestId, action, { roomId = null, newStart = null } = {}) {
  const { data, error } = await supabase.rpc("cr_resolve_extension", {
    p_request_id: requestId,
    p_action: action,
    p_room_id: roomId,
    p_new_start: newStart,
  });
  throwIf(error);
  return data;
}

export async function listNotifications() {
  const { data, error } = await supabase.rpc("cr_list_notifications");
  throwIf(error);
  return asArray(data);
}

export async function countUnreadNotifications() {
  const { data, error } = await supabase.rpc("cr_count_unread_notifications");
  throwIf(error);
  return Number(data || 0);
}

export async function markNotificationsRead() {
  const { data, error } = await supabase.rpc("cr_mark_notifications_read");
  throwIf(error);
  return data;
}

export async function listFreeRoomsForSlot({ date, start, end, excludeBookingId, minCapacity }) {
  const { data, error } = await supabase.rpc("cr_list_free_rooms_for_slot", {
    p_date: date,
    p_start: start,
    p_end: end,
    p_exclude_booking_id: excludeBookingId || null,
    p_min_capacity: minCapacity || 1,
  });
  throwIf(error);
  return asArray(data);
}

/** Realtime refresh for calendar / notifications. Returns unsubscribe. */
export function subscribeConferenceRooms(onChange) {
  const channel = supabase
    .channel(`cr-live-${Date.now()}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "cr_bookings" },
      () => onChange?.("bookings")
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "cr_rooms" },
      () => onChange?.("rooms")
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "cr_notifications" },
      () => onChange?.("notifications")
    )
    .subscribe();

  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {
      /* ignore */
    }
  };
}
