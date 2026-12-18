import React, { useMemo, useState } from "react";
import { FileSpreadsheet } from "lucide-react";
import {
  DenseTable,
  Drawer,
  EmptyState,
  FilterBar,
  InlineAlert,
  KpiTile,
  Modal,
  PrimaryButton,
  SecondaryButton,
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
  RESIGNATION_STATUS,
  acceptedRecords,
  accessStatusFor,
  applyHodDecision,
  checklistComplete,
  demoKpis,
  employmentStatusFor,
  fnfStatusLabel,
  fnfStatusSeverity,
  loadDemoState,
  pendingChecklistLabels,
  raisedRecords,
  resetDemoState,
  resignationStatusLabel,
  resignationStatusSeverity,
  saveDemoState,
  setChecklistItem,
  setFnfStatus,
} from "./fnfResignationDemo";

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
    row.department,
    row.designation,
    row.reportingHod,
    row.reason,
    resignationStatusLabel(row.resignationStatus),
    fnfStatusLabel(row.fnfStatus),
    employmentStatusFor(row),
  ]
    .map((v) => String(v || "").toLowerCase())
    .join(" ");
  return hay.includes(query);
}

export function FnfResignationDemoPanel() {
  const [state, setState] = useState(() => loadDemoState());
  const [tab, setTab] = useState(TAB_RAISED);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedId, setSelectedId] = useState(null);
  const [hodModal, setHodModal] = useState(null);
  const [hodComment, setHodComment] = useState("");
  const [actionError, setActionError] = useState("");

  const persist = (next) => {
    saveDemoState(next);
    setState(next);
  };

  const kpis = demoKpis(state);
  const selected = (state.records || []).find((row) => row.id === selectedId) || null;
  const query = search.trim().toLowerCase();

  const raisedRows = useMemo(() => {
    return raisedRecords(state).filter((row) => {
      if (statusFilter !== "all" && row.resignationStatus !== statusFilter) return false;
      return matchesSearch(row, query);
    });
  }, [state, statusFilter, query]);

  const acceptedRows = useMemo(() => {
    return acceptedRecords(state).filter((row) => {
      if (statusFilter === "initiated" && row.fnfStatus !== FNF_STATUS.INITIATED) return false;
      if (statusFilter === "held" && row.fnfStatus !== FNF_STATUS.HELD) return false;
      if (statusFilter === "completed" && row.fnfStatus !== FNF_STATUS.COMPLETED) return false;
      return matchesSearch(row, query);
    });
  }, [state, statusFilter, query]);

  const rows = tab === TAB_RAISED ? raisedRows : acceptedRows;

  const runHodDecision = (decision) => {
    if (!hodModal) return;
    const result = applyHodDecision(state, hodModal.id, { decision, comment: hodComment });
    if (result.error) {
      setActionError(result.error);
      return;
    }
    persist(result.state);
    setHodModal(null);
    setHodComment("");
    setActionError("");
    if (decision === RESIGNATION_STATUS.APPROVED) {
      setTab(TAB_ACCEPTED);
      setStatusFilter("all");
      toast.success("Resignation accepted", "Demo HOD approval moved the employee to Resignation Accepted.");
    } else {
      toast.warning("Resignation rejected", "Demo HOD rejection was recorded. Employment stays Active.");
    }
  };

  const changeFnfStatus = (row, status) => {
    const result = setFnfStatus(state, row.id, status);
    if (result.error) {
      setActionError(result.error);
      toast.warning("F&F not updated", result.error);
      return;
    }
    persist(result.state);
    setActionError("");
    toast.success("F&F status updated", `${row.employeeName}: ${fnfStatusLabel(status)}`);
  };

  const toggleCheck = (row, key, done) => {
    const result = setChecklistItem(state, row.id, key, done);
    if (result.error) {
      setActionError(result.error);
      return;
    }
    persist(result.state);
    setActionError("");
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
          <p className="text-[10px] text-ink-muted">Demo record</p>
        </div>
      ),
    },
    {
      key: "employeeCode",
      label: "Employee ID",
      render: (row) => <span className="font-mono text-[11px] tabular-nums">{row.employeeCode}</span>,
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
      render: (row) => <span className="block truncate" title={row.reason}>{row.reason}</span>,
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
        row.hodDecisionBy ? (
          <span>
            {row.hodDecisionBy}
            {row.hodDecisionAt ? ` · ${formatDateDdMmYyyy(row.hodDecisionAt)}` : ""}
          </span>
        ) : (
          "Awaiting HOD"
        ),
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
          <p className="text-[10px] text-ink-muted">{row.employeeCode} · Demo record</p>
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
        <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
          <TinySelect
            value={row.fnfStatus || FNF_STATUS.INITIATED}
            disabled={row.fnfStatus === FNF_STATUS.COMPLETED}
            onChange={(e) => changeFnfStatus(row, e.target.value)}
            className="min-w-[140px]"
            aria-label={`F&F status for ${row.employeeName}`}
          >
            {FNF_STATUS_OPTIONS.map((opt) => (
              <option
                key={opt.value}
                value={opt.value}
                disabled={opt.value === FNF_STATUS.COMPLETED && !checklistComplete(row)}
              >
                {opt.label}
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
      <InlineAlert tone="warning">
        Demo workflow only. These sample profiles, HOD decisions, HR notices, and access changes stay in this browser
        and do not affect live employee records, INDUS-One access, or real notifications.
      </InlineAlert>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <KpiTile
          label="Pending approval"
          value={String(kpis.pending)}
          sub="Resignation Raised"
          tone={tab === TAB_RAISED ? "border-amber-300 ring-2 ring-amber-200/60" : "border-amber-100"}
          onClick={() => {
            setTab(TAB_RAISED);
            setStatusFilter(RESIGNATION_STATUS.PENDING);
          }}
        />
        <KpiTile
          label="Resignation accepted"
          value={String(kpis.accepted)}
          sub="HOD approved"
          tone={tab === TAB_ACCEPTED ? "border-sky-300 ring-2 ring-sky-200/60" : "border-sky-100"}
          onClick={() => {
            setTab(TAB_ACCEPTED);
            setStatusFilter("all");
          }}
        />
        <KpiTile
          label="F&F in progress"
          value={String(kpis.inProgress)}
          sub="Initiated or Held"
          tone="border-amber-100"
          onClick={() => {
            setTab(TAB_ACCEPTED);
            setStatusFilter("all");
          }}
        />
        <KpiTile
          label="F&F completed"
          value={String(kpis.completed)}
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
          <span className="ml-1.5 text-[11px] opacity-80">({raisedRecords(state).length})</span>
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
          <span className="ml-1.5 text-[11px] opacity-80">({acceptedRecords(state).length})</span>
        </button>
        <SecondaryButton
          className="ml-auto"
          onClick={() => {
            persist(resetDemoState());
            setSelectedId(null);
            setActionError("");
            setTab(TAB_RAISED);
            setStatusFilter("all");
            toast.info("Demo reset", "Sample resignation cases were restored.");
          }}
        >
          Reset demo
        </SecondaryButton>
      </div>

      {actionError ? (
        <InlineAlert tone="error" onDismiss={() => setActionError("")}>
          {actionError}
        </InlineAlert>
      ) : null}

      <SectionCard
        title={
          tab === TAB_RAISED
            ? `Resignation Raised (${raisedRows.length})`
            : `Resignation Accepted (${acceptedRows.length})`
        }
      >
        <FilterBar>
          <label className="text-[11px] text-gray-600 flex flex-col gap-0.5 flex-1 min-w-[200px]">
            Quick search
            <TinyInput
              placeholder="Name, ID, department, HOD, reason…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full"
            />
          </label>
          <label className="text-[11px] text-gray-600 flex flex-col gap-0.5">
            {tab === TAB_RAISED ? "Resignation status" : "F&F status"}
            <TinySelect
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="min-w-[180px]"
            >
              <option value="all">All cases</option>
              {tab === TAB_RAISED ? (
                <>
                  <option value={RESIGNATION_STATUS.PENDING}>Pending Approval</option>
                  <option value={RESIGNATION_STATUS.APPROVED}>Approved</option>
                  <option value={RESIGNATION_STATUS.REJECTED}>Rejected</option>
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
          {rows.length === 0 ? (
            <EmptyState
              icon={FileSpreadsheet}
              title="No matching demo cases"
              message={
                tab === TAB_ACCEPTED
                  ? "Approved resignations appear here after the HOD decision."
                  : "Demo resignations submitted in INDUS-One appear here."
              }
            />
          ) : (
            <DenseTable
              columns={tab === TAB_RAISED ? raisedColumns : acceptedColumns}
              rows={rows}
              rowKey="id"
              activeRowId={selectedId}
              onRowClick={(row) => setSelectedId(row.id)}
              stickyHeader
              scrollMaxHeight="calc(100dvh - 28rem)"
            />
          )}
        </div>
      </SectionCard>

      <SectionCard title={`Demo notifications (${(state.notifications || []).length})`}>
        <ul className="space-y-2">
          {(state.notifications || []).slice(0, 6).map((notice) => (
            <li key={notice.id} className="rounded-lg border border-border bg-surface-sunken/50 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip label={notice.audience} severity="neutral" />
                <p className="text-xs font-medium text-ink-strong">{notice.title}</p>
                <span className="text-[11px] text-ink-muted ml-auto">{formatDateTimeDdMmYyyy(notice.at)}</span>
              </div>
              <p className="text-[11px] text-ink-secondary mt-1">
                To {notice.recipient}: {notice.message}
              </p>
            </li>
          ))}
        </ul>
      </SectionCard>

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelectedId(null)}
        title={selected?.employeeName || "Demo employee"}
        widthClass="max-w-xl"
      >
        {selected ? (
          <DemoCaseDrawer
            record={selected}
            onHodAction={(decision) => {
              setHodModal({ id: selected.id, decision, name: selected.employeeName, hod: selected.reportingHod });
              setHodComment("");
            }}
            onFnfStatus={(status) => changeFnfStatus(selected, status)}
            onToggleCheck={(key, done) => toggleCheck(selected, key, done)}
          />
        ) : null}
      </Drawer>

      <Modal
        open={Boolean(hodModal)}
        title={hodModal?.decision === RESIGNATION_STATUS.REJECTED ? "Demo HOD rejection" : "Demo HOD approval"}
        onClose={() => setHodModal(null)}
        footer={
          <div className="flex justify-end gap-2">
            <SecondaryButton onClick={() => setHodModal(null)}>Cancel</SecondaryButton>
            <PrimaryButton onClick={() => runHodDecision(hodModal?.decision)}>
              {hodModal?.decision === RESIGNATION_STATUS.REJECTED ? "Reject resignation" : "Approve resignation"}
            </PrimaryButton>
          </div>
        }
      >
        {hodModal ? (
          <div className="space-y-3 text-xs">
            <p className="text-ink-secondary">
              This simulates {hodModal.hod} deciding {hodModal.name}&apos;s resignation in INDUS-One. No real
              notification is sent.
            </p>
            <label className="block text-[11px] text-ink-secondary">
              HOD comment
              <textarea
                value={hodComment}
                onChange={(e) => setHodComment(e.target.value)}
                rows={3}
                className="mt-1 w-full rounded-lg border border-border px-2.5 py-2 text-xs"
                placeholder="Optional comment for the demo history"
              />
            </label>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function DemoCaseDrawer({ record, onHodAction, onFnfStatus, onToggleCheck }) {
  const accepted = record.resignationStatus === RESIGNATION_STATUS.APPROVED;
  const pending = record.resignationStatus === RESIGNATION_STATUS.PENDING;
  const completed = record.fnfStatus === FNF_STATUS.COMPLETED;
  const missing = pendingChecklistLabels(record);

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip label="Demo record" severity="warning" />
        <StatusChip
          label={resignationStatusLabel(record.resignationStatus)}
          severity={resignationStatusSeverity(record.resignationStatus)}
        />
        <StatusChip
          label={employmentStatusFor(record)}
          severity={employmentStatusFor(record) === "Inactive" ? "critical" : "info"}
        />
      </div>

      <p className="text-[11px] text-ink-muted -mt-1">
        {record.employeeCode} · {record.department} · {record.designation}
      </p>

      <div className="rounded-lg border border-border bg-surface-sunken/50 p-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
        <DetailField label="Employee ID" value={record.employeeCode} />
        <DetailField label="Reporting HOD" value={record.reportingHod} />
        <DetailField label="Date of joining" value={formatDateDdMmYyyy(record.dateOfJoining)} />
        <DetailField label="Resignation date" value={formatDateDdMmYyyy(record.resignationDate)} />
        <DetailField label="Proposed last working day" value={formatDateDdMmYyyy(record.proposedLastWorkingDay)} />
        <DetailField label="Last working day" value={formatDateDdMmYyyy(record.lastWorkingDay)} />
        <div className="col-span-2">
          <DetailField label="Reason" value={record.reason} />
        </div>
      </div>

      <div className="rounded-lg border border-border p-3 space-y-2">
        <p className="text-xs font-semibold text-ink-strong">HOD decision</p>
        {record.hodDecisionBy ? (
          <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
            <DetailField label="HOD" value={record.hodDecisionBy} />
            <DetailField label="Decision" value={resignationStatusLabel(record.hodDecision)} />
            <DetailField label="Decision date" value={formatDateTimeDdMmYyyy(record.hodDecisionAt)} />
            <DetailField label="Comment" value={record.hodComment || "—"} />
          </div>
        ) : (
          <p className="text-ink-secondary">Awaiting {record.reportingHod} in INDUS-One.</p>
        )}
        {pending ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <PrimaryButton onClick={() => onHodAction(RESIGNATION_STATUS.APPROVED)}>Demo: HOD approve</PrimaryButton>
            <SecondaryButton onClick={() => onHodAction(RESIGNATION_STATUS.REJECTED)}>Demo: HOD reject</SecondaryButton>
          </div>
        ) : null}
      </div>

      {accepted ? (
        <>
          <div className="rounded-lg border border-border p-3 space-y-2">
            <p className="text-xs font-semibold text-ink-strong">F&F status</p>
            <div className="flex flex-wrap items-center gap-2">
              <TinySelect
                value={record.fnfStatus || FNF_STATUS.INITIATED}
                disabled={completed}
                onChange={(e) => onFnfStatus(e.target.value)}
                className="min-w-[160px]"
              >
                {FNF_STATUS_OPTIONS.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    disabled={opt.value === FNF_STATUS.COMPLETED && !checklistComplete(record)}
                  >
                    {opt.label}
                  </option>
                ))}
              </TinySelect>
              <StatusChip label={fnfStatusLabel(record.fnfStatus)} severity={fnfStatusSeverity(record.fnfStatus)} />
            </div>
            <p className="text-[11px] text-ink-muted">
              Employment stays Active while F&F is Initiated or Held. INDUS-One access is revoked only after Completed.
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
                  disabled={completed}
                  onChange={(e) => onToggleCheck(item.key, e.target.checked)}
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
        <p className="text-xs font-semibold text-ink-strong">Approval and F&F history</p>
        <Timeline
          items={(record.history || [])
            .slice()
            .reverse()
            .map((item) => ({
              title: item.title,
              meta: `${formatDateTimeDdMmYyyy(item.at)} · ${item.meta}`,
            }))}
        />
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
