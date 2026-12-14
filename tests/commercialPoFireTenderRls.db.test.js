/**
 * Commercial PO/WO RLS for Fire Tender lines.
 * Uses the live access functions and the new migration on PGlite. Never touches production.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATION = readFileSync(
  `${ROOT}/supabase/migrations/20261214240000_commercial_po_fire_tender_rls.sql`,
  'utf8'
);
const ROLLBACK = readFileSync(
  `${ROOT}/supabase/rollbacks/20261214240000_commercial_po_fire_tender_rls_down.sql`,
  'utf8'
);

const U = {
  commercial: 'c0000000-0000-4000-8000-000000000001',
  billing: 'c0000000-0000-4000-8000-000000000002',
  billingFire: 'c0000000-0000-4000-8000-000000000003',
  finance: 'c0000000-0000-4000-8000-000000000004',
  hr: 'c0000000-0000-4000-8000-000000000005',
  outsider: 'c0000000-0000-4000-8000-000000000006',
  commercialModule: 'c0000000-0000-4000-8000-000000000007',
};

const SETUP = `
CREATE ROLE authenticated;
CREATE ROLE anon;
CREATE SCHEMA auth;
CREATE SCHEMA billing;
GRANT USAGE ON SCHEMA auth, billing TO authenticated;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  role text,
  team text,
  allowed_modules jsonb NOT NULL DEFAULT '[]'::jsonb,
  allowed_sub_modules jsonb NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE billing.vertical (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE billing.user_vertical_grant (
  user_id uuid NOT NULL,
  vertical_id uuid NOT NULL REFERENCES billing.vertical(id)
);
CREATE TABLE billing.po_wo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL DEFAULT '',
  vertical text,
  approval_status text DEFAULT 'draft'
);
GRANT SELECT, INSERT, UPDATE ON billing.po_wo TO authenticated;
GRANT SELECT ON billing.vertical, billing.user_vertical_grant TO authenticated;
ALTER TABLE billing.po_wo ENABLE ROW LEVEL SECURITY;

INSERT INTO billing.vertical (code) VALUES
  ('manpower'), ('training'), ('fire_tender'), ('mm');

INSERT INTO public.profiles (id, role, team, allowed_modules, allowed_sub_modules) VALUES
  ('${U.commercial}', 'executive', 'Commercial', '[]', '["commercialMt.po-entry"]'),
  ('${U.commercialModule}', 'executive', '', '["commercialMt"]', '[]'),
  ('${U.billing}', 'executive', 'billing', '["commercialMt"]', '[]'),
  ('${U.billingFire}', 'executive', 'billing', '[]', '[]'),
  ('${U.finance}', 'executive', 'finance', '[]', '[]'),
  ('${U.hr}', 'executive', 'hr', '[]', '[]'),
  ('${U.outsider}', 'executive', 'projects', '[]', '[]');

INSERT INTO billing.user_vertical_grant (user_id, vertical_id)
SELECT '${U.billing}', id FROM billing.vertical WHERE code IN ('manpower', 'training');
INSERT INTO billing.user_vertical_grant (user_id, vertical_id)
SELECT '${U.billingFire}', id FROM billing.vertical WHERE code = 'fire_tender';
`;

const LIVE_FUNCTIONS = `
CREATE OR REPLACE FUNCTION billing.normalize_vertical_code(p_raw text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE raw text; cleaned text;
BEGIN
  raw := lower(btrim(COALESCE(p_raw, '')));
  IF raw = '' THEN RETURN NULL; END IF;
  cleaned := regexp_replace(raw, '\\s+', '_', 'g');
  cleaned := regexp_replace(cleaned, '[^a-z0-9_]', '', 'g');
  IF cleaned IN ('bill', 'manp', 'manpower', 'mp') THEN RETURN 'manpower'; END IF;
  IF cleaned IN ('train', 'trng', 'training') THEN RETURN 'training'; END IF;
  IF cleaned IN ('mm', 'm_m', 'maintenance') THEN RETURN 'mm'; END IF;
  IF cleaned IN (
    'fire_tender', 'firetender', 'ft',
    'fire_tender_with_crew', 'firetenderwithcrew', 'ft_with_crew'
  ) THEN RETURN 'fire_tender'; END IF;
  RETURN cleaned;
END;
$$;

CREATE OR REPLACE FUNCTION billing.profile_has_module_prefix(p public.profiles, p_prefixes text[])
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE pref text; mod text; sub text; team_key text;
BEGIN
  team_key := lower(btrim(COALESCE(p.team, '')));
  FOREACH pref IN ARRAY p_prefixes LOOP
    IF team_key = lower(pref) THEN RETURN true; END IF;
  END LOOP;
  FOR mod IN SELECT lower(btrim(m.val)) FROM jsonb_array_elements_text(COALESCE(p.allowed_modules, '[]'::jsonb)) m(val)
  LOOP
    FOREACH pref IN ARRAY p_prefixes LOOP
      IF mod = lower(pref) THEN RETURN true; END IF;
    END LOOP;
  END LOOP;
  FOR sub IN SELECT lower(btrim(s.val)) FROM jsonb_array_elements_text(COALESCE(p.allowed_sub_modules, '[]'::jsonb)) s(val)
  LOOP
    FOREACH pref IN ARRAY p_prefixes LOOP
      IF sub = lower(pref) OR sub LIKE (lower(pref) || '.%') THEN RETURN true; END IF;
    END LOOP;
  END LOOP;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION billing.current_user_is_billing_super()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public SET row_security = off AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.role IN ('super_admin', 'super_admin_pro')
  );
$$;

CREATE OR REPLACE FUNCTION billing.current_user_has_billing_access()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE has_access boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.role IN ('super_admin', 'super_admin_pro')
  ) INTO has_access;
  IF has_access THEN RETURN true; END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid()
      AND (
        lower(trim(COALESCE(p.role, ''))) IN ('admin', 'billing')
        OR lower(trim(COALESCE(p.team, ''))) IN ('billing', 'commercial', 'commercialmt', 'commercialrm')
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(COALESCE(p.allowed_modules, '[]'::jsonb)) m(val)
          WHERE lower(trim(m.val)) IN ('billing', 'commercial', 'commercialmt', 'commercialrm')
        )
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(COALESCE(p.allowed_sub_modules, '[]'::jsonb)) s(val)
          WHERE lower(trim(s.val)) LIKE 'billing.%'
             OR lower(trim(s.val)) LIKE 'commercialmt.%'
             OR lower(trim(s.val)) LIKE 'commercialrm.%'
             OR lower(trim(s.val)) LIKE 'commercial.%'
        )
      )
  ) INTO has_access;
  RETURN COALESCE(has_access, false);
END;
$$;

CREATE OR REPLACE FUNCTION billing.current_user_implied_vertical_codes()
RETURNS text[] LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, billing SET row_security = off AS $$
DECLARE p public.profiles%ROWTYPE; codes text[] := ARRAY[]::text[];
BEGIN
  SELECT * INTO p FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND THEN RETURN codes; END IF;
  IF billing.profile_has_module_prefix(p, ARRAY['commercial', 'commercialmt', 'sales']) THEN
    codes := codes || ARRAY['manpower', 'training'];
  END IF;
  IF billing.profile_has_module_prefix(p, ARRAY['projects']) THEN
    codes := codes || ARRAY['projects'];
  END IF;
  RETURN (SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::text[]) FROM unnest(codes) AS x);
END;
$$;

CREATE OR REPLACE FUNCTION billing.current_user_granted_vertical_codes()
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, billing SET row_security = off AS $$
  SELECT COALESCE(array_agg(v.code), ARRAY[]::text[])
  FROM billing.user_vertical_grant g
  JOIN billing.vertical v ON v.id = g.vertical_id
  WHERE g.user_id = auth.uid() AND v.is_active;
$$;

CREATE OR REPLACE FUNCTION billing.current_user_can_access_vertical(p_vertical_raw text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, billing SET row_security = off AS $$
DECLARE code text;
BEGIN
  IF billing.current_user_is_billing_super() THEN RETURN true; END IF;
  IF NOT billing.current_user_has_billing_access() THEN RETURN false; END IF;
  code := billing.normalize_vertical_code(p_vertical_raw);
  IF code IS NULL OR code = '' THEN
    RETURN cardinality(billing.current_user_granted_vertical_codes()) > 0
        OR cardinality(billing.current_user_implied_vertical_codes()) > 0;
  END IF;
  IF code = ANY (billing.current_user_granted_vertical_codes()) THEN RETURN true; END IF;
  IF code = ANY (billing.current_user_implied_vertical_codes()) THEN RETURN true; END IF;
  RETURN false;
END;
$$;

CREATE POLICY billing_access_po_wo ON billing.po_wo
  FOR ALL TO authenticated
  USING (
    billing.current_user_has_billing_access()
    AND billing.current_user_can_access_vertical(vertical)
  )
  WITH CHECK (
    billing.current_user_has_billing_access()
    AND billing.current_user_can_access_vertical(vertical)
  );
`;

async function openDb() {
  const db = new PGlite();
  await db.exec(SETUP);
  await db.exec(LIVE_FUNCTIONS);
  return db;
}

async function asUser(db, uid, sql, params = []) {
  await db.exec(`SET ROLE authenticated; SELECT set_config('test.uid', '${uid}', false);`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('RESET ROLE');
  }
}

async function codeAfterRollback(db, raw) {
  const { rows } = await db.query('SELECT billing.normalize_vertical_code($1) AS code', [raw]);
  return rows[0].code;
}

async function canInsert(db, uid, vertical) {
  try {
    await asUser(
      db,
      uid,
      `INSERT INTO billing.po_wo (legal_name, vertical, approval_status) VALUES ('Draft client', $1, 'draft')`,
      [vertical]
    );
    return true;
  } catch (error) {
    if (/row-level security|policy/i.test(String(error?.message || error))) return false;
    throw error;
  }
}

describe('Commercial PO/WO Fire Tender RLS', () => {
  it('denies Commercial Fire Tender saves before the migration and allows them after it', async () => {
    const db = await openDb();
    expect(await canInsert(db, U.commercial, 'MANP')).toBe(true);
    expect(await canInsert(db, U.commercial, 'Training')).toBe(true);
    expect(await canInsert(db, U.commercial, 'Fire Tender')).toBe(false);
    expect(await canInsert(db, U.commercial, 'Fire Tender with Crew')).toBe(false);

    await db.exec(MIGRATION);
    expect(await canInsert(db, U.commercial, 'MANP')).toBe(true);
    expect(await canInsert(db, U.commercial, 'Fire Tender')).toBe(true);
    expect(await canInsert(db, U.commercial, 'Fire Tender with Crew')).toBe(true);
    expect(await canInsert(db, U.commercialModule, 'Fire Tender')).toBe(true);
    expect(await canInsert(db, U.commercial, 'M&M')).toBe(false);

    const updated = await asUser(
      db,
      U.commercial,
      `UPDATE billing.po_wo SET legal_name = 'Draft continued' WHERE vertical = 'Fire Tender with Crew' RETURNING approval_status`
    );
    expect(updated.rows[0].approval_status).toBe('draft');
    await db.close();
  });

  it('keeps Billing, Finance, HR, and unrelated users on their existing access', async () => {
    const db = await openDb();
    await db.exec(MIGRATION);

    expect(await canInsert(db, U.billing, 'MANP')).toBe(true);
    expect(await canInsert(db, U.billing, 'Training')).toBe(true);
    expect(await canInsert(db, U.billing, 'Fire Tender')).toBe(false);
    expect(await canInsert(db, U.billing, 'Fire Tender with Crew')).toBe(false);
    expect(await canInsert(db, U.billingFire, 'Fire Tender')).toBe(true);
    expect(await canInsert(db, U.billingFire, 'Fire Tender with Crew')).toBe(true);
    expect(await canInsert(db, U.billingFire, 'MANP')).toBe(false);

    expect(await canInsert(db, U.finance, 'MANP')).toBe(false);
    expect(await canInsert(db, U.finance, 'Fire Tender')).toBe(false);
    expect(await canInsert(db, U.hr, 'MANP')).toBe(false);
    expect(await canInsert(db, U.outsider, 'Fire Tender')).toBe(false);
    await db.close();
  });

  it('rollback restores the previous Commercial denial without changing saved rows', async () => {
    const db = await openDb();
    await db.exec(MIGRATION);
    expect(await canInsert(db, U.commercial, 'Fire Tender with Crew')).toBe(true);
    const before = (await db.query(`SELECT count(*)::int AS n FROM billing.po_wo`)).rows[0].n;

    await db.exec(ROLLBACK);
    const afterRollback = (await db.query(`SELECT count(*)::int AS n FROM billing.po_wo`)).rows[0].n;
    expect(afterRollback).toBe(before);
    expect(await canInsert(db, U.commercial, 'MANP')).toBe(true);
    expect(await canInsert(db, U.commercial, 'Fire Tender')).toBe(false);
    expect(await canInsert(db, U.commercial, 'Fire Tender with Crew')).toBe(false);
    expect(await codeAfterRollback(db, 'Fire Tender with Crew')).toBe('fire_tender');
    await db.close();
  });
});
