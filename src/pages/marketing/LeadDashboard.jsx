import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, RefreshCw, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { KpiTile, PageTaskHeader } from '../../components/erpUi';
import {
  AreaTrendChart,
  BarCompareChart,
  CHART_SERIES,
  ChartPanel,
  DonutChart,
} from '../../components/charts/DashboardCharts';
import {
  LEAD_AXIS,
  LEAD_DIMENSIONS,
  activeFilterEntries,
  bucketLeadsByMonth,
  emptyLeadFilters,
  filterLeads,
  groupLeadsBy,
  summarizeLeads,
  topSlices,
} from './lib/leadInsights';

const MAX_LEADS = 5000;

/** Colour dots + counts under each chart; clicking a row filters the dashboard. */
function BreakdownList({ rows, activeValue, onPick, colorFrom = 0, nameHeader = 'Name' }) {
  if (!rows.length) {
    return <p className="type-meta text-ink-muted px-1 py-2">Nothing recorded yet.</p>;
  }
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2 px-2 pb-1.5 type-mono-caption text-ink-muted">
        <span className="min-w-0 flex-1 truncate">{nameHeader}</span>
        <span className="shrink-0 tabular-nums">Leads</span>
        <span className="w-10 shrink-0 text-right">Share</span>
      </div>
      <ul className="min-w-0 space-y-0.5 max-h-[220px] overflow-y-auto pr-1">
        {rows.map((row, i) => {
          const selected = activeValue === row.name;
          return (
            <li key={row.name} className="min-w-0">
              <button
                type="button"
                onClick={() => onPick(row.name)}
                disabled={row.__rest}
                className={`w-full min-w-0 flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                  selected ? 'bg-accent-soft' : 'hover:bg-row-hover'
                } ${row.__rest ? 'cursor-default opacity-70' : ''}`}
                title={row.__rest ? 'Smaller values grouped together' : `Show only ${row.name}`}
              >
                <span
                  className="h-2.5 w-2.5 rounded-sm shrink-0"
                  style={{ background: CHART_SERIES[(i + colorFrom) % CHART_SERIES.length] }}
                />
                <span className={`type-table-cell min-w-0 flex-1 truncate ${selected ? 'text-ink font-medium' : 'text-ink-secondary'}`}>
                  {row.name}
                </span>
                <span className="type-num shrink-0 tabular-nums text-ink">{row.value}</span>
                <span className="type-meta text-ink-muted w-10 shrink-0 text-right tabular-nums">{row.share}%</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AxisKey({ y, x }) {
  return (
    <span className="block mt-0.5 text-ink-muted">
      Y-axis: {y} · X-axis: {x}
    </span>
  );
}

export default function LeadDashboard() {
  const navigate = useNavigate();
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filters, setFilters] = useState(emptyLeadFilters);

  useEffect(() => {
    loadLeads();
  }, []);

  const loadLeads = async () => {
    try {
      setLoading(true);
      setLoadError('');
      const { data, error } = await supabase
        .from('marketing_leads')
        .select(
          'id, company, project, industry, project_state, project_stage, project_type, ownership, location, district, contact_person, sheet_updated_on, created_at'
        )
        .order('sheet_updated_on', { ascending: false, nullsFirst: false })
        .limit(MAX_LEADS);
      if (error) throw error;
      setLeads(data || []);
    } catch (error) {
      console.error('Error loading leads:', error);
      const msg = String(error?.message || '');
      setLoadError(
        /relation|does not exist|schema cache/i.test(msg)
          ? 'Lead records are not available yet. Ask support to apply the latest update, then refresh.'
          : 'Could not load leads. Try again.'
      );
      setLeads([]);
    } finally {
      setLoading(false);
    }
  };

  /** Clicking the same value again clears that filter. */
  const pick = (key) => (value) => {
    setFilters((prev) => ({ ...prev, [key]: prev[key] === value ? null : value }));
  };

  const clearAll = () => setFilters(emptyLeadFilters());

  const activeFilters = activeFilterEntries(filters);
  const filtered = useMemo(() => filterLeads(leads, filters), [leads, filters]);
  const summary = useMemo(() => summarizeLeads(filtered), [filtered]);
  const totals = useMemo(() => summarizeLeads(leads), [leads]);

  /** Each chart ignores its own filter so users can switch selection inside it. */
  const breakdowns = useMemo(() => {
    const out = {};
    LEAD_DIMENSIONS.forEach((d) => {
      out[d.key] = groupLeadsBy(filterLeads(leads, filters, d.key), d.key);
    });
    return out;
  }, [leads, filters]);

  const trend = useMemo(() => bucketLeadsByMonth(filtered, 12), [filtered]);

  const countFormatter = (v) => `${v} lead${v === 1 ? '' : 's'}`;

  const stageRows = topSlices(breakdowns.project_stage || [], 6);
  const stageTotal = stageRows.reduce((sum, r) => sum + r.value, 0);
  const industryRows = topSlices(breakdowns.industry || [], 8);
  const stateRows = topSlices(breakdowns.project_state || [], 8);
  const typeRows = topSlices(breakdowns.project_type || [], 5);
  const ownershipRows = topSlices(breakdowns.ownership || [], 5);

  const isEmpty = !loading && !loadError && leads.length === 0;

  return (
    <div className="w-full min-w-0">
      <div className="mx-auto max-w-[1400px] min-w-0 space-y-4">
        <PageTaskHeader
          title="Lead Dashboard"
          subtitle="Project leads by industry, project state, project stage, project type and ownership. Click a slice, bar or list row to focus the page."
        >
          <button
            type="button"
            onClick={loadLeads}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-surface text-sm text-ink-secondary hover:border-accent-border disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => navigate('/app/marketing/lead-master')}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-accent text-white text-sm hover:bg-accent-deep"
          >
            Open Lead Master
            <ArrowRight className="w-4 h-4" />
          </button>
        </PageTaskHeader>

        {loadError ? (
          <div className="rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning">
            {loadError}
          </div>
        ) : null}

        {isEmpty ? (
          <div className="rounded-card border border-border bg-surface shadow-card p-10 text-center">
            <p className="type-card-title text-ink">No leads to chart yet</p>
            <p className="type-meta text-ink-muted mt-1.5">
              Upload the lead sheet in Lead Master and this dashboard fills in automatically.
            </p>
            <button
              type="button"
              onClick={() => navigate('/app/marketing/lead-master')}
              className="mt-4 inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-accent text-white text-sm hover:bg-accent-deep"
            >
              Go to Lead Master
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 min-w-0">
              <KpiTile
                label="Total leads"
                value={loading ? '…' : summary.leads}
                sub={activeFilters.length ? `of ${totals.leads} in Lead Master` : 'From Lead Master'}
              />
              <KpiTile
                label="Companies"
                value={loading ? '…' : summary.companies}
                sub="Distinct company names"
              />
              <KpiTile
                label="Project states"
                value={loading ? '…' : summary.states}
                sub="Distinct project states"
              />
              <KpiTile
                label="Industries"
                value={loading ? '…' : summary.industries}
                sub={`${summary.stages} project stage${summary.stages === 1 ? '' : 's'}`}
              />
            </div>

            {activeFilters.length ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-accent-border bg-accent-soft px-3 py-2 min-w-0">
                <span className="type-meta text-ink-secondary shrink-0">Focused on:</span>
                {activeFilters.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setFilters((prev) => ({ ...prev, [f.key]: null }))}
                    className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-ink hover:border-accent"
                    title={`Remove ${f.label} filter`}
                  >
                    <span className="text-ink-muted shrink-0">{f.label}:</span>
                    <span className="truncate">{f.value}</span>
                    <X className="w-3 h-3 shrink-0" />
                  </button>
                ))}
                <button
                  type="button"
                  onClick={clearAll}
                  className="ml-auto text-xs font-medium text-accent hover:underline"
                >
                  Clear all
                </button>
              </div>
            ) : null}

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-stretch min-w-0">
              <ChartPanel
                className="min-w-0"
                title="Project stage"
                subtitle={
                  <>
                    <span className="block type-truncate">Share of leads by project stage</span>
                    <AxisKey y={LEAD_AXIS.project_stage} x={LEAD_AXIS.leads} />
                  </>
                }
                height="auto"
                right={
                  filters.project_stage ? (
                    <span
                      className="erp-badge max-w-[9rem] overflow-hidden border-info-border bg-info-soft text-info"
                      title={filters.project_stage}
                    >
                      <span className="truncate">{filters.project_stage}</span>
                    </span>
                  ) : null
                }
              >
                <div className="mx-auto w-full max-w-[240px]">
                  <DonutChart
                    data={stageRows}
                    height={200}
                    centerLabel="Leads"
                    centerValue={stageTotal}
                    formatter={countFormatter}
                    activeName={filters.project_stage}
                    onSliceClick={(d) => d?.name && !d.__rest && pick('project_stage')(d.name)}
                  />
                </div>
                <div className="mt-3 border-t border-divider pt-3 min-w-0">
                  <BreakdownList
                    rows={breakdowns.project_stage || []}
                    activeValue={filters.project_stage}
                    onPick={pick('project_stage')}
                    nameHeader={LEAD_AXIS.project_stage}
                  />
                </div>
              </ChartPanel>

              <ChartPanel
                className="min-w-0"
                title="Industry"
                subtitle={
                  <>
                    <span className="block type-truncate">Top industries by number of leads</span>
                    <AxisKey y={LEAD_AXIS.industry} x={LEAD_AXIS.leads} />
                  </>
                }
                height="auto"
              >
                <div className="min-w-0 w-full">
                  <BarCompareChart
                    data={industryRows}
                    height={248}
                    layout="horizontal"
                    categoryWidth={100}
                    series={[{ key: 'value', name: LEAD_AXIS.leads, color: CHART_SERIES[1] }]}
                    xTickFormatter={(v) => String(v)}
                    formatter={countFormatter}
                    activeName={filters.industry}
                    xAxisLabel={LEAD_AXIS.leads}
                    onBarClick={(d) => d?.name && !d.__rest && pick('industry')(d.name)}
                  />
                </div>
                <div className="mt-3 border-t border-divider pt-3 min-w-0">
                  <BreakdownList
                    rows={breakdowns.industry || []}
                    activeValue={filters.industry}
                    onPick={pick('industry')}
                    colorFrom={1}
                    nameHeader={LEAD_AXIS.industry}
                  />
                </div>
              </ChartPanel>

              <ChartPanel
                className="min-w-0"
                title="Project state"
                subtitle={
                  <>
                    <span className="block type-truncate">Top project states by number of leads</span>
                    <AxisKey y={LEAD_AXIS.project_state} x={LEAD_AXIS.leads} />
                  </>
                }
                height="auto"
              >
                <div className="min-w-0 w-full">
                  <BarCompareChart
                    data={stateRows}
                    height={248}
                    layout="horizontal"
                    categoryWidth={100}
                    series={[{ key: 'value', name: LEAD_AXIS.leads, color: CHART_SERIES[2] }]}
                    xTickFormatter={(v) => String(v)}
                    formatter={countFormatter}
                    activeName={filters.project_state}
                    xAxisLabel={LEAD_AXIS.leads}
                    onBarClick={(d) => d?.name && !d.__rest && pick('project_state')(d.name)}
                  />
                </div>
                <div className="mt-3 border-t border-divider pt-3 min-w-0">
                  <BreakdownList
                    rows={breakdowns.project_state || []}
                    activeValue={filters.project_state}
                    onPick={pick('project_state')}
                    colorFrom={2}
                    nameHeader={LEAD_AXIS.project_state}
                  />
                </div>
              </ChartPanel>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch min-w-0">
              <ChartPanel
                className="min-w-0"
                title="Project type"
                subtitle={
                  <>
                    <span className="block type-truncate">Share of leads by project type</span>
                    <AxisKey y={LEAD_AXIS.project_type} x={LEAD_AXIS.leads} />
                  </>
                }
                height="auto"
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
                  <div className="w-full sm:w-44 shrink-0 min-w-0">
                    <DonutChart
                      data={typeRows}
                      height={168}
                      centerLabel="Leads"
                      formatter={countFormatter}
                      activeName={filters.project_type}
                      onSliceClick={(d) => d?.name && !d.__rest && pick('project_type')(d.name)}
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <BreakdownList
                      rows={typeRows}
                      activeValue={filters.project_type}
                      onPick={pick('project_type')}
                      nameHeader={LEAD_AXIS.project_type}
                    />
                  </div>
                </div>
              </ChartPanel>

              <ChartPanel
                className="min-w-0"
                title="Ownership"
                subtitle={
                  <>
                    <span className="block type-truncate">Share of leads by ownership</span>
                    <AxisKey y={LEAD_AXIS.ownership} x={LEAD_AXIS.leads} />
                  </>
                }
                height="auto"
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
                  <div className="w-full sm:w-44 shrink-0 min-w-0">
                    <DonutChart
                      data={ownershipRows}
                      height={168}
                      centerLabel="Leads"
                      formatter={countFormatter}
                      activeName={filters.ownership}
                      onSliceClick={(d) => d?.name && !d.__rest && pick('ownership')(d.name)}
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <BreakdownList
                      rows={ownershipRows}
                      activeValue={filters.ownership}
                      onPick={pick('ownership')}
                      nameHeader={LEAD_AXIS.ownership}
                    />
                  </div>
                </div>
              </ChartPanel>
            </div>

            <ChartPanel
              className="min-w-0"
              title="Lead activity by month"
              subtitle={
                <>
                  <span className="block type-truncate">Leads counted by Updated on date · last 12 months</span>
                  <AxisKey y={LEAD_AXIS.leads} x={LEAD_AXIS.month} />
                </>
              }
              height="auto"
            >
              <div className="min-w-0 w-full">
                <AreaTrendChart
                  data={trend}
                  height={260}
                  series={[{ key: 'value', name: LEAD_AXIS.leads, color: CHART_SERIES[0] }]}
                  yTickFormatter={(v) => String(v)}
                  formatter={countFormatter}
                  xAxisLabel={LEAD_AXIS.month}
                  yAxisLabel={LEAD_AXIS.leads}
                />
              </div>
            </ChartPanel>
          </>
        )}
      </div>
    </div>
  );
}
