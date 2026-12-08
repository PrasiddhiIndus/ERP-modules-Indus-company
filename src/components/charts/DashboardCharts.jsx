import React, { useId, useMemo } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Label,
  LabelList,
  Legend,
  Line,
  Pie,
  PieChart,
  PolarAngleAxis,
  RadialBar,
  RadialBarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CHART_SERIES, CHART_SERIES_AREA, CHART_SERIES_DARK, TOKENS, UI_TOKENS, chartSeriesForDocument } from "../../theme/tokens";

const AXIS = { fontSize: 11, fill: UI_TOKENS.textMuted, fontFamily: "IBM Plex Mono, ui-monospace, monospace" };
const GRID = UI_TOKENS.chartGrid;

/** Prefer theme-aware series; fall back to light CHART_SERIES. */
export function resolveChartSeries() {
  try {
    return chartSeriesForDocument() || CHART_SERIES;
  } catch {
    return CHART_SERIES;
  }
}
function tooltipPalette() {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  const dark = Boolean(root && (root.getAttribute("data-theme") === "dark" || root.classList.contains("theme-dark")));
  return dark
    ? { bg: "#1b2433", fg: "#f7f9fc", muted: "#d7e0ec", line: "#8ea0b8" }
    : { bg: "#ffffff", fg: "#172033", muted: "#3e4c60", line: "#94a3b8" };
}

const TIP_WRAPPER = { zIndex: 50, outline: "none", background: "transparent" };

/** Compact INR for axis ticks (avoids clipping long numbers). */
export function compactInrTick(n) {
  const num = Number(n) || 0;
  const a = Math.abs(num);
  const s = num < 0 ? "-" : "";
  if (a >= 1e7) return `${s}${(a / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `${s}${(a / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${s}${(a / 1e3).toFixed(0)}k`;
  return `${s}${Math.round(a)}`;
}

/** Same unit for every tick on a chart (prevents Cr / L mixing on one axis). */
export function makeMoneyAxisFormatter(sampleValues = []) {
  const max = Math.max(0, ...sampleValues.map((v) => Math.abs(Number(v) || 0)));
  if (max >= 1e7) {
    return (n) => {
      const num = Number(n) || 0;
      const s = num < 0 ? "-" : "";
      return `${s}${(Math.abs(num) / 1e7).toFixed(1)}Cr`;
    };
  }
  if (max >= 1e5) {
    return (n) => {
      const num = Number(n) || 0;
      const s = num < 0 ? "-" : "";
      return `${s}${(Math.abs(num) / 1e5).toFixed(1)}L`;
    };
  }
  if (max >= 1e3) {
    return (n) => {
      const num = Number(n) || 0;
      const s = num < 0 ? "-" : "";
      return `${s}${(Math.abs(num) / 1e3).toFixed(0)}k`;
    };
  }
  return (n) => String(Math.round(Number(n) || 0));
}

export function truncateLabel(text, max = 14) {
  const s = String(text || "");
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1))}…`;
}

export function ChartTooltip({ active, payload, label, formatter, titleKey = "fullName" }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload || {};
  const heading = row[titleKey] || row.name || label;
  const palette = tooltipPalette();
  return (
    <div style={{ background: palette.bg, color: palette.fg, border: `1px solid ${palette.line}`, borderRadius: 10, boxShadow: "0 14px 36px rgba(0,0,0,0.28)", padding: "10px 12px", maxWidth: 300, opacity: 1, backdropFilter: "none" }}>
      {heading != null && heading !== "" ? (
        <p style={{ color: palette.fg, fontWeight: 650, fontSize: 13, lineHeight: 1.35, margin: "0 0 6px" }}>{heading}</p>
      ) : null}
      {payload.map((p, i) => {
        const raw = p.value;
        const shown = formatter ? formatter(raw, p.name, p) : raw;
        return (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, color: palette.fg, fontSize: 12, padding: "2px 0" }}>
            <span style={{ height: 8, width: 8, borderRadius: 2, background: p.color || resolveChartSeries()[i % resolveChartSeries().length], flexShrink: 0 }} />
            <span style={{ color: palette.fg }}>{p.name}</span>
            <span style={{ marginLeft: "auto", fontVariantNumeric: "tabular-nums", fontWeight: 650, color: palette.fg }}>{shown}</span>
          </div>
        );
      })}
      {row._hint ? <p style={{ color: palette.muted, fontSize: 12, lineHeight: 1.4, margin: "8px 0 0" }}>{row._hint}</p> : null}
    </div>
  );
}

/** Soft panel wrapper for dashboard charts */
export function ChartPanel({ title, subtitle, right, children, className = "", height = 240, onOpen, openLabel = "Open" }) {
  return (
    <div className={`bg-surface rounded-card border border-border shadow-card ${className}`}>
      {(title || right || onOpen) && (
        <div className="erp-card-header border-b border-divider flex items-center justify-between gap-3 min-h-[48px] bg-surface-raised rounded-t-card px-4">
          <div className="min-w-0">
            {title ? <h3 className="type-card-title text-ink type-truncate">{title}</h3> : null}
            {subtitle ? <div className="type-meta text-ink-muted mt-0.5">{subtitle}</div> : null}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {right}
            {onOpen ? (
              <button
                type="button"
                onClick={onOpen}
                className="type-meta text-accent font-medium hover:underline"
              >
                {openLabel} →
              </button>
            ) : null}
          </div>
        </div>
      )}
      <div className="p-3 sm:p-4 overflow-visible min-w-0" style={{ height: typeof height === "number" ? height + 28 : undefined }}>
        <div className="min-w-0 w-full" style={{ height: typeof height === "number" ? height : height }}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** KPI with embedded sparkline — replaces bare number cards */
export function SparkKpi({
  label,
  value,
  sub,
  series = [],
  color = resolveChartSeries()[0],
  onClick,
  className = "",
}) {
  const gid = useId().replace(/:/g, "");
  const data = useMemo(
    () => (Array.isArray(series) ? series : []).map((v, i) => ({ i, v: Number(v) || 0 })),
    [series]
  );
  const Wrapper = onClick ? "button" : "div";

  return (
    <Wrapper
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={`text-left w-full rounded-card border border-border bg-surface shadow-card px-4 py-3.5 transition-[border-color,background-color] duration-theme ease-theme ${
        onClick ? "cursor-pointer hover:border-accent-border hover:bg-row-hover" : ""
      } ${className}`}
    >
      <p className="type-mono-caption text-ink-muted">{label}</p>
      <div className="flex items-end justify-between gap-3 mt-1.5">
        <div className="min-w-0">
          <p className="type-figure text-ink">{value}</p>
          {sub ? <p className="type-meta text-ink-muted mt-1 type-truncate">{sub}</p> : null}
        </div>
        {data.length > 1 ? (
          <div className="w-[88px] h-10 shrink-0 opacity-90">
            <ResponsiveContainer width={88} height={40} minWidth={0}>
              <AreaChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id={`spk-${gid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                    <stop offset="100%" stopColor={color} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.75} fill={`url(#spk-${gid})`} isAnimationActive animationDuration={700} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : null}
      </div>
    </Wrapper>
  );
}

export function AreaTrendChart({
  data = [],
  xKey = "name",
  series = [{ key: "value", name: "Value", color: resolveChartSeries()[0] }],
  height = 220,
  formatter,
  yTickFormatter = compactInrTick,
  yAxisWidth = 58,
  xAxisLabel = "",
  yAxisLabel = "",
  onPointClick,
}) {
  const gid = useId().replace(/:/g, "");
  const axisStyle = { fill: UI_TOKENS.textSecondary, fontSize: 11, fontFamily: AXIS.fontFamily };
  return (
    <ResponsiveContainer width="100%" height={height} minWidth={0}>
      <AreaChart data={data} margin={{ top: 8, right: 12, left: yAxisLabel ? 8 : 4, bottom: xAxisLabel ? 18 : 4 }}>
        <defs>
          {series.map((s, i) => (
            <linearGradient key={s.key} id={`area-${gid}-${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color || resolveChartSeries()[i % resolveChartSeries().length]} stopOpacity={0.28} />
              <stop offset="100%" stopColor={s.color || resolveChartSeries()[i % resolveChartSeries().length]} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid strokeDasharray="3 6" stroke={GRID} vertical={false} />
        <XAxis dataKey={xKey} tick={AXIS} axisLine={false} tickLine={false} interval="preserveStartEnd" height={xAxisLabel ? 36 : 30}>
          {xAxisLabel ? <Label value={xAxisLabel} position="insideBottom" offset={-2} style={axisStyle} /> : null}
        </XAxis>
        <YAxis
          tick={AXIS}
          axisLine={false}
          tickLine={false}
          width={yAxisLabel ? Math.max(yAxisWidth, 56) : yAxisWidth}
          tickFormatter={yTickFormatter}
          tickMargin={6}
        >
          {yAxisLabel ? <Label value={yAxisLabel} angle={-90} position="insideLeft" offset={0} style={axisStyle} /> : null}
        </YAxis>
        <Tooltip wrapperStyle={TIP_WRAPPER} cursor={{ stroke: "#64748b", strokeWidth: 1 }} content={<ChartTooltip formatter={formatter} />} />
        {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} /> : null}
        {series.map((s, i) => (
          <Area
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={s.name || s.key}
            stroke={s.color || resolveChartSeries()[i % resolveChartSeries().length]}
            fill={`url(#area-${gid}-${i})`}
            strokeWidth={2}
            isAnimationActive
            animationDuration={800}
            activeDot={
              onPointClick
                ? {
                    r: 5,
                    cursor: "pointer",
                    onClick: (_, payload) => onPointClick(payload?.payload),
                  }
                : undefined
            }
          />
        ))}
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function BarCompareChart({
  data = [],
  xKey = "name",
  series = [{ key: "value", name: "Value", color: resolveChartSeries()[0] }],
  height = 220,
  layout = "vertical",
  formatter,
  stacked = false,
  yTickFormatter,
  xTickFormatter,
  categoryWidth = 118,
  onBarClick,
  activeName = null,
  /** When set, horizontal charts grow with row count so category labels do not collide. */
  rowHeight = 0,
  /** Draw numeric end labels on bars (uses formatter when provided). */
  showValues = false,
  /** Optional per-row fill: (row, seriesIndex) => color */
  getBarColor = null,
  /** Axis titles shown under / beside the chart (business labels). */
  xAxisLabel = "",
  yAxisLabel = "",
}) {
  const horizontal = layout === "horizontal";
  const highlight = activeName != null && series.length === 1;
  const moneyAxis = yTickFormatter || xTickFormatter || compactInrTick;
  const rowPx = rowHeight > 0 ? rowHeight : horizontal ? 28 : 0;
  const chartHeight =
    horizontal && rowPx > 0 ? Math.max(height, (data?.length || 0) * rowPx + 28) : height;
  const compact = chartHeight < 180;
  const axisTick = compact ? { ...AXIS, fontSize: 10 } : AXIS;
  const axisLabelStyle = { fill: UI_TOKENS.textSecondary, fontSize: 11, fontFamily: AXIS.fontFamily };
  const catTick = (v) => truncateLabel(v, horizontal ? (compact ? 12 : 16) : 12);
  const yWidth = horizontal
    ? Math.max(categoryWidth, compact ? 72 : categoryWidth) + (yAxisLabel ? 10 : 0)
    : yAxisLabel
      ? 64
      : 58;
  const valueLabel = (v) => {
    if (v == null || v === "") return "";
    return formatter ? String(formatter(v)) : String(v);
  };
  const useCells = Boolean(getBarColor) || Boolean(series.some((s) => s.fade)) || highlight;

  return (
    <ResponsiveContainer width="100%" height={chartHeight} minWidth={0}>
      <BarChart
        data={data}
        layout={horizontal ? "vertical" : "horizontal"}
        barCategoryGap={horizontal ? "18%" : "12%"}
        margin={
          horizontal
            ? {
                top: 4,
                right: showValues ? 36 : 12,
                left: yAxisLabel ? 10 : 4,
                bottom: xAxisLabel ? 22 : 2,
              }
            : {
                top: showValues ? 16 : 8,
                right: 12,
                left: yAxisLabel ? 8 : 4,
                bottom: xAxisLabel ? 22 : 4,
              }
        }
      >
        <CartesianGrid strokeDasharray="3 6" stroke={GRID} horizontal={!horizontal} vertical={horizontal} />
        {horizontal ? (
          <>
            <XAxis
              type="number"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={moneyAxis}
              tickMargin={6}
              height={xAxisLabel ? 40 : 30}
            >
              {xAxisLabel ? <Label value={xAxisLabel} position="insideBottom" offset={-2} style={axisLabelStyle} /> : null}
            </XAxis>
            <YAxis
              type="category"
              dataKey={xKey}
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              width={yWidth}
              tickFormatter={catTick}
              tickMargin={6}
              interval={0}
            >
              {yAxisLabel ? <Label value={yAxisLabel} angle={-90} position="insideLeft" offset={0} style={axisLabelStyle} /> : null}
            </YAxis>
          </>
        ) : (
          <>
            <XAxis
              dataKey={xKey}
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              interval={0}
              tickFormatter={catTick}
              height={xAxisLabel ? 40 : 30}
            >
              {xAxisLabel ? <Label value={xAxisLabel} position="insideBottom" offset={-2} style={axisLabelStyle} /> : null}
            </XAxis>
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              width={yWidth}
              tickFormatter={moneyAxis}
              tickMargin={6}
            >
              {yAxisLabel ? <Label value={yAxisLabel} angle={-90} position="insideLeft" offset={0} style={axisLabelStyle} /> : null}
            </YAxis>
          </>
        )}
        <Tooltip
          wrapperStyle={TIP_WRAPPER}
          cursor={{ fill: "rgba(100,116,139,0.12)" }}
          content={<ChartTooltip formatter={formatter} />}
        />
        {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} /> : null}
        {series.map((s, i) => {
          const baseFill = s.color || resolveChartSeries()[i % resolveChartSeries().length];
          return (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.name || s.key}
              fill={baseFill}
              radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]}
              stackId={stacked ? "a" : undefined}
              isAnimationActive
              animationDuration={750}
              maxBarSize={horizontal ? 18 : 36}
              cursor={onBarClick ? "pointer" : "default"}
              onClick={(entry) => onBarClick?.(entry?.payload || entry)}
            >
              {useCells
                ? data.map((d, di) => {
                    let fill = getBarColor ? getBarColor(d, i) || baseFill : baseFill;
                    let fillOpacity = 1;
                    if (s.fade) {
                      const steps = Math.max(data.length - 1, 1);
                      fillOpacity = 1 - (di / steps) * 0.4;
                    }
                    if (highlight && d[xKey] !== activeName) fillOpacity = 0.3;
                    return <Cell key={di} fill={fill} fillOpacity={fillOpacity} />;
                  })
                : null}
              {showValues ? (
                <LabelList
                  dataKey={s.key}
                  position={horizontal ? "right" : "top"}
                  formatter={valueLabel}
                  style={{ fill: UI_TOKENS.textSecondary, fontSize: 10, fontFamily: AXIS.fontFamily }}
                />
              ) : null}
            </Bar>
          );
        })}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function DonutChart({
  data = [],
  nameKey = "name",
  valueKey = "value",
  height = 220,
  innerRadius = "58%",
  outerRadius = "78%",
  centerLabel,
  centerValue,
  formatter,
  onSliceClick,
  activeName = null,
}) {
  const rows = (data || []).filter((d) => (Number(d[valueKey]) || 0) > 0);
  const total = rows.reduce((a, d) => a + (Number(d[valueKey]) || 0), 0);
  const compact = height < 160;
  const hole = compact
    ? { inner: innerRadius === "58%" || innerRadius === "52%" ? "48%" : innerRadius, outer: outerRadius === "78%" ? "72%" : outerRadius }
    : { inner: innerRadius, outer: outerRadius };
  return (
    <div className="relative w-full min-w-0" style={{ height }}>
      <ResponsiveContainer width="100%" height={height} minWidth={0}>
        <PieChart margin={{ top: 4, right: 4, left: 4, bottom: 4 }}>
          <Pie
            data={rows}
            dataKey={valueKey}
            nameKey={nameKey}
            cx="50%"
            cy="50%"
            innerRadius={hole.inner}
            outerRadius={hole.outer}
            paddingAngle={2}
            stroke={UI_TOKENS.surface}
            strokeWidth={2}
            isAnimationActive
            animationDuration={800}
            onClick={(entry) => onSliceClick?.(entry?.payload || entry)}
            style={{ cursor: onSliceClick ? "pointer" : "default" }}
          >
            {rows.map((row, i) => (
              <Cell
                key={i}
                fill={resolveChartSeries()[i % resolveChartSeries().length]}
                fillOpacity={activeName != null && row[nameKey] !== activeName ? 0.3 : 1}
              />
            ))}
          </Pie>
          <Tooltip wrapperStyle={TIP_WRAPPER} content={<ChartTooltip formatter={formatter} />} />
        </PieChart>
      </ResponsiveContainer>
      {(centerLabel != null || centerValue != null) && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-2 text-center">
          {centerLabel ? (
            <p
              className={
                compact
                  ? "text-[9px] font-bold uppercase tracking-[0.06em] text-ink-muted leading-none"
                  : "type-mono-caption text-ink-muted leading-none"
              }
            >
              {centerLabel}
            </p>
          ) : null}
          {centerValue != null ? (
            <p
              className={
                compact
                  ? "mt-1 text-[12px] font-semibold tabular-nums text-ink leading-tight"
                  : "type-figure text-ink mt-0.5 leading-tight"
              }
            >
              {centerValue ?? total}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function RadialScoreChart({
  value = 0,
  max = 100,
  label = "Score",
  hint = "",
  color = resolveChartSeries()[0],
  height = 180,
  onClick,
}) {
  const pct = max > 0 ? Math.min(100, Math.round((Number(value) / max) * 100)) : 0;
  const data = [{ name: "Share", value: pct, fill: color, fullName: label, _hint: hint }];
  const cornerRadius = pct > 0 && pct < 12 ? 3 : 8;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={`relative w-full min-w-0 block text-left bg-transparent border-0 p-0 ${onClick ? "cursor-pointer" : "cursor-default"}`}
      style={{ height }}
    >
      <ResponsiveContainer width="100%" height={height} minWidth={0}>
        <RadialBarChart cx="50%" cy="50%" innerRadius="68%" outerRadius="100%" data={data} startAngle={90} endAngle={-270}>
          <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
          <RadialBar background={{ fill: UI_TOKENS.surfaceSunken }} dataKey="value" cornerRadius={cornerRadius} isAnimationActive animationDuration={900} />
          <Tooltip wrapperStyle={TIP_WRAPPER} content={<ChartTooltip formatter={(v) => `${v}%`} />} />
        </RadialBarChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <p className="type-figure text-ink">{pct}%</p>
        <p className="type-mono-caption text-ink-muted mt-0.5">{label}</p>
      </div>
    </button>
  );
}

export function ComposedTrendChart({
  data = [],
  xKey = "name",
  bars = [],
  lines = [],
  areas = [],
  height = 220,
  formatter,
  yTickFormatter = compactInrTick,
  onPointClick,
  showLegend = true,
  compact = false,
  /** Optional Y-axis unit caption shown in tooltips/legend context (e.g. "%"). */
  yUnit = "",
}) {
  const gid = useId().replace(/:/g, "");
  const axis = compact ? { ...AXIS, fontSize: 10 } : AXIS;
  const tipFormatter = (v, name, p) => {
    if (formatter) return formatter(v, name, p);
    if (yUnit) return `${v}${yUnit}`;
    return v;
  };
  return (
    <ResponsiveContainer width="100%" height={height} minWidth={0}>
      <ComposedChart
        data={data}
        margin={compact ? { top: 8, right: 10, left: 0, bottom: 0 } : { top: 8, right: 12, left: 4, bottom: 8 }}
      >
        <defs>
          {areas.map((s, i) => (
            <linearGradient key={s.key} id={`cmp-${gid}-${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color || resolveChartSeries()[i % resolveChartSeries().length]} stopOpacity={s.fillOpacity ?? 0.22} />
              <stop offset="100%" stopColor={s.color || resolveChartSeries()[i % resolveChartSeries().length]} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid strokeDasharray="3 6" stroke={GRID} vertical={false} />
        <XAxis dataKey={xKey} tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" tickMargin={compact ? 2 : 6} />
        <YAxis
          tick={axis}
          axisLine={false}
          tickLine={false}
          width={compact ? 44 : 58}
          tickFormatter={yTickFormatter}
          tickMargin={compact ? 2 : 6}
          domain={[0, "auto"]}
          allowDecimals={false}
        />
        <Tooltip wrapperStyle={TIP_WRAPPER} cursor={{ stroke: "#64748b", strokeWidth: 1 }} content={<ChartTooltip formatter={tipFormatter} />} />
        {showLegend ? (
          <Legend
            wrapperStyle={{ fontSize: 11, paddingTop: 4 }}
            iconType="circle"
            iconSize={8}
          />
        ) : null}
        {areas.map((s, i) => (
          <Area
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={s.name || s.key}
            stroke={s.color || resolveChartSeries()[i % resolveChartSeries().length]}
            fill={`url(#cmp-${gid}-${i})`}
            strokeWidth={2.25}
            activeDot={
              onPointClick
                ? { r: 5, cursor: "pointer", onClick: (_, p) => onPointClick(p?.payload) }
                : { r: 4 }
            }
          />
        ))}
        {bars.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            name={s.name || s.key}
            fill={s.color || resolveChartSeries()[(i + 2) % resolveChartSeries().length]}
            radius={[4, 4, 0, 0]}
            maxBarSize={compact ? 18 : 28}
            cursor={onPointClick ? "pointer" : "default"}
            onClick={(entry) => onPointClick?.(entry?.payload || entry)}
          />
        ))}
        {lines.map((s, i) => (
          <Line
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={s.name || s.key}
            stroke={s.color || resolveChartSeries()[(i + 1) % resolveChartSeries().length]}
            strokeWidth={s.width || 2.5}
            strokeDasharray={s.dash}
            dot={compact ? { r: 2.5, strokeWidth: 0 } : { r: 3.5, strokeWidth: 0 }}
            activeDot={
              onPointClick
                ? { r: 5, cursor: "pointer", onClick: (_, p) => onPointClick(p?.payload) }
                : { r: 4 }
            }
          />
        ))}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Build a gentle fake spark from a single total (stable, deterministic). */
export function sparkFromValue(n, points = 10) {
  const base = Math.max(0, Number(n) || 0);
  if (base === 0) return Array.from({ length: points }, () => 0);
  const out = [];
  let v = base * 0.55;
  for (let i = 0; i < points; i++) {
    const wave = Math.sin(i * 0.9 + base * 0.01) * 0.12 + (i / (points - 1)) * 0.35;
    v = base * (0.55 + wave);
    out.push(Math.max(0, Math.round(v)));
  }
  out[out.length - 1] = base;
  return out;
}

/** Group dates into last N buckets for trend charts. */
export function bucketByDay(rows, dateKey, days = 14, valueFn = () => 1) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (days - 1));
  const map = new Map();
  for (let i = 0; i < days; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const label = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
    map.set(key, { name: label, value: 0, _key: key });
  }
  for (const row of rows || []) {
    const raw = row?.[dateKey];
    if (!raw) continue;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (map.has(key)) {
      const cell = map.get(key);
      cell.value += Number(valueFn(row)) || 0;
    }
  }
  return [...map.values()].map(({ name, value }) => ({ name, value }));
}

export function countByKey(rows, keyFn) {
  const map = new Map();
  for (const row of rows || []) {
    const k = keyFn(row) || "Other";
    map.set(k, (map.get(k) || 0) + 1);
  }
  return [...map.entries()]
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);
}

export { CHART_SERIES, CHART_SERIES_DARK, CHART_SERIES_AREA, TOKENS };
