import React from "react";
import { SITE_STATUSES } from "../liveModel";
import { figFor, financialSummary, inr, monthLabel } from "../calc";
import { Card, Empty, InfoNote, MarginChip, NO_EDIT_TITLE, PageHead, RO_TITLE, SiteStatusPill, usePlr, useReadOnly } from "../ui";
import { ContractModal, SiteModal } from "../modals";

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
  const { S, perform, openModal, openWorkspace, openSetup } = usePlr();
  const ro = useReadOnly();
  const noContract = S.live?.sitesWithoutContract || [];
  const latestByGroup = new Map();
  S.sites.forEach((s) => {
    const g = s.siteGroup || s.id;
    const cur = latestByGroup.get(g);
    if (!cur || (s.version || 1) > (cur.version || 1)) latestByGroup.set(g, s);
  });
  const list = Array.from(latestByGroup.values()).filter((s) => matchesSiteFilter(S, s));
  const month = S.ui.enterFigures.month;

  const createBlock = ro ? RO_TITLE : S.user.canCreateSites ? null : "Only P&L administrators and users with all-sites edit access can add sites.";
  const siteRowOf = (rec) => S.live?.siteRows?.find((r) => r.id === rec.siteId);
  /** Activate / deactivate the site (all its contracts), saved at once. */
  const toggleActive = (rec) => {
    const row = siteRowOf(rec);
    if (!row || ro || !rec.canEdit) return;
    const nowActive = !row.active;
    perform((a) => a.setSiteActive(row, nowActive), { success: `Site ${nowActive ? "activated" : "deactivated"}.`, key: `active:${row.id}` });
  };

  return (
    <>
      <PageHead title="Sites" sub={`Latest contract version of each site · figures for ${monthLabel(month)}`}>
        <button type="button" className="plr-btn plr-btn-primary" onClick={() => openModal(<SiteModal />)} disabled={!!createBlock} data-ro={createBlock ? "" : undefined} title={createBlock || undefined}>+ Add Site</button>
      </PageHead>
      <Card>
        <div className="plr-card-head">
          <SiteFilters count={list.length} total={latestByGroup.size} />
        </div>
        <div className="plr-table-wrap">
          <table className="plr-table">
            <thead>
              <tr>
                <th>Site</th><th>Contract</th><th>Status</th><th className="num">Contract Budget</th><th className="num">Revenue</th><th>Margin</th><th>Active</th><th />
              </tr>
            </thead>
            <tbody>
              {list.length ? (
                list.map((site) => {
                  const f = financialSummary(S, site, figFor(S, site.id, month), month);
                  const active = site.active !== false;
                  const block = ro ? RO_TITLE : site.canEdit ? null : NO_EDIT_TITLE;
                  return (
                    <tr key={site.id}>
                      <td><span className="strong">{site.name}</span><span className="plr-sub-line">{site.code} · v{site.version} · {site.client} · {site.siteType}</span></td>
                      <td className="small">{site.contractNo}<span className="plr-sub-line">{monthLabel(site.startMonth)} → {monthLabel(site.endMonth)}</span></td>
                      <td><SiteStatusPill status={site.status} /></td>
                      <td className="num">{inr(f.totalBudget)}</td>
                      <td className="num">{(S.figures[site.id] || {})[month] ? inr(f.revenue) : <span className="muted">—</span>}</td>
                      <td>{(S.figures[site.id] || {})[month] ? <MarginChip margin={f.margin} /> : <span className="muted small">No figures</span>}</td>
                      <td>
                        <input type="checkbox" checked={active} onChange={() => toggleActive(site)} disabled={!!block} data-ro={block ? "" : undefined} aria-label={`${site.name} active`} title={block || (active ? "Active — untick to deactivate" : "Inactive — tick to activate")} />
                      </td>
                      <td className="num">
                        <span className="plr-row-actions">
                          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openWorkspace(site.id)}>Open</button>
                          <button type="button" className="plr-btn plr-btn-sm" onClick={() => openSetup(site.id)}>Setup</button>
                        </span>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr><td colSpan={8}><Empty title={latestByGroup.size ? "No sites match" : "No P&L contracts yet"}>{latestByGroup.size ? "Try a different search or status." : "Sites appear here once they have a contract."}</Empty></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      {noContract.length > 0 && (
        <InfoNote tone="info" icon="ℹ️">
          {noContract.length} site(s) have no contract yet and are not listed:{" "}
          {noContract.map((x, i) => (
            <React.Fragment key={x.id}>
              {i > 0 && ", "}
              {x.name} ({x.code}){!ro && x.canEdit && (
                <> — <button type="button" className="plr-btn-link" onClick={() => openModal(<ContractModal siteId={x.id} siteName={x.name} />)}>add contract</button></>
              )}
            </React.Fragment>
          ))}.
        </InfoNote>
      )}
    </>
  );
}
