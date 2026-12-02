import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, X } from "lucide-react";
import { PrimaryButton, SectionCard } from "../../../components/erpUi";
import {
  CONFERENCE_ROOMS_APP_PATH,
  ROOM_STATUS,
} from "./conferenceRoomsConstants";
import { useConferenceRooms } from "./ConferenceRoomsContext";
import {
  formatDayLabel,
  fromMinutes,
  timeOptions,
  toMinutes,
} from "./conferenceRoomsUtils";
import { AlertBox, CrSecondaryButton } from "./components/CrShared";
import { BookingConfirmedModal } from "./components/BookingModals";

function deptOf(e) {
  return String(e?.department || "").trim() || "Unassigned";
}

export default function ConferenceRoomsBookPage() {
  const navigate = useNavigate();
  const {
    employees,
    departments,
    identity,
    userId,
    rooms,
    bookingForm: F,
    setBookingForm,
    selectedParticipants: sel,
    setSelectedParticipants,
    editBookingId,
    resetBookingForm,
    saveBooking,
    findClash,
    today,
  } = useConferenceRooms();

  const orgName = identity?.display_name || "You";
  const orgDept = identity?.department || "";

  const deptOptions = useMemo(() => {
    if (departments?.length) return departments;
    const set = new Set();
    employees.forEach((e) => set.add(deptOf(e)));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [departments, employees]);

  const [teamDept, setTeamDept] = useState(() => orgDept || "");
  const [wholeTeam, setWholeTeam] = useState(false);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [errors, setErrors] = useState([]);
  const [confirmed, setConfirmed] = useState(null);
  const [saving, setSaving] = useState(false);
  const searchRef = useRef(null);
  const pickerRef = useRef(null);

  useEffect(() => {
    if (!teamDept && orgDept) setTeamDept(orgDept);
  }, [orgDept, teamDept]);

  const need = sel.length + 1;

  const empById = (profileId) => employees.find((x) => x.profile_id === profileId);

  const teamMemberIds = useMemo(() => {
    if (!teamDept) return [];
    return employees
      .filter(
        (e) =>
          e.profile_id &&
          e.profile_id !== userId &&
          deptOf(e) === teamDept
      )
      .map((e) => e.profile_id);
  }, [employees, teamDept, userId]);

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) return [];
    const selected = new Set(sel);
    return employees
      .filter((e) => {
        if (!e.profile_id || e.profile_id === userId) return false;
        if (selected.has(e.profile_id)) return false;
        const name = String(e.display_name || "").toLowerCase();
        const dept = deptOf(e).toLowerCase();
        return name.includes(q) || dept.includes(q);
      })
      .slice(0, 12);
  }, [employees, query, sel, userId]);

  useEffect(() => {
    if (adding) {
      const t = setTimeout(() => searchRef.current?.focus(), 0);
      return () => clearTimeout(t);
    }
    setQuery("");
    return undefined;
  }, [adding]);

  useEffect(() => {
    if (!adding) return undefined;
    const onDoc = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) {
        setAdding(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [adding]);

  const mergeUnique = (base, ids) => {
    const next = new Set(base);
    ids.forEach((id) => {
      if (id && id !== userId) next.add(id);
    });
    return [...next];
  };

  const applyWholeTeam = (dept, checked, prevSel = sel) => {
    const members = employees
      .filter(
        (e) => e.profile_id && e.profile_id !== userId && deptOf(e) === dept
      )
      .map((e) => e.profile_id);
    if (checked) {
      return mergeUnique(prevSel, members);
    }
    const remove = new Set(members);
    return prevSel.filter((id) => !remove.has(id));
  };

  const onTeamDeptChange = (dept) => {
    if (wholeTeam && teamDept) {
      setSelectedParticipants((prev) => {
        const withoutOld = applyWholeTeam(teamDept, false, prev);
        return applyWholeTeam(dept, true, withoutOld);
      });
    }
    setTeamDept(dept);
    if (!dept) setWholeTeam(false);
  };

  const onWholeTeamChange = (checked) => {
    if (checked && !teamDept) return;
    setWholeTeam(checked);
    setSelectedParticipants((prev) => applyWholeTeam(teamDept, checked, prev));
    if (checked) setAdding(false);
  };

  const addParticipant = (profileId) => {
    if (!profileId || profileId === userId) return;
    setSelectedParticipants((prev) =>
      prev.includes(profileId) ? prev : [...prev, profileId]
    );
    setQuery("");
    searchRef.current?.focus();
  };

  const removeParticipant = (profileId) => {
    setSelectedParticipants((prev) => prev.filter((x) => x !== profileId));
    if (wholeTeam && teamMemberIds.includes(profileId)) {
      setWholeTeam(false);
    }
  };

  const roomRows = useMemo(() => {
    const valid = toMinutes(F.end) > toMinutes(F.start);
    if (!valid) return null;
    return rooms
      .map((r) => {
        let reason = null;
        if (r.status !== ROOM_STATUS.ACTIVE) {
          reason = "Deactivated";
        } else if (r.capacity < need) reason = `Too small · ${r.capacity} seats`;
        else reason = findClash(r.id, F.date, F.start, F.end, editBookingId);
        return { r, ok: !reason, reason };
      })
      .sort((a, b) => Number(b.ok) - Number(a.ok));
  }, [rooms, F, need, findClash, editBookingId]);

  const steps = [
    ["Participants", sel.length > 0],
    ["Details", Boolean(F.title.trim()) && toMinutes(F.end) > toMinutes(F.start)],
    ["Room", F.room != null],
  ];

  const onConfirm = async () => {
    setSaving(true);
    try {
      const res = await saveBooking();
      if (!res.ok) {
        setErrors(res.errors || ["Could not save booking"]);
        return;
      }
      setErrors([]);
      if (res.wasEdit) {
        navigate(`${CONFERENCE_ROOMS_APP_PATH}/my-bookings`);
        return;
      }
      setConfirmed(res.booking);
    } finally {
      setSaving(false);
    }
  };

  const endOpts = timeOptions(F.end);
  const startOpts = timeOptions(F.start);
  const teamCount = teamMemberIds.length;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-semibold text-ink lg:text-2xl">
            {editBookingId ? "Edit booking" : "Book a conference room"}
          </h2>
          <p className="type-meta text-ink-secondary">
            {editBookingId
              ? "Changes re-check room availability."
              : "Pick people, set the time, then choose an available room."}
          </p>
        </div>
        {editBookingId ? (
          <CrSecondaryButton
            onClick={() => {
              resetBookingForm();
              navigate(`${CONFERENCE_ROOMS_APP_PATH}/my-bookings`);
            }}
          >
            Discard changes
          </CrSecondaryButton>
        ) : null}
      </div>

      <div className="mb-4 flex flex-wrap gap-1.5">
        {steps.map(([label, done], i) => (
          <span
            key={label}
            className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium ${
              done ? "bg-success-soft text-success" : "bg-surface-sunken text-ink-muted"
            }`}
          >
            {i + 1} · {label}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.5fr_1fr]">
        <div className="space-y-4">
          <SectionCard
            title="1 · Participants"
            right={
              <span className="text-[12px] text-ink-muted">
                {sel.length} selected · {need} total
              </span>
            }
          >
            <div className="mb-3 rounded-xl bg-surface-sunken px-3.5 py-3">
              <small className="text-ink-muted">Organiser</small>
              <div className="mt-0.5">
                <b className="font-medium text-ink">{orgName}</b>
                {orgDept ? <span className="text-ink-muted"> · {orgDept}</span> : null}
              </div>
            </div>

            <div className="mb-3 grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_auto] sm:items-end">
              <label className="block text-[12.5px] font-medium text-ink-muted">
                Department / team
                <select
                  value={teamDept}
                  onChange={(e) => onTeamDeptChange(e.target.value)}
                  className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
                  aria-label="Select department or team"
                >
                  <option value="">Choose a team…</option>
                  {deptOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              <label
                className={`inline-flex h-10 items-center gap-2 rounded-control border px-3 text-[13px] ${
                  teamDept
                    ? "cursor-pointer border-border bg-surface text-ink"
                    : "cursor-not-allowed border-border bg-surface-sunken text-ink-muted"
                }`}
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--color-accent,#0f6b66)]"
                  checked={wholeTeam}
                  disabled={!teamDept || teamCount === 0}
                  onChange={(e) => onWholeTeamChange(e.target.checked)}
                />
                <span className="font-medium whitespace-nowrap">Select whole team</span>
              </label>
            </div>

            {teamDept ? (
              <p className="mb-3 text-[12px] text-ink-muted">
                {teamCount} active employee{teamCount === 1 ? "" : "s"} in {teamDept}
                {wholeTeam
                  ? " · entire team selected"
                  : " · tick the box to add everyone, or add people individually"}
              </p>
            ) : null}

            {sel.length ? (
              <ul className="mb-3 max-h-[min(280px,40vh)] divide-y divide-border overflow-y-auto overflow-x-hidden rounded-xl border border-border">
                {sel.map((pid) => {
                  const e = empById(pid);
                  return (
                    <li
                      key={pid}
                      className="flex min-w-0 items-center justify-between gap-2 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px] font-medium text-ink">
                          {e?.display_name || "Unknown"}
                        </p>
                        <p className="truncate text-[12px] text-ink-muted">
                          {e ? deptOf(e) : "—"}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${e?.display_name || "participant"}`}
                        onClick={() => removeParticipant(pid)}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-surface-sunken hover:text-critical"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mb-3 text-[13px] text-ink-muted">
                No participants yet. Select a whole team or add people individually.
              </p>
            )}

            <div ref={pickerRef} className="relative">
              {adding ? (
                <div>
                  <div className="flex items-center gap-2">
                    <input
                      ref={searchRef}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setAdding(false);
                        } else if (e.key === "Enter" && suggestions[0]) {
                          e.preventDefault();
                          addParticipant(suggestions[0].profile_id);
                        }
                      }}
                      placeholder="Type a name to search…"
                      className="h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
                      aria-label="Search employees"
                      aria-autocomplete="list"
                      aria-expanded={suggestions.length > 0}
                    />
                    <CrSecondaryButton onClick={() => setAdding(false)}>Done</CrSecondaryButton>
                  </div>
                  {query.trim() ? (
                    <ul
                      className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-border bg-surface shadow-lg"
                      role="listbox"
                    >
                      {suggestions.length ? (
                        suggestions.map((e) => (
                          <li key={e.profile_id} role="option">
                            <button
                              type="button"
                              className="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-surface-sunken"
                              onClick={() => addParticipant(e.profile_id)}
                            >
                              <span className="truncate text-[13.5px] font-medium text-ink">
                                {e.display_name}
                              </span>
                              <span className="shrink-0 truncate text-[12px] text-ink-muted">
                                {deptOf(e)}
                              </span>
                            </button>
                          </li>
                        ))
                      ) : (
                        <li className="px-3 py-2.5 text-[13px] text-ink-muted">No matches</li>
                      )}
                    </ul>
                  ) : (
                    <p className="mt-1.5 text-[12px] text-ink-muted">
                      Search across all departments
                    </p>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-control border border-dashed border-border px-2.5 text-xs font-medium text-accent hover:border-accent hover:bg-accent-soft/40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add participants
                </button>
              )}
            </div>
          </SectionCard>

          <SectionCard title="2 · Meeting details">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="sm:col-span-2 block text-[12.5px] font-medium text-ink-muted">
                Meeting title
                <input
                  value={F.title}
                  onChange={(e) => setBookingForm({ ...F, title: e.target.value })}
                  placeholder="e.g. Site audit follow-up"
                  className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
                />
              </label>
              <label className="sm:col-span-2 block text-[12.5px] font-medium text-ink-muted">
                Purpose
                <textarea
                  value={F.purpose}
                  onChange={(e) => setBookingForm({ ...F, purpose: e.target.value })}
                  placeholder="What decision or outcome is this meeting for?"
                  className="mt-1 min-h-[60px] w-full rounded-control border border-border bg-surface px-3 py-2 text-sm text-ink"
                />
              </label>
              <label className="sm:col-span-2 block text-[12.5px] font-medium text-ink-muted">
                Date
                <input
                  type="date"
                  min={today}
                  value={F.date}
                  onChange={(e) => setBookingForm({ ...F, date: e.target.value, room: null })}
                  className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
                />
              </label>
              <label className="block text-[12.5px] font-medium text-ink-muted">
                Start
                <select
                  value={F.start}
                  onChange={(e) => {
                    const start = e.target.value;
                    let end = F.end;
                    if (toMinutes(end) <= toMinutes(start)) {
                      end = fromMinutes(Math.min(toMinutes(start) + 60, 19 * 60));
                    }
                    setBookingForm({ ...F, start, end, room: null });
                  }}
                  className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
                >
                  {startOpts.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-[12.5px] font-medium text-ink-muted">
                End
                <select
                  value={F.end}
                  onChange={(e) => setBookingForm({ ...F, end: e.target.value, room: null })}
                  className="mt-1 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-ink"
                >
                  {endOpts.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sm:col-span-2 flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-surface px-3.5 py-3">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent,#0f6b66)]"
                  checked={Boolean(F.mayExtend)}
                  onChange={(e) =>
                    setBookingForm({ ...F, mayExtend: e.target.checked })
                  }
                />
                <span>
                  <span className="block text-[13.5px] font-medium text-ink">
                    Meeting may require an extension
                  </span>
                  <span className="mt-0.5 block text-[12.5px] text-ink-muted">
                    Marks that this meeting might need extra time. You can still request an
                    extension during the meeting as usual; conflict checks stay the same.
                  </span>
                </span>
              </label>
            </div>
          </SectionCard>
        </div>

        <div className="space-y-4">
          <SectionCard title="3 · Available rooms">
            <p className="mb-2 text-[13px] text-ink-muted">
              {formatDayLabel(F.date)} · {F.start}–{F.end} · needs {need} seats
            </p>
            {!roomRows ? (
              <AlertBox tone="error">End time must be after start time.</AlertBox>
            ) : (
              <div className="space-y-2">
                {roomRows.map(({ r, ok, reason }) => {
                  const on = F.room === r.id;
                  const fac = Array.isArray(r.facilities) ? r.facilities : [];
                  return (
                    <div
                      key={r.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 ${
                        on
                          ? "border-accent bg-accent-soft/40 shadow-[0_0_0_2px_rgba(15,107,102,.2)]"
                          : "border-border"
                      } ${ok ? "" : "opacity-70"}`}
                    >
                      <div>
                        <b className="font-medium text-ink">{r.name}</b>
                        <small className="block text-ink-muted">
                          {r.location} · {r.capacity} seats
                        </small>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {fac.map((f) => (
                            <span
                              key={f}
                              className="rounded-md bg-surface-sunken px-1.5 py-0.5 text-[11px] text-ink-muted"
                            >
                              {f}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {ok ? (
                          <>
                            <span className="erp-badge bg-success-soft text-success">Available</span>
                            <CrSecondaryButton
                              className={
                                on ? "border-accent bg-accent text-white hover:opacity-90" : ""
                              }
                              onClick={() => setBookingForm({ ...F, room: r.id })}
                            >
                              {on ? "Selected" : "Select"}
                            </CrSecondaryButton>
                          </>
                        ) : (
                          <span className="erp-badge bg-critical-soft text-critical">{reason}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </SectionCard>

          <SectionCard title="Confirm">
            {errors.length ? (
              <AlertBox tone="error" className="mb-3">
                {errors.map((e) => (
                  <div key={e}>{e}</div>
                ))}
              </AlertBox>
            ) : null}
            <div className="rounded-xl bg-surface-sunken p-3.5">
              <b className="font-medium text-ink">{F.title || "Untitled meeting"}</b>
              <div className="mt-1 text-[13px] text-ink-secondary">
                {formatDayLabel(F.date)} · {F.start}–{F.end}
                <br />
                {F.room != null
                  ? rooms.find((r) => r.id === F.room)?.name
                  : "No room selected"}
                <br />
                {sel.length} participant{sel.length === 1 ? "" : "s"} · {need} people total ·
                organiser {orgName}
                {F.mayExtend ? (
                  <>
                    <br />
                    <span className="text-warning">May require an extension</span>
                  </>
                ) : null}
              </div>
            </div>
            <PrimaryButton className="mt-3 h-9 w-full" onClick={onConfirm} disabled={saving}>
              {saving ? "Saving…" : editBookingId ? "Save changes" : "Confirm booking"}
            </PrimaryButton>
          </SectionCard>
        </div>
      </div>

      <BookingConfirmedModal
        booking={confirmed}
        open={Boolean(confirmed)}
        onClose={() => setConfirmed(null)}
        onViewMine={() => {
          setConfirmed(null);
          navigate(`${CONFERENCE_ROOMS_APP_PATH}/my-bookings`);
        }}
      />
    </div>
  );
}
