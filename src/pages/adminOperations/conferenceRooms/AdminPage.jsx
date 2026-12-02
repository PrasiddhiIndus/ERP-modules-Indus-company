import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Pencil, Trash2 } from "lucide-react";
import {
  DenseTable,
  PrimaryButton,
  TinySelect,
} from "../../../components/erpUi";
import {
  BOOKING_STATUS,
  CONFERENCE_ROOMS_APP_PATH,
  ROOM_STATUS,
} from "./conferenceRoomsConstants";
import { useConferenceRooms } from "./ConferenceRoomsContext";
import {
  bookingLifecycle,
  formatDayLabel,
  roomName,
  toMinutes,
} from "./conferenceRoomsUtils";
import {
  CancelBookingModal,
  DeleteRoomModal,
  RoomFormModal,
} from "./components/BookingModals";
import {
  BookingStatusChip,
  CrDangerButton,
  CrSecondaryButton,
} from "./components/CrShared";

const TABS = [
  ["rooms", "Rooms"],
  ["dept", "Department activity"],
  ["all", "All bookings"],
];

function organiserDept(booking) {
  if (booking.organiser_department) return booking.organiser_department;
  return "—";
}

export default function ConferenceRoomsAdminPage() {
  const navigate = useNavigate();
  const {
    rooms,
    allBookings,
    departments,
    today,
    nowMins,
    helpers,
    setRoomStatus,
    deleteRoom,
    cancelBooking,
    startEditBooking,
  } = useConferenceRooms();

  const [tab, setTab] = useState("rooms");
  const [roomFormId, setRoomFormId] = useState(undefined);
  const [deleteRoomId, setDeleteRoomId] = useState(null);
  const [cancelId, setCancelId] = useState(null);

  const deptRows = useMemo(() => {
    return departments.map((d) => {
      const ok = allBookings.filter(
        (b) => b.st === BOOKING_STATUS.OK && organiserDept(b) === d
      );
      const can = allBookings.filter(
        (b) => b.st === BOOKING_STATUS.CANCELLED && organiserDept(b) === d
      );
      return {
        d,
        n: ok.length,
        c: can.length,
        h: ok.reduce((a, b) => a + (toMinutes(b.end) - toMinutes(b.start)), 0) / 60,
        p: ok.reduce((a, b) => a + (b.participants || []).length + 1, 0),
      };
    });
  }, [departments, allBookings]);

  const maxBookings = Math.max(1, ...deptRows.map((r) => r.n));

  const sortedAll = useMemo(
    () =>
      [...allBookings].sort((a, b) =>
        `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`)
      ),
    [allBookings]
  );

  return (
    <div>
      <div className="mb-4">
        <h2 className="text-[22px] font-semibold text-ink lg:text-2xl">Rooms & admin</h2>
        <p className="type-meta text-ink-secondary">Manage rooms and all bookings</p>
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
            {label}
          </button>
        ))}
      </div>

      {tab === "rooms" ? (
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] text-ink-muted">
              Availability is set per room. Deactivated rooms are hidden from booking.
            </span>
            <PrimaryButton className="h-8 px-2.5 text-xs" onClick={() => setRoomFormId(null)}>
              + Add room
            </PrimaryButton>
          </div>
          <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
            <table className="w-full border-collapse text-[13.5px]">
              <thead>
                <tr className="bg-surface-sunken text-left text-[12px] font-semibold uppercase tracking-wide text-ink-muted">
                  <th className="px-4 py-3">Room</th>
                  <th className="px-4 py-3">Location</th>
                  <th className="px-4 py-3">Capacity</th>
                  <th className="px-4 py-3">Facilities</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {rooms.map((r) => {
                  const fac = Array.isArray(r.facilities) ? r.facilities : [];
                  return (
                    <tr key={r.id} className="border-t border-border hover:bg-surface-sunken/50">
                      <td className="px-4 py-3 font-medium text-ink">{r.name}</td>
                      <td className="px-4 py-3 text-ink-secondary">{r.location}</td>
                      <td className="px-4 py-3">{r.capacity}</td>
                      <td className="px-4 py-3 text-ink-secondary">{fac.join(", ")}</td>
                      <td className="px-4 py-3">
                        <TinySelect
                          value={r.status}
                          onChange={(e) => void setRoomStatus(r.id, e.target.value)}
                        >
                          <option value={ROOM_STATUS.ACTIVE}>Active</option>
                          <option value={ROOM_STATUS.INACTIVE}>Deactivated</option>
                        </TinySelect>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <CrSecondaryButton onClick={() => setRoomFormId(r.id)}>
                            <Pencil className="h-3.5 w-3.5" aria-hidden />
                            Edit
                          </CrSecondaryButton>
                          <CrDangerButton
                            aria-label={`Delete ${r.name}`}
                            title="Delete room"
                            onClick={() => setDeleteRoomId(r.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden />
                            Delete
                          </CrDangerButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {tab === "dept" ? (
        <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
          <table className="w-full border-collapse text-[13.5px]">
            <thead>
              <tr className="bg-surface-sunken text-left text-[12px] font-semibold uppercase tracking-wide text-ink-muted">
                <th className="px-4 py-3">Department (organiser)</th>
                <th className="px-4 py-3">Bookings</th>
                <th className="px-4 py-3">Cancelled</th>
                <th className="px-4 py-3">Hours</th>
                <th className="px-4 py-3">Attendee slots</th>
                <th className="w-[22%] px-4 py-3">Activity</th>
              </tr>
            </thead>
            <tbody>
              {deptRows.length ? (
                deptRows.map((r) => (
                  <tr key={r.d} className="border-t border-border">
                    <td className="px-4 py-3">{r.d}</td>
                    <td className="px-4 py-3">{r.n}</td>
                    <td className="px-4 py-3">{r.c}</td>
                    <td className="px-4 py-3">{r.h.toFixed(1)}</td>
                    <td className="px-4 py-3">{r.p}</td>
                    <td className="px-4 py-3">
                      <div className="h-2 min-w-[120px] overflow-hidden rounded-full bg-surface-sunken">
                        <i
                          className="block h-full bg-accent"
                          style={{ width: `${(r.n / maxBookings) * 100}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-ink-muted">
                    No department data yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "all" ? (
        <DenseTable
          rowKey="id"
          rows={sortedAll}
          columns={[
            {
              key: "date",
              label: "Date",
              render: (row) => formatDayLabel(row.date),
            },
            {
              key: "time",
              label: "Time",
              render: (row) => `${row.start}–${row.end}`,
            },
            { key: "title", label: "Meeting" },
            {
              key: "room",
              label: "Room",
              render: (row) => roomName(rooms, row.room),
            },
            {
              key: "org",
              label: "Organiser",
              render: (row) => row.organiser_display_name || "—",
            },
            {
              key: "status",
              label: "Status",
              render: (row) => (
                <BookingStatusChip status={bookingLifecycle(row, today, nowMins)} />
              ),
            },
            {
              key: "acts",
              label: "",
              render: (row) =>
                helpers.canEdit(row) ? (
                  <div className="flex flex-wrap gap-2">
                    <CrSecondaryButton
                      onClick={(e) => {
                        e.stopPropagation();
                        startEditBooking(row.id);
                        navigate(`${CONFERENCE_ROOMS_APP_PATH}/book`);
                      }}
                    >
                      Edit
                    </CrSecondaryButton>
                    <CrDangerButton
                      onClick={(e) => {
                        e.stopPropagation();
                        setCancelId(row.id);
                      }}
                    >
                      Cancel
                    </CrDangerButton>
                  </div>
                ) : null,
            },
          ]}
        />
      ) : null}

      <RoomFormModal
        open={roomFormId !== undefined}
        roomId={roomFormId}
        onClose={() => setRoomFormId(undefined)}
      />
      <DeleteRoomModal
        roomId={deleteRoomId}
        open={Boolean(deleteRoomId)}
        onClose={() => setDeleteRoomId(null)}
        onConfirm={(id) => {
          void deleteRoom(id).then((res) => {
            if (res?.ok) setDeleteRoomId(null);
          });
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
    </div>
  );
}