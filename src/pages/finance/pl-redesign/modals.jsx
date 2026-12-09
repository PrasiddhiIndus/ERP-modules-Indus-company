/**
 * Modal forms for the P&L Redesign prototype. Every confirm action only changes
 * the prototype's local mock state.
 */
import React, { useState } from "react";
import { SITE_STATUSES, SITE_TYPES, uid } from "./mockData";
import { activeComps, childrenOf, ensureFig, getSite, inr, monthLabel, num, siteBudget, siteDirectBudget, siteSpreadBudget } from "./calc";
import { InfoNote, Modal, ModalFooter, usePlr } from "./ui";

function Field({ label, hint, children }) {
  return (
    <div className="plr-field">
      <label>{label}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

const useForm = (init) => {
  const [f, setF] = useState(init);
  const bind = (k) => ({ value: f[k] ?? "", onChange: (e) => setF((p) => ({ ...p, [k]: e.target.value })) });
  return [f, bind, setF];
};

/* ───────── component helpers (validated against current state) ───────── */
export function validateNewComponent(S, siteId, parentId, name) {
  const site = getSite(S, siteId);
  const n = (name || "").trim();
  if (!site) return "Site not found.";
  if (!n) return "Component name is required.";
  const dupe = activeComps(site).some((c) => (c.parentId || null) === (parentId || null) && c.name.toLowerCase() === n.toLowerCase());
  if (dupe) return "Component with this name already exists at this level.";
  return null;
}

export function addComponentDraft(d, siteId, parentId, name, extra = {}) {
  const site = d.sites.find((s) => s.id === siteId);
  const n = name.trim();
  const comp = { id: uid("c"), name: n, parentId: parentId || null, order: childrenOf(site, parentId || null).length + 1, estimate: 0, remarks: "", ...extra };
  let lib = d.library.find((l) => l.name.toLowerCase() === n.toLowerCase());
  if (!lib) {
    lib = { id: uid("lib"), name: n };
    d.library.push(lib);
  }
  comp.libId = lib.id;
  site.components.push(comp);
}

/* ───────── site add / edit ───────── */
export function SiteModal({ site }) {
  const { update, toast, closeModal } = usePlr();
  const s = site || {};
  const [f, bind] = useForm({
    name: s.name || "",
    code: s.code || "",
    client: s.client || "",
    siteType: s.siteType || "Fire Safety",
    contractNo: s.contractNo || "",
    contractStart: s.contractStart || "",
    contractEnd: s.contractEnd || "",
    location: s.location || "",
    contractValue: String(num(s.contractValue)),
    estimatedRevenue: String(num(s.estimatedRevenue || num(s.contractValue) * 0.95)),
    status: s.status || "Active",
  });

  const confirm = () => {
    const name = f.name.trim();
    if (!name) return toast("Site name is required.", "error");
    if (f.contractStart && f.contractEnd && f.contractEnd < f.contractStart) return toast("Contract end must be after the start.", "error");
    if (site) {
      update((d) => {
        const x = d.sites.find((y) => y.id === site.id);
        Object.assign(x, {
          name,
          code: f.code.trim(),
          client: f.client.trim(),
          siteType: f.siteType,
          contractNo: f.contractNo.trim(),
          contractStart: f.contractStart,
          contractEnd: f.contractEnd,
          contractDate: f.contractStart,
          location: f.location.trim(),
          contractValue: num(f.contractValue),
          estimatedRevenue: num(f.estimatedRevenue),
          status: f.status,
        });
      });
      toast("Site updated.");
    } else {
      const today = new Date().toISOString().slice(0, 10);
      const newSite = {
        id: uid("site"),
        name,
        code: f.code.trim() || "NEW-SITE",
        siteGroup: uid("group"),
        version: 1,
        siteType: f.siteType,
        client: f.client.trim(),
        contractNo: f.contractNo.trim() || "CTR-0000-000",
        contractDate: f.contractStart || today,
        contractStart: f.contractStart || today,
        contractEnd: f.contractEnd || "2026-03-31",
        location: f.location.trim(),
        contractValue: num(f.contractValue),
        estimatedRevenue: num(f.estimatedRevenue) || num(f.contractValue) * 0.95,
        status: f.status,
        active: true,
        budgetVersion: 1,
        budgetHistory: [],
        spreads: [],
        components: [],
      };
      update((d) => {
        d.sites.push(newSite);
        d.figures[newSite.id] = {};
        if (!d.ui.enterFigures.siteId) d.ui.enterFigures.siteId = newSite.id;
      });
      toast(`Site “${name}” created (mock data).`);
    }
    closeModal();
  };

  return (
    <Modal
      title={site ? "Edit Site" : "Add New Site"}
      size="wide"
      onClose={closeModal}
      footer={<ModalFooter onClose={closeModal} onConfirm={confirm} confirmText={site ? "Save Changes" : "Create Site"} />}
    >
      <div className="plr-form-grid">
        <Field label="Site Name"><input className="plr-input" {...bind("name")} /></Field>
        <Field label="Site Code"><input className="plr-input" {...bind("code")} /></Field>
        <Field label="Client"><input className="plr-input" {...bind("client")} /></Field>
        <Field label="Site Type">
          <select className="plr-input" {...bind("siteType")}>{SITE_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        </Field>
        <Field label="Contract No."><input className="plr-input" {...bind("contractNo")} /></Field>
        <Field label="Location"><input className="plr-input" {...bind("location")} /></Field>
        <Field label="Contract Start"><input className="plr-input" type="date" {...bind("contractStart")} /></Field>
        <Field label="Contract End"><input className="plr-input" type="date" {...bind("contractEnd")} /></Field>
        <Field label="Contract Value (₹)"><input className="plr-input" type="number" step="1000" {...bind("contractValue")} /></Field>
        <Field label="Estimated Revenue (₹)"><input className="plr-input" type="number" step="1000" {...bind("estimatedRevenue")} /></Field>
        <Field label="Status">
          <select className="plr-input" {...bind("status")}>{SITE_STATUSES.map((t) => <option key={t}>{t}</option>)}</select>
        </Field>
      </div>
    </Modal>
  );
}

/* ───────── renew contract (new site version) ───────── */
export function RenewModal({ siteId }) {
  const { S, update, toast, closeModal } = usePlr();
  const site = getSite(S, siteId);
  const [f, bind] = useForm({
    contractNo: "",
    start: site?.contractEnd || "",
    end: "2027-03-31",
    value: String(num(site?.contractValue)),
    estRev: String(num(site?.estimatedRevenue)),
  });
  if (!site) return null;
  const confirm = () => {
    if (!f.start || !f.end) return toast("Start and end dates are required.", "error");
    const newId = uid("site");
    const newVersion = (site.version || 1) + 1;
    update((d) => {
      const old = d.sites.find((x) => x.id === siteId);
      const ns = JSON.parse(JSON.stringify(old));
      Object.assign(ns, {
        id: newId,
        version: newVersion,
        contractNo: f.contractNo.trim() || old.contractNo,
        contractStart: f.start,
        contractDate: f.start,
        contractEnd: f.end,
        contractValue: num(f.value),
        estimatedRevenue: num(f.estRev),
        budgetVersion: 1,
        budgetHistory: [],
        status: "Active",
        active: true,
      });
      d.sites.push(ns);
      d.figures[newId] = {};
      old.active = false;
      old.status = "Completed";
      d.ui.siteSetup.selectedSiteId = newId;
    });
    toast(`Contract renewed as v${newVersion}.`);
    closeModal();
  };
  return (
    <Modal title="Renew Contract" onClose={closeModal} footer={<ModalFooter onClose={closeModal} onConfirm={confirm} confirmText="Renew" />}>
      <InfoNote icon="📌" style={{ marginTop: 0, marginBottom: 12 }}>
        Renewing creates a new version of this site with fresh contract dates. The prior version becomes inactive but its figures and setup are preserved for history.
      </InfoNote>
      <Field label="New Contract No."><input className="plr-input" placeholder="e.g. CTR-2026-001" {...bind("contractNo")} /></Field>
      <Field label="New Start Date"><input className="plr-input" type="date" {...bind("start")} /></Field>
      <Field label="New End Date"><input className="plr-input" type="date" {...bind("end")} /></Field>
      <Field label="New Contract Value (₹)"><input className="plr-input" type="number" step="1000" {...bind("value")} /></Field>
      <Field label="New Estimated Revenue (₹)"><input className="plr-input" type="number" step="1000" {...bind("estRev")} /></Field>
    </Modal>
  );
}

/* ───────── components ───────── */
export function AddParentModal({ siteId }) {
  const { S, update, toast, closeModal } = usePlr();
  const [f, bind] = useForm({ name: "", remarks: "" });
  const confirm = () => {
    const err = validateNewComponent(S, siteId, null, f.name);
    if (err) return toast(err, "error");
    update((d) => addComponentDraft(d, siteId, null, f.name, { remarks: f.remarks.trim() }));
    toast(`Component “${f.name.trim()}” added.`);
    closeModal();
  };
  return (
    <Modal title="Add Parent Component" onClose={closeModal} footer={<ModalFooter onClose={closeModal} onConfirm={confirm} confirmText="Add Parent" />}>
      <Field label="Component Name"><input className="plr-input" placeholder="e.g. Manpower Costs" {...bind("name")} /></Field>
      <Field label="Remarks"><input className="plr-input" {...bind("remarks")} /></Field>
    </Modal>
  );
}

export function AddChildModal({ siteId, parentId }) {
  const { S, update, toast, closeModal } = usePlr();
  const parent = getSite(S, siteId)?.components.find((c) => c.id === parentId);
  const [f, bind] = useForm({ name: "", estimate: "0" });
  const confirm = () => {
    const err = validateNewComponent(S, siteId, parentId, f.name);
    if (err) return toast(err, "error");
    update((d) => addComponentDraft(d, siteId, parentId, f.name, { estimate: Math.max(0, num(f.estimate)) }));
    toast(`Component “${f.name.trim()}” added.`);
    closeModal();
  };
  return (
    <Modal title={`Add Child under “${parent ? parent.name : ""}”`} onClose={closeModal} footer={<ModalFooter onClose={closeModal} onConfirm={confirm} confirmText="Add Child" />}>
      <Field label="Child Component Name"><input className="plr-input" placeholder="e.g. Salary" {...bind("name")} /></Field>
      <Field label="Estimated Amount (₹)"><input className="plr-input" type="number" step="1000" min="0" {...bind("estimate")} /></Field>
    </Modal>
  );
}

export function RenameComponentModal({ siteId, compId }) {
  const { S, update, toast, closeModal } = usePlr();
  const comp = getSite(S, siteId)?.components.find((c) => c.id === compId);
  const [f, bind] = useForm({ name: comp?.name || "" });
  if (!comp) return null;
  const confirm = () => {
    const v = f.name.trim();
    if (!v) return toast("Name is required.", "error");
    update((d) => {
      const c = d.sites.find((s) => s.id === siteId).components.find((x) => x.id === compId);
      c.name = v;
      const lib = d.library.find((l) => l.id === c.libId);
      if (lib) lib.name = v;
    });
    toast("Component renamed.");
    closeModal();
  };
  return (
    <Modal title="Rename Component" onClose={closeModal} footer={<ModalFooter onClose={closeModal} onConfirm={confirm} />}>
      <Field label="Component Name"><input className="plr-input" {...bind("name")} /></Field>
      <InfoNote icon="ℹ️" style={{ marginTop: 0 }}>
        Renaming updates the shared library entry. Other sites keep their own instance names and history.
      </InfoNote>
    </Modal>
  );
}

export function ReuseModal({ siteId }) {
  const { S, update, toast, closeModal } = usePlr();
  const [parentId, setParentId] = useState("");
  const site = getSite(S, siteId);
  if (!site) return null;
  const parents = activeComps(site).filter((c) => !c.parentId);
  const used = new Set(activeComps(site).map((c) => c.name.toLowerCase()));
  const available = S.library.filter((l) => !used.has(l.name.toLowerCase()));
  const add = (lib) => {
    const err = validateNewComponent(S, siteId, parentId || null, lib.name);
    if (err) return toast(err, "error");
    update((d) => addComponentDraft(d, siteId, parentId || null, lib.name));
    toast(`Component “${lib.name}” added.`);
  };
  return (
    <Modal
      title="Reuse Component"
      size="wide"
      onClose={closeModal}
      footer={<button type="button" className="plr-btn plr-btn-primary" onClick={closeModal}>Done</button>}
    >
      <Field label="Add under">
        <select className="plr-input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
          <option value="">Top level (parent)</option>
          {parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <div className="plr-reuse-list">
        {available.length ? (
          available.map((l) => (
            <div key={l.id} className="plr-reuse-item">
              <span>{l.name}</span>
              <button type="button" className="plr-btn plr-btn-sm" onClick={() => add(l)}>+ Add</button>
            </div>
          ))
        ) : (
          <p className="muted small">All library components already used.</p>
        )}
      </div>
    </Modal>
  );
}

/* ───────── spreads ───────── */
export function SpreadModal({ siteId }) {
  const { S, update, toast, closeModal } = usePlr();
  const site = getSite(S, siteId);
  const childComps = site ? activeComps(site).filter((c) => c.parentId) : [];
  const [f, bind] = useForm({ head: "", compId: childComps[0]?.id || "", total: "0", start: S.ui.enterFigures.month, months: "12", notes: "" });
  const confirm = () => {
    const months = num(f.months);
    if (!f.head.trim()) return toast("Expense head required.", "error");
    if (!f.compId) return toast("Pick a linked child component.", "error");
    if (!f.start) return toast("Start month required.", "error");
    if (months < 1) return toast("Months must be ≥ 1.", "error");
    update((d) => {
      const s = d.sites.find((x) => x.id === siteId);
      s.spreads = s.spreads || [];
      s.spreads.push({ id: uid("sp"), expenseHead: f.head.trim(), componentId: f.compId, totalAmount: num(f.total), startMonth: f.start, months, active: true, notes: f.notes.trim() });
    });
    toast("Spread added.");
    closeModal();
  };
  return (
    <Modal title="Add Spread / Cost Allocation" size="wide" onClose={closeModal} footer={<ModalFooter onClose={closeModal} onConfirm={confirm} confirmText="Add Spread" />}>
      <div className="plr-form-grid">
        <Field label="Expense Head"><input className="plr-input" placeholder="e.g. Insurance Premium" {...bind("head")} /></Field>
        <Field label="Linked Child Component" hint="Amortized amount will be recognized on this head.">
          <select className="plr-input" {...bind("compId")}>{childComps.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </Field>
        <Field label="Total Amount (₹)"><input className="plr-input" type="number" step="1000" min="0" {...bind("total")} /></Field>
        <Field label="Start Month"><input className="plr-input" type="month" {...bind("start")} /></Field>
        <Field label="Number of Months" hint={num(f.months) > 0 ? `Monthly amount: ${inr(num(f.total) / num(f.months))}` : null}>
          <input className="plr-input" type="number" min="1" max="60" {...bind("months")} />
        </Field>
        <Field label="Notes"><input className="plr-input" {...bind("notes")} /></Field>
      </div>
    </Modal>
  );
}

/* ───────── budget versions ───────── */
export function PublishBudgetModal({ siteId }) {
  const { S, update, toast, closeModal } = usePlr();
  const site = getSite(S, siteId);
  const [f, bind] = useForm({ notes: "", from: S.ui.enterFigures.month });
  if (!site) return null;
  const next = site.budgetVersion + 1;
  const confirm = () => {
    update((d) => {
      const s = d.sites.find((x) => x.id === siteId);
      s.budgetVersion = next;
      s.budgetHistory.push({ version: next, createdAt: new Date().toISOString(), effectiveFrom: f.from || d.ui.enterFigures.month, totalBudget: siteBudget(s), estimatedRevenue: num(s.estimatedRevenue), notes: f.notes.trim() || "No notes" });
    });
    toast(`Budget published as v${next}.`);
    closeModal();
  };
  return (
    <Modal title="Publish New Budget Version" onClose={closeModal} footer={<ModalFooter onClose={closeModal} onConfirm={confirm} confirmText={`Publish v${next}`} />}>
      <Field label="Version Notes"><input className="plr-input" placeholder="e.g. Reviewed with PM" {...bind("notes")} /></Field>
      <Field label="Effective From"><input className="plr-input" type="month" {...bind("from")} /></Field>
      <InfoNote icon="📌" style={{ marginTop: 0 }}>
        Current v{site.budgetVersion} · Direct {inr(siteDirectBudget(site))} · Spreads {inr(siteSpreadBudget(site))} · Total {inr(siteBudget(site))}
      </InfoNote>
    </Modal>
  );
}

export function BudgetHistoryModal({ siteId }) {
  const { S, closeModal } = usePlr();
  const site = getSite(S, siteId);
  const rows = site?.budgetHistory || [];
  return (
    <Modal title="Budget Version History" size="wide" onClose={closeModal} footer={<button type="button" className="plr-btn plr-btn-primary" onClick={closeModal}>Close</button>}>
      <div className="plr-table-wrap" style={{ maxHeight: 380 }}>
        <table className="plr-table">
          <thead>
            <tr><th>Version</th><th>Published</th><th>Effective From</th><th className="num">Budget (₹)</th><th className="num">Est. Revenue (₹)</th><th>Notes</th></tr>
          </thead>
          <tbody>
            {rows.length ? (
              [...rows].reverse().map((h) => (
                <tr key={h.version}>
                  <td><b>v{h.version}</b></td>
                  <td className="small">{new Date(h.createdAt).toLocaleString("en-IN")}</td>
                  <td className="small">{h.effectiveFrom ? monthLabel(h.effectiveFrom) : "—"}</td>
                  <td className="num">{inr(h.totalBudget)}</td>
                  <td className="num">{inr(h.estimatedRevenue)}</td>
                  <td className="small">{h.notes}</td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={6}><div className="plr-empty">No versions yet.</div></td></tr>
            )}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

/* ───────── save conflict (simulation only) ───────── */
export function ConflictModal() {
  const { S, update, toast, closeModal } = usePlr();
  const { siteId, month } = S.ui.enterFigures;
  const fig = S.figures[siteId]?.[month] || {};
  const serverRevision = num(fig.revision) + 1;
  const modified =
    Object.values(fig.actuals || {}).filter((v) => num(v) !== 0).length +
    (fig.reimbursements || []).filter((r) => num(r.amount) !== 0).length +
    (num(fig.saleRevenue) ? 1 : 0) +
    (num(fig.creditNote) ? 1 : 0);

  const keepMine = () => {
    const now = new Date().toISOString();
    update((d) => {
      const f = ensureFig(d, siteId, month);
      f.revision = serverRevision;
      f.savedAt = now;
      d.ui.dirty = false;
      d.ui.efBaseline = null;
      d.ui.lastSaved = now;
      delete d.drafts[`${siteId}__${month}`];
    });
    toast(`Saved — kept your changes as revision ${serverRevision}.`);
    closeModal();
  };
  const useServer = () => {
    update((d) => {
      const base = d.ui.efBaseline;
      if (base && base.siteId === siteId && base.month === month) d.figures[siteId][month] = base.fig;
      d.ui.efBaseline = null;
      d.ui.dirty = false;
      d.ui.formNonce = (d.ui.formNonce || 0) + 1;
    });
    toast("Server version loaded.", "info");
    closeModal();
  };

  return (
    <Modal
      title="Resolve Save Conflict"
      size="wide"
      onClose={closeModal}
      footer={
        <ModalFooter
          onClose={closeModal}
          onConfirm={keepMine}
          confirmText="Keep My Changes"
          extra={<button type="button" className="plr-btn" onClick={useServer}>Use Server Version</button>}
        />
      }
    >
      <InfoNote tone="warn" icon="⚠️" style={{ marginTop: 0 }}>
        <b>Save conflict detected.</b> Someone else saved changes to this month after you loaded it. Choose how to proceed.
      </InfoNote>
      <div className="plr-conflict-grid">
        <div className="plr-card" style={{ margin: 0 }}>
          <div className="plr-card-head" style={{ padding: "10px 12px" }}><b className="small">Server revision (v{serverRevision})</b></div>
          <div className="plr-card-body" style={{ padding: 12 }}>
            <div className="small muted">Last saved: {fig.savedAt ? new Date(fig.savedAt).toLocaleString("en-IN") : "—"}</div>
          </div>
        </div>
        <div className="plr-card" style={{ margin: 0 }}>
          <div className="plr-card-head" style={{ padding: "10px 12px" }}><b className="small">Your changes {S.ui.dirty ? "(unsaved)" : ""}</b></div>
          <div className="plr-card-body" style={{ padding: 12 }}>
            <div className="small muted">{modified} field(s) with values.</div>
          </div>
        </div>
      </div>
      <div className="small muted" style={{ marginTop: 10 }}>
        <b>Simulation only</b> — there is no real backend or concurrent user in this prototype.
      </div>
    </Modal>
  );
}
