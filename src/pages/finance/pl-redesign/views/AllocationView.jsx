import React, { useMemo, useState } from "react";
import { compActual, compAmortized, figFor, fmtPct, inr, monthLabel, spreadAmountFor, spreadMonthlyAmount, spreadMonthsList, amortizedActual, directActual } from "../calc";
import { Card, Empty, InfoNote, PageHead, Stat, usePlr } from "../ui";
import { MonthRange, defaultRange, downloadCsv, hasFigures, monthsInRange, topParents } from "../analysis";

const MAX_COLS = 12;

/** Expense Allocation — direct vs amortized expense and the monthly spread schedule. */
export default function AllocationView() {
  const { S, openSetup, toast } = usePlr();
  const init = useMemo(() => defaultRange(S), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const [siteId, setSiteId] = useState("all");
  const [spreadScope, setSpreadScope] = useState("period");
  const months = useMemo(() => monthsInRange(from, to), [from, to]);
  const sites = S.sites.filter((s) => s.active !== false && (siteId === "all" || s.id === siteId));

  const rows = useMemo(() => sites.map((site) => {
    let direct = 0;
    let amort = 0;
    const byParent = {};
    months.forEach((m) => {
      const fig = figFor(S, site.id, m.key);
      direct += hasFigures(S, site.id, m.key) ? directActual(site, fig) : 0;
      amort += amortizedActual(site, m.key);
      topParents(site).forEach((p) => {
        const slot = byParent[p.name] || (byParent[p.name] = { direct: 0, amort: 0 });
        slot.direct += hasFigures(S, site.id, m.key) ? compActual(site, fig, p) : 0;
        slot.amort += compAmortized(site, p, m.key);
      });
    });
    return { site, direct, amort, total: direct + amort, byParent };
  }).filter((r) => r.total), [S, sites, months]); // eslint-disable-line react-hooks/exhaustive-deps

  const T = rows.reduce((a, r) => ({ direct: a.direct + r.direct, amort: a.amort + r.amort }), { direct: 0, amort: 0 });
  T.total = T.direct + T.amort;
  const parents = {};
  rows.forEach((r) => Object.entries(r.byParent).forEach(([n, v]) => {
    const p = parents[n] || (parents[n] = { direct: 0, amort: 0 });
    p.direct += v.direct;
    p.amort += v.amort;
  }));
  const parentRows = Object.entries(parents).map(([name, v]) => ({ name, ...v, total: v.direct + v.amort })).filter((p) => p.total).sort((a, b) => b.total - a.total);

  const cols = months.slice(0, MAX_COLS);
  const spreads = sites.flatMap((site) => (site.spreads || []).map((sp) => {
    const list = spreadMonthsList(sp);
    const per = spreadMonthlyAmount(sp);
    const inRange = months.reduce((a, m) => a + spreadAmountFor(sp, m.key), 0);
    const status = !sp.active ? (sp.status === "cancelled" ? "Cancelled" : "Paused") : list[list.length - 1] < from ? "Completed" : list[0] > to ? "Upcoming" : "Active";
    const recognisedToEnd = list.filter((k) => k <= to).reduce((a, k) => a + spreadAmountFor(sp, k), 0);
    // a paused / cancelled spread recognises nothing more, so nothing is "left" to recognise
    const left = sp.active ? Math.max(0, sp.totalAmount - recognisedToEnd) : 0;
    return { site, sp, list, per, inRange, status, left };
  })).filter((x) => spreadScope === "all" || x.status === "Active");

  const exportCsv = () => {
    downloadCsv(`expense-allocation-${from}-${to}`, [
      ["Site", "Direct", "Amortized", "Total", "Amortized %"],
      ...rows.map((r) => [r.site.name, Math.round(r.direct), Math.round(r.amort), Math.round(r.total), r.total ? ((r.amort / r.total) * 100).toFixed(1) : 0]),
      [],
      ["Spread", "Site", "Total", "Start", "Months", "Per month", "In range", "Status"],
      ...spreads.map((x) => [x.sp.expenseHead, x.site.name, x.sp.totalAmount, x.sp.startMonth, x.sp.months, Math.round(x.per), Math.round(x.inRange), x.status]),
    ]);
    toast("Expense allocation exported as CSV.");
  };

  return (
    <>
      <PageHead title="Expense Allocation" sub="Direct (entered) vs amortized (spread) expense, allocation by parent component, and the month-by-month spread schedule.">
        <button type="button" className="plr-btn" onClick={exportCsv}>Export CSV</button>
      </PageHead>

      <div className="plr-toolbar">
        <MonthRange S={S} from={from} to={to} onFrom={(v) => { setFrom(v); if (v > to) setTo(v); }} onTo={setTo} />
        <div className="plr-field">
          <label>Site</label>
          <select className="plr-input" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            <option value="all">All active sites</option>
            {S.sites.filter((s) => s.active !== false).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
      </div>

      <div className="plr-stat-grid">
        <Stat label="Total Recognised Expense" value={inr(T.total)} foot={`${months.length} month(s)`} highlight />
        <Stat label="Direct Expense" value={inr(T.direct)} foot={T.total ? `${fmtPct((T.direct / T.total) * 100)} of total` : "—"} />
        <Stat label="Amortized Expense" value={inr(T.amort)} foot={T.total ? `${fmtPct((T.amort / T.total) * 100)} of total` : "—"} />
        <Stat label="Spreads in View" value={spreads.length} foot={spreadScope === "all" ? "all spreads" : "active in range"} />
      </div>

      <div className="plr-settings-grid">
        <Card title="By Site" desc="Direct vs amortized mix">
          <div className="plr-table-wrap">
            <table className="plr-table">
              <thead><tr><th>Site</th><th className="num">Direct (₹)</th><th className="num">Amortized (₹)</th><th className="num">Total (₹)</th><th>Mix</th></tr></thead>
              <tbody>
                {rows.length ? rows.map((r) => (
                  <tr key={r.site.id}>
                    <td><b>{r.site.name}</b></td>
                    <td className="num">{inr(r.direct)}</td>
                    <td className="num">{r.amort ? inr(r.amort) : <span className="muted">—</span>}</td>
                    <td className="num strong">{inr(r.total)}</td>
                    <td>
                      <div className="plr-bar" title={`Direct ${inr(r.direct)} · Amortized ${inr(r.amort)}`}>
                        <i style={{ left: 0, width: `${(r.direct / r.total) * 100}%`, background: "var(--accent)" }} />
                        <i style={{ left: `${(r.direct / r.total) * 100}%`, width: `${(r.amort / r.total) * 100}%`, background: "var(--warning)" }} />
                      </div>
                    </td>
                  </tr>
                )) : <tr><td colSpan={5}><Empty title="No expense in this range" /></td></tr>}
              </tbody>
              {rows.length > 0 && <tfoot><tr><td>Total</td><td className="num">{inr(T.direct)}</td><td className="num">{inr(T.amort)}</td><td className="num">{inr(T.total)}</td><td /></tr></tfoot>}
            </table>
          </div>
        </Card>
        <Card title="By Parent Component" desc="Allocation across top-level components">
          <div className="plr-table-wrap">
            <table className="plr-table">
              <thead><tr><th>Parent</th><th className="num">Direct (₹)</th><th className="num">Amortized (₹)</th><th className="num">Total (₹)</th><th className="num">Share</th></tr></thead>
              <tbody>
                {parentRows.length ? parentRows.map((p) => (
                  <tr key={p.name}>
                    <td><b>{p.name}</b></td>
                    <td className="num">{inr(p.direct)}</td>
                    <td className="num">{p.amort ? inr(p.amort) : <span className="muted">—</span>}</td>
                    <td className="num strong">{inr(p.total)}</td>
                    <td className="num muted">{T.total ? fmtPct((p.total / T.total) * 100) : "—"}</td>
                  </tr>
                )) : <tr><td colSpan={5}><Empty title="Nothing to allocate" /></td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card
        title="Spread (Amortization) Schedule"
        desc={months.length > MAX_COLS ? `First ${MAX_COLS} of ${months.length} months shown` : `${months.length} month(s)`}
        actions={
          <div className="plr-seg">
            <button type="button" className={spreadScope === "period" ? "active" : ""} onClick={() => setSpreadScope("period")}>Active in range</button>
            <button type="button" className={spreadScope === "all" ? "active" : ""} onClick={() => setSpreadScope("all")}>All spreads</button>
          </div>
        }
      >
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr>
                <th>Site · Expense head</th><th className="num">Total (₹)</th><th>Spread</th><th className="num">Per month</th>
                {cols.map((m) => <th key={m.key} className="num plr-sched-cell">{m.label}</th>)}
                <th className="num">In range</th><th className="num">Left after</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {spreads.length ? spreads.map((x) => (
                <tr key={`${x.site.id}_${x.sp.id}`}>
                  <td><b>{x.sp.expenseHead}</b><span className="plr-sub-line">{x.site.name}{x.sp.notes ? ` · ${x.sp.notes}` : ""}</span></td>
                  <td className="num">{inr(x.sp.totalAmount)}</td>
                  <td className="small muted">{monthLabel(x.sp.startMonth)} · {x.sp.months} mo</td>
                  <td className="num">{inr(x.per)}</td>
                  {cols.map((m) => { const a = spreadAmountFor(x.sp, m.key); return <td key={m.key} className="num">{a ? inr(a) : <span className="muted">·</span>}</td>; })}
                  <td className="num strong">{inr(x.inRange)}</td>
                  <td className="num muted">{inr(x.left)}</td>
                  <td>
                    <span className={`plr-pill ${x.status === "Active" ? "ok" : x.status === "Upcoming" ? "info" : "muted"}`}>{x.status}</span>
                    <button type="button" className="plr-btn plr-btn-sm" style={{ marginLeft: 6 }} onClick={() => openSetup(x.site.id)}>Setup</button>
                  </td>
                </tr>
              )) : <tr><td colSpan={7 + cols.length}><Empty title="No spreads">No cost spreads {spreadScope === "all" ? "configured" : "active in this range"}.</Empty></td></tr>}
            </tbody>
          </table>
        </div>
      </Card>

      <InfoNote tone="info" icon="ℹ️">
        Direct = actual figures saved for the month. Amortized = the spread’s installment for the month (rounding and pauses applied by the P&amp;L database). Spreads are listed in Site Setup → Spreads.
      </InfoNote>
    </>
  );
}
