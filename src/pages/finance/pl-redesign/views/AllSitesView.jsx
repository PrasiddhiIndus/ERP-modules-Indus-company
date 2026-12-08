import React from "react";
import { SITE_STATUSES } from "../mockData";
import { figFor, financialSummary, inr } from "../calc";
import { Card, Empty, MarginChip, PageHead, SiteStatusPill, usePlr } from "../ui";
import { SiteModal } from "../modals";

export function SiteFilters({ count, total }) {
  const { S, update } = usePlr();
  const { search, status } = S.ui.siteSetup;
  return (
    <>
      <input
        className="plr-input"
        style={{ maxWidth: 320 }}
        placeholder="Search name, client, contract, code, location…"
        value={search}
        onChange={(e) => {
          const val = e.target.value;
          update((d) => (d.ui.siteSetup.search = val));
        }}
        aria-label="Search sites"
      />
      <select
        className="plr-input"
        style={{ maxWidth: 170 }}
        value={status}
        onChange={(e) => {
          const val = e.target.value;
          update((d) => (d.ui.siteSetup.status = val));
        }}
        aria-label="Filter by status"
      >
        {["All", ...SITE_STATUSES].map((s) => (
          <option key={s} value={s}>{s === "All" ? "All statuses" : s}</option>
        ))}
      </select>
      {count != null && (
        <>
          <div className="spacer" />
          <span className="small muted">{count} of {total} sites</span>
        </>
      )}
    </>
  );
}

export function matchesSiteFilter(S, s) {
  const q = S.ui.siteSetup.search.trim().toLowerCase();
  const st = S.ui.siteSetup.status;
  const hay = `${s.name} ${s.client} ${s.contractNo} ${s.code} ${s.location}`.toLowerCase();
  return (!q || hay.includes(q)) && (st === "All" || s.status === st);
}

export default function AllSitesView() {
  const { S, update, toast, openModal, openWorkspace, openSetup } = usePlr();
  const latestByGroup = new Map();
  S.sites.forEach((s) => {
    const g = s.siteGroup || s.id;
    const cur = latestByGroup.get(g);
    if (!cur || (s.version || 1) > (cur.version || 1)) latestByGroup.set(g, s);
  });
  const list = Array.from(latestByGroup.values()).filter((s) => matchesSiteFilter(S, s));
  const month = S.ui.enterFigures.month;

  const toggleActive = (id) => {
    const cur = S.sites.find((s) => s.id === id);
    if (!cur) return;
    const nowActive = cur.active === false;
    update((d) => {
      const site = d.sites.find((s) => s.id === id);
      if (site) site.active = nowActive;
    });
    toast(`Site ${nowActive ? "activated" : "deactivated"}.`, "info");
  };

  return (
    <>
      <PageHead title="All Sites" sub="Latest version per site group. Open a site's workspace or configure its setup.">
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => openModal(<SiteModal />)}>+ Add New Site</button>
      </PageHead>
      <Card>
        <div className="plr-card-head">
          <SiteFilters count={list.length} total={latestByGroup.size} />
        </div>
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr>
                <th>Site</th><th>Type</th><th>Contract</th><th>Status</th><th className="num">Budget (₹)</th><th className="num">Revenue (₹)</th><th>Margin</th><th>Activation</th><th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.length ? (
                list.map((site) => {
                  const f = financialSummary(S, site, figFor(S, site.id, month), month);
                  const active = site.active !== false;
                  return (
                    <tr key={site.id}>
                      <td><div className="strong">{site.name}</div><div className="small muted">{site.code} · v{site.version}</div></td>
                      <td className="small">{site.siteType}</td>
                      <td className="small">{site.contractNo}<div className="muted">{site.contractStart} → {site.contractEnd}</div></td>
                      <td><SiteStatusPill status={site.status} /></td>
                      <td className="num">{inr(f.totalBudget)}</td>
                      <td className="num">{inr(f.revenue)}</td>
                      <td><MarginChip margin={f.margin} /></td>
                      <td>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                          <input type="checkbox" checked={active} onChange={() => toggleActive(site.id)} />
                          {active ? <span className="plr-pill ok">Active</span> : <span className="plr-pill muted">Inactive</span>}
                        </label>
                      </td>
                      <td className="num">
                        <span className="plr-row-actions">
                          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openWorkspace(site.id)}>Workspace</button>
                          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openSetup(site.id)}>Setup</button>
                        </span>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr><td colSpan={9}><Empty title="No sites match">Try a different search or status.</Empty></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
