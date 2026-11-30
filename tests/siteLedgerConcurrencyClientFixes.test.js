/**
 * Finance → P&L — fixes for the 2026-11-30 final audit (F1–F3, explicit-only, Site Setup, sync, CI).
 * Real client save code (siteLedgerStore.js) against the REAL migrations in PGlite; each "tab" is a
 * fresh module instance. UI decisions are tested through the pure helpers the page uses
 * (persistence/figureBase.js) composed with the real store and database.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDS, buildFinanceDb, periodState } from './helpers/financePlDb.js';
import { createPgSupabase } from './helpers/pgPostgrest.js';
import { rebaseOnServer } from '../src/pages/finance/site-ledger/persistence/financeConcurrency.js';
import { decideDraftResume, decideFormReload, draftBaseRevision } from '../src/pages/finance/site-ledger/persistence/figureBase.js';
import { checkPnlMigrations, MIGRATION_A, MIGRATION_B } from '../scripts/finance-pl/check-pnl-migrations.mjs';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const holder = vi.hoisted(() => ({ client: null }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => { throw new Error('Real Supabase client blocked in tests'); } }));
vi.mock('../src/lib/supabase.js', () => ({ supabase: { schema: (...a) => holder.client.schema(...a) } }));
vi.mock('../src/lib/supabaseConfig.js', () => ({ isSupabaseEnvConfigured: () => true }));
vi.mock('../src/services/financeApi.js', () => ({
  financeErrorMsg: (e, ctx) => `${ctx}: ${e?.message || e}`,
  invalidateFinanceCache: () => {},
  isFinanceSchemaError: () => false,
}));

function enableAtomic() {
  const store = new Map([['indus.finance.pl.atomicConcurrency', '1']]);
  vi.stubGlobal('localStorage', {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  });
}
afterEach(() => vi.unstubAllGlobals());

async function openTab(db, uid) {
  vi.resetModules();
  const client = createPgSupabase(db, uid);
  holder.client = client;
  const mod = await import('../src/pages/finance/api/siteLedgerStore.js');
  return new Proxy(mod, {
    get(target, key) {
      if (key === '__client') return client;
      const v = target[key];
      if (typeof v !== 'function' || /Error$/.test(String(key))) return v;
      return (...args) => { holder.client = client; return v(...args); };
    },
  });
}

const CTX = {
  sites: [{ id: 'SITE-A', structure: [{ parent: 'adminMisc', children: ['rent', 'salary'] }] }],
  library: [
    { key: 'rent', label: 'Rent', parent: 'adminMisc' },
    { key: 'salary', label: 'Salaries', parent: 'adminMisc' },
  ],
  parents: [{ key: 'adminMisc', label: 'Admin & Misc' }],
};
const REIMB = [{ id: 'r1', type: 'esic', amount: 500 }];
const save = (tab, rec, opts = {}) => tab.savePeriodRecord('SITE-A', '2026-03', rec, CTX, {
  immediate: true, useAtomic: true, expectedRevision: rec._revision, ...opts,
});

/** What the Enter Figures page does: pin on fresh load, keep the pin under unsaved edits. */
function figuresScreen() {
  let pinned = null;
  let remote = null;
  return {
    receive(record, { navigated = false, hasUnsaved = false, ownRevision = null } = {}) {
      const d = decideFormReload({
        navigated, hasUnsaved, pinnedRevision: pinned ? pinned._revision : null,
        incomingRevision: record?._revision ?? 0, ownRevision,
      });
      if (d.fresh) pinned = { ...record };
      if (d.remoteRevision != null) remote = d.remoteRevision;
      return d;
    },
    get pinned() { return pinned; },
    get remote() { return remote; },
  };
}

describe('F1 — the revision a save sends is the one the edits were made on', () => {
  it('decideFormReload: unsaved edits keep the pin and flag newer data; otherwise re-pin', () => {
    expect(decideFormReload({ navigated: true, hasUnsaved: true, pinnedRevision: 3, incomingRevision: 5 })).toEqual({ fresh: true, remoteRevision: null });
    expect(decideFormReload({ navigated: false, hasUnsaved: false, pinnedRevision: 3, incomingRevision: 5 })).toEqual({ fresh: true, remoteRevision: null });
    expect(decideFormReload({ navigated: false, hasUnsaved: true, pinnedRevision: 3, incomingRevision: 5 })).toEqual({ fresh: false, remoteRevision: 5 });
    expect(decideFormReload({ navigated: false, hasUnsaved: true, pinnedRevision: 3, incomingRevision: 4, ownRevision: 4 })).toEqual({ fresh: false, remoteRevision: null });
    expect(decideFormReload({ navigated: false, hasUnsaved: true, pinnedRevision: null, incomingRevision: 1 })).toEqual({ fresh: true, remoteRevision: null });
  });

  it('background reload while the form is dirty → the save is rejected, the other user\'s figures survive', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const screenB = figuresScreen();
    const loadedB = (await tabB.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    screenB.receive(loadedB, { navigated: true });
    expect(screenB.pinned._revision).toBe(1);

    // B starts typing (unsaved). A saves Rent meanwhile.
    expect(await save(tabA, { ...loadedB, rent: 25000 })).toMatchObject({ revision: 2 });

    // Something reloads B's ledger (e.g. a Site Setup save). The form keeps B's edits AND revision 1.
    const reloadedB = (await tabB.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    expect(reloadedB._revision).toBe(2);
    const d = screenB.receive(reloadedB, { hasUnsaved: true });
    expect(d).toEqual({ fresh: false, remoteRevision: 2 });
    expect(screenB.pinned._revision).toBe(1);

    // B saves its edit (Salaries) built on what B loaded, with the pinned revision.
    const err = await save(tabB, { ...screenB.pinned, salary: 60000 }).catch((e) => e);
    expect(err).toBeInstanceOf(tabB.FinanceConflictError);
    expect((await periodState(db)).expense).toEqual({ [IDS.rent]: 25000, [IDS.salary]: 50000 });
  });
});

describe('F2 — stale drafts are reviewed against the latest, never resumed as-is', () => {
  it('decideDraftResume / draftBaseRevision', () => {
    const draft = (rev, src = null) => ({ payload: { rent: 1, _revision: rev }, sourceRevision: src });
    expect(decideDraftResume({ draftRow: draft(2), currentRevision: 2 }).mode).toBe('resume');
    expect(decideDraftResume({ draftRow: draft(1), currentRevision: 2 })).toMatchObject({ mode: 'review', draftRevision: 1 });
    expect(decideDraftResume({ draftRow: { payload: { rent: 1 } }, currentRevision: 2 }).mode).toBe('review');
    expect(decideDraftResume({ draftRow: null, currentRevision: 2 }).mode).toBe('none');
    expect(draftBaseRevision({ payload: { rent: 1 }, sourceRevision: '3' })).toBe(3);
  });

  it('a draft made on revision 1 after someone saved revision 2: review uses the revision-1 snapshot, so only the draft\'s own edits are re-applied', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const opened = (await tabB.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    // B's draft (closed tab): changed Salaries only, made on revision 1.
    const draftRow = { payload: { ...opened, salary: 61000 }, sourceRevision: '1' };
    // A saves Rent → revision 2.
    expect(await save(tabA, { ...opened, rent: 26000 })).toMatchObject({ revision: 2 });

    const current = (await tabB.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    const decision = decideDraftResume({ draftRow, currentRevision: current._revision });
    expect(decision.mode).toBe('review');

    const original = await tabB.fetchPeriodSnapshotRecord('SITE-A', '2026-03', decision.draftRevision);
    expect(original).toMatchObject({ rent: 20000, salary: 50000, _revision: 1 });
    const merged = rebaseOnServer({ original, server: current, pending: decision.working });
    expect(merged).toMatchObject({ rent: 26000, salary: 61000, _revision: 2 });
    expect(await save(tabB, merged)).toMatchObject({ revision: 3 });
    expect((await periodState(db)).expense).toEqual({ [IDS.rent]: 26000, [IDS.salary]: 61000 });
  });

  it('a draft whose base snapshot does not exist cannot be auto-merged (unknown original)', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    await tab.loadLedgerStore([], []);
    expect(await tab.fetchPeriodSnapshotRecord('SITE-A', '2026-03', 99)).toBeNull();
  });
});

describe('F3 — failed / conflicted payloads are never resent or merged into a later save', () => {
  it('after a conflict, clearing an amount and saving again does not bring the old amount back', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const opened = (await tabB.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    expect(await save(tabA, { ...opened, rent: 21000 })).toMatchObject({ revision: 2 });
    // B's stale save with a credit note → conflict.
    const err = await save(tabB, { ...opened, creditNote: 999 }).catch((e) => e);
    expect(err).toBeInstanceOf(tabB.FinanceConflictError);
    expect(tabB.hasPendingPeriodRecord('SITE-A', '2026-03')).toBe(false);
    // B loads latest, removes the credit note idea, changes Salaries only.
    const { creditNote: _drop, ...latest } = err.server;
    expect(await save(tabB, { ...latest, salary: 52000 })).toMatchObject({ revision: 3 });
    const s = await periodState(db);
    expect(Object.keys(s.revenue)).toEqual([IDS.billing]); // no credit note line resurrected
    expect(s.expense).toEqual({ [IDS.rent]: 21000, [IDS.salary]: 52000 });
  });

  it('a network failure is not re-queued; clearPendingPeriodRecord drops a waiting autosave', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    const opened = (await tab.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    tab.__client.faults.failNextRpc = true;
    await expect(save(tab, { ...opened, rent: 1 })).rejects.toThrow(/network/i);
    expect(tab.hasPendingPeriodRecord('SITE-A', '2026-03')).toBe(false);
    // A debounced (not immediate) save that the user then discards.
    const pending = tab.savePeriodRecord('SITE-A', '2026-03', { ...opened, rent: 2 }, CTX, { useAtomic: true, expectedRevision: 1 });
    expect(tab.hasPendingPeriodRecord('SITE-A', '2026-03')).toBe(true);
    tab.clearPendingPeriodRecord('SITE-A', '2026-03');
    await expect(pending).resolves.toMatchObject({ cancelled: true });
    expect(tab.hasPendingPeriodRecord('SITE-A', '2026-03')).toBe(false);
    expect((await periodState(db)).revision).toBe(1);
  });

  it('lost response then retry with the same request id → replayed, written once', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    const opened = (await tab.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    tab.__client.faults.loseNextRpcResponse = true;
    await expect(save(tab, { ...opened, rent: 33 }, { requestId: 'r-lost' })).rejects.toThrow(/network/i);
    expect((await periodState(db)).revision).toBe(2); // it did commit
    expect(await save(tab, { ...opened, rent: 33 }, { requestId: 'r-lost' })).toMatchObject({ revision: 2, idempotentReplay: true });
    expect((await periodState(db)).revision).toBe(2);
  });
});

describe('explicit save never runs without atomic OCC', () => {
  it('explicit flag alone is ignored; atomic ON switches explicit on', async () => {
    vi.resetModules();
    const store = new Map([['indus.finance.pl.explicitFigureSave', '1']]);
    vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: () => {}, removeItem: () => {} });
    const flags = await import('../src/pages/finance/site-ledger/featureFlags.js');
    expect(flags.isExplicitFigureSaveEnabled()).toBe(false);
    expect(flags.isExplicitFigureSaveEnabled({ envValue: true })).toBe(false);
    store.set('indus.finance.pl.atomicConcurrency', '1');
    expect(flags.isExplicitFigureSaveEnabled()).toBe(true);
  });
});

describe('Site Setup through the client', () => {
  const removeFromSite = (loaded, code, head) => ({
    ...loaded,
    sites: loaded.sites.map((s) => (s.id === code
      ? { ...s, structure: s.structure.map((g) => ({ ...g, children: g.children.filter((k) => k !== head) })) }
      : s)),
  });

  it('"Keep my changes" after a conflict: the next Save writes only this user\'s change, on top of the latest', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const loadedA = (await tabA.loadLedgerStore([], [])).data;
    const loadedB = (await tabB.loadLedgerStore([], [])).data;
    // A removes Salaries from SITE-A.
    await tabA.saveSiteSetupChanges({ baseline: loadedA, ...removeFromSite(loadedA, 'SITE-A', 'salary') });
    // B (stale) removes Rent from SITE-A → conflict.
    const nextB = removeFromSite(loadedB, 'SITE-A', 'rent');
    await expect(tabB.saveSiteSetupChanges({ baseline: loadedB, ...nextB })).rejects.toBeInstanceOf(tabB.FinanceConflictError);
    // Keep my changes: move the baseline's revisions to the latest (what SiteLedgerApp does).
    const latest = await tabB.fetchSetupRevisions(['SITE-A']);
    const rebasedBaseline = {
      ...loadedB,
      sites: loadedB.sites.map((s) => (latest[s.id] ? { ...s, setupRevision: latest[s.id].setupRevision } : s)),
    };
    const report = await tabB.saveSiteSetupChanges({ baseline: rebasedBaseline, ...nextB });
    expect(report.sitesSaved).toEqual(['SITE-A']);
    // Both removals are in: B wrote only "remove Rent"; A's "remove Salaries" was not undone.
    expect(await db.query(`SELECT count(*)::int AS n FROM finance.site_expense_structure WHERE site_id = '${IDS.site}'`)).toMatchObject({ rows: [{ n: 0 }] });
  });

  it('lost response on a Site Setup save: Save again replays the same request instead of a false conflict', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    const loaded = (await tab.loadLedgerStore([], [])).data;
    const next = removeFromSite(loaded, 'SITE-A', 'salary');
    tab.__client.faults.loseNextRpcResponse = true;
    await expect(tab.saveSiteSetupChanges({ baseline: loaded, ...next })).rejects.toThrow(/connection|network/i);
    const report = await tab.saveSiteSetupChanges({ baseline: loaded, ...next });
    expect(report.sitesSaved).toEqual(['SITE-A']);
    expect((await db.query(`SELECT setup_revision AS n FROM finance.sites WHERE id = '${IDS.site}'`)).rows[0].n).toBe(2);
  });

  it('two sites in one save where the second is stale → neither is written', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const loadedA = (await tabA.loadLedgerStore([], [])).data;
    const loadedB = (await tabB.loadLedgerStore([], [])).data;
    await tabB.saveSiteSetupChanges({ baseline: loadedB, ...removeFromSite(loadedB, 'SITE-B', 'rent') });
    const nextA = removeFromSite(removeFromSite(loadedA, 'SITE-A', 'salary'), 'SITE-B', 'rent');
    await expect(tabA.saveSiteSetupChanges({ baseline: loadedA, ...nextA })).rejects.toBeInstanceOf(tabA.FinanceConflictError);
    expect((await db.query(`SELECT count(*)::int AS n FROM finance.site_expense_structure WHERE site_id = '${IDS.site}'`)).rows[0].n).toBe(2);
  });

  it('a stale tab cannot delete a site someone just changed', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const loadedA = (await tabA.loadLedgerStore([], [])).data;
    const loadedB = (await tabB.loadLedgerStore([], [])).data;
    await tabA.saveSiteSetupChanges({ baseline: loadedA, ...removeFromSite(loadedA, 'SITE-B', 'rent') });
    const rev = loadedB.sites.find((s) => s.id === 'SITE-B').setupRevision;
    await expect(tabB.deleteLedgerSites(['SITE-B'], {}, { expectedRevisions: { 'SITE-B': rev } }))
      .rejects.toBeInstanceOf(tabB.FinanceConflictError);
    expect((await db.query(`SELECT count(*)::int AS n FROM finance.sites WHERE code = 'SITE-B'`)).rows[0].n).toBe(1);
    await tabB.deleteLedgerSites(['SITE-B'], {}, { expectedRevisions: { 'SITE-B': rev + 1 } });
    expect((await db.query(`SELECT count(*)::int AS n FROM finance.sites WHERE code = 'SITE-B'`)).rows[0].n).toBe(0);
  });

  it('budget versions loaded with their revision; two tabs editing different versions both save', async () => {
    enableAtomic();
    const db = await buildFinanceDb({ retire: true });
    const tab0 = await openTab(db, IDS.admin);
    const l0 = (await tab0.loadLedgerStore([], [])).data;
    const withBudgets = {
      ...l0,
      sites: l0.sites.map((s) => (s.id === 'SITE-A' ? {
        ...s,
        estimates: [
          { id: 'est-1', effectiveFrom: '2026-01', note: '', revenue: { saleRevenue: 100 }, expenses: { rent: 10 } },
          { id: 'est-2', effectiveFrom: '2026-07', note: '', revenue: { saleRevenue: 200 }, expenses: { rent: 20 } },
        ],
      } : s)),
    };
    await tab0.saveSiteSetupChanges({ baseline: l0, ...withBudgets });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const la = (await tabA.loadLedgerStore([], [])).data;
    const lb = (await tabB.loadLedgerStore([], [])).data;
    expect(la.sites.find((s) => s.id === 'SITE-A').estimates.map((e) => e.revision)).toEqual([1, 1]);
    const editEst = (l, id, amt) => ({
      ...l,
      sites: l.sites.map((s) => (s.id === 'SITE-A'
        ? { ...s, estimates: s.estimates.map((e) => (e.id === id ? { ...e, revenue: { saleRevenue: amt } } : e)) }
        : s)),
    });
    await tabA.saveSiteSetupChanges({ baseline: la, ...editEst(la, 'est-1', 111) });
    await tabB.saveSiteSetupChanges({ baseline: lb, ...editEst(lb, 'est-2', 222) });
    const rows = (await db.query(`SELECT v.external_id AS id, l.amount::float AS a FROM finance.budget_revenue_lines l
      JOIN finance.budget_versions v ON v.id = l.budget_version_id ORDER BY 1`)).rows;
    expect(rows).toEqual([{ id: 'est-1', a: 111 }, { id: 'est-2', a: 222 }]);
  });
});

describe('cross-tab sync (BroadcastChannel)', () => {
  it('delivers another tab\'s events and ignores this tab\'s own', async () => {
    vi.resetModules();
    const { subscribeLedgerEvents, broadcastLedgerEvent, LEDGER_SYNC_CHANNEL } = await import('../src/pages/finance/site-ledger/persistence/ledgerSync.js');
    const got = [];
    const unsubscribe = subscribeLedgerEvents((ev) => got.push(ev));
    broadcastLedgerEvent('ledger:period_saved', { siteCode: 'S', periodKey: '2026-03', revision: 4 }); // own tab
    const other = new BroadcastChannel(LEDGER_SYNC_CHANNEL);
    other.postMessage({ type: 'ledger:period_saved', siteCode: 'S', periodKey: '2026-03', revision: 5, tabId: 'other-tab' });
    other.postMessage({ type: 'draft:put', recordKey: 'period:S__2026-03', tabId: 'other-tab' });
    await new Promise((r) => setTimeout(r, 50));
    other.close();
    unsubscribe();
    expect(got.map((e) => [e.type, e.revision ?? null])).toEqual([['ledger:period_saved', 5], ['draft:put', null]]);
  });
});

describe('CI guard — migration B cannot go out before the atomic frontend', () => {
  const base = { migrations: [MIGRATION_A], manual: [MIGRATION_B], env: {} };
  it('passes the current repository layout with flags OFF', () => {
    expect(checkPnlMigrations(base)).toEqual([]);
  });
  it('fails when B is moved into supabase/migrations without the atomic frontend being live', () => {
    const moved = { ...base, migrations: [MIGRATION_A, MIGRATION_B], manual: [] };
    expect(checkPnlMigrations(moved)).toHaveLength(1);
    expect(checkPnlMigrations({ ...moved, env: { VITE_SITE_LEDGER_ATOMIC_CONCURRENCY: 'true' } })).toHaveLength(1);
    expect(checkPnlMigrations({ ...moved, env: { VITE_SITE_LEDGER_ATOMIC_CONCURRENCY: 'true', PNL_ATOMIC_FRONTEND_LIVE: 'true' } })).toEqual([]);
  });
  it('fails explicit-without-atomic, atomic-without-A, and B-without-A', () => {
    expect(checkPnlMigrations({ ...base, env: { VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE: 'true' } })).toHaveLength(1);
    expect(checkPnlMigrations({ migrations: [], manual: [], env: { VITE_SITE_LEDGER_ATOMIC_CONCURRENCY: 'true' } })).toHaveLength(1);
    expect(checkPnlMigrations({ migrations: [], manual: [MIGRATION_B], env: {} })).toHaveLength(1);
  });
  it('the real repository passes', async () => {
    const { readdirSync } = await import('node:fs');
    const list = (d) => readdirSync(new URL(`../${d}/`, import.meta.url)).filter((f) => f.endsWith('.sql'));
    expect(checkPnlMigrations({ migrations: list('supabase/migrations'), manual: list('supabase/manual'), env: {} })).toEqual([]);
  });
});
