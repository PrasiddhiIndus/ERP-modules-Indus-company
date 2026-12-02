/**
 * In-memory Postgres (PGlite) with the real Finance / P&L migrations, for concurrency tests.
 * Never touches a real database.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const readMigration = (name) => readFileSync(`${ROOT}/supabase/migrations/${name}`, 'utf8');
export const readRollback = (name) => readFileSync(`${ROOT}/supabase/rollbacks/${name}`, 'utf8');
/** Migration B lives in supabase/manual/ so `supabase db push` can never apply it early. */
export const readManual = (name) => readFileSync(`${ROOT}/supabase/manual/${name}`, 'utf8');

export const ATOMIC_MIGRATION = '20261130140000_finance_pl_concurrency_atomic.sql';
export const RETIRE_MIGRATION = '20261130141000_finance_pl_retire_legacy_writes.sql';

export const IDS = {
  admin: 'aaaaaaaa-0000-4000-8000-000000000001',
  userB: 'aaaaaaaa-0000-4000-8000-000000000002',
  manager: 'aaaaaaaa-0000-4000-8000-000000000003',
  outsider: 'aaaaaaaa-0000-4000-8000-000000000004',
  site: 'bbbbbbbb-0000-4000-8000-000000000001',
  site2: 'bbbbbbbb-0000-4000-8000-000000000002',
  parent: 'cccccccc-0000-4000-8000-000000000001',
  rent: 'dddddddd-0000-4000-8000-000000000001',
  salary: 'dddddddd-0000-4000-8000-000000000002',
  power: 'dddddddd-0000-4000-8000-000000000003',
  billing: 'eeeeeeee-0000-4000-8000-000000000001',
  other: 'eeeeeeee-0000-4000-8000-000000000002',
};

export const lit = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
export const jsonLit = (v) => (v == null ? 'NULL' : `${lit(JSON.stringify(v))}::jsonb`);

/** Database as production is today (historical finance migrations), seeded with one site-month. */
export async function buildFinanceDb({ atomic = true, retire = false } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon; -- as in Supabase
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
      AS $$ SELECT jsonb_build_object('email', nullif(current_setting('test.email', true), '')) $$;
    GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
    GRANT EXECUTE ON FUNCTION auth.jwt() TO PUBLIC;
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY, role text, team text, allowed_modules jsonb,
      allowed_sub_modules jsonb NOT NULL DEFAULT '[]'::jsonb
    );
    GRANT SELECT ON public.profiles TO authenticated;
  `);
  for (const m of [
    '20260609120000_finance_schema.sql',
    '20260609130000_finance_siteledger_columns.sql',
    '20260807140000_finance_atomic_replace_lines.sql',
    '20261123150000_finance_site_ledger_change_history_guard.sql',
  ]) {
    await db.exec(readMigration(m));
  }
  await db.exec(`
    INSERT INTO public.profiles (id, role, team) VALUES
      ('${IDS.admin}', 'admin', NULL),
      ('${IDS.userB}', 'admin', NULL),
      ('${IDS.manager}', 'site_manager', 'operations'),
      ('${IDS.outsider}', 'site_manager', 'operations');
    INSERT INTO finance.sites (id, code, name) VALUES
      ('${IDS.site}', 'SITE-A', 'Site A'), ('${IDS.site2}', 'SITE-B', 'Site B');
    INSERT INTO finance.user_site_access (user_id, site_id) VALUES ('${IDS.manager}', '${IDS.site}');
    INSERT INTO finance.expense_parent_heads (id, code, label) VALUES ('${IDS.parent}', 'adminMisc', 'Admin & Misc');
    INSERT INTO finance.expense_child_heads (id, code, label, parent_head_id) VALUES
      ('${IDS.rent}', 'rent', 'Rent', '${IDS.parent}'),
      ('${IDS.salary}', 'salary', 'Salaries', '${IDS.parent}'),
      ('${IDS.power}', 'power', 'Power', '${IDS.parent}');
    INSERT INTO finance.revenue_heads (id, code, label) VALUES
      ('${IDS.billing}', 'saleRevenue', 'Sale Revenue'), ('${IDS.other}', 'creditNote', 'Credit Note'), ('eeeeeeee-0000-4000-8000-000000000003', 'esicBill', 'Reimbursement');
    INSERT INTO finance.site_expense_structure (site_id, parent_head_id, child_head_id, sort_order) VALUES
      ('${IDS.site}', '${IDS.parent}', '${IDS.rent}', 0),
      ('${IDS.site}', '${IDS.parent}', '${IDS.salary}', 1),
      ('${IDS.site2}', '${IDS.parent}', '${IDS.rent}', 0);
    -- Existing production-like data: March figures on both sites.
    INSERT INTO finance.period_entries (id, site_id, period_key, status, notes) VALUES
      ('ffffffff-0000-4000-8000-000000000001', '${IDS.site}', '2026-03', 'submitted',
       '{"reimbursements":[{"id":"r1","type":"esic","amount":500}]}'),
      ('ffffffff-0000-4000-8000-000000000002', '${IDS.site2}', '2026-03', 'submitted', NULL);
    INSERT INTO finance.revenue_entry_lines (period_entry_id, revenue_head_id, amount) VALUES
      ('ffffffff-0000-4000-8000-000000000001', '${IDS.billing}', 100000);
    INSERT INTO finance.expense_entry_lines (period_entry_id, child_head_id, amount) VALUES
      ('ffffffff-0000-4000-8000-000000000001', '${IDS.rent}', 20000),
      ('ffffffff-0000-4000-8000-000000000001', '${IDS.salary}', 50000),
      ('ffffffff-0000-4000-8000-000000000002', '${IDS.rent}', 9000);
  `);
  if (atomic) await db.exec(readMigration(ATOMIC_MIGRATION));
  if (retire) await db.exec(readManual(RETIRE_MIGRATION));
  return db;
}

/** Run SQL as an end user (JWT-like settings + authenticated role) in its own transaction. */
export async function asUser(db, uid, sql, { email = null, commit = true } = {}) {
  await db.exec(`BEGIN;
    SELECT set_config('test.uid', ${lit(uid)}, true);
    SELECT set_config('test.email', ${lit(email || `${uid.slice(-4)}@test.local`)}, true);
    SET LOCAL ROLE authenticated;`);
  try {
    const res = await db.query(sql);
    await db.exec(commit ? 'COMMIT;' : 'ROLLBACK;');
    return res;
  } catch (err) {
    await db.exec('ROLLBACK;');
    throw err;
  }
}

/** Notes of the seeded month (its reimbursements): sent by default so a save does not clear them. */
export const SEED_NOTES = '{"reimbursements":[{"id":"r1","type":"esic","amount":500}]}';

export function savePeriodSql({
  site = IDS.site, period = '2026-03', notes = SEED_NOTES, status = 'submitted',
  expected, requestId = null, revenue = [], expense = [], allowClear = false,
}) {
  return `SELECT finance.save_period_entry_atomic(
    ${lit(site)}::uuid, ${lit(period)}, ${lit(notes)}, ${lit(status)}, ${expected}::bigint,
    ${lit(requestId)}, ${jsonLit(revenue)}, ${jsonLit(expense)}, ${allowClear ? 'true' : 'false'}) AS r`;
}

export async function savePeriod(db, uid, args) {
  const res = await asUser(db, uid, savePeriodSql(args));
  return res.rows[0].r;
}

export async function periodState(db, peId = 'ffffffff-0000-4000-8000-000000000001') {
  const pe = (await db.query(`SELECT (to_jsonb(pe) ->> 'revision') AS revision, notes, status FROM finance.period_entries pe WHERE id = '${peId}'`)).rows[0];
  const rev = (await db.query(`SELECT revenue_head_id AS h, amount::float AS a FROM finance.revenue_entry_lines WHERE period_entry_id = '${peId}' ORDER BY 1`)).rows;
  const exp = (await db.query(`SELECT child_head_id AS h, amount::float AS a FROM finance.expense_entry_lines WHERE period_entry_id = '${peId}' ORDER BY 1`)).rows;
  return {
    revision: pe ? Number(pe.revision) : null,
    notes: pe?.notes ?? null,
    status: pe?.status ?? null,
    revenue: Object.fromEntries(rev.map((r) => [r.h, r.a])),
    expense: Object.fromEntries(exp.map((r) => [r.h, r.a])),
  };
}
