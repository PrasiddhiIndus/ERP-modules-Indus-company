import React from "react";
import { StatusChip } from "../../../components/erpUi";
import { APPROVAL_LABEL } from "./constants";
import { APPROVAL_SEVERITY, PERF_SEVERITY, PRIORITY_SEVERITY, STATUS_SEVERITY } from "./taskLogic";

/** StatusChip covers info/warning/critical/neutral; success uses the same token pattern. */
export function Chip({ label, severity }) {
  if (severity === "success") {
    return (
      <span className="erp-badge inline-flex items-center border bg-success-soft text-success border-success-border whitespace-nowrap">
        {label}
      </span>
    );
  }
  return <StatusChip label={label} severity={severity} />;
}

export function StatusBadge({ status }) {
  return <Chip label={status} severity={STATUS_SEVERITY[status] || "neutral"} />;
}

export function PriorityBadge({ prio }) {
  return <Chip label={prio} severity={PRIORITY_SEVERITY[prio] || "neutral"} />;
}

export function PerfBadge({ perf }) {
  if (!perf) return <span className="text-ink-disabled">—</span>;
  return <Chip label={perf} severity={PERF_SEVERITY[perf] || "info"} />;
}

export function ApprovalBadge({ approval }) {
  if (!approval || approval === "none") return null;
  return <Chip label={APPROVAL_LABEL[approval]} severity={APPROVAL_SEVERITY[approval] || "info"} />;
}

/** Status + approval shown together, e.g. "Completed · Awaiting approval". */
export function StatusCell({ task }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <StatusBadge status={task.status} />
      <ApprovalBadge approval={task.approval} />
    </span>
  );
}

export function AckSummary({ task }) {
  const n = task.assignees.length;
  const done = task.assignees.filter((a) => a.acknowledgedAt).length;
  if (n && done === n) return <Chip label="Acknowledged" severity="success" />;
  return <Chip label={`Ack ${done}/${n}`} severity={done ? "info" : "warning"} />;
}

/** Field label in the ERP mono-caption style, wrapping a control. */
export function FilterField({ label, children, className = "" }) {
  return (
    <label className={`flex flex-col gap-1 min-w-0 ${className}`.trim()}>
      <span className="type-mono-caption text-ink-muted">{label}</span>
      {children}
    </label>
  );
}

/** Compact KPI tile (denser than KpiTile, same tokens). */
export function StatTile({ label, value, sub, tone = "", onClick, active = false }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={`text-left min-w-0 rounded-card border bg-surface px-3.5 py-2.5 shadow-card transition-[border-color,box-shadow] duration-theme ${
        active ? "border-accent" : "border-border/80"
      } ${onClick ? "cursor-pointer hover:border-accent-border hover:shadow-card-hover" : ""}`}
    >
      <p className="type-mono-caption text-ink-muted truncate">{label}</p>
      <p className={`text-[20px] leading-tight font-mono tabular-nums mt-1 ${tone || "text-ink-strong"}`}>{value}</p>
      {sub ? <p className="type-meta text-ink-muted mt-0.5 truncate">{sub}</p> : null}
    </Tag>
  );
}

export function Avatar({ name }) {
  const initials = String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
  return (
    <span
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent text-[10px] font-semibold border border-accent-border"
      aria-hidden
    >
      {initials}
    </span>
  );
}

/** Pending change request on a task (status change of a Completed task, or deletion). */
export function RequestBadge({ request }) {
  if (!request) return null;
  const label = request.kind === "deletion" ? "Deletion pending L1" : `→ ${request.toStatus} pending L1`;
  return <Chip label={label} severity={request.kind === "deletion" ? "critical" : "info"} />;
}

/**
 * Module tab navigation — same chrome as Recruitment section tabs
 * (RecruitmentLayout primary nav): accent pill when active, muted hover when not.
 */
export function TabNav({ tabs, value, onChange }) {
  return (
    <nav
      className="flex gap-1 overflow-x-auto rounded-lg border border-border bg-surface p-1.5 shadow-card"
      role="tablist"
      aria-label="Task Allotment sections"
    >
      {tabs.map((t) => {
        const on = value === t.key;
        const Icon = t.icon;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={on}
            aria-current={on ? "page" : undefined}
            onClick={() => onChange(t.key)}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-border ${
              on ? "bg-accent text-white" : "text-ink-secondary hover:bg-surface-sunken hover:text-ink"
            }`}
          >
            {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
            <span className="whitespace-nowrap">{t.label}</span>
            {t.count != null && t.count !== 0 ? (
              <span
                className={
                  t.countTone === "warning"
                    ? "ml-0.5 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-warning px-1 text-[10px] font-semibold leading-4 text-white"
                    : on
                      ? "ml-0.5 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-white/20 px-1 text-[10px] font-semibold leading-4 text-white"
                      : "ml-0.5 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-surface-sunken px-1 text-[10px] font-semibold leading-4 text-ink-secondary"
                }
                title={t.countTitle || ""}
              >
                {t.count > 99 ? "99+" : t.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}

/** KPI card with icon, value, caption and an optional share bar. */
export function MetricCard({ icon: Icon, label, value, sub, tone = "text-ink-strong", bar = null, barColor, onClick, active = false }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={`group text-left min-w-0 rounded-card border bg-surface px-3 py-2.5 shadow-card transition-[border-color,box-shadow] duration-theme ${
        active ? "border-accent" : "border-border/80"
      } ${onClick ? "cursor-pointer hover:border-accent-border hover:shadow-card-hover" : ""}`}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="type-mono-caption text-ink-muted truncate">{label}</p>
        {Icon ? <Icon className={`w-3.5 h-3.5 shrink-0 ${tone === "text-ink-strong" ? "text-ink-muted" : tone}`} aria-hidden /> : null}
      </div>
      <p className={`text-[22px] leading-tight font-mono tabular-nums mt-1 ${tone}`}>{value}</p>
      {bar != null ? (
        <div className="mt-1.5 h-1 rounded-full bg-surface-sunken overflow-hidden" aria-hidden>
          <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, bar))}%`, background: barColor || "var(--accent)" }} />
        </div>
      ) : null}
      {sub ? <p className="type-meta text-ink-muted mt-1 truncate">{sub}</p> : null}
    </Tag>
  );
}

/** Compact segmented chip group for quick views. */
export function Segmented({ options, value, onChange, ariaLabel }) {
  return (
    <div className="inline-flex flex-wrap gap-1" role="group" aria-label={ariaLabel}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value || "all"}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors duration-theme ${
              on ? "border-accent bg-accent-soft text-accent font-medium" : "border-border bg-surface text-ink-secondary hover:border-accent-border"
            }`}
          >
            {o.label}
            {o.count != null ? <span className="type-num opacity-80">{o.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Person shown by name and designation only (employee codes are never displayed). */
export function PersonName({ name, designation, onClick }) {
  const body = (
    <>
      <Avatar name={name} />
      <span className="min-w-0">
        <span className={`block truncate font-medium ${onClick ? "text-accent group-hover:underline" : "text-ink-strong"} text-xs`}>{name}</span>
        <span className="block type-meta text-ink-muted truncate">{designation || "—"}</span>
      </span>
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="group flex items-center gap-2 text-left min-w-0">
      {body}
    </button>
  ) : (
    <span className="flex items-center gap-2 min-w-0">{body}</span>
  );
}
