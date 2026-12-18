/**
 * Task Allotment → Access (Admin / Super Admin only).
 *
 * Per-tab user management for Dashboard, Task Register and Employee View, plus Task Allotment
 * L1 approvers. Everything here is enforced in the database (migration 20261211200000):
 *   * Tab mode "All" = everyone with Project Dashboard access (the default, unchanged behaviour).
 *   * Tab mode "Selected" = only users granted the tab. Admin / Super Admin always see every tab.
 *   * L1 = may allot / assign / edit tasks and approve change requests. Projects Department L1
 *     from Employee Master is included automatically; extra users can be granted here.
 * Users still need Project Dashboard access from User Management before they can be granted.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardList, LayoutDashboard, Plus, Search, ShieldCheck, Trash2, UserPlus, Users } from "lucide-react";
import {
  EmptyState,
  InlineAlert,
  LoadingBlock,
  Modal,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  TinyInput,
} from "../../../components/erpUi";
import { toast } from "../../../lib/toast";
import { fetchAccessOverview, grantAccess, revokeAccess, searchUsers, setTabMode } from "./taskAllotmentApi";
import { fmtDateTime } from "./taskLogic";
import { Avatar, Chip, Segmented } from "./ui";

export const ACCESS_TABS = [
  { tab: "dashboard", key: "tab:dashboard", label: "Dashboard", icon: LayoutDashboard, hint: "Metrics, attention list and charts." },
  { tab: "register", key: "tab:register", label: "Task Register", icon: ClipboardList, hint: "Task list and every task action (status, comments, approvals)." },
  { tab: "employees", key: "tab:employees", label: "Employee View", icon: Users, hint: "Workload per employee." },
];

const GRANT_LABEL = {
  "tab:dashboard": "Dashboard",
  "tab:register": "Task Register",
  "tab:employees": "Employee View",
  l1: "L1 Approver",
};

const MODE_OPTIONS = [
  { value: "all", label: "All with access" },
  { value: "selected", label: "Selected users" },
];

function UserRow({ g, onRemove, busy }) {
  return (
    <li className="flex items-center gap-2 py-1.5">
      <Avatar name={g.name} />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-ink-strong truncate">{g.name}</p>
        <p className="type-meta text-ink-muted truncate">
          {[g.role, g.team].filter(Boolean).join(" · ") || g.email || "—"}
        </p>
      </div>
      {!g.isActive ? <Chip label="Inactive" severity="warning" /> : !g.hasBaseAccess ? <Chip label="No Project access" severity="warning" /> : null}
      {onRemove ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onRemove(g)}
          className="p-1.5 rounded-control text-ink-muted hover:text-critical hover:bg-critical-soft disabled:opacity-50"
          title={`Remove ${g.name}`}
          aria-label={`Remove ${g.name}`}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      ) : null}
    </li>
  );
}

function AddUsersModal({ target, busy, onClose, onAdd }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState(() => new Set());
  const seq = useRef(0);
  const open = Boolean(target);

  useEffect(() => {
    if (!open) {
      setQ("");
      setRows(null);
      setErr("");
      setPicked(new Set());
      return undefined;
    }
    const id = ++seq.current;
    const timer = setTimeout(async () => {
      setErr("");
      try {
        const res = await searchUsers(q.trim());
        if (id === seq.current) setRows(res);
      } catch (e) {
        if (id === seq.current) {
          setRows([]);
          setErr(e.message);
        }
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [open, q]);

  const toggle = (id) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title={`Add users · ${GRANT_LABEL[target?.key] || ""}`}
      widthClass="max-w-xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <span className="type-meta text-ink-muted">{picked.size ? `${picked.size} selected` : "Select users"}</span>
          <div className="flex gap-2">
            <SecondaryButton onClick={onClose} disabled={busy}>Cancel</SecondaryButton>
            <PrimaryButton icon={Plus} disabled={busy || !picked.size} onClick={() => onAdd([...picked])}>
              {busy ? "Adding…" : `Add${picked.size ? ` ${picked.size}` : ""}`}
            </PrimaryButton>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
          <TinyInput type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search users by name or email" className="w-full pl-8" />
        </div>
        {err ? <InlineAlert tone="error">{err}</InlineAlert> : null}
        {rows === null ? (
          <LoadingBlock rows={4} />
        ) : rows.length ? (
          <ul className="border border-border rounded-control divide-y divide-divider max-h-[46vh] overflow-y-auto">
            {rows.map((u) => {
              const already = target?.existing?.has(u.userId);
              const disabled = already || !u.hasBaseAccess;
              return (
                <li key={u.userId}>
                  <label className={`flex items-center gap-3 px-3 py-2 ${disabled ? "opacity-60 cursor-default" : "cursor-pointer hover:bg-surface-sunken"}`}>
                    <input
                      type="checkbox"
                      checked={picked.has(u.userId) || Boolean(already)}
                      disabled={disabled}
                      onChange={() => toggle(u.userId)}
                      className="accent-[var(--accent)]"
                      aria-label={`Select ${u.name}`}
                    />
                    <Avatar name={u.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-medium text-ink-strong truncate">{u.name}</span>
                      <span className="block type-meta text-ink-muted truncate">{[u.email, u.role, u.team].filter(Boolean).join(" · ")}</span>
                    </span>
                    {already ? (
                      <Chip label="Already added" severity="neutral" />
                    ) : !u.hasBaseAccess ? (
                      <span title="Grant Project Dashboard access in User Management first.">
                        <Chip label="No Project access" severity="warning" />
                      </span>
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState title="No matching users" message="Try another name or email." />
        )}
        <p className="type-meta text-ink-muted">
          Only users with Project Dashboard access (User Management) can be added. Showing up to 50 matches.
        </p>
      </div>
    </Modal>
  );
}

export default function AccessView() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(null); // { key, existing:Set }
  const [confirm, setConfirm] = useState(null); // { g, key }

  const load = useCallback(async () => {
    try {
      setError("");
      setData(await fetchAccessOverview());
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn, title, msg) => {
    setBusy(true);
    try {
      const res = await fn();
      toast.success(title, typeof msg === "function" ? msg(res) : msg || "");
      await load();
      return true;
    } catch (e) {
      toast.error("Not saved", e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div className="space-y-2">
        <InlineAlert tone="error">{error}</InlineAlert>
        <SecondaryButton onClick={load}>Try again</SecondaryButton>
      </div>
    );
  }
  if (!data) return <LoadingBlock rows={6} />;

  const modeOf = (tab) => data.policies.find((p) => p.tab === tab)?.mode || "all";
  const grantsOf = (key) => data.grants.filter((g) => g.key === key);
  const openAdd = (key) => setAdding({ key, existing: new Set(grantsOf(key).map((g) => g.userId)) });
  const l1Grants = grantsOf("l1");

  return (
    <div className="space-y-3">
      <InlineAlert tone="info">
        Choose who can open each Task Allotment tab. “All with access” keeps today’s behaviour (everyone with Project Dashboard
        access). “Selected users” limits the tab to the people listed. Admin and Super Admin always see every tab. These rules are
        enforced by the database, not only hidden in the screen.
      </InlineAlert>

      <div className="grid gap-3 lg:grid-cols-3">
        {ACCESS_TABS.map((t) => {
          const mode = modeOf(t.tab);
          const users = grantsOf(t.key);
          const Icon = t.icon;
          return (
            <SectionCard
              key={t.tab}
              className="min-w-0"
              title={
                <span className="inline-flex items-center gap-1.5">
                  <Icon className="w-3.5 h-3.5 text-accent" aria-hidden /> {t.label}
                </span>
              }
              right={<Chip label={mode === "all" ? "Open" : `${users.length} user${users.length === 1 ? "" : "s"}`} severity={mode === "all" ? "success" : "info"} />}
            >
              <p className="type-meta text-ink-muted mb-2">{t.hint}</p>
              <Segmented
                options={MODE_OPTIONS}
                value={mode}
                onChange={(m) =>
                  m !== mode &&
                  run(() => setTabMode(t.tab, m), "Tab access saved", m === "all" ? `${t.label} is open to everyone with access.` : `${t.label} is limited to the users listed.`)
                }
                ariaLabel={`${t.label} access mode`}
              />
              <div className="mt-3">
                <div className="flex items-center justify-between mb-1">
                  <span className="type-caption text-ink-secondary">Granted users</span>
                  <button type="button" disabled={busy} onClick={() => openAdd(t.key)} className="type-meta text-accent hover:underline disabled:opacity-50 inline-flex items-center gap-1">
                    <UserPlus className="w-3 h-3" aria-hidden /> Add
                  </button>
                </div>
                {mode === "all" && users.length ? (
                  <p className="type-meta text-ink-muted mb-1">Kept for when the tab is switched to Selected users.</p>
                ) : null}
                {users.length ? (
                  <ul className="divide-y divide-divider max-h-[260px] overflow-y-auto">
                    {users.map((g) => (
                      <UserRow key={g.userId} g={g} busy={busy} onRemove={() => setConfirm({ g, key: t.key })} />
                    ))}
                  </ul>
                ) : (
                  <p className="type-meta text-ink-muted py-2">
                    {mode === "selected" ? "Nobody yet — only Admin / Super Admin can open this tab." : "No individual grants."}
                  </p>
                )}
              </div>
            </SectionCard>
          );
        })}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <SectionCard
          className="min-w-0"
          title={
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-accent" aria-hidden /> L1 Approvers
            </span>
          }
          right={
            <PrimaryButton icon={UserPlus} disabled={busy} onClick={() => openAdd("l1")}>
              Add L1
            </PrimaryButton>
          }
        >
          <p className="type-meta text-ink-muted mb-2">
            L1 users allot and assign tasks, edit them, request deletion of tasks they did not create, and approve or reject change requests.
            The task creator and Admin / Super Admin delete directly. Everyone else is view-only in Task Register (assignees still update their own tasks).
          </p>
          <h6 className="type-caption text-ink-secondary mt-2 mb-1">From Employee Master (Projects Department L1)</h6>
          {data.departmentL1.length ? (
            <ul className="divide-y divide-divider">
              {data.departmentL1.map((u) => (
                <li key={u.userId} className="flex items-center gap-2 py-1.5">
                  <Avatar name={u.name} />
                  <span className="text-xs text-ink-strong">{u.name}</span>
                  <span className="ml-auto"><Chip label="Automatic" severity="neutral" /></span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="type-meta text-ink-muted py-1">None found (or the Projects L1 mapping is not installed).</p>
          )}
          <h6 className="type-caption text-ink-secondary mt-3 mb-1">Granted here</h6>
          {l1Grants.length ? (
            <ul className="divide-y divide-divider">
              {l1Grants.map((g) => (
                <UserRow key={g.userId} g={g} busy={busy} onRemove={() => setConfirm({ g, key: "l1" })} />
              ))}
            </ul>
          ) : (
            <p className="type-meta text-ink-muted py-1">No extra L1 users. Admin and Super Admin are always L1.</p>
          )}
        </SectionCard>

        <SectionCard className="min-w-0" title="Recent Access Changes">
          {data.recent.length ? (
            <ul className="divide-y divide-divider max-h-[360px] overflow-y-auto">
              {data.recent.map((r) => (
                <li key={r.id} className="py-1.5">
                  <p className="text-xs text-ink-strong">
                    {r.action === "tab_mode_changed"
                      ? `${GRANT_LABEL[r.field] || r.field}: ${r.old_value === "all" ? "All" : "Selected"} → ${r.new_value === "all" ? "All" : "Selected"}`
                      : `${r.action === "access_granted" ? "Granted" : "Removed"} ${GRANT_LABEL[r.field] || r.field} — ${r.new_value || r.old_value || ""}`}
                  </p>
                  <p className="type-meta text-ink-muted">{r.actor_name || "System"} · {fmtDateTime(r.created_at)}</p>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No changes yet" message="Access changes are recorded here and in the audit trail." />
          )}
        </SectionCard>
      </div>

      <AddUsersModal
        target={adding}
        busy={busy}
        onClose={() => setAdding(null)}
        onAdd={async (ids) => {
          const ok = await run(() => grantAccess(ids, adding.key), "Access granted", (n) =>
            n ? `${n} user${n === 1 ? "" : "s"} added to ${GRANT_LABEL[adding.key]}.` : "They already had it."
          );
          if (ok) setAdding(null);
        }}
      />

      <Modal
        open={Boolean(confirm)}
        onClose={busy ? () => {} : () => setConfirm(null)}
        title="Remove access"
        footer={
          <div className="flex justify-end gap-2 w-full">
            <SecondaryButton onClick={() => setConfirm(null)} disabled={busy}>Cancel</SecondaryButton>
            <PrimaryButton
              icon={Trash2}
              disabled={busy}
              onClick={async () => {
                const ok = await run(() => revokeAccess(confirm.g.userId, confirm.key), "Access removed", `${confirm.g.name} no longer has ${GRANT_LABEL[confirm.key]}.`);
                if (ok) setConfirm(null);
              }}
            >
              Remove
            </PrimaryButton>
          </div>
        }
      >
        {confirm ? (
          <p className="text-xs text-ink-secondary">
            Remove <span className="font-medium text-ink-strong">{confirm.g.name}</span> from {GRANT_LABEL[confirm.key]}? Their tasks and
            history are not changed.
          </p>
        ) : null}
      </Modal>
    </div>
  );
}
