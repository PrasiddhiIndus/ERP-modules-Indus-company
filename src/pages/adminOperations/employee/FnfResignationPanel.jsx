import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FileSpreadsheet, RefreshCw } from "lucide-react";
import {
  DenseTable,
  Drawer,
  EmptyState,
  FilterBar,
  InlineAlert,
  KpiTile,
  SectionCard,
  StatusChip,
  Timeline,
  TinyInput,
  TinySelect,
} from "../../../components/erpUi";
import { formatDateDdMmYyyy, formatDateTimeDdMmYyyy } from "../../../utils/dateDisplay";
import { toast } from "../../../lib/toast";
import {
  FNF_CHECKLIST,
  FNF_STATUS,
  FNF_STATUS_OPTIONS,
  acceptedRecords,
  accessStatusFor,
  checklistComplete,
  employmentStatusFor,
  exitKpis,
  fetchHrExitRegister,
  fnfStatusLabel,
  fnfStatusSeverity,
  pendingChecklistLabels,
  raisedRecords,
  resignationStatusLabel,
  resignationStatusSeverity,
  saveHrExitFnf,
} from "../../../lib/hrExitFnf";

const TAB_RAISED = "raised";
const TAB_ACCEPTED = "accepted";

const tabBtnClass = (active) =>
  `h-9 px-3.5 rounded-md text-sm font-medium border transition-colors ${
    active
      ? "bg-accent text-white border-accent"
      : "bg-white text-ink-secondary border-border hover:bg-surface-sunken"
  }`;

function matchesSearch(row, query) {
  if (!query) return true;
  const hay = [
    row.employeeName,
    row.employeeCode,
    row.requestNumber,
    row.department,
    row.designation,
    row.reportingHod,
    row.reason,
    resignationStatusLabel(row.resignationStatus),
    fnfStatusLabel(row.fnfStatus),
  ]
    .map((value) => String(value || "").toLowerCase())
    .join(" ");
  return hay.includes(query);
}

export function FnfResignationPanel() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState(TAB_RAISED);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedId, setSelectedId] = useState(null);
  const [savingId, setSavingId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setRows(await fetchHrExitRegister());
    } catch (err) {
      console.error(err);
      setError(err?.message || "Could not load resignation cases.");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const kpis = exitKpis(rows);
  const selected = rows.find((row) => row.id === selectedId) || null;
  const query = search.trim().toLowerCase();

  const raisedRows = useMemo(() => {
    return raisedRecords(rows).filter((row) => {
      if (statusFilter !== "all" && row.resignationStatus !== statusFilter) return false;
      return matchesSearch(row, query);
    });
  }, [rows, statusFilter, query]);

  const acceptedRows = useMemo(() => {
    return acceptedRecords(rows).filter((row) => {
      if (statusFilter === "initiated" && row.fnfStatus !== FNF_STATUS.INITIATED) return false;
      if (statusFilter === "held" && row.fnfStatus !== FNF_STATUS.HELD) return false;
      if (statusFilter === "completed" && row.fnfStatus !== FNF_STATUS.COMPLETED) return false;
      return matchesSearch(row, query);
    });
  }, [rows, statusFilter, query]);

  const visibleRows = tab === TAB_RAISED ? raisedRows : acceptedRows;

  const applyPatch = async (row, patch) => {
    setSavingId(row.id);
    setError("");
    try {
      const next = await saveHrExitFnf(row, patch);
      setRows((current) => current.map((item) => (item.id === next.id ? next : item)));
      toast.success("F&F updated", `${next.employeeName}: ${fnfStatusLabel(next.fnfStatus)}`);
    } catch (err) {
      console.error(err);
      const message = err?.message || "Could not update F&F.";
      setError(message);
      toast.warning("F&F not updated", message);
    } finally {
      setSavingId("");
    }
  };

  const raisedColumns = [
    {
      key: "employeeName",
      label: "Employee",
      headerClassName: "min-w-[180px]",
      cellClassName: "min-w-[180px]",
      render: (row) => (
        <div>
          <p className="font-medium text-ink-strong">{row.employeeName}</p>
          <p className="text-[10px] text-ink-muted">{row.requestNumber || "My Indus"}</p>
        </div>
      ),
    },
    {
      key: "employeeCode",
      label: "Employee ID",
      render: (row) => <span className="font-mono text-[11px] tabular-nums">{row.employeeCode || "—"}</span>,
    },
    { key: "department", label: "Department" },
    { key: "designation", label: "Designation" },
    { key: "reportingHod", label: "Reporting HOD" },
    {
      key: "resignationDate",
      label: "Resignation date",
      render: (row) => formatDateDdMmYyyy(row.resignationDate) || "—",
    },
    {
      key: "proposedLastWorkingDay",
      label: "Proposed last working day",
      render: (row) => formatDateDdMmYyyy(row.proposedLastWorkingDay) || "—",
    },
    {
      key: "reason",
      label: "Reason",
      headerClassName: "min-w-[180px]",
      cellClassName: "min-w-[180px] max-w-[220px]",
      render: (row) => (
        <span className="block truncate" title={row.reason}>
          {row.reason || "—"}
        </span>
      ),
    },
    {
      key: "resignationStatus",
      label: "Resignation status",
      render: (row) => (
        <StatusChip
          label={resignationStatusLabel(row.resignationStatus)}
          severity={resignationStatusSeverity(row.resignationStatus)}
        />
      ),
    },
    {
      key: "hodDecision",
      label: "HOD decision",
      headerClassName: "min-w-[160px]",
      cellClassName: "min-w-[160px]",
      render: (row) =>
        row.hodDecisionBy
          ? `${row.hodDecisionBy}${row.hodDecisionAt ? ` · ${formatDateDdMmYyyy(row.hodDecisionAt)}` : ""}`
          : "Awaiting HOD",
    },
    {
      key: "employment",
      label: "Employment status",
      render: (row) => (
        <StatusChip
          label={employmentStatusFor(row)}
          severity={employmentStatusFor(row) === "Inactive" ? "critical" : "info"}
        />
      ),
    },
  ];

  const acceptedColumns = [
    {
      key: "employeeName",
      label: "Employee",
      headerClassName: "min-w-[180px]",
      cellClassName: "min-w-[180px]",
      render: (row) => (
        <div>
          <p className="font-medium text-ink-strong">{row.employeeName}</p>
          <p className="text-[10px] text-ink-muted">
            {row.employeeCode} · {row.requestNumber}
          </p>
        </div>
      ),
    },
    { key: "department", label: "Department" },
    { key: "designation", label: "Designation" },
    { key: "reportingHod", label: "Reporting HOD" },
    {
      key: "lastWorkingDay",
      label: "Last working day",
      render: (row) => formatDateDdMmYyyy(row.lastWorkingDay) || "—",
    },
    {
      key: "hodDecision",
      label: "Approved by",
      render: (row) =>
        row.hodDecisionBy ? `${row.hodDecisionBy} · ${formatDateDdMmYyyy(row.hodDecisionAt)}` : "—",
    },
    {
      key: "fnfStatus",
      label: "F&F status",
      headerClassName: "min-w-[160px]",
      cellClassName: "min-w-[160px]",
      render: (row) => (
        <div onClick={(event) => event.stopPropagation()}>
          <TinySelect
            value={row.fnfStatus || FNF_STATUS.INITIATED}
            disabled={row.fnfStatus === FNF_STATUS.COMPLETED || savingId === row.id}
            onChange={(event) => applyPatch(row, { fnfStatus: event.target.value })}
            className="min-w-[140px]"
            aria-label={`F&F status for ${row.employeeName}`}
          >
            {FNF_STATUS_OPTIONS.map((option) => (
              <option
                key={option.value}
                value={option.value}
                disabled={option.value === FNF_STATUS.COMPLETED && !checklistComplete(row)}
              >
                {option.label}
              </option>
            ))}
          </TinySelect>
        </div>
      ),
    },
    {
      key: "fnfChip",
      label: "F&F indicator",
      render: (row) => <StatusChip label={fnfStatusLabel(row.fnfStatus)} severity={fnfStatusSeverity(row.fnfStatus)} />,
    },
    {
      key: "employment",
      label: "Employment status",
      render: (row) => (
        <StatusChip
          label={employmentStatusFor(row)}
          severity={employmentStatusFor(row) === "Inactive" ? "critical" : "info"}
        />
      ),
    },
    {
      key: "access",
      label: "INDUS-One access",
      render: (row) => (
        <StatusChip
          label={accessStatusFor(row)}
          severity={accessStatusFor(row) === "Revoked" ? "critical" : "info"}
        />
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <KpiTile
          label="Pending approval"
          value={loading ? "…" : String(kpis.pending)}
          sub="Waiting for HOD"
          tone="border-amber-100"
          onClick={() => {
            setTab(TAB_RAISED);
            setStatusFilter("pending");
          }}
        />
        <KpiTile
          label="Resignation accepted"
          value={loading ? "…" : String(kpis.accepted)}
          sub="HOD approved"
          tone="border-sky-100"
          onClick={() => {
            setTab(TAB_ACCEPTED);
            setStatusFilter("all");
          }}
        />
        <KpiTile
          label="F&F in progress"
          value={loading ? "…" : String(kpis.inProgress)}
          sub="Initiated or Held"
          tone="border-amber-100"
          onClick={() => {
            setTab(TAB_ACCEPTED);
            setStatusFilter("all");
          }}
        />
        <KpiTile
          label="F&F completed"
          value={loading ? "…" : String(kpis.completed)}
          sub="Employment Inactive"
          tone="border-emerald-100"
          onClick={() => {
            setTab(TAB_ACCEPTED);
            setStatusFilter("completed");
          }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Resignation views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === TAB_RAISED}
          className={tabBtnClass(tab === TAB_RAISED)}
          onClick={() => {
            setTab(TAB_RAISED);
            setStatusFilter("all");
          }}
        >
          Resignation Raised
          <span className="ml-1.5 text-[11px] opacity-80">({loading ? "…" : raisedRecords(rows).length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === TAB_ACCEPTED}
          className={tabBtnClass(tab === TAB_ACCEPTED)}
          onClick={() => {
            setTab(TAB_ACCEPTED);
            setStatusFilter("all");
          }}
        >
          Resignation Accepted
          <span className="ml-1.5 text-[11px] opacity-80">({loading ? "…" : acceptedRecords(rows).length})</span>
        </button>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="ml-auto inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {error ? (
        <InlineAlert tone="error" onDismiss={() => setError("")}>
          {error}
        </InlineAlert>
      ) : null}

      <SectionCard
        title={
          tab === TAB_RAISED
            ? `Resignation Raised (${loading ? "…" : raisedRows.length})`
            : `Resignation Accepted (${loading ? "…" : acceptedRows.length})`
        }
      >
        <FilterBar>
          <label className="text-[11px] text-gray-600 flex flex-col gap-0.5 flex-1 min-w-[200px]">
            Quick search
            <TinyInput
              placeholder="Name, ID, department, HOD, reason…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="w-full"
            />
          </label>
          <label className="text-[11px] text-gray-600 flex flex-col gap-0.5">
            {tab === TAB_RAISED ? "Resignation status" : "F&F status"}
            <TinySelect
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="min-w-[180px]"
            >
              <option value="all">All cases</option>
              {tab === TAB_RAISED ? (
                <>
                  <option value="pending">Pending Approval</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                  <option value="withdrawn">Withdrawn</option>
                </>
              ) : (
                <>
                  <option value="initiated">F&F Initiated</option>
                  <option value="held">Held</option>
                  <option value="completed">Completed</option>
                </>
              )}
            </TinySelect>
          </label>
        </FilterBar>

        <div className="mt-3 min-w-0">
          {loading ? (
            <div className="py-12 text-center">
              <RefreshCw className="h-6 w-6 mx-auto text-gray-300 animate-spin mb-2" />
              <p className="text-xs text-gray-500">Loading resignations from My Indus…</p>
            </div>
          ) : visibleRows.length === 0 ? (
            <EmptyState
              icon={FileSpreadsheet}
              title="No matching resignations"
              message={
                tab === TAB_ACCEPTED
                  ? "Cases appear here after the reporting HOD approves the resignation in My Indus."
                  : "Resignations submitted in My Indus appear here."
              }
            />
          ) : (
            <DenseTable
              columns={tab === TAB_RAISED ? raisedColumns : acceptedColumns}
              rows={visibleRows}
              rowKey="id"
              activeRowId={selectedId}
              onRowClick={(row) => setSelectedId(row.id)}
              stickyHeader
              scrollMaxHeight="calc(100dvh - 28rem)"
            />
          )}
        </div>
      </SectionCard>

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelectedId(null)}
        title={selected?.employeeName || "Resignation"}
        widthClass="max-w-xl"
      >
        {selected ? (
          <CaseDrawer
            record={selected}
            saving={savingId === selected.id}
            onFnfStatus={(status) => applyPatch(selected, { fnfStatus: status })}
            onToggleCheck={(key, done) => applyPatch(selected, { checklist: { [key]: done } })}
          />
        ) : null}
      </Drawer>
    </div>
  );
}

function CaseDrawer({ record, saving, onFnfStatus, onToggleCheck }) {
  const accepted = record.resignationStatus === "approved";
  const completed = record.fnfStatus === FNF_STATUS.COMPLETED;
  const missing = pendingChecklistLabels(record);

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip
          label={resignationStatusLabel(record.resignationStatus)}
          severity={resignationStatusSeverity(record.resignationStatus)}
        />
        <StatusChip
          label={employmentStatusFor(record)}
          severity={employmentStatusFor(record) === "Inactive" ? "critical" : "info"}
        />
        <StatusChip
          label={accessStatusFor(record) === "Revoked" ? "Access revoked" : "Access active"}
          severity={accessStatusFor(record) === "Revoked" ? "critical" : "info"}
        />
      </div>
      <p className="text-[11px] text-ink-muted -mt-1">
        {record.requestNumber || "—"} · {record.employeeCode || "—"} · {record.department} · {record.designation}
      </p>

      <div className="rounded-lg border border-border bg-surface-sunken/50 p-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
        <DetailField label="Employee ID" value={record.employeeCode} />
        <DetailField label="Reporting HOD" value={record.reportingHod} />
        <DetailField label="Confirmation" value={record.confirmationStatus} />
        <DetailField
          label="Notice"
          value={record.noticeMonths ? `${record.noticeMonths} month${record.noticeMonths === 1 ? "" : "s"}` : ""}
        />
        <DetailField label="Resignation date" value={formatDateDdMmYyyy(record.resignationDate)} />
        <DetailField label="Submitted" value={formatDateTimeDdMmYyyy(record.submittedAt)} />
        <DetailField label="Proposed last working day" value={formatDateDdMmYyyy(record.proposedLastWorkingDay)} />
        <DetailField label="Expected last working day" value={formatDateDdMmYyyy(record.expectedLastWorkingDay)} />
        <DetailField label="Final last working day" value={formatDateDdMmYyyy(record.lastWorkingDay)} />
        <DetailField label="Handover" value={record.handoverStatus} />
        <div className="col-span-2">
          <DetailField label="Reason" value={record.reason} />
        </div>
        {record.remarks ? (
          <div className="col-span-2">
            <DetailField label="Remarks" value={record.remarks} />
          </div>
        ) : null}
      </div>

      <div className="rounded-lg border border-border p-3 space-y-2">
        <p className="text-xs font-semibold text-ink-strong">HOD decision</p>
        {record.hodDecisionBy ? (
          <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
            <DetailField label="HOD" value={record.hodDecisionBy} />
            <DetailField label="Decision" value={resignationStatusLabel(record.resignationStatus)} />
            <DetailField label="Decision date" value={formatDateTimeDdMmYyyy(record.hodDecisionAt)} />
            <DetailField label="Comment" value={record.hodComment || "—"} />
            <DetailField
              label="Early release"
              value={
                record.earlyReleaseDecision === "accepted"
                  ? "Accepted"
                  : record.earlyReleaseDecision === "declined"
                    ? "Declined"
                    : record.earlyRelease === "yes"
                      ? "Requested"
                      : "Not requested"
              }
            />
          </div>
        ) : (
          <p className="text-ink-secondary">Awaiting {record.reportingHod} in My Indus.</p>
        )}
      </div>

      {accepted ? (
        <>
          <div className="rounded-lg border border-border p-3 space-y-2">
            <p className="text-xs font-semibold text-ink-strong">F&F status</p>
            <div className="flex flex-wrap items-center gap-2">
              <TinySelect
                value={record.fnfStatus || FNF_STATUS.INITIATED}
                disabled={completed || saving}
                onChange={(event) => onFnfStatus(event.target.value)}
                className="min-w-[160px]"
              >
                {FNF_STATUS_OPTIONS.map((option) => (
                  <option
                    key={option.value}
                    value={option.value}
                    disabled={option.value === FNF_STATUS.COMPLETED && !checklistComplete(record)}
                  >
                    {option.label}
                  </option>
                ))}
              </TinySelect>
              <StatusChip label={fnfStatusLabel(record.fnfStatus)} severity={fnfStatusSeverity(record.fnfStatus)} />
            </div>
            <p className="text-[11px] text-ink-muted">
              Employment stays Active while F&F is Initiated or Held. Login is revoked only after Completed.
            </p>
          </div>

          <div className="rounded-lg border border-border p-3 space-y-2">
            <p className="text-xs font-semibold text-ink-strong">F&F completion checks</p>
            {FNF_CHECKLIST.map((item) => (
              <label key={item.key} className="flex items-start gap-2 text-xs text-ink">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={Boolean(record.checklist?.[item.key])}
                  disabled={completed || saving}
                  onChange={(event) => onToggleCheck(item.key, event.target.checked)}
                />
                <span>{item.label}</span>
              </label>
            ))}
            {!checklistComplete(record) ? (
              <p className="text-[11px] text-warning">Completed stays locked until: {missing.join("; ")}.</p>
            ) : (
              <p className="text-[11px] text-ink-secondary">All settlement checks are done. F&F can be marked Completed.</p>
            )}
          </div>
        </>
      ) : null}

      <div className="rounded-lg border border-border p-3 space-y-2">
        <p className="text-xs font-semibold text-ink-strong">Approval history</p>
        {record.history?.length ? (
          <Timeline
            items={[...record.history].reverse().map((item) => ({
              title: item.title,
              meta: `${formatDateTimeDdMmYyyy(item.at)}${item.meta ? ` · ${item.meta}` : ""}`,
            }))}
          />
        ) : (
          <p className="text-ink-secondary">No history recorded yet.</p>
        )}
      </div>
    </div>
  );
}

function DetailField({ label, value }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wide text-ink-muted">{label}</dt>
      <dd className="text-ink mt-0.5">{value || "—"}</dd>
    </div>
  );
}
