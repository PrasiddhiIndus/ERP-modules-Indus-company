import React from "react";
import {
  activeComps, childrenOf, compEstimate, compSpreadTotal, componentHasFigures, getSite, getSiteGroupVersions,
  hasChildren, inr, inrSigned, monthLabel, num, siteBudget, siteDirectBudget, siteSpreadBudget, spreadMonthlyAmount, visibleTree,
} from "../calc";
import { Card, Empty, InfoNote, MarginChip, PageHead, SiteStatusPill, Stat, TreeLabel, usePlr } from "../ui";
import {
  AddChildModal, AddParentModal, BudgetHistoryModal, PublishBudgetModal, RenameComponentModal, RenewModal, ReuseModal, SiteModal, SpreadModal,
} from "../modals";
import { SiteFilters, matchesSiteFilter } from "./AllSitesView";

export default function SiteSetupView() {
  const { S } = usePlr();
  const sel = S.ui.siteSetup.selectedSiteId;
  const site = sel ? getSite(S, sel) : null;
  return site ? <SiteDetail site={site} /> : <SiteList />;
}

function SiteList() {
  const { S, goView, openModal, openSetup } = usePlr();
  const list = S.sites.filter((s) => matchesSiteFilter(S, s));
  return (
    <>
      <PageHead title="Site Setup" sub="Configure components, contract budget, spreads, and versions.">
        <button type="button" className="plr-btn" onClick={() => goView("all-sites")}>All Sites →</button>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => openModal(<SiteModal />)}>+ Add New Site</button>
      </PageHead>
      <Card>
        <div className="plr-card-head"><SiteFilters /></div>
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr><th>Site</th><th>Client</th><th>Contract</th><th>Status</th><th className="num">Budget (₹)</th><th className="num">Components</th><th className="num">Spreads</th><th className="num">Actions</th></tr>
            </thead>
            <tbody>
              {list.length ? (
                list.map((site) => (
                  <tr key={site.id}>
                    <td><div className="strong">{site.name}</div><div className="small muted">{site.code} · v{site.version}</div></td>
                    <td className="small">{site.client}</td>
                    <td className="small">{site.contractNo}</td>
                    <td><SiteStatusPill status={site.status} /></td>
                    <td className="num">{inr(siteBudget(site))}</td>
                    <td className="num">{activeComps(site).length}</td>
                    <td className="num">{site.spreads.length}</td>
                    <td className="num"><button type="button" className="plr-btn plr-btn-sm" onClick={() => openSetup(site.id)}>Configure</button></td>
                  </tr>
                ))
              ) : (
                <tr><td colSpan={8}><Empty title="No sites" /></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function SiteDetail({ site }) {
  const { update, goView, openModal, openWorkspace, gotoEnter } = usePlr();
  return (
    <>
      <button
        type="button"
        className="plr-link-back"
        onClick={() => update((d) => (d.ui.siteSetup.selectedSiteId = null))}
      >
        ← Back to sites
      </button>
      <PageHead title={site.name} sub={<>{site.code} · {site.location} · Contract <b>{site.contractNo}</b> dated {site.contractDate}</>}>
        <button type="button" className="plr-btn" onClick={() => openWorkspace(site.id)}>Workspace</button>
        <button type="button" className="plr-btn" onClick={() => openModal(<RenewModal siteId={site.id} />)}>Renew Contract</button>
        <button type="button" className="plr-btn" onClick={() => openModal(<SiteModal site={site} />)}>Edit Site</button>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => gotoEnter(site.id)}>Enter Figures →</button>
      </PageHead>
      <SiteInfoCard site={site} />
      <ComponentConfigCard site={site} />
      <BudgetCard site={site} />
      <SpreadsCard site={site} />
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button type="button" className="plr-btn plr-btn-sm" onClick={() => goView("all-sites")}>All Sites →</button>
      </div>
    </>
  );
}

function SiteInfoCard({ site }) {
  const { S } = usePlr();
  const groupVersions = getSiteGroupVersions(S, site.siteGroup || site.id);
  return (
    <Card
      title="Site Information"
      actions={
        <>
          <SiteStatusPill status={site.status} />
          {site.active === false && <span className="plr-pill muted">Inactive</span>}
        </>
      }
    >
      <div className="plr-card-body">
        <div className="plr-stat-grid" style={{ marginBottom: 0 }}>
          <Stat label="Client" value={site.client} size="sm" />
          <Stat label="Site Type" value={site.siteType} size="sm" />
          <Stat label="Contract" value={site.contractNo} size="sm" foot={`${site.contractStart} → ${site.contractEnd}`} />
          <Stat label="Contract Value" value={inr(site.contractValue)} />
          <Stat label="Version" value={`v${site.version}`} foot={`${groupVersions.length} in group`} />
          <Stat label="Budget Version" value={`v${site.budgetVersion}`} foot={`${site.budgetHistory.length} version(s)`} />
        </div>
      </div>
    </Card>
  );
}

function useComponentActions(site) {
  const { S, update, toast } = usePlr();
  const toggle = (id) => update((d) => (d.ui.collapsed[id] = !d.ui.collapsed[id]));
  const remove = (compId) => {
    const comp = site.components.find((c) => c.id === compId);
    if (!comp) return;
    const kids = childrenOf(site, compId);
    const hasFig = componentHasFigures(S, site.id, compId) || kids.some((k) => componentHasFigures(S, site.id, k.id));
    let msg = kids.length ? `Remove “${comp.name}” and its ${kids.length} child component(s)?` : `Remove “${comp.name}”?`;
    msg += hasFig
      ? "\n\n⚠️ This component has existing monthly figures. Historical data will be preserved (soft-remove), but the component will no longer appear in future configurations."
      : "\n\nHistorical monthly figures are preserved in prototype storage.";
    if (!window.confirm(msg)) return;
    update((d) => {
      const s = d.sites.find((x) => x.id === site.id);
      const mark = (id) => {
        const c = s.components.find((x) => x.id === id);
        c.removed = true;
        childrenOf(s, id).forEach((k) => mark(k.id));
      };
      mark(compId);
    });
    toast("Component removed. Historical figures preserved.", "warn");
  };
  const move = (compId, dir) => {
    const comp = site.components.find((c) => c.id === compId);
    const sibs = childrenOf(site, comp.parentId);
    const idx = sibs.findIndex((c) => c.id === compId);
    const swap = idx + dir;
    if (swap < 0 || swap >= sibs.length) return toast("Already at the edge.", "error");
    update((d) => {
      const s = d.sites.find((x) => x.id === site.id);
      const list = childrenOf(s, comp.parentId);
      list.forEach((c, i) => (c.order = i + 1));
      const a = list[idx];
      const b = list[swap];
      [a.order, b.order] = [b.order, a.order];
    });
  };
  return { toggle, remove, move };
}

function ComponentConfigCard({ site }) {
  const { S, openModal } = usePlr();
  const { toggle, remove, move } = useComponentActions(site);
  const rows = visibleTree(site, S.ui.collapsed);
  return (
    <Card
      title="Component Configuration"
      desc="Site-specific hierarchy. Components reusable across sites via library."
      actions={
        <>
          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<AddParentModal siteId={site.id} />)}>+ Add Parent</button>
          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<ReuseModal siteId={site.id} />)}>Reuse from Library</button>
        </>
      }
    >
      <div className="plr-card-body tight">
        {rows.length ? (
          rows.map(({ comp, depth }) => {
            const isParent = hasChildren(site, comp.id);
            const kids = childrenOf(site, comp.id);
            const collapsed = !!S.ui.collapsed[comp.id];
            return (
              <div key={comp.id} className={`plr-tree-row ${isParent ? "parent-row" : ""}`} style={{ paddingLeft: 16 + depth * 24 }}>
                {isParent ? (
                  <button type="button" className={`plr-chev ${collapsed ? "closed" : ""}`} onClick={() => toggle(comp.id)} aria-label="Toggle">▾</button>
                ) : (
                  <span className="plr-chev-spacer" />
                )}
                <span className={`plr-tree-name ${isParent ? "strong" : ""}`}>{comp.name}</span>
                {isParent && <span className="plr-count-badge">{kids.length} child{kids.length === 1 ? "" : "ren"}</span>}
                <span className="plr-tree-actions">
                  {(isParent || depth === 0) && (
                    <button type="button" className="plr-icon-btn" title="Add child" onClick={() => openModal(<AddChildModal siteId={site.id} parentId={comp.id} />)}>＋</button>
                  )}
                  <button type="button" className="plr-icon-btn" title="Rename" onClick={() => openModal(<RenameComponentModal siteId={site.id} compId={comp.id} />)}>✎</button>
                  <button type="button" className="plr-icon-btn" title="Move up" onClick={() => move(comp.id, -1)}>↑</button>
                  <button type="button" className="plr-icon-btn" title="Move down" onClick={() => move(comp.id, 1)}>↓</button>
                  <button type="button" className="plr-icon-btn" title="Remove" onClick={() => remove(comp.id)}>🗑</button>
                </span>
              </div>
            );
          })
        ) : (
          <Empty title="No components configured">Add a parent to start.</Empty>
        )}
      </div>
      <div className="plr-card-body" style={{ paddingTop: 12 }}>
        <InfoNote tone="warn" icon="⚠️" style={{ marginTop: 0 }}>
          Removing a component with existing figures soft-removes it from future configurations. <b>Historical monthly figures are preserved.</b> Renaming a shared library component does not alter other sites.
        </InfoNote>
      </div>
    </Card>
  );
}

function BudgetCard({ site }) {
  const { S, update, toast, openModal } = usePlr();
  const { toggle, remove } = useComponentActions(site);
  const directBudget = siteDirectBudget(site);
  const spreadBudget = siteSpreadBudget(site);
  const totalBudget = directBudget + spreadBudget;
  const estRev = num(site.estimatedRevenue);
  const estProfit = estRev - totalBudget;
  const estMargin = estRev > 0 ? (estProfit / estRev) * 100 : 0;
  const rows = visibleTree(site, S.ui.collapsed);

  const setComp = (compId, patch, msg) => {
    update((d) => Object.assign(d.sites.find((x) => x.id === site.id).components.find((c) => c.id === compId), patch));
    toast(msg);
  };

  return (
    <Card
      title="Contract & Estimate (Budget)"
      desc={`One estimate per contract · Version ${site.budgetVersion}`}
      actions={
        <>
          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<PublishBudgetModal siteId={site.id} />)}>Publish New Version</button>
          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<BudgetHistoryModal siteId={site.id} />)}>Version History</button>
        </>
      }
    >
      <div className="plr-card-body" style={{ background: "var(--surface-raised)", borderBottom: "1px solid var(--border)" }}>
        <div className="plr-stat-grid" style={{ marginBottom: 0 }}>
          <Stat label="Estimated Revenue (₹)" foot="Contract revenue expectation">
            <input
              key={`estrev-${estRev}`}
              className="plr-input"
              type="number"
              step="1000"
              min="0"
              style={{ marginTop: 6, fontWeight: 700, fontSize: 15 }}
              defaultValue={estRev}
              onBlur={(e) => {
                const v = Math.max(0, num(e.target.value));
                if (v === estRev) return;
                update((d) => (d.sites.find((x) => x.id === site.id).estimatedRevenue = v));
                toast("Estimated revenue updated.");
              }}
            />
          </Stat>
          <Stat label="Direct Expenses" value={inr(directBudget)} foot="From component estimates" />
          <Stat label="Spread Total" value={inr(spreadBudget)} foot="Amortized cost allocations" />
          <Stat label="Total Estimated Budget" value={inr(totalBudget)} foot="Direct + Spreads" />
          <Stat label="Estimated Profit" value={inrSigned(estProfit)} tone={estProfit < 0 ? "neg" : "pos"} foot="Revenue − Budget" />
          <Stat label="Estimated Margin" foot={`Target ${S.settings.margins.target}%`}>
            <div className="plr-stat-value md"><MarginChip margin={estMargin} /></div>
          </Stat>
        </div>
      </div>
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead>
            <tr><th>Component</th><th className="num" style={{ width: 180 }}>Est. Direct (₹)</th><th className="num" style={{ width: 160 }}>Linked Spreads (₹)</th><th style={{ width: 240 }}>Remarks</th><th className="num" style={{ width: 110 }}>Actions</th></tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map(({ comp, depth }) => {
                const isParent = hasChildren(site, comp.id);
                const spreadAmt = compSpreadTotal(site, comp);
                return (
                  <tr key={comp.id}>
                    <td>
                      <TreeLabel depth={depth} isParent={isParent} collapsed={!!S.ui.collapsed[comp.id]} onToggle={() => toggle(comp.id)}>
                        <span className={isParent ? "strong" : ""}>{comp.name}</span>
                        <span className={`plr-tag ${isParent ? "" : "child"}`}>{isParent ? "Parent" : "Child"}</span>
                      </TreeLabel>
                    </td>
                    <td className="num">
                      {isParent ? (
                        <>
                          <span className="strong">{inr(compEstimate(site, comp))}</span>
                          <span className="plr-tag">auto</span>
                        </>
                      ) : (
                        <input
                          key={`est-${comp.id}-${comp.estimate}`}
                          className="plr-cell-input"
                          type="number"
                          step="1000"
                          min="0"
                          defaultValue={num(comp.estimate)}
                          aria-label={`${comp.name} estimate`}
                          onBlur={(e) => {
                            const v = Math.max(0, num(e.target.value));
                            if (v !== num(comp.estimate)) setComp(comp.id, { estimate: v }, "Estimate updated.");
                          }}
                        />
                      )}
                    </td>
                    <td className="num">{spreadAmt > 0 ? <span className="strong">{inr(spreadAmt)}</span> : <span className="muted">—</span>}</td>
                    <td>
                      <input
                        key={`rm-${comp.id}-${comp.remarks}`}
                        className="plr-input"
                        style={{ padding: "5px 8px", fontSize: 12.5, minWidth: 160 }}
                        defaultValue={comp.remarks || ""}
                        placeholder="Remarks…"
                        aria-label={`${comp.name} remarks`}
                        onBlur={(e) => {
                          if (e.target.value !== (comp.remarks || "")) setComp(comp.id, { remarks: e.target.value }, "Remarks saved.");
                        }}
                      />
                    </td>
                    <td className="num">
                      <span className="plr-row-actions">
                        {isParent && (
                          <button type="button" className="plr-icon-btn" title="Add child" onClick={() => openModal(<AddChildModal siteId={site.id} parentId={comp.id} />)}>＋</button>
                        )}
                        <button type="button" className="plr-icon-btn" title="Remove" onClick={() => remove(comp.id)}>🗑</button>
                      </span>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr><td colSpan={5}><Empty title="No estimates yet" /></td></tr>
            )}
          </tbody>
          <tfoot>
            <tr><td>Total</td><td className="num">{inr(directBudget)}</td><td className="num">{inr(spreadBudget)}</td><td colSpan={2} /></tr>
          </tfoot>
        </table>
      </div>
      <div className="plr-card-body" style={{ paddingTop: 12 }}>
        <InfoNote icon="🔒" style={{ marginTop: 0 }}>
          <b>Parent estimates are auto-calculated</b> from children. Spreads linked to a child head contribute to that head's total recognized expense. Changes should be published as a new budget version.
        </InfoNote>
      </div>
    </Card>
  );
}

function SpreadsCard({ site }) {
  const { update, toast, openModal } = usePlr();
  const toggleSpread = (sp) => {
    update((d) => {
      const x = d.sites.find((s) => s.id === site.id).spreads.find((y) => y.id === sp.id);
      x.active = !x.active;
    });
    toast(`Spread ${sp.active ? "paused" : "activated"}.`);
  };
  const deleteSpread = (sp) => {
    if (!window.confirm("Delete this spread?")) return;
    update((d) => {
      const s = d.sites.find((x) => x.id === site.id);
      s.spreads = s.spreads.filter((y) => y.id !== sp.id);
    });
    toast("Spread deleted.", "warn");
  };
  const openAdd = () => {
    if (!activeComps(site).some((c) => c.parentId)) return toast("Add child components first.", "error");
    openModal(<SpreadModal siteId={site.id} />);
  };
  return (
    <Card
      title="Spreads / Cost Allocation"
      desc="Amortize a total expense across months. Each spread is linked to a child cost head."
      actions={<button type="button" className="plr-btn plr-btn-sm" onClick={openAdd}>+ Add Spread</button>}
    >
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead>
            <tr><th>Expense Head</th><th>Linked Head</th><th className="num">Total (₹)</th><th>Start Month</th><th className="num">Months</th><th className="num">Monthly (₹)</th><th>Status</th><th className="num">Actions</th></tr>
          </thead>
          <tbody>
            {site.spreads.length ? (
              site.spreads.map((sp) => {
                const comp = site.components.find((c) => c.id === sp.componentId);
                const linked = comp ? comp.name : "(unlinked)";
                return (
                  <tr key={sp.id}>
                    <td><span className="strong">{sp.expenseHead || linked}</span>{sp.notes && <div className="small muted">{sp.notes}</div>}</td>
                    <td><span className="plr-pill info">{linked}</span></td>
                    <td className="num">{inr(sp.totalAmount)}</td>
                    <td>{monthLabel(sp.startMonth)}</td>
                    <td className="num">{sp.months}</td>
                    <td className="num"><b>{inr(spreadMonthlyAmount(sp))}</b></td>
                    <td>{sp.active ? <span className="plr-pill ok">Active</span> : <span className="plr-pill muted">Paused</span>}</td>
                    <td className="num">
                      <span className="plr-row-actions">
                        <button type="button" className="plr-icon-btn" title={sp.active ? "Pause" : "Activate"} onClick={() => toggleSpread(sp)}>{sp.active ? "⏸" : "▶"}</button>
                        <button type="button" className="plr-icon-btn" title="Delete" onClick={() => deleteSpread(sp)}>🗑</button>
                      </span>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr><td colSpan={8}><Empty title="No spreads configured">Spreads are optional. Add one to amortize a bulk expense across months.</Empty></td></tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
