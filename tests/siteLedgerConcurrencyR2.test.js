/**
 * Finance → P&L — regression tests for the remaining audit blockers (round 2):
 * R1 navigation, invalid amounts, request-id reuse, status handling, reimbursement totals,
 * draft recovery, history cascade, tab ids, re-apply marker. Real migrations on PGlite.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  IDS, asUser, buildFinanceDb, jsonLit, lit, periodState, readMigration, readRollback, savePeriod,
} from './helpers/financePlDb.js';
import { shouldSkipFormReload } from '../src/pages/finance/site-ledger/persistence/figureBase.js';
import { buildSetupDraftRestore } from '../src/pages/finance/site-ledger/persistence/setupDraftRestore.js';
import { applyReimbursementsToRecord } from '../src/pages/finance/site-ledger/pages/FiguresEntryPage.jsx';
import { describeConflictField } from '../src/pages/finance/site-ledger/persistence/conflictLabels.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const PE = 'ffffffff-0000-4000-8000-000000000001';
const rev = (amount) => [{ revenue_head_id: IDS.billing, amount }];
const exp = (rent, salary) => [
  { child_head_id: IDS.rent, amount: rent },
  { child_head_id: IDS.salary, amount: salary },
];
const count = async (db, sql) => Number((await db.query(sql)).rows[0].n);

describe('R1 — the "keep the form" marker belongs to one month only', () => {
  it('skips only the reload of the same month it was set for', () => {
    // Resume / Discard set the marker for 2026-03; the user then opens 2026-04.
    expect(shouldSkipFormReload({ suppressKey: 'S__2026-03', loadKey: 'S__2026-03', previousLoadKey: 'S__2026-03' })).toBe(true);
    expect(shouldSkipFormReload({ suppressKey: 'S__2026-03', loadKey: 'S__2026-04', previousLoadKey: 'S__2026-03' })).toBe(false);
    expect(shouldSkipFormReload({ suppressKey: 'S__2026-03', loadKey: 'T__2026-03', previousLoadKey: 'S__2026-03' })).toBe(false);
    expect(shouldSkipFormReload({ suppressKey: null, loadKey: 'S__2026-03', previousLoadKey: 'S__2026-03' })).toBe(false);
  });
});

describe('invalid amounts are rejected, never turned into 0', () => {
  it.each([
    ['missing amount', [{ revenue_head_id: IDS.billing }]],
    ['null amount', [{ revenue_head_id: IDS.billing, amount: null }]],
    ['text amount', [{ revenue_head_id: IDS.billing, amount: 'abc' }]],
    ['"NaN" string', [{ revenue_head_id: IDS.billing, amount: 'NaN' }]],
    ['"Infinity" string', [{ revenue_head_id: IDS.billing, amount: 'Infinity' }]],
    ['too large', [{ revenue_head_id: IDS.billing, amount: 1e20 }]],
  ])('%s → INVALID_DATA and nothing written', async (_label, rows) => {
    const db = await buildFinanceDb();
    const before = await periodState(db);
    const r = await savePeriod(db, IDS.admin, { expected: 1, revenue: rows, expense: exp(1, 1) });
    expect(r).toMatchObject({ ok: false, code: 'INVALID_DATA' });
    expect(await periodState(db)).toEqual(before);
  });

  it('budget and spread amounts are validated the same way', async () => {
    const db = await buildFinanceDb({ retire: true });
    const call = (changes) => asUser(db, IDS.admin, `SELECT finance.apply_site_setup_batch(NULL, ${jsonLit(changes)}) AS r`).then((x) => x.rows[0].r);
    const badBudget = await call([{ site_id: IDS.site, expected_setup_revision: 1, budget_upsert: [{ browser_id: 'b', effective_from: '2026-01', expected_revision: null, revenue_rows: [{ revenue_head_id: IDS.billing, amount: null }] }] }]);
    expect(badBudget.code).toBe('INVALID_DATA');
    const badSpread = await call([{ site_id: IDS.site, expected_setup_revision: 1, spread_upsert: [{ browser_id: 's', child_head_id: IDS.rent, total_amount: 'NaN', start_period: '2026-01', months: 3 }] }]);
    expect(badSpread.code).toBe('INVALID_DATA');
    expect(await count(db, `SELECT count(*) AS n FROM finance.cost_allocations`)).toBe(0);
  });
});

describe('request ids are bound to their site, month and figures', () => {
  it('the same request id for another month is refused, not replayed', async () => {
    const db = await buildFinanceDb();
    expect((await savePeriod(db, IDS.admin, { expected: 1, requestId: 'req-A', revenue: rev(10), expense: exp(1, 1) })).ok).toBe(true);
    const other = await savePeriod(db, IDS.admin, { period: '2026-04', expected: 0, requestId: 'req-A', revenue: rev(99), expense: exp(9, 9) });
    expect(other.code).toBe('DUPLICATE_REQUEST');
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_entries WHERE period_key = '2026-04'`)).toBe(0);
  });

  it('the same request id with different figures is refused', async () => {
    const db = await buildFinanceDb();
    await savePeriod(db, IDS.admin, { expected: 1, requestId: 'req-B', revenue: rev(10), expense: exp(1, 1) });
    const changed = await savePeriod(db, IDS.admin, { expected: 1, requestId: 'req-B', revenue: rev(11), expense: exp(1, 1) });
    expect(changed.code).toBe('DUPLICATE_REQUEST');
    expect((await periodState(db)).revenue).toEqual({ [IDS.billing]: 10 });
  });

  it('a true retry (same id, same month, same figures) is still replayed', async () => {
    const db = await buildFinanceDb();
    const args = { expected: 1, requestId: 'req-C', revenue: rev(10), expense: exp(1, 1) };
    await savePeriod(db, IDS.admin, args);
    expect(await savePeriod(db, IDS.admin, args)).toMatchObject({ ok: true, idempotent_replay: true });
  });

  it('Site Setup batch ids are bound to the same changes', async () => {
    const db = await buildFinanceDb({ retire: true });
    const call = (changes, id) => asUser(db, IDS.admin, `SELECT finance.apply_site_setup_batch(${lit(id)}, ${jsonLit(changes)}) AS r`).then((x) => x.rows[0].r);
    const c1 = [{ site_id: IDS.site, expected_setup_revision: 1, structure_remove: [IDS.salary] }];
    const c2 = [{ site_id: IDS.site2, expected_setup_revision: 1, structure_remove: [IDS.rent] }];
    expect((await call(c1, 'setup-1')).ok).toBe(true);
    expect((await call(c1, 'setup-1')).idempotent_replay).toBe(true);
    expect((await call(c2, 'setup-1')).code).toBe('DUPLICATE_REQUEST');
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE site_id = '${IDS.site2}'`)).toBe(1);
  });
});

describe('status handling', () => {
  it('NULL keeps the existing status; invalid statuses are rejected', async () => {
    const db = await buildFinanceDb();
    await db.exec(`UPDATE finance.period_entries SET status = 'draft' WHERE id = '${PE}'`);
    const r = await savePeriod(db, IDS.admin, { expected: 2, status: null, revenue: rev(5), expense: exp(1, 1) });
    expect(r.ok).toBe(true);
    expect((await periodState(db)).status).toBe('draft');
    const bad = await savePeriod(db, IDS.admin, { expected: 3, status: 'closed', revenue: rev(6), expense: exp(1, 1) });
    expect(bad.code).toBe('INVALID_DATA');
    expect((await periodState(db)).revenue).toEqual({ [IDS.billing]: 5 });
  });

  it('an approved month cannot be downgraded by a site manager; a finance admin can', async () => {
    const db = await buildFinanceDb();
    await db.exec(`UPDATE finance.period_entries SET status = 'approved' WHERE id = '${PE}'`);
    // Editing figures while keeping approval (status NULL) is allowed.
    expect((await savePeriod(db, IDS.manager, { expected: 2, status: null, revenue: rev(7), expense: exp(1, 1) })).ok).toBe(true);
    expect((await periodState(db)).status).toBe('approved');
    const down = await savePeriod(db, IDS.manager, { expected: 3, status: 'submitted', revenue: rev(7), expense: exp(1, 1) });
    expect(down.code).toBe('PERMISSION_DENIED');
    expect((await periodState(db)).status).toBe('approved');
    expect((await savePeriod(db, IDS.admin, { expected: 3, status: 'submitted', revenue: rev(7), expense: exp(1, 1) })).ok).toBe(true);
    expect((await periodState(db)).status).toBe('submitted');
  });
});

describe('reimbursement totals are recalculated on explicit save', () => {
  it('esicBill follows the reimbursement lines (added, changed, emptied)', () => {
    const base = { saleRevenue: 1000, esicBill: 500, reimbursements: [{ id: 'r1', type: 'esic', amount: 500 }] };
    const changed = applyReimbursementsToRecord(base, [
      { id: 'r1', type: 'esic', amount: '700' },
      { id: 'r2', type: 'pf', amount: '300' },
    ]);
    expect(changed.esicBill).toBe(1000);
    expect(changed.reimbursements.map((r) => r.amount)).toEqual([700, 300]);
    expect(changed.saleRevenue).toBe(1000);
    const zero = applyReimbursementsToRecord(base, [{ id: 'r1', type: 'esic', amount: '' }]);
    expect(zero.esicBill).toBeUndefined();
    const none = applyReimbursementsToRecord(base, []);
    expect(none.esicBill).toBeUndefined();
    expect(none.reimbursements).toBeUndefined();
  });
});

describe('Site Setup draft recovery is safe against library / parent changes', () => {
  const baseline = {
    parents: [{ key: 'adminMisc', label: 'Admin & Misc' }],
    library: [{ key: 'rent', label: 'Rent (renamed by someone else)', parent: 'adminMisc' }, { key: 'salary', label: 'Salaries', parent: 'adminMisc' }],
    sites: [{ id: 'S', setupRevision: 4, structure: [{ parent: 'adminMisc', children: ['rent'] }], estimates: [] }],
  };

  it('restores the site changes, keeps the current library and parents, re-adds only new heads', () => {
    const draft = {
      parents: [{ key: 'adminMisc', label: 'Admin (old label)' }],
      library: [
        { key: 'rent', label: 'Rent', parent: 'adminMisc' },
        { key: 'salary', label: 'Salaries', parent: 'adminMisc' },
        { key: 'newHead', label: 'New head', parent: 'adminMisc', custom: true },
      ],
      sites: [{ id: 'S', setupRevision: 4, structure: [{ parent: 'adminMisc', children: ['rent', 'newHead'] }], estimates: [] }],
    };
    const r = buildSetupDraftRestore(draft, baseline);
    expect(r.restorable).toBe(true);
    expect(r.state.library.find((h) => h.key === 'rent').label).toBe('Rent (renamed by someone else)');
    expect(r.state.parents[0].label).toBe('Admin & Misc');
    expect(r.state.library.map((h) => h.key)).toEqual(['rent', 'salary', 'newHead']);
    expect(r.droppedLibraryEdits).toEqual(expect.arrayContaining(['rent']));
    expect(r.droppedParentEdits).toEqual(['adminMisc']);
  });

  it('is not restorable when a site changed, or when it uses a group / head that no longer exists', () => {
    const stale = { ...baseline, sites: [{ ...baseline.sites[0], setupRevision: 3 }] };
    expect(buildSetupDraftRestore(stale, baseline).restorable).toBe(false);
    const orphanParent = {
      ...baseline,
      sites: [{ ...baseline.sites[0], structure: [{ parent: 'goneGroup', children: ['rent'] }] }],
      parents: [],
    };
    expect(buildSetupDraftRestore(orphanParent, baseline)).toMatchObject({ restorable: false });
    const orphanHead = {
      ...baseline,
      library: [],
      sites: [{ ...baseline.sites[0], structure: [{ parent: 'adminMisc', children: ['ghost'] }] }],
    };
    expect(buildSetupDraftRestore(orphanHead, baseline)).toMatchObject({ restorable: false });
  });
});

describe('conflict panel wording is business language', () => {
  it('labels heads, formats money and summarises reimbursements', () => {
    const labelFor = (k) => ({ rent: 'Rent', saleRevenue: 'Sale Revenue' }[k] || k);
    expect(describeConflictField('rent', 25000, labelFor)).toEqual({ label: 'Rent', value: '₹25,000' });
    expect(describeConflictField('reimbursements', [{ type: 'esic', amount: 500 }, { type: 'pf', amount: 300 }], labelFor))
      .toEqual({ label: 'Reimbursements', value: '2 items · ₹800' });
    expect(describeConflictField('creditNoteRemark', '', labelFor)).toEqual({ label: 'Credit note remark', value: '—' });
  });
});

describe('history keeps site and month for lines removed by a cascade', () => {
  it('deleting a site records each figure line with its site and month', async () => {
    const db = await buildFinanceDb();
    await asUser(db, IDS.admin, `DELETE FROM finance.sites WHERE id = '${IDS.site2}'`);
    const rows = (await db.query(`SELECT site_id, period_key FROM finance.figure_change_history
      WHERE operation = 'DELETE' AND table_name = 'expense_entry_lines'`)).rows;
    expect(rows).toEqual([{ site_id: IDS.site2, period_key: '2026-03' }]);
  });

  it('budget lines removed with their version keep the site', async () => {
    const db = await buildFinanceDb({ retire: true });
    await asUser(db, IDS.admin, `SELECT finance.apply_site_setup_batch(NULL, ${jsonLit([{ site_id: IDS.site, expected_setup_revision: 1, budget_upsert: [{ browser_id: 'b1', effective_from: '2026-01', expected_revision: null, revenue_rows: rev(100), expense_rows: [] }] }])})`);
    await asUser(db, IDS.admin, `SELECT finance.apply_site_setup_batch(NULL, ${jsonLit([{ site_id: IDS.site, expected_setup_revision: 1, budget_remove: [{ browser_id: 'b1', expected_revision: 1 }] }])})`);
    const rows = (await db.query(`SELECT site_id FROM finance.figure_change_history
      WHERE operation = 'DELETE' AND table_name = 'budget_revenue_lines'`)).rows;
    expect(rows).toEqual([{ site_id: IDS.site }]);
  });
});

describe('re-apply marker is stored in the database, not in a session setting', () => {
  it('running migration A twice without a rollback does not move revisions', async () => {
    const db = await buildFinanceDb();
    await db.exec(readMigration('20261130140000_finance_pl_concurrency_atomic.sql'));
    expect((await periodState(db)).revision).toBe(1);
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_entry_snapshots`)).toBe(2);
  });

  it('rollback then re-apply advances every revision once', async () => {
    const db = await buildFinanceDb();
    await db.exec(readRollback('20261130140000_finance_pl_concurrency_atomic_down.sql'));
    expect(await count(db, `SELECT count(*) AS n FROM finance.pl_occ_state WHERE rolled_back_at IS NOT NULL`)).toBe(1);
    await db.exec(readMigration('20261130140000_finance_pl_concurrency_atomic.sql'));
    expect((await periodState(db)).revision).toBe(2);
    expect(await count(db, `SELECT count(*) AS n FROM finance.pl_occ_state WHERE rolled_back_at IS NULL`)).toBe(1);
  });
});

describe('tab ids are per page load (a duplicated tab gets its own id)', () => {
  it('ignores an id copied in sessionStorage', async () => {
    const store = new Map([['indus.finance.pl.draftTabId', 'copied-from-original-tab']]);
    vi.stubGlobal('sessionStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
    vi.resetModules();
    const { getLedgerTabId } = await import('../src/pages/finance/site-ledger/persistence/draftSession.js');
    const id = getLedgerTabId();
    expect(id).not.toBe('copied-from-original-tab');
    expect(getLedgerTabId()).toBe(id);
    vi.unstubAllGlobals();
  });
});
