import React, { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { PrimaryButton, SectionCard } from "../../../components/erpUi";
import { CrSecondaryButton } from "./components/CrShared";
import { BOOKING_STATUS, CONFERENCE_ROOMS_APP_PATH } from "./conferenceRoomsConstants";
import { useConferenceRooms } from "./ConferenceRoomsContext";
import {
  addDays,
  formatDayLabel,
  fromMinutes,
  toMinutes,
  weekStartMonday,
} from "./conferenceRoomsUtils";
import {
  BookingDetailModal,
  CancelBookingModal,
  ExtendMeetingModal,
} from "./components/BookingModals";
import { AgendaList, DayTimeline, WeekCalendar } from "./components/CalendarViews";
import { KpiRow, RoomAvailabilityStrip, useBusyNowCounts } from "./components/CrShared";

export default function ConferenceRoomsDashboardPage() {
  const navigate = useNavigate();
  const {
    bookings,
    today,
    nowMins,
    identity,
    rooms,
    helpers,
    cancelBooking,
    startEditBooking,
  } = useConferenceRooms();
  const [calMode, setCalMode] = useState("day");
  const [calDate, setCalDate] = useState(today);
  const [roomFilter, setRoomFilter] = useState("all");
  const [detailId, setDetailId] = useState(null);
  const [cancelId, setCancelId] = useState(null);
  const [extendId, setExtendId] = useState(null);

  const { busy, free, total } = useBusyNowCounts();
  const todayCount = bookings.filter(
    (b) => b.st === BOOKING_STATUS.OK && b.date === today
  ).length;

  const upcoming = useMemo(
    () =>
      bookings
        .filter(
          (x) =>
            x.st === BOOKING_STATUS.OK &&
            (roomFilter === "all" || x.room === roomFilter) &&
            (x.date > today || (x.date === today && toMinutes(x.start) > nowMins))
        )
        .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`))
        .slice(0, 4),
    [bookings, today, nowMins, roomFilter]
  );

  const calLabel =
    calMode === "day"
      ? formatDayLabel(calDate)
      : `${formatDayLabel(weekStartMonday(calDate))} – ${formatDayLabel(addDays(weekStartMonday(calDate), 6))}`;

  const firstName = identity?.display_name?.split(" ")[0] || "there";
  const step = calMode === "week" ? 7 : 1;

  const openDayView = (d) => {
    setCalDate(d);
    setCalMode("day");
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2.5">
        <div>
          <h2 className="text-[20px] font-semibold tracking-tight text-ink lg:text-[22px]">
            Welcome, {firstName}
          </h2>
          <p className="type-meta text-ink-secondary">
            {formatDayLabel(today)} · live status at {fromMinutes(nowMins)}
          </p>
        </div>
        <PrimaryButton
          className="h-8 px-2.5 text-xs"
          onClick={() => navigate(`${CONFERENCE_ROOMS_APP_PATH}/book`)}
        >
          + New booking
        </PrimaryButton>
      </div>

      <KpiRow
        items={[
          { label: "Total rooms", value: total },
          { label: "Available now", value: free, tone: "ok" },
          { label: "Occupied now", value: busy, tone: "warn" },
          { label: "Today's bookings", value: todayCount },
        ]}
      />

      <RoomAvailabilityStrip />

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.65fr)_minmax(280px,1fr)]">
        <SectionCard title="Room calendar">
          <div className="mb-3 flex flex-col gap-2 border-b border-border pb-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                className="inline-flex rounded-lg border border-border bg-surface-sunken p-0.5"
                role="group"
                aria-label="Calendar view"
              >
                {[
                  { id: "day", label: "Day" },
                  { id: "week", label: "Week" },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setCalMode(m.id)}
                    className={`rounded-md px-2.5 py-1 text-[12px] font-semibold ${
                      calMode === m.id
                        ? "bg-surface text-ink shadow-sm"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-surface">
                <CrSecondaryButton
                  className="h-7 border-0 px-1.5 shadow-none"
                  aria-label="Previous"
                  onClick={() => setCalDate(addDays(calDate, -step))}
                >
                  <ChevronLeft className="h-4 w-4" />
                </CrSecondaryButton>
                <span className="min-w-[132px] px-1 text-center text-[12.5px] font-semibold tabular-nums text-ink sm:min-w-[158px]">
                  {calLabel}
                </span>
                <CrSecondaryButton
                  className="h-7 border-0 px-1.5 shadow-none"
                  aria-label="Next"
                  onClick={() => setCalDate(addDays(calDate, step))}
                >
                  <ChevronRight className="h-4 w-4" />
                </CrSecondaryButton>
              </div>

              <CrSecondaryButton
                className="h-7 px-2 text-[12px]"
                onClick={() => setCalDate(today)}
                disabled={calDate === today}
              >
                Today
              </CrSecondaryButton>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
                <span className="font-medium">Room</span>
                <select
                  className="h-7 max-w-[200px] rounded-control border border-border bg-surface px-2 text-[12.5px] font-medium text-ink"
                  value={roomFilter}
                  onChange={(e) => setRoomFilter(e.target.value)}
                  aria-label="Filter by room"
                >
                  <option value="all">All rooms</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              {roomFilter !== "all" ? (
                <button
                  type="button"
                  className="text-[11.5px] font-medium text-accent hover:underline"
                  onClick={() => setRoomFilter("all")}
                >
                  Clear filter
                </button>
              ) : null}
            </div>
          </div>

          {calMode === "day" ? (
            <DayTimeline
              date={calDate}
              roomFilter={roomFilter}
              onSelectBooking={setDetailId}
            />
          ) : (
            <WeekCalendar
              date={calDate}
              roomFilter={roomFilter}
              onSelectBooking={setDetailId}
              onSelectDate={openDayView}
            />
          )}
        </SectionCard>

        <SectionCard
          title={calDate === today ? "Today's agenda" : formatDayLabel(calDate)}
        >
          <AgendaList
            date={calDate}
            roomFilter={roomFilter}
            onSelectBooking={setDetailId}
          />
          {calDate === today ? (
            <div className="mt-4 border-t border-border pt-3">
              <h3 className="mb-2 text-[13px] font-semibold text-ink">Upcoming</h3>
              {upcoming.length ? (
                <div className="space-y-1.5">
                  {upcoming.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setDetailId(b.id)}
                      className="w-full rounded-lg border border-border border-l-[3px] border-l-accent bg-accent-soft px-3 py-2 text-left hover:shadow-card"
                    >
                      <div className="flex justify-between gap-2">
                        <b className="truncate text-[13px] font-semibold text-ink">{b.title}</b>
                        {helpers.isMine(b) ? (
                          <span className="erp-badge shrink-0 border border-accent-border bg-surface text-accent">
                            Yours
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[12px] text-ink-secondary">
                        {formatDayLabel(b.date)} · {b.start}–{b.end} ·{" "}
                        {rooms.find((r) => r.id === b.room)?.name}
                      </p>
                      <p className="mt-0.5 truncate text-[11.5px] text-ink-secondary">
                        {b.organiser_display_name || "—"}
                      </p>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[12.5px] text-ink-muted">Nothing scheduled ahead.</p>
              )}
            </div>
          ) : null}
        </SectionCard>
      </div>

      <BookingDetailModal
        bookingId={detailId}
        open={Boolean(detailId)}
        onClose={() => setDetailId(null)}
        onEdit={(id) => {
          startEditBooking(id);
          setDetailId(null);
          navigate(`${CONFERENCE_ROOMS_APP_PATH}/book`);
        }}
        onCancelAsk={(id) => {
          setDetailId(null);
          setCancelId(id);
        }}
        onExtend={(id) => {
          setDetailId(null);
          setExtendId(id);
        }}
      />
      <CancelBookingModal
        bookingId={cancelId}
        open={Boolean(cancelId)}
        onClose={() => setCancelId(null)}
        onConfirm={(id) => {
          void cancelBooking(id);
          setCancelId(null);
        }}
      />
      <ExtendMeetingModal
        bookingId={extendId}
        open={Boolean(extendId)}
        onClose={() => setExtendId(null)}
      />
    </div>
  );
}
