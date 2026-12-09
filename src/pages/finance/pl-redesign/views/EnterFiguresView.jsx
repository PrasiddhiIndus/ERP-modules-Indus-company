import React, { useEffect, useRef, useState } from "react";
import { FY_LIST, REIMB_TYPES, uid } from "../mockData";
import {
  amortizedActual, compActual, compAmortized, compEstimate, compSpreadTotal, contractMonths, cumulativeActualForComp,
  cumulativeAmortForComp, cumulativeAmortizedActual, cumulativeDirectActual, directActual, emptyFig, ensureFig,
  financialSummary, fyMonths, getSite, hasChildren, inr, inrSigned, monthLabel, num, siteDirectBudget, siteSpreadBudget,
  spreadCoversMonth, spreadMonthlyAmount, totalReimbursements, totalRevenue, visibleTree,
} from "../calc";
import { Card, Empty, MarginChip, PageHead, Stat, TreeLabel, VariancePill, usePlr } from "../ui";
import { ConflictModal } from "../modals";

const clone = (o) => JSON.parse(JSON.stringify(o));

function fyOfMonth(mk) {
  const y = Number(mk.slice(0, 4));
  const start = Number(mk.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export default function EnterFiguresView() {
  const { S, update, toast, openModal, confirmDiscard } = usePlr();
  const ef = S.ui.enterFigures;
  const site = getSite(S, ef.siteId) || S.sites[0];

  useEffect(() => {
    if (site && site.id !== ef.siteId) update((d) => (d.ui.enterFigures.siteId = site.id));
  }, [site, ef.siteId, update]);

  if (!site) {
    return (
      <div className="plr-card">
        <Empty title="No sites available">Create a site in Site Setup first.</Empty>
      </div>
    );
  }

  const months = fyMonths(ef.fy);
  const monthKey = months.some((m) => m.key === ef.month) ? ef.month : months[0].key;
  const fig = (S.figures[site.id] && S.figures[site.id][monthKey]) || emptyFig();
  const draftKey = `${site.id}__${monthKey}`;
  const draft = S.drafts[draftKey];
  const otherDrafts = Object.entries(S.drafts).filter(([k]) => k !== draftKey);
  const nonce = S.ui.formNonce || 0;

  /** Apply an edit to the current figure; first edit captures a baseline for discard. */
  const edit = (fn) =>
    update((d) => {
      const f = ensureFig(d, site.id, monthKey);
      if (!d.ui.dirty) d.ui.efBaseline = { siteId: site.id, month: monthKey, fig: clone(f) };
      fn(f);
      d.ui.dirty = true;
    });

  const switchTo = (patch) => {
    if (!confirmDiscard()) return false;
    update((d) => {
      patch(d.ui.enterFigures);
      d.ui.dirty = false;
      d.ui.efBaseline = null;
    });
    return true;
  };

  const save = () => {
    update((d) => (d.ui.saving = true));
    setTimeout(() => {
      const now = new Date().toISOString();
      update((d) => {
        const f = ensureFig(d, site.id, monthKey);
        f.revision = num(f.revision) + 1;
        f.savedAt = now;
        d.ui.lastSaved = now;
        d.ui.dirty = false;
        d.ui.saving = false;
        d.ui.efBaseline = null;
        delete d.drafts[draftKey];
      });
      toast("Figures saved to prototype storage (mock data only — not the ERP database).", "success");
    }, 550);
  };

  const resumeDraft = (key) => {
    const dr = S.drafts[key];
    if (!dr) return;
    if (key !== draftKey && !confirmDiscard()) return;
    update((d) => {
      const cur = ensureFig(d, dr.siteId, dr.month);
      d.ui.efBaseline = { siteId: dr.siteId, month: dr.month, fig: clone(cur) };
      d.figures[dr.siteId][dr.month] = clone(dr.snapshot);
      d.ui.enterFigures.siteId = dr.siteId;
      d.ui.enterFigures.month = dr.month;
      d.ui.enterFigures.fy = fyOfMonth(dr.month);
      delete d.drafts[key];
      d.ui.dirty = true;
      d.ui.formNonce = (d.ui.formNonce || 0) + 1;
    });
    toast("Draft resumed.", "info");
  };
  const discardDraft = (key) => {
    if (!window.confirm("Discard this draft?")) return;
    update((d) => delete d.drafts[key]);
    toast("Draft discarded.", "warn");
  };

  return (
    <>
      <PageHead title="Enter Figures" sub="Site-wise and month-wise revenue, expenses, and spreads. Saved per site, contract, and month." />

      {draft && (
        <div className="plr-draft-banner">
          <span aria-hidden>📄</span>
          <div className="db-text">
            <b>Unsaved draft found for {monthLabel(monthKey)}.</b> Saved {new Date(draft.savedAt).toLocaleString("en-IN")} — {draft.dirtyCount} field(s) with values.
          </div>
          <div className="plr-draft-actions">
            <button type="button" className="plr-btn plr-btn-sm plr-btn-primary" onClick={() => resumeDraft(draftKey)}>Resume Draft</button>
            <button type="button" className="plr-btn plr-btn-sm" onClick={() => discardDraft(draftKey)}>Discard Draft</button>
          </div>
        </div>
      )}
      {otherDrafts.length > 0 && (
        <div className="plr-draft-banner">
          <span aria-hidden>🗂</span>
          <div className="db-text">
            <b>{otherDrafts.length} other draft{otherDrafts.length > 1 ? "s" : ""}:</b>{" "}
            {otherDrafts.map(([k, dr], i) => (
              <React.Fragment key={k}>
                {i > 0 && " · "}
                <button type="button" className="plr-link-back" style={{ margin: 0 }} onClick={() => resumeDraft(k)}>
                  {getSite(S, dr.siteId)?.name || "Site"} — {monthLabel(dr.month)}
                </button>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      <div className="plr-card">
        <div className="plr-controls">
          <div className="plr-control">
            <label htmlFor="plrEfSite">Site</label>
            <select id="plrEfSite" className="plr-input" value={site.id} onChange={(e) => { const v = e.target.value; switchTo((x) => (x.siteId = v)); }}>
              {S.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code}) v{s.version}</option>)}
            </select>
          </div>
          <div className="plr-control">
            <label htmlFor="plrEfContract">Contract</label>
            <select id="plrEfContract" className="plr-input" disabled><option>{site.contractNo}</option></select>
          </div>
          <div className="plr-control">
            <label htmlFor="plrEfFy">Financial Year</label>
            <select
              id="plrEfFy"
              className="plr-input"
              value={ef.fy}
              onChange={(e) => {
                const v = e.target.value;
                switchTo((x) => {
                  x.fy = v;
                  if (!fyMonths(v).some((m) => m.key === x.month)) x.month = fyMonths(v)[0].key;
                });
              }}
            >
              {FY_LIST.map((f) => <option key={f} value={f}>FY {f}</option>)}
            </select>
          </div>
          <div className="plr-control">
            <label htmlFor="plrEfMonth">Month</label>
            <select id="plrEfMonth" className="plr-input" value={monthKey} onChange={(e) => { const v = e.target.value; switchTo((x) => (x.month = v)); }}>
              {months.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select>
          </div>
          <div className="plr-control actions">
            <button type="button" className="plr-btn plr-btn-primary" onClick={save} disabled={S.ui.saving}>
              {S.ui.saving ? <><span className="plr-spinner" />Saving…</> : "Save Changes"}
            </button>
            <button type="button" className="plr-btn" title="Prototype-only: demonstrate conflict UI" onClick={() => openModal(<ConflictModal />)}>Simulate Conflict</button>
          </div>
        </div>
        <div className="plr-card-body" style={{ paddingTop: 0, paddingBottom: 12 }}>
          <SaveMeta />
        </div>
      </div>

      <RevenueCard key={`rev-${site.id}-${monthKey}-${nonce}`} fig={fig} monthKey={monthKey} edit={edit} />
      <ComponentsCard key={`cmp-${site.id}-${monthKey}-${nonce}`} site={site} fig={fig} monthKey={monthKey} edit={edit} />
      <SpreadsSection site={site} monthKey={monthKey} />
      <SummaryCard site={site} fig={fig} monthKey={monthKey} />
    </>
  );
}

function SaveMeta() {
  const { S } = usePlr();
  let node;
  if (S.ui.saving) node = <><span className="plr-spinner" />Saving changes…</>;
  else if (S.ui.dirty) node = <><span className="plr-dot warn" />Unsaved changes</>;
  else if (S.ui.lastSaved) {
    const d = new Date(S.ui.lastSaved);
    node = <><span className="plr-dot ok" />Last saved {d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</>;
  } else node = <><span className="plr-dot" />Not saved yet</>;
  return <div className="plr-save-meta">{node}</div>;
}

function RevenueCard({ fig, monthKey, edit }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (e) => menuRef.current && !menuRef.current.contains(e.target) && setMenuOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const addReimb = (type) => {
    setMenuOpen(false);
    edit((f) => f.reimbursements.push({ id: uid("r"), type, amount: 0 }));
  };

  return (
    <Card
      title="Section A · Revenue"
      desc="Amounts in ₹ · Press Enter to move to next field."
      actions={<span className="plr-pill neutral">{monthLabel(monthKey)}</span>}
    >
      <div className="plr-table-wrap" style={{ overflow: "visible", maxHeight: "none" }}>
        <table className="plr-table">
          <thead><tr><th>Item</th><th className="num" style={{ width: 220 }}>Amount (₹)</th><th style={{ width: 230 }}>Effect</th></tr></thead>
          <tbody>
            <tr>
              <td className="strong">Sale Revenue</td>
              <td className="num">
                <input className="plr-cell-input" type="number" step="100" min="0" defaultValue={num(fig.saleRevenue)} aria-label="Sale revenue"
                  onChange={(e) => { const v = num(e.target.value); edit((f) => (f.saleRevenue = v)); }} />
              </td>
              <td><span className="plr-pill pos">Positive</span></td>
            </tr>
            <tr className="group-row">
              <td className="strong">Reimbursement</td>
              <td className="num">{inr(totalReimbursements(fig))}</td>
              <td><span className="plr-pill pos">Positive</span></td>
            </tr>
            {(fig.reimbursements || []).map((r, i) => (
              <tr key={r.id || i}>
                <td>
                  <span className="plr-indent" style={{ width: 24 }} />
                  <select className="plr-select-inline" defaultValue={r.type} aria-label="Reimbursement type"
                    onChange={(e) => { const v = e.target.value; edit((f) => (f.reimbursements[i].type = v)); }}>
                    {REIMB_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </td>
                <td className="num">
                  <input className="plr-cell-input" type="number" step="100" min="0" defaultValue={num(r.amount)} aria-label={`${r.type} amount`}
                    onChange={(e) => { const v = num(e.target.value); edit((f) => f.reimbursements[i] && (f.reimbursements[i].amount = v)); }} />
                </td>
                <td>
                  <span className="plr-row-actions" style={{ alignItems: "center" }}>
                    <span className="plr-pill pos">Positive</span>
                    <button type="button" className="plr-icon-btn plain" title="Remove" onClick={() => edit((f) => f.reimbursements.splice(i, 1))}>✕</button>
                  </span>
                </td>
              </tr>
            ))}
            <tr>
              <td colSpan={3} className="add-type-cell">
                <div className="plr-dropdown" ref={menuRef}>
                  <button type="button" className="plr-btn plr-btn-sm" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}>+ Add Type ▾</button>
                  {menuOpen && (
                    <div className="plr-dropdown-menu" role="menu">
                      {REIMB_TYPES.map((t) => <button key={t} type="button" role="menuitem" onClick={() => addReimb(t)}>{t}</button>)}
                    </div>
                  )}
                </div>
                <span className="hint-inline">Add multiple reimbursement lines.</span>
              </td>
            </tr>
            <tr>
              <td>Less: Credit Note / Deductions</td>
              <td className="num">
                <input className="plr-cell-input" type="number" step="100" min="0" defaultValue={num(fig.creditNote)} aria-label="Credit note"
                  onChange={(e) => { const v = num(e.target.value); edit((f) => (f.creditNote = v)); }} />
              </td>
              <td><span className="plr-pill neg">Negative</span></td>
            </tr>
          </tbody>
          <tfoot>
            <tr><td>Total Revenue</td><td className="num">{inr(totalRevenue(fig))}</td><td><span className="plr-pill ok">Final</span></td></tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

function ComponentsCard({ site, fig, monthKey, edit }) {
  const { S, update } = usePlr();
  const view = S.ui.enterFigures.view || "monthly";
  const months = Math.max(1, contractMonths(site));
  const rows = visibleTree(site, S.ui.collapsed);
  const toggle = (id) => update((d) => (d.ui.collapsed[id] = !d.ui.collapsed[id]));
  const monthly = view === "monthly";

  const totalEst = monthly ? (siteDirectBudget(site) + siteSpreadBudget(site)) / months : siteDirectBudget(site) + siteSpreadBudget(site);
  const totDirect = monthly ? directActual(site, fig) : cumulativeDirectActual(S, site, monthKey);
  const totAmort = monthly ? amortizedActual(site, monthKey) : cumulativeAmortizedActual(site, monthKey);

  return (
    <Card
      title="Section B · Component-wise Actual Figures"
      desc="Hierarchy from Site Setup · Parent rows are auto-totals · Spreads linked to child heads"
      actions={
        <div className="plr-view-toggle" role="tablist">
          <button type="button" className={monthly ? "active" : ""} onClick={() => update((d) => (d.ui.enterFigures.view = "monthly"))}>Monthly</button>
          <button type="button" className={!monthly ? "active" : ""} onClick={() => update((d) => (d.ui.enterFigures.view = "contract"))}>Contract-to-Date</button>
        </div>
      }
    >
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead>
            {monthly ? (
              <tr><th>Component</th><th className="num">Est. Monthly (₹)</th><th className="num">Monthly Direct (₹)</th><th className="num">Monthly Amort (₹)</th><th className="num">Monthly Total (₹)</th><th className="num">Variance (₹)</th><th>Status</th></tr>
            ) : (
              <tr><th>Component</th><th className="num">Contract Estimate (₹)</th><th className="num">CTD Direct (₹)</th><th className="num">CTD Amort (₹)</th><th className="num">CTD Total (₹)</th><th className="num">Variance (₹)</th><th>Status</th></tr>
            )}
          </thead>
          <tbody>
            {rows.length ? (
              rows.map(({ comp, depth }) => {
                const isParent = hasChildren(site, comp.id);
                const contractEst = compEstimate(site, comp) + compSpreadTotal(site, comp);
                let est, direct, amort;
                if (monthly) {
                  est = contractEst / months;
                  direct = compActual(site, fig, comp);
                  amort = compAmortized(site, comp, monthKey);
                } else {
                  est = contractEst;
                  direct = cumulativeActualForComp(S, site, comp, monthKey);
                  amort = cumulativeAmortForComp(site, comp, monthKey);
                }
                const total = direct + amort;
                const diff = est - total;
                return (
                  <tr key={comp.id}>
                    <td>
                      <TreeLabel depth={depth} isParent={isParent} collapsed={!!S.ui.collapsed[comp.id]} onToggle={() => toggle(comp.id)}>
                        <span className={isParent ? "strong" : ""}>{comp.name}</span>
                      </TreeLabel>
                    </td>
                    <td className="num">{inr(est)}</td>
                    <td className="num">
                      {isParent || !monthly ? (
                        <span className={isParent ? "strong" : ""}>{inr(direct)}</span>
                      ) : (
                        <input
                          className="plr-cell-input"
                          type="number"
                          step="100"
                          min="0"
                          defaultValue={num((fig.actuals || {})[comp.id])}
                          aria-label={`${comp.name} actual`}
                          onChange={(e) => {
                            const v = num(e.target.value);
                            edit((f) => (f.actuals[comp.id] = v));
                          }}
                        />
                      )}
                    </td>
                    <td className="num">{inr(amort)}</td>
                    <td className="num"><b>{inr(total)}</b></td>
                    <td className={`num ${diff < 0 ? "neg" : "pos"}`}>{inrSigned(diff)}</td>
                    <td><VariancePill diff={diff} /></td>
                  </tr>
                );
              })
            ) : (
              <tr><td colSpan={7}><Empty title="No components">Configure the hierarchy in Site Setup.</Empty></td></tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="num">{inr(totalEst)}</td>
              <td className="num">{inr(totDirect)}</td>
              <td className="num">{inr(totAmort)}</td>
              <td className="num">{inr(totDirect + totAmort)}</td>
              <td className={`num ${totalEst - totDirect - totAmort < 0 ? "neg" : "pos"}`}>{inrSigned(totalEst - totDirect - totAmort)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="plr-card-body" style={{ paddingTop: 12 }}>
        <div className="plr-info-note" style={{ marginTop: 0 }}>
          <span aria-hidden>ℹ️</span>
          <div>
            Monthly view compares <b>monthly estimate</b> (contract budget ÷ contract months) with <b>monthly direct + amortized actuals</b>. Contract-to-Date view compares <b>full contract budget</b> with <b>cumulative actuals</b> from contract start{monthly ? "" : " — switch to Monthly to edit this month's actuals"}.
          </div>
        </div>
      </div>
    </Card>
  );
}

function SpreadsSection({ site, monthKey }) {
  const active = (site.spreads || []).filter((sp) => sp.active && spreadCoversMonth(sp, monthKey));
  return (
    <Card
      title="Section C · Spreads"
      desc={`Amortized allocations recognized for ${monthLabel(monthKey)}`}
      actions={<span className="plr-pill info">{active.length} active</span>}
    >
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead><tr><th>Expense Head</th><th>Linked Head</th><th className="num">Total (₹)</th><th className="num">Months</th><th className="num">Monthly Amount (₹)</th></tr></thead>
          <tbody>
            {active.length ? (
              active.map((sp) => {
                const comp = site.components.find((c) => c.id === sp.componentId);
                return (
                  <tr key={sp.id}>
                    <td><b>{sp.expenseHead}</b>{sp.notes && <div className="small muted">{sp.notes}</div>}</td>
                    <td><span className="plr-pill info">{comp ? comp.name : "—"}</span></td>
                    <td className="num">{inr(sp.totalAmount)}</td>
                    <td className="num">{sp.months}</td>
                    <td className="num"><b>{inr(spreadMonthlyAmount(sp))}</b></td>
                  </tr>
                );
              })
            ) : (
              <tr><td colSpan={5}><Empty title="No spreads active this month" /></td></tr>
            )}
          </tbody>
          {active.length > 0 && (
            <tfoot><tr><td>Total Amortized</td><td /><td /><td /><td className="num">{inr(amortizedActual(site, monthKey))}</td></tr></tfoot>
          )}
        </table>
      </div>
    </Card>
  );
}

function SummaryCard({ site, fig, monthKey }) {
  const { S } = usePlr();
  const f = financialSummary(S, site, fig, monthKey);
  return (
    <Card title="Section D · Financial Summary" desc="All values update automatically">
      <div className="plr-card-body">
        <h3 className="small" style={{ marginBottom: 10 }}>Monthly P&amp;L · {monthLabel(monthKey)}</h3>
        <div className="plr-stat-grid">
          <Stat label="Total Revenue" value={inr(f.revenue)} foot="Sale + Reimb − Deductions" />
          <Stat label="Direct Expenses" value={inr(f.direct)} />
          <Stat label="Amortized Expenses" value={inr(f.amort)} />
          <Stat label="Total Recognized" value={inr(f.totalExp)} foot="Direct + Amortized" />
          <Stat label="Profit / Loss" value={inrSigned(f.profit)} tone={f.profit < 0 ? "neg" : "pos"} />
          <Stat highlight label="Profit Margin" foot={`Target ${S.settings.margins.target}%`}>
            <div className="plr-stat-value md"><MarginChip margin={f.margin} /></div>
          </Stat>
        </div>
        <h3 className="small" style={{ marginBottom: 10 }}>Contract P&amp;L · Cumulative from {site.contractStart}</h3>
        <div className="plr-stat-grid" style={{ marginBottom: 0 }}>
          <Stat label="Contract Budget" value={inr(f.totalBudget)} foot={`Direct ${inr(f.directBudget)} + Spreads ${inr(f.spreadBudget)}`} />
          <Stat label="CTD Recognized" value={inr(f.ctdTotal)} foot={`Direct ${inr(f.ctdDirect)} + Amort ${inr(f.ctdAmort)}`} />
          <Stat label="Contract Variance" value={inrSigned(f.contractVariance)} tone={f.contractVariance < 0 ? "neg" : "pos"} foot="Budget − CTD Total" />
          <Stat label="Estimated Revenue" value={inr(f.estRev)} />
          <Stat label="Estimated Profit" value={inrSigned(f.estProfit)} tone={f.estProfit < 0 ? "neg" : "pos"} />
          <Stat label="Estimated Margin">
            <div className="plr-stat-value md"><MarginChip margin={f.estMargin} /></div>
          </Stat>
        </div>
        <details className="calc-note">
          <summary>Calculation logic</summary>
          <ul>
            <li><b>Revenue</b> = Sale + Σ Reimbursements − Credit Note</li>
            <li><b>Parent estimate/actual</b> = Σ children (no double counting)</li>
            <li><b>Direct expenses</b> = Σ top-level direct actuals for the month</li>
            <li><b>Amortized expenses</b> = Σ active spread monthly amounts for the month</li>
            <li><b>Total recognized</b> = Direct + Amortized</li>
            <li><b>Profit</b> = Revenue − Total Recognized (monthly)</li>
            <li><b>Margin %</b> = (Profit / Revenue) × 100 when Revenue &gt; 0</li>
            <li><b>Contract Budget</b> = Direct estimates + Spread totals</li>
            <li><b>CTD Total</b> = cumulative direct + amortized from contract start to selected month</li>
            <li><b>Contract Variance</b> = Contract Budget − CTD Total</li>
          </ul>
        </details>
      </div>
    </Card>
  );
}

