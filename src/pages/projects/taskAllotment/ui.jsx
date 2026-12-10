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
