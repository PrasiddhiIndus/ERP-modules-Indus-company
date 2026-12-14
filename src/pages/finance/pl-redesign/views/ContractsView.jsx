import React, { useMemo, useState } from "react";
import {
  compEstimate, compSpreadTotal, contractMonths, cumulativeAmortizedActual, cumulativeDirectActual, fmtPct, getSiteGroupVersions,
  hasChildren, inr, inrSigned, monthEstimates, monthLabel, monthsBetween, num, siteBudget, siteDirectBudget, siteSpreadBudget, visibleTree, totalRevenue,
} from "../calc";
import { SITE_STATUSES } from "../liveModel";
import { Card, Empty, InfoNote, MarginChip, NO_EDIT_TITLE, PageHead, RO_TITLE, SiteStatusPill, Stat, TreeLabel, usePlr, useReadOnly } from "../ui";
import { BudgetHistoryModal } from "../modals";
import { BudgetPill, Variance, downloadCsv } from "../analysis";

/** Latest month with saved figures for a contract (contract-to-date cut-off), else the contract start. */
function asOfMonth(S, site) {
  const keys = Object.keys(S.figures[site.id] || {}).sort();
  return keys[keys.length - 1] || (site.contractStart || "").slice(0, 7);
}

/** Contracts & Budgets — every contract with its estimate, budget versions and progress. */
export default function ContractsView() {
  const { S, openModal, openSetup, openWorkspace, toast } = usePlr();
  const ro = useReadOnly();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [selId, setSelId] = useState(null);
  const [collapsed, setCollapsed] = useState({});

  const rows = useMemo(() => S.sites.map((site) => {
    const months = contractMonths(site);
    const asOf = asOfMonth(S, site);
    const elapsed = monthsBetween((site.contractStart || "").slice(0, 7), asOf);
    const budget = siteBudget(site);
    const estRev = num(site.estimatedRevenue);
    const estProfit = estRev - budget;
    const ctdExp = cumulativeDirectActual(S, site, asOf) + cumulativeAmortizedActual(site, asOf);
    const ctdRev = Object.entries(S.figures[site.id] || {}).filter(([k]) => k <= asOf).reduce((a, [, f]) => a + totalRevenue(f), 0);
    const reported = Object.keys(S.figures[site.id] || {}).filter((k) => k <= asOf);
    const budgetToDate = reported.reduce((a, k) => a + monthEstimates(site, k).expense, 0);
    const revBudgetToDate = reported.reduce((a, k) => a + monthEstimates(site, k).revenue, 0);
    return { revBudgetToDate, site, months, asOf, elapsed, budget, estRev, estProfit, estMargin: estRev > 0 ? (estProfit / estRev) * 100 : 0, ctdExp, ctdRev, budgetToDate };
  }), [S]);

  const q = query.trim().toLowerCase();
  const visible = rows.filter((r) => (status === "all" || r.site.status === status)
    && (!q || [r.site.name, r.site.client, r.site.contractNo, r.site.code].some((v) => String(v || "").toLowerCase().includes(q))));
  const tot = (k) => visible.reduce((a, r) => a + r[k], 0);
  const sel = selId ? rows.find((r) => r.site.id === selId) : null;

  const exportCsv = () => {
    downloadCsv("contracts-estimates", [
      ["Site", "Contract", "Client", "Start", "End", "Months", "Contract value", "Est. revenue", "Budget (direct+spread)", "Est. profit", "Est. margin %", "Budget version", "Expense to date", "Budget to date"],
      ...visible.map((r) => [r.site.name, r.site.contractNo, r.site.client, r.site.startMonth, r.site.endMonth, r.months, r.site.contractValue, r.estRev, Math.round(r.budget), Math.round(r.estProfit), r.estMargin.toFixed(1), `v${r.site.budgetVersion}`, Math.round(r.ctdExp), Math.round(r.budgetToDate)]),
    ]);
    toast("Contracts exported as CSV.");
  };

  return (
    <>
      <PageHead title="Contracts & Budgets" sub="Contract-wise estimates, budget versions, estimated revenue and expense breakdown, and contract-to-date progress.">
        <button type="button" className="plr-btn" onClick={exportCsv}>Export CSV</button>
      </PageHead>

      <div className="plr-toolbar">
        <div className="plr-field" style={{ minWidth: 240 }}>
          <label>Search</label>
          <input className="plr-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Site, client or contract no." />
        </div>
        <div className="plr-field">
          <label>Status</label>
          <select className="plr-input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All</option>
            {SITE_STATUSES.map((s) => <option key={s}>{s}</option>)}
          </select>
        </div>
      </div>

      <div className="plr-stat-grid">
        <Stat label="Contracts" value={visible.length} foot={`${visible.filter((r) => r.site.status === "Active").length} active`} />
        <Stat label="Contract Value" value={inr(visible.reduce((a, r) => a + num(r.site.contractValue), 0))} />
        <Stat label="Estimated Revenue" value={inr(tot("estRev"))} />
        <Stat label="Total Budget" value={inr(tot("budget"))} foot="direct estimates + spreads" />
        <Stat label="Estimated Profit" value={inrSigned(tot("estProfit"))} tone={tot("estProfit") < 0 ? "neg" : "pos"} foot={tot("estRev") ? `${fmtPct((tot("estProfit") / tot("estRev")) * 100)} margin` : "—"} />
      </div>

      <Card title="Contract Estimates" desc="Click a contract to see its estimated breakdown">
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr>
                <th>Site · Contract</th><th>Period</th><th>Progress</th><th>Status</th>
                <th className="num">Est. Revenue</th><th className="num">Budget</th><th className="num">Est. Profit</th><th>Est. Margin</th>
                <th className="num">Budget Ver.</th><th className="num">Expense to date</th><th>vs Budget</th><th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.length ? visible.map((r) => {
                const pct = Math.min(100, (r.elapsed / r.months) * 100);
                const versions = getSiteGroupVersions(S, r.site.siteGroup || r.site.id).length;
                return (
                  <tr key={r.site.id} className={`clickable ${selId === r.site.id ? "selected" : ""}`} onClick={() => setSelId(selId === r.site.id ? null : r.site.id)}>
                    <td><b>{r.site.name}</b><span className="plr-sub-line">{r.site.contractNo} · {r.site.client}{versions > 1 ? ` · ${versions} versions` : ""}</span></td>
                    <td className="small">{monthLabel(r.site.contractStart.slice(0, 7))} – {monthLabel(r.site.contractEnd.slice(0, 7))}</td>
                    <td>
                      <div className="plr-bar" style={{ width: 90 }}><i style={{ left: 0, width: `${pct}%`, background: "var(--accent)" }} /></div>
                      <span className="plr-sub-line">{Math.min(r.elapsed, r.months)}/{r.months} mo</span>
                    </td>
                    <td><SiteStatusPill status={r.site.status} /></td>
                    <td className="num">{inr(r.estRev)}</td>
                    <td className="num">{inr(r.budget)}</td>
                    <td className={`num ${r.estProfit < 0 ? "neg" : ""}`}>{inrSigned(r.estProfit)}</td>
                    <td><MarginChip margin={r.estMargin} /></td>
                    <td className="num">{r.site.budgetVersion ? `v${r.site.budgetVersion}` : <span className="muted">—</span>}</td>
                    <td className="num">{inr(r.ctdExp)}<span className="plr-sub-line">of {inr(r.budgetToDate)} to {monthLabel(r.asOf)}</span></td>
                    <td><BudgetPill actual={r.ctdExp} budget={r.budgetToDate} lowerIsBetter /></td>
                    <td className="num" onClick={(e) => e.stopPropagation()}>
                      <span className="plr-row-actions">
                        <button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<BudgetHistoryModal siteId={r.site.id} />)}>Versions</button>
                        <button type="button" className="plr-btn plr-btn-sm" onClick={() => openSetup(r.site.id)}>Setup</button>
                      </span>
                    </td>
                  </tr>
                );
              }) : <tr><td colSpan={12}><Empty title="No contracts match" /></td></tr>}
            </tbody>
          </table>
        </div>
      </Card>

      {sel && (
        <Card
          title={`${sel.site.name} · Estimate Breakdown`}
          desc={`${sel.site.budgetVersion ? `Budget v${sel.site.budgetVersion}` : "No published budget"} · ${sel.months}-month contract · contract value ${inr(sel.site.contractValue)}`}
          actions={
            <>
              <button type="button" className="plr-btn plr-btn-sm" onClick={() => openSetup(sel.site.id)}
                disabled={ro || !sel.site.canEdit} data-ro={ro || !sel.site.canEdit ? "" : undefined}
                title={ro ? RO_TITLE : sel.site.canEdit ? "Opens the budget estimate in Site Setup" : NO_EDIT_TITLE}>{sel.site.budgetDraft ? "Open Budget Draft" : "New Budget Version"}</button>
              <button type="button" className="plr-btn plr-btn-sm" onClick={() => openWorkspace(sel.site.id)}>Workspace →</button>
            </>
          }
        >
          <div className="plr-card-body">
            <div className="plr-stat-grid" style={{ marginBottom: 0 }}>
              <Stat label="Estimated Revenue" value={inr(sel.estRev)} foot={`${inr(sel.estRev / sel.months)} / month`} size="md" />
              <Stat label="Direct Estimates" value={inr(siteDirectBudget(sel.site))} size="md" />
              <Stat label="Spread Budget" value={inr(siteSpreadBudget(sel.site))} size="md" />
              <Stat label="Estimated Profit" value={inrSigned(sel.estProfit)} tone={sel.estProfit < 0 ? "neg" : ""} foot={<MarginChip margin={sel.estMargin} />} size="md" />
              <Stat label="Revenue to date" value={inr(sel.ctdRev)} foot={<Variance actual={sel.ctdRev} budget={sel.revBudgetToDate} />} size="md" />
            </div>
          </div>
          <div className="plr-table-wrap">
            <table className="plr-table">
              <thead><tr><th>Component</th><th className="num">Direct Estimate (₹)</th><th className="num">Spread Budget (₹)</th><th className="num">Total Budget (₹)</th><th className="num">Per Month (₹)</th><th className="num">Share</th></tr></thead>
              <tbody>
                {visibleTree(sel.site, collapsed).map(({ comp, depth }) => {
                  const isParent = hasChildren(sel.site, comp.id);
                  const est = compEstimate(sel.site, comp);
                  const sp = compSpreadTotal(sel.site, comp);
                  return (
                    <tr key={comp.id} className={depth === 0 ? "plr-parent-row" : ""}>
                      <td>
                        <TreeLabel depth={depth} isParent={isParent} collapsed={!!collapsed[comp.id]} onToggle={() => setCollapsed((c) => ({ ...c, [comp.id]: !c[comp.id] }))}>
                          <span className={isParent ? "strong" : ""}>{comp.name}</span>
                        </TreeLabel>
                      </td>
                      <td className="num">{inrSigned(est)}</td>
                      <td className="num">{sp ? inr(sp) : <span className="muted">—</span>}</td>
                      <td className="num strong">{inrSigned(est + sp)}</td>
                      <td className="num">{inrSigned((est + sp) / sel.months)}</td>
                      <td className="num muted">{sel.budget ? fmtPct(((est + sp) / sel.budget) * 100) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr><td>Total budget</td><td className="num">{inr(siteDirectBudget(sel.site))}</td><td className="num">{inr(siteSpreadBudget(sel.site))}</td><td className="num">{inr(sel.budget)}</td><td className="num">{inr(sel.budget / sel.months)}</td><td /></tr></tfoot>
            </table>
          </div>
        </Card>
      )}

      <InfoNote tone="info" icon="ℹ️">
        “Expense to date” covers direct figures and amortized spreads up to the latest month with figures; its budget is the sum of each of those months’ estimates (the budget version in force that month, plus its amortized costs).
      </InfoNote>
    </>
  );
}
