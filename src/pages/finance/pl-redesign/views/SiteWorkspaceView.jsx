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
      <button type="button" className="plr-link-back" onClick={() => goView("all-sites")}>← Back to All Sites</button>
      <PageHead
        title={<>{site.name} <span className="plr-pill neutral">v{site.version}</span></>}
        sub={<>{site.code} · {site.location} · Contract <b>{site.contractNo}</b> · {site.contractStart} → {site.contractEnd}</>}
      >
        <button type="button" className="plr-btn" onClick={() => openSetup(site.id)}>Site Setup</button>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => gotoEnter(site.id)}>Enter Figures →</button>
      </PageHead>

      <div className="plr-stat-grid">
        <Stat label="Client" value={site.client} size="sm" foot={<SiteStatusPill status={site.status} />} />
        <Stat label="Contract Value" value={inr(site.contractValue)} foot={`${contractMonths(site)} months`} />
        <Stat label={`Total Budget (v${site.budgetVersion})`} value={inr(budget)} foot={`Direct ${inr(siteDirectBudget(site))} + Spreads ${inr(siteSpreadBudget(site))}`} />
        <Stat label="Est. Revenue" value={inr(estRev)} foot={`Est. margin ${fmtPct(estMargin)}`} />
      </div>

      <Card title={`Financial History · FY ${fy}`} desc="Monthly + cumulative view">
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr><th>Month</th><th className="num">Revenue (₹)</th><th className="num">Direct (₹)</th><th className="num">Amort (₹)</th><th className="num">Total (₹)</th><th className="num">Profit (₹)</th><th>Margin</th><th /></tr>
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
                    <td className={`num ${f.profit < 0 ? "neg" : "pos"}`}>{has ? inrSigned(f.profit) : dash}</td>
                    <td>{has ? <MarginChip margin={f.margin} /> : dash}</td>
                    <td className="num">
                      {has ? (
                        <button type="button" className="plr-btn plr-btn-sm" onClick={() => gotoEnter(site.id, m.key)}>Edit</button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Contract & Budget Overview" desc={`Version ${site.budgetVersion} · ${site.budgetHistory.length} version(s) · ${site.spreads.length} spread(s)`}>
        <div className="plr-card-body">
          <div className="plr-stat-grid" style={{ marginBottom: 0 }}>
            <Stat label="Estimated Revenue" value={inr(estRev)} />
            <Stat label="Estimated Direct Expenses" value={inr(siteDirectBudget(site))} />
            <Stat label="Estimated Spreads" value={inr(siteSpreadBudget(site))} foot="Amortized over contract" />
            <Stat label="Estimated Profit" value={inrSigned(estProfit)} tone={estProfit < 0 ? "neg" : "pos"} />
            <Stat label="Estimated Margin">
              <div className="plr-stat-value md"><MarginChip margin={estMargin} /></div>
            </Stat>
          </div>
        </div>
      </Card>
    </>
  );
}
