import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ClipboardList,
  Eye,
  FilePlus2,
  FileText,
  Loader2,
  Plus,
  RefreshCw,
  Users,
} from "lucide-react";
import { useBilling } from "../../contexts/BillingContext";
import { supabase } from "../../lib/supabase";
import { PageTaskHeader, SectionCard, KpiTile, CollapsibleHelp } from "../../components/erpUi";
import ManpowerEnquiryPreviewModal, { verticalTone } from "./components/ManpowerEnquiryPreviewModal";
import {
  INQUIRY_DB_COLUMNS,
  getExcelInquiryFields,
} from "./utils/manpowerEnquiryExcelFields";
import {
  STATUS_CHART_COLORS,
  VERTICAL_COLORS,
  collectEnquiryIdsForDashboardKpi,
  computeDashboardStats,
  countByMonth,
  countByStatus,
  countByVertical,
} from "./utils/manpowerInquiryDashboard";
import { CHART_SERIES, UI_TOKENS } from "../../theme/tokens";
import {
  DEFAULT_BID_DEADLINE_REMINDER_DAYS,
  formatReminderDaysLabel,
  getCommercialTimelineSettings,
  saveCommercialTimelineSettings,
} from "./utils/commercialTimelineSettings";
import {
  collectPoIdsForDashboardKpi,
  openCommercialDashboardView,
} from "../commercial/commercialDashboardNav";

const MANPOWER_BASE = "/app/commercial/manpower-training/manpower-management";
const MT_BASE = "/app/commercial/manpower-training";
const PO_ENTRY_PATH = `${MT_BASE}/po-entry`;
const PRESET_REMINDER_DAYS = [15, 7, 3, 1];

const normalizeStatus = (value) => String(value || "").trim().toLowerCase();

function formatInrCompact(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n >= 10000000) return `₹ ${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `₹ ${(n / 100000).toFixed(2)} L`;
  return `₹ ${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

function daysSince(dateValue) {
  if (!dateValue) return null;
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.max(0, Math.floor((today - d) / (24 * 60 * 60 * 1000)));
}

function poContractValue(po) {
  const raw = po?.totalContractValue ?? po?.total_contract_value ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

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
        <span className="block text-sm font-semibold text-gray-900">{label}</span>
        {hint ? <span className="block text-[11px] text-gray-600">{hint}</span> : null}
      </span>
    </Link>
  );
}

const CommercialMtDashboard = () => {
  const navigate = useNavigate();
  const { commercialPOs } = useBilling();
  const [enquiries, setEnquiries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [previewRow, setPreviewRow] = useState(null);

  const [timelineSettings, setTimelineSettings] = useState(() => getCommercialTimelineSettings());
  const [customDay, setCustomDay] = useState("");
  const [timelineMessage, setTimelineMessage] = useState("");

  const loadEnquiries = useCallback(async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const { data, error: queryError } = await supabase
        .from("manpower_enquiries")
        .select(INQUIRY_DB_COLUMNS.join(", "))
        .order("created_at", { ascending: false });
      if (queryError) throw queryError;
      setEnquiries(data || []);
      setError("");
    } catch (err) {
      console.error(err);
      setError("Could not load enquiry overview. Please refresh and try again.");
      setEnquiries([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadEnquiries();
  }, [loadEnquiries]);

  const poStats = useMemo(() => {
    return (commercialPOs || []).reduce(
      (acc, po) => {
        acc.total += 1;
        acc.totalValue += poContractValue(po);
        const status = normalizeStatus(po.approvalStatus ?? po.approval_status);
        if (status === "approved") {
          acc.approved += 1;
          acc.approvedValue += poContractValue(po);
        } else if (status === "rejected") {
          acc.rejected += 1;
          acc.rejectedValue += poContractValue(po);
        } else if (status === "sent_for_approval" || status === "sent") {
          acc.sent += 1;
        } else {
          acc.draft += 1;
        }
        return acc;
      },
      { total: 0, approved: 0, rejected: 0, sent: 0, draft: 0, totalValue: 0, approvedValue: 0, rejectedValue: 0 }
    );
  }, [commercialPOs]);

  const enquiryStats = useMemo(() => computeDashboardStats(enquiries), [enquiries]);
  const statusData = useMemo(() => countByStatus(enquiries), [enquiries]);
  const verticalData = useMemo(() => countByVertical(enquiries), [enquiries]);
  const trendData = useMemo(() => {
    const months = countByMonth(enquiries);
    return months.map((row) => {
      const [y, m] = String(row.key || "").split("-");
      const label =
        y && m
          ? new Date(Number(y), Number(m) - 1, 1).toLocaleString("en-IN", { month: "short", year: "2-digit" })
          : row.name;
      return { ...row, label };
    });
  }, [enquiries]);

  const statusTotal = useMemo(() => statusData.reduce((sum, d) => sum + d.value, 0), [statusData]);

  const openPoKpi = useCallback(
    (kpiKey, label) => {
      openCommercialDashboardView(navigate, PO_ENTRY_PATH, {
        label,
        ids: collectPoIdsForDashboardKpi(commercialPOs, kpiKey),
      });
    },
    [commercialPOs, navigate]
  );

  const openEnquiryKpi = useCallback(
    (kpiKey, label) => {
      openCommercialDashboardView(navigate, MANPOWER_BASE, {
        label,
        ids: collectEnquiryIdsForDashboardKpi(enquiries, kpiKey),
      });
    },
    [enquiries, navigate]
  );

  const pendingApprovalRows = useMemo(() => {
    return enquiries
      .filter((row) => {
        const s = String(row.status || "Pending").toLowerCase();
        return s === "pending" || s === "new" || s === "";
      })
      .sort((a, b) => {
        const fa = getExcelInquiryFields(a);
        const fb = getExcelInquiryFields(b);
        const da = daysSince(fa.receivedDate || a.created_at) ?? 0;
        const db = daysSince(fb.receivedDate || b.created_at) ?? 0;
        return db - da;
      })
      .slice(0, 8);
  }, [enquiries]);

  const reminderSet = useMemo(() => new Set(timelineSettings.reminderDays || []), [timelineSettings]);

  const toggleReminderDay = (day) => {
    setTimelineMessage("");
    setTimelineSettings((prev) => {
      const next = new Set(prev.reminderDays || []);
      if (next.has(day)) next.delete(day);
      else next.add(day);
      const days = [...next].sort((a, b) => b - a);
      return { reminderDays: days.length ? days : [...DEFAULT_BID_DEADLINE_REMINDER_DAYS] };
    });
  };

  const addCustomReminderDay = () => {
    const day = Math.trunc(Number(customDay));
    if (!Number.isFinite(day) || day <= 0) {
      setTimelineMessage("Enter a valid custom day (for example: 10).");
      return;
    }
    setTimelineSettings((prev) => {
      const next = new Set(prev.reminderDays || []);
      next.add(day);
      return { reminderDays: [...next].sort((a, b) => b - a) };
    });
    setCustomDay("");
    setTimelineMessage("");
  };

  const handleSaveTimelineSettings = () => {
    const saved = saveCommercialTimelineSettings({ reminderDays: timelineSettings.reminderDays });
    setTimelineSettings(saved);
    setTimelineMessage(`Timeline reminders saved: ${formatReminderDaysLabel(saved.reminderDays)}.`);
  };

  const handleResetTimelineSettings = () => {
    const saved = saveCommercialTimelineSettings({ reminderDays: DEFAULT_BID_DEADLINE_REMINDER_DAYS });
    setTimelineSettings(saved);
    setCustomDay("");
    setTimelineMessage(`Reset to default reminders: ${formatReminderDaysLabel(saved.reminderDays)}.`);
  };

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center p-6 text-ink-muted">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-accent" />
        Loading commercial overview…
      </div>
    );
  }

  return (
    <div className="erp-page-stack p-4 sm:p-6">
      <PageTaskHeader
        title="Overview"
        subtitle="Contracts, enquiries, and bid deadlines for Manpower / Training."
      >
        <button
          type="button"
          onClick={() => loadEnquiries({ silent: true })}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium text-ink-secondary hover:bg-surface-sunken disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </PageTaskHeader>

      {error ? (
        <p className="rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning">
          {error}
        </p>
      ) : null}

      <section className="space-y-2">
        <p className="type-mono-caption text-ink-muted px-0.5">Contracts</p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <KpiTile
            label="PO / WO Created"
            value={String(poStats.total)}
            sub={formatInrCompact(poStats.totalValue)}
            tone="border-sky-100"
            onClick={poStats.total > 0 ? () => openPoKpi("total", "PO / WO Created") : undefined}
          />
          <KpiTile
            label="PO / WO Approved"
            value={String(poStats.approved)}
            sub={formatInrCompact(poStats.approvedValue)}
            tone="border-emerald-100"
            onClick={poStats.approved > 0 ? () => openPoKpi("approved", "PO / WO Approved") : undefined}
          />
          <KpiTile
            label="Sent for Approval"
            value={String(poStats.sent)}
            sub={`${poStats.draft} draft · ${poStats.rejected} rejected`}
            tone="border-amber-100"
            onClick={poStats.sent > 0 ? () => openPoKpi("sent", "Sent for Approval") : undefined}
          />
        </div>
      </section>

      <section className="space-y-2">
        <p className="type-mono-caption text-ink-muted px-0.5">Enquiries</p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="Total Enquiries"
            value={String(enquiryStats.total)}
            sub={`${enquiryStats.approved} approved · ${enquiryStats.rejected} regretted`}
            tone="border-purple-100"
            onClick={enquiryStats.total > 0 ? () => openEnquiryKpi("total", "Total Enquiries") : undefined}
          />
          <KpiTile
            label="Overdue"
            value={String(enquiryStats.overdue)}
            sub="Past submission deadline"
            tone="border-rose-100"
            onClick={enquiryStats.overdue > 0 ? () => openEnquiryKpi("overdue", "Overdue Enquiries") : undefined}
          />
          <KpiTile
            label="Due in 7 Days"
            value={String(enquiryStats.dueSoon)}
            sub="Open enquiries nearing due"
            tone="border-orange-100"
            onClick={enquiryStats.dueSoon > 0 ? () => openEnquiryKpi("dueSoon", "Due in 7 Days") : undefined}
          />
          <KpiTile
            label="Pipeline Value"
            value={formatInrCompact(enquiryStats.totalValue)}
            sub="Approx. value (WO taxes)"
            tone="border-indigo-100"
            onClick={enquiryStats.total > 0 ? () => openEnquiryKpi("total", "Pipeline Value") : undefined}
          />
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <SectionCard title="Enquiry Status" right={<span className="text-[11px] text-ink-muted">{statusTotal} total</span>}>
          {statusData.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-muted">No enquiry data yet.</p>
          ) : (
            <div className="flex flex-col items-center gap-4 sm:flex-row">
              <div className="relative h-52 w-full max-w-[220px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={statusData} dataKey="value" nameKey="name" innerRadius={52} outerRadius={78} paddingAngle={2}>
                      {statusData.map((entry) => (
                        <Cell key={entry.name} fill={entry.fill || STATUS_CHART_COLORS.Unknown} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(value, name) => [`${value}`, name]} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-xl font-bold tabular-nums text-ink">{statusTotal}</span>
                  <span className="text-[10px] text-ink-muted">Total</span>
                </div>
              </div>
              <ul className="w-full space-y-2 sm:flex-1">
                {statusData.map((item) => {
                  const pct = statusTotal ? ((item.value / statusTotal) * 100).toFixed(1) : "0.0";
                  return (
                    <li key={item.name} className="flex items-center justify-between gap-3 text-xs">
                      <span className="inline-flex items-center gap-2 text-ink-secondary">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.fill }} />
                        {item.name}
                      </span>
                      <span className="font-medium tabular-nums text-ink">
                        {item.value} · {pct}%
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Enquiry Monthly Trend">
          {trendData.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-muted">No monthly trend available yet.</p>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="mtEnquiryTrend" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={CHART_SERIES[1]} stopOpacity={0.35} />
                      <stop offset="95%" stopColor={CHART_SERIES[1]} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={UI_TOKENS.chartGrid} />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: UI_TOKENS.chartAxis }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: UI_TOKENS.chartAxis }} width={28} />
                  <Tooltip />
                  <Area type="monotone" dataKey="count" name="Enquiries" stroke={CHART_SERIES[1]} fill="url(#mtEnquiryTrend)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </SectionCard>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <SectionCard
          className="xl:col-span-2"
          title="Pending Approvals"
          right={
            <button
              type="button"
              onClick={() => openEnquiryKpi("pending", "Pending Enquiries")}
              disabled={enquiryStats.pending <= 0}
              className="text-[11px] font-medium text-accent hover:underline disabled:opacity-40 disabled:no-underline"
            >
              Open filtered list
            </button>
          }
        >
          {pendingApprovalRows.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-muted">No pending enquiries.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="border-b border-border bg-surface-sunken text-[11px] uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Enquiry ID</th>
                    <th className="px-3 py-2.5 font-semibold">Client</th>
                    <th className="px-3 py-2.5 font-semibold">Type</th>
                    <th className="px-3 py-2.5 font-semibold">Pending Since</th>
                    <th className="px-3 py-2.5 font-semibold">Assigned To</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Preview</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60 bg-surface">
                  {pendingApprovalRows.map((row) => {
                    const fields = getExcelInquiryFields(row);
                    const pendingDays = daysSince(fields.receivedDate || row.created_at);
                    const urgent = (pendingDays ?? 0) >= 5;
                    return (
                      <tr key={row.id} className="hover:bg-accent-soft/40">
                        <td className="px-3 py-2.5 font-medium text-accent">{row.enquiry_number || "—"}</td>
                        <td className="px-3 py-2.5 text-ink">{fields.clientName || "—"}</td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-medium ${verticalTone(fields.vertical || "")}`}
                          >
                            {fields.vertical || "—"}
                          </span>
                        </td>
                        <td className={`px-3 py-2.5 tabular-nums ${urgent ? "font-semibold text-critical" : "text-ink-secondary"}`}>
                          {pendingDays == null ? "—" : `${pendingDays} day${pendingDays === 1 ? "" : "s"}`}
                        </td>
                        <td className="px-3 py-2.5 text-ink-secondary">{fields.enquiryAssignedTo || "Unassigned"}</td>
                        <td className="px-3 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={() => setPreviewRow(row)}
                            title="Preview enquiry details"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface text-accent hover:bg-accent-soft"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Vertical Mix">
          {verticalData.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-muted">No vertical data yet.</p>
          ) : (
            <ul className="space-y-3">
              {verticalData.map((item) => {
                const pct = enquiryStats.total ? Math.round((item.value / enquiryStats.total) * 100) : 0;
                return (
                  <li key={item.name}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-medium text-ink">{item.name}</span>
                      <span className="tabular-nums text-ink-muted">
                        {item.value} · {pct}%
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-surface-sunken">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: item.fill || VERTICAL_COLORS.Unspecified }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </SectionCard>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard title="Quick Actions">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <QuickActionLink
              to={`${MANPOWER_BASE}?new=1`}
              label="Add Enquiry"
              hint="Create a new enquiry"
              icon={Plus}
              tone="border-purple-100 bg-purple-50/50 hover:bg-purple-50"
            />
            <QuickActionLink
              to={MANPOWER_BASE}
              label="Enquiry Master"
              hint="Track all enquiries"
              icon={ClipboardList}
              tone="border-border bg-surface-sunken/80 hover:bg-surface-sunken"
            />
            <QuickActionLink
              to={PO_ENTRY_PATH}
              label="Contract Management"
              hint="Create or update PO/WO"
              icon={FilePlus2}
              tone="border-sky-100 bg-sky-50/50 hover:bg-sky-50"
            />
            <QuickActionLink
              to={`${MT_BASE}/contact-log`}
              label="Contact Log"
              hint="Client communication"
              icon={Users}
              tone="border-indigo-100 bg-indigo-50/50 hover:bg-indigo-50"
            />
            <QuickActionLink
              to={`${MT_BASE}/internal-quotation`}
              label="Internal Quotation"
              hint="Prepare commercial quote"
              icon={FileText}
              tone="border-emerald-100 bg-emerald-50/50 hover:bg-emerald-50"
            />
          </div>
        </SectionCard>

        <SectionCard title="Bid Deadline Reminders">
          <p className="text-[11px] text-ink-secondary">
            Active: <span className="font-medium text-ink">{formatReminderDaysLabel(timelineSettings.reminderDays)}</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {PRESET_REMINDER_DAYS.map((day) => {
              const selected = reminderSet.has(day);
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => toggleReminderDay(day)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    selected
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-border bg-surface text-ink-muted hover:bg-surface-sunken"
                  }`}
                >
                  {day} Day{day === 1 ? "" : "s"}
                </button>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="number"
              min="1"
              value={customDay}
              onChange={(e) => {
                setCustomDay(e.target.value);
                setTimelineMessage("");
              }}
              placeholder="Custom day"
              className="h-8 w-28 rounded border border-border px-2 text-xs bg-surface"
            />
            <button
              type="button"
              onClick={addCustomReminderDay}
              className="h-8 rounded border border-border bg-surface px-3 text-xs font-medium text-ink-secondary hover:bg-surface-sunken"
            >
              Add
            </button>
            <button
              type="button"
              onClick={handleSaveTimelineSettings}
              className="h-8 rounded bg-accent px-3 text-xs font-medium text-white hover:opacity-90"
            >
              Save
            </button>
            <button
              type="button"
              onClick={handleResetTimelineSettings}
              className="h-8 rounded border border-border bg-surface px-3 text-xs font-medium text-ink-secondary hover:bg-surface-sunken"
            >
              Reset
            </button>
          </div>
          {timelineMessage ? (
            <p className="mt-2 rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[11px] text-emerald-800">
              {timelineMessage}
            </p>
          ) : null}
          <CollapsibleHelp label="how reminders work">
            Reminders alert assignees before bid submission deadlines. Presets and custom days only change notification timing — they do not change enquiry or PO data.
          </CollapsibleHelp>
        </SectionCard>
      </div>

      {previewRow ? (
        <ManpowerEnquiryPreviewModal row={previewRow} onClose={() => setPreviewRow(null)} />
      ) : null}
    </div>
  );
};

export default CommercialMtDashboard;
