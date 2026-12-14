import React from "react";
import { contractMonths, figFor, financialSummary, fmtPct, fyMonths, getSite, inr, inrSigned, siteBudget, siteDirectBudget, siteSpreadBudget } from "../calc";
import { Card, Empty, MarginChip, PageHead, SiteStatusPill, Stat, usePlr } from "../ui";

const dash = <span className="muted">—</span>;

export default function SiteWorkspaceView() {
  const { S, goView, openSetup, gotoEnter } = usePlr();
  const site = getSite(S, S.ui.siteSetup.selectedSiteId);
  if (!site) {
    return (
      <div className="plr-card">
        <Empty title="No site selected">
          <div style={{ marginTop: 10 }}>
            <button type="button" className="plr-btn plr-btn-primary" onClick={() => goView("all-sites")}>Open All Sites</button>
          </div>
        </Empty>
      </div>
    );
  }
  const fy = S.ui.enterFigures.fy;
  const budget = siteBudget(site);
  const estRev = Number(site.estimatedRevenue) || 0;
  const estProfit = estRev - budget;
  const estMargin = estRev > 0 ? (estProfit / estRev) * 100 : 0;

  return (
    <>
      <button type="button" className="plr-link-back" onClick={() => goView("all-sites")}>← Sites</button>
      <PageHead
        title={<>{site.name} <SiteStatusPill status={site.status} /></>}
        sub={<>{site.client} · {site.code} v{site.version} · {site.location} · Contract {site.contractNo}, {site.contractStart} → {site.contractEnd}</>}
      >
        <button type="button" className="plr-btn" onClick={() => openSetup(site.id)}>Setup</button>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => gotoEnter(site.id)}>Monthly Figures</button>
      </PageHead>

      <div className="plr-stat-grid">
        <Stat label="Contract Value" value={inr(site.contractValue)} foot={`${contractMonths(site)} months`} />
        <Stat label={site.budgetVersion ? `Budget (v${site.budgetVersion})` : "Budget (none published)"} value={inr(budget)} foot={`Direct ${inr(siteDirectBudget(site))} · Spreads ${inr(siteSpreadBudget(site))}`} />
        <Stat label="Estimated Revenue" value={inr(estRev)} />
        <Stat label="Estimated Profit" value={inrSigned(estProfit)} tone={estProfit < 0 ? "neg" : ""} foot={`${fmtPct(estMargin)} estimated margin`} />
      </div>

      <Card title={`Financial History · FY ${fy}`} desc="Click View to open that month in Monthly Figures">
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr><th>Month</th><th className="num">Revenue</th><th className="num">Direct</th><th className="num">Amortized</th><th className="num">Expenses</th><th className="num">Profit / Loss</th><th>Margin</th><th /></tr>
            </thead>
            <tbody>
              {fyMonths(fy).map((m) => {
                const f = financialSummary(S, site, figFor(S, site.id, m.key), m.key);
                const has = f.revenue || f.totalExp;
                return (
                  <tr key={m.key}>
                    <td><b>{m.label}</b></td>
                    <td className="num">{has ? inr(f.revenue) : dash}</td>
                    <td className="num">{has ? inr(f.direct) : dash}</td>
                    <td className="num">{has ? inr(f.amort) : dash}</td>
                    <td className="num">{has ? inr(f.totalExp) : dash}</td>
                    <td className={`num ${f.profit < 0 ? "neg" : ""}`}>{has ? inrSigned(f.profit) : dash}</td>
                    <td>{has ? <MarginChip margin={f.margin} /> : dash}</td>
                    <td className="num">
                      <button type="button" className="plr-btn-link" onClick={() => gotoEnter(site.id, m.key)}>View</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

    </>
  );
}
