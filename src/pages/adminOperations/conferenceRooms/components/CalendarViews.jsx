import React, { useMemo } from "react";
import { BOOKING_STATUS, LIFECYCLE } from "../conferenceRoomsConstants";
import { useConferenceRooms } from "../ConferenceRoomsContext";
import {
  addDays,
  bookingLifecycle,
  formatDayLabel,
  pctAlongDay,
  toMinutes,
  weekStartMonday,
} from "../conferenceRoomsUtils";

/** Visual status for calendar chips (UI only). */
export function calendarBookingTone(booking, today, nowMins) {
  if (booking.st === BOOKING_STATUS.CANCELLED) return "cancelled";
  if (booking.pend) return "pending";
  const life = bookingLifecycle(booking, today, nowMins);
  if (life === LIFECYCLE.COMPLETED) return "completed";
  return "confirmed";
}

/**
 * Soft fill + semantic text (uses --*-text in dark). Avoid text-white on fills —
 * theme soft/solid tokens differ by mode and white-on-light washes out.
 */
const TONE_STYLES = {
  confirmed: {
    block:
      "border border-success-border border-l-[3px] border-l-success bg-success-soft text-ink shadow-sm",
    soft: "border-l-success bg-success-soft text-ink",
    chip: "border border-success-border bg-success-soft text-success",
    title: "text-ink",
    meta: "text-ink-secondary",
    label: "Confirmed",
  },
  pending: {
    block:
      "border border-warning-border border-l-[3px] border-l-warning bg-warning-soft text-ink shadow-sm",
    soft: "border-l-warning bg-warning-soft text-ink",
    chip: "border border-warning-border bg-warning-soft text-warning",
    title: "text-ink",
    meta: "text-ink-secondary",
    label: "Pending",
  },
  cancelled: {
    block:
      "border border-critical-border border-l-[3px] border-l-critical bg-critical-soft text-critical shadow-none",
    soft: "border-l-critical bg-critical-soft text-critical",
    chip: "border border-critical-border bg-critical-soft text-critical",
    title: "text-critical line-through",
    meta: "text-critical",
    label: "Cancelled",
  },
  completed: {
    block:
      "border border-border border-l-[3px] border-l-ink-muted bg-surface-sunken text-ink-secondary shadow-none",
    soft: "border-l-ink-muted bg-surface-sunken text-ink-secondary",
    chip: "border border-border bg-surface-sunken text-ink-secondary",
    title: "text-ink-secondary",
    meta: "text-ink-muted",
    label: "Completed",
  },
};

export function CalendarStatusLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-medium text-ink-secondary">
      {[
        ["confirmed", "Confirmed", "bg-success"],
        ["pending", "Pending", "bg-warning"],
        ["cancelled", "Cancelled", "bg-critical"],
      ].map(([key, label, swatch]) => (
        <span key={key} className="inline-flex items-center gap-1.5">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${swatch}`} aria-hidden />
          <span className="text-ink">{label}</span>
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-sm bg-accent-soft ring-2 ring-accent ring-offset-1 ring-offset-surface"
          aria-hidden
        />
        <span className="text-ink">Yours</span>
      </span>
    </div>
  );
}

function StatusPill({ tone }) {
  const t = TONE_STYLES[tone] || TONE_STYLES.confirmed;
  return (
    <span
      className={`inline-flex shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${t.chip}`}
    >
      {t.label}
    </span>
  );
}

/** Pack overlapping bookings into lanes within a room row. */
function packLanes(bookings) {
  const sorted = [...bookings].sort(
    (a, b) =>
      toMinutes(a.start) - toMinutes(b.start) || toMinutes(a.end) - toMinutes(b.end)
  );
  const laneEnds = [];
  const placed = sorted.map((b) => {
    const start = toMinutes(b.start);
    const end = Math.max(toMinutes(b.end), start + 1);
    let lane = laneEnds.findIndex((e) => e <= start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(end);
    } else {
      laneEnds[lane] = end;
    }
    return { booking: b, lane, start, end };
  });
  const laneCount = Math.max(1, laneEnds.length);
  return placed.map((p) => ({ ...p, laneCount }));
}

function isCalendarVisible(b) {
  return b.st === BOOKING_STATUS.OK || b.st === BOOKING_STATUS.CANCELLED;
}

export function DayTimeline({ date, onSelectBooking, roomFilter = "all" }) {
  const { rooms, bookings, today, nowMins, helpers } = useConferenceRooms();
  const hours = useMemo(() => {
    const list = [];
    for (let h = 8; h <= 19; h += 1) list.push(h);
    return list;
  }, []);

  const visibleRooms = useMemo(
    () => (roomFilter === "all" ? rooms : rooms.filter((r) => r.id === roomFilter)),
    [rooms, roomFilter]
  );

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <div className="min-w-[680px] lg:min-w-[760px]">
          {/* Hour ruler */}
          <div className="sticky top-0 z-[3] grid grid-cols-[7.5rem_1fr] border-b border-border bg-surface-sunken backdrop-blur-sm lg:grid-cols-[10rem_1fr]">
            <div className="flex items-end px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-secondary">
              Room
            </div>
            <div className="relative h-8 pr-1">
              {hours.map((h) => (
                <span
                  key={h}
                  className="absolute bottom-1.5 -translate-x-1/2 text-[10.5px] font-semibold tabular-nums text-ink-secondary"
                  style={{ left: `${pctAlongDay(h * 60)}%` }}
                >
                  {String(h).padStart(2, "0")}
                </span>
              ))}
            </div>
          </div>

          {visibleRooms.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-ink-muted">No rooms to show.</p>
          ) : (
            visibleRooms.map((r) => {
              const packed = packLanes(
                bookings.filter((b) => b.room === r.id && b.date === date && isCalendarVisible(b))
              );
              const laneCount = packed[0]?.laneCount || 1;
              const rowH = Math.max(52, 22 + laneCount * 28);

              return (
                <div
                  key={r.id}
                  className="grid grid-cols-[7.5rem_1fr] border-b border-border last:border-b-0 hover:bg-surface-sunken/40 lg:grid-cols-[10rem_1fr]"
                >
                  <div className="flex flex-col justify-center gap-0.5 border-r border-border bg-surface px-2.5 py-2">
                    <span className="truncate text-[12.5px] font-semibold leading-tight text-ink lg:text-[13px]">
                      {r.name}
                    </span>
                    <span className="text-[10.5px] font-medium tabular-nums text-ink-secondary">
                      {r.capacity} seats
                    </span>
                  </div>
                  <div
                    className="relative"
                    style={{
                      height: rowH,
                      background:
                        "repeating-linear-gradient(90deg, transparent 0 calc(100%/11 - 1px), color-mix(in srgb, var(--border, #e3e8e6) 70%, transparent) calc(100%/11 - 1px) calc(100%/11))",
                    }}
                  >
                    {/* Free-slot wash */}
                    <div
                      className="pointer-events-none absolute inset-0 opacity-[0.35]"
                      style={{
                        background:
                          "repeating-linear-gradient(90deg, transparent 0 4.2%, color-mix(in srgb, var(--success, #1a7f5a) 6%, transparent) 4.2% 8.4%)",
                      }}
                      aria-hidden
                    />

                    {packed.map(({ booking: b, lane, laneCount: lanes }) => {
                      const left = pctAlongDay(toMinutes(b.start));
                      const right = pctAlongDay(toMinutes(b.end));
                      const width = Math.max(right - left, 1.4);
                      const tone = calendarBookingTone(b, today, nowMins);
                      const style = TONE_STYLES[tone] || TONE_STYLES.confirmed;
                      const mine = helpers.isMine(b);
                      const laneH = Math.max(24, (rowH - 8) / lanes - 2);
                      const top = 4 + lane * (laneH + 2);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => onSelectBooking?.(b.id)}
                          className={`absolute z-[1] overflow-hidden rounded-md px-1.5 py-0.5 text-left text-[10.5px] leading-tight transition-shadow hover:shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent lg:text-[11px] ${style.block} ${
                            mine ? "ring-2 ring-accent ring-offset-1 ring-offset-surface" : ""
                          }`}
                          style={{
                            left: `${left}%`,
                            width: `${width}%`,
                            top,
                            height: laneH,
                          }}
                          title={`${b.title} · ${b.start}–${b.end}${b.organiser_display_name ? ` · ${b.organiser_display_name}` : ""}`}
                        >
                          <span className={`block truncate font-semibold ${style.title}`}>{b.title}</span>
                          <span className={`block truncate ${style.meta}`}>
                            {b.start}–{b.end}
                            {b.ext ? ` · +${b.ext}m` : ""}
                            {b.pend ? " · pending" : ""}
                          </span>
                        </button>
                      );
                    })}

                    {date === today ? (
                      <div
                        className="pointer-events-none absolute top-0 bottom-0 z-[2] w-0.5 bg-critical"
                        style={{ left: `${pctAlongDay(nowMins)}%` }}
                      >
                        <span className="absolute left-1/2 top-0.5 -translate-x-1/2 rounded bg-critical px-1 py-px text-[9px] font-bold uppercase tracking-wide text-surface">
                          Now
                        </span>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      <CalendarStatusLegend />
    </div>
  );
}

export function WeekCalendar({ date, onSelectBooking, onSelectDate, roomFilter = "all" }) {
  const { bookings, rooms, helpers, today, nowMins } = useConferenceRooms();
  const start = weekStartMonday(date);

  const roomIds = useMemo(
    () => new Set(roomFilter === "all" ? rooms.map((r) => r.id) : [roomFilter]),
    [rooms, roomFilter]
  );

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <div className="grid min-w-[780px] grid-cols-7 gap-1.5">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => {
            const d = addDays(start, i);
            const isToday = d === today;
            const isSelected = d === date;
            const list = bookings
              .filter(
                (b) =>
                  b.date === d &&
                  roomIds.has(b.room) &&
                  (b.st === BOOKING_STATUS.OK || b.st === BOOKING_STATUS.CANCELLED)
              )
              .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));

            return (
              <div
                key={d}
                className={`flex min-h-[168px] flex-col rounded-lg border p-1.5 ${
                  isSelected
                    ? "border-accent bg-accent-soft"
                    : isToday
                      ? "border-accent bg-surface"
                      : "border-border bg-surface-sunken"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectDate?.(d)}
                  className="mb-1.5 flex w-full items-baseline justify-between gap-1 rounded-md px-1 py-0.5 text-left hover:bg-surface"
                >
                  <span
                    className={`text-[11.5px] font-semibold ${
                      isToday || isSelected ? "text-accent" : "text-ink"
                    }`}
                  >
                    {formatDayLabel(d)}
                  </span>
                  {isToday ? (
                    <span className="text-[9.5px] font-bold uppercase tracking-wide text-accent">
                      Today
                    </span>
                  ) : null}
                </button>

                <div className="flex flex-1 flex-col gap-1 overflow-hidden">
                  {list.length ? (
                    list.slice(0, 6).map((b) => {
                      const tone = calendarBookingTone(b, today, nowMins);
                      const style = TONE_STYLES[tone] || TONE_STYLES.confirmed;
                      const mine = helpers.isMine(b);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => onSelectBooking?.(b.id)}
                          className={`w-full rounded border border-border border-l-[3px] px-1.5 py-1 text-left text-[10.5px] leading-snug shadow-sm transition-shadow hover:shadow-card ${style.soft} ${
                            mine ? "ring-1 ring-accent" : ""
                          }`}
                        >
                          <span className={`block truncate font-semibold ${style.title}`}>{b.title}</span>
                          <span className={`block tabular-nums ${style.meta}`}>
                            {b.start}–{b.end}
                          </span>
                          <span className={`block truncate ${style.meta}`}>
                            {rooms.find((r) => r.id === b.room)?.name || "—"}
                          </span>
                        </button>
                      );
                    })
                  ) : (
                    <p className="px-1 py-2 text-[11px] font-medium text-ink-secondary">Free</p>
                  )}
                  {list.length > 6 ? (
                    <button
                      type="button"
                      onClick={() => onSelectDate?.(d)}
                      className="px-1 text-[10.5px] font-semibold text-accent hover:underline"
                    >
                      +{list.length - 6} more
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <CalendarStatusLegend />
    </div>
  );
}

export function AgendaList({ date, onSelectBooking, roomFilter = "all" }) {
  const { bookings, rooms, helpers, today, nowMins } = useConferenceRooms();

  const list = useMemo(() => {
    const roomIds =
      roomFilter === "all" ? null : new Set([roomFilter]);
    return bookings
      .filter((b) => {
        if (b.date !== date) return false;
        if (roomIds && !roomIds.has(b.room)) return false;
        return b.st === BOOKING_STATUS.OK || b.st === BOOKING_STATUS.CANCELLED;
      })
      .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  }, [bookings, date, roomFilter]);

  if (!list.length) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-surface-sunken px-3 py-5 text-center">
        <p className="text-[13px] font-semibold text-ink">No bookings this day</p>
        <p className="mt-0.5 text-[12px] text-ink-secondary">
          Open slots stay free across filtered rooms.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {list.map((b) => {
        const tone = calendarBookingTone(b, today, nowMins);
        const style = TONE_STYLES[tone] || TONE_STYLES.confirmed;
        const room = rooms.find((r) => r.id === b.room);
        return (
          <button
            key={b.id}
            type="button"
            onClick={() => onSelectBooking?.(b.id)}
            className={`w-full rounded-lg border border-border border-l-[3px] px-3 py-2.5 text-left transition-shadow hover:shadow-card ${style.soft}`}
          >
            <div className="flex items-start justify-between gap-2">
              <b className={`min-w-0 truncate text-[13px] font-semibold ${style.title}`}>{b.title}</b>
              <div className="flex shrink-0 items-center gap-1">
                {helpers.isMine(b) ? (
                  <span className="erp-badge border border-accent-border bg-accent-soft text-accent">
                    Yours
                  </span>
                ) : null}
                <StatusPill tone={tone} />
              </div>
            </div>
            <p className={`mt-1 text-[12px] tabular-nums ${style.meta}`}>
              {b.start}–{b.end}
              {b.ext ? ` · +${b.ext}m` : ""}
              {" · "}
              {room?.name || "—"}
            </p>
            <p className={`mt-0.5 truncate text-[11.5px] ${style.meta}`}>
              {b.organiser_display_name || "—"}
              {b.organiser_department ? ` · ${b.organiser_department}` : ""}
            </p>
          </button>
        );
      })}
    </div>
  );
}
