/**
 * P&L modal forms. Each form validates on the client (validation.js) and then saves through the
 * actions layer (actions.js → finance.pnl_* RPCs) using ctx.perform, which shows progress,
 * success and errors, and reloads the data after a save. Field errors from the database
 * (PnlError.field / detail.errors) are shown next to the field.
 *
 * Only BudgetHistoryModal (view-only) opens while the screens are read-only.
 */
import React, { useState } from "react";
import { inr, monthLabel } from "./calc";
import { InfoNote, Modal, usePlr } from "./ui";
import { SITE_TYPE_LABELS } from "./liveModel";
import { isMonth, moneyError, siteCodeError, textError, windowError } from "./validation";

function Field({ label, hint, error, required, children, htmlFor }) {
  return (
    <div className="plr-field">
      <label htmlFor={htmlFor}>{label}{required && <span className="neg" aria-hidden> *</span>}</label>
      {children}
      {error ? <div className="plr-field-error" role="alert">{error}</div> : hint && <div className="hint">{hint}</div>}
    </div>
  );
}

/**
 * Form state: bind(k) wires value / onChange / aria-invalid; editing a field clears its error.
 * check(rules) sets errors from { field: message | "" } and returns true when there are none.
 */
function useForm(init) {
  const [f, setF] = useState(init);
  const [errs, setErrs] = useState({});
  const bind = (k, extra = {}) => ({
    id: `plr-f-${k}`,
    value: f[k] ?? "",
    "aria-invalid": !!errs[k],
    className: `plr-input ${errs[k] ? "invalid" : ""}`,
    onChange: (e) => {
      const v = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      setF((p) => ({ ...p, [k]: v }));
      if (errs[k]) setErrs((p) => ({ ...p, [k]: null }));
    },
    ...extra,
  });
  const check = (rules) => {
    const next = Object.fromEntries(Object.entries(rules).filter(([, m]) => m));
    setErrs(next);
    return !Object.keys(next).length;
  };
  return { f, setF, bind, errs, setErrs, check };
}

/** Map a failed save onto the form: the backend's field name (or client field errors) → that field. */
function fieldErrorsOf(error, fieldMap = {}) {
  if (!error) return {};
  const out = {};
  const listed = error.detail?.errors;
  if (listed && typeof listed === "object") Object.assign(out, listed);
  if (error.field) out[fieldMap[error.field] || error.field] = error.message;
  return out;
}

/** Footer with Cancel and a primary button that shows progress and blocks a second click. */
function Footer({ onClose, onConfirm, confirmText = "Save", busy, danger }) {
  return (
    <>
      <button type="button" className="plr-btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className={`plr-btn ${danger ? "plr-btn-danger" : "plr-btn-primary"}`} onClick={onConfirm} disabled={busy} aria-busy={busy}>
        {busy ? <><span className="plr-spinner" />Saving…</> : confirmText}
      </button>
    </>
  );
}

/** Runs one save: busy flag, perform (toast + reload), field errors on failure, close on success. */
function useSubmit(setErrs, fieldMap) {
  const { perform, closeModal } = usePlr();
  const [busy, setBusy] = useState(false);
  const submit = async (run, success) => {
    if (busy) return null;
    setBusy(true);
    const res = await perform(run, { success });
    setBusy(false);
    if (res.ok) closeModal();
    else setErrs((p) => ({ ...p, ...fieldErrorsOf(res.error, fieldMap) }));
    return res;
  };
  return [busy, submit];
}

const SITE_STATUS_OPTIONS = [["active", "Active"], ["on_hold", "On Hold"], ["closed", "Closed"]];
const CONTRACT_STATUS_OPTIONS = [["draft", "Draft"], ["active", "Active"], ["completed", "Completed"], ["terminated", "Terminated"]];
const SITE_TYPE_OPTIONS = Object.entries(SITE_TYPE_LABELS);
const monthAfter = (key) => {
  if (!isMonth(key)) return "";
  let [y, m] = key.split("-").map(Number);
  if (m === 12) { y += 1; m = 1; } else m += 1;
  return `${y}-${String(m).padStart(2, "0")}`;
};
const monthsLater = (key, n) => {
  let [y, m] = key.split("-").map(Number);
  m += n;
  y += Math.floor((m - 1) / 12);
  m = ((m - 1) % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
};

/* ───────── site (create, with an optional first contract; edit) ───────── */
export function SiteModal({ site }) {
  const { closeModal, S } = usePlr();
  const editing = !!site;
  const { f, bind, errs, setErrs, check } = useForm({
    code: site?.code || "",
    name: site?.name || "",
    client: site?.client || "",
    siteType: site?.siteTypeKey || (S.user.siteTypeScope?.[0] ?? "regular"),
    location: site?.location || "",
    status: site?.statusKey || "active",
    remarks: site?.remarks || "",
    withContract: !editing,
    contractNo: "",
    start: "",
    end: "",
    value: "",
  });
  const [busy, submit] = useSubmit(setErrs, { code: "code", name: "name", contract_no: "contractNo", start_month: "start", end_month: "end", contract_value: "value" });
  const allowedTypes = S.user.siteTypeScope?.length ? SITE_TYPE_OPTIONS.filter(([k]) => S.user.siteTypeScope.includes(k)) : SITE_TYPE_OPTIONS;

  const save = () => {
    const ok = check({
      code: !editing && siteCodeError(f.code),
      name: textError(f.name, { label: "Site name", required: true, max: 200 }),
      client: textError(f.client, { label: "Client", max: 200 }),
      location: textError(f.location, { label: "Location", max: 200 }),
      remarks: textError(f.remarks, { label: "Remarks", max: 2000 }),
      contractNo: f.withContract && textError(f.contractNo, { label: "Contract number", required: true, max: 60 }),
      end: f.withContract && windowError(f.start, f.end),
      value: f.withContract && moneyError(f.value, { label: "Contract value" }),
    });
    if (!ok) return;
    const data = {
      name: f.name.trim(), client_name: f.client.trim() || null, location: f.location.trim() || null,
      site_type: f.siteType, remarks: f.remarks.trim() || null,
    };
    if (editing) {
      submit((a) => a.updateSite(site, { ...data, status: f.status }), "Site updated.");
    } else {
      submit(async (a) => {
        const created = await a.createSite({ ...data, code: f.code.trim() });
        if (f.withContract) {
          await a.createContract(created.site.id, {
            contract_no: f.contractNo.trim(), start_month: f.start, end_month: f.end, contract_value: Number(f.value || 0),
          });
        }
        return created;
      }, f.withContract ? "Site and contract created." : "Site created.");
    }
  };

  return (
    <Modal title={editing ? `Edit site · ${site.name}` : "Add site"} size="wide" onClose={closeModal} footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText={editing ? "Save site" : "Create"} />}>
      <div className="plr-form-grid">
        <Field label="Site code" required={!editing} error={errs.code} htmlFor="plr-f-code" hint={editing ? "The code cannot change." : "Letters, digits and _ . / -"}>
          <input {...bind("code")} disabled={editing} maxLength={40} />
        </Field>
        <Field label="Site name" required error={errs.name} htmlFor="plr-f-name"><input {...bind("name")} maxLength={200} /></Field>
        <Field label="Client" error={errs.client} htmlFor="plr-f-client"><input {...bind("client")} maxLength={200} /></Field>
        <Field label="Site type" htmlFor="plr-f-siteType">
          <select {...bind("siteType")}>{allowedTypes.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </Field>
        <Field label="Location" error={errs.location} htmlFor="plr-f-location"><input {...bind("location")} maxLength={200} /></Field>
        {editing && (
          <Field label="Status" htmlFor="plr-f-status">
            <select {...bind("status")}>{SITE_STATUS_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </Field>
        )}
      </div>
      <Field label="Remarks" error={errs.remarks} htmlFor="plr-f-remarks"><textarea {...bind("remarks")} rows={2} maxLength={2000} /></Field>
      {!editing && (
        <>
          <label className="plr-check"><input type="checkbox" checked={f.withContract} onChange={bind("withContract").onChange} /> Add the first contract now</label>
          {f.withContract && <ContractFields f={f} bind={bind} errs={errs} />}
        </>
      )}
      {errs.form && <InfoNote tone="bad">{errs.form}</InfoNote>}
    </Modal>
  );
}

function ContractFields({ f, bind, errs, withStatus, statusOptions = CONTRACT_STATUS_OPTIONS, lockStart }) {
  return (
    <div className="plr-form-grid">
      <Field label="Contract number" required error={errs.contractNo} htmlFor="plr-f-contractNo"><input {...bind("contractNo")} maxLength={60} /></Field>
      <Field label="Contract value (₹)" error={errs.value} htmlFor="plr-f-value"><input {...bind("value")} inputMode="decimal" /></Field>
      <Field label="First month" required error={errs.start} htmlFor="plr-f-start" hint={lockStart}>
        <input {...bind("start")} type="month" />
      </Field>
      <Field label="Last month" required error={errs.end} htmlFor="plr-f-end"><input {...bind("end")} type="month" /></Field>
      {withStatus && (
        <Field label="Status" htmlFor="plr-f-status">
          <select {...bind("status")}>{statusOptions.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </Field>
      )}
    </div>
  );
}

/* ───────── contract (create for a site; edit) ───────── */
export function ContractModal({ siteId, siteName, rec }) {
  const { closeModal } = usePlr();
  const editing = !!rec;
  const { f, bind, errs, setErrs, check } = useForm({
    contractNo: rec?.contractNo || "",
    value: rec ? String(rec.contractValue) : "",
    start: rec?.startMonth || "",
    end: rec?.endMonth || "",
    status: rec?.contractStatus || "active",
    notes: rec?.contractNotes || "",
  });
  const [busy, submit] = useSubmit(setErrs, { contract_no: "contractNo", start_month: "start", end_month: "end", contract_value: "value", status: "status" });
  const save = () => {
    if (!check({
      contractNo: textError(f.contractNo, { label: "Contract number", required: true, max: 60 }),
      end: windowError(f.start, f.end),
      value: moneyError(f.value, { label: "Contract value" }),
      notes: textError(f.notes, { label: "Notes", max: 2000 }),
    })) return;
    const data = {
      contract_no: f.contractNo.trim(), start_month: f.start, end_month: f.end, contract_value: Number(f.value || 0),
      status: f.status, notes: f.notes.trim() || null,
    };
    if (editing) submit((a) => a.updateContract(rec, data), "Contract updated.");
    else submit((a) => a.createContract(siteId, data), "Contract created.");
  };
  return (
    <Modal title={editing ? `Edit contract ${rec.contractNo}` : `Add contract · ${siteName}`} size="wide" onClose={closeModal}
      footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText={editing ? "Save contract" : "Create contract"} />}>
      <ContractFields f={f} bind={bind} errs={errs} withStatus statusOptions={editing ? CONTRACT_STATUS_OPTIONS : CONTRACT_STATUS_OPTIONS.slice(0, 2)}
        lockStart={editing ? "Cannot change once figures, published estimates or spreads exist." : undefined} />
      <Field label="Notes" error={errs.notes} htmlFor="plr-f-notes"><textarea {...bind("notes")} rows={2} maxLength={2000} /></Field>
      {!editing && <InfoNote>New contracts start with the standard component structure. Add estimates in Site Setup → Budget.</InfoNote>}
    </Modal>
  );
}

/* ───────── renew contract ───────── */
export function RenewModal({ rec }) {
  const { closeModal } = usePlr();
  const start = monthAfter(rec.endMonth);
  const { f, bind, errs, setErrs, check } = useForm({
    contractNo: "", value: String(rec.contractValue), start, end: monthsLater(start, 11), notes: "",
  });
  const [busy, submit] = useSubmit(setErrs, { contract_no: "contractNo", start_month: "start", end_month: "end", contract_value: "value" });
  const save = () => {
    if (!check({
      contractNo: textError(f.contractNo, { label: "Contract number", required: true, max: 60 }),
      end: windowError(f.start, f.end) || (f.start <= rec.endMonth && "The renewal must start after the current contract ends."),
      value: moneyError(f.value, { label: "Contract value" }),
    })) return;
    submit((a) => a.renewContract(rec, {
      contract_no: f.contractNo.trim(), start_month: f.start, end_month: f.end, contract_value: Number(f.value || 0), notes: f.notes.trim() || null,
    }), "Contract renewed.");
  };
  return (
    <Modal title={`Renew ${rec.contractNo}`} size="wide" onClose={closeModal} footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText="Renew" />}>
      <InfoNote>The current contract ends {monthLabel(rec.endMonth)}. The renewal is a new contract of the same site with the same components; figures stay with each contract.</InfoNote>
      <ContractFields f={f} bind={bind} errs={errs} />
      <Field label="Notes" htmlFor="plr-f-notes"><textarea {...bind("notes")} rows={2} maxLength={2000} /></Field>
    </Modal>
  );
}

/* ───────── components ───────── */
export function AddComponentModal({ rec, parentId = null }) {
  const { S, closeModal } = usePlr();
  const parent = parentId ? rec.components.find((c) => c.id === parentId) : null;
  const kind = parent ? "child" : "parent";
  const used = new Set(rec.components.filter((c) => !c.retired).map((c) => c.libId));
  const options = S.library.filter((l) => l.kind === kind && l.active && !used.has(l.id))
    .sort((a, b) => (a.defaultParentId === parent?.libId ? -1 : 0) - (b.defaultParentId === parent?.libId ? -1 : 0) || a.name.localeCompare(b.name));
  const { f, bind, errs, setErrs, check } = useForm({ libId: options[0]?.id || "", name: "", mode: options.length ? "library" : "new" });
  const [busy, submit] = useSubmit(setErrs, { library_component_id: "libId" });
  const save = () => {
    if (!check({
      libId: f.mode === "library" && !f.libId && "Choose a component.",
      name: f.mode === "new" && textError(f.name, { label: "Name", required: true, max: 120 }),
    })) return;
    submit((a) => a.addComponent(rec, f.mode === "library" ? { parentId, libraryComponentId: f.libId } : { parentId, name: f.name.trim() }),
      `${kind === "parent" ? "Parent" : "Item"} added.`);
  };
  return (
    <Modal title={parent ? `Add item under ${parent.name}` : "Add parent component"} onClose={closeModal} footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText="Add" />}>
      <div className="plr-seg" role="tablist" style={{ marginBottom: 12 }}>
        <button type="button" className={f.mode === "library" ? "active" : ""} onClick={() => bind("mode").onChange({ target: { value: "library" } })} disabled={!options.length}>From library</button>
        <button type="button" className={f.mode === "new" ? "active" : ""} onClick={() => bind("mode").onChange({ target: { value: "new" } })}>New name</button>
      </div>
      {f.mode === "library" ? (
        <Field label="Component" error={errs.libId} htmlFor="plr-f-libId">
          <select {...bind("libId")}>{options.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
        </Field>
      ) : (
        <Field label="Name" required error={errs.name} htmlFor="plr-f-name" hint="Added to the shared library so other sites can reuse it.">
          <input {...bind("name")} maxLength={120} />
        </Field>
      )}
    </Modal>
  );
}

/** Renames the shared library entry. comp: a contract component ({ name, libId }) or a library entry ({ id, name }). */
export function RenameComponentModal({ comp }) {
  const { S, closeModal } = usePlr();
  const libId = comp.libId || comp.id;
  const lib = S.library.find((l) => l.id === libId);
  const usedAt = new Set(S.sites.filter((s) => s.components.some((c) => c.libId === libId)).map((s) => s.siteGroup)).size;
  const { f, bind, errs, setErrs, check } = useForm({ name: comp.name });
  const [busy, submit] = useSubmit(setErrs);
  const save = () => {
    if (!check({ name: textError(f.name, { label: "Name", required: true, max: 120 }) || (f.name.trim() === comp.name && "Enter a different name.") })) return;
    submit((a) => a.renameLibraryComponent(lib, f.name.trim()), "Component renamed.");
  };
  return (
    <Modal title={`Rename “${comp.name}”`} onClose={closeModal} footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText="Rename" />}>
      <Field label="New name" required error={errs.name} htmlFor="plr-f-name"><input {...bind("name")} maxLength={120} /></Field>
      <InfoNote tone="warn">The name is shared: it changes at {usedAt} site(s) that use this component.</InfoNote>
    </Modal>
  );
}

/** New shared library entry (Components → Library). */
export function LibraryComponentModal() {
  const { S, closeModal } = usePlr();
  const parents = S.library.filter((l) => l.kind === "parent" && l.active).sort((a, b) => a.name.localeCompare(b.name));
  const { f, bind, errs, setErrs, check } = useForm({ kind: "child", name: "", parentId: parents[0]?.id || "" });
  const [busy, submit] = useSubmit(setErrs, { default_parent_id: "parentId" });
  const save = () => {
    if (!check({ name: textError(f.name, { label: "Name", required: true, max: 120 }) })) return;
    submit((a) => a.createLibraryComponent(f.kind, f.name.trim(), f.kind === "child" ? f.parentId || null : null), "Component added to the library.");
  };
  return (
    <Modal title="New library component" onClose={closeModal} footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText="Add" />}>
      <Field label="Type" htmlFor="plr-f-kind">
        <select {...bind("kind")}><option value="child">Item (child)</option><option value="parent">Parent group</option></select>
      </Field>
      <Field label="Name" required error={errs.name} htmlFor="plr-f-name"><input {...bind("name")} maxLength={120} /></Field>
      {f.kind === "child" && (
        <Field label="Usual parent" htmlFor="plr-f-parentId" error={errs.parentId} hint="Suggested first when adding it to a contract.">
          <select {...bind("parentId")}><option value="">None</option>{parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </Field>
      )}
    </Modal>
  );
}

/* ───────── spreads (amortization) ───────── */
export function SpreadModal({ rec, spread }) {
  const { closeModal } = usePlr();
  const children = rec.components.filter((c) => c.parentId && !c.retired);
  const editing = !!spread;
  const { f, bind, errs, setErrs, check } = useForm({
    componentId: spread?.componentId || children[0]?.id || "",
    description: spread?.expenseHead || "",
    total: spread ? String(spread.totalAmount) : "",
    start: spread?.startMonth || rec.startMonth,
    months: spread ? String(spread.months) : "12",
    mode: spread?.mode || "fixed",
  });
  const [busy, submit] = useSubmit(setErrs, { component_id: "componentId", total_amount: "total", start_month: "start", months: "months", description: "description" });
  const save = () => {
    const months = Number(f.months);
    if (!check({
      componentId: !f.componentId && "Choose the item to charge.",
      description: textError(f.description, { label: "Description", required: true, max: 200 }),
      total: moneyError(f.total, { label: "Total", allowEmpty: false }) || (Number(f.total) <= 0 && "Total must be more than 0."),
      start: !isMonth(f.start) && "Choose the first month.",
      months: !(Number.isInteger(months) && months >= 1 && months <= 180) && "Use 1 to 180 months.",
    })) return;
    submit((a) => a.saveSpread(rec, spread || null, {
      component_id: f.componentId, description: f.description.trim(), total_amount: Number(f.total), start_month: f.start, months, mode: f.mode,
    }), editing ? "Spread updated." : "Spread added.");
  };
  return (
    <Modal title={editing ? `Edit spread · ${spread.expenseHead}` : "Add spread"} size="wide" onClose={closeModal} footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} />}>
      <div className="plr-form-grid">
        <Field label="Charged to" required error={errs.componentId} htmlFor="plr-f-componentId">
          <select {...bind("componentId")}>{children.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </Field>
        <Field label="Description" required error={errs.description} htmlFor="plr-f-description"><input {...bind("description")} maxLength={200} /></Field>
        <Field label="Total (₹)" required error={errs.total} htmlFor="plr-f-total"><input {...bind("total")} inputMode="decimal" /></Field>
        <Field label="First month" required error={errs.start} htmlFor="plr-f-start"><input {...bind("start")} type="month" /></Field>
        <Field label="Months" required error={errs.months} htmlFor="plr-f-months"><input {...bind("months")} inputMode="numeric" /></Field>
        <Field label="Rounding" htmlFor="plr-f-mode" hint="Fixed: equal installments, the last one takes the rounding. Remaining: each month spreads what is left.">
          <select {...bind("mode")}><option value="fixed">Fixed</option><option value="remaining">Remaining</option></select>
        </Field>
      </div>
      {Number(f.total) > 0 && Number(f.months) > 0 && <div className="small muted">About {inr(Number(f.total) / Number(f.months))} a month.</div>}
      {editing && <InfoNote>Installments in closed months do not change.</InfoNote>}
    </Modal>
  );
}

export function SpreadStatusModal({ spread, status }) {
  const { closeModal } = usePlr();
  const { f, bind, errs, setErrs, check } = useForm({ from: spread.startMonth });
  const [busy, submit] = useSubmit(setErrs, { from_month: "from" });
  const verb = status === "paused" ? "Pause" : "Cancel";
  const save = () => {
    if (!check({ from: !isMonth(f.from) && "Choose the month." })) return;
    submit((a) => a.setSpreadStatus(spread, status, f.from), status === "paused" ? "Spread paused." : "Spread cancelled.");
  };
  return (
    <Modal title={`${verb} “${spread.expenseHead}”`} onClose={closeModal} footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText={verb} danger={status === "cancelled"} />}>
      <Field label="From month" required error={errs.from} htmlFor="plr-f-from" hint="No installment is charged from this month on. Earlier months are kept.">
        <input {...bind("from")} type="month" />
      </Field>
    </Modal>
  );
}

/* ───────── month close / reopen (administrators) ───────── */
export function MonthStatusModal({ rec, month, fig, action }) {
  const { closeModal } = usePlr();
  const { f, bind, errs, setErrs, check } = useForm({ reason: "" });
  const [busy, submit] = useSubmit(setErrs, { reason: "reason" });
  const closing = action === "close";
  const save = () => {
    if (!check({ reason: textError(f.reason, { label: "Reason", required: !closing, max: 500 }) })) return;
    submit((a) => (closing ? a.closeMonth(rec, month, fig?.revision || 0, f.reason.trim()) : a.reopenMonth(rec, month, fig.revision, f.reason.trim())),
      closing ? `${monthLabel(month)} closed.` : `${monthLabel(month)} reopened.`);
  };
  return (
    <Modal title={`${closing ? "Close" : "Reopen"} ${monthLabel(month)}`} onClose={closeModal}
      footer={<Footer onClose={closeModal} onConfirm={save} busy={busy} confirmText={closing ? "Close month" : "Reopen month"} danger={!closing} />}>
      <p className="small">{closing ? "A closed month cannot be changed until an administrator reopens it. Spreads and new estimates cannot change it either." : "Reopening lets figures for this month be changed again. The reason is recorded in the audit log."}</p>
      <Field label="Reason" required={!closing} error={errs.reason} htmlFor="plr-f-reason"><textarea {...bind("reason")} rows={2} maxLength={500} /></Field>
    </Modal>
  );
}

/* ───────── budget version history (view only) ───────── */
export function BudgetHistoryModal({ siteId }) {
  const { S, closeModal } = usePlr();
  const site = S.sites.find((s) => s.id === siteId);
  const rows = site?.budgetHistory || [];
  return (
    <Modal title="Budget Version History" size="wide" onClose={closeModal} footer={<button type="button" className="plr-btn plr-btn-primary" onClick={closeModal}>Close</button>}>
      <div className="plr-table-wrap" style={{ maxHeight: 380 }}>
        <table className="plr-table">
          <thead>
            <tr><th>Version</th><th>Status</th><th>Published</th><th>Effective From</th><th className="num">Expenses / month (₹)</th><th className="num">Revenue / month (₹)</th><th>Notes</th></tr>
          </thead>
          <tbody>
            {rows.length ? (
              [...rows].reverse().map((h) => (
                <tr key={h.version}>
                  <td><b>v{h.version}</b></td>
                  <td className="small">{h.status === "published" ? "In use" : h.status === "superseded" ? "Superseded" : h.status === "draft" ? "Draft" : h.status || "—"}</td>
                  <td className="small">{h.status === "draft" ? "—" : new Date(h.createdAt).toLocaleString("en-IN")}</td>
                  <td className="small">{h.effectiveFrom ? monthLabel(h.effectiveFrom) : "—"}</td>
                  <td className="num">{inr(h.monthlyExpense)}</td>
                  <td className="num">{inr(h.monthlyRevenue)}</td>
                  <td className="small">{h.notes}</td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={7}><div className="plr-empty">No versions yet.</div></td></tr>
            )}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
/** Shows data only: allowed while the screens are read-only. */
BudgetHistoryModal.viewOnly = true;

/* ───────── save conflict ───────── */
/**
 * Someone else saved first (PnlError kind "conflict"). onReload reloads the latest data;
 * onKeepMine (optional, month form) reloads and keeps the user's entries so they can review and save again.
 */
export function ConflictModal({ error, onReload, onKeepMine }) {
  const { closeModal } = usePlr();
  return (
    <Modal title="Changed by someone else" onClose={closeModal} footer={
      <>
        {onKeepMine && <button type="button" className="plr-btn" onClick={() => { closeModal(); onKeepMine(); }}>Keep my entries</button>}
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => { closeModal(); onReload(); }}>Load latest</button>
      </>
    }>
      <p>{error?.message || "This record changed since you opened it."}</p>
      <p className="small muted">Nothing of yours was saved. {onKeepMine ? "“Keep my entries” loads the latest version underneath your entries so you can check them and save again; “Load latest” discards your entries." : "Load the latest version and make your change again."}</p>
    </Modal>
  );
}
ConflictModal.viewOnly = true;
