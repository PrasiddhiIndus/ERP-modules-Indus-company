import {
  BOOKING_STATUS,
  DAY_END_MIN,
  DAY_START_MIN,
  LIFECYCLE,
  ROOM_STATUS,
} from "./conferenceRoomsConstants";

export function pad2(n) {
  return String(n).padStart(2, "0");
}

export function todayStr(d = new Date()) {
  // Asia/Kolkata calendar day for business rules
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
}

export function nowMinutes(d = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
    const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
    return h * 60 + m;
  } catch {
    return d.getHours() * 60 + d.getMinutes();
  }
}

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function toMinutes(hhmm) {
  const [h, m] = String(hhmm || "00:00").split(":").map(Number);
  return h * 60 + (m || 0);
}

export function fromMinutes(mins) {
  const m = Math.max(0, Math.round(mins));
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

export function formatDayLabel(dateStr) {
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && aEnd > bStart;
}

export function pctAlongDay(mins) {
  return Math.max(
    0,
    Math.min(100, ((mins - DAY_START_MIN) / (DAY_END_MIN - DAY_START_MIN)) * 100)
  );
}

export function timeOptions(selected) {
  const opts = [];
  for (let m = DAY_START_MIN; m <= DAY_END_MIN; m += 15) {
    const v = fromMinutes(m);
    opts.push({ value: v, selected: v === selected });
  }
  return opts;
}

export function weekStartMonday(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  const offset = (d.getDay() + 6) % 7;
  return addDays(dateStr, -offset);
}

export function bookingLifecycle(booking, today, nowMins) {
  if (booking.status === BOOKING_STATUS.CANCELLED || booking.st === BOOKING_STATUS.CANCELLED) {
    return LIFECYCLE.CANCELLED;
  }
  const date = booking.booking_date || booking.date;
  const end = booking.end_time || booking.end;
  if (date < today || (date === today && toMinutes(end) <= nowMins)) {
    return LIFECYCLE.COMPLETED;
  }
  return LIFECYCLE.UPCOMING;
}

export function isOngoing(booking, today, nowMins) {
  const status = booking.status || booking.st;
  const date = booking.booking_date || booking.date;
  const start = booking.start_time || booking.start;
  const end = booking.end_time || booking.end;
  return (
    status === BOOKING_STATUS.OK &&
    date === today &&
    toMinutes(start) <= nowMins &&
    toMinutes(end) > nowMins
  );
}

export function isMine(booking, userId) {
  if (!userId) return false;
  if (booking.organiser_id === userId || booking.org === userId) return true;
  const ps = booking.participants || [];
  if (ps.some((p) => (p.profile_id || p) === userId)) return true;
  if (Array.isArray(booking.ps) && booking.ps.includes(userId)) return true;
  return false;
}

export function canEditBooking(booking, userId, isAdmin, today, nowMins) {
  return (
    bookingLifecycle(booking, today, nowMins) === LIFECYCLE.UPCOMING &&
    (booking.organiser_id === userId || isAdmin)
  );
}

export function canExtendBooking(booking, userId, isAdmin, today, nowMins) {
  return isOngoing(booking, today, nowMins) && (booking.organiser_id === userId || isAdmin);
}

export function findClash(roomId, date, start, end, bookings, excludeId = null) {
  const a = toMinutes(start);
  const b = toMinutes(end);
  const k = (bookings || []).find((x) => {
    const status = x.status || x.st;
    const xRoom = x.room_id ?? x.room;
    const xDate = x.booking_date || x.date;
    const xStart = x.start_time || x.start;
    const xEnd = x.end_time || x.end;
    return (
      x.id !== excludeId &&
      status === BOOKING_STATUS.OK &&
      xRoom === roomId &&
      xDate === date &&
      overlaps(a, b, toMinutes(xStart), toMinutes(xEnd))
    );
  });
  if (!k) return null;
  const ks = k.start_time || k.start;
  const ke = k.end_time || k.end;
  return `Booked ${ks}–${ke} · ${k.title}`;
}

export function roomLiveStatus(room, bookings, today, nowMins) {
  if (room.status === ROOM_STATUS.INACTIVE) return { label: "Deactivated", tone: "neutral" };
  const occupied = (bookings || []).find((x) => {
    const status = x.status || x.st;
    return (
      status === BOOKING_STATUS.OK &&
      (x.room_id ?? x.room) === room.id &&
      (x.booking_date || x.date) === today &&
      toMinutes(x.start_time || x.start) <= nowMins &&
      toMinutes(x.end_time || x.end) > nowMins
    );
  });
  if (occupied) {
    return occupied.extension_minutes || occupied.ext
      ? { label: "Extended", tone: "info" }
      : { label: "Occupied", tone: "warning" };
  }
  const upcoming = (bookings || []).find((x) => {
    const status = x.status || x.st;
    const start = toMinutes(x.start_time || x.start);
    return (
      status === BOOKING_STATUS.OK &&
      (x.room_id ?? x.room) === room.id &&
      (x.booking_date || x.date) === today &&
      start > nowMins &&
      start - nowMins <= 60
    );
  });
  if (upcoming) {
    return { label: `Upcoming ${upcoming.start_time || upcoming.start}`, tone: "neutral" };
  }
  return { label: "Available", tone: "info" };
}

export function isRoomBusyNow(roomId, bookings, today, nowMins) {
  return (bookings || []).some((x) => {
    const status = x.status || x.st;
    return (
      status === BOOKING_STATUS.OK &&
      (x.room_id ?? x.room) === roomId &&
      (x.booking_date || x.date) === today &&
      toMinutes(x.start_time || x.start) <= nowMins &&
      toMinutes(x.end_time || x.end) > nowMins
    );
  });
}

export function blankBookingForm(today) {
  return {
    title: "",
    purpose: "",
    date: today,
    start: "11:00",
    end: "12:00",
    room: null,
    mayExtend: false,
  };
}

export function roomName(rooms, roomId) {
  const r = (rooms || []).find((x) => x.id === roomId);
  return r ? r.name : "—";
}

export function normalizeBooking(row) {
  if (!row) return null;
  return {
    ...row,
    date: row.booking_date || row.date,
    start: row.start_time || row.start,
    end: row.end_time || row.end,
    room: row.room_id ?? row.room,
    st: row.status || row.st,
    ext: row.extension_minutes || row.ext || 0,
    origEnd: row.original_end_time || row.origEnd || null,
    pend: row.pending_extension_id || row.pend || null,
    org: row.organiser_id,
    ps: (row.participants || []).map((p) => p.profile_id || p),
  };
}
