/**
 * Production runner (scripts/pnl-migration/run.mjs) against PGlite through a stand-in for the Supabase client:
 * the same RPCs, permission checks and named parameters as production. No network, no production.
 */
import { describe, test, expect } from 'vitest';
import { buildPnlDb, call as callAs, U } from './helpers/financePnlDb.js';
import { SAMPLE } from './fixtures/pnlSiteLedgerSample.js';
import { runMigration, apiIo, siteLedgerMatchesExport, PARAMS, CONFIRM } from '../scripts/pnl-migration/run.mjs';
import { exportHash } from '../scripts/pnl-migration/reconcile.mjs';
import {
  PRODUCTION_REF, sqlArg, sqlText, parseCliJson, assertLinkedProduction, assertPnlUiWritesOff, linkedFin,
} from '../scripts/pnl-migration/linkedDb.mjs';

// A sample with no expected exclusions, so its dry run is clean.
const SRC = { ...SAMPLE, budget_rev: SAMPLE.budget_rev.filter((l) => Number(l.amount) >= 0) };
const TEXT = JSON.stringify(SRC);
const CLEAN_DRY_RUN = { kind: 'dry_run', export_sha256: exportHash(TEXT), ok: true, problems: [] };

/** Minimal supabase.schema('finance') stand-in: rpc() as the user; from() reads (the PGlite superuser). */
function fakeFin(db, uid, { rpcHook } = {}) {
  const from = (table) => {
    const q = { cols: '*', where: [], from: null, to: null };
    const b = {
      select(cols) { q.cols = cols; return b; },
      eq(col, v) { q.where.push([col, v]); return b; },
      order() { return b; },
      range(a, z) { q.from = a; q.to = z; return b; },
      then(ok, ko) {
        const cols = q.cols.split(',').map((c) => (c === 'period_month' ? "to_char(period_month, 'YYYY-MM-DD') period_month" : c)).join(', ');
        const where = q.where.length ? ` where ${q.where.map(([c], i) => `${c} = $${i + 1}`).join(' and ')}` : '';
        const page = q.from != null ? ` order by id limit ${q.to - q.from + 1} offset ${q.from}` : '';
        return db.query(`select ${cols} from finance.${table}${where}${page}`, q.where.map(([, v]) => v))
          .then((r) => ({ data: r.rows, error: null }), (e) => ({ data: null, error: { message: e.message } })).then(ok, ko);
      },
    };
    return b;
  };
  const rpc = async (fn, named = {}) => {
    if (rpcHook) { const h = rpcHook(fn, named); if (h) return h; }
    try {
      const args = (PARAMS[fn] || []).map((n) => named[n] ?? null).map((a) => (a && typeof a === 'object' ? JSON.stringify(a) : a));
      return { data: await callAs(db, uid, fn, args), error: null };
    } catch (e) {
      return { data: null, error: { message: e.message, code: e.code } };
    }
  };
  return { rpc, from };
}
const freshAlways = async () => ({ ok: true, live: { sites: SRC.sites.length, periods: SRC.periods.length } });
const countSites = async (db) => (await db.query('select count(*)::int n from finance.pnl_sites')).rows[0].n;
const base = (fin, extra = {}) => ({ fin, src: SRC, exportText: TEXT, dryRun: CLEAN_DRY_RUN, log: () => {}, checkFresh: freshAlways, ...extra });

describe('P&L migration runner', () => {
  test('check mode passes the checks and writes nothing; a refused confirmation writes nothing', async () => {
    const db = await buildPnlDb();
    const fin = fakeFin(db, U.superAdmin);
    expect(await runMigration(base(fin, { execute: false }))).toMatchObject({ ok: true, checked: true });
    await expect(runMigration(base(fin, { execute: true, confirm: async () => false }))).rejects.toThrow(/Not confirmed/);
    expect(await countSites(db)).toBe(0);
  }, 120000);

  test('refuses a non-administrator, a dry run of another export, a dry run with problems, and a changed Site Ledger', async () => {
    const db = await buildPnlDb();
    await expect(runMigration(base(fakeFin(db, U.editor), { execute: false }))).rejects.toThrow(/not a P&L administrator/);
    const fin = fakeFin(db, U.superAdmin);
    await expect(runMigration(base(fin, { exportText: `${TEXT} `, execute: false }))).rejects.toThrow(/not for this export/);
    await expect(runMigration(base(fin, { dryRun: { ...CLEAN_DRY_RUN, ok: false, problems: ['x'] }, execute: false }))).rejects.toThrow(/reported problems/);
    await expect(runMigration(base(fin, { execute: false, checkFresh: async () => ({ ok: false, diff: ['exp_sum'] }) }))).rejects.toThrow(/changed since the export \(exp_sum\)/);
    expect(await countSites(db)).toBe(0);
  }, 120000);

  test('executes with the typed confirmation, reconciles, and a re-run resumes without duplicates', async () => {
    const db = await buildPnlDb();
    const fin = fakeFin(db, U.superAdmin);
    let asked = null;
    const run = () => runMigration(base(fin, { execute: true, confirm: async (p) => { asked = p; return true; } }));
    const first = await run();
    expect(asked).toBe(CONFIRM(2));
    expect(first.report.problems).toEqual([]);
    expect(first.ok).toBe(true);
    expect(first.report.kind).toBe('production_run');
    const second = await run();
    expect(second.ok).toBe(true);
    expect(second.mapping).toEqual(first.mapping);
    expect(await countSites(db)).toBe(2);
  }, 180000);

  test('a network failure is retried with the same request id; only the migration RPCs can be called', async () => {
    const db = await buildPnlDb();
    const seen = [];
    let failed = false;
    const fin = fakeFin(db, U.superAdmin, {
      rpcHook: (fn, named) => {
        if (fn === 'pnl_create_site') seen.push(named.p_request_id);
        if (fn === 'pnl_create_site' && !failed) { failed = true; return { data: null, error: { message: 'TypeError: fetch failed' } }; }
        return null;
      },
    });
    const res = await runMigration(base(fin, { execute: true, confirm: async () => true }));
    expect(res.ok).toBe(true);
    expect(seen[0]).toBe(seen[1]); // same request id on the retry
    await expect(apiIo(fin).call('pnl_set_access_grant', [])).rejects.toThrow(/Refusing to call/);
  }, 180000);

  test('Site Ledger freshness check compares counts and totals with the export', async () => {
    const rows = {
      sites: SRC.sites, period_entries: SRC.periods, revenue_entry_lines: SRC.rev_lines,
      expense_entry_lines: [...SRC.exp_lines, { id: 'zero', amount: 0 }], budget_versions: SRC.budgets, cost_allocations: SRC.allocs,
    };
    const fin = (r) => ({ from: (t) => { const b = { select: () => b, order: () => b, range: () => b, then: (ok) => ok({ data: r[t], error: null }) }; return b; } });
    expect((await siteLedgerMatchesExport(fin(rows), SRC)).ok).toBe(true);
    const changed = { ...rows, expense_entry_lines: rows.expense_entry_lines.map((l, i) => (i === 0 ? { ...l, amount: Number(l.amount) + 1 } : l)) };
    expect((await siteLedgerMatchesExport(fin(changed), SRC)).diff).toEqual(['exp_sum']);
  });

  test('linked-db adapter quotes args, refuses unknown RPCs/tables, and requires production + writes off', async () => {
    expect(PRODUCTION_REF).toBe('wbyzhknaqcjqqtwopupl');
    expect(sqlText('a$m$b')).toBe('$mx$a$m$b$mx$');
    expect(sqlArg({ a: 1 })).toMatch(/::jsonb$/);
    expect(parseCliJson('noise\n{"rows":[{"x":1}]}\n')).toEqual({ rows: [{ x: 1 }] });
    expect(() => assertLinkedProduction(() => 'other')).toThrow(/expected production/);
    expect(() => assertPnlUiWritesOff({ VITE_PNL_WRITES_ENABLED: 'true' }, '')).toThrow(/writes disabled/);
    expect(() => assertPnlUiWritesOff({}, 'VITE_PNL_WRITES_ENABLED=true\n')).toThrow(/writes disabled/);
    const calls = [];
    const fin = linkedFin({
      rpcNames: PARAMS,
      query: (sql) => { calls.push(sql); return { rows: [{ r: { ok: true } }] }; },
    });
    await expect(fin.rpc('not_a_fn', {})).resolves.toMatchObject({ error: { message: expect.stringMatching(/Refusing to call/) } });
    const admin = await fin.rpc('pnl_is_administrator', {});
    expect(admin.data).toEqual({ ok: true });
    expect(calls.some((s) => s.includes('finance.pnl_is_administrator()'))).toBe(true);
    expect(() => fin.from('profiles')).toThrow(/Refusing to read/);
    const ok = await fin.rpc('pnl_update_settings', { p_request_id: '00000000-0000-4000-8000-000000000001', p_expected_version: 1, p_data: { target_margin_pct: 12 } });
    expect(ok.data).toEqual({ ok: true });
    expect(calls[1]).toMatch(/request\.jwt\.claim\.sub/);
    expect(calls[1]).toMatch(/finance\.pnl_update_settings/);
  });
});
