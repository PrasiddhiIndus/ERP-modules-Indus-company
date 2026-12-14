import React, { useMemo, useState } from "react";
import { childrenOf, componentHasFigures, flattenTree } from "../calc";
import { ADMIN_ONLY_TITLE, Card, Empty, InfoNote, NO_EDIT_TITLE, PageHead, RO_TITLE, Stat, usePlr, useReadOnly } from "../ui";
import { AddComponentModal, LibraryComponentModal, RenameComponentModal } from "../modals";
import { downloadCsv } from "../analysis";

/**
 * Library usage: for every reusable component, where it is a parent or child, and at which sites it
 * is active or retired (soft-removed).
 */
function libraryUsage(S) {
  const byLib = new Map((S.library || []).map((l) => [l.id, {
    lib: l,
    parents: new Set(l.defaultParentName ? [l.defaultParentName] : []),
    roleParent: l.kind === "parent",
    active: [],
    retired: [],
  }]));
  S.sites.forEach((site) => {
    site.components.forEach((c) => {
      const u = byLib.get(c.libId);
      if (!u) return;
      if (!c.parentId) u.roleParent = true;
      else {
        const p = site.components.find((x) => x.id === c.parentId);
        if (p) u.parents.add(p.name);
      }
      const bucket = c.retired || c.removed ? u.retired : u.active;
      if (!bucket.some((x) => x.site.id === site.id)) bucket.push({ site, comp: c });
    });
  });
  return [...byLib.values()];
}

/** Components — reusable parent / child library and site-wise activation. */
export default function ComponentsView() {
  const { S, toast, openSetup, openModal, confirm, perform } = usePlr();
  const ro = useReadOnly();
  const [mode, setMode] = useState("library");
  const [query, setQuery] = useState("");
  const [usage, setUsage] = useState("all");
  const [siteId, setSiteId] = useState(S.sites[0]?.id || "");

  const all = useMemo(() => libraryUsage(S), [S]);
  const q = query.trim().toLowerCase();
  const match = (u) => (!q || u.lib.name.toLowerCase().includes(q))
    && (usage === "all" || (usage === "used" && u.active.length) || (usage === "unused" && !u.active.length) || (usage === "retired" && u.retired.length));
  const parents = all.filter((u) => u.roleParent);
  const childrenUnder = (name) => all.filter((u) => !u.roleParent && u.parents.has(name));

  const adminBlock = ro ? RO_TITLE : S.user.isAdmin ? null : ADMIN_ONLY_TITLE;
  const createBlock = ro ? RO_TITLE : S.user.isAdmin || S.sites.some((x) => x.canEdit) ? null : NO_EDIT_TITLE;
  const btn = (block, title) => ({ disabled: !!block, "data-ro": block ? "" : undefined, title: block || title });

  /** Retire or restore a component of one contract (saved at once). Retiring also retires its items. */
  const setRetired = async (sid, compId, retired) => {
    const site = S.sites.find((s) => s.id === sid);
    const comp = site?.components.find((c) => c.id === compId);
    if (!comp || ro || !site.canEdit) return;
    if (retired) {
      const kids = childrenOf(site, compId);
      const hasFig = componentHasFigures(S, sid, compId) || kids.some((k) => componentHasFigures(S, sid, k.id));
      const msg = `${kids.length ? `Its ${kids.length} item(s) will be retired too. ` : ""}${hasFig ? "It has monthly figures — they are kept." : "It can be restored later."}`;
      if (!(await confirm(msg, { title: `Retire “${comp.name}” at ${site.name}?`, confirmText: "Retire", danger: true }))) return;
    }
    perform((a) => (retired ? a.retireComponent(site, compId) : a.restoreComponent(site, compId)), {
      success: retired ? `${comp.name} retired at ${site.name}. Figures kept.` : `${comp.name} restored at ${site.name}.`,
      key: `comp:${compId}`,
    });
  };
  const setLibActive = (lib, active) =>
    perform((a) => a.setLibraryActive(lib, active), { success: active ? `${lib.name} is offered again.` : `${lib.name} is no longer offered for new contracts.`, key: `lib:${lib.id}` });

  const exportCsv = () => {
    downloadCsv("component-library", [
      ["Component", "Role", "Parent(s)", "Active at", "Retired at"],
      ...all.map((u) => [u.lib.name, u.roleParent ? "Parent" : "Child", [...u.parents].join("; "), u.active.map((x) => x.site.name).join("; "), u.retired.map((x) => x.site.name).join("; ")]),
    ]);
    toast("Component library exported as CSV.");
  };

  const Row = ({ u, depth }) => (
    <tr className={depth === 0 ? "plr-parent-row" : ""}>
      <td style={{ paddingLeft: 12 + depth * 24 }}>{u.lib.name}</td>
      <td><span className={`plr-tag ${depth ? "child" : ""}`}>{depth ? "Child" : "Parent"}</span></td>
      <td className="num">{u.active.length}</td>
      <td style={{ whiteSpace: "normal" }}>
        {u.active.length ? u.active.map((x) => (
          <button key={x.site.id} type="button" className="plr-site-chip" title={`Open ${x.site.name} in Site Setup`} onClick={() => openSetup(x.site.id)}>{x.site.name}</button>
        )) : <span className="muted">Not used</span>}
      </td>
      <td style={{ whiteSpace: "normal" }}>
        {u.retired.length ? u.retired.map((x) => (
          <button key={x.site.id} type="button" className="plr-site-chip retired" title={`Retired at ${x.site.name}`} onClick={() => openSetup(x.site.id)}>{x.site.name}</button>
        )) : <span className="muted">—</span>}
      </td>
      <td className="num">
        <span className="plr-row-actions">
          {!u.lib.active && <span className="plr-pill muted">Hidden</span>}
          <button type="button" className="plr-btn-link" aria-label={`Rename ${u.lib.name}`} onClick={() => openModal(<RenameComponentModal comp={u.lib} />)} {...btn(adminBlock, "Rename everywhere")}>Rename</button>
          <button type="button" className="plr-btn-link" aria-label={`${u.lib.active ? "Hide" : "Offer"} ${u.lib.name}`} onClick={() => setLibActive(u.lib, !u.lib.active)}
            {...btn(adminBlock, u.lib.active ? "Stop offering it for contracts (existing use is kept)" : "Offer it again")}>{u.lib.active ? "Hide" : "Offer"}</button>
        </span>
      </td>
    </tr>
  );

  const site = S.sites.find((s) => s.id === siteId);
  const usedLib = new Set((site?.components || []).filter((c) => !c.removed && !c.retired).map((c) => c.libId));

  return (
    <>
      <PageHead title="Components" sub="Reusable parent and child components, where each is active, and site-wise activation and retirement.">
        {mode === "library" && <button type="button" className="plr-btn" onClick={exportCsv}>Export CSV</button>}
        {mode === "library" && <button type="button" className="plr-btn plr-btn-primary" onClick={() => openModal(<LibraryComponentModal />)} {...btn(createBlock)}>+ New component</button>}
      </PageHead>

      <div className="plr-toolbar">
        <div className="plr-field">
          <label>View</label>
          <div className="plr-seg">
            <button type="button" className={mode === "library" ? "active" : ""} onClick={() => setMode("library")}>Library</button>
            <button type="button" className={mode === "site" ? "active" : ""} onClick={() => setMode("site")}>By site</button>
          </div>
        </div>
        {mode === "library" ? (
          <>
            <div className="plr-field" style={{ minWidth: 220 }}>
              <label>Search</label>
              <input className="plr-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Component name" />
            </div>
            <div className="plr-field">
              <label>Usage</label>
              <select className="plr-input" value={usage} onChange={(e) => setUsage(e.target.value)}>
                <option value="all">All components</option>
                <option value="used">Active at a site</option>
                <option value="unused">Not used</option>
                <option value="retired">Retired somewhere</option>
              </select>
            </div>
          </>
        ) : (
          <div className="plr-field" style={{ minWidth: 240 }}>
            <label>Site</label>
            <select className="plr-input" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              {S.sites.map((s) => <option key={s.id} value={s.id}>{s.name} · v{s.version}</option>)}
            </select>
          </div>
        )}
      </div>

      {mode === "library" ? (
        <>
          <div className="plr-stat-grid">
            <Stat label="Library Components" value={all.length} foot={`${parents.length} parents · ${all.length - parents.length} children`} />
            <Stat label="Shared Across Sites" value={all.filter((u) => u.active.length > 1).length} foot="active at 2+ sites" />
            <Stat label="Not Used" value={all.filter((u) => !u.active.length).length} />
            <Stat label="Retired Somewhere" value={all.filter((u) => u.retired.length).length} foot="soft-removed at a site" />
          </div>
          <Card title="Parent → Child Hierarchy" desc="Click a site to configure it in Site Setup">
            <div className="plr-table-wrap">
              <table className="plr-table">
                <thead><tr><th style={{ minWidth: 240 }}>Component</th><th>Role</th><th className="num">Sites</th><th style={{ minWidth: 260 }}>Active at</th><th>Retired at</th><th /></tr></thead>
                <tbody>
                  {parents.map((p) => {
                    const kids = childrenUnder(p.lib.name).filter(match);
                    if (!match(p) && !kids.length) return null;
                    return (
                      <React.Fragment key={p.lib.id}>
                        <Row u={p} depth={0} />
                        {kids.map((k) => <Row key={`${p.lib.id}_${k.lib.id}`} u={k} depth={1} />)}
                      </React.Fragment>
                    );
                  })}
                  {!all.some(match) && <tr><td colSpan={6}><Empty title="No components match" /></td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      ) : site ? (
        <Card
          title={`${site.name} · Component Activation`}
          desc="Retire a component to stop using it at this site (figures are preserved), or restore it."
          actions={
            <>
              <button type="button" className="plr-btn plr-btn-sm" onClick={() => openModal(<AddComponentModal rec={site} />)} {...btn(ro ? RO_TITLE : site.canEdit ? null : NO_EDIT_TITLE)}>Add parent</button>
              <button type="button" className="plr-btn plr-btn-sm" onClick={() => openSetup(site.id)}>Open Site Setup →</button>
            </>
          }
        >
          <div className="plr-table-wrap">
            <table className="plr-table">
              <thead><tr><th>Component</th><th>Role</th><th>Status</th><th className="num">Action</th></tr></thead>
              <tbody>
                {(() => {
                  const isOff = (c) => !!(c && (c.removed || c.retired));
                  const live = flattenTree(site).filter(({ comp }) => !comp.retired);
                  const retiredTop = site.components.filter((c) => isOff(c) && (!c.parentId || !isOff(site.components.find((x) => x.id === c.parentId))));
                  return (
                    <>
                      {live.map(({ comp, depth }) => (
                        <tr key={comp.id} className={depth === 0 ? "plr-parent-row" : ""}>
                          <td style={{ paddingLeft: 12 + depth * 24 }}>{comp.name}</td>
                          <td><span className={`plr-tag ${depth ? "child" : ""}`}>{depth ? "Child" : "Parent"}</span></td>
                          <td><span className="plr-pill ok">Active</span></td>
                          <td className="num"><button type="button" className="plr-btn plr-btn-sm plr-btn-danger" onClick={() => setRetired(site.id, comp.id, true)} {...btn(ro ? RO_TITLE : site.canEdit ? null : NO_EDIT_TITLE)}>Retire</button></td>
                        </tr>
                      ))}
                      {retiredTop.map((comp) => (
                        <tr key={comp.id}>
                          <td style={{ paddingLeft: comp.parentId ? 36 : 12, textDecoration: "line-through" }} className="muted">{comp.name}</td>
                          <td><span className={`plr-tag ${comp.parentId ? "child" : ""}`}>{comp.parentId ? "Child" : "Parent"}</span></td>
                          <td><span className="plr-pill muted">Retired</span></td>
                          <td className="num"><button type="button" className="plr-btn plr-btn-sm" onClick={() => setRetired(site.id, comp.id, false)} {...btn(ro ? RO_TITLE : site.canEdit ? null : NO_EDIT_TITLE)}>Restore</button></td>
                        </tr>
                      ))}
                    </>
                  );
                })()}
              </tbody>
            </table>
          </div>
          <div className="plr-card-body">
            <InfoNote tone="info" icon="ℹ️" style={{ marginTop: 0 }}>
              {(S.library || []).filter((l) => !usedLib.has(l.id)).length} library component(s) are not used at this site — add them in Site Setup (＋ on a parent) or with “Add parent”.
            </InfoNote>
          </div>
        </Card>
      ) : null}
    </>
  );
}
