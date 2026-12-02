import React, { useEffect, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { Modal, PrimaryButton } from "../../../../components/erpUi";
import {
  BOOKING_STATUS,
  DAY_END_MIN,
  EXTEND_HARD_STOP_MIN,
  ROOM_STATUS,
} from "../conferenceRoomsConstants";
import { useConferenceRooms } from "../ConferenceRoomsContext";
import {
  bookingLifecycle,
  formatDayLabel,
  fromMinutes,
  normalizeBooking,
  roomName,
  toMinutes,
} from "../conferenceRoomsUtils";
import {
  AlertBox,
  BookingMeta,
  BookingStatusChip,
  CrDangerButton,
  CrSecondaryButton,
} from "./CrShared";

function useBookingById(bookingId) {
  const { bookings, myBookings, allBookings } = useConferenceRooms();
  return useMemo(() => {
    if (!bookingId) return null;
    const raw =
      bookings.find((x) => x.id === bookingId) ||
      myBookings.find((x) => x.id === bookingId) ||
      allBookings.find((x) => x.id === bookingId);
    return raw || null;
  }, [bookingId, bookings, myBookings, allBookings]);
}

function formatNotifTime(createdAt) {
  if (!createdAt) return "";
  try {
    return new Date(createdAt).toLocaleString("en-IN", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function participantCount(booking) {
  if (!booking) return 1;
  const n = (booking.participants || []).length;
  return n + 1;
}

export function BookingDetailModal({ bookingId, open, onClose, onEdit, onCancelAsk, onExtend }) {
  const { bookings, rooms, helpers, today, nowMins } = useConferenceRooms();
  const b = useBookingById(bookingId);
  if (!open || !b) return null;
  const status = bookingLifecycle(b, today, nowMins);
  const ongoing = helpers.isOngoing(b);

  const nearby = bookings.find(
    (x) =>
      x.st === BOOKING_STATUS.OK &&
      x.id !== b.id &&
      x.room === b.room &&
      x.date === b.date &&
      toMinutes(x.start) >= toMinutes(b.end) &&
      toMinutes(x.start) - toMinutes(b.end) <= 60
  );

  return (
    <Modal
      open={open}
      title={b.title}
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {helpers.canExtend(b) ? (
            <CrSecondaryButton onClick={() => onExtend?.(b.id)}>Extend meeting</CrSecondaryButton>
          ) : null}
          {helpers.canEdit(b) ? (
            <>
              <CrDangerButton onClick={() => onCancelAsk?.(b.id)}>Cancel booking</CrDangerButton>
              <CrSecondaryButton onClick={() => onEdit?.(b.id)}>Edit</CrSecondaryButton>
            </>
          ) : null}
          <PrimaryButton className="h-8 px-2.5 text-xs" onClick={onClose}>
            Close
          </PrimaryButton>
        </div>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[13px] text-ink-secondary">{b.purpose || "No purpose added"}</p>
        <BookingStatusChip status={status} />
      </div>
      <BookingMeta booking={b} />
      {ongoing ? (
        <div className="space-y-2">
          {b.ext ? (
            <AlertBox tone="warning">
              Running beyond its original time: was {b.origEnd || "—"}, now {b.end}.
            </AlertBox>
          ) : null}
          {nearby ? (
            <AlertBox tone="warning">
              Next in this room: “{nearby.title}” at {nearby.start}, organiser{" "}
              {nearby.organiser_display_name || "—"}
              {nearby.organiser_department ? ` (${nearby.organiser_department})` : ""}. An
              extension past {nearby.start} needs that organiser&apos;s approval.
            </AlertBox>
          ) : null}
        </div>
      ) : null}
      <p className="mt-2 text-[12px] text-ink-muted">{roomName(rooms, b.room)}</p>
    </Modal>
  );
}

export function CancelBookingModal({ bookingId, open, onClose, onConfirm }) {
  const { rooms } = useConferenceRooms();
  const b = useBookingById(bookingId);
  if (!open || !b) return null;
  return (
    <Modal
      open={open}
      title={`Cancel “${b.title}”?`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <CrSecondaryButton onClick={onClose}>Keep booking</CrSecondaryButton>
          <CrDangerButton solid onClick={() => onConfirm?.(b.id)}>
            Cancel booking
          </CrDangerButton>
        </div>
      }
    >
      <p className="text-[13px] text-ink-secondary">
        {formatDayLabel(b.date)} · {b.start}–{b.end} · {roomName(rooms, b.room)}. The room is
        released and participants are notified.
      </p>
    </Modal>
  );
}

export function ExtendMeetingModal({ bookingId, open, onClose }) {
  const { bookings, rooms, helpers, confirmExtensionDirect, findClash } = useConferenceRooms();
  const [mins, setMins] = useState(30);
  const [custom, setCustom] = useState("");
  const [applying, setApplying] = useState(false);
  const b = useBookingById(bookingId);

  const dry = useMemo(() => {
    if (!b || !open) return null;
    const m = custom !== "" ? Number(custom) : mins;
    if (!helpers.canExtend(b)) {
      return {
        kind: "error",
        text: "Only the organiser or an admin can extend a meeting that is in progress.",
      };
    }
    if (b.pend) {
      return { kind: "error", text: "An extension request is already waiting for approval." };
    }
    if (!(m >= 5 && m <= 180 && m % 5 === 0)) {
      return {
        kind: "error",
        text: "Enter a custom duration from 5 to 180 minutes, in 5-minute steps.",
      };
    }
    if (toMinutes(b.end) + m > EXTEND_HARD_STOP_MIN) {
      return { kind: "error", text: `Extension would run past ${fromMinutes(EXTEND_HARD_STOP_MIN)}.` };
    }
    const newEnd = fromMinutes(toMinutes(b.end) + m);
    return { kind: "ready", mins: m, newEnd };
  }, [b, open, mins, custom, helpers]);

  const clashInfo = useMemo(() => {
    if (!dry || dry.kind !== "ready" || !b) return null;
    const clash = findClash(b.room, b.date, b.end, dry.newEnd, b.id);
    if (!clash) return { free: true };
    const nb = bookings
      .filter(
        (x) =>
          x.st === BOOKING_STATUS.OK &&
          x.id !== b.id &&
          x.room === b.room &&
          x.date === b.date &&
          toMinutes(x.start) >= toMinutes(b.end) &&
          toMinutes(x.start) < toMinutes(dry.newEnd)
      )
      .sort((a, c) => toMinutes(a.start) - toMinutes(c.start))[0];
    if (nb && clash.startsWith("Booked")) return { free: false, next: nb, clash };
    return { free: false, blocked: clash };
  }, [dry, b, findClash, bookings]);

  if (!open || !b) return null;

  const apply = async () => {
    if (!dry || dry.kind !== "ready") return;
    setApplying(true);
    try {
      const res = await confirmExtensionDirect(b.id, dry.mins);
      if (res?.ok || res?.conflict) onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Extend meeting"
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <div className="flex justify-end">
          <CrSecondaryButton onClick={onClose}>Close</CrSecondaryButton>
        </div>
      }
    >
      <p className="text-[13px] text-ink-secondary">
        {b.title} · {b.start}–{b.end} · {roomName(rooms, b.room)}
      </p>
      <div className="my-3.5 flex flex-wrap gap-2">
        {[15, 30, 45, 60].map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => {
              setMins(v);
              setCustom("");
            }}
            className={`rounded-full border px-3 py-1.5 text-[13px] font-medium ${
              custom === "" && mins === v
                ? "border-accent bg-accent text-white"
                : "border-border bg-surface text-ink hover:border-accent"
            }`}
          >
            +{v} min
          </button>
        ))}
      </div>
      <input
        type="number"
        min={5}
        max={180}
        step={5}
        placeholder="Custom minutes (5–180)"
        value={custom}
        onChange={(e) => setCustom(e.target.value)}
        className="h-10 max-w-[240px] rounded-control border border-border bg-surface px-3 text-sm text-ink"
      />
      <div className="mt-3 space-y-2">
        {dry?.kind === "error" ? <AlertBox tone="error">{dry.text}</AlertBox> : null}
        {dry?.kind === "ready" && clashInfo?.free ? (
          <>
            <AlertBox tone="success">
              {roomName(rooms, b.room)} is free until {dry.newEnd}. The extension can be applied now.
            </AlertBox>
            <p className="text-[13px] text-ink-muted">
              Ends {b.end} → {dry.newEnd} (+{dry.mins} min)
            </p>
            <div className="flex justify-end">
              <PrimaryButton className="h-8 px-2.5 text-xs" onClick={apply} disabled={applying}>
                {applying ? "Applying…" : "Confirm extension"}
              </PrimaryButton>
            </div>
          </>
        ) : null}
        {dry?.kind === "ready" && clashInfo && !clashInfo.free && clashInfo.next ? (
          <>
            <AlertBox tone="warning">
              <b>Conflict with the next meeting.</b> Extending to {dry.newEnd} overlaps a confirmed
              booking. That booking will not be changed automatically.
            </AlertBox>
            <div className="rounded-xl border border-border border-l-[3px] border-l-accent px-3.5 py-3">
              <b className="font-medium">{clashInfo.next.title}</b>
              <small className="mt-1 block text-ink-secondary">
                Organiser {clashInfo.next.organiser_display_name || "—"}
                {clashInfo.next.organiser_department
                  ? ` · ${clashInfo.next.organiser_department}`
                  : ""}
                <br />
                Starts {clashInfo.next.start} in {roomName(rooms, clashInfo.next.room)}
              </small>
            </div>
            <p className="text-[13px] text-ink-muted">
              {clashInfo.next.organiser_display_name || "The next organiser"} gets a request and
              chooses to keep the time, move the room, or reschedule. The extension applies once they
              do.
            </p>
            <div className="flex justify-end">
              <PrimaryButton className="h-8 px-2.5 text-xs" onClick={apply} disabled={applying}>
                {applying ? "Sending…" : "Request extension"}
              </PrimaryButton>
            </div>
          </>
        ) : null}
        {dry?.kind === "ready" && clashInfo && !clashInfo.free && clashInfo.blocked ? (
          <AlertBox tone="error">{clashInfo.blocked}</AlertBox>
        ) : null}
      </div>
    </Modal>
  );
}

export function NotificationsModal({ open, onClose }) {
  const {
    notifications,
    userId,
    bookings,
    allBookings,
    rooms,
    markNotificationsRead,
    resolveExtension,
    findClash,
    listFreeRoomsForSlot,
  } = useConferenceRooms();
  const [subPanel, setSubPanel] = useState(null);
  const [freeRooms, setFreeRooms] = useState([]);
  const [freeRoomsLoading, setFreeRoomsLoading] = useState(false);

  useEffect(() => {
    if (open) markNotificationsRead();
  }, [open, markNotificationsRead]);

  const allBookingsFlat = useMemo(
    () => [...bookings, ...allBookings],
  [bookings, allBookings]);

  const findBooking = (id) => {
    if (!id) return null;
    const raw = allBookingsFlat.find((x) => x.id === id);
    return raw ? normalizeBooking(raw) : null;
  };

  useEffect(() => {
    if (!open || !subPanel?.qid || subPanel.mode !== "room") {
      setFreeRooms([]);
      return undefined;
    }
    const n = notifications.find((x) => x.extension_request?.id === subPanel.qid);
    const q = n?.extension_request;
    const nb = q?.conflict_booking
      ? normalizeBooking(q.conflict_booking)
      : findBooking(q?.conflict_booking_id);
    if (!nb) return undefined;
    let cancelled = false;
    setFreeRoomsLoading(true);
    void listFreeRoomsForSlot({
      date: nb.date,
      start: nb.start,
      end: nb.end,
      excludeBookingId: nb.id,
      minCapacity: participantCount(nb),
    })
      .then((rows) => {
        if (!cancelled) setFreeRooms(rows || []);
      })
      .catch(() => {
        if (!cancelled) setFreeRooms([]);
      })
      .finally(() => {
        if (!cancelled) setFreeRoomsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, subPanel, notifications, listFreeRoomsForSlot]);

  const freeSlotsFor = (q, nb) => {
    if (!q?.new_end_time || !nb) return [];
    const dur = toMinutes(nb.end) - toMinutes(nb.start);
    const slots = [];
    const after = toMinutes(q.new_end_time);
    for (let t = after; t + dur <= DAY_END_MIN && slots.length < 8; t += 15) {
      const s = fromMinutes(t);
      const e = fromMinutes(t + dur);
      if (!findClash(nb.room, nb.date, s, e, nb.id)) slots.push(s);
    }
    return slots;
  };

  return (
    <Modal
      open={open}
      title="Notifications"
      onClose={() => {
        setSubPanel(null);
        onClose();
      }}
      widthClass="max-w-lg"
      footer={
        <div className="flex justify-end">
          <PrimaryButton
            className="h-8 px-2.5 text-xs"
            onClick={() => {
              setSubPanel(null);
              onClose();
            }}
          >
            Close
          </PrimaryButton>
        </div>
      }
    >
      {!notifications.length ? (
        <p className="text-[13px] text-ink-muted">No notifications yet.</p>
      ) : (
        <div className="space-y-2">
          {notifications.map((n) => {
            const q = n.extension_request;
            const qid = q?.id;
            let actions = null;
            if (
              n.type === "extension_request" &&
              q?.status === "pending" &&
              q?.conflict_booking
            ) {
              const nb = normalizeBooking(q.conflict_booking);
              const bb = q.booking ? normalizeBooking(q.booking) : findBooking(q.booking_id);
              if (nb && nb.organiser_id === userId) {
                actions = (
                  <div className="mt-2 space-y-2">
                    <AlertBox tone="warning">
                      Your “{nb.title}” · {nb.start}–{nb.end} · {roomName(rooms, nb.room)}. The
                      extension is not applied until you choose a resolution.
                    </AlertBox>
                    <div className="flex flex-wrap gap-2">
                      <CrSecondaryButton
                        onClick={() => {
                          void resolveExtension(qid, "keep");
                          setSubPanel(null);
                        }}
                      >
                        Keep my time
                      </CrSecondaryButton>
                      <CrSecondaryButton onClick={() => setSubPanel({ qid, mode: "room" })}>
                        Shift to another room
                      </CrSecondaryButton>
                      <CrSecondaryButton onClick={() => setSubPanel({ qid, mode: "time" })}>
                        Reschedule
                      </CrSecondaryButton>
                      <CrSecondaryButton onClick={() => void resolveExtension(qid, "contact")}>
                        Contact {bb?.organiser_display_name || "organiser"}
                      </CrSecondaryButton>
                    </div>
                    {subPanel?.qid === qid && subPanel.mode === "room" ? (
                      <div>
                        <p className="mb-1.5 text-[12px] text-ink-muted">
                          Rooms free at {nb.start}–{nb.end} that fit {participantCount(nb)} people
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {freeRoomsLoading ? (
                            <span className="text-[12px] text-ink-muted">Loading rooms…</span>
                          ) : freeRooms.length ? (
                            freeRooms.map((r) => (
                              <CrSecondaryButton
                                key={r.id}
                                onClick={() => {
                                  void resolveExtension(qid, "room", r.id);
                                  setSubPanel(null);
                                  onClose();
                                }}
                              >
                                {r.name} · {r.capacity} seats
                              </CrSecondaryButton>
                            ))
                          ) : (
                            <span className="text-[12px] text-ink-muted">
                              No other room is free at this time.
                            </span>
                          )}
                        </div>
                      </div>
                    ) : null}
                    {subPanel?.qid === qid && subPanel.mode === "time" ? (
                      <div>
                        <p className="mb-1.5 text-[12px] text-ink-muted">
                          Free slots in {roomName(rooms, nb.room)} after the extension (
                          {q.new_end_time} onward)
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {freeSlotsFor(q, nb).length ? (
                            freeSlotsFor(q, nb).map((v) => (
                              <CrSecondaryButton
                                key={v}
                                onClick={() => {
                                  void resolveExtension(qid, "time", v);
                                  setSubPanel(null);
                                  onClose();
                                }}
                              >
                                {v}
                              </CrSecondaryButton>
                            ))
                          ) : (
                            <span className="text-[12px] text-ink-muted">
                              No free slot in this room today.
                            </span>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              }
            }
            return (
              <div
                key={n.id}
                className="rounded-xl border border-border border-l-[3px] border-l-accent px-3.5 py-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <b className="font-medium text-ink">{n.title}</b>
                  <small className="text-ink-muted">{formatNotifTime(n.created_at)}</small>
                </div>
                <small className="text-ink-secondary">{n.body}</small>
                {actions}
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

export function BookingConfirmedModal({ booking, open, onClose, onViewMine }) {
  const { rooms } = useConferenceRooms();
  if (!open || !booking) return null;
  const parts = (booking.participants || []).length;
  return (
    <Modal
      open={open}
      title={booking.title}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <CrSecondaryButton onClick={onClose}>Book another</CrSecondaryButton>
          <PrimaryButton className="h-8 px-2.5 text-xs" onClick={onViewMine}>
            View my bookings
          </PrimaryButton>
        </div>
      }
    >
      <div className="mb-2">
        <span className="erp-badge bg-success-soft text-success text-[13px]">✓ Confirmed</span>
      </div>
      <div className="grid grid-cols-2 gap-3 text-[13px]">
        <div>
          <small className="block text-[11.5px] text-ink-muted">Date</small>
          {formatDayLabel(booking.date)}
        </div>
        <div>
          <small className="block text-[11.5px] text-ink-muted">Time</small>
          {booking.start}–{booking.end}
        </div>
        <div>
          <small className="block text-[11.5px] text-ink-muted">Room</small>
          {roomName(rooms, booking.room)}
        </div>
        <div>
          <small className="block text-[11.5px] text-ink-muted">Participants</small>
          {parts + 1} people, invites sent
        </div>
      </div>
    </Modal>
  );
}

export function DeleteRoomModal({ roomId, open, onClose, onConfirm }) {
  const { rooms } = useConferenceRooms();
  const room = rooms.find((r) => r.id === roomId);
  const fac = Array.isArray(room?.facilities) ? room.facilities : [];
  if (!open || !room) return null;
  return (
    <Modal
      open={open}
      title="Delete room"
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <CrSecondaryButton onClick={onClose}>Keep room</CrSecondaryButton>
          <CrDangerButton solid onClick={() => onConfirm?.(room.id)}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
            Delete room
          </CrDangerButton>
        </div>
      }
    >
      <div className="flex gap-3 rounded-xl border border-critical-border bg-critical-soft/60 p-3.5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-critical text-white">
          <Trash2 className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-ink">{room.name}</p>
          <p className="mt-0.5 text-[12.5px] text-ink-secondary">
            {room.location} · {room.capacity} seats
            {fac.length ? ` · ${fac.slice(0, 3).join(", ")}` : ""}
          </p>
          <p className="mt-2 text-[13px] text-critical">
            This removes the room from booking. Cancel any upcoming bookings first.
          </p>
        </div>
      </div>
    </Modal>
  );
}

export function RoomFormModal({ open, onClose, roomId }) {
  const { rooms, saveRoom } = useConferenceRooms();
  const existing = roomId != null ? rooms.find((r) => r.id === roomId) : null;
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [capacity, setCapacity] = useState(8);
  const [facilities, setFacilities] = useState("");
  const [status, setStatus] = useState(ROOM_STATUS.ACTIVE);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (existing) {
      setName(existing.name);
      setLocation(existing.location || "");
      setCapacity(existing.capacity);
      const fac = Array.isArray(existing.facilities) ? existing.facilities : [];
      setFacilities(fac.join(", "));
      setStatus(existing.status || ROOM_STATUS.ACTIVE);
    } else {
      setName("");
      setLocation("");
      setCapacity(8);
      setFacilities("");
      setStatus(ROOM_STATUS.ACTIVE);
    }
    setError("");
  }, [open, existing]);

  const onSave = async () => {
    setSaving(true);
    try {
      const res = await saveRoom(
        {
          name,
          location,
          capacity: Number(capacity),
          facilities: facilities
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          status,
        },
        existing ? existing.id : null
      );
      if (!res.ok) {
        setError(res.error || "Could not save room");
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={existing ? "Edit room" : "Add conference room"}
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <CrSecondaryButton onClick={onClose}>Cancel</CrSecondaryButton>
          <PrimaryButton className="h-8 px-2.5 text-xs" onClick={onSave} disabled={saving}>
            {saving ? "Saving…" : "Save room"}
          </PrimaryButton>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="sm:col-span-2 block text-[12.5px] font-medium text-ink-muted">
          Room name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
          />
        </label>
        <label className="block text-[12.5px] font-medium text-ink-muted">
          Location
          <input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Block A · Level 2"
            className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
          />
        </label>
        <label className="block text-[12.5px] font-medium text-ink-muted">
          Capacity (seats)
          <input
            type="number"
            min={2}
            max={200}
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
          />
        </label>
        <label className="sm:col-span-2 block text-[12.5px] font-medium text-ink-muted">
          Facilities (comma separated)
          <input
            value={facilities}
            onChange={(e) => setFacilities(e.target.value)}
            className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
          />
        </label>
        <label className="sm:col-span-2 block text-[12.5px] font-medium text-ink-muted">
          Status
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
          >
            <option value={ROOM_STATUS.ACTIVE}>Active</option>
            <option value={ROOM_STATUS.INACTIVE}>Deactivated</option>
          </select>
        </label>
      </div>
      {error ? (
        <AlertBox tone="error" className="mt-3">
          {error}
        </AlertBox>
      ) : null}
    </Modal>
  );
}