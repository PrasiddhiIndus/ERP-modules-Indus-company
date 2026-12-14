import React, { useCallback, useEffect, useMemo, useState } from "react";
import { History, Loader2, RefreshCw, Search, ArrowDown, ArrowUp, ArrowUpDown, CheckCircle2, Clock } from "lucide-react";
import OcCreationForm from "../../projects/oc/OcCreationForm";
import { formatIndianAmount, formatOcDate } from "../../projects/oc/ocModel";
import { COMMERCIAL_FINANCE_DEPARTMENT, FINANCE_PO_DEPARTMENTS, financePoDepartment } from "./financePoDepartments";
import { friendlyFinancePoError, listFinancePosAllDepartments } from "./financePoApi";
import FinancePoHistoryDrawer from "./FinancePoHistoryDrawer";
import CommercialOcFinanceReview from "./CommercialOcFinanceReview";

const PAGE_SIZES = [25, 50, 100];
const OC_STATUS = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending OC" },
  { key: "entered", label: "OC Entered" },
];

const rowKey = (r) => `${r.department}:${r.id}`;
const money = (r) => `${r.currency === "INR" ? "₹" : `${r.currency} `}${formatIndianAmount(r.contract_value)}`;

function approval(r) {
  const signed = (r.signed_slots || []).length;
  const total = r.total_slots || financePoDepartment(r.department).slots.length;
  return { signed, total, done: total > 0 && signed >= total };
}

const SORTERS = {
  po_wo_no: (r) => String(r.po_wo_no || "").toLowerCase(),
  department: (r) => financePoDepartment(r.department).label,
  po_date: (r) => r.po_date || "",
  client_name: (r) => String(r.client_name || "").toLowerCase(),
  contract_value: (r) => Number(r.contract_value) || 0,
  approval: (r) => approval(r).signed / (approval(r).total || 1),
  oc_no: (r) => String(r.oc_no || "").toLowerCase(),
};

function DeptBadge({ department }) {
  const d = financePoDepartment(department);
  return <span className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${d.badge}`}>{d.label}</span>;
}

function SortTh({ id, label, sort, onSort, className = "" }) {
  const active = sort.key === id;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th className={`px-2 py-1.5 ${className}`}>
      <button type="button" onClick={() => onSort(id)} className="inline-flex items-center gap-1 uppercase hover:text-slate-800">
        {label} <Icon className={`h-3 w-3 ${active ? "text-slate-700" : "text-slate-300"}`} />
      </button>
    </th>
  );
}


/**
 * Finance → Master PO At Glance: every department's PO At Glance records in one list, read from each
 * department's own tables (no copies), where Finance fills or updates the OC No.
 */
/** ?department=<key> pre-selects a department; ?open=<id> opens that Commercial PO/WO (bell link). */
function initialParams() {
  try {
    const q = new URLSearchParams(window.location.search);
    const department = q.get("department") || "";
    const known = FINANCE_PO_DEPARTMENTS.some((d) => d.key === department);
    const open = q.get("open") || "";
    return {
      dept: known ? department : "all",
      preview: known && department === COMMERCIAL_FINANCE_DEPARTMENT && open ? { department, id: open } : null,
    };
  } catch {
    return { dept: "all", preview: null };
  }
}

export default function MasterPoAtGlance() {
  const [initial] = useState(initialParams);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [loadWarning, setLoadWarning] = useState("");
  const [dept, setDept] = useState(initial.dept);
  const [status, setStatus] = useState("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState({ key: "po_date", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [preview, setPreview] = useState(initial.preview);
  const [historyPo, setHistoryPo] = useState(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const result = await listFinancePosAllDepartments();
      setRows(result.rows);
      setLoadWarning(result.warning);
    } catch (e) {
      setLoadError(friendlyFinancePoError(e, "Could not load POs."));
      setLoadWarning("");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { setPage(1); }, [dept, status, query, pageSize]);

  const counts = useMemo(() => {
    const byDept = Object.fromEntries(FINANCE_PO_DEPARTMENTS.map((d) => [d.key, 0]));
    let pending = 0;
    for (const r of rows) {
      byDept[r.department] = (byDept[r.department] || 0) + 1;
      if (!r.oc_no) pending += 1;
    }
    return { total: rows.length, pending, entered: rows.length - pending, byDept };
  }, [rows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (dept !== "all" && r.department !== dept) return false;
      if (status === "pending" && r.oc_no) return false;
      if (status === "entered" && !r.oc_no) return false;
      if (!q) return true;
      return [r.po_wo_no, r.oc_no, r.client_name, r.project_description, r.cost_center_tally, r.submitted_by_name, financePoDepartment(r.department).label]
        .some((v) => String(v || "").toLowerCase().includes(q));
    });
    const get = SORTERS[sort.key];
    const mul = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => {
      const x = get(a), y = get(b);
      return x < y ? -mul : x > y ? mul : 0;
    });
  }, [rows, dept, status, query, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize);

  const onSort = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  const openPreview = (row) => setPreview({ department: row.department, id: row.id });
  // Commercial PO/WOs keep their approval history (audit trail) in their own review screen.
  const openHistory = (row) => row.department === COMMERCIAL_FINANCE_DEPARTMENT ? openPreview(row) : setHistoryPo({
    department: row.department,
    id: row.id,
    po_wo_no: row.po_wo_no,
    client_name: row.client_name,
  });

  const chip = (active) =>
    `rounded-md px-2.5 py-1 text-xs font-medium ${active ? "bg-slate-800 text-white" : "text-slate-600 hover:bg-slate-100"}`;

  const shell = "finance-module -mx-5 -my-5 flex h-[calc(100dvh-3.75rem)] flex-col overflow-hidden bg-slate-50 sm:-mx-8 sm:-my-7";

  if (preview?.department === COMMERCIAL_FINANCE_DEPARTMENT) {
    return (
      <div className={shell}>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          <CommercialOcFinanceReview
            poId={preview.id}
            onBack={() => {
              setPreview(null);
              refresh();
            }}
          />
        </div>
      </div>
    );
  }

  if (preview) {
    const profile = financePoDepartment(preview.department).profile;
    return (
      <div className={shell}>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {profile ? (
            <OcCreationForm
              department={profile}
              ocId={preview.id}
              canEdit={false}
              financeReview
              onBack={() => {
                setPreview(null);
                refresh();
              }}
            />
          ) : (
            <p className="text-sm text-red-700">This department preview is not available.</p>
          )}
        </div>
      </div>
    );
  }

  const summary = [
    { label: "Total", value: counts.total, cls: "text-slate-900" },
    { label: "Pending OC", value: counts.pending, cls: "text-amber-700" },
    { label: "OC entered", value: counts.entered, cls: "text-emerald-700" },
    ...FINANCE_PO_DEPARTMENTS.map((d) => ({ label: d.label, value: counts.byDept[d.key] || 0, cls: "text-slate-900" })),
  ];

  return (
    <div className={shell}>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-gray-200 bg-white px-3 py-2">
        <div className="min-w-0">
          <h1 className="text-base font-semibold leading-tight text-gray-900">Master PO At Glance</h1>
          <p className="truncate text-[11px] text-gray-500">Open a PO to review it, sign for Finance, and enter the OC Number (Commercial: OC No., OC No. Date and Cost Center in Tally) after the other stages have signed</p>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 py-2">
        {loadWarning ? (
          <p className="shrink-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800" role="status">{loadWarning}</p>
        ) : null}
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs">
          {summary.map((c, i) => (
            <span key={c.label} className="inline-flex items-baseline gap-1">
              {i > 0 && <span className="px-1 text-slate-300" aria-hidden>·</span>}
              <span className="text-slate-500">{c.label}</span>
              <span className={`font-semibold tabular-nums ${c.cls}`}>{loading ? "–" : c.value}</span>
            </span>
          ))}
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="flex shrink-0 flex-col gap-2 border-b border-slate-200 px-2.5 py-2 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={dept}
                onChange={(e) => setDept(e.target.value)}
                aria-label="Filter by department"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-red-400 focus:outline-none focus:ring-2 focus:ring-red-100"
              >
                <option value="all">All Departments</option>
                {FINANCE_PO_DEPARTMENTS.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-0.5 rounded-lg border border-slate-200 p-0.5" role="group" aria-label="OC status">
                {OC_STATUS.map((s) => (
                  <button key={s.key} type="button" className={chip(status === s.key)} onClick={() => setStatus(s.key)}>{s.label}</button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative flex-1 lg:flex-none">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search PO, OC, client, department"
                  className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-3 text-sm focus:border-red-400 focus:outline-none focus:ring-2 focus:ring-red-100 lg:w-72"
                />
              </div>
              <button type="button" onClick={refresh} disabled={loading} className="rounded-lg border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-50" aria-label="Refresh">
                <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {loading ? (
            <div className="flex items-center justify-center p-12 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading POs…</div>
          ) : loadError ? (
            <div className="p-12 text-center text-sm">
              <p className="text-red-700">{loadError}</p>
              <button type="button" onClick={refresh} className="mt-3 rounded-lg border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50">Try again</button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              {rows.length ? "No POs match these filters." : "No POs yet. POs created in any department's PO At Glance appear here."}
            </div>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-auto">
                <table className="w-full min-w-[52rem] text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-left text-[10px] font-semibold tracking-wide text-slate-500">
                    <tr>
                      <th className="px-2 py-1.5 uppercase">Sr.</th>
                      <SortTh id="po_wo_no" label="PO/WO No." sort={sort} onSort={onSort} />
                      <SortTh id="department" label="Department" sort={sort} onSort={onSort} />
                      <SortTh id="po_date" label="PO Date" sort={sort} onSort={onSort} />
                      <SortTh id="client_name" label="Client" sort={sort} onSort={onSort} />
                      <SortTh id="contract_value" label="PO Amount" sort={sort} onSort={onSort} className="text-right" />
                      <SortTh id="approval" label="Approval" sort={sort} onSort={onSort} />
                      <SortTh id="oc_no" label="OC No." sort={sort} onSort={onSort} />
                      <th className="px-2 py-1.5 uppercase">OC Status</th>
                      <th className="px-2 py-1.5 text-right uppercase">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visible.map((r, i) => {
                      const a = approval(r);
                      const d = financePoDepartment(r.department);
                      const signedLabels = d.slots.filter((s) => r.signed_slots?.includes(s.slot)).map((s) => s.label);
                      const pendingLabels = d.slots.filter((s) => !r.signed_slots?.includes(s.slot)).map((s) => s.label);
                      return (
                        <tr key={rowKey(r)} onClick={() => openPreview(r)} className="cursor-pointer hover:bg-red-50/40">
                          <td className="px-2 py-1 tabular-nums text-slate-500">{(current - 1) * pageSize + i + 1}</td>
                          <td className="px-2 py-1 font-mono text-slate-900">{r.po_wo_no || "—"}</td>
                          <td className="px-2 py-1"><DeptBadge department={r.department} /></td>
                          <td className="whitespace-nowrap px-2 py-1 text-slate-600">{formatOcDate(r.po_date) || "—"}</td>
                          <td className="max-w-[14rem] truncate px-2 py-1 text-slate-900" title={r.project_description || ""}>{r.client_name || "—"}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums text-slate-900">{r.contract_value == null ? "—" : money(r)}</td>
                          <td className="px-2 py-1">
                            <span
                              className={`text-xs ${a.done ? "text-emerald-700" : "text-slate-600"}`}
                              title={[signedLabels.length && `Signed: ${signedLabels.join(", ")}`, pendingLabels.length && `Pending: ${pendingLabels.join(", ")}`].filter(Boolean).join("\n")}
                            >
                              {a.done ? "All signed" : `${a.signed}/${a.total} signed`}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 font-mono text-slate-900">
                            {r.oc_no || "—"}
                            {r.oc_date && <span className="ml-1 font-sans text-[10px] text-slate-400">{formatOcDate(r.oc_date)}</span>}
                          </td>
                          <td className="px-2 py-1">
                            {r.oc_no ? (
                              <span className="inline-flex items-center gap-1 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" /> Entered</span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs text-amber-700"><Clock className="h-3.5 w-3.5" /> Pending</span>
                            )}
                          </td>
                          <td className="px-2 py-1 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openHistory(r);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 hover:border-red-300 hover:bg-red-50 hover:text-red-700"
                            >
                              <History className="h-3.5 w-3.5" /> History
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex shrink-0 flex-col gap-2 border-t border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between">
                <span>
                  {(current - 1) * pageSize + 1}–{Math.min(current * pageSize, filtered.length)} of {filtered.length}
                </span>
                <div className="flex items-center gap-2">
                  <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className="rounded border border-slate-300 px-1.5 py-1" aria-label="Rows per page">
                    {PAGE_SIZES.map((n) => <option key={n} value={n}>{n} / page</option>)}
                  </select>
                  <button type="button" disabled={current <= 1} onClick={() => setPage(current - 1)} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">Prev</button>
                  <span>Page {current} of {pages}</span>
                  <button type="button" disabled={current >= pages} onClick={() => setPage(current + 1)} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">Next</button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <FinancePoHistoryDrawer open={Boolean(historyPo)} onClose={() => setHistoryPo(null)} po={historyPo} />
    </div>
  );
}
