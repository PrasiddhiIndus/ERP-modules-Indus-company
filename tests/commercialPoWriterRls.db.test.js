/**
 * Commercial → Add PO/WO row security, executed on real Postgres (PGlite) with the real
 * billing access migrations (20260802120000, 20260808120000, 20261214230000, 20261214240000)
 * and the new 20261214250000_commercial_po_writer_rls.sql + its rollback.
 *
 * Every check runs as the `authenticated` role with auth.uid() set to a test profile, inside a
 * transaction that is rolled back, so the capability matrix is measured without side effects.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const mig = (name) => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const NEW_MIGRATION = mig('20261214250000_commercial_po_writer_rls.sql');
const ROLLBACK = readFileSync(
  new URL('../supabase/rollbacks/20261214250000_commercial_po_writer_rls_down.sql', import.meta.url),
  'utf8'
);

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USERS = {
  commercialTeam: { id: uid(1), team: 'commercial', modules: ['commercialMt'] },
  commercialMtSpaced: { id: uid(2), team: 'Commercial MT', modules: [] },
  legacySales: { id: uid(3), team: 'sales', modules: ['sales'] },
  poEntrySubModule: { id: uid(4), team: 'operations', modules: [], subs: ['commercialMt.po-entry'] },
  enquiryOnly: { id: uid(5), team: 'operations', modules: [], subs: ['commercialMt.enquiry'] },
  inactiveCommercial: { id: uid(6), team: 'Commercial MT', modules: [], active: false },
  billingTeam: { id: uid(7), team: 'billing', modules: ['billing', 'commercialMt'] },
  rmTeam: { id: uid(8), team: 'commercialrm', modules: ['commercialRm'] },
  hr: { id: uid(9), team: 'hr', modules: ['hr'] },
  superAdmin: { id: uid(10), team: null, modules: [], role: 'super_admin' },
};

const PO_BY_VERTICAL = {
  MANP: uid(101),
  Training: uid(102),
  'Fire Tender': uid(103),
  'Fire Tender with Crew': uid(104),
  'R&M': uid(105),
};

async function buildDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO PUBLIC;
    GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;

    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY, email text, role text, team text,
      allowed_modules jsonb, allowed_sub_modules jsonb, is_active boolean NOT NULL DEFAULT true
    );
    GRANT SELECT ON public.profiles TO authenticated;

    CREATE SCHEMA billing;
    CREATE TABLE billing.po_wo (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vertical text, po_wo_number text);
    CREATE TABLE billing.po_rate_category (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      po_id uuid NOT NULL REFERENCES billing.po_wo(id) ON DELETE CASCADE,
      description text NOT NULL, rate numeric DEFAULT 0, sort_order integer DEFAULT 0);
    CREATE UNIQUE INDEX po_rate_category_po_id_sort_order_uniq ON billing.po_rate_category (po_id, sort_order);
    CREATE TABLE billing.po_contact_log (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      po_id uuid NOT NULL REFERENCES billing.po_wo(id) ON DELETE CASCADE, contact_name text NOT NULL);
    CREATE TABLE billing.invoice (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), po_id uuid);
    CREATE TABLE billing.invoice_line_item (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid);
    CREATE TABLE billing.invoice_attachment (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid);
    CREATE TABLE billing.credit_debit_note (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), parent_invoice_id uuid);
    CREATE TABLE billing.payment_advice (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid);
    DO $$ DECLARE t text; BEGIN
      FOREACH t IN ARRAY ARRAY['po_wo','po_rate_category','po_contact_log','invoice','invoice_line_item',
                               'invoice_attachment','credit_debit_note','payment_advice'] LOOP
        EXECUTE format('ALTER TABLE billing.%I ENABLE ROW LEVEL SECURITY', t);
      END LOOP;
    END $$;
    GRANT USAGE ON SCHEMA billing TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA billing TO authenticated;
  `);
  await db.exec(mig('20260802120000_billing_access_commercial_team_case.sql'));
  await db.exec(mig('20260808120000_billing_user_vertical_grants.sql'));
  await db.exec(mig('20261214230000_billing_fire_tender_with_crew_vertical.sql'));
  await db.exec(mig('20261214240000_commercial_po_fire_tender_rls.sql'));

  for (const [key, u] of Object.entries(USERS)) {
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [u.id, `${key}@test.local`]);
    await db.query(
      `INSERT INTO public.profiles (id, email, role, team, allowed_modules, allowed_sub_modules, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [u.id, `${key}@test.local`, u.role || 'executive', u.team, JSON.stringify(u.modules || []),
        JSON.stringify(u.subs || []), u.active !== false]
    );
  }
  for (const [vertical, id] of Object.entries(PO_BY_VERTICAL)) {
    await db.query(`INSERT INTO billing.po_wo (id, vertical, po_wo_number) VALUES ($1, $2, $3)`, [id, vertical, `PO-${vertical}`]);
    await db.query(`INSERT INTO billing.po_rate_category (po_id, description, sort_order) VALUES ($1, 'Guard', 0)`, [id]);
    await db.query(`INSERT INTO billing.po_contact_log (po_id, contact_name) VALUES ($1, 'Old contact')`, [id]);
    await db.query(`INSERT INTO billing.invoice (po_id) VALUES ($1)`, [id]);
  }
  return db;
}

/** Run sql as `user` in a rolled-back transaction. Returns { ok, rows } or { ok: false, error }. */
async function tryAs(db, user, sql, params = []) {
  await db.exec('BEGIN');
  try {
    await db.exec(`SET LOCAL ROLE authenticated; SELECT set_config('test.uid', '${user.id}', true);`);
    const res = await db.query(sql, params);
    return { ok: true, rows: res.rows, affected: res.affectedRows };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    await db.exec('ROLLBACK');
  }
}

const NEW_ID = uid(999);

/** Everything Add PO/WO does for one line, plus what it must not be able to do. */
async function capabilities(db, user, vertical) {
  const po = PO_BY_VERTICAL[vertical];
  const insert = await tryAs(db, user,
    `INSERT INTO billing.po_wo (id, vertical, po_wo_number) VALUES ($1, $2, 'NEW')
     ON CONFLICT (id) DO UPDATE SET po_wo_number = excluded.po_wo_number RETURNING id`, [NEW_ID, vertical]);
  const read = await tryAs(db, user, `SELECT id FROM billing.po_wo WHERE id = $1`, [po]);
  const update = await tryAs(db, user,
    `INSERT INTO billing.po_wo (id, vertical, po_wo_number) VALUES ($1, $2, 'EDIT')
     ON CONFLICT (id) DO UPDATE SET po_wo_number = excluded.po_wo_number RETURNING id`, [po, vertical]);
  const rateUpsert = await tryAs(db, user,
    `INSERT INTO billing.po_rate_category (po_id, description, sort_order) VALUES ($1, 'Supervisor', 0), ($1, 'Driver', 1)
     ON CONFLICT (po_id, sort_order) DO UPDATE SET description = excluded.description RETURNING id`, [po]);
  const ratePrune = await tryAs(db, user,
    `DELETE FROM billing.po_rate_category WHERE po_id = $1 AND (sort_order IS NULL OR sort_order >= 0) RETURNING id`, [po]);
  const contact = await tryAs(db, user,
    `INSERT INTO billing.po_contact_log (po_id, contact_name) VALUES ($1, 'New') RETURNING id`, [po]);
  const deletePo = await tryAs(db, user, `DELETE FROM billing.po_wo WHERE id = $1 RETURNING id`, [po]);
  const invoices = await tryAs(db, user, `SELECT id FROM billing.invoice WHERE po_id = $1`, [po]);
  return {
    insert: insert.ok && insert.rows.length === 1,
    read: read.ok && read.rows.length === 1,
    update: update.ok && update.rows.length === 1,
    rateUpsert: rateUpsert.ok && rateUpsert.rows.length === 2,
    ratePrune: ratePrune.ok && ratePrune.rows.length === 1,
    contact: contact.ok && contact.rows.length === 1,
    deletePo: deletePo.ok && deletePo.rows.length === 1,
    invoices: invoices.ok && invoices.rows.length === 1,
  };
}

async function matrix(db) {
  const out = {};
  for (const [key, user] of Object.entries(USERS)) {
    out[key] = {};
    for (const vertical of Object.keys(PO_BY_VERTICAL)) {
      out[key][vertical] = await capabilities(db, user, vertical);
    }
  }
  return out;
}

const PO_ENTRY_OPS = ['insert', 'read', 'update', 'rateUpsert', 'ratePrune', 'contact'];
const COMMERCIAL_LINES = ['MANP', 'Training', 'Fire Tender', 'Fire Tender with Crew'];

describe('Commercial PO writer RLS (20261214250000)', () => {
  let db;
  let before;
  let after;
  let rowsBefore;

  beforeAll(async () => {
    db = await buildDb();
    rowsBefore = (await db.query(`SELECT * FROM billing.po_wo ORDER BY id`)).rows;
    before = await matrix(db);
    await db.exec(NEW_MIGRATION);
    after = await matrix(db);
    if (process.env.PRINT_MATRIX) {
      const fmt = (m) => Object.fromEntries(Object.entries(m).map(([k, byV]) => [k,
        Object.fromEntries(Object.entries(byV).map(([v, c]) => [v, Object.entries(c).filter(([, ok]) => ok).map(([op]) => op).join(',') || '-']))]));
      console.log(JSON.stringify({ before: fmt(before), after: fmt(after) }, null, 1));
    }
  });

  it('reproduces the denial: Commercial PO Entry users outside current_user_has_billing_access()', () => {
    for (const key of ['commercialMtSpaced', 'legacySales']) {
      for (const v of COMMERCIAL_LINES) {
        expect(before[key][v].insert, `${key} ${v} insert before`).toBe(false);
        expect(before[key][v].rateUpsert, `${key} ${v} rates before`).toBe(false);
      }
    }
  });

  it('lets those users run every Add PO/WO step on Commercial MT lines', () => {
    for (const key of ['commercialTeam', 'commercialMtSpaced', 'legacySales', 'poEntrySubModule']) {
      for (const v of COMMERCIAL_LINES) {
        for (const op of PO_ENTRY_OPS) {
          expect(after[key][v][op], `${key} ${v} ${op}`).toBe(true);
        }
      }
    }
  });

  it('opens nothing else: no R&M lines, no PO delete, no invoices for the new writers', () => {
    for (const key of ['commercialMtSpaced', 'legacySales']) {
      for (const op of PO_ENTRY_OPS) expect(after[key]['R&M'][op], `${key} R&M ${op}`).toBe(false);
      for (const v of Object.keys(PO_BY_VERTICAL)) {
        expect(after[key][v].deletePo, `${key} ${v} delete`).toBe(false);
        expect(after[key][v].invoices, `${key} ${v} invoices`).toBe(false);
      }
    }
  });

  it('does not grant anything to inactive accounts', () => {
    for (const v of Object.keys(PO_BY_VERTICAL)) {
      for (const op of Object.keys(after.inactiveCommercial[v])) {
        expect(after.inactiveCommercial[v][op], `inactive ${v} ${op}`).toBe(false);
      }
    }
  });

  it('leaves every other profile exactly as before (Billing, R&M, HR, Super Admin, existing Commercial)', () => {
    for (const key of ['commercialTeam', 'poEntrySubModule', 'enquiryOnly', 'billingTeam', 'rmTeam', 'hr', 'superAdmin']) {
      expect(after[key], key).toEqual(before[key]);
    }
  });

  it('anon gets nothing', async () => {
    await db.exec('BEGIN');
    try {
      await db.exec(`SET LOCAL ROLE anon; SELECT set_config('test.uid', '', true);`);
      await expect(db.query(`SELECT id FROM billing.po_wo`)).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec('ROLLBACK');
    }
  });

  it('did not change any existing PO/WO row', async () => {
    expect((await db.query(`SELECT * FROM billing.po_wo ORDER BY id`)).rows).toEqual(rowsBefore);
  });

  it('rollback restores the previous access matrix and can be re-applied', async () => {
    await db.exec(ROLLBACK);
    expect(await matrix(db)).toEqual(before);
    const left = (await db.query(
      `SELECT count(*)::int AS n FROM pg_policies WHERE policyname LIKE 'commercial_po_writer_%'`)).rows[0].n;
    expect(left).toBe(0);
    await db.exec(NEW_MIGRATION);
    expect(await matrix(db)).toEqual(after);
  });
});
