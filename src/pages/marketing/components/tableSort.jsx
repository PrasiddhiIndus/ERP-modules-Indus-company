import React from "react";

export function toggleSort(current, key) {
  if (current?.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: "asc" };
}

function blank(value) {
  return value == null || value === "" || value === "-";
}

export function sortRows(rows, sort, getValue) {
  if (!sort?.key) return rows;
  const dir = sort.dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const left = getValue(a, sort.key);
    const right = getValue(b, sort.key);
    const leftBlank = blank(left);
    const rightBlank = blank(right);
    if (leftBlank && rightBlank) return 0;
    if (leftBlank) return 1;
    if (rightBlank) return -1;
    if (typeof left === "number" && typeof right === "number") return (left - right) * dir;
    const leftDate = typeof left === "string" && /^\d{4}-\d{2}-\d{2}/.test(left) ? Date.parse(left) : NaN;
    const rightDate = typeof right === "string" && /^\d{4}-\d{2}-\d{2}/.test(right) ? Date.parse(right) : NaN;
    if (!Number.isNaN(leftDate) && !Number.isNaN(rightDate)) return (leftDate - rightDate) * dir;
    return String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: "base" }) * dir;
  });
}

function LineArrow({ dir }) {
  return (
    <svg viewBox="0 0 8 14" className="h-3.5 w-2" aria-hidden="true">
      {dir === "asc" ? (
        <path d="M4 13 V2 M4 2 L1.2 5 M4 2 L6.8 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        <path d="M4 1 V12 M4 12 L1.2 9 M4 12 L6.8 9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

function SortArrow({ dir, active, label, onPick }) {
  return (
    <button
      type="button"
      aria-label={`Sort ${label} ${dir === "asc" ? "ascending" : "descending"}`}
      aria-pressed={active}
      title={dir === "asc" ? `Sort ${label} ascending` : `Sort ${label} descending`}
      onClick={() => onPick(dir)}
      className={`flex h-[18px] w-[14px] items-center justify-center rounded-[3px] leading-none ${active ? "bg-purple-600 text-white" : "text-gray-400 hover:bg-gray-200 hover:text-gray-800"}`}
    >
      <LineArrow dir={dir} />
    </button>
  );
}

export function SortableTh({ label, column, sort, onSort, className = "", align = "left" }) {
  const active = sort?.key === column;
  return (
    <th className={className}>
      <span className={`inline-flex max-w-full items-center gap-1.5 ${align === "right" ? "w-full justify-end" : align === "center" ? "w-full justify-center" : "text-left"}`}>
        <span className="text-[11px] font-bold uppercase tracking-wider text-gray-800">{label}</span>
        <span className="inline-flex shrink-0 items-center gap-0.5">
          <SortArrow dir="asc" label={label} active={active && sort.dir === "asc"} onPick={(dir) => onSort({ key: column, dir })} />
          <SortArrow dir="desc" label={label} active={active && sort.dir === "desc"} onPick={(dir) => onSort({ key: column, dir })} />
        </span>
      </span>
    </th>
  );
}
