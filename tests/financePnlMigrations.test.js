/**
 * P&L migrations: re-runnable, fully reversible, and confined to finance.pnl_* objects.
 */
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildPnlDb, PNL_MIGRATIONS, readMigration, U, call, rid } from './helpers/financePnlDb.js';
import { readRollback, readManual } from './helpers/financePlDb.js';

const rollbacks = [...PNL_MIGRATIONS].reverse().map((m) => m.replace('.sql', '_down.sql'));

async function pnlObjects(db) {
  const rels = (await db.query(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'finance'::regnamespace AND c.relname LIKE 'pnl\\_%'`)).rows;
  const fns = (await db.query(`SELECT proname FROM pg_proc WHERE pronamespace = 'finance'::regnamespace AND proname LIKE 'pnl\\_%'`)).rows;
  const pols = (await db.query(`SELECT policyname FROM pg_policies WHERE schemaname = 'finance' AND tablename LIKE 'pnl\\_%'`)).rows;
  return rels.length + fns.length + pols.length;
}

/** Snapshot of every Site Ledger (non-pnl) object in finance: tables, columns, functions, policies, triggers, data counts. */
async function siteLedgerSnapshot(db) {
  const q = async (sql) => (await db.query(sql)).rows;
  return {
    cols: await q(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'finance' AND table_name NOT LIKE 'pnl\\_%' ORDER BY 1, 2`),
    fns: await q(`SELECT p.oid::regprocedure::text sig, md5(p.prosrc) src FROM pg_proc p WHERE pronamespace = 'finance'::regnamespace AND proname NOT LIKE 'pnl\\_%' ORDER BY 1`),
    pols: await q(`SELECT tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'finance' AND tablename NOT LIKE 'pnl\\_%' ORDER BY 1, 2`),
    trg: await q(`SELECT tgrelid::regclass::text t, tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text LIKE 'finance.%' AND tgrelid::regclass::text NOT LIKE 'finance.pnl\\_%' ORDER BY 1, 2`),
    grants: await q(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'finance' AND table_name NOT LIKE 'pnl\\_%' ORDER BY 1, 2, 3`),
    data: await q(`SELECT (SELECT count(*) FROM finance.sites)::int sites, (SELECT count(*) FROM finance.period_entries)::int pe, (SELECT sum(amount)::float FROM finance.revenue_entry_lines) rev`),
  };
}

describe('P&L migrations', { timeout: 60000 }, () => {
  test('applying them changes no Site Ledger object, data, grant or policy', async () => {
    const before = await siteLedgerSnapshot(await buildPnlDb({ pnl: false }));
    const after = await siteLedgerSnapshot(await buildPnlDb());
    expect(after).toEqual(before);
  }, 120000);

  test('re-running every migration is harmless and keeps data', async () => {
    const db = await buildPnlDb();
    await call(db, U.superAdmin, 'pnl_create_site', [rid(), JSON.stringify({ code: 'RERUN', name: 'Rerun' })]);
    for (const m of PNL_MIGRATIONS) await db.exec(readMigration(m));
    const n = (await db.query(`SELECT count(*)::int n FROM finance.pnl_sites`)).rows[0].n;
    expect(n).toBe(1);
    const lib = (await db.query(`SELECT count(*)::int n FROM finance.pnl_component_library`)).rows[0].n;
    expect(lib).toBe(43);
  }, 120000);

  test('rolling back removes every pnl_ object and leaves Site Ledger exactly as it was', async () => {
    const plain = await siteLedgerSnapshot(await buildPnlDb({ pnl: false }));
    const db = await buildPnlDb();
    await call(db, U.superAdmin, 'pnl_create_site', [rid(), JSON.stringify({ code: 'RB', name: 'Rollback' })]);
    for (const r of rollbacks) await db.exec(readRollback(r));
    expect(await pnlObjects(db)).toBe(0);
    expect(await siteLedgerSnapshot(db)).toEqual(plain);
    for (const m of PNL_MIGRATIONS) await db.exec(readMigration(m)); // and it can be applied again
    expect(await pnlObjects(db)).toBeGreaterThan(0);
  }, 120000);

  test('the post-apply verification SQL reports ok for every check', async () => {
    const db = await buildPnlDb();
    const results = await db.exec(readManual('finance_pnl_verification.sql'));
    const values = results.filter((r) => r.rows.length).flatMap((r) => r.rows.flatMap((row) => Object.values(row)));
    expect(values.length).toBe(11);
    expect(values).toEqual(Array(11).fill('ok'));
  }, 120000);

  test('the access-key migration rolls back on its own to the previous finance.pnl rules', async () => {
    const db = await buildPnlDb();
    const src = async () => (await db.query(`SELECT pg_get_functiondef('finance.pnl_has_module_access()'::regprocedure) d`)).rows[0].d;
    expect(await src()).toMatch(/'pnl\.%'/);
    await db.exec(readRollback('20261214170000_finance_pnl_access_key_down.sql'));
    expect(await src()).toMatch(/'finance\.pnl\.%'/);
    const check = (await db.exec(readManual('finance_pnl_verification.sql'))).filter((r) => r.rows.length).pop().rows[0];
    expect(Object.values(check)[0]).toMatch(/OLD finance.pnl ACCESS KEY/);
    await db.exec(readMigration('20261214170000_finance_pnl_access_key.sql'));
    expect(await src()).toMatch(/'pnl\.%'/);
  }, 120000);

  test('the component-lifecycle migration rolls back to the exact previous functions and re-applies cleanly', async () => {
    const LIFECYCLE = ['finance.pnl_add_contract_component(uuid,uuid,integer,jsonb)', 'finance.pnl_set_contract_component_status(uuid,uuid,integer,text)'];
    const defs = async (db) => (await db.query(
      `SELECT p.oid::regprocedure::text sig, md5(p.prosrc) src, p.prosecdef secdef, array_to_string(p.proconfig, ';') cfg,
              has_function_privilege('authenticated', p.oid, 'execute') auth_exec, has_function_privilege('anon', p.oid, 'execute') anon_exec
         FROM pg_proc p WHERE p.oid = ANY ($1::regprocedure[]) ORDER BY 1`, [LIFECYCLE])).rows;
    const before = await buildPnlDb({ pnlUpTo: '20261214170000' });
    const previous = await defs(before);
    const db = await buildPnlDb();
    const fixed = await defs(db);
    expect(fixed.map((d) => d.src)).not.toEqual(previous.map((d) => d.src));
    await db.exec(readRollback('20261214180000_finance_pnl_component_lifecycle_down.sql'));
    expect(await defs(db)).toEqual(previous); // bodies, security definer, search_path and grants as before
    await db.exec(readMigration('20261214180000_finance_pnl_component_lifecycle.sql'));
    expect(await defs(db)).toEqual(fixed);
    await db.exec(readMigration('20261214180000_finance_pnl_component_lifecycle.sql')); // re-runnable
    expect(await defs(db)).toEqual(fixed);
    expect(fixed.every((d) => d.secdef && d.auth_exec && !d.anon_exec && /search_path=public, pg_temp/.test(d.cfg))).toBe(true);
  }, 180000);

  test('signed recoveries: a negative expense or estimate is accepted only with a remark; rollback restores the exact previous rules', async () => {
    const FNS = ['finance.pnl_save_monthly_figures(uuid,uuid,text,integer,jsonb)', 'finance.pnl_save_budget_draft(uuid,uuid,integer,jsonb)'];
    const state = async (db) => ({
      fns: (await db.query(`SELECT p.oid::regprocedure::text sig, md5(p.prosrc) src, p.prosecdef, array_to_string(p.proconfig, ';') cfg,
              has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon
              FROM pg_proc p WHERE p.oid = ANY ($1::regprocedure[]) ORDER BY 1`, [FNS])).rows,
      checks: (await db.query(`SELECT conrelid::regclass::text t, pg_get_constraintdef(oid) d FROM pg_constraint
              WHERE conrelid IN ('finance.pnl_expense_lines'::regclass, 'finance.pnl_budget_expense_lines'::regclass) AND contype = 'c' ORDER BY 1, 2`)).rows,
    });
    const previous = await state(await buildPnlDb({ pnlUpTo: '20261214180000' }));
    const db = await buildPnlDb();
    const fixed = await state(db);
    const j = (o) => JSON.stringify(o);
    const site = (await call(db, U.superAdmin, 'pnl_create_site', [rid(), j({ code: 'NEG-1', name: 'Neg', site_type: 'fire' })])).site;
    const c = (await call(db, U.superAdmin, 'pnl_create_contract', [rid(), site.id, j({ contract_no: 'N1', start_month: '2026-04', end_month: '2027-03' })])).contract;
    const kid = (await db.query(`SELECT id FROM finance.pnl_contract_components WHERE contract_id = $1 AND parent_id IS NOT NULL LIMIT 1`, [c.id])).rows[0].id;
    const save = (exp) => call(db, U.superAdmin, 'pnl_save_monthly_figures', [rid(), c.id, '2026-04', 0, j({ sale_revenue: 100, expenses: [exp] })]);
    await expect(save({ component_id: kid, amount: -5 })).rejects.toThrow(/needs a remark/);
    const saved = await save({ component_id: kid, amount: -5939, remarks: 'Recovery from salary' });
    expect((await db.query(`SELECT amount::text a FROM finance.pnl_expense_lines`)).rows).toEqual([{ a: '-5939.00' }]);
    expect(JSON.stringify(saved.totals)).toMatch(/-5939/); // the recovery reduces the month's expenses
    const draft = (await db.query(`SELECT row_version FROM finance.pnl_budget_versions WHERE contract_id = $1`, [c.id])).rows[0];
    const bsave = (exp) => call(db, U.superAdmin, 'pnl_save_budget_draft', [rid(), c.id, draft.row_version, j({ expenses: [exp] })]);
    await expect(bsave({ component_id: kid, monthly_amount: -2 })).rejects.toThrow(/needs a remark/);
    await bsave({ component_id: kid, monthly_amount: -2, remarks: 'Recovery estimate' });
    await expect(db.query(`UPDATE finance.pnl_expense_lines SET remarks = NULL`)).rejects.toThrow(/signed_check/); // the table itself refuses
    // rollback refuses while negative lines exist ...
    await expect(db.exec(readRollback('20261214190000_finance_pnl_signed_recoveries_down.sql'))).rejects.toThrow(/roll back refused/);
    // ... and, once none exist, restores the previous functions and checks exactly; re-applying is clean and re-runnable
    await db.exec(`DELETE FROM finance.pnl_expense_lines; DELETE FROM finance.pnl_budget_expense_lines;`);
    await db.exec(readRollback('20261214190000_finance_pnl_signed_recoveries_down.sql'));
    expect(await state(db)).toEqual(previous);
    await db.exec(readMigration('20261214190000_finance_pnl_signed_recoveries.sql'));
    await db.exec(readMigration('20261214190000_finance_pnl_signed_recoveries.sql'));
    expect(await state(db)).toEqual(fixed);
  }, 180000);

  test('migration and rollback files only create, alter, grant or drop finance.pnl_* objects', () => {
    const files = [...PNL_MIGRATIONS.map((m) => ['migrations', m]), ...rollbacks.map((r) => ['rollbacks', r])];
    for (const [dir, f] of files) {
      const sql = readFileSync(new URL(`../supabase/${dir}/${f}`, import.meta.url), 'utf8').replace(/--[^\n]*/g, '');
      expect(sql, f).not.toMatch(/profit_loss/);
      expect(sql, f).not.toMatch(/\b(create|alter)\s+schema\b/i);
      expect(sql, f).not.toMatch(/alter\s+default\s+privileges/i);
      expect(sql, f).not.toMatch(/\bin\s+schema\s+finance\b/i); // no schema-wide grants or revokes
      const refs = sql.match(/\bfinance\.[A-Za-z_%]+/g) || [];
      const foreign = refs.filter((r) => !/^finance\.(pnl_|%I|%s|pnl$)/.test(r));
      expect(foreign, f).toEqual([]);
      // DDL statements written in SQL (dynamic statements inside string literals are built in loops over pnl_ names)
      const ddl = sql.replace(/'(?:[^']|'')*'/g, "''");
      for (const m of ddl.matchAll(/\b(?:create|drop|alter)\s+(?:or\s+replace\s+)?(?:unique\s+)?(table|view|function|index|policy|trigger)\s+(?:if\s+(?:not\s+)?exists\s+)?([\w.%]+)/gi)) {
        expect(m[2], `${f}: ${m[0]}`).toMatch(/^(finance\.)?pnl_/);
      }
    }
  });
});
