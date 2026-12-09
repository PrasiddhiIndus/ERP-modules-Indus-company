/**
 * P&L Redesign — frontend-only prototype inside Finance.
 *
 * Route: /app/accounts-finance/pl-redesign (same access as the existing P&L).
 * All data is mock data from ./mockData.js, held in this component's state and
 * mirrored to browser storage under its own key. There are no Supabase or API
 * calls anywhere in this folder, and the existing P&L (Site Ledger) is untouched.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import "./plRedesign.css";
import { MOCK_DATA_NOTICE, STORAGE_KEY, defaultUI, seedState } from "./mockData";
import { ensureFig, getSite } from "./calc";
import { PlrContext, Toasts } from "./ui";
import DashboardView from "./views/DashboardView";
import AllSitesView from "./views/AllSitesView";
import SiteWorkspaceView from "./views/SiteWorkspaceView";
import SiteSetupView from "./views/SiteSetupView";
import EnterFiguresView from "./views/EnterFiguresView";
import ReportsView from "./views/ReportsView";
import SettingsView from "./views/SettingsView";

const EXISTING_PL_PATH = "/app/accounts-finance/reports/site-ledger";

const ICONS = {
  dashboard: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
  ),
  sites: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6" /></svg>,
  setup: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="3.5" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></svg>,
  figures: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 20h16M6 16l4-4 3 3 5-6" /></svg>,
  reports: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 4h16v16H4z" /><path d="M8 8h8M8 12h8M8 16h5" /></svg>,
  settings: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="8" /></svg>,
};

const NAV = [
  { section: "Profit & Loss" },
  { view: "dashboard", label: "P&L Dashboard", icon: ICONS.dashboard },
  { view: "all-sites", label: "All Sites", icon: ICONS.sites },
  { view: "site-setup", label: "Site Setup", icon: ICONS.setup },
  { view: "enter-figures", label: "Enter Figures", icon: ICONS.figures, draftBadge: true },
  { view: "reports", label: "Reports", icon: ICONS.reports },
  { section: "Configuration" },
  { view: "settings", label: "Settings", icon: ICONS.settings },
];

const VIEW_CRUMBS = {
  dashboard: ["Finance", "P&L (Redesign)", "Dashboard"],
  "all-sites": ["Finance", "P&L (Redesign)", "All Sites"],
  "site-setup": ["Finance", "P&L (Redesign)", "Site Setup"],
  "site-workspace": ["Finance", "P&L (Redesign)", "Site Workspace"],
  "enter-figures": ["Finance", "P&L (Redesign)", "Enter Figures"],
  reports: ["Finance", "P&L (Redesign)", "Reports"],
  settings: ["Finance", "P&L (Redesign)", "Settings"],
};

function loadState() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved && Array.isArray(saved.sites) && saved.sites.length) {
        const seed = seedState();
        const ui = { ...defaultUI(), ...(saved.ui || {}), collapsed: {}, saving: false };
        return {
          ...seed,
          ...saved,
          settings: { ...seed.settings, ...(saved.settings || {}) },
          user: seed.user,
          ui,
        };
      }
    }
  } catch {
    /* fall through to fresh mock data */
  }
  return seedState();
}

function persistState(S) {
  try {
    const { collapsed, saving, ...ui } = S.ui;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...S, ui }));
  } catch {
    /* storage full / blocked — prototype keeps working in memory */
  }
}

const clone = (o) => (typeof structuredClone === "function" ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

export default function PlRedesignApp() {
  const [S, setS] = useState(loadState);
  const [toasts, setToasts] = useState([]);
  const [modal, setModal] = useState(null);
  const stateRef = useRef(S);
  stateRef.current = S;

  useEffect(() => {
    persistState(S);
  }, [S]);

  useEffect(() => {
    const onUnload = (e) => {
      if (stateRef.current.ui.dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  /** Immutable update: fn mutates a deep copy (state is small mock data). */
  const update = useCallback((fn) => {
    setS((prev) => {
      const next = clone(prev);
      fn(next);
      return next;
    });
  }, []);

  const toast = useCallback((msg, type = "success") => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3400);
  }, []);

  const closeModal = useCallback(() => setModal(null), []);

  /* ── drafts / unsaved changes (Enter Figures) ── */
  const saveDraft = useCallback(() => {
    update((d) => {
      const { siteId, month } = d.ui.enterFigures;
      const fig = ensureFig(d, siteId, month);
      const dirtyCount =
        Object.values(fig.actuals || {}).filter((v) => Number(v) !== 0).length +
        (fig.reimbursements || []).filter((r) => Number(r.amount) !== 0).length +
        (Number(fig.saleRevenue) ? 1 : 0) +
        (Number(fig.creditNote) ? 1 : 0);
      d.drafts[`${siteId}__${month}`] = { siteId, month, savedAt: new Date().toISOString(), dirtyCount, snapshot: clone(fig) };
      const base = d.ui.efBaseline;
      if (base && base.siteId === siteId && base.month === month) d.figures[siteId][month] = base.fig;
      d.ui.efBaseline = null;
      d.ui.dirty = false;
      d.ui.formNonce = (d.ui.formNonce || 0) + 1;
    });
    toast("Draft saved to prototype storage.", "info");
  }, [update, toast]);

  const discardChanges = useCallback(() => {
    update((d) => {
      const base = d.ui.efBaseline;
      if (base) {
        ensureFig(d, base.siteId, base.month);
        d.figures[base.siteId][base.month] = base.fig;
      }
      d.ui.efBaseline = null;
      d.ui.dirty = false;
      d.ui.formNonce = (d.ui.formNonce || 0) + 1;
    });
  }, [update]);

  /** Returns true when it is safe to leave the current figures (saved as draft or discarded). */
  const confirmDiscard = useCallback(() => {
    if (!stateRef.current.ui.dirty) return true;
    if (window.confirm("You have unsaved changes. Save as draft before leaving?")) {
      saveDraft();
      return true;
    }
    if (window.confirm("Discard unsaved changes?")) {
      discardChanges();
      return true;
    }
    return false;
  }, [saveDraft, discardChanges]);

  const goView = useCallback(
    (view, patch) => {
      const cur = stateRef.current.ui.view;
      if (cur === "enter-figures" && view !== "enter-figures" && !confirmDiscard()) return;
      update((d) => {
        d.ui.view = view;
        if (view !== "site-setup" && view !== "site-workspace") d.ui.siteSetup.selectedSiteId = null;
        if (patch) patch(d);
      });
      window.scrollTo?.({ top: 0 });
    },
    [confirmDiscard, update]
  );

  const openWorkspace = useCallback((id) => goView("site-workspace", (d) => (d.ui.siteSetup.selectedSiteId = id)), [goView]);
  const openSetup = useCallback((id) => goView("site-setup", (d) => (d.ui.siteSetup.selectedSiteId = id)), [goView]);
  const gotoEnter = useCallback(
    (siteId, month) => {
      if (stateRef.current.ui.view === "enter-figures" && !confirmDiscard()) return;
      update((d) => {
        if (siteId) d.ui.enterFigures.siteId = siteId;
        if (month) {
          d.ui.enterFigures.month = month;
          const y = Number(month.slice(0, 4));
          const m = Number(month.slice(5, 7));
          const fyStart = m >= 4 ? y : y - 1;
          d.ui.enterFigures.fy = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}`;
        }
        d.ui.view = "enter-figures";
      });
      window.scrollTo?.({ top: 0 });
    },
    [confirmDiscard, update]
  );

  const resetDemo = useCallback(() => {
    if (!window.confirm("Reset the prototype to its original mock data? Your prototype edits will be lost.")) return;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setS(seedState());
    toast("Prototype reset to original mock data.", "info");
  }, [toast]);

  const ctx = useMemo(
    () => ({ S, update, toast, openModal: setModal, closeModal, goView, openWorkspace, openSetup, gotoEnter, confirmDiscard, saveDraft, resetDemo }),
    [S, update, toast, closeModal, goView, openWorkspace, openSetup, gotoEnter, confirmDiscard, saveDraft, resetDemo]
  );

  const v = S.ui.view;
  const draftCount = Object.keys(S.drafts || {}).length;
  const crumbs = [...(VIEW_CRUMBS[v] || VIEW_CRUMBS.dashboard)];
  if (v === "site-workspace") {
    const s = getSite(S, S.ui.siteSetup.selectedSiteId);
    if (s) crumbs.push(s.name);
  }
  if (v === "site-setup") {
    const s = getSite(S, S.ui.siteSetup.selectedSiteId);
    if (s) crumbs.push(s.name);
  }

  let page = null;
  if (v === "dashboard") page = <DashboardView />;
  else if (v === "all-sites") page = <AllSitesView />;
  else if (v === "site-workspace") page = <SiteWorkspaceView />;
  else if (v === "site-setup") page = <SiteSetupView />;
  else if (v === "enter-figures") page = <EnterFiguresView />;
  else if (v === "reports") page = <ReportsView />;
  else if (v === "settings") page = <SettingsView key={`${S.settings.margins.target}-${S.settings.margins.warning}`} />;
  else page = <DashboardView />;

  /* Enter → next input in the same table (fast keyboard entry). */
  const onKeyDown = (e) => {
    if (e.key !== "Enter") return;
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || !t.closest("table")) return;
    e.preventDefault();
    const inputs = Array.from(t.closest("table").querySelectorAll("input"));
    const idx = inputs.indexOf(t);
    if (idx >= 0 && idx < inputs.length - 1) inputs[idx + 1].focus();
  };

  const activeNav = v === "site-workspace" ? "all-sites" : v;

  return (
    <PlrContext.Provider value={ctx}>
      <div className="plr" data-prototype="pl-redesign">
        <div className="plr-mock-banner" role="note">
          <span className="plr-mock-tag">Mock data</span>
          <span>
            <b>P&amp;L Redesign prototype.</b> {MOCK_DATA_NOTICE}
          </span>
          <span className="spacer" />
          <Link to={EXISTING_PL_PATH} className="plr-btn plr-btn-sm">
            Open current P&amp;L →
          </Link>
        </div>

        <header className="plr-topbar">
          <div className="plr-topbar-title">
            P&amp;L Module <span className="plr-topbar-sub">Redesign · Prototype</span>
          </div>
          <div className="plr-topbar-right">
            <span className="plr-badge-soft">FY {S.ui.enterFigures.fy}</span>
            <span className="plr-perm-badge" title="Demo role — not your ERP role">
              {S.user.role} (demo)
            </span>
            <button type="button" className="plr-user" onClick={() => goView("settings")} title="Demo user — click to view demo permissions">
              <span className="plr-avatar">{S.user.initials}</span>
              <span className="plr-user-meta">
                <span className="plr-user-name" style={{ display: "block" }}>{S.user.name}</span>
                <span className="plr-user-role" style={{ display: "block" }}>{S.user.title}</span>
              </span>
            </button>
          </div>
        </header>

        <div className="plr-body">
          <nav className="plr-sidenav" aria-label="P&L redesign">
            {NAV.map((n, i) =>
              n.section ? (
                <div key={`s${i}`} className="plr-nav-section">
                  {n.section}
                </div>
              ) : (
                <button
                  key={n.view}
                  type="button"
                  className={`plr-nav-item ${activeNav === n.view ? "active" : ""}`}
                  onClick={() => goView(n.view)}
                  aria-current={activeNav === n.view ? "page" : undefined}
                >
                  {n.icon}
                  {n.label}
                  {n.draftBadge && draftCount > 0 && <span className="plr-nav-badge">{draftCount}</span>}
                </button>
              )
            )}
            <div className="plr-sidenav-foot">
              <strong>Prototype build</strong>
              <br />
              UX + calculation reference only. Not a system of record. Mock data is kept in this browser only.
            </div>
          </nav>

          <div className="plr-main">
            <div className="plr-breadcrumb">
              {crumbs.map((c, i) => (
                <React.Fragment key={i}>
                  {i > 0 && <span className="sep">/</span>}
                  {i === crumbs.length - 1 ? <b>{c}</b> : c}
                </React.Fragment>
              ))}
            </div>
            <div className="plr-content" onKeyDown={onKeyDown}>
              {page}
            </div>
          </div>
        </div>

        {modal}
        <Toasts items={toasts} />
      </div>
    </PlrContext.Provider>
  );
}
