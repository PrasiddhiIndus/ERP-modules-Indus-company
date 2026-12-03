import React, { useState } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import {
  Bell,
  CalendarDays,
  LayoutDashboard,
  PlusCircle,
  Settings2,
} from "lucide-react";
import { LoadingBlock, PageTaskHeader } from "../../../components/erpUi";
import { CONFERENCE_ROOMS_APP_PATH } from "./conferenceRoomsConstants";
import {
  ConferenceRoomsProvider,
  useConferenceRooms,
} from "./ConferenceRoomsContext";
import { fromMinutes } from "./conferenceRoomsUtils";
import { DemoToast } from "./components/CrShared";
import { NotificationsModal } from "./components/BookingModals";

const TABS = [
  {
    to: `${CONFERENCE_ROOMS_APP_PATH}/dashboard`,
    label: "Dashboard",
    short: "Home",
    icon: LayoutDashboard,
    title: "Conference rooms",
    subtitle: "Live availability and room calendars.",
  },
  {
    to: `${CONFERENCE_ROOMS_APP_PATH}/book`,
    label: "Book a room",
    short: "Book",
    icon: PlusCircle,
    title: "Book a conference room",
    subtitle: "Choose people, time and an available room.",
  },
  {
    to: `${CONFERENCE_ROOMS_APP_PATH}/my-bookings`,
    label: "My bookings",
    short: "Mine",
    icon: CalendarDays,
    title: "My bookings",
    subtitle: "Meetings you organise or join.",
  },
  {
    to: `${CONFERENCE_ROOMS_APP_PATH}/admin`,
    label: "Rooms & admin",
    short: "Admin",
    icon: Settings2,
    title: "Rooms & admin",
    subtitle: "Manage rooms and all bookings (Super Admin only).",
    adminOnly: true,
  },
];

function ConferenceRoomsShell() {
  const { pathname } = useLocation();
  const {
    canUse,
    isAdmin,
    unreadCount,
    loading,
    error,
    identity,
    nowMins,
    today,
  } = useConferenceRooms();
  const [notifOpen, setNotifOpen] = useState(false);

  if (!canUse) {
    return (
      <div className="mx-auto mt-16 max-w-lg space-y-3 rounded-xl border border-warning-border bg-warning-soft px-5 py-6 text-center">
        <h1 className="text-lg font-semibold text-warning">Access restricted</h1>
        <p className="text-sm leading-relaxed text-warning">
          Your account is inactive. Contact an administrator if you need Conference Rooms access.
        </p>
        <Link
          to="/app/settings"
          className="erp-btn-primary inline-flex h-9 items-center rounded-control px-3.5 text-xs font-semibold"
        >
          Back
        </Link>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <p className="type-meta text-ink-muted">Loading conference rooms…</p>
        <LoadingBlock rows={5} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-card border border-critical-border bg-critical-soft px-4 py-5 text-sm text-critical">
        {error}
      </div>
    );
  }

  const tabs = TABS.filter((t) => !t.adminOnly || isAdmin);
  const active = tabs.find((t) => pathname.startsWith(t.to)) || tabs[0];

  if (pathname.startsWith(`${CONFERENCE_ROOMS_APP_PATH}/admin`) && !isAdmin) {
    return <Navigate to={`${CONFERENCE_ROOMS_APP_PATH}/dashboard`} replace />;
  }

  return (
    <div className="space-y-4 pb-24 lg:pb-2">
      <PageTaskHeader title={active.title} subtitle={active.subtitle}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="hidden text-[12px] text-ink-muted sm:inline">
            {identity?.display_name || "You"} · {fromMinutes(nowMins)} IST · {today}
          </span>
          <button
            type="button"
            onClick={() => setNotifOpen(true)}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-control border border-border bg-surface px-2.5 text-xs font-medium text-ink transition-colors hover:bg-surface-sunken"
          >
            <Bell className="h-3.5 w-3.5" />
            Alerts
            {unreadCount > 0 ? (
              <span className="erp-badge bg-critical-soft text-critical">{unreadCount}</span>
            ) : null}
          </button>
        </div>
      </PageTaskHeader>

      <nav
        className="-mx-1 hidden gap-1 overflow-x-auto border-b border-border px-1 lg:flex [scrollbar-width:none]"
        aria-label="Conference room pages"
      >
        {tabs.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              `-mb-px inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-[13.5px] font-medium transition-colors ${
                isActive
                  ? "border-accent text-accent"
                  : "border-transparent text-ink-secondary hover:border-border hover:text-ink"
              }`
            }
          >
            <Icon className="h-4 w-4" aria-hidden />
            {label}
          </NavLink>
        ))}
      </nav>

      <Outlet />

      <nav
        className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-surface px-1 pb-[max(6px,env(safe-area-inset-bottom))] pt-1.5 shadow-[0_-6px_20px_rgba(15,29,28,.06)] lg:hidden"
        aria-label="Conference room mobile nav"
      >
        {tabs.map(({ to, short, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              `flex flex-1 flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-semibold ${
                isActive ? "bg-accent-soft text-accent" : "text-ink-muted"
              }`
            }
          >
            <Icon className="h-5 w-5" />
            {short}
          </NavLink>
        ))}
        <button
          type="button"
          onClick={() => setNotifOpen(true)}
          className="flex flex-1 flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-semibold text-ink-muted"
        >
          <Bell className="h-5 w-5" />
          Alerts
        </button>
      </nav>

      <NotificationsModal open={notifOpen} onClose={() => setNotifOpen(false)} />
      <DemoToast />
    </div>
  );
}

export default function ConferenceRoomsLayout() {
  return (
    <ConferenceRoomsProvider>
      <ConferenceRoomsShell />
    </ConferenceRoomsProvider>
  );
}
