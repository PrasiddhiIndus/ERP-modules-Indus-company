import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PrimaryButton, StatusChip } from "../../../components/erpUi";
import {
  CONFERENCE_ROOMS_APP_PATH,
  LIFECYCLE,
} from "./conferenceRoomsConstants";
import { useConferenceRooms } from "./ConferenceRoomsContext";
import { bookingLifecycle } from "./conferenceRoomsUtils";
import {
  BookingDetailModal,
  CancelBookingModal,
  ExtendMeetingModal,
} from "./components/BookingModals";
import {
  BookingMeta,
  BookingStatusChip,
  CrDangerButton,
  CrSecondaryButton,
} from "./components/CrShared";

const TABS = [
  [LIFECYCLE.UPCOMING, "Upcoming"],
  [LIFECYCLE.COMPLETED, "Completed"],
  [LIFECYCLE.CANCELLED, "Cancelled"],
];

export default function ConferenceRoomsMyBookingsPage() {
  const navigate = useNavigate();
  const {
    myBookings,
    userId,
    today,
    nowMins,
    helpers,
    cancelBooking,
    startEditBooking,
  } = useConferenceRooms();
  const [tab, setTab] = useState(LIFECYCLE.UPCOMING);
  const [detailId, setDetailId] = useState(null);
  const [cancelId, setCancelId] = useState(null);
  const [extendId, setExtendId] = useState(null);

  const all = useMemo(
    () =>
      myBookings.map((b) => ({
        b,
        s: bookingLifecycle(b, today, nowMins),
      })),
    [myBookings, today, nowMins]
  );

  const list = useMemo(() => {
    const rows = all.filter((x) => x.s === tab);
    rows.sort((a, c) =>
      tab === LIFECYCLE.COMPLETED
        ? `${c.b.date}${c.b.start}`.localeCompare(`${a.b.date}${a.b.start}`)
        : `${a.b.date}${a.b.start}`.localeCompare(`${c.b.date}${c.b.start}`)
    );
    return rows;
  }, [all, tab]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-semibold text-ink lg:text-2xl">My bookings</h2>
          <p className="type-meta text-ink-secondary">
            Meetings you organise or are invited to
          </p>
        </div>
        <PrimaryButton
          className="h-8 px-2.5 text-xs"
          onClick={() => navigate(`${CONFERENCE_ROOMS_APP_PATH}/book`)}
        >
          + New booking
        </PrimaryButton>
      </div>

      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`-mb-px shrink-0 border-b-2 px-3.5 py-2.5 text-[14px] font-semibold whitespace-nowrap ${
              tab === k
                ? "border-accent text-accent"
                : "border-transparent text-ink-muted"
            }`}
          >
            {label} ({all.filter((x) => x.s === k).length})
          </button>
        ))}
      </div>

      {list.length ? (
        <div className="space-y-3">
          {list.map(({ b, s }) => (
            <div
              key={b.id}
              className="rounded-[14px] border border-border bg-surface p-4 shadow-card sm:p-[18px]"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h4 className="text-[15px] font-semibold text-ink sm:text-base">{b.title}</h4>
                  <p className="text-[13px] text-ink-secondary">
                    {b.purpose || "No purpose added"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {b.ext ? (
                    <StatusChip label={`+${b.ext} min`} severity="info" />
                  ) : null}
                  {b.pend ? (
                    <StatusChip label="Extension pending" severity="warning" />
                  ) : null}
                  <BookingStatusChip status={s} />
                  <StatusChip
                    label={b.organiser_id === userId ? "Organiser" : "Invitee"}
                    severity="neutral"
                  />
                </div>
              </div>
              <BookingMeta booking={b} />
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                {helpers.canExtend(b) ? (
                  <CrSecondaryButton onClick={() => setExtendId(b.id)}>
                    Extend meeting
                  </CrSecondaryButton>
                ) : null}
                <CrSecondaryButton onClick={() => setDetailId(b.id)}>Details</CrSecondaryButton>
                {helpers.canEdit(b) ? (
                  <>
                    <CrSecondaryButton
                      onClick={() => {
                        startEditBooking(b.id);
                        navigate(`${CONFERENCE_ROOMS_APP_PATH}/book`);
                      }}
                    >
                      Edit
                    </CrSecondaryButton>
                    <CrDangerButton onClick={() => setCancelId(b.id)}>
                      Cancel booking
                    </CrDangerButton>
                  </>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-card border border-border bg-surface p-6 text-[13px] text-ink-muted shadow-card">
          No {tab} bookings.
        </div>
      )}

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