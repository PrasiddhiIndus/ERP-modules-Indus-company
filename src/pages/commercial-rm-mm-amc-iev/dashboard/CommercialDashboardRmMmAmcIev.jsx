import React, { useMemo, useCallback } from "react";
import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ClipboardList, FilePlus2 } from "lucide-react";
import { fetchRmEnquiryStats } from "../rmEnquiryApi";
import {
  ChartPanel,
  DonutChart,
  RadialScoreChart,
  CHART_SERIES,
} from "../../../components/charts/DashboardCharts";
import { PageTaskHeader, SectionCard, KpiTile } from "../../../components/erpUi";
import {
  collectPoIdsForDashboardKpi,
  openCommercialDashboardView,
} from "../../commercial/commercialDashboardNav";

const normalizeStatus = (value) => String(value || "").trim().toLowerCase();

const RM_BASE = "/app/commercial/rm-mm-amc-iev";
const RM_PO_PATH = `${RM_BASE}/po-entry`;
const RM_ENQUIRY_PATH = `${RM_BASE}/manpower-management`;

function QuickActionLink({ to, label, hint, icon: Icon, tone }) {
  return (
    <Link
      to={to}
      className={`flex items-center gap-3 rounded-xl border px-3 py-3 transition hover:shadow-sm ${tone}`}
    >
      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/90 shadow-sm">
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{label}</span>
        {hint ? <span className="block text-[11px] text-ink-muted">{hint}</span> : null}
      </span>
    </Link>
  );
}

const CommercialDashboardRmMmAmcIev = ({ commercialPOs = [] }) => {
  const navigate = useNavigate();
  const [manpowerStats, setManpowerStats] = useState({
    total: 0,
    approved: 0,
    rejected: 0,
    pending: 0,
    ids: { total: [], approved: [], rejected: [], pending: [] },
  });
  const [manpowerError, setManpowerError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const loadManpowerStats = async () => {
      try {
        const stats = await fetchRmEnquiryStats();
        if (!cancelled) {
          setManpowerStats(stats);
          setManpowerError("");
        }
      } catch (error) {
        if (!cancelled) {
          setManpowerError(error?.message || "Could not load R&M enquiry data");
          setManpowerStats({
            total: 0,
            approved: 0,
            rejected: 0,
            pending: 0,
            ids: { total: [], approved: [], rejected: [], pending: [] },
          });
        }
      }
    };
    loadManpowerStats();
    return () => {
      cancelled = true;
    };
  }, []);

  const openPoKpi = useCallback(
    (kpiKey, label) => {
      openCommercialDashboardView(navigate, RM_PO_PATH, {
        label,
        ids: collectPoIdsForDashboardKpi(commercialPOs, kpiKey),
      });
    },
    [commercialPOs, navigate]
  );

  const openEnquiryKpi = useCallback(
    (kpiKey, label) => {
      const ids = manpowerStats.ids?.[kpiKey] || [];
      openCommercialDashboardView(navigate, RM_ENQUIRY_PATH, { label, ids });
    },
    [manpowerStats.ids, navigate]
  );

  const poStats = commercialPOs.reduce(
    (acc, po) => {
      acc.total += 1;
      const status = normalizeStatus(po.approvalStatus);
      if (status === "approved") acc.approved += 1;
      else if (status === "rejected") acc.rejected += 1;
      else if (status === "sent_for_approval") acc.sent += 1;
      else acc.draft += 1;
      return acc;
    },
    { total: 0, approved: 0, rejected: 0, sent: 0, draft: 0 }
  );

  const poMix = useMemo(
    () =>
      [
        { name: "Approved", value: poStats.approved },
        { name: "Sent", value: poStats.sent },
        { name: "Draft", value: poStats.draft },
        { name: "Rejected", value: poStats.rejected },
      ].filter((x) => x.value > 0),
    [poStats.approved, poStats.draft, poStats.rejected, poStats.sent]
  );

  const enquiryMix = useMemo(
    () =>
      [
        { name: "Approved", value: manpowerStats.approved },
        { name: "Pending", value: manpowerStats.pending },
        { name: "Rejected", value: manpowerStats.rejected },
      ].filter((x) => x.value > 0),
    [manpowerStats]
  );

  const approvalRate = poStats.total > 0 ? Math.round((poStats.approved / poStats.total) * 100) : 0;

  return (
    <div className="p-4 sm:p-6 erp-page-stack">
      <PageTaskHeader
        title="Overview"
        subtitle="R&M contracts and enquiry approval status."
      />

      {manpowerError ? (
        <p className="text-sm text-warning bg-warning-soft border border-warning-border rounded-md px-3 py-2">
          Enquiry dashboard data is unavailable. Please refresh and try again.
        </p>
      ) : null}

      <section className="space-y-2">
        <p className="type-mono-caption text-ink-muted px-0.5">Contracts</p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="Total PO/WO"
            value={String(poStats.total)}
            sub={`${poStats.draft} draft`}
            tone="border-sky-100"
            onClick={poStats.total > 0 ? () => openPoKpi("total", "Total PO/WO") : undefined}
          />
          <KpiTile
            label="PO/WO Approved"
            value={String(poStats.approved)}
            sub="Ready for billing"
            tone="border-emerald-100"
            onClick={poStats.approved > 0 ? () => openPoKpi("approved", "PO/WO Approved") : undefined}
          />
          <KpiTile
            label="Sent for Approval"
            value={String(poStats.sent)}
            sub="Awaiting decision"
            tone="border-amber-100"
            onClick={poStats.sent > 0 ? () => openPoKpi("sent", "Sent for Approval") : undefined}
          />
          <KpiTile
            label="Rejected"
            value={String(poStats.rejected)}
            sub="Needs revision"
            tone="border-rose-100"
            onClick={poStats.rejected > 0 ? () => openPoKpi("rejected", "Rejected PO/WO") : undefined}
          />
        </div>
      </section>

      <section className="space-y-2">
        <p className="type-mono-caption text-ink-muted px-0.5">Enquiries</p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="R&M Enquiries"
            value={String(manpowerStats.total)}
            sub="All enquiry records"
            tone="border-indigo-100"
            onClick={manpowerStats.total > 0 ? () => openEnquiryKpi("total", "R&M Enquiries") : undefined}
          />
          <KpiTile
            label="Approved"
            value={String(manpowerStats.approved)}
            sub="Cleared for next step"
            tone="border-emerald-100"
            onClick={manpowerStats.approved > 0 ? () => openEnquiryKpi("approved", "Enquiries Approved") : undefined}
          />
          <KpiTile
            label="Pending"
            value={String(manpowerStats.pending)}
            sub="Needs review"
            tone="border-amber-100"
            onClick={manpowerStats.pending > 0 ? () => openEnquiryKpi("pending", "Enquiries Pending") : undefined}
          />
          <KpiTile
            label="Rejected"
            value={String(manpowerStats.rejected)}
            sub="Closed as rejected"
            tone="border-rose-100"
            onClick={manpowerStats.rejected > 0 ? () => openEnquiryKpi("rejected", "Enquiries Rejected") : undefined}
          />
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ChartPanel title="PO / WO mix" height={240}>
          {poMix.length === 0 ? (
            <p className="py-16 text-center text-sm text-ink-muted">No contract data yet.</p>
          ) : (
            <DonutChart data={poMix} centerLabel="POs" centerValue={poStats.total} height={220} />
          )}
        </ChartPanel>
        <ChartPanel title="Enquiry mix" height={240}>
          {enquiryMix.length === 0 ? (
            <p className="py-16 text-center text-sm text-ink-muted">No enquiry data yet.</p>
          ) : (
            <DonutChart data={enquiryMix} centerLabel="Enquiries" centerValue={manpowerStats.total} height={220} />
          )}
        </ChartPanel>
        <ChartPanel title="PO approval rate" height={240}>
          <RadialScoreChart
            value={approvalRate}
            label="Approved"
            color={approvalRate >= 60 ? CHART_SERIES[5] : CHART_SERIES[2]}
            height={200}
          />
        </ChartPanel>
      </div>

      <SectionCard title="Quick Actions">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <QuickActionLink
            to={RM_PO_PATH}
            label="PO Entry"
            hint="Manage R&M contracts"
            icon={FilePlus2}
            tone="border-sky-100 bg-sky-50/50 hover:bg-sky-50"
          />
          <QuickActionLink
            to={RM_ENQUIRY_PATH}
            label="R&M Enquiries"
            hint="Review and approve enquiries"
            icon={ClipboardList}
            tone="border-indigo-100 bg-indigo-50/50 hover:bg-indigo-50"
          />
        </div>
      </SectionCard>
    </div>
  );
};

export default CommercialDashboardRmMmAmcIev;
