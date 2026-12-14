/**
 * Site Setup: one contract's site, contract, components, budget estimate and spreads.
 *
 * Every change is saved straight to the P&L database (ctx.perform → actions.js → finance.pnl_*):
 * site and contract edits, renewal, components (add, rename, reorder, retire, restore), the budget
 * draft (save, publish, discard) and spreads (add, edit, pause, resume, cancel). Estimates change
 * only by publishing a budget version. Controls are disabled in read-only mode and where the
 * user's P&L access does not allow the change (the database checks again either way).
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  activeComps, childrenOf, compEstimate, compSpreadTotal, getSite, getSiteGroupVersions,
  hasChildren, inr, inrSigned, monthLabel, siteBudget, siteDirectBudget, siteSpreadBudget, spreadMonthlyAmount, visibleTree,
} from "../calc";
import { ADMIN_ONLY_TITLE, Card, Empty, InfoNote, MarginChip, NO_EDIT_TITLE, PageHead, RO_TITLE, SiteStatusPill, Stat, TreeLabel, usePlr, useReadOnly } from "../ui";
import {
  AddComponentModal, BudgetHistoryModal, ContractModal, RenameComponentModal, RenewModal, SiteModal, SpreadModal, SpreadStatusModal,
} from "../modals";
import { SiteFilters, matchesSiteFilter } from "./AllSitesView";
import { moneyError } from "../validation";
import { budgetFormOf, budgetFormSaved, nextMonth } from "../forms";

/** Why a write control is off, or null when it may be used. */
export function useWriteBlock(rec, { adminOnly = false } = {}) {
  const { S } = usePlr();
  const ro = useReadOnly();
  if (ro) return RO_TITLE;
  if (adminOnly && !S.user.isAdmin) return ADMIN_ONLY_TITLE;
  if (rec && !rec.canEdit) return NO_EDIT_TITLE;
  return null;
}

/** Props for a write button: disabled with the reason as tooltip when blocked. */
export const blockProps = (block, title) => ({ disabled: !!block, "data-ro": block ? "" : undefined, title: block || title });

export default function SiteSetupView() {
  const { S } = usePlr();
  const sel = S.ui.siteSetup.selectedSiteId;
  const site = sel ? getSite(S, sel) : null;
  return site ? <SiteDetail site={site} /> : <SiteList />;
}

function SiteList() {
  const { S, goView, openModal, openSetup } = usePlr();
  const ro = useReadOnly();
  const createBlock = ro ? RO_TITLE : S.user.canCreateSites ? null : "Only P&L administrators and users with all-sites edit access can add sites.";
  const list = S.sites.filter((s) => matchesSiteFilter(S, s));
  const noContract = S.live?.sitesWithoutContract || [];
  return (
    <>
      <PageHead title="Site Setup" sub="Components, budget estimate, spreads and contract versions of each site.">
        <button type="button" className="plr-btn" onClick={() => goView("all-sites")}>All Sites →</button>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => openModal(<SiteModal />)} {...blockProps(createBlock)}>+ Add New Site</button>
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
                    <td className="small">{site.contractNo}{site.budgetDraft && <span className="plr-pill warn" style={{ marginLeft: 6 }}>Draft budget</span>}</td>
                    <td><SiteStatusPill status={site.status} /></td>
                    <td className="num">{inr(siteBudget(site))}</td>
                    <td className="num">{activeComps(site).length}</td>
                    <td className="num">{site.spreads.length}</td>
                    <td className="num"><button type="button" className="plr-btn plr-btn-sm" onClick={() => openSetup(site.id)}>Open</button></td>
                  </tr>
                ))
              ) : (
                <tr><td colSpan={8}><Empty title={S.sites.length ? "No sites match the filters" : "No contracts yet"}>{S.sites.length ? "Clear the search or status filter." : "Add a site with its first contract to start."}</Empty></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      {noContract.length > 0 && (
        <Card title="Sites without a contract" desc="Add a contract to set up components, estimates and monthly figures.">
          <div className="plr-table-wrap">
            <table className="plr-table">
              <thead><tr><th>Site</th><th>Code</th><th className="num">Actions</th></tr></thead>
              <tbody>
                {noContract.map((s) => (
                  <tr key={s.id}>
                    <td className="strong">{s.name}</td>
                    <td className="small">{s.code}</td>
                    <td className="num">
                      <button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<ContractModal siteId={s.id} siteName={s.name} />)}
                        {...blockProps(ro ? RO_TITLE : s.canEdit ? null : NO_EDIT_TITLE)}>Add contract</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}

function SiteDetail({ site }) {
  const { S, update, openModal, openWorkspace, gotoEnter, guardLeave } = usePlr();
  const block = useWriteBlock(site);
  const versions = getSiteGroupVersions(S, site.siteGroup || site.id);
  const latest = versions.reduce((a, b) => (b.version > a.version ? b : a), site);
  const siteRow = S.live?.siteRows?.find((r) => r.id === site.siteId);
  return (
    <>
      <button type="button" className="plr-link-back" onClick={() => guardLeave(() => update((d) => (d.ui.siteSetup.selectedSiteId = null)))}>
        ← All sites
      </button>
      <PageHead
        title={<>{site.name} <SiteStatusPill status={site.status} />{site.active === false && <span className="plr-pill muted">Inactive</span>}</>}
        sub={<>{site.client} · {site.siteType} · {site.code} v{site.version}{versions.length > 1 ? ` (${versions.length} contracts)` : ""} · {site.location} · Contract {site.contractNo}, {monthLabel(site.startMonth)} → {monthLabel(site.endMonth)}</>}
      >
        <button type="button" className="plr-btn" onClick={() => openModal(<SiteModal site={siteRow} />)} {...blockProps(block || (siteRow ? null : "Site not loaded"))}>Edit site</button>
        <button type="button" className="plr-btn" onClick={() => openModal(<ContractModal rec={site} />)} {...blockProps(block)}>Edit contract</button>
        <button type="button" className="plr-btn" onClick={() => openModal(<RenewModal rec={site} />)}
          {...blockProps(block || (latest.id !== site.id ? `Renew the latest contract (${latest.contractNo}).` : null))}>Renew contract</button>
        <button type="button" className="plr-btn" onClick={() => openWorkspace(site.id)}>Workspace</button>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => gotoEnter(site.id)}>Monthly Figures</button>
      </PageHead>
      <ContractCard site={site} />
      <BudgetEditor key={`${site.id}:${site.budgetDraft?.rowVersion ?? "none"}:${site.budgetVersion}`} site={site} />
      <ComponentsTable site={site} />
      <SpreadsCard site={site} />
    </>
  );
}

/** Contract & budget summary (estimates of the published versions). */
function ContractCard({ site }) {
  const { S, openModal } = usePlr();
  const directBudget = siteDirectBudget(site);
  const spreadBudget = siteSpreadBudget(site);
  const totalBudget = directBudget + spreadBudget;
  const estRev = Number(site.estimatedRevenue) || 0;
  const estProfit = estRev - totalBudget;
  const estMargin = estRev > 0 ? (estProfit / estRev) * 100 : 0;
  return (
    <Card
      title="Contract & budget"
      desc={site.budgetVersion ? `Budget version v${site.budgetVersion} in force · ${site.budgetHistory.length} version(s)` : `No budget version published · ${site.budgetHistory.length} version(s)`}
      actions={<button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<BudgetHistoryModal siteId={site.id} />)}>Version history</button>}
    >
      <div className="plr-stat-grid" style={{ border: 0, borderRadius: 0, borderTop: 0 }}>
        <Stat label="Contract Value" value={inr(site.contractValue)} foot={`${monthLabel(site.startMonth)} → ${monthLabel(site.endMonth)}`} />
        <Stat label="Estimated Revenue" value={inr(estRev)} foot="Sum of the monthly revenue estimates" />
        <Stat label="Budget" value={inr(totalBudget)} foot={`Direct ${inr(directBudget)} · Spreads ${inr(spreadBudget)}`} />
        <Stat label="Estimated Profit" value={inrSigned(estProfit)} tone={estProfit < 0 ? "neg" : ""} foot={<>Margin <MarginChip margin={estMargin} /> · target {S.settings.margins.target}%</>} />
      </div>
    </Card>
  );
}

/**
 * Budget estimate editor. A new version starts from the version in force; Save keeps it as a
 * draft (one per contract, shared by its editors), Publish makes it the estimate from its
 * effective month, Discard deletes the draft. Amounts are per month.
 */
function BudgetEditor({ site }) {
  const { S, perform, confirm, update, unsaved } = usePlr();
  const block = useWriteBlock(site);
  const draft = site.budgetDraft;
  // Entries kept from before (session expiry, Back button, reload): shown again, never saved automatically.
  const [kept] = useState(() => (block ? null : unsaved?.loadBudget(site.id) || null));
  const [open, setOpen] = useState((!!draft || !!kept) && !block);
  const [form, setForm] = useState(() => kept?.form || budgetFormOf(site));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null);
  const [dirty, setDirtyState] = useState(!!kept);
  const setDirty = (v) => {
    setDirtyState(v);
    if (S.ui.dirty !== v) update((d) => (d.ui.dirty = v));
  };
  useEffect(() => () => { if (dirty) update((d) => (d.ui.dirty = false)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (kept) update((d) => (d.ui.dirty = true)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!unsaved) return;
    if (dirty) unsaved.saveBudget(site.id, form);
    else unsaved.clearBudget(site.id);
  }, [unsaved, dirty, form, site.id]);
  const keptIsStale = !!kept && dirty && ((draft?.id || null) !== kept.form.baseDraftId || (draft?.rowVersion || 0) !== kept.form.baseVersion);
  // Without unsaved changes the editor follows the latest draft; with them it keeps the version it
  // was opened at, so saving over someone else's newer draft is a conflict (forms.budgetFormOf).
  const latestDraftId = draft?.id || null;
  const latestVersion = draft?.rowVersion || 0;
  useEffect(() => {
    if (!dirty && (latestDraftId !== form.baseDraftId || latestVersion !== form.baseVersion)) setForm(budgetFormOf(site));
  }, [dirty, latestDraftId, latestVersion, form.baseDraftId, form.baseVersion, site]);

  const parents = childrenOf(site, null);
  const setExp = (id, patch) => {
    setForm((f) => ({ ...f, expenses: { ...f.expenses, [id]: { ...f.expenses[id], ...patch } } }));
    if (errors[`expenses.${id}`]) setErrors((e) => ({ ...e, [`expenses.${id}`]: null }));
    setDirty(true);
  };
  const setRev = (k, v) => {
    setForm((f) => ({ ...f, revenue: { ...f.revenue, [k]: v } }));
    if (errors[`revenue.${k}`]) setErrors((e) => ({ ...e, [`revenue.${k}`]: null }));
    setDirty(true);
  };
  const totals = useMemo(() => {
    const n = (v) => (moneyError(v) ? 0 : Number(v || 0));
    const expense = Object.values(form.expenses).reduce((s, l) => s + n(l.amount), 0);
    const revenue = n(form.revenue.sale) + n(form.revenue.reimbursement) - n(form.revenue.credit_note);
    return { expense, revenue, profit: revenue - expense, margin: revenue > 0 ? ((revenue - expense) / revenue) * 100 : 0 };
  }, [form]);

  const onError = (res) => {
    const listed = res.error?.detail?.errors;
    if (listed) setErrors(listed);
    else if (res.error?.field) setErrors({ [res.error.field]: res.error.message });
  };
  const save = async () => {
    setBusy("save");
    const res = await perform((a) => a.saveBudgetDraft(site, form), {
      success: "Budget draft saved.", key: `budget:${site.id}`, onDiscard: () => setDirty(false),
    });
    setBusy(null);
    if (res.ok) { setForm((f) => budgetFormSaved(f, res.result.version)); setDirty(false); } else onError(res);
  };
  const publish = async () => {
    if (!(await confirm(`From ${monthLabel(form.effectiveFrom)}, monthly estimates become ${inr(totals.expense)} expenses and ${inr(totals.revenue)} revenue. Earlier months keep their estimates.`,
      { title: "Publish this budget version?", confirmText: "Publish" }))) return;
    setBusy("publish");
    const res = await perform(async (a) => {
      // Save first when there are unsaved changes (or no draft yet), then publish exactly the draft
      // this form shows — a draft changed by someone else since it was opened is a conflict.
      let ref = form;
      if (dirty || !form.baseDraftId) ref = budgetFormSaved(form, (await a.saveBudgetDraft(site, form)).version);
      return a.publishBudgetDraft(site, ref);
    }, { success: "Budget version published.", key: `budget:${site.id}`, onDiscard: () => setDirty(false) });
    setBusy(null);
    if (res.ok) setDirty(false); else onError(res);
  };
  const discard = async () => {
    if (!draft) { setForm(budgetFormOf(site)); setDirty(false); setOpen(false); return; }
    if (!(await confirm("The draft budget is deleted for everyone. Published versions are not affected.", { title: "Discard the draft?", confirmText: "Discard", danger: true }))) return;
    setBusy("discard");
    const res = await perform((a) => a.discardBudgetDraft(site, form.baseDraftId ? form : null), {
      success: "Draft discarded.", key: `budget:${site.id}`, onDiscard: () => setDirty(false),
    });
    setBusy(null);
    if (res.ok) setDirty(false);
  };

  if (!open) {
    return (
      <Card title="Budget estimate" desc={draft ? `Draft v${draft.versionNo} from ${monthLabel(draft.effectiveFrom)} is waiting to be published.` : site.published ? `In force: v${site.published.versionNo} from ${monthLabel(site.published.effectiveFrom)}. Start a new version to change estimates.` : "No estimate published yet."}
        actions={<button type="button" className="plr-btn plr-btn-sm plr-btn-primary" onClick={() => setOpen(true)} {...blockProps(block)}>{draft ? "Open draft" : "New budget version"}</button>} />
    );
  }

  const field = (k) => errors[k] && <div className="plr-field-error" role="alert">{errors[k]}</div>;
  const amountInput = (value, onChange, label, errKey) => (
    <input className={`plr-cell-input ${errors[errKey] ? "invalid" : ""}`} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)}
      aria-label={label} aria-invalid={!!errors[errKey]} disabled={!!block || !!busy} placeholder="0" />
  );
  return (
    <Card
      className="plr-budget-draft"
      title={<>{dirty && <span className="plr-dirty-dot" aria-label="Unsaved changes" />}Budget estimate · {draft ? `draft v${draft.versionNo}` : "new version"}</>}
      desc="Amounts per month. Lines left at 0 with no remark are not kept. Publishing applies them from the effective month on; earlier and closed months keep their estimates."
      actions={
        <>
          <button type="button" className="plr-btn plr-btn-sm" onClick={discard} disabled={!!busy || !!block}>{draft ? (busy === "discard" ? "Discarding…" : "Discard draft") : "Cancel"}</button>
          <button type="button" className="plr-btn plr-btn-sm" onClick={save} disabled={!!busy || !!block || (!dirty && !!draft)}>{busy === "save" ? "Saving…" : "Save draft"}</button>
          <button type="button" className="plr-btn plr-btn-sm plr-btn-primary" onClick={publish} disabled={!!busy || !!block}>{busy === "publish" ? "Publishing…" : "Publish"}</button>
        </>
      }
    >
      <div className="plr-card-body">
        {kept && dirty && (
          <InfoNote tone={keptIsStale ? "warn" : "info"}>
            These are your unsaved estimates from earlier — review them, then save.
            {keptIsStale ? " The draft has changed since: saving will report the conflict so nothing of the other change is lost." : ""}
          </InfoNote>
        )}
        <div className="plr-form-grid">
          <div className="plr-field">
            <label htmlFor={`eff-${site.id}`}>Effective from</label>
            <input id={`eff-${site.id}`} type="month" className={`plr-input ${errors.effective_from_month ? "invalid" : ""}`} value={form.effectiveFrom}
              min={site.published ? (site.lastClosedMonth ? nextMonth(site.lastClosedMonth) : site.startMonth) : site.startMonth} max={site.endMonth}
              disabled={!site.published || !!busy} onChange={(e) => { setForm((f) => ({ ...f, effectiveFrom: e.target.value })); setErrors((x) => ({ ...x, effective_from_month: null })); setDirty(true); }} />
            {field("effective_from_month") || <div className="hint">{site.published ? `After the last closed month${site.lastClosedMonth ? ` (${monthLabel(site.lastClosedMonth)})` : ""}.` : "The first version starts in the contract's first month."}</div>}
          </div>
          <div className="plr-field">
            <label htmlFor={`notes-${site.id}`}>Notes</label>
            <input id={`notes-${site.id}`} className="plr-input" value={form.notes} maxLength={2000} disabled={!!busy}
              onChange={(e) => { setForm((f) => ({ ...f, notes: e.target.value })); setDirty(true); }} placeholder="Why the estimate changes" />
          </div>
        </div>
      </div>
      <div className="plr-table-wrap" style={{ maxHeight: "none" }}>
        <table className="plr-table plr-budget-grid">
          <thead><tr><th>Line</th><th className="num" style={{ width: 170 }}>Per month (₹)</th><th>Remarks</th></tr></thead>
          <tbody>
            <tr className="plr-parent-row"><td colSpan={3} className="strong">Revenue</td></tr>
            {[["sale", "Sale"], ["reimbursement", "Reimbursements"], ["credit_note", "Credit note (deducted)"]].map(([k, l]) => (
              <tr key={k}>
                <td style={{ paddingLeft: 24 }}>{l}</td>
                <td className="num">{amountInput(form.revenue[k], (v) => setRev(k, v), `Estimated ${l}`, `revenue.${k}`)}{field(`revenue.${k}`)}</td>
                <td />
              </tr>
            ))}
            {parents.map((p) => (
              <React.Fragment key={p.id}>
                <tr className="plr-parent-row"><td colSpan={3} className="strong">{p.name}{p.retired && <span className="plr-pill muted" style={{ marginLeft: 6 }}>Retired</span>}</td></tr>
                {childrenOf(site, p.id).map((c) => (
                  <tr key={c.id}>
                    <td style={{ paddingLeft: 24 }}>{c.name}{c.retired && <span className="plr-pill muted" style={{ marginLeft: 6 }}>Retired</span>}</td>
                    <td className="num">{amountInput(form.expenses[c.id]?.amount ?? "", (v) => setExp(c.id, { amount: v }), `${c.name} per month`, `expenses.${c.id}`)}{field(`expenses.${c.id}`)}</td>
                    <td><input className="plr-input plr-input-quiet" value={form.expenses[c.id]?.remarks ?? ""} maxLength={500} placeholder="Remark" aria-label={`${c.name} remark`}
                      disabled={!!busy} onChange={(e) => setExp(c.id, { remarks: e.target.value })} /></td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
          <tfoot>
            <tr><td>Expenses / month</td><td className="num">{inr(totals.expense)}</td><td /></tr>
            <tr><td>Revenue / month</td><td className="num">{inr(totals.revenue)}</td><td className="small">Profit {inrSigned(totals.profit)} · <MarginChip margin={totals.margin} /></td></tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

/**
 * Components & estimates: one hierarchy table. Drag a row by its handle (or focus it and press
 * Alt + ↑ / ↓) to reorder it within its parent; the new order is saved at once. Estimates show the
 * published versions over the contract; change them in the budget estimate above.
 */
function ComponentsTable({ site }) {
  const { S, update, openModal, perform, confirm } = usePlr();
  const block = useWriteBlock(site);
  const renameBlock = useWriteBlock(null, { adminOnly: true });
  const rows = visibleTree(site, S.ui.collapsed);
  const [dragId, setDragId] = useState(null);
  const [drop, setDrop] = useState(null); // { id, after }
  const [liveMsg, setLiveMsg] = useState("");
  const bodyRef = useRef(null);
  const refocusRef = useRef(null);
  useEffect(() => {
    const id = refocusRef.current;
    if (!id || !bodyRef.current) return;
    const el = bodyRef.current.querySelector(`[data-comp-id="${id}"]`);
    if (el) { el.focus(); refocusRef.current = null; }
  });
  const toggle = (id) => update((d) => (d.ui.collapsed[id] = !d.ui.collapsed[id]));

  /** Save a new order for compId's sibling group. Hidden (retired) siblings keep their place at the end. */
  const reorder = (compId, targetId, after) => {
    const comp = site.components.find((c) => c.id === compId);
    const target = site.components.find((c) => c.id === targetId);
    if (block || !comp || !target || compId === targetId || (comp.parentId || null) !== (target.parentId || null)) return false;
    const list = childrenOf(site, comp.parentId).filter((c) => c.id !== compId);
    list.splice(list.findIndex((c) => c.id === targetId) + (after ? 1 : 0), 0, comp);
    const hidden = site.components.filter((c) => c.removed && (c.parentId || null) === (comp.parentId || null)).sort((a, b) => a.order - b.order);
    const ids = [...list, ...hidden].map((c) => c.id);
    perform((a) => a.reorderComponents(site, ids), { key: `order:${site.id}` });
    return true;
  };
  const retire = async (comp) => {
    const kids = childrenOf(site, comp.id);
    if (!(await confirm(`${kids.length ? `Its ${kids.length} item(s) are retired too. ` : ""}Saved figures and published estimates are kept; it can be restored from Components.`,
      { title: `Retire “${comp.name}”?`, confirmText: "Retire", danger: true }))) return;
    perform((a) => a.retireComponent(site, comp.id), { success: "Component retired.", key: `comp:${comp.id}` });
  };
  const restore = (comp) => perform((a) => a.restoreComponent(site, comp.id), { success: "Component restored.", key: `comp:${comp.id}` });

  const dragged = dragId ? site.components.find((c) => c.id === dragId) : null;
  const sameParent = (comp) => dragged && (comp.parentId || null) === (dragged.parentId || null);
  const endDrag = () => { setDragId(null); setDrop(null); };
  const onDragOver = (e, comp) => {
    if (!dragged) return;
    if (!sameParent(comp) || comp.id === dragId) { if (drop) setDrop(null); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    if (!drop || drop.id !== comp.id || drop.after !== after) setDrop({ id: comp.id, after });
  };
  const onDrop = (e, comp) => {
    e.preventDefault();
    if (dragged && drop && drop.id === comp.id && reorder(dragId, comp.id, drop.after)) {
      setLiveMsg(`${dragged.name} moved ${drop.after ? "after" : "before"} ${comp.name}`);
    }
    endDrag();
  };
  const onKeyDown = (e, comp) => {
    if (block || e.target !== e.currentTarget || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const sibs = childrenOf(site, comp.parentId);
    const idx = sibs.findIndex((c) => c.id === comp.id);
    const up = e.key === "ArrowUp";
    const target = sibs[idx + (up ? -1 : 1)];
    if (!target) return;
    refocusRef.current = comp.id;
    reorder(comp.id, target.id, !up);
    setLiveMsg(`${comp.name} moved to position ${idx + (up ? 0 : 2)} of ${sibs.length}`);
  };

  return (
    <Card
      title="Components & estimates"
      desc={block ? "Estimates are contract totals of the published budget versions. Parent amounts are the total of their children." : "Drag ⠿ to reorder within a parent (or focus a row and press Alt + ↑ / ↓). Estimates come from the published budget versions."}
      actions={<button type="button" className="plr-btn plr-btn-sm plr-btn-primary" onClick={() => openModal(<AddComponentModal rec={site} />)} {...blockProps(block)}>+ Add parent</button>}
    >
      <div className="plr-sr-only" aria-live="polite">{liveMsg}</div>
      <div className="plr-table-wrap" style={{ maxHeight: "none" }}>
        <table className="plr-table plr-comp-table">
          <thead>
            <tr>
              <th style={{ width: 28 }} aria-label="Order" />
              <th>Component</th>
              <th className="num" style={{ width: 160 }}>Estimate (₹)</th>
              <th className="num" style={{ width: 130 }}>Spreads (₹)</th>
              <th style={{ width: 220 }}>Remarks</th>
              <th className="num" style={{ width: 110 }} />
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {rows.length ? (
              rows.map(({ comp, depth }) => {
                const isParent = hasChildren(site, comp.id);
                const kids = childrenOf(site, comp.id);
                const collapsed = !!S.ui.collapsed[comp.id];
                const sibs = childrenOf(site, comp.parentId);
                const pos = sibs.findIndex((c) => c.id === comp.id) + 1;
                const spreadAmt = compSpreadTotal(site, comp);
                const cls = [
                  depth === 0 ? "plr-parent-row" : "",
                  dragId === comp.id ? "dragging" : "",
                  drop?.id === comp.id ? (drop.after ? "drop-after" : "drop-before") : "",
                  dragged && !sameParent(comp) ? "drop-blocked" : "",
                ].join(" ");
                return (
                  <tr
                    key={comp.id}
                    data-comp-id={comp.id}
                    className={cls}
                    tabIndex={0}
                    aria-label={block ? comp.name : `${comp.name}, position ${pos} of ${sibs.length}. Alt plus arrow keys to reorder.`}
                    onDragOver={(e) => onDragOver(e, comp)}
                    onDrop={(e) => onDrop(e, comp)}
                    onKeyDown={(e) => onKeyDown(e, comp)}
                  >
                    <td
                      className="plr-drag-cell"
                      draggable={!block}
                      title={block || "Drag to reorder"}
                      onDragStart={(e) => {
                        setDragId(comp.id);
                        try {
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", comp.id);
                          const row = e.currentTarget.parentElement;
                          e.dataTransfer.setDragImage(row, 20, row.offsetHeight / 2);
                        } catch { /* ignore */ }
                      }}
                      onDragEnd={endDrag}
                    >
                      <span className="plr-drag-handle" aria-hidden>⠿</span>
                    </td>
                    <td>
                      <TreeLabel depth={depth} isParent={isParent} collapsed={collapsed} onToggle={() => toggle(comp.id)}>
                        <span className={isParent ? "strong" : ""}>{comp.name}</span>
                        {isParent && <span className="plr-sub-inline">{kids.length} item{kids.length === 1 ? "" : "s"}</span>}
                        {comp.retired && <span className="plr-pill muted" style={{ marginLeft: 6 }}>Retired</span>}
                      </TreeLabel>
                    </td>
                    <td className="num"><span className={isParent ? "strong" : ""}>{inr(compEstimate(site, comp))}</span></td>
                    <td className="num">{spreadAmt > 0 ? inr(spreadAmt) : <span className="muted">—</span>}</td>
                    <td><span className="small muted">{comp.remarks || "—"}</span></td>
                    <td className="num">
                      <span className="plr-row-actions">
                        {depth === 0 && !comp.retired && (
                          <button type="button" className="plr-icon-btn" aria-label={`Add item under ${comp.name}`} onClick={() => openModal(<AddComponentModal rec={site} parentId={comp.id} />)} {...blockProps(block, "Add item")}>＋</button>
                        )}
                        <button type="button" className="plr-icon-btn" aria-label={`Rename ${comp.name}`} onClick={() => openModal(<RenameComponentModal comp={comp} />)} {...blockProps(renameBlock, "Rename (shared library name)")}>✎</button>
                        {comp.retired ? (
                          <button type="button" className="plr-btn-link" aria-label={`Restore ${comp.name}`} onClick={() => restore(comp)} {...blockProps(block, "Restore")}>Restore</button>
                        ) : (
                          <button type="button" className="plr-icon-btn danger" aria-label={`Retire ${comp.name}`} onClick={() => retire(comp)} {...blockProps(block, "Retire")}>✕</button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr><td colSpan={6}><Empty title="No components yet">{block ? "This contract has no components." : "Use “+ Add parent” to start, then add items under it."}</Empty></td></tr>
            )}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr><td /><td>Total</td><td className="num">{inr(siteDirectBudget(site))}</td><td className="num">{inr(siteSpreadBudget(site))}</td><td colSpan={2} /></tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="plr-card-body" style={{ paddingTop: 0 }}>
        <InfoNote>Retiring a component keeps its saved figures and estimates. Renaming changes the shared library name, used by every site. Estimates change only when a new budget version is published.</InfoNote>
      </div>
    </Card>
  );
}

function SpreadsCard({ site }) {
  const { openModal, perform, toast } = usePlr();
  const block = useWriteBlock(site);
  const resume = (sp) => perform((a) => a.setSpreadStatus(sp, "active", null), { success: "Spread resumed.", key: `spread:${sp.id}` });
  const openAdd = () => {
    if (!activeComps(site).some((c) => c.parentId && !c.retired)) return toast("Add items under a parent first.", "error");
    return openModal(<SpreadModal rec={site} />);
  };
  return (
    <Card
      title="Spreads (amortized costs)"
      desc="Spread one large expense over several months. Each spread is charged to an item."
      actions={<button type="button" className="plr-btn plr-btn-sm" onClick={openAdd} {...blockProps(block)}>+ Add spread</button>}
    >
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead>
            <tr><th>Expense</th><th>Charged to</th><th className="num">Total (₹)</th><th>Start</th><th className="num">Months</th><th className="num">Per month (₹)</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {site.spreads.length ? (
              site.spreads.map((sp) => {
                const comp = site.components.find((c) => c.id === sp.componentId);
                const linked = comp ? comp.name : "(unlinked)";
                const cancelled = sp.status === "cancelled";
                return (
                  <tr key={sp.id}>
                    <td><span className="strong">{sp.expenseHead || linked}</span>{sp.notes && <div className="small muted">{sp.notes}</div>}</td>
                    <td>{linked}</td>
                    <td className="num">{inr(sp.totalAmount)}</td>
                    <td>{monthLabel(sp.startMonth)}</td>
                    <td className="num">{sp.months}</td>
                    <td className="num">{inr(spreadMonthlyAmount(sp))}</td>
                    <td>{sp.active ? "Active" : <span className="muted">{cancelled ? "Cancelled" : "Paused"}{sp.stoppedFromMonth ? ` from ${monthLabel(sp.stoppedFromMonth)}` : ""}</span>}</td>
                    <td className="num">
                      {!cancelled && (
                        <span className="plr-row-actions">
                          <button type="button" className="plr-btn-link" onClick={() => openModal(<SpreadModal rec={site} spread={sp} />)} {...blockProps(block, "Edit")}>Edit</button>
                          {sp.active
                            ? <button type="button" className="plr-btn-link" onClick={() => openModal(<SpreadStatusModal spread={sp} status="paused" />)} {...blockProps(block, "Pause")}>Pause</button>
                            : <button type="button" className="plr-btn-link" onClick={() => resume(sp)} {...blockProps(block, "Resume")}>Resume</button>}
                          <button type="button" className="plr-icon-btn danger" aria-label={`Cancel ${sp.expenseHead}`} onClick={() => openModal(<SpreadStatusModal spread={sp} status="cancelled" />)} {...blockProps(block, "Cancel spread")}>✕</button>
                        </span>
                      )}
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
