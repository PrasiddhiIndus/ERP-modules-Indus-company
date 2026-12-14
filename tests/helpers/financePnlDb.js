/**
 * In-memory Postgres (PGlite) for the P&L module (finance.pnl_* objects).
 * Runs the real Site Ledger finance migrations first (same schema, same default privileges),
 * then the P&L migrations, so tests prove both live side by side. Never touches a real database.
 */
import { PGlite } from '@electric-sql/pglite';
import { readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMigration, lit, jsonLit } from './financePlDb.js';

export { lit, jsonLit, readMigration };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** P&L migrations in apply order. */
export const PNL_MIGRATIONS = readdirSync(`${ROOT}/supabase/migrations`)
  .filter((f) => /^20261214\d{6}_finance_pnl_.*\.sql$/.test(f))
  .sort();

/** Site Ledger migrations the shared PGlite harness already uses (production-like finance schema). */
export const SITE_LEDGER_MIGRATIONS = [
  '20260609120000_finance_schema.sql',
  '20260609130000_finance_siteledger_columns.sql',
  '20260807140000_finance_atomic_replace_lines.sql',
  '20261123150000_finance_site_ledger_change_history_guard.sql',
  '20261130140000_finance_pl_concurrency_atomic.sql',
];

export const U = {
  superAdmin: 'a0000000-0000-4000-8000-000000000001',
  superAdminPro: 'a0000000-0000-4000-8000-000000000002',
  hod: 'a0000000-0000-4000-8000-000000000003',
  editor: 'a0000000-0000-4000-8000-000000000004',
  viewer: 'a0000000-0000-4000-8000-000000000005',
  fireOnly: 'a0000000-0000-4000-8000-000000000006',
  outsider: 'a0000000-0000-4000-8000-000000000007',
  financeModule: 'a0000000-0000-4000-8000-000000000008',
  editor2: 'a0000000-0000-4000-8000-000000000009',
  oldFinanceKey: 'a0000000-0000-4000-8000-00000000000a',
  pnlModule: 'a0000000-0000-4000-8000-00000000000b',
  noProfile: 'a0000000-0000-4000-8000-0000000000ff',
};

/** Shared ERP helpers, copied verbatim from their latest migrations (the P&L files only call them). */
const PUBLIC_HELPERS = `
  CREATE OR REPLACE FUNCTION public.normalize_erp_role(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE replace(lower(btrim(coalesce(raw, ''))), ' ', '_')
      WHEN 'hod' THEN 'admin' WHEN 'admin' THEN 'admin'
      WHEN 'superadmin' THEN 'super_admin' WHEN 'super_admin' THEN 'super_admin'
      WHEN 'superadmin_pro' THEN 'super_admin_pro' WHEN 'super_admin_pro' THEN 'super_admin_pro'
      ELSE replace(lower(btrim(coalesce(raw, ''))), ' ', '_') END $$;
  CREATE OR REPLACE FUNCTION public.normalize_erp_module_key(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE lower(btrim(coalesce(raw, '')))
      WHEN 'hr' THEN 'hr' WHEN 'dahej-hr' THEN 'hr' WHEN 'admin' THEN 'admin' WHEN 'administration' THEN 'admin'
      WHEN 'management' THEN 'admin' WHEN 'payroll' THEN 'payroll' ELSE lower(btrim(coalesce(raw, ''))) END $$;
  CREATE OR REPLACE FUNCTION public.jsonb_text_array(src jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN jsonb_typeof(src) = 'array' THEN src ELSE '[]'::jsonb END $$;
`;

/** pnlUpTo: apply P&L migrations only up to this version prefix (e.g. '20261214170000'). */
export async function buildPnlDb({ siteLedger = true, pnl = true, pnlUpTo = null } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
      AS $$ SELECT jsonb_build_object('email', nullif(current_setting('test.email', true), '')) $$;
    GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
    GRANT EXECUTE ON FUNCTION auth.jwt() TO PUBLIC;
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY, role text, team text, full_name text, email text, allowed_modules jsonb,
      allowed_sub_modules jsonb NOT NULL DEFAULT '[]'::jsonb
    );
    GRANT SELECT ON public.profiles TO authenticated;
    ${PUBLIC_HELPERS}
    INSERT INTO public.profiles (id, role, full_name, email, allowed_modules, allowed_sub_modules) VALUES
      ('${U.superAdmin}', 'super_admin', 'Super Admin', 'sa@test.local', NULL, '[]'),
      ('${U.superAdminPro}', 'Super Admin Pro', 'Super Admin Pro', 'sap@test.local', NULL, '[]'),
      ('${U.hod}', 'HOD', 'Head of Dept', 'hod@test.local', NULL, '[]'),
      ('${U.editor}', 'site_manager', 'Editor One', 'ed1@test.local', NULL, '["pnl"]'),
      ('${U.editor2}', 'site_manager', 'Editor Two', 'ed2@test.local', NULL, '["pnl"]'),
      ('${U.viewer}', 'site_manager', 'Viewer', 'view@test.local', NULL, '["pnl"]'),
      ('${U.fireOnly}', 'site_manager', 'Fire Only', 'fire@test.local', NULL, '["pnl", "pnl.fire"]'),
      ('${U.outsider}', 'site_manager', 'Outsider', 'out@test.local', NULL, '["finance.pl"]'),
      ('${U.financeModule}', 'accounts', 'Finance Module', 'fin@test.local', '["finance"]', '[]'),
      ('${U.oldFinanceKey}', 'site_manager', 'Old Finance Key', 'oldkey@test.local', NULL, '["finance.pnl", "finance.pnl.fire"]'),
      ('${U.pnlModule}', 'site_manager', 'P&L Module', 'pnlmod@test.local', '["pnl"]', '[]');
  `);
  if (siteLedger) {
    for (const m of SITE_LEDGER_MIGRATIONS) await db.exec(readMigration(m));
    await db.exec(`
      INSERT INTO finance.sites (id, code, name) VALUES ('bbbbbbbb-0000-4000-8000-000000000001', 'SITE-A', 'Site Ledger Site A');
      INSERT INTO finance.revenue_heads (id, code, label) VALUES ('eeeeeeee-0000-4000-8000-000000000001', 'saleRevenue', 'Sale Revenue');
      INSERT INTO finance.period_entries (id, site_id, period_key, status) VALUES
        ('ffffffff-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', '2026-03', 'submitted');
      INSERT INTO finance.revenue_entry_lines (period_entry_id, revenue_head_id, amount) VALUES
        ('ffffffff-0000-4000-8000-000000000001', 'eeeeeeee-0000-4000-8000-000000000001', 100000);
    `);
  }
  if (pnl) for (const m of PNL_MIGRATIONS) if (!pnlUpTo || m.slice(0, 14) <= pnlUpTo) await db.exec(readMigration(m));
  return db;
}

/** Run SQL as an end user (auth.uid() = uid, role authenticated) in its own transaction. */
/**
 * One connection: calls made in parallel (Promise.all in the API layer) must not interleave their
 * BEGIN / SET LOCAL ROLE / COMMIT, or one call's COMMIT would end another's transaction and it
 * would run without the user. Calls on the same db run one after another.
 */
const queues = new WeakMap();
export function asUser(db, uid, sql, params) {
  const prev = queues.get(db) || Promise.resolve();
  const run = prev.then(() => asUserNow(db, uid, sql, params));
  queues.set(db, run.catch(() => {}));
  return run;
}

async function asUserNow(db, uid, sql, params) {
  await db.exec(`BEGIN;
    SELECT set_config('test.uid', ${lit(uid)}, true);
    SET LOCAL ROLE authenticated;`);
  try {
    const res = params ? await db.query(sql, params) : await db.query(sql);
    await db.exec('COMMIT;');
    return res;
  } catch (err) {
    await db.exec('ROLLBACK;');
    throw err;
  }
}

let seq = 0;
/** A fresh request id (deterministic, readable in failures). */
export const rid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`;

/** Call a finance.pnl_* write function as a user; returns its jsonb result. */
export async function call(db, uid, fn, args) {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  const res = await asUser(db, uid, `SELECT finance.${fn}(${ph}) AS r`, args);
  return res.rows[0].r;
}

/** Expect a P&L error code (PL400, PL403, PL404, PL409, PL423). Returns the error. */
export async function expectCode(promise, code) {
  try {
    await promise;
  } catch (err) {
    if (err.code !== code) throw new Error(`expected ${code}, got ${err.code}: ${err.message}`);
    return err;
  }
  throw new Error(`expected ${code}, but the call succeeded`);
}

/** Rows visible to a user. */
export async function rowsAs(db, uid, sql, params) {
  return (await asUser(db, uid, sql, params)).rows;
}
