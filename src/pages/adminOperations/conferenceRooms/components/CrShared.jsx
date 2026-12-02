import React, { useEffect } from "react";
import { StatusChip } from "../../../../components/erpUi";
import { BOOKING_STATUS, LIFECYCLE, ROOM_STATUS } from "../conferenceRoomsConstants";
import { useConferenceRooms } from "../ConferenceRoomsContext";
import {
  formatDayLabel,
  isRoomBusyNow,
  roomLiveStatus,
  roomName,
  toMinutes,
} from "../conferenceRoomsUtils";

/** Shared conference-room action button styles (h-8 / text-xs). */
const CR_BTN_BASE =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-control px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

export function CrSecondaryButton({ className = "", children, type = "button", ...rest }) {
  return (
    <button
      type={type}
      className={`${CR_BTN_BASE} border border-border bg-surface text-ink hover:bg-surface-sunken ${className}`.trim()}
      {...rest}
    >
      {children}
    </button>
  );
}

export function CrDangerButton({
  className = "",
  children,
  type = "button",
  solid = false,
  ...rest
}) {
  const tone = solid
    ? "border border-critical bg-critical text-white hover:opacity-90"
    : "border border-critical-border bg-critical-soft text-critical hover:bg-critical hover:text-white";
  return (
    <button type={type} className={`${CR_BTN_BASE} ${tone} ${className}`.trim()} {...rest}>
      {children}
    </button>
  );
}

export function CrPrimaryButton({ className = "", children, type = "button", ...rest }) {
  return (
    <button
      type={type}
      className={`${CR_BTN_BASE} border border-accent bg-accent text-white hover:opacity-90 ${className}`.trim()}
      {...rest}
    >
      {children}
    </button>
  );
}

export function BookingStatusChip({ status }) {
  const map = {
    [LIFECYCLE.UPCOMING]: { label: "Upcoming", severity: "info" },
    [LIFECYCLE.COMPLETED]: { label: "Completed", severity: "neutral" },
    [LIFECYCLE.CANCELLED]: { label: "Cancelled", severity: "critical" },
  };
  const m = map[status] || map[LIFECYCLE.UPCOMING];
  return <StatusChip label={m.label} severity={m.severity} />;
}

export function RoomStatusChip({ status }) {
  const map = {
    [ROOM_STATUS.ACTIVE]: { label: "Active", severity: "info" },
    [ROOM_STATUS.INACTIVE]: { label: "Deactivated", severity: "neutral" },
  };
  const m = map[status] || map[ROOM_STATUS.ACTIVE];
  return <StatusChip label={m.label} severity={m.severity} />;
}

export function LiveRoomChip({ room }) {
  const { bookings, today, nowMins } = useConferenceRooms();
  const live = roomLiveStatus(room, bookings, today, nowMins);
  const severity =
    live.tone === "warning" ? "warning" : live.tone === "neutral" ? "neutral" : "info";
  return <StatusChip label={live.label.split(" ")[0]} severity={severity} />;
}

export function AlertBox({ tone = "info", children, className = "" }) {
  const tones = {
    error: "border-critical-border bg-critical-soft text-critical",
    warning: "border-warning-border bg-warning-soft text-warning",
    success: "border-success-border bg-success-soft text-success",
    info: "border-info-border bg-info-soft text-info",
  };
  return (
    <div
      className={`rounded-lg border-l-4 px-3.5 py-2.5 text-[13px] ${tones[tone] || tones.info} ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export function DemoToast() {
  const { toast, clearToast } = useConferenceRooms();
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(clearToast, 2600);
    return () => clearTimeout(t);
  }, [toast, clearToast]);
  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-[120] -translate-x-1/2 rounded-xl bg-ink px-4 py-2.5 text-[13px] font-medium text-surface shadow-modal">
      {toast.message}
    </div>
  );
}

export function RoomAvailabilityStrip() {
  const { rooms, bookings, today, nowMins } = useConferenceRooms();
  return (
    <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
      {rooms.map((r) => {
        const live = roomLiveStatus(r, bookings, today, nowMins);
        const activeNow = bookings.find(
          (x) =>
            x.st === BOOKING_STATUS.OK &&
            x.room === r.id &&
            x.date === today &&
            toMinutes(x.start) <= nowMins &&
            toMinutes(x.end) > nowMins
        );
        const next = bookings
          .filter(
            (x) =>
              x.st === BOOKING_STATUS.OK &&
              x.room === r.id &&
              x.date === today &&
              toMinutes(x.start) > nowMins
          )
          .sort((a, b) => toMinutes(a.start) - toMinutes(b.start))[0];
        const o = activeNow || next;
        const cur = Boolean(activeNow);
        return (
          <div
            key={r.id}
            className="min-w-0 rounded-card border border-border bg-surface p-3.5 shadow-card"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="truncate text-[13.5px] font-semibold text-ink">{r.name}</span>
              <LiveRoomChip room={r} />
            </div>
            <p className="mt-2 truncate text-[12.5px] text-ink-secondary">
              {r.status !== ROOM_STATUS.ACTIVE
                ? "Not bookable"
                : o
                  ? cur
                    ? `${o.title} · until ${o.end}`
                    : `Next: ${o.title} at ${o.start}`
                  : "Free for the rest of today"}
            </p>
            <p className="mt-1 text-[12px] text-ink-muted">
              {r.capacity} seats · {r.location}
            </p>
            <span className="sr-only">{live.label}</span>
          </div>
        );
      })}
    </div>
  );
}

export function BookingMeta({ booking }) {
  const { rooms } = useConferenceRooms();
  const participants = booking.participants || [];
  const names = participants.map((p) => p.display_name || "—").filter(Boolean);
  const orgName = booking.organiser_display_name || "—";
  const orgDept = booking.organiser_department ? ` · ${booking.organiser_department}` : "";

  return (
    <div className="my-3 grid grid-cols-1 gap-3 sm:grid-cols-2 text-[13px]">
      <div>
        <small className="mb-0.5 block text-[11.5px] font-medium text-ink-muted">Date & time</small>
        {formatDayLabel(booking.date)} · {booking.start}–{booking.end}
      </div>
      <div>
        <small className="mb-0.5 block text-[11.5px] font-medium text-ink-muted">Room</small>
        {roomName(rooms, booking.room)}
      </div>
      <div>
        <small className="mb-0.5 block text-[11.5px] font-medium text-ink-muted">Organiser</small>
        {orgName}
        {orgDept}
      </div>
      <div>
        <small className="mb-0.5 block text-[11.5px] font-medium text-ink-muted">
          Participants ({participants.length})
        </small>
        {names.join(", ") || "—"}
      </div>
    </div>
  );
}

export function KpiRow({ items }) {
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((k) => (
        <div
          key={k.label}
          className={`relative overflow-hidden rounded-card border border-border bg-surface px-5 py-4 shadow-card before:absolute before:inset-y-0 before:left-0 before:w-[3px] ${
            k.tone === "ok"
              ? "before:bg-success"
              : k.tone === "warn"
                ? "before:bg-warning"
                : "before:bg-accent"
          }`}
        >
          <div
            className={`text-[28px] font-semibold tabular-nums tracking-tight ${
              k.tone === "ok" ? "text-success" : k.tone === "warn" ? "text-warning" : "text-ink"
            }`}
          >
            {k.value}
          </div>
          <div className="mt-0.5 text-[12.5px] font-medium text-ink-muted">{k.label}</div>
        </div>
      ))}
    </div>
  );
}

export function useBusyNowCounts() {
  const { rooms, bookings, today, nowMins } = useConferenceRooms();
  const busy = rooms.filter((r) => isRoomBusyNow(r.id, bookings, today, nowMins)).length;
  const free = rooms.filter(
    (r) =>
      r.status === ROOM_STATUS.ACTIVE && !isRoomBusyNow(r.id, bookings, today, nowMins)
  ).length;
  return { busy, free, total: rooms.length };
}
