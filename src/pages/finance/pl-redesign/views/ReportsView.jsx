import React from "react";
import {
  childrenOf, compEstimate, compSpreadTotal, figFor, financialSummary, fyListOf, fyMonths, getSite,
  hasChildren, inr, inrSigned, monthLabel, spreadMonthlyAmount, visibleTree,
} from "../calc";
import { Card, Empty, MarginChip, PageHead, TreeLabel, usePlr } from "../ui";
import { compBva, downloadCsv, hasFigures } from "../analysis";

const PRESETS = [
  { key: "portfolio", label: "Portfolio P&L", siteScoped: false, desc: "All active sites for the “To” month" },
  { key: "ie", label: "Income & Expenditure", siteScoped: true, desc: "Component estimates and actuals for the “To” month" },
  { key: "bva", label: "Budget vs Actual", siteScoped: true, desc: "Component budget against actuals (direct + amortized) for the selected months that have figures" },
  { key: "trend", label: "Monthly Trend", siteScoped: true, desc: "Month-by-month P&L for the selected months" },
  { key: "heads", label: "Expense by Head", siteScoped: true, desc: "Contract budget by parent head" },
  { key: "under", label: "Underperforming Sites", siteScoped: false, desc: "Sites below the warning margin for the “To” month" },
  { key: "spreads", label: "Spread Schedule", siteScoped: true, desc: "Amortized costs configured for the site" },
  { key: "status", label: "Data Entry Status", siteScoped: false, desc: "Which sites have figures for each month" },
];

const dash = <span className="muted">—</span>;

function Table({ head, children, foot }) {
  return (
    <div className="plr-table-wrap">
      <table className="plr-table">
        <thead><tr>{head}</tr></thead>
        <tbody>{children}</tbody>
        {foot && <tfoot><tr>{foot}</tr></tfoot>}
      </table>
    </div>
  );
}

function rangeMonths(r) {
  return fyMonths(r.fy).filter((m) => m.key >= r.fromMonth && m.key <= r.toMonth);
}

function portfolioRows(S, month) {
  return S.sites.filter((s) => s.active !== false).map((site) => ({ site, ...financialSummary(S, site, figFor(S, site.id, month), month) }));
}

function ReportPortfolio({ S, r }) {
  const rows = portfolioRows(S, r.toMonth);
  const tot = (k) => rows.reduce((a, b) => a + b[k], 0);
  const rev = tot("revenue");
  const profit = tot("profit");
  return (
    <Table
      head={<><th>Site</th><th>Type</th><th className="num">Revenue (₹)</th><th className="num">Direct (₹)</th><th className="num">Amort (₹)</th><th className="num">Total Exp (₹)</th><th className="num">Profit (₹)</th><th>Margin</th></>}
      foot={<><td>Portfolio Total · {monthLabel(r.toMonth)}</td><td /><td className="num">{inr(rev)}</td><td className="num">{inr(tot("direct"))}</td><td className="num">{inr(tot("amort"))}</td><td className="num">{inr(tot("totalExp"))}</td><td className={`num ${profit < 0 ? "neg" : ""}`}>{inrSigned(profit)}</td><td><MarginChip margin={rev > 0 ? (profit / rev) * 100 : 0} /></td></>}
    >
      {rows.map((rw) => (
        <tr key={rw.site.id}>
          <td><b>{rw.site.name}</b></td>
          <td className="small">{rw.site.siteType}</td>
          <td className="num">{inr(rw.revenue)}</td>
          <td className="num">{inr(rw.direct)}</td>
          <td className="num">{inr(rw.amort)}</td>
          <td className="num">{inr(rw.totalExp)}</td>
          <td className={`num ${rw.profit < 0 ? "neg" : ""}`}>{inrSigned(rw.profit)}</td>
          <td><MarginChip margin={rw.margin} /></td>
        </tr>
      ))}
    </Table>
  );
}

function ReportIE({ S, site, r }) {
  const fig = figFor(S, site.id, r.toMonth);
  return (
    <Table head={<><th>Component</th><th className="num">Direct Estimate (₹)</th><th className="num">Spread Total (₹)</th><th className="num">Direct Actual · {monthLabel(r.toMonth)} (₹)</th></>}>
      {visibleTree(site, {}).map(({ comp, depth }) => {
        const isParent = hasChildren(site, comp.id);
        return (
          <tr key={comp.id}>
            <td><TreeLabel depth={depth}><span className={isParent ? "strong" : ""}>{comp.name}</span></TreeLabel></td>
            <td className="num">{inr(compEstimate(site, comp))}</td>
            <td className="num">{inr(compSpreadTotal(site, comp))}</td>
            <td className="num">{isParent ? dash : inrSigned((fig.actuals || {})[comp.id])}</td>
          </tr>
        );
      })}
    </Table>
  );
}

function ReportBvA({ S, site, r }) {
  const reported = rangeMonths(r).filter((m) => hasFigures(S, site.id, m.key));
  return (
    <Table head={<><th>Component</th><th className="num">Budget · {reported.length} mo (₹)</th><th className="num">Actual · {reported.length} mo (₹)</th><th className="num">Variance (₹)</th></>}>
      {visibleTree(site, {}).map(({ comp, depth }) => {
        const isParent = hasChildren(site, comp.id);
        const { budget, actual } = compBva(S, site, comp, reported);
        const variance = budget - actual;
        return (
          <tr key={comp.id}>
            <td><TreeLabel depth={depth}><span className={isParent ? "strong" : ""}>{comp.name}</span></TreeLabel></td>
            <td className="num">{inr(budget)}</td>
            <td className={`num ${isParent ? "strong" : ""}`}>{inrSigned(actual)}</td>
            <td className={`num ${variance < 0 ? "neg" : "pos"}`}>{inrSigned(variance)}</td>
          </tr>
        );
      })}
    </Table>
  );
}

function ReportTrend({ S, site, r }) {
  return (
    <Table head={<><th>Month</th><th className="num">Revenue (₹)</th><th className="num">Direct (₹)</th><th className="num">Amort (₹)</th><th className="num">Total Exp (₹)</th><th className="num">Profit (₹)</th><th>Margin</th></>}>
      {rangeMonths(r).map((m) => {
        const f = financialSummary(S, site, figFor(S, site.id, m.key), m.key);
        return (
          <tr key={m.key}>
            <td>{m.label}</td>
            <td className="num">{inr(f.revenue)}</td>
            <td className="num">{inr(f.direct)}</td>
            <td className="num">{inr(f.amort)}</td>
            <td className="num">{inr(f.totalExp)}</td>
            <td className={`num ${f.profit < 0 ? "neg" : ""}`}>{inrSigned(f.profit)}</td>
            <td><MarginChip margin={f.margin} /></td>
          </tr>
        );
      })}
    </Table>
  );
}

function ReportHeads({ site }) {
  const parents = childrenOf(site, null);
  const sum = (fn) => parents.reduce((s, p) => s + fn(p), 0);
  return (
    <Table
      head={<><th>Parent Head</th><th className="num">Direct Estimate (₹)</th><th className="num">Spread Total (₹)</th><th className="num">Total (₹)</th></>}
      foot={<><td>Total</td><td className="num">{inr(sum((p) => compEstimate(site, p)))}</td><td className="num">{inr(sum((p) => compSpreadTotal(site, p)))}</td><td className="num">{inr(sum((p) => compEstimate(site, p) + compSpreadTotal(site, p)))}</td></>}
    >
      {parents.map((p) => {
        const direct = compEstimate(site, p);
        const amort = compSpreadTotal(site, p);
        return (
          <tr key={p.id}><td><b>{p.name}</b></td><td className="num">{inr(direct)}</td><td className="num">{inr(amort)}</td><td className="num">{inr(direct + amort)}</td></tr>
        );
      })}
    </Table>
  );
}

function ReportUnder({ S, r }) {
  const warning = S.settings.margins.warning;
  const rows = portfolioRows(S, r.toMonth).filter((x) => x.margin < warning);
  return (
    <Table head={<><th>Site</th><th className="num">Revenue (₹)</th><th className="num">Total Exp (₹)</th><th className="num">Profit (₹)</th><th>Margin</th></>}>
      {rows.length ? (
        rows.map((rw) => (
          <tr key={rw.site.id}>
            <td><b>{rw.site.name}</b></td>
            <td className="num">{inr(rw.revenue)}</td>
            <td className="num">{inr(rw.totalExp)}</td>
            <td className={`num ${rw.profit < 0 ? "neg" : ""}`}>{inrSigned(rw.profit)}</td>
            <td><MarginChip margin={rw.margin} /></td>
          </tr>
        ))
      ) : (
        <tr><td colSpan={5}><Empty title="No underperforming sites">All sites are above the warning margin of {warning}% for {monthLabel(r.toMonth)}.</Empty></td></tr>
      )}
    </Table>
  );
}

function ReportSpreads({ site }) {
  return (
    <Table head={<><th>Expense Head</th><th>Linked Head</th><th className="num">Total (₹)</th><th>Start</th><th className="num">Months</th><th className="num">Monthly (₹)</th><th>Status</th></>}>
      {site.spreads.length ? (
        site.spreads.map((sp) => {
          const comp = site.components.find((c) => c.id === sp.componentId);
          return (
            <tr key={sp.id}>
              <td>{sp.expenseHead}</td>
              <td>{comp ? comp.name : "—"}</td>
              <td className="num">{inr(sp.totalAmount)}</td>
              <td>{monthLabel(sp.startMonth)}</td>
              <td className="num">{sp.months}</td>
              <td className="num">{inr(spreadMonthlyAmount(sp))}</td>
              <td>{sp.active ? "Active" : <span className="muted">{sp.status === "cancelled" ? "Cancelled" : "Paused"}</span>}</td>
            </tr>
          );
        })
      ) : (
        <tr><td colSpan={7}><Empty title="No spreads" /></td></tr>
      )}
    </Table>
  );
}

function ReportStatus({ S, r }) {
  const months = rangeMonths(r);
  return (
    <Table head={<><th>Site</th>{months.map((m) => <th key={m.key} className="num">{m.label}</th>)}</>}>
      {S.sites.filter((s) => s.active !== false).map((site) => (
        <tr key={site.id}>
          <td><b>{site.name}</b></td>
          {months.map((m) => {
            const fig = (S.figures[site.id] || {})[m.key];
            const inContract = m.key >= site.contractStart.slice(0, 7) && m.key <= site.contractEnd.slice(0, 7);
            if (!inContract) return <td key={m.key} className="num muted">·</td>;
            return <td key={m.key} className="num">{fig ? (fig.status === "closed" ? "✓ Closed" : "✓ Saved") : <span className="neg">Missing</span>}</td>;
          })}
        </tr>
      ))}
    </Table>
  );
}

export default function ReportsView() {
  const { S, update, toast } = usePlr();
  const r = S.ui.reports;
  const site = getSite(S, r.siteId) || S.sites[0];
  if (!site) return <div className="plr-card"><Empty title="No contracts to report on" /></div>;
  const preset = PRESETS.find((p) => p.key === r.preset) || PRESETS[0];
  const setR = (fn) => update((d) => fn(d.ui.reports));

  const exportCSV = () => {
    let lines;
    if (r.preset === "portfolio" || r.preset === "under") {
      lines = [["Site", "Revenue", "Direct", "Amortized", "Total Expenses", "Profit", "Margin %"]];
      portfolioRows(S, r.toMonth)
        .filter((x) => r.preset !== "under" || x.margin < S.settings.margins.warning)
        .forEach((x) => lines.push([x.site.name, x.revenue, x.direct, x.amort, x.totalExp, x.profit, x.margin.toFixed(2)]));
    } else {
      lines = [["Month", "Revenue", "Direct", "Amortized", "Total Expenses", "Profit", "Margin %"]];
      rangeMonths(r).forEach((m) => {
        const f = financialSummary(S, site, figFor(S, site.id, m.key), m.key);
        lines.push([m.label, f.revenue, f.direct, f.amort, f.totalExp, f.profit, f.margin.toFixed(2)]);
      });
    }
    downloadCsv(`${r.preset}-${preset.siteScoped ? `${site.code}-${site.contractNo}` : "portfolio"}-${r.fromMonth}-${r.toMonth}`, lines);
    toast("Report exported as CSV.");
  };

  let body;
  if (r.preset === "portfolio") body = <ReportPortfolio S={S} r={r} />;
  else if (r.preset === "ie") body = <ReportIE S={S} site={site} r={r} />;
  else if (r.preset === "bva") body = <ReportBvA S={S} site={site} r={r} />;
  else if (r.preset === "trend") body = <ReportTrend S={S} site={site} r={r} />;
  else if (r.preset === "heads") body = <ReportHeads site={site} />;
  else if (r.preset === "under") body = <ReportUnder S={S} r={r} />;
  else if (r.preset === "spreads") body = <ReportSpreads site={site} />;
  else body = <ReportStatus S={S} r={r} />;

  const months = fyMonths(r.fy);

  const field = (label, control) => (
    <div className="plr-field"><label>{label}</label>{control}</div>
  );

  return (
    <>
      <PageHead title="Reports" sub="Pick a report and period. Every report uses the same calculations as Enter Figures." />
      <div className="plr-toolbar">
        {field("Report", (
          <select className="plr-input" style={{ minWidth: 200 }} value={r.preset} onChange={(e) => { const v = e.target.value; setR((x) => (x.preset = v)); }}>
            {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        ))}
        {preset.siteScoped && field("Site", (
          <select className="plr-input" style={{ minWidth: 180 }} value={site.id} onChange={(e) => { const v = e.target.value; setR((x) => (x.siteId = v)); }}>
            {S.sites.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.contractNo}</option>)}
          </select>
        ))}
        {field("Financial year", (
          <select className="plr-input" value={r.fy}
            onChange={(e) => {
              const v = e.target.value;
              setR((x) => {
                x.fy = v;
                const ms = fyMonths(v);
                if (!ms.some((m) => m.key === x.fromMonth)) x.fromMonth = ms[0].key;
                if (!ms.some((m) => m.key === x.toMonth)) x.toMonth = ms[ms.length - 1].key;
              });
            }}>
            {fyListOf(S).map((f) => <option key={f} value={f}>FY {f}</option>)}
          </select>
        ))}
        {field("From", (
          <select className="plr-input" value={r.fromMonth} onChange={(e) => { const v = e.target.value; setR((x) => { x.fromMonth = v; if (x.toMonth < v) x.toMonth = v; }); }}>
            {months.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        ))}
        {field("To", (
          <select className="plr-input" value={r.toMonth} onChange={(e) => { const v = e.target.value; setR((x) => { x.toMonth = v; if (x.fromMonth > v) x.fromMonth = v; }); }}>
            {months.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        ))}
        <span className="grow" />
        <button type="button" className="plr-btn" onClick={exportCSV}>Export CSV</button>
      </div>
      <Card title={preset.siteScoped ? `${preset.label} · ${site.name}` : preset.label} desc={preset.desc}>
        {body}
      </Card>
    </>
  );
}
