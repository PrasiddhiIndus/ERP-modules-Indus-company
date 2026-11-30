/**
 * Finance → P&L Phase 3 concurrency — end to end through the REAL client save code
 * (siteLedgerStore.js) against the REAL migrations in PGlite. Each "tab" is a fresh module
 * instance (own caches, own queues), exactly like two browser tabs / browsers.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

// PGlite builds a full database per test; allow for a busy CI machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
import { IDS, buildFinanceDb, periodState } from './helpers/financePlDb.js';
import { createPgSupabase } from './helpers/pgPostgrest.js';
import { rebaseOnServer } from '../src/pages/finance/site-ledger/persistence/financeConcurrency.js';

const holder = vi.hoisted(() => ({ client: null }));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => { throw new Error('Real Supabase client blocked in tests'); } }));
// Resolved per call: each tab sets its own client before it runs (see openTab).
vi.mock('../src/lib/supabase.js', () => ({
  supabase: { schema: (...a) => holder.client.schema(...a) },
}));
vi.mock('../src/lib/supabaseConfig.js', () => ({ isSupabaseEnvConfigured: () => true }));
vi.mock('../src/services/financeApi.js', () => ({
  financeErrorMsg: (e, ctx) => `${ctx}: ${e?.message || e}`,
  invalidateFinanceCache: () => {},
  isFinanceSchemaError: () => false,
}));

/** A new browser tab for `uid`: its own store module instance bound to its own client. */
async function openTab(db, uid) {
  vi.resetModules();
  const client = createPgSupabase(db, uid);
  holder.client = client;
  const mod = await import('../src/pages/finance/api/siteLedgerStore.js');
  // Every call made through this tab uses this tab's user (tests never run two tabs at once).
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

const save = (tab, rec, opts = {}) => tab.savePeriodRecord('SITE-A', '2026-03', rec, CTX, {
  immediate: true,
  useAtomic: true,
  expectedRevision: rec._revision,
  ...opts,
});

let db;
beforeAll(async () => {
  db = await buildFinanceDb({ retire: true });
}, 60000);

describe('client: two users editing the same month', () => {
  it('second save is rejected with the database copy; "apply mine on latest" keeps both edits', async () => {
    db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    // As loaded from the database (reimbursements live in the month's notes).
    const opened = {
      saleRevenue: 100000, rent: 20000, salary: 50000, _revision: 1,
      reimbursements: [{ id: 'r1', type: 'esic', amount: 500 }],
    };

    const a = await save(tabA, { ...opened, rent: 25000 });
    expect(a).toMatchObject({ revision: 2 });

    const pendingB = { ...opened, salary: 60000 };
    const err = await save(tabB, pendingB).catch((e) => e);
    expect(err).toBeInstanceOf(tabB.FinanceConflictError);
    expect(err.server).toMatchObject({ saleRevenue: 100000, rent: 25000, salary: 50000, _revision: 2 });
    expect(err.server.reimbursements).toEqual([{ id: 'r1', type: 'esic', amount: 500 }]);
    expect((await periodState(db)).expense).toEqual({ [IDS.rent]: 25000, [IDS.salary]: 50000 });

    const merged = rebaseOnServer({ original: opened, server: err.server, pending: pendingB });
    expect(merged).toMatchObject({ rent: 25000, salary: 60000, _revision: 2 });
    const b2 = await save(tabB, merged);
    expect(b2).toMatchObject({ revision: 3 });
    const s = await periodState(db);
    expect(s.expense).toEqual({ [IDS.rent]: 25000, [IDS.salary]: 60000 });
    // Reimbursements in notes survived every save.
    expect(JSON.parse(s.notes).reimbursements).toEqual([{ id: 'r1', type: 'esic', amount: 500 }]);
  }, 60000);

  it('re-saving content this tab wrote earlier is NOT skipped once someone else changed the month', async () => {
    db = await buildFinanceDb({ retire: true });
    const tabA = await openTab(db, IDS.admin);
    const tabB = await openTab(db, IDS.userB);
    const x = { saleRevenue: 1, rent: 1, salary: 1, reimbursements: [{ id: 'r1', type: 'esic', amount: 500 }] };
    expect(await save(tabA, { ...x, _revision: 1 })).toMatchObject({ revision: 2 });
    expect(await save(tabB, { ...x, rent: 2, _revision: 2 })).toMatchObject({ revision: 3 });
    // Tab A (still at revision 2) saves its old content again: must go to the database and conflict,
    // not be "skipped as identical" while the database holds tab B's value.
    const err = await save(tabA, { ...x, _revision: 2 }).catch((e) => e);
    expect(err).toBeInstanceOf(tabA.FinanceConflictError);
    expect((await periodState(db)).expense[IDS.rent]).toBe(2);
  }, 60000);
});

describe('rebaseOnServer (conflict "apply my changes on latest")', () => {
  it('keeps the other user\'s fields, re-applies mine, honours my clears, takes the server revision', () => {
    const original = { a: 1, b: 2, c: 3, d: 4, _revision: 1 };
    const server = { a: 10, b: 2, c: 3, d: 4, e: 5, _revision: 4 };
    const pending = { a: 1, b: 20, c: 3, _revision: 1 }; // changed b, cleared d
    expect(rebaseOnServer({ original, server, pending })).toEqual({ a: 10, b: 20, c: 3, e: 5, _revision: 4 });
  });

  it('when both changed the same field, mine wins (the panel lists it for the user first)', () => {
    expect(rebaseOnServer({ original: { a: 1 }, server: { a: 2, _revision: 2 }, pending: { a: 3 } }))
      .toEqual({ a: 3, _revision: 2 });
  });
});

describe('client: one tab', () => {
  it('re-saving an unchanged month does not create a new revision', async () => {
    db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    const rec = { saleRevenue: 3, rent: 3, salary: 3, _revision: 1, reimbursements: [{ id: 'r1', type: 'esic', amount: 500 }] };
    expect(await save(tab, rec)).toMatchObject({ revision: 2 });
    expect(await save(tab, { ...rec, _revision: 2 })).toMatchObject({ revision: 2, noChange: true });
    expect((await periodState(db)).revision).toBe(2);
  }, 60000);

  it('a second save built before the first returned does not hit a false conflict', async () => {
    db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    expect(await save(tab, { saleRevenue: 10, rent: 1, salary: 1, reimbursements: [{ id: 'r1', type: 'esic', amount: 500 }], _revision: 1 })).toMatchObject({ revision: 2 });
    // Built from the same (newer) form, still carrying revision 1.
    expect(await save(tab, { saleRevenue: 20, rent: 1, salary: 1, reimbursements: [{ id: 'r1', type: 'esic', amount: 500 }], _revision: 1 })).toMatchObject({ revision: 3 });
    expect((await periodState(db)).revenue).toEqual({ [IDS.billing]: 20 });
  }, 60000);

  it('the same request id retried after a lost response is replayed, not written twice', async () => {
    db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    const rec = { saleRevenue: 7, rent: 7, salary: 7, reimbursements: [{ id: 'r1', type: 'esic', amount: 500 }], _revision: 1 };
    expect(await save(tab, rec, { requestId: 'same-req' })).toMatchObject({ revision: 2 });
    const tab2 = await openTab(db, IDS.admin); // e.g. the page was reloaded and the queue replayed
    expect(await save(tab2, rec, { requestId: 'same-req' })).toMatchObject({ revision: 2, idempotentReplay: true });
    expect((await periodState(db)).revision).toBe(2);
  }, 60000);

  it('a stale tab on the LEGACY path is blocked by the database (no silent overwrite)', async () => {
    db = await buildFinanceDb({ retire: true });
    const tab = await openTab(db, IDS.admin);
    const before = await periodState(db);
    await expect(save(tab, { saleRevenue: 1, rent: 1, salary: 1 }, { useAtomic: false })).rejects.toThrow(/permission|out of date/i);
    expect(await periodState(db)).toEqual(before);
  }, 60000);
});

describe('client: Site Setup through apply_site_setup_diff', () => {
  it('saves one tab\'s setup change; a stale second tab gets a conflict and changes nothing', async () => {
    db = await buildFinanceDb({ retire: true });
    const store = new Map([['indus.finance.pl.atomicConcurrency', '1']]);
    vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
    try {
      const tabA = await openTab(db, IDS.admin);
      const tabB = await openTab(db, IDS.userB);
      const loadedA = (await tabA.loadLedgerStore([], [])).data;
      const loadedB = (await tabB.loadLedgerStore([], [])).data;
      const siteOf = (l) => l.sites.find((s) => s.id === 'SITE-A');
      expect(siteOf(loadedA).setupRevision).toBe(1);

      // Tab A removes Salaries from the structure.
      const nextA = {
        ...loadedA,
        sites: loadedA.sites.map((s) => (s.id === 'SITE-A'
          ? { ...s, structure: s.structure.map((g) => ({ ...g, children: g.children.filter((k) => k !== 'salary') })) }
          : s)),
      };
      const report = await tabA.saveSiteSetupChanges({ baseline: loadedA, ...nextA });
      expect(report.sitesSaved).toContain('SITE-A');
      expect(report.setupRevisions['SITE-A']).toBe(2);

      // Tab B (loaded at revision 1) adds Power — rejected, nothing written.
      const nextB = {
        ...loadedB,
        library: [...loadedB.library.filter((h) => h.key !== 'power'), { key: 'power', label: 'Power', parent: 'adminMisc' }],
        sites: loadedB.sites.map((s) => (s.id === 'SITE-A'
          ? { ...s, structure: s.structure.map((g) => ({ ...g, children: [...g.children, 'power'] })) }
          : s)),
      };
      const err = await tabB.saveSiteSetupChanges({ baseline: loadedB, ...nextB }).catch((e) => e);
      expect(err).toBeInstanceOf(tabB.FinanceConflictError);
      const rows = (await db.query(`SELECT c.code FROM finance.site_expense_structure s
        JOIN finance.expense_child_heads c ON c.id = s.child_head_id WHERE s.site_id = '${IDS.site}' ORDER BY 1`)).rows;
      expect(rows.map((r) => r.code)).toEqual(['rent']);
      // Figures of the removed component are untouched.
      expect((await periodState(db)).expense[IDS.salary]).toBe(50000);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 60000);
});
