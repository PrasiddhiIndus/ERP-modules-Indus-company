import React from "react";
import { FY_LIST } from "../mockData";
import {
  amortizedActual, childrenOf, compEstimate, compSpreadTotal, directActual, figFor, financialSummary, fyMonths, getSite,
  hasChildren, inr, inrSigned, monthLabel, num, spreadMonthlyAmount, totalRevenue, visibleTree,
} from "../calc";
import { Empty, InfoNote, MarginChip, PageHead, TreeLabel, usePlr } from "../ui";

const PRESETS = [
  { key: "portfolio", label: "Portfolio P&L", siteScoped: false },
  { key: "ie", label: "Income & Expenditure", siteScoped: true },
  { key: "bva", label: "Budget vs Actual", siteScoped: true },
  { key: "trend", label: "Monthly Trend", siteScoped: true },
  { key: "heads", label: "Expense by Head", siteScoped: true },
  { key: "under", label: "Underperforming Sites", siteScoped: false },
  { key: "spreads", label: "Spread Schedule", siteScoped: true },
  { key: "status", label: "Data Entry Status", siteScoped: false },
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
      foot={<><td>Portfolio Total · {monthLabel(r.toMonth)}</td><td /><td className="num">{inr(rev)}</td><td className="num">{inr(tot("direct"))}</td><td className="num">{inr(tot("amort"))}</td><td className="num">{inr(tot("totalExp"))}</td><td className={`num ${profit < 0 ? "neg" : "pos"}`}>{inrSigned(profit)}</td><td><MarginChip margin={rev > 0 ? (profit / rev) * 100 : 0} /></td></>}
    >
      {rows.map((rw) => (
        <tr key={rw.site.id}>
          <td><b>{rw.site.name}</b></td>
          <td className="small">{rw.site.siteType}</td>
          <td className="num">{inr(rw.revenue)}</td>
          <td className="num">{inr(rw.direct)}</td>
          <td className="num">{inr(rw.amort)}</td>
          <td className="num">{inr(rw.totalExp)}</td>
          <td className={`num ${rw.profit < 0 ? "neg" : "pos"}`}>{inrSigned(rw.profit)}</td>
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
            <td className="num">{isParent ? dash : inr((fig.actuals || {})[comp.id])}</td>
          </tr>
        );
      })}
    </Table>
  );
}

function ReportBvA({ S, site, r }) {
  const months = rangeMonths(r);
  const leafAct = (id) => months.reduce((s, m) => s + num((figFor(S, site.id, m.key).actuals || {})[id]), 0);
  const actOf = (comp) => {
    const kids = childrenOf(site, comp.id);
    return kids.length ? kids.reduce((s, k) => s + actOf(k), 0) : leafAct(comp.id);
  };
  return (
    <Table head={<><th>Component</th><th className="num">Budget (₹)</th><th className="num">Actual · {months.length} mo (₹)</th><th className="num">Variance (₹)</th></>}>
      {visibleTree(site, {}).map(({ comp, depth }) => {
        const isParent = hasChildren(site, comp.id);
        const est = compEstimate(site, comp);
        const act = actOf(comp);
        const variance = est - act;
        return (
          <tr key={comp.id}>
            <td><TreeLabel depth={depth}><span className={isParent ? "strong" : ""}>{comp.name}</span></TreeLabel></td>
            <td className="num">{inr(est)}</td>
            <td className={`num ${isParent ? "strong" : ""}`}>{inr(act)}</td>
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
            <td className={`num ${f.profit < 0 ? "neg" : "pos"}`}>{inrSigned(f.profit)}</td>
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
            <td className={`num ${rw.profit < 0 ? "neg" : "pos"}`}>{inrSigned(rw.profit)}</td>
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
              <td><span className="plr-pill info">{comp ? comp.name : "—"}</span></td>
              <td className="num">{inr(sp.totalAmount)}</td>
              <td>{monthLabel(sp.startMonth)}</td>
              <td className="num">{sp.months}</td>
              <td className="num">{inr(spreadMonthlyAmount(sp))}</td>
              <td>{sp.active ? <span className="plr-pill ok">Active</span> : <span className="plr-pill muted">Paused</span>}</td>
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
            const fig = figFor(S, site.id, m.key);
            const has = totalRevenue(fig) || directActual(site, fig) || amortizedActual(site, m.key);
            return <td key={m.key} className="num">{has ? <span className="plr-pill ok">Entered</span> : <span className="plr-pill muted">Missing</span>}</td>;
          })}
        </tr>
      ))}
    </Table>
  );
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function ReportsView() {
  const { S, update, toast } = usePlr();
  const r = S.ui.reports;
  const site = getSite(S, r.siteId) || S.sites[0];
  if (!site) return <div className="plr-card"><Empty title="No sites" /></div>;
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
    const csv = ["# MOCK DATA — P&L redesign prototype, not ERP figures", ...lines.map((l) => l.map(csvCell).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `pl-redesign-mock-${r.preset}-${preset.siteScoped ? site.code : "portfolio"}-${r.fy}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast("Report exported as CSV (mock data).");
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

  return (
    <>
      <PageHead title="Reports" sub="Site-wise P&L reports using the same calculation model as Enter Figures.">
        <button type="button" className="plr-btn" onClick={exportCSV}>Export CSV</button>
      </PageHead>
      <div className="plr-card">
        <div className="plr-card-head">
          <select className="plr-input" style={{ maxWidth: 240 }} value={r.preset} onChange={(e) => { const v = e.target.value; setR((x) => (x.preset = v)); }} aria-label="Report preset">
            {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
          <select className="plr-input" style={{ maxWidth: 240 }} value={site.id} disabled={!preset.siteScoped} title={preset.siteScoped ? "" : "This report covers all active sites"}
            onChange={(e) => { const v = e.target.value; setR((x) => (x.siteId = v)); }} aria-label="Site">
            {S.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select className="plr-input" style={{ maxWidth: 140 }} value={r.fy} aria-label="Financial year"
            onChange={(e) => {
              const v = e.target.value;
              setR((x) => {
                x.fy = v;
                const ms = fyMonths(v);
                if (!ms.some((m) => m.key === x.fromMonth)) x.fromMonth = ms[0].key;
                if (!ms.some((m) => m.key === x.toMonth)) x.toMonth = ms[ms.length - 1].key;
              });
            }}>
            {FY_LIST.map((f) => <option key={f} value={f}>FY {f}</option>)}
          </select>
          <select className="plr-input" style={{ maxWidth: 160 }} value={r.fromMonth} aria-label="From month"
            onChange={(e) => { const v = e.target.value; setR((x) => { x.fromMonth = v; if (x.toMonth < v) x.toMonth = v; }); }}>
            {months.map((m) => <option key={m.key} value={m.key}>From {m.label}</option>)}
          </select>
          <select className="plr-input" style={{ maxWidth: 160 }} value={r.toMonth} aria-label="To month"
            onChange={(e) => { const v = e.target.value; setR((x) => { x.toMonth = v; if (x.fromMonth > v) x.fromMonth = v; }); }}>
            {months.map((m) => <option key={m.key} value={m.key}>To {m.label}</option>)}
          </select>
        </div>
        <div className="plr-card-body">{body}</div>
      </div>
      <InfoNote tone="info" icon="ℹ️">
        <b>Reports use the same calculation model as Enter Figures and Dashboard.</b> Portfolio P&amp;L and Underperforming reports iterate all active sites for the “To” month. Export provides a CSV snapshot of the mock data; a production ERP would share this exact calculation stack with exports and PDFs.
      </InfoNote>
    </>
  );
}
