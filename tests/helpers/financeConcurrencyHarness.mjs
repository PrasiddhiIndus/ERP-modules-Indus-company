/**
 * Minimal finance schema + Phase 3 migration for PGlite concurrency tests.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationPath = join(
  __dirname,
  '../../supabase/migrations/20261127140000_finance_period_concurrency_atomic.sql',
);

export async function buildFinanceConcurrencyDb() {
  const db = new PGlite();

  await db.exec(`
    DO $$ BEGIN
      CREATE ROLE anon NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
    DO $$ BEGIN
      CREATE ROLE authenticated NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
    DO $$ BEGIN
      CREATE ROLE service_role NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS public;
    CREATE SCHEMA IF NOT EXISTS finance;

    CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS public.profiles (
      id uuid PRIMARY KEY,
      role text,
      team text,
      allowed_modules jsonb DEFAULT '[]'::jsonb
    );

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

    CREATE OR REPLACE FUNCTION finance.current_user_has_finance_admin()
    RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
    BEGIN
      IF auth.uid() IS NULL THEN RETURN false; END IF;
      IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND (p.role IN ('super_admin','super_admin_pro','admin') OR p.team = 'finance'
               OR (p.allowed_modules IS NOT NULL AND p.allowed_modules @> '"finance"'::jsonb))
      ) THEN RETURN true; END IF;
      RETURN false;
    END; $$;

    CREATE OR REPLACE FUNCTION finance.current_user_can_access_site(p_site_id uuid)
    RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = finance, public AS $$
    BEGIN
      IF finance.current_user_has_finance_admin() THEN RETURN true; END IF;
      RETURN EXISTS (
        SELECT 1 FROM finance.user_site_access usa
        WHERE usa.user_id = auth.uid() AND usa.site_id = p_site_id
      );
    END; $$;

    CREATE TABLE finance.sites (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text UNIQUE NOT NULL,
      name text NOT NULL,
      status text DEFAULT 'active',
      updated_at timestamptz DEFAULT now(),
      updated_by uuid,
      setup_revision bigint NOT NULL DEFAULT 1
    );

    CREATE TABLE finance.expense_parent_heads (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text UNIQUE NOT NULL,
      label text NOT NULL
    );
    CREATE TABLE finance.expense_child_heads (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text UNIQUE NOT NULL,
      label text NOT NULL,
      parent_head_id uuid REFERENCES finance.expense_parent_heads(id)
    );
    CREATE TABLE finance.revenue_heads (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text UNIQUE NOT NULL,
      label text NOT NULL
    );
    CREATE TABLE finance.site_expense_structure (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES finance.sites(id) ON DELETE CASCADE,
      parent_head_id uuid NOT NULL REFERENCES finance.expense_parent_heads(id),
      child_head_id uuid NOT NULL REFERENCES finance.expense_child_heads(id),
      sort_order integer NOT NULL DEFAULT 0,
      UNIQUE (site_id, child_head_id)
    );
    CREATE TABLE finance.period_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES finance.sites(id) ON DELETE CASCADE,
      period_key text NOT NULL,
      status text NOT NULL DEFAULT 'draft',
      notes text,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      created_by uuid,
      updated_by uuid,
      revision bigint NOT NULL DEFAULT 1,
      UNIQUE (site_id, period_key)
    );
    CREATE TABLE finance.revenue_entry_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      period_entry_id uuid NOT NULL REFERENCES finance.period_entries(id) ON DELETE CASCADE,
      revenue_head_id uuid NOT NULL REFERENCES finance.revenue_heads(id),
      amount numeric(18,2) NOT NULL DEFAULT 0,
      UNIQUE (period_entry_id, revenue_head_id)
    );
    CREATE TABLE finance.expense_entry_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      period_entry_id uuid NOT NULL REFERENCES finance.period_entries(id) ON DELETE CASCADE,
      child_head_id uuid NOT NULL REFERENCES finance.expense_child_heads(id),
      amount numeric(18,2) NOT NULL DEFAULT 0,
      UNIQUE (period_entry_id, child_head_id)
    );
    CREATE TABLE finance.user_site_access (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      site_id uuid NOT NULL REFERENCES finance.sites(id) ON DELETE CASCADE,
      access_level text NOT NULL DEFAULT 'edit',
      UNIQUE (user_id, site_id)
    );

    -- Minimal replace_period_entry_lines (matches production semantics)
    CREATE OR REPLACE FUNCTION finance.replace_period_entry_lines(
      p_period_entry_id uuid,
      p_revenue_rows jsonb,
      p_expense_rows jsonb
    ) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = finance AS $$
    DECLARE
      v_expected_rev integer;
      v_expected_exp integer;
      v_actual_rev integer;
      v_actual_exp integer;
    BEGIN
      IF p_period_entry_id IS NULL THEN
        RAISE EXCEPTION 'replace_period_entry_lines: period_entry_id is required';
      END IF;
      v_expected_rev := COALESCE(jsonb_array_length(COALESCE(p_revenue_rows, '[]'::jsonb)), 0);
      v_expected_exp := COALESCE(jsonb_array_length(COALESCE(p_expense_rows, '[]'::jsonb)), 0);
      DELETE FROM finance.revenue_entry_lines WHERE period_entry_id = p_period_entry_id;
      DELETE FROM finance.expense_entry_lines WHERE period_entry_id = p_period_entry_id;
      IF v_expected_rev > 0 THEN
        INSERT INTO finance.revenue_entry_lines (period_entry_id, revenue_head_id, amount)
        SELECT p_period_entry_id, (elem->>'revenue_head_id')::uuid, COALESCE((elem->>'amount')::numeric, 0)
        FROM jsonb_array_elements(p_revenue_rows) AS elem;
      END IF;
      IF v_expected_exp > 0 THEN
        INSERT INTO finance.expense_entry_lines (period_entry_id, child_head_id, amount)
        SELECT p_period_entry_id, (elem->>'child_head_id')::uuid, COALESCE((elem->>'amount')::numeric, 0)
        FROM jsonb_array_elements(p_expense_rows) AS elem;
      END IF;
      SELECT COUNT(*)::integer INTO v_actual_rev FROM finance.revenue_entry_lines WHERE period_entry_id = p_period_entry_id;
      SELECT COUNT(*)::integer INTO v_actual_exp FROM finance.expense_entry_lines WHERE period_entry_id = p_period_entry_id;
      IF v_actual_rev IS DISTINCT FROM v_expected_rev OR v_actual_exp IS DISTINCT FROM v_expected_exp THEN
        RAISE EXCEPTION 'replace_period_entry_lines: expected revenue=% expense=%, found revenue=% expense=%',
          v_expected_rev, v_expected_exp, v_actual_rev, v_actual_exp;
      END IF;
      RETURN v_actual_rev + v_actual_exp;
    END; $$;
  `);

  // Apply Phase 3 migration (idempotent ALTERs / CREATE OR REPLACE)
  const sql = readFileSync(migrationPath, 'utf8');
  await db.exec(sql);

  return db;
}

export async function asUser(db, userId, sql, params = []) {
  // Session-level claim (is_local=false): PGlite auto-commits each query, so
  // transaction-local settings would be lost before the RPC runs.
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  return db.query(sql, params);
}

export const USERS = {
  admin: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  manager: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  other: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
};
