/**
 * Finance → P&L Phase 3 concurrency — database level, against the REAL migrations in PGlite.
 * Covers: simultaneous users / browsers / tabs, delayed (stale) requests, retries, lost responses,
 * failures mid-save, legacy writers, audit history, recovery, permissions, legacy retirement,
 * Site Setup OCC, safe head removal, and both rollbacks.
 *
 * PGlite is single-connection, so "simultaneous" is the worst-case interleaving: both clients
 * read the same revision, then write one after the other (exactly what two browsers do).
 */
import { describe, expect, it, vi } from 'vitest';

// PGlite builds a full database per test; allow for a busy CI machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
import {
  IDS, asUser, buildFinanceDb, jsonLit, lit, periodState, readManual, readMigration, readRollback, savePeriod,
} from './helpers/financePlDb.js';

const PE = 'ffffffff-0000-4000-8000-000000000001';
const PE2 = 'ffffffff-0000-4000-8000-000000000002';
const rev = (amount) => [{ revenue_head_id: IDS.billing, amount }];
const exp = (rent, salary) => [
  { child_head_id: IDS.rent, amount: rent },
  { child_head_id: IDS.salary, amount: salary },
];
const REIMB = '{"reimbursements":[{"id":"r1","type":"esic","amount":500}]}';

async function count(db, sql) {
  return Number((await db.query(sql)).rows[0].n);
}

describe('migration preserves existing data', () => {
  it('adds revision 1, keeps every amount and note, and snapshots every month', async () => {
    const before = await buildFinanceDb({ atomic: false });
    const after = await buildFinanceDb({ atomic: true });
    const strip = (s) => ({ ...s, revision: null });
    expect(strip(await periodState(after))).toEqual(strip(await periodState(before)));
    expect((await periodState(after)).revision).toBe(1);
    expect(await count(after, `SELECT count(*) AS n FROM finance.period_entry_snapshots WHERE source = 'baseline'`)).toBe(2);
    expect(await count(after, `SELECT count(*) AS n FROM finance.sites WHERE setup_revision = 1`)).toBe(2);
  });

  it('re-applying after a rollback advances every revision once and keeps the data', async () => {
    const db = await buildFinanceDb({ atomic: true });
    const before = await periodState(db);
    await db.exec(readRollback('20261130140000_finance_pl_concurrency_atomic_down.sql'));
    await db.exec(readMigration('20261130140000_finance_pl_concurrency_atomic.sql'));
    const after = await periodState(db);
    expect({ ...after, revision: null }).toEqual({ ...before, revision: null });
    expect(after.revision).toBe(2);
    expect(await count(db, `SELECT min(setup_revision) AS n FROM finance.sites`)).toBe(2);
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_entry_snapshots`)).toBe(4);
    // A browser that read revision 1 before / during the rollback window is rejected.
    expect((await savePeriod(db, IDS.admin, { expected: 1, revenue: rev(1), expense: exp(1, 1) })).code).toBe('REVISION_CONFLICT');
  });

  it('rollback → legacy writes (no revision bump) → re-apply: the old revision is rejected', async () => {
    const db = await buildFinanceDb({ atomic: true });
    await db.exec(readRollback('20261130140000_finance_pl_concurrency_atomic_down.sql'));
    // While rolled back an old-path write changes figures without bumping the revision.
    await asUser(db, IDS.admin, `SELECT finance.replace_period_entry_lines('${PE}'::uuid, ${jsonLit(rev(555))}, ${jsonLit(exp(1, 1))})`);
    expect((await periodState(db)).revision).toBe(1);
    await db.exec(readMigration('20261130140000_finance_pl_concurrency_atomic.sql'));
    expect((await savePeriod(db, IDS.userB, { expected: 1, revenue: rev(1), expense: exp(1, 1) })).code).toBe('REVISION_CONFLICT');
    expect((await periodState(db)).revenue).toEqual({ [IDS.billing]: 555 });
  });

  it('refuses to run before the change-history migration', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite();
    await db.exec('CREATE SCHEMA finance;');
    await expect(db.exec(readMigration('20261130140000_finance_pl_concurrency_atomic.sql'))).rejects.toThrow(/20261123150000/);
  });
});

describe('two users / browsers / tabs on the same site-month', () => {
  it('second writer gets REVISION_CONFLICT and the first writer\'s figures survive', async () => {
    const db = await buildFinanceDb();
    // Both opened March at revision 1. A changes Rent, B changes Salaries.
    const a = await savePeriod(db, IDS.admin, { expected: 1, notes: REIMB, revenue: rev(100000), expense: exp(25000, 50000) });
    expect(a).toMatchObject({ ok: true, revision: 2 });
    const b = await savePeriod(db, IDS.userB, { expected: 1, notes: REIMB, revenue: rev(100000), expense: exp(20000, 60000) });
    expect(b).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', expected_revision: 1, current_revision: 2 });
    // Server copy for the conflict UI, by head code.
    const codes = Object.fromEntries(b.server.expense.map((l) => [l.code, Number(l.amount)]));
    expect(codes).toEqual({ rent: 25000, salary: 50000 });
    expect(b.server.revision).toBe(2);

    const s = await periodState(db);
    expect(s.expense).toEqual({ [IDS.rent]: 25000, [IDS.salary]: 50000 });
    expect(s.revision).toBe(2);

    // B re-applies its change on revision 2 → both changes kept.
    const b2 = await savePeriod(db, IDS.userB, { expected: 2, notes: REIMB, revenue: rev(100000), expense: exp(25000, 60000) });
    expect(b2).toMatchObject({ ok: true, revision: 3 });
    expect((await periodState(db)).expense).toEqual({ [IDS.rent]: 25000, [IDS.salary]: 60000 });
  });

  it('two tabs of the SAME user are protected the same way', async () => {
    const db = await buildFinanceDb();
    expect((await savePeriod(db, IDS.admin, { expected: 1, revenue: rev(1), expense: exp(1, 1) })).ok).toBe(true);
    const tab2 = await savePeriod(db, IDS.admin, { expected: 1, revenue: rev(2), expense: exp(2, 2) });
    expect(tab2.code).toBe('REVISION_CONFLICT');
    expect((await periodState(db)).revenue).toEqual({ [IDS.billing]: 1 });
  });

  it('two users creating a brand-new month: only one wins', async () => {
    const db = await buildFinanceDb();
    const a = await savePeriod(db, IDS.admin, { period: '2026-04', expected: 0, revenue: rev(10), expense: exp(1, 2) });
    const b = await savePeriod(db, IDS.userB, { period: '2026-04', expected: 0, revenue: rev(99), expense: exp(9, 9) });
    expect(a).toMatchObject({ ok: true, revision: 1 });
    expect(b.code).toBe('REVISION_CONFLICT');
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_entries WHERE period_key = '2026-04'`)).toBe(1);
  });

  it('a delayed (stale) request that arrives after newer saves cannot overwrite them', async () => {
    const db = await buildFinanceDb();
    await savePeriod(db, IDS.admin, { expected: 1, revenue: rev(200), expense: exp(1, 1) });
    await savePeriod(db, IDS.admin, { expected: 2, revenue: rev(300), expense: exp(1, 1) });
    const late = await savePeriod(db, IDS.userB, { expected: 1, revenue: rev(50), expense: exp(0, 0), requestId: 'late-1' });
    expect(late.code).toBe('REVISION_CONFLICT');
    expect((await periodState(db))).toMatchObject({ revision: 3, revenue: { [IDS.billing]: 300 } });
  });

  it('notes / reimbursements: a stale figures save cannot wipe reimbursements saved elsewhere', async () => {
    const db = await buildFinanceDb();
    const withNew = '{"reimbursements":[{"id":"r1","type":"esic","amount":500},{"id":"r2","type":"pf","amount":900}]}';
    expect((await savePeriod(db, IDS.admin, { expected: 1, notes: withNew, revenue: rev(100000), expense: exp(20000, 50000) })).ok).toBe(true);
    // Stale tab (opened before) saves figures with its old notes copy.
    const stale = await savePeriod(db, IDS.userB, { expected: 1, notes: REIMB, revenue: rev(100000), expense: exp(21000, 50000) });
    expect(stale.code).toBe('REVISION_CONFLICT');
    expect(stale.server.notes).toBe(withNew);
    expect((await periodState(db)).notes).toBe(withNew);
  });
});

describe('retries and failures', () => {
  it('same request_id twice → original result replayed, nothing written twice', async () => {
    const db = await buildFinanceDb();
    const args = { expected: 1, requestId: 'req-1', revenue: rev(111), expense: exp(1, 2) };
    const first = await savePeriod(db, IDS.admin, args);
    const historyAfterFirst = await count(db, `SELECT count(*) AS n FROM finance.figure_change_history`);
    const second = await savePeriod(db, IDS.admin, args);
    expect(first).toMatchObject({ ok: true, revision: 2 });
    expect(second).toMatchObject({ ok: true, revision: 2, idempotent_replay: true });
    expect((await periodState(db)).revision).toBe(2);
    expect(await count(db, `SELECT count(*) AS n FROM finance.figure_change_history`)).toBe(historyAfterFirst);
  });

  it('saving an unchanged month is a no-op (no new revision, no history rows)', async () => {
    const db = await buildFinanceDb();
    const historyBefore = await count(db, `SELECT count(*) AS n FROM finance.figure_change_history`);
    const r = await savePeriod(db, IDS.admin, { expected: 1, notes: REIMB, revenue: rev(100000), expense: exp(20000, 50000) });
    expect(r).toMatchObject({ ok: true, no_change: true, revision: 1 });
    expect((await periodState(db)).revision).toBe(1);
    expect(await count(db, `SELECT count(*) AS n FROM finance.figure_change_history`)).toBe(historyBefore);
  });

  it('a request_id cannot be replayed by another user', async () => {
    const db = await buildFinanceDb();
    await savePeriod(db, IDS.admin, { expected: 1, requestId: 'req-x', revenue: rev(1), expense: exp(1, 1) });
    const other = await savePeriod(db, IDS.userB, { expected: 1, requestId: 'req-x', revenue: rev(1), expense: exp(1, 1) });
    expect(other.code).toBe('DUPLICATE_REQUEST');
  });

  it('lost response: retry with a new request id and the same content succeeds without a new revision', async () => {
    const db = await buildFinanceDb();
    await savePeriod(db, IDS.admin, { expected: 1, requestId: 'lost', notes: REIMB, revenue: rev(5), expense: exp(6, 7) });
    // Browser never saw the response, still thinks revision 1. Client audit stamp differs.
    const notesWithAudit = JSON.stringify({ ...JSON.parse(REIMB), audit: { updatedAt: 'x' } });
    const retry = await savePeriod(db, IDS.admin, { expected: 1, requestId: 'retry', notes: notesWithAudit, revenue: rev(5), expense: exp(6, 7) });
    expect(retry).toMatchObject({ ok: true, no_change: true, current_revision: 2 });
    expect((await periodState(db)).revision).toBe(2);
  });

  it('failure in the middle of a save writes nothing (header and lines are one transaction)', async () => {
    const db = await buildFinanceDb();
    const before = await periodState(db);
    // Simulated database failure while the expense lines are written (after the header update).
    await db.exec(`CREATE FUNCTION public.test_boom() RETURNS trigger LANGUAGE plpgsql AS $q$ BEGIN RAISE EXCEPTION 'disk full'; END $q$;
      CREATE TRIGGER test_boom BEFORE INSERT OR UPDATE ON finance.expense_entry_lines FOR EACH ROW EXECUTE FUNCTION public.test_boom();`);
    await expect(asUser(db, IDS.admin, `SELECT finance.save_period_entry_atomic(
      ${lit(IDS.site)}::uuid, '2026-03', ${lit(JSON.stringify({ ...JSON.parse(REIMB), creditNoteRemark: 'changed' }))}, 'submitted', 1, 'boom',
      ${jsonLit(rev(1))}, ${jsonLit([{ child_head_id: IDS.rent, amount: 1 }, { child_head_id: IDS.salary, amount: 2 }])})`))
      .rejects.toThrow(/disk full/);
    await db.exec(`DROP TRIGGER test_boom ON finance.expense_entry_lines;`);
    expect(await periodState(db)).toEqual(before);
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_save_requests WHERE request_id = 'boom'`)).toBe(0);
  });

  it('invalid payloads are rejected before any write', async () => {
    const db = await buildFinanceDb();
    const dup = await savePeriod(db, IDS.admin, { expected: 1, revenue: rev(1), expense: [{ child_head_id: IDS.rent, amount: 1 }, { child_head_id: IDS.rent, amount: 2 }] });
    expect(dup).toMatchObject({ ok: false, code: 'INVALID_DATA' });
    const unknown = await savePeriod(db, IDS.admin, { expected: 1, revenue: [{ revenue_head_id: IDS.site, amount: 1 }] });
    expect(unknown).toMatchObject({ ok: false, code: 'INVALID_DATA' });
    const bad = await savePeriod(db, IDS.admin, { expected: 1, revenue: [{ revenue_head_id: IDS.billing, amount: 'abc' }] });
    expect(bad).toMatchObject({ ok: false, code: 'INVALID_DATA' });
    expect((await periodState(db)).revision).toBe(1);
  });
});

describe('status changes are never treated as "same content"', () => {
  it('a retry that changes only the status is not reported as already saved', async () => {
    const db = await buildFinanceDb();
    await savePeriod(db, IDS.admin, { expected: 1, notes: REIMB, revenue: rev(7), expense: exp(1, 1) });
    const r = await savePeriod(db, IDS.admin, { expected: 1, notes: REIMB, status: 'approved', revenue: rev(7), expense: exp(1, 1) });
    expect(r.code).toBe('REVISION_CONFLICT');
    expect((await periodState(db)).status).toBe('submitted');
  });
});

describe('legacy writers (old browser tabs) are detected, not lost', () => {
  it('a legacy replace_period_entry_lines write bumps the revision, so a stale atomic save conflicts', async () => {
    const db = await buildFinanceDb();
    await asUser(db, IDS.admin, `SELECT finance.replace_period_entry_lines('${PE}'::uuid, ${jsonLit(rev(777))}, ${jsonLit(exp(1, 1))})`);
    expect((await periodState(db)).revision).toBeGreaterThan(1);
    const r = await savePeriod(db, IDS.userB, { expected: 1, revenue: rev(1), expense: exp(1, 1) });
    expect(r.code).toBe('REVISION_CONFLICT');
    expect((await periodState(db)).revenue).toEqual({ [IDS.billing]: 777 });
  });

  it('a client cannot set the revision itself on a direct update', async () => {
    const db = await buildFinanceDb();
    await asUser(db, IDS.admin, `UPDATE finance.period_entries SET revision = 1, notes = 'x' WHERE id = '${PE}'`);
    expect((await periodState(db)).revision).toBe(2);
    await asUser(db, IDS.admin, `UPDATE finance.period_entries SET revision = 99 WHERE id = '${PE}'`);
    expect((await periodState(db)).revision).toBe(2);
  });
});

describe('audit history and recovery', () => {
  it('records who changed which figure, before/after, with the request id', async () => {
    const db = await buildFinanceDb();
    await savePeriod(db, IDS.admin, { expected: 1, requestId: 'audit-1', notes: REIMB, revenue: rev(100000), expense: exp(25000, 50000) });
    const rows = (await db.query(`SELECT table_name, operation, head_id, old_amount::float AS o, new_amount::float AS n,
      request_id, actor_user_id, actor_email, site_id, period_key
      FROM finance.figure_change_history WHERE table_name = 'expense_entry_lines'`)).rows;
    // Only the edited head is touched (diff-applied lines).
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      operation: 'UPDATE', head_id: IDS.rent, o: 20000, n: 25000, request_id: 'audit-1',
      actor_user_id: IDS.admin, site_id: IDS.site, period_key: '2026-03',
    });
    expect(rows[0].actor_email).toMatch(/@test\.local$/);
  });

  it('restores a month to an earlier snapshot as a new revision (finance admin only)', async () => {
    const db = await buildFinanceDb();
    const original = await periodState(db);
    await savePeriod(db, IDS.admin, { expected: 1, notes: null, revenue: rev(1), expense: exp(0, 0), allowClear: true });
    const snapId = Number((await db.query(`SELECT id FROM finance.period_entry_snapshots
      WHERE period_entry_id = '${PE}' AND revision = 1`)).rows[0].id);

    const denied = (await asUser(db, IDS.manager, `SELECT finance.restore_period_entry_snapshot(${snapId}, 2, 'restore-m') AS r`)).rows[0].r;
    expect(denied.code).toBe('PERMISSION_DENIED');

    const stale = (await asUser(db, IDS.admin, `SELECT finance.restore_period_entry_snapshot(${snapId}, 1, 'restore-s') AS r`)).rows[0].r;
    expect(stale.code).toBe('REVISION_CONFLICT');

    const ok = (await asUser(db, IDS.admin, `SELECT finance.restore_period_entry_snapshot(${snapId}, 2, 'restore-1') AS r`)).rows[0].r;
    expect(ok).toMatchObject({ ok: true, revision: 3, restored_from_revision: 1 });
    const now = await periodState(db);
    expect({ ...now, revision: null }).toEqual({ ...original, revision: null });
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_entry_snapshots WHERE source = 'restore'`)).toBe(1);
  });

  it('deleting a whole site is recorded line by line (recoverable from history)', async () => {
    const db = await buildFinanceDb();
    await asUser(db, IDS.admin, `DELETE FROM finance.sites WHERE id = '${IDS.site2}'`);
    const rows = (await db.query(`SELECT table_name, old_amount::float AS o FROM finance.figure_change_history
      WHERE operation = 'DELETE' ORDER BY table_name`)).rows;
    expect(rows).toEqual(expect.arrayContaining([
      { table_name: 'expense_entry_lines', o: 9000 },
      { table_name: 'period_entries', o: null },
    ]));
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_entry_snapshots WHERE period_entry_id = '${PE2}'`)).toBe(1);
  });

  it('history and snapshots cannot be written or altered from the browser', async () => {
    const db = await buildFinanceDb();
    await expect(asUser(db, IDS.admin, `DELETE FROM finance.figure_change_history`)).rejects.toThrow(/permission/i);
    await expect(asUser(db, IDS.admin, `UPDATE finance.period_entry_snapshots SET notes = 'x'`)).rejects.toThrow(/permission/i);
    await expect(asUser(db, IDS.admin, `SELECT * FROM finance.period_save_requests`)).rejects.toThrow(/permission/i);
  });
});

describe('permissions are preserved', () => {
  it('site manager can save own site; not another site; outsider cannot save', async () => {
    const db = await buildFinanceDb();
    expect((await savePeriod(db, IDS.manager, { expected: 1, revenue: rev(1), expense: exp(1, 1) })).ok).toBe(true);
    expect((await savePeriod(db, IDS.manager, { site: IDS.site2, expected: 1, revenue: rev(1), expense: [] })).code).toBe('PERMISSION_DENIED');
    expect((await savePeriod(db, IDS.outsider, { expected: 2, revenue: rev(1), expense: exp(1, 1) })).code).toBe('PERMISSION_DENIED');
  });

  it('internal helpers are not callable from the API', async () => {
    const db = await buildFinanceDb();
    await expect(asUser(db, IDS.admin, `SELECT finance._period_server_snapshot('${PE}')`)).rejects.toThrow(/permission/i);
    await expect(asUser(db, IDS.admin, `SELECT finance.purge_period_save_requests()`)).rejects.toThrow(/permission/i);
  });
});

describe('retiring legacy write paths (20261130141000, supabase/manual)', () => {
  it('blocks every direct browser write and legacy RPC, keeps reads and the atomic RPCs', async () => {
    const db = await buildFinanceDb({ retire: true });
    const blocked = [
      `SELECT finance.replace_period_entry_lines('${PE}'::uuid, '[]'::jsonb, '[]'::jsonb)`,
      `SELECT finance.replace_budget_lines('${PE}'::uuid, '[]'::jsonb, '[]'::jsonb)`,
      `SELECT finance.replace_site_structure('${IDS.site}'::uuid, '[]'::jsonb)`,
      `DELETE FROM finance.expense_entry_lines`,
      `UPDATE finance.revenue_entry_lines SET amount = 0`,
      `INSERT INTO finance.period_entries (site_id, period_key) VALUES ('${IDS.site}', '2030-01')`,
      `DELETE FROM finance.period_entries`,
      `DELETE FROM finance.site_expense_structure`,
      `DELETE FROM finance.cost_allocations`,
      `DELETE FROM finance.budget_versions`,
      `UPDATE finance.sites SET name = 'x'`,
      `INSERT INTO finance.sites (code, name) VALUES ('NEW', 'New site')`,
      `DELETE FROM finance.sites WHERE id = '${IDS.site2}'`,
      `DELETE FROM finance.expense_child_heads WHERE id = '${IDS.power}'`,
    ];
    for (const sql of blocked) {
      await expect(asUser(db, IDS.admin, sql), sql).rejects.toThrow(/permission denied/i);
    }
    const read = await asUser(db, IDS.admin, `SELECT count(*)::int AS n FROM finance.expense_entry_lines`);
    expect(read.rows[0].n).toBe(3);
    expect((await savePeriod(db, IDS.admin, { expected: 1, revenue: rev(5), expense: exp(5, 5) })).ok).toBe(true);
    // Head library create / rename stay as they are (admin-only RLS).
    await asUser(db, IDS.admin, `UPDATE finance.expense_child_heads SET label = 'Rent (office)' WHERE id = '${IDS.rent}'`);
    // Server jobs (service_role) keep working and are still revision-bumped + recorded.
    await db.exec(`SET ROLE service_role; DELETE FROM finance.expense_entry_lines WHERE child_head_id = '${IDS.salary}' AND period_entry_id = '${PE}'; RESET ROLE;`);
    expect((await periodState(db)).revision).toBe(3);
  });

  it('refuses to run before the atomic migration', async () => {
    const db = await buildFinanceDb({ atomic: false });
    await expect(db.exec(readManual('20261130141000_finance_pl_retire_legacy_writes.sql'))).rejects.toThrow(/20261130140000/);
  });
});

describe('Site Setup — apply_site_setup_batch (all sites in one transaction)', () => {
  const batchSql = (changes, requestId = null) =>
    `SELECT finance.apply_site_setup_batch(${lit(requestId)}, ${jsonLit(changes)}) AS r`;
  const batch = async (db, uid, changes, requestId) => (await asUser(db, uid, batchSql(changes, requestId))).rows[0].r;
  const change = (expected, parts = {}, site = IDS.site) => ({ site_id: site, expected_setup_revision: expected, ...parts });
  const budget = (id, from, expected, amount = 1000) => ({
    browser_id: id, effective_from: from, note: 'FY', expected_revision: expected,
    revenue_rows: rev(amount), expense_rows: exp(amount / 10, amount / 5),
  });

  it('saves structure + spread + budget atomically; a stale second tab is rejected', async () => {
    const db = await buildFinanceDb({ retire: true });
    const a = await batch(db, IDS.admin, [change(1, {
      structure_upsert: [{ parent_head_id: IDS.parent, child_head_id: IDS.power, sort_order: 2 }],
      spread_upsert: [{ browser_id: 'sp-1', child_head_id: IDS.rent, total_amount: 12000, start_period: '2026-01', months: 12 }],
      budget_upsert: [budget('est-1', '2026-01', null, 90000)],
    })]);
    expect(a.ok).toBe(true);
    expect(a.sites[0]).toMatchObject({ site_code: 'SITE-A', setup_revision: 2, budget_revisions: { 'est-1': 1 } });
    const b = await batch(db, IDS.userB, [change(1, { structure_remove: [IDS.power] })]);
    expect(b).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', current_revision: 2, rolled_back: true });
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE site_id = '${IDS.site}'`)).toBe(3);
    expect(await count(db, `SELECT count(*) AS n FROM finance.budget_expense_lines`)).toBe(2);
  });

  it('two sites in one save: if the second conflicts, the first is NOT saved either', async () => {
    const db = await buildFinanceDb({ retire: true });
    // Someone saved site B meanwhile.
    expect((await batch(db, IDS.userB, [change(1, { structure_remove: [IDS.rent] }, IDS.site2)])).ok).toBe(true);
    const r = await batch(db, IDS.admin, [
      change(1, { structure_remove: [IDS.salary] }),
      change(1, { structure_upsert: [{ parent_head_id: IDS.parent, child_head_id: IDS.power, sort_order: 1 }] }, IDS.site2),
    ]);
    expect(r).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', site_code: 'SITE-B', rolled_back: true });
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE site_id = '${IDS.site}'`)).toBe(2);
    expect(await count(db, `SELECT setup_revision AS n FROM finance.sites WHERE id = '${IDS.site}'`)).toBe(1);
  });

  it('a database error part-way through leaves every site unchanged', async () => {
    const db = await buildFinanceDb({ retire: true });
    await expect(asUser(db, IDS.admin, batchSql([
      change(1, { structure_remove: [IDS.salary] }),
      change(1, { spread_upsert: [{ browser_id: 'sp-bad', child_head_id: IDS.rent, total_amount: 100, start_period: '2026-01', months: 0 }] }, IDS.site2),
    ]))).rejects.toThrow();
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE site_id = '${IDS.site}'`)).toBe(2);
    expect(await count(db, `SELECT min(setup_revision) AS n FROM finance.sites`)).toBe(1);
  });

  it('retrying the same request after a lost response is replayed, not a false conflict', async () => {
    const db = await buildFinanceDb({ retire: true });
    const c = [change(1, { structure_remove: [IDS.salary] })];
    expect((await batch(db, IDS.admin, c, 'setup-req-1')).ok).toBe(true);
    const again = await batch(db, IDS.admin, c, 'setup-req-1');
    expect(again).toMatchObject({ ok: true, idempotent_replay: true });
    expect(await count(db, `SELECT setup_revision AS n FROM finance.sites WHERE id = '${IDS.site}'`)).toBe(2);
  });

  it('new site + its setup are created in the same transaction; a failure leaves no empty site', async () => {
    const db = await buildFinanceDb({ retire: true });
    const create = { code: 'SITE-N', name: 'New site', status: 'active', sort_order: 9 };
    await expect(asUser(db, IDS.admin, batchSql([{
      create,
      spread_upsert: [{ browser_id: 'sp-x', child_head_id: IDS.rent, total_amount: 1, start_period: '2026-01', months: 0 }],
    }]))).rejects.toThrow();
    expect(await count(db, `SELECT count(*) AS n FROM finance.sites WHERE code = 'SITE-N'`)).toBe(0);
    const ok = await batch(db, IDS.admin, [{
      create,
      structure_upsert: [{ parent_head_id: IDS.parent, child_head_id: IDS.rent, sort_order: 0 }],
      budget_upsert: [budget('est-n', '2026-04', null)],
    }]);
    expect(ok.sites[0]).toMatchObject({ site_code: 'SITE-N', created: true, setup_revision: 1 });
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure s JOIN finance.sites x ON x.id = s.site_id WHERE x.code = 'SITE-N'`)).toBe(1);
    // Same code from a second tab → conflict, no duplicate.
    expect((await batch(db, IDS.userB, [{ create }])).code).toBe('REVISION_CONFLICT');
    // Only finance admins create sites.
    expect((await batch(db, IDS.manager, [{ create: { code: 'SITE-M', name: 'M' } }])).code).toBe('PERMISSION_DENIED');
  });

  it('different budget versions of one site: two editors do not block each other; the same version conflicts', async () => {
    const db = await buildFinanceDb({ retire: true });
    await batch(db, IDS.admin, [change(1, { budget_upsert: [budget('v1', '2026-01', null), budget('v2', '2026-07', null)] })]);
    // A edits v1, B edits v2 (both loaded revision 1 of each version).
    expect((await batch(db, IDS.admin, [change(1, { budget_upsert: [budget('v1', '2026-01', 1, 2000)] })])).ok).toBe(true);
    expect((await batch(db, IDS.userB, [change(1, { budget_upsert: [budget('v2', '2026-07', 1, 3000)] })])).ok).toBe(true);
    // B edits v1 from a stale copy → conflict, A's v1 kept.
    expect((await batch(db, IDS.userB, [change(1, { budget_upsert: [budget('v1', '2026-01', 1, 9999)] })])).code).toBe('REVISION_CONFLICT');
    const v1 = (await db.query(`SELECT l.amount::float AS a FROM finance.budget_revenue_lines l JOIN finance.budget_versions v ON v.id = l.budget_version_id WHERE v.external_id = 'v1'`)).rows[0].a;
    expect(v1).toBe(2000);
    // Removing a version someone changed since → conflict.
    expect((await batch(db, IDS.userB, [change(1, { budget_remove: [{ browser_id: 'v1', expected_revision: 1 }] })])).code).toBe('REVISION_CONFLICT');
    // Budget-only saves do not advance the site's setup revision.
    expect(await count(db, `SELECT setup_revision AS n FROM finance.sites WHERE id = '${IDS.site}'`)).toBe(1);
  });

  it('saving a budget keeps its existing status (no silent re-activation)', async () => {
    const db = await buildFinanceDb({ retire: true });
    await batch(db, IDS.admin, [change(1, { budget_upsert: [budget('v1', '2026-01', null)] })]);
    await db.exec(`UPDATE finance.budget_versions SET status = 'superseded' WHERE external_id = 'v1'`); // service-side status change
    const rev1 = await count(db, `SELECT revision AS n FROM finance.budget_versions WHERE external_id = 'v1'`);
    expect((await batch(db, IDS.admin, [change(1, { budget_upsert: [budget('v1', '2026-01', rev1, 5000)] })])).ok).toBe(true);
    expect((await db.query(`SELECT status FROM finance.budget_versions WHERE external_id = 'v1'`)).rows[0].status).toBe('superseded');
  });

  it('removing a component from a site never deletes its figures', async () => {
    const db = await buildFinanceDb({ retire: true });
    expect((await batch(db, IDS.admin, [change(1, { structure_remove: [IDS.salary] })])).ok).toBe(true);
    expect((await periodState(db)).expense[IDS.salary]).toBe(50000);
  });

  it('site details stay finance-admin only; managers can still edit structure', async () => {
    const db = await buildFinanceDb({ retire: true });
    expect((await batch(db, IDS.manager, [change(1, { meta: { name: 'Renamed' } })])).code).toBe('PERMISSION_DENIED');
    expect((await batch(db, IDS.manager, [change(1, { structure_remove: [IDS.salary] })])).ok).toBe(true);
    expect((await batch(db, IDS.admin, [change(2, { meta: { name: 'Renamed' } })])).ok).toBe(true);
    expect((await db.query(`SELECT name FROM finance.sites WHERE id = '${IDS.site}'`)).rows[0].name).toBe('Renamed');
  });

  it('a legacy direct structure write bumps setup_revision (old tabs are detected)', async () => {
    const db = await buildFinanceDb();
    await asUser(db, IDS.admin, `DELETE FROM finance.site_expense_structure WHERE site_id = '${IDS.site}' AND child_head_id = '${IDS.salary}'`);
    expect((await batch(db, IDS.admin, [change(1, { structure_remove: [IDS.rent] })])).code).toBe('REVISION_CONFLICT');
  });
});

describe('site delete — delete_site_atomic', () => {
  const del = async (db, uid, expected, code, site = IDS.site2) =>
    (await asUser(db, uid, `SELECT finance.delete_site_atomic(${lit(site)}::uuid, ${expected}::bigint, ${lit(code)}) AS r`)).rows[0].r;

  it('refuses a stale tab, a wrong confirmation and non-admins; deletes and records the cascade otherwise', async () => {
    const db = await buildFinanceDb({ retire: true });
    await asUser(db, IDS.admin, `SELECT finance.apply_site_setup_batch(NULL, ${jsonLit([{ site_id: IDS.site2, expected_setup_revision: 1, structure_upsert: [{ parent_head_id: IDS.parent, child_head_id: IDS.power, sort_order: 1 }] }])})`);
    expect((await del(db, IDS.admin, 1, 'SITE-B')).code).toBe('REVISION_CONFLICT');
    expect((await del(db, IDS.admin, 2, 'site-b')).code).toBe('INVALID_DATA');
    expect((await del(db, IDS.manager, 2, 'SITE-B')).code).toBe('PERMISSION_DENIED');
    expect(await count(db, `SELECT count(*) AS n FROM finance.sites WHERE id = '${IDS.site2}'`)).toBe(1);
    expect(await del(db, IDS.admin, 2, 'SITE-B')).toMatchObject({ ok: true, deleted: true, periods_removed: 1 });
    expect(await count(db, `SELECT count(*) AS n FROM finance.figure_change_history WHERE operation = 'DELETE' AND table_name = 'expense_entry_lines'`)).toBe(1);
    // Other sites untouched.
    expect((await periodState(db)).expense).toEqual({ [IDS.rent]: 20000, [IDS.salary]: 50000 });
  });
});

describe('safe cost-head removal (replaces cross-site detachChildHead)', () => {
  const retire = async (db, uid, id, confirm = null) =>
    (await asUser(db, uid, `SELECT finance.retire_expense_child_head(${lit(id)}::uuid, ${confirm == null ? 'NULL' : confirm}) AS r`)).rows[0].r;

  it('a head with figures on several sites is only deactivated — no figure on any site is deleted', async () => {
    const db = await buildFinanceDb({ retire: true });
    const r = await retire(db, IDS.admin, IDS.rent);
    expect(r).toMatchObject({ ok: true, action: 'deactivated', impact: { sites: 2, entry_lines: 2 } });
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_entry_lines WHERE child_head_id = '${IDS.rent}'`)).toBe(2);
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE child_head_id = '${IDS.rent}'`)).toBe(2);
  });

  it('a head without data but assigned to sites needs the site count confirmed', async () => {
    const db = await buildFinanceDb({ retire: true });
    await db.exec(`INSERT INTO finance.site_expense_structure (site_id, parent_head_id, child_head_id) VALUES ('${IDS.site}', '${IDS.parent}', '${IDS.power}')`);
    expect((await retire(db, IDS.admin, IDS.power)).code).toBe('DEPENDENCY_VIOLATION');
    expect((await retire(db, IDS.admin, IDS.power, 2)).code).toBe('DEPENDENCY_VIOLATION');
    expect(await retire(db, IDS.admin, IDS.power, 1)).toMatchObject({ ok: true, action: 'deleted' });
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_child_heads WHERE id = '${IDS.power}'`)).toBe(0);
  });

  it('only finance admins can remove heads', async () => {
    const db = await buildFinanceDb({ retire: true });
    expect((await retire(db, IDS.manager, IDS.power)).code).toBe('PERMISSION_DENIED');
  });

  it('FK failure during delete keeps site assignments (no half-done retire)', async () => {
    const db = await buildFinanceDb({ retire: true });
    // Extra FK on the head (not counted as figures/budgets/spreads) forces the DELETE path to
    // hit foreign_key_violation after structure delete — the subtransaction must roll that back.
    await db.exec(`
      CREATE TABLE finance._test_head_ref (
        child_head_id uuid PRIMARY KEY REFERENCES finance.expense_child_heads(id)
      );
      INSERT INTO finance.site_expense_structure (site_id, parent_head_id, child_head_id, sort_order)
        VALUES ('${IDS.site}', '${IDS.parent}', '${IDS.power}', 9);
      INSERT INTO finance._test_head_ref (child_head_id) VALUES ('${IDS.power}');
    `);
    const r = await retire(db, IDS.admin, IDS.power, 1);
    expect(r).toMatchObject({ ok: true, action: 'deactivated' });
    expect(r.impact?.sites).toBe(1);
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE child_head_id = '${IDS.power}'`)).toBe(1);
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_child_heads WHERE id = '${IDS.power}' AND is_active = false`)).toBe(1);
    // After the blocking reference is gone, a second retire with confirm completes the delete.
    await db.exec(`DROP TABLE IF EXISTS finance._test_head_ref`);
    expect(await retire(db, IDS.admin, IDS.power, 1)).toMatchObject({ ok: true, action: 'deleted' });
    expect(await count(db, `SELECT count(*) AS n FROM finance.expense_child_heads WHERE id = '${IDS.power}'`)).toBe(0);
    expect(await count(db, `SELECT count(*) AS n FROM finance.site_expense_structure WHERE child_head_id = '${IDS.power}'`)).toBe(0);
  });

  it('retire_expense_child_head takes the same advisory lock key as setup batch head removals', async () => {
    const db = await buildFinanceDb({ retire: true });
    const def = (await db.query(`
      SELECT pg_get_functiondef('finance.retire_expense_child_head(uuid, integer)'::regprocedure) AS d
    `)).rows[0].d;
    expect(def).toMatch(/pg_advisory_xact_lock\(hashtextextended\('finance\.head:'/);
    expect(def).toMatch(/EXCEPTION WHEN foreign_key_violation/);
    expect(def).toMatch(/DELETE FROM finance\.site_expense_structure/);
    expect(def).toMatch(/DELETE FROM finance\.expense_child_heads/);
  });
});

describe('rollback plan', () => {
  it('both rollbacks apply cleanly, keep every figure and the recovery data, and restore the legacy path', async () => {
    const db = await buildFinanceDb({ retire: true });
    await savePeriod(db, IDS.admin, { expected: 1, notes: REIMB, revenue: rev(4242), expense: exp(1, 2) });
    const before = await periodState(db);
    await db.exec(readRollback('20261130141000_finance_pl_retire_legacy_writes_down.sql'));
    await db.exec(readRollback('20261130140000_finance_pl_concurrency_atomic_down.sql'));
    const after = await periodState(db);
    expect(after).toEqual(before);
    expect(await count(db, `SELECT count(*) AS n FROM finance.figure_change_history`)).toBeGreaterThan(0);
    expect(await count(db, `SELECT count(*) AS n FROM finance.period_entry_snapshots`)).toBeGreaterThan(0);
    // Legacy RPC works again for the old frontend.
    const n = (await asUser(db, IDS.admin, `SELECT finance.replace_period_entry_lines('${PE}'::uuid, ${jsonLit(rev(1))}, '[]'::jsonb) AS n`)).rows[0].n;
    expect(n).toBe(1);
    await expect(asUser(db, IDS.admin, `SELECT finance.save_period_entry_atomic(NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL)`)).rejects.toThrow(/does not exist/);
  });
});
