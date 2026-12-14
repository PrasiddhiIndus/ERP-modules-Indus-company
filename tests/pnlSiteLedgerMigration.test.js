/**
 * Site Ledger → new P&L migration: dry run on PGlite with the real P&L migrations.
 * With PNL_SL_EXPORT=<path to export JSON> it runs on that export and writes a reconciliation JSON next to it
 * (PNL_SL_RECON); without it, a small built-in sample is used.
 */
import { describe, test, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { buildPnlDb, call as callAs, U } from './helpers/financePnlDb.js';
import { migrate } from '../scripts/pnl-migration/siteLedgerToPnl.mjs';
import { reconcile, exportHash, parseExport, TARGET_TABLES } from '../scripts/pnl-migration/reconcile.mjs';

import { id, SAMPLE } from './fixtures/pnlSiteLedgerSample.js';

const EXPORT = process.env.PNL_SL_EXPORT;
const exportText = EXPORT && existsSync(EXPORT) ? readFileSync(EXPORT, 'utf8') : null;
const src = exportText ? parseExport(exportText) : SAMPLE;

const COUNT_TABLES = ['pnl_sites', 'pnl_contracts', 'pnl_component_library', 'pnl_contract_components', 'pnl_budget_versions', 'pnl_budget_revenue_lines',
  'pnl_budget_expense_lines', 'pnl_amortization_schedules', 'pnl_amortization_installments', 'pnl_monthly_figures', 'pnl_revenue_lines', 'pnl_expense_lines'];

async function counts(db) {
  const o = {};
  for (const t of COUNT_TABLES) o[t] = (await db.query(`select count(*)::int n from finance.${t}`)).rows[0].n;
  return o;
}

/** The named reads migrate() needs, answered by PGlite (the runner answers them through the API). */
export const pgliteReads = (db) => ({
  siteCodes: async () => (await db.query('select code from finance.pnl_sites')).rows,
  library: async () => (await db.query('select id, kind, name from finance.pnl_component_library')).rows,
  draftOf: async (contractId) => (await db.query(`select id, row_version from finance.pnl_budget_versions where contract_id = $1 and status = 'draft'`, [contractId])).rows[0] || null,
  settingsVersion: async () => (await db.query('select row_version from finance.pnl_settings')).rows[0].row_version,
});

async function targetTables(db) {
  const out = {};
  // dates as text, as the API returns them
  for (const [t, cols] of Object.entries(TARGET_TABLES)) out[t] = (await db.query(`select ${cols.replace('period_month', "to_char(period_month, 'YYYY-MM-DD') period_month")} from finance.${t}`)).rows;
  return out;
}

describe('Site Ledger → P&L migration (dry run, PGlite)', () => {
  test(`migrates ${EXPORT ? 'the production export' : 'the sample'}, re-runs without duplicates, and reconciles to the paisa`, async () => {
    const db = await buildPnlDb();
    const io = {
      call: (fn, args) => callAs(db, U.superAdmin, fn, args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a))),
      read: pgliteReads(db),
    };
    const first = await migrate(src, io);
    const c1 = await counts(db);
    const second = await migrate(src, io); // re-run: every request replays
    expect(await counts(db)).toEqual(c1);
    expect(second.sites).toEqual(first.sites);
    expect(second.mapping).toEqual(first.mapping);

    const recon = { ...reconcile(src, await targetTables(db), first.excluded), row_counts: c1, sites: Object.values(first.sites) };
    if (process.env.PNL_SL_RECON) {
      writeFileSync(process.env.PNL_SL_RECON, JSON.stringify({ kind: 'dry_run', export_sha256: exportText ? exportHash(exportText) : null, at: new Date().toISOString(), ...recon }, null, 2));
      writeFileSync(process.env.PNL_SL_RECON.replace(/\.json$/, '_mapping.json'), JSON.stringify(first.mapping, null, 1));
    }
    const mappedIds = (t) => new Set(first.mapping.filter((m) => m.table === t).map((m) => m.source_id));
    expect(mappedIds('sites').size).toBe(src.sites.length);
    expect(mappedIds('period_entries').size).toBe(src.periods.length);
    expect(mappedIds('expense_child_heads').size).toBe(src.children.length);
    expect(mappedIds('cost_allocations').size).toBe(src.allocs.length);
    expect(mappedIds('budget_versions').size).toBe(src.budgets.length);

    if (!EXPORT) {
      // the sample's negative budget revenue line is the one expected exclusion
      expect(recon.problems).toEqual(['excluded budget_revenue_line: negative amount']);
      expect(c1.pnl_sites).toBe(2);
      expect(first.sites[id(2)]).toMatchObject({ start: '2026-07', end: '2026-07', datesFrom: 'last_saved_month', widened: false });
      const rl = (await db.query(`select reimbursement_type t, label, amount::text a from finance.pnl_revenue_lines where line_type = 'reimbursement' order by 1, 3`)).rows;
      expect(rl).toEqual([{ t: 'mw_hike', label: 'MW hike', a: '200.00' }, { t: 'other', label: 'Other (no label in Site Ledger)', a: '100.00' }]);
      expect((await db.query(`select amount::text a, remarks from finance.pnl_expense_lines where amount < 0`)).rows).toEqual([{ a: '-7.00', remarks: 'Recovery / reversal (Site Ledger)' }]);
      const notes = (await db.query(`select notes from finance.pnl_monthly_figures order by period_month`)).rows.map((r) => r.notes);
      expect(notes[0]).toMatch(/Site Ledger period id .*\nCredit note remark: short\nLast updated in Site Ledger by Tester at 2026-08-01/);
      expect(notes[0]).not.toMatch(/\{"/);
      expect(notes[1]).toMatch(/plain note/);
    } else {
      expect(recon.problems).toEqual([]);
    }
  }, 600000);

  test('reconcile reports a changed amount, a missing month and an unexpected exclusion', () => {
    const tables = {
      pnl_sites: [{ id: 's1', code: 'S1' }], pnl_contracts: [{ id: 'c1', site_id: 's1' }],
      pnl_monthly_figures: [{ id: 'm1', contract_id: 'c1', period_month: '2026-04-01' }],
      pnl_revenue_lines: [{ monthly_figure_id: 'm1', line_type: 'sale', amount: '5000.24' }], pnl_expense_lines: [],
      pnl_amortization_schedules: [], pnl_amortization_installments: [], pnl_budget_revenue_lines: [], pnl_budget_expense_lines: [],
    };
    const r = reconcile(SAMPLE, tables, [{ kind: 'expense_line', reason: 'x' }]);
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/S1\|2026-04 sale: source 500025 target 500024/);
    expect(r.problems.join('\n')).toMatch(/S2\|2026-07 sale: source 1000 target null/);
    expect(r.problems.join('\n')).toMatch(/excluded expense_line/);
  });
});
