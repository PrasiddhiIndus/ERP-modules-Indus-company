import React from "react";

/** Shared marketing table header classes — same look as Client Master / DenseTable. */
export const MK_TH = "erp-dense-header-cell px-2.5 py-2 text-left align-middle";
export const MK_TH_CENTER = "erp-dense-header-cell px-2.5 py-2 text-center align-middle";
export const MK_TH_SR =
  "erp-dense-header-cell px-1.5 py-2 text-center align-middle normal-case tracking-normal w-[3.25rem] min-w-[3.25rem] max-w-[3.25rem]";
export const MK_TH_ACTIONS = "erp-dense-header-cell px-2.5 py-2 text-center align-middle";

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

/** Billing-style stacked ▲▼ indicators (same size and colours as invoice tables). */
function SortIndicator({ active, direction }) {
  const ascActive = active && direction === "asc";
  const descActive = active && direction === "desc";
  return (
    <span
      className="inline-flex flex-col items-center justify-center gap-0 leading-[0.65] ml-1.5 text-[9px] align-middle shrink-0"
      aria-hidden="true"
    >
      <span className={ascActive ? "text-emerald-400" : "text-slate-300"}>▲</span>
      <span className={descActive ? "text-rose-400" : "text-slate-300"}>▼</span>
    </span>
  );
}

/**
 * Sortable header cell for marketing DenseTable / tables.
 * Matches billing pages: mono caption label + stacked ▲▼ arrows.
 */
export function SortableTh({ label, column, sort, onSort, className = "", align = "left", as = "th" }) {
  const active = sort?.key === column;
  const Wrapper = as === "div" ? "div" : "th";
  return (
    <Wrapper className={className}>
      <button
        type="button"
        onClick={() => onSort(toggleSort(sort, column))}
        className={`inline-flex max-w-full items-center gap-0 hover:opacity-90 ${
          align === "right" ? "w-full justify-end" : align === "center" ? "w-full justify-center" : "text-left"
        }`}
        title={
          active
            ? `Sorted ${sort.dir === "asc" ? "ascending" : "descending"} — click to reverse`
            : `Sort by ${label}`
        }
        aria-label={`Sort by ${label}`}
      >
        <span className="leading-tight whitespace-normal text-left">{label}</span>
        <SortIndicator active={active} direction={sort?.dir} />
      </button>
    </Wrapper>
  );
}

/** Compact sort control for DenseTable headerRender (not a full <th>). */
export function SortableHeader({ label, column, sort, onSort, align = "left" }) {
  return (
    <SortableTh
      label={label}
      column={column}
      sort={sort}
      onSort={onSort}
      align={align}
      as="div"
      className="min-w-0"
    />
  );
}
