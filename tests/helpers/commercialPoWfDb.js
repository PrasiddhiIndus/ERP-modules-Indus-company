/**
 * In-memory Postgres (PGlite) for the Commercial PO/WO approval workflow migration (20261214200000).
 * The tables and helper functions the migration relies on are reduced stand-ins (only the columns and
 * rules it reads). Never touches a real database.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const MIGRATION_SQL = readFileSync(
  `${ROOT}/supabase/migrations/20261214200000_commercial_po_oc_approval_workflow.sql`, 'utf8');
export const ROLLBACK_SQL = readFileSync(
  `${ROOT}/supabase/rollbacks/20261214200000_commercial_po_oc_approval_workflow_down.sql`, 'utf8');
export const CREW_VERTICAL_SQL = readFileSync(
  `${ROOT}/supabase/migrations/20261214220000_commercial_po_wf_fire_tender_with_crew.sql`, 'utf8');

export const U = {
  creator: 'c0000000-0000-4000-8000-000000000001',
  creator2: 'c0000000-0000-4000-8000-000000000002',
  manager: 'c0000000-0000-4000-8000-000000000003',
  hod: 'c0000000-0000-4000-8000-000000000004',
  finance: 'c0000000-0000-4000-8000-000000000005',
  outsider: 'c0000000-0000-4000-8000-000000000006',
  noSignature: 'c0000000-0000-4000-8000-000000000007',
  financeOther: 'c0000000-0000-4000-8000-000000000008',
  wrongFolder: 'c0000000-0000-4000-8000-000000000009',
  stranger: 'c0000000-0000-4000-8000-00000000000a',
};

export const PO = {
  legacy: 'b0000000-0000-4000-8000-000000000001',
  legacyApproved: 'b0000000-0000-4000-8000-000000000002',
};

const SETUP = `
  CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
  GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;

  CREATE TABLE public.profiles (
    id uuid PRIMARY KEY, team text, username text, email text, employee_code text,
    has_signature boolean NOT NULL DEFAULT true,
    signature_key text,
    allowed_sub_modules jsonb NOT NULL DEFAULT '[]'::jsonb
  );
  CREATE TABLE public.admin_ifsp_employee_master (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid, employee_code text, full_name text, status text
  );

  -- Stand-ins for existing helpers (same names and signatures as production).
  CREATE FUNCTION public.oc_current_employee_code() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
    AS $$ SELECT employee_code FROM public.profiles WHERE id = auth.uid() $$;
  CREATE FUNCTION public.cm_oc_user_signature(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
    AS $$ SELECT CASE WHEN has_signature THEN jsonb_build_object(
              'objectKey', COALESCE(signature_key, 'signature/' || employee_code || '/sign-' || employee_code || '.png'),
              'employeeCode', employee_code, 'fileName', 'sign.png', 'contentType', 'image/png') END
            FROM public.profiles WHERE id = p_user $$;
  CREATE FUNCTION public.oc_current_user_is_finance() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
    AS $$ SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND team = 'finance') $$;
  CREATE FUNCTION public.finance_po_current_user_has_master_access() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
    AS $$ SELECT false $$;
  CREATE FUNCTION public.cm_oc_current_user_has_access() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
    AS $$ SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND team = 'commercial') $$;

  CREATE SCHEMA billing;
  GRANT USAGE ON SCHEMA billing TO authenticated;
  CREATE TABLE billing.po_wo (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    site_id text NOT NULL DEFAULT '', location_name text, legal_name text NOT NULL DEFAULT '',
    oc_number text, vertical text DEFAULT 'MANP', po_wo_number text,
    total_contract_value numeric(18,2) DEFAULT 0, start_date date, end_date date, po_date date,
    status text DEFAULT 'active', approval_status text DEFAULT 'draft', approval_sent_at timestamptz,
    is_supplementary boolean DEFAULT false, remarks text, update_history jsonb DEFAULT '[]'::jsonb,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
  );
  GRANT SELECT, INSERT, UPDATE, DELETE ON billing.po_wo TO authenticated;

  CREATE TABLE public.cm_oc_master (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), oc_no text, oc_date date, cost_center_tally text,
    po_wo_no text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE public.cm_oc_signoff_assignees (
    slot text PRIMARY KEY, employee_code text NOT NULL, employee_name text NOT NULL
  );
  ALTER TABLE public.cm_oc_signoff_assignees ADD CONSTRAINT cm_oc_signoff_assignees_slot_check CHECK (slot IN (
    'COMMERCIAL_MANAGER', 'FINANCE', 'BILLING_IR_SALARY', 'HR_OPERATIONS', 'SAFETY_HEAD', 'TRAINING_MANAGER',
    'VP_COMMERCIAL', 'BILLING', 'IR', 'SALARY', 'OPERATIONS', 'ADMIN', 'PNC', 'ACCOUNTS', 'ARUN', 'ATIN'
  ));

  INSERT INTO public.profiles (id, team, username, employee_code, has_signature, allowed_sub_modules) VALUES
    ('${U.creator}', 'commercial', 'creator', 'E001', true, '[]'),
    ('${U.creator2}', NULL, 'creator2', 'E002', true, '["commercialMt.po-entry"]'),
    ('${U.manager}', 'commercial', 'manager', 'E003', true, '[]'),
    ('${U.hod}', 'commercial', 'hod', 'E004', true, '[]'),
    ('${U.finance}', 'finance', 'finance', 'E005', true, '[]'),
    ('${U.outsider}', 'commercial', 'outsider', 'E006', true, '[]'),
    ('${U.noSignature}', 'commercial', 'nosig', 'E007', false, '[]'),
    ('${U.financeOther}', 'finance', 'finance2', 'E008', true, '[]');
  -- A signature record pointing into another employee's folder (must never be accepted or shown).
  INSERT INTO public.profiles (id, team, username, employee_code, has_signature, signature_key) VALUES
    ('${U.wrongFolder}', 'commercial', 'wrongfolder', 'E009', true, 'signature/E003/sign-E003.png'),
    ('${U.stranger}', 'hr', 'stranger', 'E010', true, NULL);
  INSERT INTO public.admin_ifsp_employee_master (user_id, employee_code, full_name, status) VALUES
    ('${U.manager}', 'E003', 'Manager Person', 'active'),
    ('${U.hod}', 'E004', 'HOD Person', 'active'),
    ('${U.finance}', 'E005', 'Finance Person', 'active');

  -- Existing data that must survive untouched.
  INSERT INTO public.cm_oc_signoff_assignees (slot, employee_code, employee_name) VALUES
    ('COMMERCIAL_MANAGER', 'E003', 'Manager Person'),
    ('FINANCE', 'E005', 'Finance Person'),
    ('BILLING_IR_SALARY', 'E099', 'Billing Person');
  INSERT INTO billing.po_wo (id, legal_name, po_wo_number, oc_number, approval_status, created_at) VALUES
    ('${PO.legacy}', 'Old Client', 'PO-OLD-1', 'IFSPL-MANP-OC-25/26-00001', 'draft', now() - interval '30 days'),
    ('${PO.legacyApproved}', 'Old Client 2', 'PO-OLD-2', 'IFSPL-MANP-OC-25/26-00002', 'approved', now() - interval '20 days');
  INSERT INTO public.cm_oc_master (oc_no, oc_date, cost_center_tally, po_wo_no) VALUES
    ('OC-LEGACY-9', '2026-11-20', 'CC-LEG', 'PO-OLD-1');
`;

/** Fresh database with the stand-ins and existing data; the migration is applied unless `migrate: false`. */
export async function buildDb({ migrate = true } = {}) {
  const db = new PGlite();
  await db.exec(SETUP);
  if (migrate) {
    await db.exec(MIGRATION_SQL);
    await db.exec(CREW_VERTICAL_SQL);
  }
  return db;
}

/** Run SQL as an authenticated user (RLS and grants apply). Returns rows of the last statement. */
export async function asUser(db, uid, sql, params = []) {
  await db.exec(`SET ROLE authenticated; SELECT set_config('test.uid', '${uid}', false);`);
  try {
    const res = await db.query(sql, params);
    return res.rows;
  } finally {
    await db.exec(`RESET ROLE; SELECT set_config('test.uid', '', false);`);
  }
}

/** Insert a new Commercial MT PO/WO (as a Commercial user would through Contract Management). */
export async function newPo(db, { by = U.creator, vertical = 'MANP', number = 'PO-NEW-1', client = 'New Client' } = {}) {
  const rows = await asUser(db, by,
    `INSERT INTO billing.po_wo (legal_name, po_wo_number, vertical) VALUES ($1, $2, $3) RETURNING id`,
    [client, number, vertical]);
  return rows[0].id;
}
