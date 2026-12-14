/**
 * P&L module — screens on the real finance.pnl_* backend.
 *
 * Route: /app/accounts-finance/pl-redesign. Data is read through api/readApi.js and shaped by
 * liveModel.js; the loaded data is frozen, so screens change nothing locally.
 *
 * Two modes (config.js):
 *   - read-only (default; VITE_PNL_WRITES_ENABLED unset): no write API exists in the page, every
 *     create / edit / save / delete / close / reopen control is disabled, and a banner says so.
 *   - writes enabled: changes go through actions.js → finance.pnl_* RPCs only (database-side
 *     permission, idempotency, version checks, audit). After each save the data is read again.
 * Site Ledger is untouched in both modes.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createUnsavedStore } from "./unsavedStore";
import { restoredMonthDraft } from "./forms";
import "./plRedesign.css";
import { supabase } from "../../../lib/supabase";
import { createPnlReadApi, loadPnlSnapshot } from "./api/readApi";
import { createPnlApi } from "./api/pnlApi";
import { createPnlActions } from "./actions";
import { PNL_WRITES_ENABLED } from "./config";
import { ConflictModal } from "./modals";
import { deepFreeze, fyOfMonth, toViewModel } from "./liveModel";
import { ConfirmDialog, PlrContext, READ_ONLY_NOTICE, Toasts } from "./ui";
import DashboardView from "./views/DashboardView";
import AllSitesView from "./views/AllSitesView";
import SiteWorkspaceView from "./views/SiteWorkspaceView";
import SiteSetupView from "./views/SiteSetupView";
import EnterFiguresView from "./views/EnterFiguresView";
import ReportsView from "./views/ReportsView";
import SettingsView from "./views/SettingsView";
import ComponentsView from "./views/ComponentsView";
import ContractsView from "./views/ContractsView";
import AllocationView from "./views/AllocationView";
import BudgetActualView from "./views/BudgetActualView";

const EXISTING_PL_PATH = "/app/accounts-finance/reports/site-ledger";

/**
 * Horizontal tabs, grouped by task: overview · setup · monthly entry · analysis · settings.
 * `sep` draws a thin divider before the tab so related sections read as one group.
 */
const NAV = [
  { view: "dashboard", label: "Dashboard" },
  { view: "all-sites", label: "Sites" },
  { view: "site-setup", label: "Site Setup", sep: true },
  { view: "contracts", label: "Contracts & Budgets" },
  { view: "components", label: "Components" },
  { view: "enter-figures", label: "Monthly Figures", sep: true },
  { view: "bva", label: "Budget vs Actual", sep: true },
  { view: "allocation", label: "Expense Allocation" },
  { view: "reports", label: "Reports" },
  { view: "settings", label: "Settings", sep: true },
];

/** Scroll the tab track (never the page) so the active tab is visible on narrow screens. */
function keepTabInView(track) {
  const el = track?.querySelector(".plr-tab.active");
  if (!el || track.scrollWidth <= track.clientWidth) return;
  const left = el.offsetLeft;
  const right = left + el.offsetWidth;
  if (left < track.scrollLeft) track.scrollTo({ left: Math.max(0, left - 16) });
  else if (right > track.scrollLeft + track.clientWidth) track.scrollTo({ left: right - track.clientWidth + 16 });
}

const clone = (o) => (typeof structuredClone === "function" ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** Screen-only state (selected view, filters, months). Never sent anywhere. */
function initialUI(data) {
  const month = thisMonth();
  const fy = fyOfMonth(month);
  const first = data.sites[0]?.id || null;
  return {
    view: "dashboard",
    siteSetup: { selectedSiteId: null, search: "", status: "All" },
    enterFigures: { siteId: first, fy, month, view: "monthly" },
    reports: { preset: "portfolio", siteId: first, fy, fromMonth: `${fy.slice(0, 4)}-04`, toMonth: month },
    collapsed: {},
    efDraft: null,
    dirty: false,
    lastSaved: null,
    saving: false,
  };
}

/** Toast text for a failed save, by error kind. */
/**
 * Where a click on a link would take the user inside the ERP, or null when it does not leave this
 * page: new tab / modifier keys / downloads / other sites (the browser's own prompt covers those)
 * and links to the same page are ignored.
 */
export function leavingLinkTarget(e, here) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = e.target?.closest?.("a[href]");
  if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return null;
  let url;
  try { url = new URL(a.getAttribute("href"), here.href); } catch { return null; }
  if (url.origin !== here.origin || url.pathname === here.pathname) return null;
  return url.pathname + url.search + url.hash;
}

/** beforeunload handler while there are unsaved entries (the browser shows its own "Leave site?" prompt). */
export function warnBeforeUnload(event) {
  event.preventDefault();
  event.returnValue = "";
  return "";
}

export function saveErrorText(e) {
  switch (e?.kind) {
    case "network": return "Not saved: no response from the server. Check the connection and try again — a retry cannot save twice.";
    case "session_expired": return "Your session has expired. Sign in again; nothing was saved.";
    case "forbidden": return `Not allowed: ${e.message}`;
    case "closed": return `${e.message}`;
    case "not_found": return `${e.message} It may have been removed — the data was reloaded.`;
    case "validation": return e.message;
    default: return `Not saved: ${e?.message || "unexpected error"}.`;
  }
}

/**
 * props.writesEnabled — defaults to the build flag (off). props.client — Supabase client (tests pass one).
 */
export default function PlRedesignApp({ writesEnabled = PNL_WRITES_ENABLED, client = supabase } = {}) {
  const readOnly = !writesEnabled;
  const readApi = useMemo(() => createPnlReadApi(client), [client]);
  // The write API exists only when writes are enabled; in read-only mode nothing can reach a write RPC.
  const actions = useMemo(() => (writesEnabled ? createPnlActions(createPnlApi(client)) : null), [writesEnabled, client]);
  const [S, setS] = useState(null);
  const [load, setLoad] = useState({ state: "loading", error: null });
  const [toasts, setToasts] = useState([]);
  const [modal, setModal] = useState(null);
  const [dialog, setDialog] = useState(null);
  const stateRef = useRef(S);
  stateRef.current = S;
  const navigate = useNavigate();

  // Unsaved entries kept in this tab for the signed-in user (unsavedStore); writes mode only.
  const [userId, setUserId] = useState(null);
  useEffect(() => {
    if (readOnly) return undefined;
    let live = true;
    Promise.resolve(client?.auth?.getSession?.())
      .then((r) => { if (live) setUserId(r?.data?.session?.user?.id || null); })
      .catch(() => {});
    return () => { live = false; };
  }, [client, readOnly]);
  const unsaved = useMemo(() => (readOnly ? null : createUnsavedStore(userId)), [readOnly, userId]);
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;

  const toast = useCallback((msg, type = "success") => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), type === "error" || type === "warn" ? 8000 : 3400);
  }, []);

  /** Read everything the user may see. Keeps the current screen selection on refresh. */
  const reload = useCallback(async () => {
    setLoad((l) => ({ state: l.state === "ready" ? "refreshing" : "loading", error: null }));
    try {
      const data = deepFreeze(toViewModel(await loadPnlSnapshot(readApi, { withEditRights: !readOnly })));
      setS((prev) => {
        const ui = prev ? prev.ui : initialUI(data);
        const known = (id) => data.sites.some((x) => x.id === id);
        const next = clone(ui);
        if (!known(next.enterFigures.siteId)) next.enterFigures.siteId = data.sites[0]?.id || null;
        if (!known(next.reports.siteId)) next.reports.siteId = data.sites[0]?.id || null;
        if (next.siteSetup.selectedSiteId && !known(next.siteSetup.selectedSiteId)) next.siteSetup.selectedSiteId = null;
        return { ...data, drafts: deepFreeze({}), ui: next };
      });
      setLoad({ state: "ready", error: null });
    } catch (e) {
      setLoad({ state: "error", error: e });
    }
  }, [readApi, readOnly]);

  useEffect(() => {
    reload();
  }, [reload]);

  /**
   * Screen-state update. Only S.ui (selection, filters, collapsed rows) may change; the loaded
   * data is frozen, so code that tries to change a figure, site or setting throws and is refused.
   */
  const update = useCallback((fn) => {
    setS((prev) => {
      if (!prev) return prev;
      const draft = { ...prev, ui: clone(prev.ui) };
      try {
        fn(draft);
      } catch (e) {
        if (e instanceof TypeError) {
          setTimeout(() => toast(readOnly ? READ_ONLY_NOTICE : "Saved data cannot be changed on screen; use the form to save it.", "info"), 0);
          return prev;
        }
        throw e;
      }
      return { ...prev, ui: draft.ui };
    });
  }, [toast, readOnly]);

  const closeModal = useCallback(() => setModal(null), []);
  const openModal = useCallback((el) => {
    // Read-only: only modals that just show data (marked `viewOnly`) open; every other modal edits something.
    if (readOnly && !el?.type?.viewOnly) return toast(READ_ONLY_NOTICE, "info");
    return setModal(el);
  }, [toast, readOnly]);

  const inFlight = useRef(new Set());
  /**
   * Run one save. run(actions) returns the RPC promise. Shows success, reloads the data, and
   * handles failures: conflict → dialog (load latest / keep my entries), closed / forbidden /
   * not found → message and reload, validation → message (forms show field errors from the
   * returned error). A second call with the same key while one is running is ignored.
   * Resolves { ok, result } or { ok: false, error }.
   */
  const perform = useCallback(async (run, { success, key, onKeepMine, onDiscard, reloadAfter = true } = {}) => {
    if (!actions) {
      toast(READ_ONLY_NOTICE, "info");
      return { ok: false, error: { kind: "read_only", message: READ_ONLY_NOTICE } };
    }
    const k = key || run.toString();
    if (inFlight.current.has(k)) return { ok: false, error: { kind: "busy", message: "Already saving." } };
    inFlight.current.add(k);
    try {
      const result = await run(actions);
      if (success) toast(success);
      if (reloadAfter) await reload();
      return { ok: true, result };
    } catch (e) {
      if (e?.kind === "conflict") {
        setModal(<ConflictModal error={e} onReload={() => { onDiscard?.(); reload(); }} onKeepMine={onKeepMine ? () => { onKeepMine(); reload(); } : undefined} />);
      } else {
        toast(saveErrorText(e), e?.kind === "validation" ? "warn" : "error");
        if (e?.kind === "not_found" || e?.kind === "closed" || e?.kind === "forbidden") reload();
      }
      return { ok: false, error: e };
    } finally {
      inFlight.current.delete(k);
    }
  }, [actions, reload, toast]);

  /* Monthly Figures keeps its unsaved entries in S.ui.efDraft. */
  const saveDraft = useCallback(() => {}, []);
  const discardChanges = useCallback(() => update((d) => { d.ui.efDraft = null; d.ui.dirty = false; }), [update]);

  /**
   * Compact in-app dialog. Resolves with the key of the button pressed, or null when dismissed.
   * actions: [{ key, label, kind: "primary" | "danger" | undefined }]
   */
  const ask = useCallback(
    (opts) => new Promise((resolve) => setDialog({ ...opts, resolve: (k) => { setDialog(null); resolve(k); } })),
    []
  );
  /** Yes / no confirmation. */
  const confirm = useCallback(
    async (message, { title = "Please confirm", confirmText = "Confirm", danger = false } = {}) =>
      (await ask({ title, message, actions: [{ key: "ok", label: confirmText, kind: danger ? "danger" : "primary" }] })) === "ok",
    [ask]
  );

  /** Before leaving a screen with unsaved monthly figures, ask. */
  const guardLeave = useCallback(async (proceed) => {
    if (!stateRef.current?.ui?.dirty) return proceed();
    const k = await ask({
      title: "Unsaved figures",
      message: "You have figures that are not saved. Leave and discard them?",
      actions: [{ key: "stay", label: "Stay" }, { key: "discard", label: "Discard and leave", kind: "danger" }],
    });
    if (k === "discard") {
      update((d) => { d.ui.efDraft = null; d.ui.dirty = false; });
      unsavedRef.current?.clearAll();
      proceed();
    }
  }, [ask, update]);

  const goView = useCallback(
    (view, patch) => {
      update((d) => {
        d.ui.view = view;
        if (view !== "site-setup" && view !== "site-workspace") d.ui.siteSetup.selectedSiteId = null;
        if (patch) patch(d);
      });
      window.scrollTo?.({ top: 0 });
    },
    [update]
  );

  const openWorkspace = useCallback((id) => goView("site-workspace", (d) => (d.ui.siteSetup.selectedSiteId = id)), [goView]);
  const openSetup = useCallback((id) => goView("site-setup", (d) => (d.ui.siteSetup.selectedSiteId = id)), [goView]);
  const gotoEnter = useCallback(
    (siteId, month) => {
      update((d) => {
        if (siteId) d.ui.enterFigures.siteId = siteId;
        if (month) {
          d.ui.enterFigures.month = month;
          d.ui.enterFigures.fy = fyOfMonth(month);
        }
        d.ui.view = "enter-figures";
      });
      window.scrollTo?.({ top: 0 });
    },
    [update]
  );

  const ctx = useMemo(
    () => ({ S, readOnly, perform, reload, update, toast, openModal, closeModal, goView, openWorkspace, openSetup, gotoEnter, guardLeave, confirm, ask, saveDraft, discardChanges, unsaved }),
    [S, readOnly, perform, reload, update, toast, openModal, closeModal, goView, openWorkspace, openSetup, gotoEnter, guardLeave, confirm, ask, saveDraft, discardChanges, unsaved]
  );
  const mode = readOnly ? "read-only" : "writes";

  const tabsRef = useRef(null);
  const activeNav = S ? (S.ui.view === "site-workspace" ? "all-sites" : S.ui.view) : null;
  useEffect(() => keepTabInView(tabsRef.current), [activeNav]);

  // Unsaved entries: the browser asks before the tab is closed or reloaded ...
  const hasUnsaved = !!S?.ui.dirty;
  useEffect(() => {
    if (!hasUnsaved) return undefined;
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasUnsaved]);

  // ... and the page asks before a link (ERP sidebar, breadcrumbs, "Open Site Ledger") leaves it.
  useEffect(() => {
    if (!hasUnsaved) return undefined;
    const onClick = (e) => {
      const to = leavingLinkTarget(e, window.location);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      guardLeave(() => navigate(to));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [hasUnsaved, guardLeave, navigate]);

  // Unsaved monthly figures kept from before (session expiry, Back button, reload) come back once
  // the data has loaded — over the latest saved month, never saved automatically.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (!unsaved || restoredRef.current || load.state !== "ready" || !S) return;
    restoredRef.current = true;
    const kept = unsaved.loadMonth();
    if (!kept) return;
    const site = S.sites.find((x) => x.id === kept.draft?.siteId);
    const saved = site ? (S.figures[site.id] || {})[kept.draft.month] : null;
    const r = restoredMonthDraft(kept.draft, site, saved);
    if (!r.draft) {
      unsaved.clearMonth();
      if (r.reason) toast(`Your unsaved figures could not be restored: ${r.reason}.`, "warn");
      return;
    }
    update((d) => { d.ui.efDraft = r.draft; d.ui.dirty = true; });
    gotoEnter(site.id, r.draft.month);
    toast(`Your unsaved figures for ${site.name} were restored. Review them, then save.`, "info");
  }, [unsaved, load.state, S, update, gotoEnter, toast]);
  const efDraft = S?.ui.efDraft || null;
  useEffect(() => {
    if (!unsaved || !restoredRef.current) return;
    if (efDraft) unsaved.saveMonth(efDraft);
    else unsaved.clearMonth();
  }, [unsaved, efDraft]);

  if (!S) {
    return (
      <div className="plr" data-pnl-mode={mode}>
        <Header loaded={null} onRefresh={reload} busy={load.state === "loading"} readOnly={readOnly} />
        <div className="plr-content">
          {load.state === "error" ? <LoadError error={load.error} onRetry={reload} /> : <div className="plr-card"><div className="plr-empty"><span className="plr-spinner" /> Loading P&amp;L data…</div></div>}
        </div>
      </div>
    );
  }

  if (S.live?.noAccess) {
    return (
      <div className="plr" data-pnl-mode={mode}>
        <Header loaded={S.live.loadedAt} onRefresh={reload} busy={load.state === "refreshing"} readOnly={readOnly} />
        <div className="plr-content">
          <div className="plr-card"><div className="plr-empty"><strong>You do not have P&amp;L access</strong>Access to the P&amp;L module is given with the P&amp;L permission in User Management. Your Site Ledger access is not affected.</div></div>
        </div>
      </div>
    );
  }

  const v = S.ui.view;
  let page = null;
  if (v === "dashboard") page = <DashboardView />;
  else if (v === "all-sites") page = <AllSitesView />;
  else if (v === "site-workspace") page = <SiteWorkspaceView />;
  else if (v === "site-setup") page = <SiteSetupView />;
  else if (v === "enter-figures") page = <EnterFiguresView />;
  else if (v === "reports") page = <ReportsView />;
  else if (v === "components") page = <ComponentsView />;
  else if (v === "contracts") page = <ContractsView />;
  else if (v === "allocation") page = <AllocationView />;
  else if (v === "bva") page = <BudgetActualView />;
  else if (v === "settings") page = <SettingsView />;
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

  return (
    <PlrContext.Provider value={ctx}>
      <div className="plr" data-pnl-mode={mode}>
        <Header loaded={S.live?.loadedAt} onRefresh={reload} busy={load.state === "refreshing"} user={S.user} onUser={() => goView("settings")} fy={S.ui.enterFigures.fy} readOnly={readOnly} />
        {load.state === "error" && <div style={{ padding: "8px 20px" }}><LoadError error={load.error} onRetry={reload} compact /></div>}
        <nav className="plr-tabs" aria-label="P&L redesign sections">
          <div className="plr-tabs-track" role="tablist" ref={tabsRef}>
            {NAV.map((n) => {
              const on = activeNav === n.view;
              return (
                <React.Fragment key={n.view}>
                {n.sep && <span className="plr-tab-sep" aria-hidden />}
                <button
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className={`plr-tab ${on ? "active" : ""}`}
                  onClick={() => guardLeave(() => goView(n.view))}
                >
                  <span>{n.label}</span>
                </button>
                </React.Fragment>
              );
            })}
          </div>
        </nav>

        {!readOnly && (
          <div className="plr-readonly-banner plr-writes-banner" role="status">
            <b>Editing on.</b> Changes are saved to the P&amp;L database and recorded in its audit log. Site Ledger is separate and unchanged.
          </div>
        )}

        <div className="plr-content" onKeyDown={onKeyDown}>
          {page}
        </div>

        {modal}
        {dialog && <ConfirmDialog {...dialog} />}
        <Toasts items={toasts} />
      </div>
    </PlrContext.Provider>
  );
}

function Header({ loaded, onRefresh, busy, user, onUser, fy, readOnly }) {
  return (
    <header className="plr-header">
      <span className="plr-header-title">P&amp;L</span>
      <span className="plr-header-note">
        {loaded ? `Live data, loaded ${new Date(loaded).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}` : "Live data"}
      </span>
      <button type="button" className="plr-btn plr-btn-sm" onClick={onRefresh} disabled={busy} title="Read the latest data again">
        {busy ? <><span className="plr-spinner" />Loading…</> : "Refresh"}
      </button>
      <span className="spacer" />
      {fy && <span className="plr-header-meta">FY {fy}</span>}
      {user && (
        <button type="button" className="plr-header-user" onClick={onUser} title="Your P&L access">
          {user.role} · {user.scope}
        </button>
      )}
      <Link to={EXISTING_PL_PATH} className="plr-btn plr-btn-sm">Open Site Ledger</Link>
    </header>
  );
}

function LoadError({ error, onRetry, compact }) {
  const msg = error?.message || "The P&L data could not be loaded.";
  const hint = error?.kind === "session_expired" ? " Sign in again, then retry."
    : error?.kind === "network" ? " Check the connection, then retry."
    : error?.kind === "forbidden" ? " Your account cannot read this P&L data." : "";
  return (
    <div className={compact ? "plr-info-note bad" : "plr-card"}>
      <div className={compact ? "" : "plr-empty"}>
        <strong>Could not load P&amp;L data.</strong> {msg}{hint}{" "}
        <button type="button" className="plr-btn plr-btn-sm" onClick={onRetry}>Retry</button>
      </div>
    </div>
  );
}
