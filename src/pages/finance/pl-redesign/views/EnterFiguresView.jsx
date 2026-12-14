/**
 * Monthly Figures: revenue, reimbursements, credit notes and expense actuals of one contract-month.
 *
 * Saved figures come from the P&L database (frozen). While editing, the entries live in
 * S.ui.efDraft (strings as typed) and every total on the page is computed from them. Save sends
 * the whole month with the revision it was loaded at (finance.pnl_save_monthly_figures): if
 * someone saved the month in between, the conflict dialog lets the user load the latest figures
 * or keep their entries on top of them and save again. Administrators close and reopen months.
 */
import React, { useEffect, useMemo, useState } from "react";
import {
  amortizedActual, compActual, compAmortized, compEstimate, compMonthEstimate, compSpreadTotal, cumulativeActualForComp,
  cumulativeAmortForComp, cumulativeAmortizedActual, cumulativeDirectActual, directActual, emptyFig,
  financialSummary, fyListOf, fyMonths, getSite, hasChildren, inr, inrSigned, monthEstimates, monthLabel, num, siteDirectBudget, siteSpreadBudget,
  spreadAmountFor, totalReimbursements, totalRevenue, visibleTree,
} from "../calc";
import { ADMIN_ONLY_TITLE, Card, Empty, InfoNote, MarginChip, NO_EDIT_TITLE, PageHead, RO_TITLE, Stat, TreeLabel, usePlr, useReadOnly } from "../ui";
import { MonthStatusModal } from "../modals";
import { REIMBURSEMENT_TYPES, moneyError, monthlyFiguresPayload, reimbursementCode } from "../validation";
import { monthChildIds } from "../actions";
import { hasMonthChanges, monthChanges, monthFormOf, monthSavePayload, newMonthDraft, rebaseMonthDraft } from "../forms";

const str = (v) => (v === null || v === undefined || Number(v) === 0 ? "" : String(v));
const parse = (v) => (moneyError(v) ? 0 : Number(String(v ?? "").trim() || 0));
const codeLabel = (code) => REIMBURSEMENT_TYPES.find((t) => t.code === code)?.label || code;
let lineSeq = 0;

/** Figure shape (numbers) of a form, for the page's live totals. */
function figOf(form, saved) {
  return {
    ...(saved || emptyFig()),
    saleRevenue: parse(form.saleRevenue),
    creditNote: parse(form.creditNote),
    reimbursements: form.reimbursements.map((r) => ({ id: r.key, type: codeLabel(r.type), label: r.label, amount: parse(r.amount) })),
    actuals: Object.fromEntries(Object.entries(form.actuals).map(([k, v]) => [k, parse(v)])),
    remarks: form.remarks,
  };
}

export default function EnterFiguresView() {
  const { S, update, toast, openModal, guardLeave, confirm, perform } = usePlr();
  const ro = useReadOnly();
  const ef = S.ui.enterFigures;
  const site = getSite(S, ef.siteId) || S.sites[0];
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (site && site.id !== ef.siteId) update((d) => (d.ui.enterFigures.siteId = site.id));
  }, [site, ef.siteId, update]);

  const months = fyMonths(ef.fy);
  const monthKey = months.some((m) => m.key === ef.month) ? ef.month : months[0].key;
  const saved = site ? (S.figures[site.id] || {})[monthKey] : null;
  const draft = site && S.ui.efDraft && S.ui.efDraft.siteId === site.id && S.ui.efDraft.month === monthKey ? S.ui.efDraft : null;
  const form = useMemo(() => (draft ? draft.form : monthFormOf(saved)), [draft, saved]);
  const fig = useMemo(() => (draft ? figOf(draft.form, saved) : saved || emptyFig()), [draft, saved]);

  // "Keep my entries" after a conflict: once the latest month has loaded, put this user's changes
  // on top of it (fields they did not change show the other user's values) and save from there.
  useEffect(() => {
    if (!draft?.pendingRebase || !saved || (saved.revision || 0) === draft.revision) return;
    update((d) => {
      if (!d.ui.efDraft?.pendingRebase) return;
      Object.assign(d.ui.efDraft, rebaseMonthDraft(d.ui.efDraft, saved), { pendingRebase: false, rebased: true });
    });
  }, [draft, saved, update]);

  if (!site) {
    return (
      <div className="plr-card">
        <Empty title="No contracts available">Monthly figures appear once a site has a contract.</Empty>
      </div>
    );
  }

  const closed = saved?.status === "closed";
  const outside = monthKey < site.startMonth || monthKey > site.endMonth;
  /** Why the month cannot be edited, or null. */
  const lock = ro ? RO_TITLE : !site.canEdit ? NO_EDIT_TITLE : outside ? "This month is outside the contract period." : closed ? "This month is closed. An administrator can reopen it." : null;
  const editable = !lock && !saving;
  const dirty = !!draft;
  const f = financialSummary(S, site, fig, monthKey);
  const estRevMonth = f.estRevMonth;

  /** Change the form; the first change starts the unsaved entries for this month. */
  const edit = (fn) => {
    if (!editable) return;
    update((d) => {
      if (!d.ui.efDraft || d.ui.efDraft.siteId !== site.id || d.ui.efDraft.month !== monthKey) {
        d.ui.efDraft = { siteId: site.id, month: monthKey, rebased: false, ...newMonthDraft(saved) };
      }
      fn(d.ui.efDraft.form);
      d.ui.dirty = true;
    });
  };
  const clearError = (k) => errors[k] && setErrors((e) => ({ ...e, [k]: null }));

  /** Change site / FY / month — asks first when there are unsaved entries. */
  const switchTo = (patch) =>
    guardLeave(() => {
      setErrors({});
      update((d) => {
        patch(d.ui.enterFigures);
        d.ui.dirty = false;
        d.ui.efDraft = null;
      });
    });

  const save = async () => {
    if (!draft || !editable) return;
    if (draft.pendingRebase) return;
    if (!hasMonthChanges(monthChanges(draft.base, draft.form))) {
      update((d) => { d.ui.efDraft = null; d.ui.dirty = false; });
      toast("Nothing changed.", "info");
      return;
    }
    // Only the fields this user changed are sent; the month's other values stay as saved.
    const toSend = monthSavePayload(draft).fig;
    const check = monthlyFiguresPayload(toSend, monthChildIds(site, toSend.savedLineIds));
    if (!check.payload) {
      setErrors(check.errors);
      toast("Please correct the highlighted amounts.", "warn");
      return;
    }
    const revision = draft.revision;
    setSaving(true);
    const res = await perform((a) => a.saveMonth(site, monthKey, toSend, revision), {
      success: `${monthLabel(monthKey)} saved.`,
      key: `month:${site.id}:${monthKey}`,
      onKeepMine: () => update((d) => { if (d.ui.efDraft) d.ui.efDraft.pendingRebase = true; }),
      onDiscard: () => update((d) => { d.ui.efDraft = null; d.ui.dirty = false; }),
    });
    setSaving(false);
    if (res.ok) {
      setErrors({});
      update((d) => { d.ui.efDraft = null; d.ui.dirty = false; });
    } else if (res.error?.detail?.errors) {
      setErrors(res.error.detail.errors);
    } else if (res.error?.field) {
      setErrors({ [res.error.field]: res.error.message });
    }
  };

  const discard = async () => {
    if (!(await confirm("Your entries since the last save will be lost.", { title: "Discard changes?", confirmText: "Discard", danger: true }))) return;
    setErrors({});
    update((d) => { d.ui.efDraft = null; d.ui.dirty = false; });
    toast("Changes discarded.", "info");
  };

  const statusBlock = ro ? RO_TITLE : !S.user.isAdmin ? ADMIN_ONLY_TITLE : outside ? "This month is outside the contract period." : dirty ? "Save or discard your entries first." : null;
  const k = `${site.id}-${monthKey}`;
  return (
    <>
      <PageHead title="Monthly Figures" sub={<>{site.name} · {monthLabel(monthKey)} · contract {site.contractNo}</>} />

      <div className="plr-ef-bar">
        <div className="plr-field">
          <label htmlFor="plrEfSite">Site</label>
          <select id="plrEfSite" className="plr-input" style={{ minWidth: 220 }} value={site.id} onChange={(e) => { const v = e.target.value; switchTo((x) => (x.siteId = v)); }}>
            {S.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code}) · {s.contractNo}</option>)}
          </select>
        </div>
        <div className="plr-field">
          <label htmlFor="plrEfFy">Financial year</label>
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
            {fyListOf(S).map((fy) => <option key={fy} value={fy}>FY {fy}</option>)}
          </select>
        </div>
        <div className="plr-field">
          <label htmlFor="plrEfMonth">Month</label>
          <select id="plrEfMonth" className="plr-input" value={monthKey} onChange={(e) => { const v = e.target.value; switchTo((x) => (x.month = v)); }}>
            {months.map((m) => <option key={m.key} value={m.key}>{m.label}{m.key < site.startMonth || m.key > site.endMonth ? " (outside contract)" : ""}</option>)}
          </select>
        </div>
        <div className="actions">
          {dirty ? <span className="plr-save-meta dirty" aria-live="polite"><span className="plr-dot warn" />Unsaved changes</span> : <MonthStatus fig={saved} />}
          <button type="button" className="plr-btn" onClick={() => openModal(<MonthStatusModal rec={site} month={monthKey} fig={saved} action={closed ? "reopen" : "close"} />)}
            disabled={!!statusBlock} data-ro={statusBlock ? "" : undefined} title={statusBlock || undefined}>{closed ? "Reopen month" : "Close month"}</button>
          {dirty && <button type="button" className="plr-btn" onClick={discard} disabled={saving}>Discard</button>}
          <button type="button" className="plr-btn plr-btn-primary" onClick={save} disabled={!!lock || saving || !dirty} data-ro={lock ? "" : undefined} title={lock || (dirty ? undefined : "No changes to save")} aria-busy={saving}>
            {saving ? <><span className="plr-spinner" />Saving…</> : "Save"}
          </button>
        </div>
      </div>

      {!ro && lock && lock !== RO_TITLE && <InfoNote tone={closed ? "warn" : "info"}>{lock}{closed && saved?.statusReason ? ` Reason: ${saved.statusReason}.` : ""}</InfoNote>}
      {draft?.rebased && (
        <InfoNote tone="warn">Someone else saved this month. The fields you changed keep your entries; every other field now shows their latest figures. Check them, then save again.</InfoNote>
      )}

      <div className="plr-stat-grid">
        <Stat label="Revenue" value={inr(f.revenue)} foot={<>Estimate {inr(estRevMonth)} · <Diff value={f.revenue - estRevMonth} /></>} />
        <Stat label="Expenses" value={inr(f.totalExp)} foot={<>Estimate {inr(f.monthlyEst)} · <Diff value={f.monthlyEst - f.totalExp} /></>} />
        <Stat label="Profit / Loss" value={inrSigned(f.profit)} tone={f.profit < 0 ? "neg" : ""} foot={`Direct ${inr(f.direct)} · Amortized ${inr(f.amort)}`} />
        <Stat label="Margin" foot={`Target ${S.settings.margins.target}%`}>
          <div className="plr-stat-value md"><MarginChip margin={f.margin} /></div>
        </Stat>
      </div>

      <div className="plr-ef-grid">
        <RevenueSection key={`rev-${k}`} fig={fig} form={form} edit={edit} editable={editable} estimate={estRevMonth} errors={errors} clearError={clearError} />
        <ReimbursementSection key={`rmb-${k}`} fig={fig} form={form} edit={edit} editable={editable} errors={errors} clearError={clearError} />
        <CreditNoteSection key={`cn-${k}`} fig={fig} form={form} edit={edit} editable={editable} errors={errors} clearError={clearError} />
      </div>
      <ExpensesSection key={`cmp-${k}`} site={site} fig={fig} form={form} monthKey={monthKey} edit={edit} editable={editable} errors={errors} clearError={clearError} />
      {(editable || form.notes) && (
        <Card title="Notes" desc="Saved with this month">
          <div className="plr-card-body">
            {editable ? (
              <textarea className={`plr-input ${errors.notes ? "invalid" : ""}`} rows={2} maxLength={2000} value={form.notes} aria-label="Notes for this month"
                onChange={(e) => { const v = e.target.value; edit((x) => (x.notes = v)); clearError("notes"); }} />
            ) : <span className="small">{form.notes}</span>}
            {errors.notes && <div className="plr-field-error" role="alert">{errors.notes}</div>}
          </div>
        </Card>
      )}
      <SpreadsSection site={site} monthKey={monthKey} />
      <ContractSummary site={site} f={f} />
    </>
  );
}

/** Signed difference; red only when unfavourable (negative). */
function Diff({ value }) {
  if (Math.abs(value) < 0.5) return <span className="muted">no difference</span>;
  return <span className={value < 0 ? "neg" : ""}>{inrSigned(value)}</span>;
}

/** Saved / closed state of the month as stored in the P&L database. */
function MonthStatus({ fig }) {
  if (!fig) return <span className="plr-save-meta"><span className="plr-dot" />Not saved yet</span>;
  const when = fig.savedAt ? new Date(fig.savedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : null;
  return (
    <span className="plr-save-meta" title={fig.statusReason ? `Reason: ${fig.statusReason}` : undefined}>
      <span className={`plr-dot ${fig.status === "closed" ? "warn" : "ok"}`} />
      {fig.status === "closed" ? "Closed" : "Open"} · saved{when ? ` ${when}` : ""}{fig.savedByName ? ` by ${fig.savedByName}` : ""} · revision {fig.revision}
    </span>
  );
}

/**
 * Amount entry: shows the typed text, and an error for anything that is not an amount of 0 or
 * more with at most 2 decimals (validation.js). Shows the saved amount as text when not editable.
 */
function AmountInput({ value, text, onText, label, error, editable }) {
  const [local, setLocal] = useState("");
  if (!editable) return <span aria-label={label}>{inr(value)}</span>;
  const msg = error || local;
  return (
    <span className="plr-amount" style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
      <input
        className={`plr-cell-input ${msg ? "invalid" : ""}`}
        inputMode="decimal"
        value={text}
        placeholder="0"
        aria-label={label}
        aria-invalid={!!msg}
        onChange={(e) => {
          const raw = e.target.value;
          setLocal(moneyError(raw));
          onText(raw);
        }}
      />
      {msg && <span className="plr-field-error" role="alert">{msg}</span>}
    </span>
  );
}

function RevenueSection({ fig, form, edit, editable, estimate, errors, clearError }) {
  return (
    <Card title="1. Revenue" desc="Sale revenue billed for the month">
      <table className="plr-table">
        <tbody>
          <tr>
            <td>Sale revenue</td>
            <td className="num"><AmountInput value={fig.saleRevenue} text={form.saleRevenue} editable={editable} label="Sale revenue" error={errors.sale_revenue}
              onText={(v) => { edit((x) => (x.saleRevenue = v)); clearError("sale_revenue"); }} /></td>
          </tr>
          <tr><td className="muted">Monthly estimate</td><td className="num muted">{inr(estimate)}</td></tr>
        </tbody>
        <tfoot>
          <tr><td>Total revenue</td><td className="num">{inr(totalRevenue(fig))}</td></tr>
          <tr><td className="small">vs estimate</td><td className="num small"><Diff value={totalRevenue(fig) - estimate} /></td></tr>
        </tfoot>
      </table>
      <div className="plr-card-body" style={{ padding: "6px 14px 10px" }}>
        <span className="small muted">Total revenue = Sale + Reimbursements − Credit notes</span>
      </div>
    </Card>
  );
}

function ReimbursementSection({ fig, form, edit, editable, errors, clearError }) {
  const list = form.reimbursements;
  return (
    <Card title="2. Reimbursements" desc="Added to revenue">
      <table className="plr-table">
        <tbody>
          {list.map((r, i) => (
            <tr key={r.key}>
              <td>
                {editable ? (
                  <span style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <select className="plr-select-inline" value={r.type} aria-label="Reimbursement type"
                      onChange={(e) => { const v = e.target.value; edit((x) => (x.reimbursements[i].type = v)); }}>
                      {REIMBURSEMENT_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
                    </select>
                    {(r.type === "other" || r.label) && (
                      <input className={`plr-input plr-input-quiet ${errors[`reimbursements.${i}.label`] ? "invalid" : ""}`} value={r.label} maxLength={120}
                        placeholder={r.type === "other" ? "Describe (required)" : "Description"} aria-label="Reimbursement description"
                        aria-invalid={!!errors[`reimbursements.${i}.label`]}
                        onChange={(e) => { const v = e.target.value; edit((x) => (x.reimbursements[i].label = v)); clearError(`reimbursements.${i}.label`); }} />
                    )}
                    {errors[`reimbursements.${i}.label`] && <span className="plr-field-error" role="alert">{errors[`reimbursements.${i}.label`]}</span>}
                  </span>
                ) : <span>{codeLabel(r.type)}{r.label ? ` · ${r.label}` : ""}</span>}
              </td>
              <td className="num"><AmountInput value={fig.reimbursements[i]?.amount} text={r.amount} editable={editable} label={`${codeLabel(r.type)} amount`}
                error={errors[`reimbursements.${i}.amount`]} onText={(v) => { edit((x) => (x.reimbursements[i].amount = v)); clearError(`reimbursements.${i}.amount`); }} /></td>
              <td className="num" style={{ width: 34 }}>
                {editable && <button type="button" className="plr-icon-btn danger" title="Remove line" aria-label={`Remove ${codeLabel(r.type)}`} onClick={() => edit((x) => x.reimbursements.splice(i, 1))}>✕</button>}
              </td>
            </tr>
          ))}
          {!list.length && !editable && <tr><td colSpan={3} className="muted small">No reimbursements for this month.</td></tr>}
          {editable && (
            <tr>
              <td colSpan={3}>
                <select
                  className="plr-select-inline"
                  value=""
                  aria-label="Add reimbursement line"
                  onChange={(e) => { const t = e.target.value; if (t) edit((x) => x.reimbursements.push({ key: `n${++lineSeq}`, type: t, label: "", amount: "" })); }}
                >
                  <option value="">+ Add reimbursement…</option>
                  {REIMBURSEMENT_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
                </select>
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr><td>Total reimbursements</td><td className="num">{inr(totalReimbursements(fig))}</td><td /></tr>
        </tfoot>
      </table>
    </Card>
  );
}

function CreditNoteSection({ fig, form, edit, editable, errors, clearError }) {
  return (
    <Card title="3. Credit notes & deductions" desc="Subtracted from revenue">
      <table className="plr-table">
        <tbody>
          <tr>
            <td>Credit note / deductions</td>
            <td className="num"><AmountInput value={fig.creditNote} text={form.creditNote} editable={editable} label="Credit note" error={errors.credit_note}
              onText={(v) => { edit((x) => (x.creditNote = v)); clearError("credit_note"); }} /></td>
          </tr>
        </tbody>
        <tfoot>
          <tr><td>Total deductions</td><td className="num">{num(fig.creditNote) ? `− ${inr(fig.creditNote)}` : inr(0)}</td></tr>
        </tfoot>
      </table>
    </Card>
  );
}

function ExpensesSection({ site, fig, form, monthKey, edit, editable, errors, clearError }) {
  const { S, update } = usePlr();
  const view = S.ui.enterFigures.view || "monthly";
  const rows = visibleTree(site, S.ui.collapsed);
  const toggle = (id) => update((d) => (d.ui.collapsed[id] = !d.ui.collapsed[id]));
  const monthly = view === "monthly";
  const canType = monthly && editable;
  const saved = (S.figures[site.id] || {})[monthKey];
  /** A retired item takes entries only where this month already has a line for it. */
  const takesEntry = (comp) => !comp.retired || (saved?.actuals && comp.id in saved.actuals) || !!saved?.remarks?.[comp.id];

  const totalEst = monthly ? monthEstimates(site, monthKey).expense : siteDirectBudget(site) + siteSpreadBudget(site);
  const totDirect = monthly ? directActual(site, fig) : cumulativeDirectActual(S, site, monthKey);
  const totAmort = monthly ? amortizedActual(site, monthKey) : cumulativeAmortizedActual(site, monthKey);

  return (
    <Card
      title="4. Expenses"
      desc={canType
        ? `Enter the actual cost of each item for ${monthLabel(monthKey)}. Parent rows add up their items.`
        : monthly ? `Actual cost of each item for ${monthLabel(monthKey)}. Parent rows add up their items.` : "Totals from contract start to this month."}
      actions={
        <div className="plr-seg" role="tablist" aria-label="Expense view">
          <button type="button" role="tab" aria-selected={monthly} className={monthly ? "active" : ""} onClick={() => update((d) => (d.ui.enterFigures.view = "monthly"))}>This month</button>
          <button type="button" role="tab" aria-selected={!monthly} className={!monthly ? "active" : ""} onClick={() => update((d) => (d.ui.enterFigures.view = "contract"))}>Contract to date</button>
        </div>
      }
    >
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">{monthly ? "Estimate / month" : "Contract estimate"}</th>
              <th className="num">{monthly ? "Actual (entered)" : "Actual to date"}</th>
              <th className="num">Amortized</th>
              <th className="num">Total actual</th>
              <th className="num">Difference</th>
              {canType && <th style={{ width: 200 }}>Remarks</th>}
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map(({ comp, depth }) => {
                const isParent = hasChildren(site, comp.id);
                const contractEst = compEstimate(site, comp) + compSpreadTotal(site, comp);
                let est, direct, amort;
                if (monthly) {
                  est = compMonthEstimate(site, comp, monthKey);
                  direct = compActual(site, fig, comp);
                  amort = compAmortized(site, comp, monthKey);
                } else {
                  est = contractEst;
                  direct = cumulativeActualForComp(S, site, comp, monthKey);
                  amort = cumulativeAmortForComp(site, comp, monthKey);
                }
                const total = direct + amort;
                const diff = est - total;
                const entry = canType && !isParent && comp.parentId && takesEntry(comp);
                return (
                  <tr key={comp.id} className={depth === 0 ? "plr-parent-row" : ""}>
                    <td>
                      <TreeLabel depth={depth} isParent={isParent} collapsed={!!S.ui.collapsed[comp.id]} onToggle={() => toggle(comp.id)}>
                        <span className={isParent ? "strong" : ""}>{comp.name}</span>
                        {comp.retired && <span className="plr-pill muted" style={{ marginLeft: 6 }}>Retired</span>}
                        {monthly && !canType && form.remarks?.[comp.id] && <span className="plr-sub-inline" title="Remark saved with this month">{form.remarks[comp.id]}</span>}
                      </TreeLabel>
                    </td>
                    <td className="num muted">{inrSigned(est)}</td>
                    <td className="num">
                      {entry ? (
                        <AmountInput value={direct} text={form.actuals[comp.id] ?? ""} editable label={`${comp.name} actual`} error={errors[`expenses.${comp.id}`]}
                          onText={(v) => { edit((x) => (x.actuals[comp.id] = v)); clearError(`expenses.${comp.id}`); }} />
                      ) : (
                        <span className={isParent ? "strong" : ""}>{inr(direct)}</span>
                      )}
                    </td>
                    <td className="num">{amort ? inr(amort) : <span className="muted">—</span>}</td>
                    <td className="num strong">{inr(total)}</td>
                    <td className="num" title={diff < 0 ? "Over estimate" : "Within estimate"}><Diff value={diff} /></td>
                    {canType && (
                      <td>
                        {entry && (
                          <input className={`plr-input plr-input-quiet ${errors[`expenses.${comp.id}.remarks`] ? "invalid" : ""}`} value={form.remarks?.[comp.id] ?? ""} maxLength={500}
                            placeholder="Remark" aria-label={`${comp.name} remark`}
                            onChange={(e) => { const v = e.target.value; edit((x) => (x.remarks[comp.id] = v)); clearError(`expenses.${comp.id}.remarks`); }} />
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            ) : (
              <tr><td colSpan={canType ? 7 : 6}><Empty title="No components">This contract has no components.</Empty></td></tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td>Total expenses</td>
              <td className="num">{inr(totalEst)}</td>
              <td className="num">{inr(totDirect)}</td>
              <td className="num">{inr(totAmort)}</td>
              <td className="num">{inr(totDirect + totAmort)}</td>
              <td className="num"><Diff value={totalEst - totDirect - totAmort} /></td>
              {canType && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="plr-card-body" style={{ padding: "6px 14px 10px" }}>
        <span className="small muted">Difference = estimate − total actual. A negative (red) amount means the item is over its estimate.</span>
      </div>
    </Card>
  );
}

function SpreadsSection({ site, monthKey }) {
  const active = (site.spreads || []).filter((sp) => spreadAmountFor(sp, monthKey) !== 0);
  if (!active.length) return null;
  return (
    <Card title="Amortized costs this month" desc="Added automatically from the spreads of this contract">
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead><tr><th>Expense</th><th>Charged to</th><th className="num">Total</th><th className="num">Months</th><th className="num">This month</th></tr></thead>
          <tbody>
            {active.map((sp) => {
              const comp = site.components.find((c) => c.id === sp.componentId);
              return (
                <tr key={sp.id}>
                  <td>{sp.expenseHead}{sp.notes && <span className="plr-sub-line">{sp.notes}</span>}</td>
                  <td>{comp ? comp.name : "—"}</td>
                  <td className="num">{inr(sp.totalAmount)}</td>
                  <td className="num">{sp.months}</td>
                  <td className="num">{inr(spreadAmountFor(sp, monthKey))}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot><tr><td>Total amortized</td><td /><td /><td /><td className="num">{inr(amortizedActual(site, monthKey))}</td></tr></tfoot>
        </table>
      </div>
    </Card>
  );
}

function ContractSummary({ site, f }) {
  return (
    <Card title="Contract to date" desc={`From ${monthLabel(site.startMonth)} to the selected month`}>
      <div className="plr-stat-grid" style={{ border: 0, borderRadius: 0 }}>
        <Stat label="Contract budget" value={inr(f.totalBudget)} foot={`Direct ${inr(f.directBudget)} · Spreads ${inr(f.spreadBudget)}`} />
        <Stat label="Spent to date" value={inr(f.ctdTotal)} foot={`Direct ${inr(f.ctdDirect)} · Amortized ${inr(f.ctdAmort)}`} />
        <Stat label="Budget remaining" value={inrSigned(f.contractVariance)} tone={f.contractVariance < 0 ? "neg" : ""} />
        <Stat label="Estimated revenue" value={inr(f.estRev)} />
        <Stat label="Estimated profit" value={inrSigned(f.estProfit)} tone={f.estProfit < 0 ? "neg" : ""} foot={<MarginChip margin={f.estMargin} />} />
      </div>
      <div className="plr-card-body" style={{ paddingTop: 4 }}>
        <details className="calc-note" style={{ marginTop: 0 }}>
          <summary>How these figures are calculated</summary>
          <ul>
            <li><b>Revenue</b> = Sale + Reimbursements − Credit notes</li>
            <li><b>Parent amounts</b> = sum of their items (no double counting)</li>
            <li><b>Expenses</b> = Direct actuals entered + Amortized spread costs for the month</li>
            <li><b>Profit</b> = Revenue − Expenses · <b>Margin</b> = Profit ÷ Revenue × 100</li>
            <li><b>Monthly estimate</b> = estimates of the budget version in force that month + that month’s amortized costs</li>
            <li><b>Budget remaining</b> = Contract budget − spent to date</li>
            <li>Saved totals are computed by the database in exact decimals; the page shows them rounded to whole rupees.</li>
          </ul>
        </details>
      </div>
    </Card>
  );
}
