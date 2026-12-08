import React from "react";
import { figFor, financialSummary, inr, inrSigned, monthLabel } from "../calc";
import { Card, InfoNote, MarginChip, PageHead, SiteStatusPill, Stat, usePlr } from "../ui";

export default function DashboardView() {
  const { S, update, toast, goView, openWorkspace } = usePlr();
  const month = S.ui.enterFigures.month;
  const { target, warning } = S.settings.margins;
  const rows = S.sites
    .filter((s) => s.active !== false)
    .map((site) => ({ site, ...financialSummary(S, site, figFor(S, site.id, month), month) }));
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const totRevenue = sum("revenue");
  const totProfit = sum("profit");
  const totMargin = totRevenue > 0 ? (totProfit / totRevenue) * 100 : 0;
  const draftsCount = Object.keys(S.drafts || {}).length;

  const discardAll = () => {
    if (!window.confirm("Discard all drafts?")) return;
    update((d) => {
      d.drafts = {};
    });
    toast("All drafts discarded.", "warn");
  };

  return (
    <>
      <PageHead
        title="P&L Dashboard"
        sub={
          <>
            Portfolio overview for <b>{monthLabel(month)}</b> · Target margin {target}% · Warning {warning}%
          </>
        }
      >
        <button type="button" className="plr-btn" onClick={() => goView("all-sites")}>All Sites →</button>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => goView("enter-figures")}>Enter Figures →</button>
      </PageHead>

      {draftsCount > 0 && (
        <div className="plr-draft-banner">
          <span aria-hidden>📄</span>
          <div className="db-text">
            <b>{draftsCount} unsaved draft{draftsCount > 1 ? "s" : ""} available.</b> Resume from where you left off.
          </div>
          <div className="plr-draft-actions">
            <button type="button" className="plr-btn plr-btn-sm" onClick={() => goView("enter-figures")}>View Drafts</button>
            <button type="button" className="plr-btn plr-btn-sm" onClick={discardAll}>Discard All</button>
          </div>
        </div>
      )}

      <div className="plr-stat-grid">
        <Stat label="Total Contract Budget" value={inr(sum("totalBudget"))} foot={`Direct ${inr(sum("directBudget"))} + Spreads ${inr(sum("spreadBudget"))}`} />
        <Stat label="Total Revenue" value={inr(totRevenue)} foot={monthLabel(month)} />
        <Stat label="Total Recognized Expenses" value={inr(sum("totalExp"))} foot={`Direct ${inr(sum("direct"))} + Amort ${inr(sum("amort"))}`} />
        <Stat highlight label="Net Profit / Loss" value={inrSigned(totProfit)} tone={totProfit < 0 ? "neg" : "pos"} foot="Revenue − Total Expenses" />
        <Stat label="Portfolio Margin" foot={`Target ${target}%`}>
          <div className="plr-stat-value md"><MarginChip margin={totMargin} /></div>
        </Stat>
      </div>

      <Card title="Site Performance" desc={`Month: ${monthLabel(month)} · Contract-level estimates · Click a row to open its workspace`}>
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr>
                <th>Site</th><th>Type</th><th>Status</th><th className="num">Budget (₹)</th><th className="num">Revenue (₹)</th><th className="num">Direct (₹)</th><th className="num">Amort (₹)</th><th className="num">Total Exp (₹)</th><th className="num">Net (₹)</th><th>Margin</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.site.id} className="clickable" onClick={() => openWorkspace(r.site.id)}>
                  <td><div className="strong">{r.site.name}</div><div className="small muted">{r.site.client}</div></td>
                  <td className="small">{r.site.siteType}</td>
                  <td><SiteStatusPill status={r.site.status} /></td>
                  <td className="num">{inr(r.totalBudget)}</td>
                  <td className="num">{inr(r.revenue)}</td>
                  <td className="num">{inr(r.direct)}</td>
                  <td className="num">{inr(r.amort)}</td>
                  <td className="num">{inr(r.totalExp)}</td>
                  <td className={`num ${r.profit < 0 ? "neg" : "pos"}`} style={{ fontWeight: 650 }}>{inrSigned(r.profit)}</td>
                  <td><MarginChip margin={r.margin} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <InfoNote tone="info" icon="📊">
        <b>Calculation reference:</b> Revenue = Sale + Reimbursements − Credit Notes. Total Expenses = Direct child actuals + Amortized spreads. Margin % = (Profit / Revenue) × 100. Same formulas apply in All Sites, Site Workspace, Enter Figures, and Reports.
      </InfoNote>
    </>
  );
}
