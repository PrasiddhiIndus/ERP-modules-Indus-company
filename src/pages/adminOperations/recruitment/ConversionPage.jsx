import React, { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ExternalLink, FileSignature, UserPlus } from "lucide-react";
import { STAGE_INDEX, appointmentStatusMeta, candidateStatusMeta } from "./recruitmentConfig";
import { isConvertible, isLetterDue, nextAction } from "./recruitmentFlow";
import { listCandidates } from "./recruitmentService";
import { AsyncBoundary, Avatar, DataTable, SearchBox, StatusPill, Tabs, btn, fmtDate, searchClass, toolbarClass, useCapabilities, useRecruitmentData } from "./RecruitmentUi";
import { ConvertModal } from "./RecruitmentForms";

function employeeMasterPath(c) {
  return c.employeeMasterId ? `/app/admin/employee/master/${c.employeeMasterId}` : "/app/admin/employee/master";
}

export default function ConversionPage() {
  const navigate = useNavigate();
  const caps = useCapabilities();
  const { data, loading, error, reload } = useRecruitmentData(listCandidates);
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get("tab") === "letters" ? "letters" : "pending");
  const [search, setSearch] = useState("");
  const [convertId, setConvertId] = useState(null);

  const groups = useMemo(() => {
    const all = data || [];
    return {
      pending: all.filter(isConvertible),
      letters: all.filter(isLetterDue),
      converted: all.filter((c) => c.stage === "employee_created"),
    };
  }, [data]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups[tab].filter((c) => !q || [c.name, c.employeeCode, c.designation, c.site].join(" ").toLowerCase().includes(q));
  }, [tab, search, groups]);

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
    { key: "employeeCode", label: "Employee code", render: (c) => <span className="font-mono text-[11px]">{c.employeeCode || "—"}</span> },
    { key: "designation", label: "Position" },
    { key: "site", label: "Site" },
    { key: "joining", label: "Date of joining", sortValue: (c) => c.actualJoining || c.expectedJoining || "", render: (c) => fmtDate(c.actualJoining || c.expectedJoining) },
    { key: "convertedAt", label: "Converted", render: (c) => (c.convertedAt ? `${fmtDate(c.convertedAt)}${c.convertedBy ? ` · ${c.convertedBy}` : ""}` : "—") },
    { key: "stage", label: "Current stage", sortValue: (c) => STAGE_INDEX[c.stage], render: (c) => <StatusPill meta={candidateStatusMeta(c)} /> },
    { key: "appointmentStatus", label: "Appointment letter", render: (c) => (c.appointmentStatus ? <StatusPill meta={appointmentStatusMeta(c.appointmentStatus)} /> : "—") },
    { key: "nextAction", label: "Next action", sortValue: nextAction, render: (c) => nextAction(c) || <span className="text-ink-muted">Complete</span> },
    {
      key: "actions",
      label: "Actions",
      sortable: false,
      render: (c) =>
        tab === "letters" ? (
          <Link to={`../candidates/${c.id}?tab=appointment`} onClick={(e) => e.stopPropagation()} className={btn.primary}>
            <FileSignature className="h-3.5 w-3.5" /> Appointment letter
          </Link>
        ) : c.conversionStatus === "converted" ? (
          <Link to={employeeMasterPath(c)} onClick={(e) => e.stopPropagation()} className={btn.secondary}>
            <ExternalLink className="h-3.5 w-3.5" /> Open employee
          </Link>
        ) : caps.conversion && (caps.joining || c.stage === "joined") ? (
          <button
            type="button"
            className={btn.primary}
            onClick={(e) => {
              e.stopPropagation();
              setConvertId(c.id);
            }}
          >
            <UserPlus className="h-3.5 w-3.5" /> Convert
          </button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-card border border-border bg-surface shadow-card">
        <div className="px-4 pt-1">
          <Tabs
            ariaLabel="Conversion status"
            value={tab}
            onChange={setTab}
            tabs={[
              { key: "pending", label: "Ready to convert", count: groups.pending.length },
              { key: "letters", label: "Appointment letter due", count: groups.letters.length },
              { key: "converted", label: "Converted", count: groups.converted.length },
            ]}
          />
        </div>
        <div className={toolbarClass}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, employee code, site…" className={searchClass} />
          <span className="ml-auto text-[11px] text-ink-muted">{rows.length} results</span>
        </div>
        <div className="px-4 pb-4">
          <AsyncBoundary loading={loading} error={error} onRetry={reload}>
            <DataTable
              columns={columns}
              rows={rows}
              onRowClick={(c) => navigate(`../candidates/${c.id}`)}
              initialSort={{ key: "joining", dir: "desc" }}
              emptyTitle={tab === "pending" ? "Everyone is converted" : "No candidates"}
              emptyMessage="Candidates appear here once their offer is accepted or skipped."
            />
          </AsyncBoundary>
        </div>
      </div>

      <ConvertModal open={Boolean(convertId)} candidate={(data || []).find((c) => c.id === convertId) || null} onClose={() => setConvertId(null)} />
    </div>
  );
}
