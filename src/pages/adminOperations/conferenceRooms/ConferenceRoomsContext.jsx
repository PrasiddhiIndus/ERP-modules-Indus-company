import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useAuth } from "../../../contexts/AuthContext";
import {
  cancelBooking as apiCancel,
  conferenceRoomsErrorMessage,
  countUnreadNotifications,
  createBooking as apiCreate,
  deleteRoom as apiDeleteRoom,
  extendBooking as apiExtend,
  getMyIdentity,
  listAllBookings,
  listBookableEmployees,
  listCalendarBookings,
  listMyBookings,
  listNotifications,
  listRooms,
  markNotificationsRead,
  resolveExtension as apiResolveExtension,
  setRoomStatus as apiSetRoomStatus,
  subscribeConferenceRooms,
  updateBooking as apiUpdate,
  upsertRoom as apiUpsertRoom,
  listFreeRoomsForSlot,
} from "./conferenceRoomsApi";
import {
  canManageConferenceRooms,
  canUseConferenceRooms,
} from "./conferenceRoomsPermissions";
import {
  blankBookingForm,
  canEditBooking,
  canExtendBooking,
  findClash,
  isMine,
  isOngoing,
  normalizeBooking,
  nowMinutes,
  todayStr,
} from "./conferenceRoomsUtils";

const ConferenceRoomsContext = createContext(null);

export function ConferenceRoomsProvider({ children }) {
  const { user, userProfile, accessibleModules } = useAuth();
  const userId = user?.id || null;
  const canUse = canUseConferenceRooms(userProfile, accessibleModules);
  const canManage = canManageConferenceRooms(userProfile);

  const today = useMemo(() => todayStr(), []);
  const [nowMins, setNowMins] = useState(() => nowMinutes());
  const [identity, setIdentity] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [myBookings, setMyBookings] = useState([]);
  const [allBookings, setAllBookings] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [editBookingId, setEditBookingId] = useState(null);
  const [selectedParticipants, setSelectedParticipants] = useState([]);
  const [bookingForm, setBookingForm] = useState(() => blankBookingForm(today));

  const showToast = useCallback((message) => {
    setToast({ id: Date.now(), message });
  }, []);

  const clearToast = useCallback(() => setToast(null), []);

  const refresh = useCallback(async () => {
    if (!canUse || !userId) {
      setLoading(false);
      return;
    }
    setRefreshing(true);
    setError(null);
    try {
      const [ident, roomRows, calBookings, mine, emps, notifs, unread] = await Promise.all([
        getMyIdentity(),
        listRooms(),
        listCalendarBookings(today),
        listMyBookings(),
        listBookableEmployees(),
        listNotifications(),
        countUnreadNotifications(),
      ]);
      setIdentity(ident);
      setRooms(roomRows);
      setBookings(calBookings.map(normalizeBooking));
      setMyBookings(mine.map(normalizeBooking));
      setEmployees(emps);
      setNotifications(notifs);
      setUnreadCount(unread);
      if (canManage || ident?.can_manage) {
        try {
          const all = await listAllBookings();
          setAllBookings(all.map(normalizeBooking));
        } catch {
          setAllBookings([]);
        }
      }
    } catch (err) {
      setError(conferenceRoomsErrorMessage(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [canUse, userId, today, canManage]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const t = setInterval(() => setNowMins(nowMinutes()), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!canUse) return undefined;
    return subscribeConferenceRooms(() => {
      void refresh();
    });
  }, [canUse, refresh]);

  // UI admin tabs follow Super Admin only (ignore legacy SQL can_manage until migration).
  const isAdmin = Boolean(canManage);

  const departments = useMemo(() => {
    const set = new Set();
    employees.forEach((e) => {
      const d = String(e.department || "").trim() || "Unassigned";
      set.add(d);
    });
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [employees]);

  const resetBookingForm = useCallback(() => {
    setEditBookingId(null);
    setSelectedParticipants([]);
    setBookingForm(blankBookingForm(today));
  }, [today]);

  const startEditBooking = useCallback(
    (id) => {
      const b =
        bookings.find((x) => x.id === id) ||
        myBookings.find((x) => x.id === id) ||
        allBookings.find((x) => x.id === id);
      if (!b) return;
      setEditBookingId(id);
      setSelectedParticipants((b.participants || []).map((p) => p.profile_id));
      setBookingForm({
        title: b.title,
        purpose: b.purpose || "",
        date: b.date,
        start: b.start,
        end: b.end,
        room: b.room,
        mayExtend: false,
      });
    },
    [bookings, myBookings, allBookings]
  );

  const saveBooking = useCallback(async () => {
    const F = bookingForm;
    const err = [];
    if (!F.title.trim()) err.push("Add a meeting title.");
    if (!selectedParticipants.length) err.push("Select at least one participant.");
    if (!F.room) err.push("Choose an available room.");
    if (err.length) return { ok: false, errors: err };

    try {
      let booking;
      if (editBookingId) {
        booking = normalizeBooking(
          await apiUpdate({
            id: editBookingId,
            roomId: F.room,
            date: F.date,
            start: F.start,
            end: F.end,
            title: F.title.trim(),
            purpose: F.purpose,
            participantIds: selectedParticipants,
          })
        );
        showToast("Booking updated");
        resetBookingForm();
        await refresh();
        return { ok: true, bookingId: booking.id, wasEdit: true, booking };
      }
      booking = normalizeBooking(
        await apiCreate({
          roomId: F.room,
          date: F.date,
          start: F.start,
          end: F.end,
          title: F.title.trim(),
          purpose: F.purpose,
          participantIds: selectedParticipants,
        })
      );
      showToast("Booking confirmed");
      resetBookingForm();
      await refresh();
      return { ok: true, bookingId: booking.id, wasEdit: false, booking };
    } catch (e) {
      return { ok: false, errors: [conferenceRoomsErrorMessage(e)] };
    }
  }, [bookingForm, selectedParticipants, editBookingId, resetBookingForm, refresh, showToast]);

  const cancelBooking = useCallback(
    async (id) => {
      try {
        await apiCancel(id);
        showToast("Booking cancelled");
        await refresh();
      } catch (e) {
        showToast(conferenceRoomsErrorMessage(e));
      }
    },
    [refresh, showToast]
  );

  const confirmExtensionDirect = useCallback(
    async (bookingId, mins) => {
      try {
        const res = await apiExtend(bookingId, mins);
        if (res?.conflict) {
          showToast(res.message || "Extension request sent");
          await refresh();
          return {
            ok: false,
            conflict: true,
            nextBooking: res.conflict_booking
              ? normalizeBooking(res.conflict_booking)
              : null,
            newEnd: res.new_end_time,
            mins: res.mins,
            requestId: res.extension_request_id,
          };
        }
        showToast(`Extended by ${mins} min · now ends ${res.new_end_time}`);
        await refresh();
        return { ok: true, newEnd: res.new_end_time };
      } catch (e) {
        return { ok: false, error: conferenceRoomsErrorMessage(e) };
      }
    },
    [refresh, showToast]
  );

  const requestExtension = useCallback(
    async (bookingId, mins) => confirmExtensionDirect(bookingId, mins),
    [confirmExtensionDirect]
  );

  const resolveExtension = useCallback(
    async (qid, act, val) => {
      try {
        const payload =
          act === "room"
            ? { roomId: val }
            : act === "time"
              ? { newStart: val }
              : {};
        await apiResolveExtension(qid, act, payload);
        showToast(
          act === "keep"
            ? "Extension declined"
            : act === "contact"
              ? "Message sent"
              : "Extension resolved"
        );
        await refresh();
        return { ok: true };
      } catch (e) {
        showToast(conferenceRoomsErrorMessage(e));
        return { ok: false };
      }
    },
    [refresh, showToast]
  );

  const saveRoom = useCallback(
    async (payload, roomId = null) => {
      try {
        await apiUpsertRoom({ ...payload, id: roomId });
        showToast(roomId ? "Room updated" : "Room added");
        await refresh();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: conferenceRoomsErrorMessage(e) };
      }
    },
    [refresh, showToast]
  );

  const setRoomStatus = useCallback(
    async (roomId, status) => {
      try {
        await apiSetRoomStatus(roomId, status);
        showToast("Room status updated");
        await refresh();
      } catch (e) {
        showToast(conferenceRoomsErrorMessage(e));
      }
    },
    [refresh, showToast]
  );

  const deleteRoom = useCallback(
    async (roomId) => {
      try {
        await apiDeleteRoom(roomId);
        showToast("Room deleted");
        await refresh();
        return { ok: true };
      } catch (e) {
        const msg = conferenceRoomsErrorMessage(e);
        showToast(msg);
        return { ok: false, error: msg };
      }
    },
    [refresh, showToast]
  );

  const markRead = useCallback(async () => {
    try {
      await markNotificationsRead();
      setUnreadCount(0);
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo(
    () => ({
      canUse,
      isAdmin,
      today,
      nowMins,
      identity,
      userId,
      rooms,
      bookings,
      myBookings,
      allBookings,
      employees,
      departments,
      notifications,
      unreadCount,
      loading,
      refreshing,
      error,
      toast,
      showToast,
      clearToast,
      refresh,
      markNotificationsRead: markRead,
      editBookingId,
      selectedParticipants,
      setSelectedParticipants,
      bookingForm,
      setBookingForm,
      resetBookingForm,
      startEditBooking,
      cancelBooking,
      saveBooking,
      confirmExtensionDirect,
      requestExtension,
      resolveExtension,
      findClash: (roomId, date, start, end, excludeId) =>
        findClash(roomId, date, start, end, bookings, excludeId),
      saveRoom,
      setRoomStatus,
      deleteRoom,
      listFreeRoomsForSlot,
      helpers: {
        isMine: (b) => isMine(b, userId),
        canEdit: (b) => canEditBooking(b, userId, isAdmin, today, nowMins),
        canExtend: (b) => canExtendBooking(b, userId, isAdmin, today, nowMins),
        isOngoing: (b) => isOngoing(b, today, nowMins),
      },
    }),
    [
      canUse,
      isAdmin,
      today,
      nowMins,
      identity,
      userId,
      rooms,
      bookings,
      myBookings,
      allBookings,
      employees,
      departments,
      notifications,
      unreadCount,
      loading,
      refreshing,
      error,
      toast,
      showToast,
      clearToast,
      refresh,
      markRead,
      editBookingId,
      selectedParticipants,
      bookingForm,
      resetBookingForm,
      startEditBooking,
      cancelBooking,
      saveBooking,
      confirmExtensionDirect,
      requestExtension,
      resolveExtension,
      saveRoom,
      setRoomStatus,
      deleteRoom,
    ]
  );

  return (
    <ConferenceRoomsContext.Provider value={value}>{children}</ConferenceRoomsContext.Provider>
  );
}

export function useConferenceRooms() {
  const ctx = useContext(ConferenceRoomsContext);
  if (!ctx) {
    throw new Error("useConferenceRooms must be used within ConferenceRoomsProvider");
  }
  return ctx;
}
