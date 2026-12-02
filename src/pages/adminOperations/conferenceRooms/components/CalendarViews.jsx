import React from "react";
import { BOOKING_STATUS } from "../conferenceRoomsConstants";
import { useConferenceRooms } from "../ConferenceRoomsContext";
import {
  addDays,
  formatDayLabel,
  pctAlongDay,
  toMinutes,
  weekStartMonday,
} from "../conferenceRoomsUtils";

export function DayTimeline({ date, onSelectBooking }) {
  const { rooms, bookings, today, nowMins, helpers } = useConferenceRooms();
  const hours = [];
  for (let h = 8; h <= 19; h += 1) hours.push(h);

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[640px] lg:min-w-[720px]">
        <div className="grid grid-cols-[104px_1fr] lg:grid-cols-[168px_1fr]">
          <div />
          <div className="relative h-7">
            {hours.map((h) => (
              <span
                key={h}
                className="absolute -translate-x-1/2 text-[11.5px] font-medium tabular-nums text-ink-muted"
                style={{ left: `${pctAlongDay(h * 60)}%` }}
              >
                {String(h).padStart(2, "0")}:00
              </span>
            ))}
          </div>
        </div>
        {rooms.map((r) => {
          const bl = bookings.filter(
            (b) => b.room === r.id && b.date === date && b.st === BOOKING_STATUS.OK
          );
          return (
            <div
              key={r.id}
              className="grid grid-cols-[104px_1fr] border-t border-border hover:bg-surface-sunken/60 lg:grid-cols-[168px_1fr]"
            >
              <div className="py-2.5 pr-2 text-[12.5px] font-semibold text-ink lg:text-[13.5px]">
                {r.name}
                <small className="mt-0.5 block text-[11px] font-medium text-ink-muted">
                  {r.capacity} seats
                </small>
              </div>
              <div
                className="relative h-[54px] lg:h-[58px]"
                style={{
                  background:
                    "repeating-linear-gradient(90deg, transparent 0 calc(100%/11 - 1px), var(--border, #e3e8e6) calc(100%/11 - 1px) calc(100%/11))",
                }}
              >
                {bl.map((b) => {
                  const left = pctAlongDay(toMinutes(b.start));
                  const width = pctAlongDay(toMinutes(b.end)) - left;
                  const mine = helpers.isMine(b);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => onSelectBooking?.(b.id)}
                      className={`absolute top-1.5 bottom-1.5 z-[1] overflow-hidden rounded-lg px-2 py-1 text-left text-[11px] leading-snug text-white shadow-sm lg:text-[12px] ${
                        mine ? "bg-accent" : "bg-ink-muted"
                      }`}
                      style={{ left: `${left}%`, width: `${Math.max(width, 1.2)}%` }}
                      title={b.title}
                    >
                      <b className="block truncate font-semibold">{b.title}</b>
                      <small className="block text-[10px] opacity-90 lg:text-[11px]">
                        {b.start}–{b.end}
                        {b.ext ? ` · +${b.ext}m` : ""}
                        {b.pend ? " · ext. pending" : ""}
                      </small>
                    </button>
                  );
                })}
                {date === today ? (
                  <div
                    className="absolute top-0 bottom-0 z-[2] w-0.5 bg-critical"
                    style={{ left: `${pctAlongDay(nowMins)}%` }}
                  >
                    <span className="absolute -top-5 -translate-x-1/2 text-[11px] font-semibold text-critical">
                      Now
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2.5 text-[12px] text-ink-muted">
        Accent = your meetings · muted = others
      </p>
    </div>
  );
}

export function WeekCalendar({ date, onSelectBooking }) {
  const { bookings, rooms, helpers, today } = useConferenceRooms();
  const start = weekStartMonday(date);

  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[820px] grid-cols-7 gap-2">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => {
          const d = addDays(start, i);
          const list = bookings
            .filter((b) => b.date === d && b.st === BOOKING_STATUS.OK)
            .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
          return (
            <div key={d} className="min-h-[150px] rounded-xl bg-surface-sunken p-2">
              <h4 className="mb-1.5 text-[12px] font-semibold text-ink">
                {formatDayLabel(d)}
                {d === today ? " · today" : ""}
              </h4>
              {list.length ? (
                list.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => onSelectBooking?.(b.id)}
                    className={`mb-1.5 w-full rounded-md border-l-[3px] bg-surface px-1.5 py-1 text-left text-[11px] shadow-sm ${
                      helpers.isMine(b) ? "border-l-accent" : "border-l-ink-muted"
                    }`}
                  >
                    {b.start}–{b.end} {b.title}
                    <small className="block text-ink-muted">
                      {rooms.find((r) => r.id === b.room)?.name}
                    </small>
                  </button>
                ))
              ) : (
                <small className="text-ink-muted">No meetings</small>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AgendaList({ date, onSelectBooking }) {
  const { bookings, rooms, helpers } = useConferenceRooms();
  const list = bookings
    .filter((b) => b.date === date && b.st === BOOKING_STATUS.OK)
    .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));

  if (!list.length) {
    return <p className="text-[13px] text-ink-muted">No bookings on this day.</p>;
  }

  return (
    <div className="space-y-2">
      {list.map((b) => (
        <button
          key={b.id}
          type="button"
          onClick={() => onSelectBooking?.(b.id)}
          className="w-full rounded-xl border border-border border-l-[3px] border-l-accent px-3.5 py-3 text-left transition-shadow hover:shadow-card"
        >
          <div className="flex items-start justify-between gap-2">
            <b className="font-medium text-ink">{b.title}</b>
            {helpers.isMine(b) ? (
              <span className="erp-badge bg-accent-soft text-accent">Yours</span>
            ) : null}
          </div>
          <small className="text-ink-secondary">
            {b.start}–{b.end} · {rooms.find((r) => r.id === b.room)?.name}
          </small>
          <br />
          <small className="text-ink-muted">
            Organiser {b.organiser_display_name || "—"}
            {b.organiser_department ? ` · ${b.organiser_department}` : ""}
          </small>
        </button>
      ))}
    </div>
  );
}