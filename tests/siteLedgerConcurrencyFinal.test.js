/**
 * Finance → P&L — final pass regression tests: in-flight Save, empty / NULL payloads and explicit
 * clearing, atomic library removals, rollback safeguard, user-facing errors, superseded-doc typo.
 * Real migrations on PGlite; real client store for the end-to-end parts.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IDS, asUser, buildFinanceDb, jsonLit, lit, periodState, readRollback, savePeriod,
} from './helpers/financePlDb.js';
import { createPgSupabase } from './helpers/pgPostgrest.js';
import { detectClearing, stillDirtyAfterSave } from '../src/pages/finance/site-ledger/persistence/figureBase.js';
import { toUserMessage } from '../src/pages/finance/site-ledger/persistence/userErrors.js';
import { SaveCoordinator } from '../src/pages/finance/site-ledger/persistence/saveCoordinator.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const holder = vi.hoisted(() => ({ client: null }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => { throw new Error('Real Supabase client blocked in tests'); } }));
vi.mock('../src/lib/supabase.js', () => ({ supabase: { schema: (...a) => holder.client.schema(...a) } }));
vi.mock('../src/lib/supabaseConfig.js', () => ({ isSupabaseEnvConfigured: () => true }));
vi.mock('../src/services/financeApi.js', () => ({
  invalidateFinanceCache: () => {},
  isFinanceSchemaError: () => false,
}));
afterEach(() => vi.unstubAllGlobals());

const PE = 'ffffffff-0000-4000-8000-000000000001';
const REIMB = '{"reimbursements":[{"id":"r1","type":"esic","amount":500}]}';
const rev = (amount) => [{ revenue_head_id: IDS.billing, amount }];
const exp = (rent, salary) => [
  { child_head_id: IDS.rent, amount: rent },
  { child_head_id: IDS.salary, amount: salary },
];
const count = async (db, sql) => Number((await db.query(sql)).rows[0].n);
const saveSql = (args, allowClear) => `SELECT finance.save_period_entry_atomic(
  ${lit(IDS.site)}::uuid, '2026-03', ${lit(args.notes ?? null)}, NULL, ${args.expected}::bigint, NULL,
  ${args.revenue === undefined ? 'NULL' : jsonLit(args.revenue)}, ${args.expense === undefined ? 'NULL' : jsonLit(args.expense)},
  ${allowClear ? 'true' : 'false'}) AS r`;
const save = async (db, uid, args, allowClear = false) => (await asUser(db, uid, saveSql(args, allowClear))).rows[0].r;

describe('in-flight Save: newer edits are never marked as saved', () => {
  it('stillDirtyAfterSave: dirty when the coordinator says so or the form changed during the save', () => {
    const start = { rent: '100', _revision: 1 };
    expect(stillDirtyAfterSave({ coordinatorDirty: false, formAtStart: start, formNow: { rent: '100', _revision: 2 } })).toBe(false);
    expect(stillDirtyAfterSave({ coordinatorDirty: false, formAtStart: start, formNow: { rent: '150' } })).toBe(true);
    expect(stillDirtyAfterSave({ coordinatorDirty: true, formAtStart: start, formNow: start })).toBe(true);
  });

  it('the coordinator commits exactly what was sent; edits typed during the save stay in the working copy as dirty', async () => {
    const coord = new SaveCoordinator({ userId: 'u1' });
    coord.loadPeriod('S', '2026-03', { rent: 100, _revision: 1 });
    coord.editPeriod('S', '2026-03', { rent: 200, _revision: 1 }, { persistDraft: false });
    let release;
    const gate = new Promise((r) => { release = r; });
    const saving = coord.savePeriod('S', '2026-03', {
      persist: async (payload) => {
        // The user keeps typing while the save is in flight.
        coord.editPeriod('S', '2026-03', { rent: 250, _revision: 1 }, { persistDraft: false });
        await gate;
        return { revision: 2, sent: payload };
      },
    });
    await Promise.resolve();
    release();
    const result = await saving;
    expect(result.ok).toBe(true);
    expect(result.record.committed).toMatchObject({ rent: 200, _revision: 2 }); // what the page now pins
    expect(result.record.working).toMatchObject({ rent: 250 });                // newer edit kept…
    expect(result.record.dirty).toBe(true);                                     // …and still unsaved
  });
});

describe('NULL / empty payloads never delete a month; clearing must be explicit', () => {
  it('NULL line lists are refused and nothing changes (lines and reimbursements kept)', async () => {
    const db = await buildFinanceDb(); // seeded March already has figures and reimbursements
    const before = await periodState(db);
    expect((await save(db, IDS.admin, { expected: 1 })).code).toBe('INVALID_DATA');
    expect((await save(db, IDS.admin, { expected: 1, revenue: rev(1) })).code).toBe('INVALID_DATA');
    expect(await periodState(db)).toEqual(before);
  });

  it('emptying revenue, costs or reimbursements needs confirmation; with it, the clear is saved', async () => {
    const db = await buildFinanceDb();
    const r1 = await save(db, IDS.admin, { expected: 1, notes: REIMB, revenue: [], expense: exp(20000, 50000) });
    expect(r1).toMatchObject({ ok: false, code: 'CONFIRM_CLEAR', clears: 'revenue' });
    const r2 = await save(db, IDS.admin, { expected: 1, notes: REIMB, revenue: rev(100000), expense: exp(0, 0) });
    expect(r2).toMatchObject({ code: 'CONFIRM_CLEAR', clears: 'expense' });
    const r3 = await save(db, IDS.admin, { expected: 1, notes: null, revenue: rev(100000), expense: exp(20000, 50000) });
    expect(r3).toMatchObject({ code: 'CONFIRM_CLEAR', clears: 'reimbursements' });
    expect((await periodState(db)).revision).toBe(1);
    // Confirmed: revenue cleared on purpose.
    expect((await save(db, IDS.admin, { expected: 1, notes: REIMB, revenue: [], expense: exp(20000, 50000) }, true)).ok).toBe(true);
    expect((await periodState(db)).revenue).toEqual({});
  });

  it('a brand-new month with no figures is fine (nothing to clear)', async () => {
    const db = await buildFinanceDb();
    const r = (await asUser(db, IDS.admin, `SELECT finance.save_period_entry_atomic(${lit(IDS.site)}::uuid, '2026-05', NULL, NULL, 0, NULL, '[]'::jsonb, '[]'::jsonb) AS r`)).rows[0].r;
    expect(r.ok).toBe(true);
  });

  it('restoring a snapshot that had no figures is an explicit, allowed clear', async () => {
    const db = await buildFinanceDb();
    await asUser(db, IDS.admin, `SELECT finance.save_period_entry_atomic(${lit(IDS.site)}::uuid, '2026-06', NULL, NULL, 0, NULL, '[]'::jsonb, '[]'::jsonb)`);
    const peId = (await db.query(`SELECT id FROM finance.period_entries WHERE period_key = '2026-06'`)).rows[0].id;
    await asUser(db, IDS.admin, `SELECT finance.save_period_entry_atomic(${lit(IDS.site)}::uuid, '2026-06', NULL, NULL, 1, NULL, ${jsonLit(rev(5))}, '[]'::jsonb)`);
    const snap = Number((await db.query(`SELECT id FROM finance.period_entry_snapshots WHERE period_entry_id = '${peId}' AND revision = 1`)).rows[0].id);
    const r = (await asUser(db, IDS.admin, `SELECT finance.restore_period_entry_snapshot(${snap}, 2, 'restore-empty') AS r`)).rows[0].r;
    expect(r.ok).toBe(true);
  });

  it('detectClearing (page asks before sending a clear)', () => {
    const keys = ['saleRevenue', 'esicBill', 'creditNote'];
    const base = { saleRevenue: 100, rent: 5, reimbursements: [{ type: 'esic', amount: 1 }] };
    expect(detectClearing(base, { ...base }, keys)).toEqual([]);
    expect(detectClearing(base, { rent: 5, reimbursements: base.reimbursements }, keys)).toEqual(['revenue']);
    expect(detectClearing(base, { saleRevenue: 100, rent: 0, reimbursements: base.reimbursements }, keys)).toEqual(['expense']);
    expect(detectClearing(base, { saleRevenue: 100, rent: 5, reimbursements: [] }, keys)).toEqual(['reimbursements']);
    expect(detectClearing({}, {}, keys)).toEqual([]);
  });

  it('client: an explicit clear (allowClear) is saved; without it the database refuses', async () => {
    vi.resetModules();
    const store = new Map([['indus.finance.pl.atomicConcurrency', '1']]);
    vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: () => {}, removeItem: () => {} });
    const db = await buildFinanceDb({ retire: true });
    holder.client = createPgSupabase(db, IDS.admin);
    const tab = await import('../src/pages/finance/api/siteLedgerStore.js');
    const ctx = { sites: [{ id: 'SITE-A', structure: [{ parent: 'adminMisc', children: ['rent', 'salary'] }] }], library: [], parents: [] };
    const opened = (await tab.loadLedgerStore([], [])).data.records['SITE-A__2026-03'];
    const { saleRevenue: _drop, ...noRevenue } = opened;
    await expect(tab.savePeriodRecord('SITE-A', '2026-03', noRevenue, ctx, { immediate: true, useAtomic: true, expectedRevision: 1 }))
      .rejects.toThrow(/remove all revenue/i);
    await tab.savePeriodRecord('SITE-A', '2026-03', noRevenue, ctx, { immediate: true, useAtomic: true, expectedRevision: 1, allowClear: true });
    expect((await periodState(db)).revenue).toEqual({});
  });
});

describe('library removals are atomic with the Site Setup save', () => {
  const batch = async (db, uid, changes, childIds = [], parentIds = []) => (await asUser(db, uid,
    `SELECT finance.apply_site_setup_batch(NULL, ${jsonLit(changes)}, ${lit(`{${childIds.join(',')}}`)}::uuid[], ${lit(`{${parentIds.join(',')}}`)}::uuid[]) AS r`)).rows[0].r;

  it('removing a head from its only site and from the library happens in one transaction', async () => {
    const db = await buildFinanceDb({ retire: true });
    await db.exec(`INSERT INTO finance.site_expense_structure (site_id, parent_head_id, child_head_id) VALUES ('${IDS.site}', '${IDS.parent}', '${IDS.power}')`);
    await db.exec(`UPDATE finance.sites SET setup_revision = setup_revision WHERE id = '${IDS.site}'`);
    const rev1 = await count(db, `SELECT setup_revision AS n FROM finance.sites WHERE id = '${IDS.site}'`);
    const r = await batch(db, IDS.admin, [{ site_id: IDS.site, expected_setup_revision: rev1, structure_remove: [IDS.power] }], [IDS.power]);
    expect(r).toMatchObject({ ok: true, heads_removed: [IDS.power], heads_kept: [] });
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_child_heads WHERE id = '${IDS.power}'`)).toBe(0);
  });

  it('if any site change in the batch fails, the library removal is rolled back too', async () => {
    const db = await buildFinanceDb({ retire: true });
    const r = await batch(db, IDS.admin, [{ site_id: IDS.site, expected_setup_revision: 99, structure_remove: [IDS.salary] }], [IDS.power]);
    expect(r).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', rolled_back: true });
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_child_heads WHERE id = '${IDS.power}'`)).toBe(1);
  });

  it('a head still used anywhere is kept (never deletes figures); a manager\'s removals are kept but site changes saved', async () => {
    const db = await buildFinanceDb({ retire: true });
    expect(await batch(db, IDS.admin, [], [IDS.rent])).toMatchObject({ ok: true, heads_kept: [IDS.rent], heads_removed: [] });
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_entry_lines WHERE child_head_id = '${IDS.rent}'`)).toBe(2);
    const m = await batch(db, IDS.manager, [{ site_id: IDS.site, expected_setup_revision: 1, structure_remove: [IDS.salary] }], [IDS.power]);
    expect(m).toMatchObject({ ok: true, heads_kept: [IDS.power] });
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_child_heads WHERE id = '${IDS.power}'`)).toBe(1);
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE site_id = '${IDS.site}'`)).toBe(1);
  });

  it('retire_expense_parent_head: refused while a site uses the group; otherwise moves its lines and removes it in one step', async () => {
    const db = await buildFinanceDb({ retire: true });
    const P2 = 'cccccccc-0000-4000-8000-000000000002';
    await db.exec(`INSERT INTO finance.expense_parent_heads (id, code, label) VALUES ('${P2}', 'other', 'Other')`);
    const call = async (id, fb) => (await asUser(db, IDS.admin, `SELECT finance.retire_expense_parent_head(${lit(id)}::uuid, ${lit(fb)}::uuid) AS r`)).rows[0].r;
    expect((await call(IDS.parent, P2)).code).toBe('DEPENDENCY_VIOLATION');
    await db.exec(`UPDATE finance.expense_child_heads SET parent_head_id = '${P2}' WHERE id = '${IDS.power}'`);
    expect((await call(P2, null)).code).toBe('DEPENDENCY_VIOLATION'); // has a line, no fallback
    expect(await call(P2, IDS.parent)).toMatchObject({ ok: true, action: 'deleted' });
    expect((await db.query(`SELECT parent_head_id FROM finance.expense_child_heads WHERE id = '${IDS.power}'`)).rows[0].parent_head_id).toBe(IDS.parent);
  });
});

describe('rollback safeguard', () => {
  it('migration A cannot be rolled back while migration B is in force; after B is rolled back it can', async () => {
    const db = await buildFinanceDb({ retire: true });
    await expect(db.exec(readRollback('20261130140000_finance_pl_concurrency_atomic_down.sql'))).rejects.toThrow(/20261130141000/);
    // Nothing was dropped by the refused rollback.
    expect((await savePeriod(db, IDS.admin, { expected: 1, notes: REIMB, revenue: rev(1), expense: exp(1, 1) })).ok).toBe(true);
    await db.exec(readRollback('20261130141000_finance_pl_retire_legacy_writes_down.sql'));
    await db.exec(readRollback('20261130140000_finance_pl_concurrency_atomic_down.sql'));
  });
});

describe('user-facing errors are plain language; technical details only in the log', () => {
  it.each([
    [{ message: 'permission denied for table sites', code: '42501' }, /permission|out of date/i],
    [{ message: 'Could not find the function finance.save_period_entry_atomic(...) in the schema cache', code: 'PGRST202' }, /database has not been prepared/i],
    [{ message: 'relation "finance.x" does not exist', code: '42P01' }, /database has not been prepared/i],
    [{ message: 'replace_period_entry_lines: expected revenue=1 expense=2', code: 'P0001' }, /failed\. Your changes are kept/i],
    [{ message: 'duplicate key value violates unique constraint "budget_versions_site_id_effective_from_key"', code: '23505' }, /already exists/i],
    [{ message: 'new row violates check constraint "cost_allocations_months_check"', code: '23514' }, /not allowed/i],
    [{ message: 'Failed to fetch' }, /connection was interrupted/i],
  ])('%o', (err, expected) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const msg = toUserMessage(err, 'Save');
    expect(msg).toMatch(expected);
    expect(msg).not.toMatch(/PGRST|42501|23505|23514|relation "|schema cache|replace_period_entry_lines|constraint "|migration|Exposed schemas|Supabase Dashboard|\.sql\b|\bRLS\b/i);
    spy.mockRestore();
  });

  it('business messages written by the database pass through unchanged', () => {
    expect(toUserMessage({ code: 'CONFIRM_CLEAR', message: 'This save would remove all revenue for this month. Confirm to clear it.' }))
      .toBe('This save would remove all revenue for this month. Confirm to clear it.');
  });

  it('financeErrorMsg never exposes schema, RLS or migration filenames', async () => {
    const { financeErrorMsg, FINANCE_SCHEMA_SETUP_HINT, isFinanceSchemaError } =
      await vi.importActual('../src/services/financeApi.js');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const schemaErr = { message: 'The schema must be one of the following: public', code: 'PGRST106' };
    expect(isFinanceSchemaError(schemaErr)).toBe(true);
    const schemaMsg = financeErrorMsg(schemaErr, 'Load finance data');
    expect(schemaMsg).toMatch(/not available|system administrator/i);
    expect(schemaMsg).not.toMatch(/Exposed schemas|Dashboard|20260609|\.sql|RLS|migration/i);
    expect(FINANCE_SCHEMA_SETUP_HINT).not.toMatch(/Exposed schemas|Dashboard|\.sql/i);
    const rlsMsg = financeErrorMsg({ message: 'new row violates row-level security policy', code: '42501' }, 'Save');
    expect(rlsMsg).toMatch(/permission|out of date|Finance admin/i);
    expect(rlsMsg).not.toMatch(/\bRLS\b|migrations are applied|Exposed schemas/i);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('superseded documents', () => {
  it.each([
    'PNL_PRODUCTION_UI_ONLY_COMPATIBILITY_REPORT.md',
    'PNL_PRODUCTION_UI_ONLY_DEPLOY_REPORT.md',
    'PNL_RELEASE_CANDIDATE.md',
    'PNL_FINAL_PRODUCTION_READINESS.md',
  ])('%s names the replaced RPC correctly', (file) => {
    const text = readFileSync(new URL(`../docs/finance-pl/${file}`, import.meta.url), 'utf8');
    expect(text).toContain('replaces the never-shipped `apply_site_structure_diff`');
    expect(text).not.toContain('replaces the never-shipped `apply_site_setup_batch`');
  });
});
