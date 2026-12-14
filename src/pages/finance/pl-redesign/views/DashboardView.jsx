import React from "react";
import { figFor, financialSummary, fyMonths, inr, inrSigned, monthLabel } from "../calc";
import { Card, Empty, MarginChip, PageHead, Stat, usePlr } from "../ui";

export default function DashboardView() {
  const { S, update, goView, openWorkspace, gotoEnter } = usePlr();
  const month = S.ui.enterFigures.month;
  const { target } = S.settings.margins;
  const rows = S.sites
    .filter((s) => s.active !== false)
    .map((site) => ({ site, ...financialSummary(S, site, figFor(S, site.id, month), month) }));
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const totRevenue = sum("revenue");
  const totProfit = sum("profit");
  const totMargin = totRevenue > 0 ? (totProfit / totRevenue) * 100 : 0;
  const missing = rows.filter((r) => !(S.figures[r.site.id] || {})[month]);
  const belowTarget = rows.filter((r) => r.revenue > 0 && r.margin < target).length;

  const setMonth = (m) => update((d) => (d.ui.enterFigures.month = m));

  return (
    <>
      <PageHead title="Dashboard" sub={<>Portfolio for {monthLabel(month)} · target margin {target}%</>}>
        <select className="plr-input" style={{ width: 130 }} value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
          {fyMonths(S.ui.enterFigures.fy).map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
        </select>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => goView("enter-figures")}>Monthly Figures</button>
      </PageHead>


      <div className="plr-stat-grid">
        <Stat label="Revenue" value={inr(totRevenue)} foot={monthLabel(month)} />
        <Stat label="Expenses" value={inr(sum("totalExp"))} foot={`Direct ${inr(sum("direct"))} · Amortized ${inr(sum("amort"))}`} />
        <Stat label="Profit / Loss" value={inrSigned(totProfit)} tone={totProfit < 0 ? "neg" : ""} />
        <Stat label="Margin" foot={!rows.length ? "No contracts yet" : belowTarget ? `${belowTarget} site(s) below target` : "All sites on target"}>
          <div className="plr-stat-value md"><MarginChip margin={totMargin} /></div>
        </Stat>
      </div>

      <Card
        title="Sites"
        desc={!rows.length ? "No contracts yet" : missing.length ? `${missing.length} site(s) have no figures for ${monthLabel(month)}` : `All sites have figures for ${monthLabel(month)}`}
        actions={<button type="button" className="plr-btn plr-btn-sm" onClick={() => goView("all-sites")}>All sites</button>}
      >
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr>
                <th>Site</th><th className="num">Contract Budget</th><th className="num">Revenue</th><th className="num">Expenses</th><th className="num">Profit / Loss</th><th>Margin</th><th />
              </tr>
            </thead>
            <tbody>
              {!rows.length && (
                <tr><td colSpan={7}><Empty title="No contracts to show">There are no active P&amp;L contracts you can see yet.</Empty></td></tr>
              )}
              {rows.map((r) => {
                const hasFig = !!(S.figures[r.site.id] || {})[month];
                return (
                  <tr key={r.site.id} className="clickable" onClick={() => openWorkspace(r.site.id)}>
                    <td><span className="strong">{r.site.name}</span><span className="plr-sub-line">{r.site.client} · {r.site.siteType} · {r.site.status}</span></td>
                    <td className="num">{inr(r.totalBudget)}</td>
                    <td className="num">{hasFig ? inr(r.revenue) : <span className="muted">—</span>}</td>
                    <td className="num">{inr(r.totalExp)}</td>
                    <td className={`num strong ${r.profit < 0 ? "neg" : ""}`}>{inrSigned(r.profit)}</td>
                    <td>{hasFig ? <MarginChip margin={r.margin} /> : <span className="muted small">No figures</span>}</td>
                    <td className="num" onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="plr-btn-link" onClick={() => gotoEnter(r.site.id, month)}>{hasFig ? "View figures" : "Open month"}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{inr(sum("totalBudget"))}</td>
                <td className="num">{inr(totRevenue)}</td>
                <td className="num">{inr(sum("totalExp"))}</td>
                <td className={`num ${totProfit < 0 ? "neg" : ""}`}>{inrSigned(totProfit)}</td>
                <td><MarginChip margin={totMargin} /></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>

      <details className="calc-note">
        <summary>How these figures are calculated</summary>
        <ul>
          <li>Revenue = Sale revenue + Reimbursements − Credit notes / deductions</li>
          <li>Expenses = Direct actuals entered for the month + Amortized spread costs</li>
          <li>Margin = Profit ÷ Revenue × 100. The same formulas are used on every page.</li>
        </ul>
      </details>
    </>
  );
}
