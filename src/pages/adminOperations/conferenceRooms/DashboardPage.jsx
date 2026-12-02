import React, { useMemo, useState } from "react";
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
            (x.date > today || (x.date === today && toMinutes(x.start) > nowMins))
        )
        .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`))
        .slice(0, 4),
    [bookings, today, nowMins]
  );

  const calLabel =
    calMode === "day"
      ? formatDayLabel(calDate)
      : `${formatDayLabel(weekStartMonday(calDate))} – ${formatDayLabel(addDays(weekStartMonday(calDate), 6))}`;

  const firstName = identity?.display_name?.split(" ")[0] || "there";

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-semibold tracking-tight text-ink lg:text-2xl">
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

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.5fr_1fr]">
        <SectionCard
          title="Room calendar"
          right={
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg bg-surface-sunken p-0.5">
                {["day", "week"].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setCalMode(m)}
                    className={`rounded-md px-3 py-1 text-[12.5px] font-medium capitalize ${
                      calMode === m
                        ? "bg-surface text-ink shadow-sm"
                        : "text-ink-muted"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <CrSecondaryButton
                className="px-2"
                aria-label="Previous"
                onClick={() => setCalDate(addDays(calDate, calMode === "week" ? -7 : -1))}
              >
                ‹
              </CrSecondaryButton>
              <span className="min-w-[150px] text-center text-[13px] font-semibold text-ink">
                {calLabel}
              </span>
              <CrSecondaryButton
                className="px-2"
                aria-label="Next"
                onClick={() => setCalDate(addDays(calDate, calMode === "week" ? 7 : 1))}
              >
                ›
              </CrSecondaryButton>
              <CrSecondaryButton onClick={() => setCalDate(today)}>Today</CrSecondaryButton>
            </div>
          }
        >
          {calMode === "day" ? (
            <DayTimeline date={calDate} onSelectBooking={setDetailId} />
          ) : (
            <WeekCalendar date={calDate} onSelectBooking={setDetailId} />
          )}
        </SectionCard>

        <SectionCard title={calDate === today ? "Today's agenda" : formatDayLabel(calDate)}>
          <AgendaList date={calDate} onSelectBooking={setDetailId} />
          {calDate === today ? (
            <div className="mt-5">
              <h3 className="mb-2 text-[15px] font-semibold text-ink">Upcoming</h3>
              {upcoming.length ? (
                <div className="space-y-2">
                  {upcoming.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setDetailId(b.id)}
                      className="w-full rounded-xl border border-border border-l-[3px] border-l-accent px-3.5 py-3 text-left hover:shadow-card"
                    >
                      <div className="flex justify-between gap-2">
                        <b className="font-medium text-ink">{b.title}</b>
                        {helpers.isMine(b) ? (
                          <span className="erp-badge bg-accent-soft text-accent">Yours</span>
                        ) : null}
                      </div>
                      <small className="text-ink-secondary">
                        {formatDayLabel(b.date)} · {b.start}–{b.end} ·{" "}
                        {rooms.find((r) => r.id === b.room)?.name}
                      </small>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[13px] text-ink-muted">Nothing scheduled ahead.</p>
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