import React, { useState } from "react";
import { num } from "../calc";
import { Card, InfoNote, MarginChip, PageHead, usePlr } from "../ui";

const PERM_LABELS = { finance: "Finance Access", finance_pl: "Finance P&L", fire_safety: "Fire/Safety Scope", site_access: "Site-level", super_admin: "Super Admin" };

export default function SettingsView() {
  const { S, update, toast, resetDemo } = usePlr();
  const m = S.settings.margins;
  const [target, setTarget] = useState(String(m.target));
  const [warning, setWarning] = useState(String(m.warning));
  const t = num(target);
  const w = num(warning);

  const save = () => {
    if (t <= 0 || w < 0 || w >= t) return toast("Warning must be ≥ 0 and less than Target.", "error");
    update((d) => (d.settings.margins = { target: t, warning: w }));
    toast("Margin settings saved (prototype only).");
  };
  const reset = () => {
    setTarget("12");
    setWarning("8");
    update((d) => (d.settings.margins = { target: 12, warning: 8 }));
    toast("Margins reset.");
  };

  return (
    <>
      <PageHead title="Settings" sub="Margin thresholds, permissions, and prototype notes. These settings apply only to this redesign prototype." />
      <div className="plr-settings-grid">
        <Card title="Margin Settings" desc="Thresholds used to classify performance">
          <div className="plr-card-body">
            <div className="plr-field">
              <label htmlFor="plrSetTarget">Target Margin (%)</label>
              <input id="plrSetTarget" className="plr-input" type="number" min="0" max="100" step="0.5" value={target} onChange={(e) => setTarget(e.target.value)} />
              <div className="hint">Sites at or above this are “On Target”. Default 12%.</div>
            </div>
            <div className="plr-field">
              <label htmlFor="plrSetWarning">Warning Margin (%)</label>
              <input id="plrSetWarning" className="plr-input" type="number" min="0" max="100" step="0.5" value={warning} onChange={(e) => setWarning(e.target.value)} />
              <div className="hint">Sites between warning and target are “Warning”. Below warning is “Below Warning”. Default 8%.</div>
            </div>
            <div className="plr-field">
              <label>Preview (saved thresholds)</label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <MarginChip margin={m.target} />
                <MarginChip margin={(m.target + m.warning) / 2} />
                <MarginChip margin={m.warning - 1} />
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="plr-btn" onClick={reset}>Reset Defaults</button>
              <button type="button" className="plr-btn plr-btn-primary" onClick={save}>Save Margins</button>
            </div>
          </div>
        </Card>

        <Card title="Permissions (Demo)" desc="Existing access concepts — not enforced in prototype">
          <div className="plr-card-body">
            <div className="plr-field"><label>Role</label><input className="plr-input" value={`${S.user.role} (demo)`} readOnly /></div>
            <div className="plr-field"><label>Scope</label><input className="plr-input" value={S.user.scope} readOnly /></div>
            <div className="plr-field">
              <label>Permissions</label>
              <div className="plr-perm-list">
                {Object.keys(PERM_LABELS).map((p) => {
                  const on = S.user.permissions.includes(p);
                  return <span key={p} className={`plr-perm-item ${on ? "on" : ""}`}>{on ? "✓ " : ""}{PERM_LABELS[p]}</span>;
                })}
              </div>
              <div className="hint">Super Admin implies unrestricted access. Real access rules are enforced by the ERP auth layer and User Management — this card does not read or change them.</div>
            </div>
            <InfoNote icon="🔒" style={{ marginTop: 0 }}>Permission checks are not enforced in this prototype. Access to this page follows your existing Finance P&amp;L access.</InfoNote>
          </div>
        </Card>

        <Card className="full" title="Prototype Notes & Gap Analysis Response" desc="What this prototype is and isn't">
          <div className="plr-card-body">
            <InfoNote tone="bad" icon="🚫" style={{ marginTop: 0 }}>
              <b>This is a UX + calculation reference, not a system of record.</b> It runs on mock data kept in this browser only. There is no backend, no audit log, no multi-user concurrency, and nothing is written to the ERP database. The current P&amp;L module is unchanged.
            </InfoNote>
            <details className="calc-note" open>
              <summary>Gaps addressed in this version</summary>
              <ul>
                <li><b>Operational heads</b> — mock data uses ERP-aligned cost heads (Manpower, Facilities, Vehicle, Safety, Admin) rather than BOQ components.</li>
                <li><b>Spreads linked to heads</b> — each spread is bound to a child component; amortized amounts land on the correct cost line.</li>
                <li><b>Direct vs amortized vs total</b> — Section B separates them; Summary has separate Monthly and Contract P&amp;L sections.</li>
                <li><b>Monthly vs Contract-to-Date</b> — Section B has a toggle; variance is meaningful in both views.</li>
                <li><b>Budget versions with effectiveFrom</b> — history entries carry an effective month.</li>
                <li><b>Site versioning</b> — siteGroup + version + “Renew Contract” action.</li>
                <li><b>Report presets</b> — Portfolio P&amp;L, I&amp;E, BvA, Monthly Trend, Expense by Head, Underperforming, Spread Schedule, Data Entry Status.</li>
              </ul>
            </details>
            <details className="calc-note">
              <summary>Known limitations (from gap analysis)</summary>
              <ul>
                <li>Browser storage is prototype-only. No real concurrency control. The “Simulate Conflict” button is a UI demo only.</li>
                <li>Permissions are displayed but not enforced.</li>
                <li>Budget versions are snapshots; the calculation uses live estimates, not versioned snapshots. In production, estimates should be versioned per effective month.</li>
                <li>The historical SQL reporting layer used a different expense roll-up than the frontend. This prototype uses the documented frontend model and does not hide the discrepancy.</li>
                <li>Site versioning creates a new site record; in production, contracts and renewals should be transactional.</li>
              </ul>
            </details>
            <details className="calc-note">
              <summary>What this prototype is useful for</summary>
              <ul>
                <li>Demonstrating Direct vs Amortized vs Total Recognized in one view.</li>
                <li>In-app formula help and calculation transparency.</li>
                <li>FY-centric month picker.</li>
                <li>Operational head taxonomy (Manpower, Facilities, etc.) as the primary P&amp;L structure.</li>
                <li>Spread-by-head allocation and per-month recognition.</li>
                <li>Report preset UX (Portfolio, I&amp;E, BvA, Trend, Expense by Head, Underperforming, Spread Schedule, Data Entry Status).</li>
              </ul>
            </details>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
              <button type="button" className="plr-btn plr-btn-danger" onClick={resetDemo}>Reset prototype mock data</button>
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}
