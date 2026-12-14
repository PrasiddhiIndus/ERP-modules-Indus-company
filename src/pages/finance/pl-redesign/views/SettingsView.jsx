/**
 * Settings — margin thresholds (finance.pnl_settings), the signed-in user's P&L access and, for
 * P&L administrators, who has P&L access (finance.pnl_list_access) with module-wide grants and
 * per-site access. Page access itself (the `pnl` key) is given in User Management, not here.
 */
import React, { useEffect, useMemo, useState } from "react";
import { ADMIN_ONLY_TITLE, Card, InfoNote, MarginChip, PageHead, RO_TITLE, usePlr, useReadOnly } from "../ui";
import { marginsError } from "../validation";
import { marginsFormOf } from "../forms";

const GRANTS = [["", "No module-wide grant"], ["all_sites_view", "View all sites"], ["all_sites_edit", "Edit all sites"], ["administer", "Administer P&L"]];

export default function SettingsView() {
  const { S } = usePlr();
  const ro = useReadOnly();
  const u = S.user;
  return (
    <>
      <PageHead title="Settings" sub="Margin thresholds and P&L access, as stored in the P&L database." />
      <div className="plr-settings-grid">
        <MarginsCard />
        <Card title="Your P&L access" desc="Decided by the P&L database for your login">
          <div className="plr-card-body">
            <div className="plr-field"><label htmlFor="plrMyRole">Role</label><input id="plrMyRole" className="plr-input" value={u.role} readOnly /></div>
            <div className="plr-field"><label htmlFor="plrMyScope">Sites</label><input id="plrMyScope" className="plr-input" value={u.scope} readOnly /></div>
            <div className="plr-field">
              <label>Can</label>
              <div className="plr-perm-list">
                <span className={`plr-perm-item ${u.hasAccess ? "on" : ""}`}>{u.hasAccess ? "✓ " : ""}Open P&amp;L</span>
                <span className={`plr-perm-item ${u.isAdmin ? "on" : ""}`}>{u.isAdmin ? "✓ " : ""}Administer P&amp;L</span>
                <span className={`plr-perm-item ${u.canCreateSites ? "on" : ""}`}>{u.canCreateSites ? "✓ " : ""}Create sites</span>
              </div>
              <div className="hint">Page access is given with the P&amp;L permission (pnl, pnl.fire or pnl.safety) in User Management; which sites you see and edit is set below by a P&amp;L administrator.</div>
            </div>
          </div>
        </Card>

        {u.isAdmin && !ro && <AccessCard />}

        <Card className="full" title={ro ? "Testing status" : "How it works"} desc={ro ? "What works on these pages today" : "Calculation rules"}>
          <div className="plr-card-body">
            {ro && (
              <InfoNote tone="bad" icon="🔒" style={{ marginTop: 0 }}>
                <b>Read-only.</b> Every page reads live data from the P&amp;L database, limited to the sites you may see. Creating sites and contracts, editing components and budgets, saving monthly figures, closing or reopening months, spreads, settings and access changes are all switched off. Site Ledger is not affected and remains the P&amp;L of record.
              </InfoNote>
            )}
            <details className="calc-note" open>
              <summary>How the figures are calculated</summary>
              <ul>
                <li><b>Revenue</b> = Sale + Reimbursements − Credit notes</li>
                <li><b>Expenses</b> = Direct figures saved for the month + amortized installments for the month</li>
                <li><b>Monthly estimate</b> = the budget version in force that month (its revenue and component estimates) + that month’s amortized costs</li>
                <li><b>Profit</b> = Revenue − Expenses · <b>Margin</b> = Profit ÷ Revenue × 100</li>
                <li>Amounts are stored and totalled by the database in exact decimals (2 places); spreads put the rounding difference in the last installment.</li>
              </ul>
            </details>
          </div>
        </Card>
      </div>
    </>
  );
}

function MarginsCard() {
  const { S, perform, update } = usePlr();
  const ro = useReadOnly();
  const m = S.settings.margins;
  const block = ro ? RO_TITLE : S.user.isAdmin ? null : ADMIN_ONLY_TITLE;
  // null = showing the saved margins; once edited, the form keeps the version it started from,
  // so a change by another administrator in between is a conflict on Save (forms.marginsFormOf).
  const [edit, setEdit] = useState(null);
  const cur = edit || marginsFormOf(S.settings);
  const { target, warning } = cur;
  const setTarget = (v) => setEdit({ ...cur, target: v });
  const setWarning = (v) => setEdit({ ...cur, warning: v });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = Number(target) !== m.target || Number(warning) !== m.warning;
  // Edited margins count as unsaved entries (leaving the page asks first).
  const editing = !!edit && changed;
  useEffect(() => {
    if (S.ui.dirty !== editing) update((d) => (d.ui.dirty = editing));
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => update((d) => (d.ui.dirty = false)), []); // eslint-disable-line react-hooks/exhaustive-deps
  const t = Number(target);
  const w = Number(warning);
  const valid = !marginsError(target, warning);

  const save = async () => {
    const e = marginsError(target, warning);
    setErr(e);
    if (e) return;
    setBusy(true);
    const res = await perform((a) => a.updateMargins(cur.rowVersion, target, warning), {
      success: "Margins saved.", key: "margins", onDiscard: () => setEdit(null),
    });
    setBusy(false);
    if (res.ok) setEdit(null);
    else if (res.error?.kind === "validation") setErr(res.error.message);
  };
  const input = (id, value, set, label) => (
    <input id={id} className={`plr-input ${err ? "invalid" : ""}`} inputMode="decimal" value={block ? String(label === "t" ? m.target : m.warning) : value}
      onChange={(e) => { set(e.target.value); setErr(""); }} disabled={!!block || busy} data-ro={block ? "" : undefined} title={block || undefined} aria-invalid={!!err} />
  );
  return (
    <Card title="Margin Settings" desc="Thresholds used to classify performance on every page">
      <div className="plr-card-body">
        <div className="plr-field">
          <label htmlFor="plrSetTarget">Target Margin (%)</label>
          {input("plrSetTarget", target, setTarget, "t")}
          <div className="hint">Sites at or above this are “On Target”.</div>
        </div>
        <div className="plr-field">
          <label htmlFor="plrSetWarning">Warning Margin (%)</label>
          {input("plrSetWarning", warning, setWarning, "w")}
          {err ? <div className="plr-field-error" role="alert">{err}</div> : <div className="hint">Sites between warning and target are “Warning”. Below warning is “Below Warning”.</div>}
        </div>
        <div className="plr-field">
          <label>Preview</label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <MarginChip margin={valid && !block ? t : m.target} />
            <MarginChip margin={valid && !block ? (t + w) / 2 : (m.target + m.warning) / 2} />
            <MarginChip margin={valid && !block ? w - 1 : m.warning - 1} />
          </div>
          {!block && changed && <div className="hint">The preview uses the new values; pages use them after saving.</div>}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="plr-btn" onClick={() => { setEdit({ ...cur, target: "12", warning: "8" }); setErr(""); }} disabled={!!block || busy} data-ro={block ? "" : undefined} title={block || "Fill in 12% / 8%"}>Reset Defaults</button>
          <button type="button" className="plr-btn plr-btn-primary" onClick={save} disabled={!!block || busy || !changed} data-ro={block ? "" : undefined} title={block || undefined}>
            {busy ? <><span className="plr-spinner" />Saving…</> : "Save Margins"}
          </button>
        </div>
      </div>
    </Card>
  );
}

/** Administrators: module-wide grants and per-site access. Lists people who have any P&L access; search finds anyone. */
function AccessCard() {
  const { S, perform, confirm } = usePlr();
  const [q, setQ] = useState("");
  const [busyKey, setBusyKey] = useState(null);
  const [siteFor, setSiteFor] = useState({});
  const list = S.live?.access || [];
  const sites = S.live?.siteRows || [];
  const siteName = (id) => sites.find((s) => s.id === id)?.name || "Site";
  const query = q.trim().toLowerCase();
  const shown = useMemo(() => list.filter((r) => (query
    ? `${r.display_name} ${r.email || ""} ${r.erp_role || ""}`.toLowerCase().includes(query)
    : r.has_page_key || r.grant_scope || (r.site_access || []).length)).slice(0, 100), [list, query]);

  const run = async (key, fn, success) => {
    setBusyKey(key);
    await perform(fn, { success, key });
    setBusyKey(null);
  };
  const setGrant = async (r, scope) => {
    if (scope === "administer" && !(await confirm(`${r.display_name} will be able to change settings, close months and manage P&L access.`, { title: "Make P&L administrator?", confirmText: "Grant" }))) return;
    run(`grant:${r.user_id}`, (a) => a.setAccessGrant(r.user_id, scope || null, null), scope ? "Access updated." : "Module-wide grant removed.");
  };
  const setSite = (r, siteId, level) => run(`site:${r.user_id}:${siteId}`, (a) => a.setSiteAccess(r.user_id, siteId, level), level ? "Site access updated." : "Site access removed.");

  return (
    <Card className="full" title="P&L access" desc="Module-wide grants and per-site access. A person also needs the P&L permission in User Management to open this page.">
      <div className="plr-card-body">
        <input className="plr-input" style={{ maxWidth: 320 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people by name, email or role" aria-label="Search people" />
      </div>
      <div className="plr-table-wrap">
        <table className="plr-table">
          <thead><tr><th>Person</th><th>P&amp;L permission</th><th>Module-wide</th><th>Sites</th></tr></thead>
          <tbody>
            {shown.length ? shown.map((r) => (
              <tr key={r.user_id}>
                <td><span className="strong">{r.display_name}</span><span className="plr-sub-line">{r.email || "—"}{r.erp_role ? ` · ${r.erp_role}` : ""}</span></td>
                <td>{r.has_page_key ? <span className="plr-pill ok">Yes</span> : <span className="plr-pill muted" title="Give it in User Management">No</span>}</td>
                <td>
                  <select className="plr-input" value={r.grant_scope || ""} disabled={busyKey === `grant:${r.user_id}`} aria-label={`Module-wide access of ${r.display_name}`}
                    onChange={(e) => setGrant(r, e.target.value)}>
                    {GRANTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </td>
                <td style={{ whiteSpace: "normal" }}>
                  {(r.site_access || []).map((a) => (
                    <span key={a.site_id} className="plr-site-chip" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                      {siteName(a.site_id)} · {a.access_level === "edit" ? "Edit" : "View"}
                      <button type="button" className="plr-btn-link" aria-label={`Remove ${siteName(a.site_id)} access of ${r.display_name}`}
                        disabled={busyKey === `site:${r.user_id}:${a.site_id}`} onClick={() => setSite(r, a.site_id, null)}>✕</button>
                    </span>
                  ))}
                  <span style={{ display: "inline-flex", gap: 4 }}>
                    <select className="plr-select-inline" value={siteFor[r.user_id] || ""} aria-label={`Site to give ${r.display_name}`}
                      onChange={(e) => setSiteFor((x) => ({ ...x, [r.user_id]: e.target.value }))}>
                      <option value="">+ Site…</option>
                      {sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
                    </select>
                    {siteFor[r.user_id] && (
                      <>
                        <button type="button" className="plr-btn plr-btn-sm" onClick={() => setSite(r, siteFor[r.user_id], "view")}>View</button>
                        <button type="button" className="plr-btn plr-btn-sm" onClick={() => setSite(r, siteFor[r.user_id], "edit")}>Edit</button>
                      </>
                    )}
                  </span>
                </td>
              </tr>
            )) : (
              <tr><td colSpan={4} className="muted small" style={{ padding: 14 }}>{query ? "Nobody matches." : "Nobody has P&L access yet. Search for a person to give access."}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
