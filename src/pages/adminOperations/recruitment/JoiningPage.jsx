import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarClock, Eye, UserCheck } from "lucide-react";
import { STAGE_INDEX, appointmentStatusMeta, candidateStatusMeta } from "./recruitmentConfig";
import { isConvertible, nextAction } from "./recruitmentFlow";
import { listCandidates } from "./recruitmentService";
import {
  AsyncBoundary,
  Avatar,
  DataTable,
  IconButton,
  ProgressBar,
  SearchBox,
  searchClass,
  toolbarClass,
  StatusPill,
  Tabs,
  btn,
  fmtDate,
  useCapabilities,
  useRecruitmentData,
} from "./RecruitmentUi";
import { ConvertModal, JoiningDateModal } from "./RecruitmentForms";

export default function JoiningPage() {
  const navigate = useNavigate();
  const caps = useCapabilities();
  const { data, loading, error, reload } = useRecruitmentData(listCandidates);
  const [tab, setTab] = useState("upcoming");
  const [search, setSearch] = useState("");
  const [convertId, setConvertId] = useState(null);
  const [dateFor, setDateFor] = useState(null);

  const pool = useMemo(() => (data || []).filter((c) => !c.outcome && STAGE_INDEX[c.stage] >= STAGE_INDEX.offer_accepted), [data]);

  const groups = useMemo(() => {
    const preJoin = pool.filter((c) => STAGE_INDEX[c.stage] < STAGE_INDEX.joined);
    return {
      upcoming: preJoin,
      ready: preJoin.filter((c) => c.expectedJoining),
      blocked: preJoin.filter((c) => !c.expectedJoining),
      joined: pool.filter((c) => STAGE_INDEX[c.stage] >= STAGE_INDEX.joined),
    };
  }, [pool]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (groups[tab] || []).filter((c) => !q || [c.name, c.designation, c.site].join(" ").toLowerCase().includes(q));
  }, [groups, tab, search]);

  const columns = [
    {
      key: "name",
      label: "Candidate",
      render: (c) => (
        <span className="flex items-center gap-2">
          <Avatar name={c.name} size="sm" />
          <span className="font-medium">{c.name}</span>
        </span>
      ),
    },
    { key: "designation", label: "Position" },
    { key: "site", label: "Site" },
    { key: "expectedJoining", label: "Expected joining", render: (c) => fmtDate(c.expectedJoining) },
    ...(tab === "joined" ? [{ key: "actualJoining", label: "Actual joining", render: (c) => fmtDate(c.actualJoining) }] : []),
    {
      key: "documents",
      label: "Documents",
      sortValue: (c) => (c.documents.total ? c.documents.verified / c.documents.total : 0),
      render: (c) =>
        c.documents.total ? (
          <div className="w-28">
            <ProgressBar
              value={c.documents.verified}
              total={c.documents.total}
              tone={c.documents.verified >= c.documents.total ? "success" : "warning"}
            />
          </div>
        ) : (
          <span className="text-ink-muted">—</span>
        ),
    },
    { key: "stage", label: "Current stage", sortValue: (c) => STAGE_INDEX[c.stage], render: (c) => <StatusPill meta={candidateStatusMeta(c)} /> },
    { key: "appointmentStatus", label: "Appointment letter", render: (c) => (c.appointmentStatus ? <StatusPill meta={appointmentStatusMeta(c.appointmentStatus)} /> : "—") },
    {
      key: "nextAction",
      label: "Next action",
      sortValue: nextAction,
      render: (c) => nextAction(c) || <span className="text-ink-muted">Complete</span>,
    },
    {
      key: "actions",
      label: "Actions",
      sortable: false,
      render: (c) => (
        <span className="flex items-center gap-1">
          <IconButton icon={Eye} label={`Open ${c.name}`} onClick={() => navigate(`../candidates/${c.id}`)} />
          {caps.joining && STAGE_INDEX[c.stage] < STAGE_INDEX.joined ? (
            <IconButton icon={CalendarClock} label="Change joining date" onClick={() => setDateFor(c)} />
          ) : null}
          {caps.conversion && (caps.joining || c.stage === "joined") && isConvertible(c) ? (
            <button
              type="button"
              className={btn.ghost}
              onClick={(e) => {
                e.stopPropagation();
                setConvertId(c.id);
              }}
            >
              <UserCheck className="h-3.5 w-3.5" /> Convert
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-card border border-border bg-surface shadow-card">
        <div className="px-4 pt-1">
          <Tabs
            ariaLabel="Joining status"
            value={tab}
            onChange={setTab}
            tabs={[
              { key: "upcoming", label: "Upcoming", count: groups.upcoming.length },
              { key: "ready", label: "Date set", count: groups.ready.length },
              { key: "blocked", label: "Date missing", count: groups.blocked.length },
              { key: "joined", label: "Joined", count: groups.joined.length },
            ]}
          />
        </div>
        <div className={toolbarClass}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search candidate, designation, site…" className={searchClass} />
          <span className="ml-auto text-[11px] text-ink-muted">{filtered.length} results</span>
        </div>
        <div className="px-4 pb-4">
          <AsyncBoundary loading={loading} error={error} onRetry={reload}>
            <DataTable
              columns={columns}
              rows={filtered}
              onRowClick={(c) => navigate(`../candidates/${c.id}`)}
              initialSort={{ key: "expectedJoining", dir: "asc" }}
              emptyTitle="No candidates here"
              emptyMessage="Candidates appear here after the offer is accepted or skipped."
            />
          </AsyncBoundary>
        </div>
      </div>

      <ConvertModal open={Boolean(convertId)} candidate={pool.find((c) => c.id === convertId) || null} onClose={() => setConvertId(null)} />
      <JoiningDateModal open={Boolean(dateFor)} candidate={dateFor} onClose={() => setDateFor(null)} />
    </div>
  );
}
