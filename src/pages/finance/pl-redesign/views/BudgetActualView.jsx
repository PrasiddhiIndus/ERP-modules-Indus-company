import React, { useMemo, useState } from "react";
import { fmtPct, hasChildren, inr, inrSigned, visibleTree } from "../calc";
import { Card, Empty, InfoNote, MarginChip, PageHead, Stat, TreeLabel, usePlr } from "../ui";
import { BudgetPill, MonthRange, Variance, compBva, defaultRange, downloadCsv, monthsInRange, siteBva } from "../analysis";

/** Budget vs Actual — portfolio comparison with site → component drill-down. */
export default function BudgetActualView() {
  const { S, openWorkspace, toast } = usePlr();
  const init = useMemo(() => defaultRange(S), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [show, setShow] = useState("all");
  const [selId, setSelId] = useState(null);
  const [collapsed, setCollapsed] = useState({});
  const months = useMemo(() => monthsInRange(from, to), [from, to]);

  const rows = useMemo(
    () => S.sites.filter((s) => s.active !== false).map((site) => ({ site, ...siteBva(S, site, months) })).filter((r) => r.reported.length),
    [S, months],
  );
  const visible = rows.filter((r) => {
    if (show === "over") return r.act.expense > r.bud.expense * 1.02;
    if (show === "below") return r.act.profit < r.bud.profit;
    if (show === "ontrack") return r.act.profit >= r.bud.profit;
    return true;
  });
  const sum = (path) => visible.reduce((a, r) => a + path(r), 0);
  const T = {
    ar: sum((r) => r.act.revenue), br: sum((r) => r.bud.revenue),
    ae: sum((r) => r.act.expense), be: sum((r) => r.bud.expense),
    ap: sum((r) => r.act.profit), bp: sum((r) => r.bud.profit),
  };
  const margin = T.ar > 0 ? (T.ap / T.ar) * 100 : 0;
  const overCount = visible.filter((r) => r.act.expense > r.bud.expense * 1.02).length;
  const sel = selId ? rows.find((r) => r.site.id === selId) : null;

  const exportCsv = () => {
    downloadCsv(`budget-vs-actual-${from}-${to}`, [
      ["Site", "Months", "Budget revenue", "Actual revenue", "Budget expense", "Actual expense", "Expense variance", "Budget profit", "Actual profit", "Profit variance", "Margin %"],
      ...visible.map((r) => [r.site.name, r.reported.length, Math.round(r.bud.revenue), Math.round(r.act.revenue), Math.round(r.bud.expense), Math.round(r.act.expense), Math.round(r.act.expense - r.bud.expense), Math.round(r.bud.profit), Math.round(r.act.profit), Math.round(r.act.profit - r.bud.profit), r.act.margin.toFixed(1)]),
    ]);
    toast("Budget vs Actual exported as CSV.");
  };

  return (
    <>
      <PageHead title="Budget vs Actual" sub="Revenue, expense and profit against the contract budget, with variance and over / under-budget status.">
        <button type="button" className="plr-btn" onClick={exportCsv} disabled={!visible.length}>Export CSV</button>
      </PageHead>

      <div className="plr-toolbar">
        <MonthRange S={S} from={from} to={to} onFrom={(v) => { setFrom(v); if (v > to) setTo(v); }} onTo={setTo} />
        <div className="plr-field">
          <label>Show</label>
          <select className="plr-input" value={show} onChange={(e) => setShow(e.target.value)}>
            <option value="all">All sites with figures</option>
            <option value="over">Expense over budget</option>
            <option value="below">Profit below budget</option>
            <option value="ontrack">Profit on / above budget</option>
          </select>
        </div>
      </div>

      <div className="plr-stat-grid">
        <Stat label="Actual Revenue" value={inr(T.ar)} foot={<>Budget {inr(T.br)} · <Variance actual={T.ar} budget={T.br} /></>} />
        <Stat label="Actual Expense" value={inr(T.ae)} foot={<>Budget {inr(T.be)} · <Variance actual={T.ae} budget={T.be} lowerIsBetter /></>} />
        <Stat label="Actual Profit" value={inrSigned(T.ap)} tone={T.ap < 0 ? "neg" : ""} foot={<>Budget {inrSigned(T.bp)} · <Variance actual={T.ap} budget={T.bp} /></>} />
        <Stat label="Margin" value={fmtPct(margin)} foot={`Budget ${fmtPct(T.br > 0 ? (T.bp / T.br) * 100 : 0)}`} />
        <Stat label="Expense Over Budget" value={overCount} tone={overCount ? "neg" : ""} foot={`${visible.length} site(s) in view`} />
      </div>

      <Card title="Site-wise Budget vs Actual" desc={`${months.length} month(s) selected · click a site for component variance`}>
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr>
                <th>Site</th><th className="num">Months</th>
                <th className="num">Revenue (₹)</th><th className="num">Rev. Variance</th>
                <th className="num">Expense (₹)</th><th className="num">Exp. Variance</th>
                <th className="num">Profit (₹)</th><th className="num">Profit Variance</th>
                <th>Margin</th><th>Expense Status</th>
              </tr>
            </thead>
            <tbody>
              {visible.length ? visible.map((r) => (
                <tr key={r.site.id} className={`clickable ${selId === r.site.id ? "selected" : ""}`} onClick={() => setSelId(selId === r.site.id ? null : r.site.id)}>
                  <td><b>{r.site.name}</b><span className="plr-sub-line">{r.site.code}</span></td>
                  <td className="num">{r.reported.length}</td>
                  <td className="num">{inr(r.act.revenue)}<span className="plr-sub-line">of {inr(r.bud.revenue)}</span></td>
                  <td className="num"><Variance actual={r.act.revenue} budget={r.bud.revenue} /></td>
                  <td className="num">{inr(r.act.expense)}<span className="plr-sub-line">of {inr(r.bud.expense)}</span></td>
                  <td className="num"><Variance actual={r.act.expense} budget={r.bud.expense} lowerIsBetter /></td>
                  <td className={`num ${r.act.profit < 0 ? "neg" : ""}`}>{inrSigned(r.act.profit)}<span className="plr-sub-line">of {inrSigned(r.bud.profit)}</span></td>
                  <td className="num"><Variance actual={r.act.profit} budget={r.bud.profit} /></td>
                  <td><MarginChip margin={r.act.margin} /></td>
                  <td><BudgetPill actual={r.act.expense} budget={r.bud.expense} lowerIsBetter /></td>
                </tr>
              )) : (
                <tr><td colSpan={10}><Empty title="No figures in this range">Pick months that have saved figures.</Empty></td></tr>
              )}
            </tbody>
            {visible.length > 0 && (
              <tfoot>
                <tr>
                  <td>Total</td><td />
                  <td className="num">{inr(T.ar)}</td><td className="num"><Variance actual={T.ar} budget={T.br} /></td>
                  <td className="num">{inr(T.ae)}</td><td className="num"><Variance actual={T.ae} budget={T.be} lowerIsBetter /></td>
                  <td className="num">{inrSigned(T.ap)}</td><td className="num"><Variance actual={T.ap} budget={T.bp} /></td>
                  <td><MarginChip margin={margin} /></td><td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </Card>

      {sel && (
        <Card
          title={`${sel.site.name} · Component Variance`}
          desc={`${sel.reported.length} month(s) with figures · budget = monthly share of each component's contract estimate + spreads`}
          actions={<button type="button" className="plr-btn plr-btn-sm" onClick={() => openWorkspace(sel.site.id)}>Open Workspace →</button>}
        >
          <div className="plr-table-wrap">
            <table className="plr-table">
              <thead><tr><th>Component</th><th className="num">Budget (₹)</th><th className="num">Actual (₹)</th><th className="num">of which Amortized</th><th className="num">Variance</th><th>Status</th></tr></thead>
              <tbody>
                {visibleTree(sel.site, collapsed).map(({ comp, depth }) => {
                  const isParent = hasChildren(sel.site, comp.id);
                  const b = compBva(S, sel.site, comp, sel.reported);
                  return (
                    <tr key={comp.id} className={depth === 0 ? "plr-parent-row" : ""}>
                      <td>
                        <TreeLabel depth={depth} isParent={isParent} collapsed={!!collapsed[comp.id]} onToggle={() => setCollapsed((c) => ({ ...c, [comp.id]: !c[comp.id] }))}>
                          <span className={isParent ? "strong" : ""}>{comp.name}</span>
                        </TreeLabel>
                      </td>
                      <td className="num">{inrSigned(b.budget)}</td>
                      <td className="num">{inrSigned(b.actual)}</td>
                      <td className="num muted">{b.amort ? inr(b.amort) : "—"}</td>
                      <td className="num"><Variance actual={b.actual} budget={b.budget} lowerIsBetter /></td>
                      <td><BudgetPill actual={b.actual} budget={b.budget} lowerIsBetter /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <InfoNote tone="info" icon="ℹ️">
        Budgets are each month’s estimate (the budget version in force that month, plus its amortized costs), counted only for months that have figures. Expense actuals include amortized spreads. Within ±2% shows as “On budget”.
      </InfoNote>
    </>
  );
}
