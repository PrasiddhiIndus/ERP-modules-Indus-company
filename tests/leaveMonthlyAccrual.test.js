/**
 * Monthly CL/SL accrual for Active Probation + Active Contract.
 * Runs the real 20261216120000 migration in PGlite. Never touches production.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const MIGRATION = readFileSync(
  new URL('../supabase/migrations/20261216120000_leave_monthly_accrual_probation_and_contract.sql', import.meta.url),
  'utf8',
);
const ROLLBACK = readFileSync(
  new URL('../supabase/rollbacks/20261216120000_leave_monthly_accrual_probation_and_contract_down.sql', import.meta.url),
  'utf8',
);
const BACKFILL = readFileSync(
  new URL('../supabase/manual/20261216120000_leave_monthly_accrual_backfill.sql', import.meta.url),
  'utf8',
);
const HALF_MIGRATION = readFileSync(
  new URL('../supabase/migrations/20261216133000_leave_accrual_doj_half_after_15th.sql', import.meta.url),
  'utf8',
);
const HALF_ROLLBACK = readFileSync(
  new URL('../supabase/rollbacks/20261216133000_leave_accrual_doj_half_after_15th_down.sql', import.meta.url),
  'utf8',
);
const CORRECTION = readFileSync(
  new URL('../supabase/manual/20261216133000_leave_accrual_doj_half_correction.sql', import.meta.url),
  'utf8',
);
const FULL_BACKFILL = `
BEGIN;
INSERT INTO indus_one.probation_leave_monthly_accruals (
  employee_code, leave_type, accrual_month, amount, employment_type_snapshot, created_at
)
SELECT
  upper(btrim(m.employee_code)),
  lt.leave_type,
  gs.accrual_month::date,
  1,
  m.employment_type,
  TIMESTAMPTZ '2026-12-16 06:47:45.11936+00'
FROM public.admin_ifsp_employee_master m
CROSS JOIN (VALUES ('CL'::text), ('SL'::text)) AS lt(leave_type)
CROSS JOIN generate_series(DATE '2026-11-01', DATE '2026-12-01', interval '1 month') AS gs(accrual_month)
WHERE coalesce(m.status, '') = 'Active'
  AND btrim(coalesce(m.employee_code, '')) <> ''
  AND indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract'
  AND (
    m.date_of_joining IS NULL
    OR date_trunc('month', m.date_of_joining)::date <= gs.accrual_month::date
  )
ON CONFLICT (employee_code, leave_type, accrual_month) DO NOTHING;
SELECT indus_one.post_probation_leave_accruals_to_balance();
COMMIT;
`;

async function bootstrapDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE anon;
    CREATE SCHEMA indus_one;

    CREATE FUNCTION public.norm_emp_code(p_code text) RETURNS text
    LANGUAGE sql IMMUTABLE AS $$ SELECT upper(btrim(coalesce(p_code, ''))) $$;

    CREATE TABLE public.admin_ifsp_employee_master (
      id bigserial PRIMARY KEY,
      employee_code text,
      full_name text,
      department text,
      employment_type text,
      date_of_joining date,
      confirmation_date date,
      status text
    );

    CREATE TABLE indus_one.probation_leave_accrual_settings (
      id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      first_eligible_month date NOT NULL
    );
    INSERT INTO indus_one.probation_leave_accrual_settings (id, first_eligible_month)
    VALUES (1, '2026-10-01');

    CREATE TABLE indus_one.probation_leave_monthly_accruals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_code text NOT NULL,
      leave_type text NOT NULL CHECK (leave_type IN ('CL', 'SL')),
      accrual_month date NOT NULL,
      amount numeric(8, 2) NOT NULL DEFAULT 1 CHECK (amount > 0),
      employment_type_snapshot text,
      created_at timestamptz NOT NULL DEFAULT now(),
      posted_to_balance boolean NOT NULL DEFAULT false,
      posted_at timestamptz,
      CONSTRAINT probation_leave_monthly_accruals_unique
        UNIQUE (employee_code, leave_type, accrual_month)
    );

    CREATE TABLE indus_one.employee_leave_balances_yearly (
      employee_code text NOT NULL,
      year int NOT NULL,
      opening_cl numeric NOT NULL DEFAULT 0,
      opening_sl numeric NOT NULL DEFAULT 0,
      used_cl numeric NOT NULL DEFAULT 0,
      used_sl numeric NOT NULL DEFAULT 0,
      unused_cl numeric NOT NULL DEFAULT 0,
      unused_sl numeric NOT NULL DEFAULT 0,
      cl_entitlement numeric NOT NULL DEFAULT 0,
      sl_entitlement numeric NOT NULL DEFAULT 0,
      pl_entitlement numeric NOT NULL DEFAULT 0,
      sbel_entitlement numeric NOT NULL DEFAULT 0,
      spla_entitlement numeric NOT NULL DEFAULT 0,
      splb_entitlement numeric NOT NULL DEFAULT 0,
      splm_entitlement numeric NOT NULL DEFAULT 0,
      paternity_entitlement numeric NOT NULL DEFAULT 0,
      opening_pl numeric NOT NULL DEFAULT 0,
      used_pl numeric NOT NULL DEFAULT 0,
      unused_pl numeric NOT NULL DEFAULT 0,
      unused_sbel numeric NOT NULL DEFAULT 0,
      unused_spla numeric NOT NULL DEFAULT 0,
      unused_splb numeric NOT NULL DEFAULT 0,
      unused_splm numeric NOT NULL DEFAULT 0,
      unused_paternity numeric NOT NULL DEFAULT 0,
      opening_sbel numeric NOT NULL DEFAULT 0,
      opening_spla numeric NOT NULL DEFAULT 0,
      opening_splb numeric NOT NULL DEFAULT 0,
      opening_splm numeric NOT NULL DEFAULT 0,
      opening_paternity numeric NOT NULL DEFAULT 0,
      used_sbel numeric NOT NULL DEFAULT 0,
      used_spla numeric NOT NULL DEFAULT 0,
      used_splb numeric NOT NULL DEFAULT 0,
      used_splm numeric NOT NULL DEFAULT 0,
      used_paternity numeric NOT NULL DEFAULT 0,
      opening_coff numeric NOT NULL DEFAULT 0,
      used_coff numeric NOT NULL DEFAULT 0,
      unused_coff numeric NOT NULL DEFAULT 0,
      processed_at timestamptz,
      PRIMARY KEY (employee_code, year)
    );

    CREATE OR REPLACE FUNCTION indus_one.normalize_employment_type_for_leave(p_type text)
    RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE lower(btrim(coalesce(p_type, '')))
        WHEN 'consultant' THEN 'consultant'
        WHEN 'c' THEN 'consultant'
        WHEN 'voucher' THEN 'voucher'
        WHEN 'voucher_employee' THEN 'voucher'
        WHEN 'v' THEN 'voucher'
        WHEN 'probation' THEN 'probation'
        WHEN 'probahtion' THEN 'probation'
        WHEN 'contract' THEN 'contract'
        WHEN 'pip' THEN 'pip'
        WHEN 'performance_improvement_plan' THEN 'pip'
        WHEN 'notice_period' THEN 'notice_period'
        WHEN 'notice' THEN 'notice_period'
        WHEN 'permanent' THEN 'permanent'
        WHEN 'p' THEN 'permanent'
        ELSE 'permanent'
      END;
    $$;

    CREATE OR REPLACE FUNCTION indus_one.is_annual_leave_employment_type(p_type text)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
      SELECT indus_one.normalize_employment_type_for_leave(p_type) IN ('permanent', 'voucher', 'pip');
    $$;

    CREATE OR REPLACE FUNCTION indus_one.is_probation_employment_type(p_type text)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
      SELECT indus_one.normalize_employment_type_for_leave(p_type) = 'probation';
    $$;

    CREATE OR REPLACE FUNCTION indus_one.count_calendar_months_in_year(
      p_year int, p_start_month int, p_end_month int
    ) RETURNS int LANGUAGE sql IMMUTABLE AS $$
      SELECT GREATEST(
        0,
        LEAST(GREATEST(coalesce(p_end_month, 12), 1), 12)
          - GREATEST(coalesce(p_start_month, 1), 1)
          + 1
      );
    $$;

    CREATE OR REPLACE FUNCTION indus_one.post_probation_leave_accruals_to_balance()
    RETURNS integer LANGUAGE plpgsql AS $$
    DECLARE
      r record;
      v_year int;
      v_cl numeric;
      v_sl numeric;
      v_posted int := 0;
      v_updated int;
    BEGIN
      FOR r IN
        SELECT
          a.employee_code,
          extract(year FROM a.accrual_month)::int AS yr,
          sum(a.amount) FILTER (WHERE a.leave_type = 'CL') AS cl,
          sum(a.amount) FILTER (WHERE a.leave_type = 'SL') AS sl,
          array_agg(a.id) AS ids
        FROM indus_one.probation_leave_monthly_accruals a
        WHERE NOT a.posted_to_balance
        GROUP BY a.employee_code, extract(year FROM a.accrual_month)
      LOOP
        v_year := r.yr;
        v_cl := coalesce(r.cl, 0);
        v_sl := coalesce(r.sl, 0);

        UPDATE indus_one.employee_leave_balances_yearly b
        SET opening_cl = coalesce(b.opening_cl, 0) + v_cl,
            opening_sl = coalesce(b.opening_sl, 0) + v_sl,
            unused_cl = GREATEST(0, coalesce(b.opening_cl, 0) + v_cl - coalesce(b.used_cl, 0)),
            unused_sl = GREATEST(0, coalesce(b.opening_sl, 0) + v_sl - coalesce(b.used_sl, 0)),
            processed_at = now()
        WHERE b.year = v_year
          AND public.norm_emp_code(b.employee_code) = public.norm_emp_code(r.employee_code);
        GET DIAGNOSTICS v_updated = ROW_COUNT;

        IF v_updated = 0 THEN
          INSERT INTO indus_one.employee_leave_balances_yearly (
            employee_code, year, opening_cl, opening_sl, unused_cl, unused_sl, processed_at
          )
          VALUES (r.employee_code, v_year, v_cl, v_sl, v_cl, v_sl, now())
          ON CONFLICT (employee_code, year) DO UPDATE SET
            opening_cl = coalesce(indus_one.employee_leave_balances_yearly.opening_cl, 0) + v_cl,
            opening_sl = coalesce(indus_one.employee_leave_balances_yearly.opening_sl, 0) + v_sl,
            unused_cl = GREATEST(0, coalesce(indus_one.employee_leave_balances_yearly.opening_cl, 0) + v_cl
              - coalesce(indus_one.employee_leave_balances_yearly.used_cl, 0)),
            unused_sl = GREATEST(0, coalesce(indus_one.employee_leave_balances_yearly.opening_sl, 0) + v_sl
              - coalesce(indus_one.employee_leave_balances_yearly.used_sl, 0)),
            processed_at = now();
        END IF;

        UPDATE indus_one.probation_leave_monthly_accruals
        SET posted_to_balance = true, posted_at = now()
        WHERE id = ANY (r.ids);

        v_posted := v_posted + cardinality(r.ids);
      END LOOP;
      RETURN v_posted;
    END;
    $$;

    CREATE OR REPLACE FUNCTION indus_one.compute_leave_entitlements(
      p_employment_type text, p_date_of_joining date, p_confirmation_date date, p_year int
    ) RETURNS TABLE (
      pl_entitlement numeric, cl_entitlement numeric, sl_entitlement numeric,
      sbel_entitlement numeric, spla_entitlement numeric, splb_entitlement numeric,
      splm_entitlement numeric, paternity_entitlement numeric,
      probation_months int, annual_months int
    ) LANGUAGE plpgsql STABLE AS $$
    DECLARE
      v_type text := indus_one.normalize_employment_type_for_leave(p_employment_type);
      v_doj_month int := 1;
    BEGIN
      IF p_date_of_joining IS NOT NULL AND EXTRACT(YEAR FROM p_date_of_joining)::int = p_year THEN
        v_doj_month := EXTRACT(MONTH FROM p_date_of_joining)::int;
      END IF;
      pl_entitlement := 0; cl_entitlement := 0; sl_entitlement := 0;
      sbel_entitlement := 0; spla_entitlement := 0; splb_entitlement := 0;
      splm_entitlement := 0; paternity_entitlement := 0;
      probation_months := 0; annual_months := 0;
      IF indus_one.is_probation_employment_type(v_type) THEN
        probation_months := indus_one.count_calendar_months_in_year(p_year, v_doj_month, 12);
        cl_entitlement := probation_months;
        sl_entitlement := probation_months;
      ELSIF indus_one.is_annual_leave_employment_type(v_type) THEN
        annual_months := 12;
        cl_entitlement := 8; sl_entitlement := 8; pl_entitlement := 18;
      END IF;
      RETURN NEXT;
    END;
    $$;

    CREATE OR REPLACE FUNCTION indus_one.recalculate_employee_leave_entitlements(
      p_employee_code text, p_year int DEFAULT 2026
    ) RETURNS void LANGUAGE plpgsql AS $$
    DECLARE
      v_code text := upper(btrim(coalesce(p_employee_code, '')));
      v_emp record;
      v_ent record;
    BEGIN
      SELECT employment_type, date_of_joining, confirmation_date, status
      INTO v_emp
      FROM public.admin_ifsp_employee_master
      WHERE upper(btrim(coalesce(employee_code, ''))) = v_code
      LIMIT 1;
      IF NOT FOUND OR coalesce(v_emp.status, '') IS DISTINCT FROM 'Active' THEN
        RETURN;
      END IF;
      SELECT * INTO v_ent FROM indus_one.compute_leave_entitlements(
        v_emp.employment_type, v_emp.date_of_joining, v_emp.confirmation_date, p_year
      );
      INSERT INTO indus_one.employee_leave_balances_yearly (
        employee_code, year, cl_entitlement, sl_entitlement, pl_entitlement
      ) VALUES (
        v_code, p_year, v_ent.cl_entitlement, v_ent.sl_entitlement, v_ent.pl_entitlement
      )
      ON CONFLICT (employee_code, year) DO UPDATE SET
        cl_entitlement = EXCLUDED.cl_entitlement,
        sl_entitlement = EXCLUDED.sl_entitlement,
        pl_entitlement = EXCLUDED.pl_entitlement,
        unused_cl = GREATEST(0, coalesce(indus_one.employee_leave_balances_yearly.opening_cl, 0)
          - coalesce(indus_one.employee_leave_balances_yearly.used_cl, 0)),
        unused_sl = GREATEST(0, coalesce(indus_one.employee_leave_balances_yearly.opening_sl, 0)
          - coalesce(indus_one.employee_leave_balances_yearly.used_sl, 0));
    END;
    $$;

    -- Pre-migration runner: probation only, current month only.
    CREATE OR REPLACE FUNCTION indus_one.run_probation_leave_month_start_accrual(
      p_as_of date DEFAULT NULL
    ) RETURNS integer LANGUAGE plpgsql AS $$
    DECLARE
      v_as_of date := coalesce(p_as_of, DATE '2026-12-16');
      v_month date := date_trunc('month', v_as_of)::date;
      v_cutoff date;
      v_inserted int := 0;
    BEGIN
      SELECT first_eligible_month INTO v_cutoff FROM indus_one.probation_leave_accrual_settings WHERE id = 1;
      IF v_cutoff IS NOT NULL AND v_month >= v_cutoff THEN
        INSERT INTO indus_one.probation_leave_monthly_accruals (
          employee_code, leave_type, accrual_month, amount, employment_type_snapshot
        )
        SELECT upper(btrim(m.employee_code)), lt.leave_type, v_month, 1, m.employment_type
        FROM public.admin_ifsp_employee_master m
        CROSS JOIN (VALUES ('CL'::text), ('SL'::text)) AS lt(leave_type)
        WHERE coalesce(m.status, '') = 'Active'
          AND btrim(coalesce(m.employee_code, '')) <> ''
          AND indus_one.is_probation_employment_type(m.employment_type)
          AND (m.date_of_joining IS NULL OR date_trunc('month', m.date_of_joining)::date <= v_month)
        ON CONFLICT (employee_code, leave_type, accrual_month) DO NOTHING;
        GET DIAGNOSTICS v_inserted = ROW_COUNT;
      END IF;
      PERFORM indus_one.post_probation_leave_accruals_to_balance();
      RETURN v_inserted;
    END;
    $$;
  `);
  return db;
}

async function seedEmployees(db) {
  await db.exec(`
    INSERT INTO public.admin_ifsp_employee_master
      (employee_code, full_name, department, employment_type, date_of_joining, status)
    VALUES
      ('FTC-71', 'Pantheshsinh Dineshsinh Chavda', 'Production-FTC', 'contract', '2026-11-18', 'Active'),
      ('C-15', 'Contract Joined On 15th', 'Production-FTC', 'contract', '2026-11-15', 'Active'),
      ('C-16', 'Contract Joined On 16th', 'Production-FTC', 'contract', '2026-11-16', 'Active'),
      ('C-DEC', 'Contract December Joiner', 'Production-FTC', 'contract', '2026-12-03', 'Active'),
      ('C-JAN', 'Contract January Joiner', 'Production-FTC', 'contract', '2027-01-20', 'Active'),
      ('P-MID', 'Probation Mid Month', 'HR', 'probation', '2026-11-18', 'Active'),
      ('P-TYPO', 'Probation Typo', 'Sales', 'probahtion', '2026-10-05', 'Active'),
      ('P-BLANK', 'Probation Blank DOJ', 'IT', 'probation', NULL, 'Active'),
      ('C-OCT', 'Contract Since Oct', 'Production-FTC', 'contract', '2026-09-01', 'Active'),
      ('C-USED', 'Contract With Usage', 'Production-FTC', 'contract', '2026-09-01', 'Active'),
      ('P-OLD', 'Probation Already Credited', 'HR', 'probation', '2025-01-01', 'Active'),
      ('PERM-1', 'Permanent Staff', 'HR', 'permanent', '2020-01-01', 'Active'),
      ('VOU-1', 'Voucher Staff', 'HR', 'voucher', '2020-01-01', 'Active'),
      ('PIP-1', 'Pip Staff', 'HR', 'pip', '2020-01-01', 'Active'),
      ('CON-1', 'Consultant Staff', 'HR', 'consultant', '2020-01-01', 'Active'),
      ('NP-1', 'Notice Staff', 'HR', 'notice_period', '2020-01-01', 'Active'),
      ('C-INACT', 'Inactive Contract', 'HR', 'contract', '2026-10-01', 'Inactive'),
      ('', 'Blank Code Contract', 'HR', 'contract', '2026-10-01', 'Active'),
      ('C-FUTURE', 'Contract Next Year', 'HR', 'contract', '2027-01-10', 'Active');

    INSERT INTO indus_one.employee_leave_balances_yearly
      (employee_code, year, opening_cl, opening_sl, used_cl, used_sl, unused_cl, unused_sl)
    VALUES
      ('P-OLD', 2026, 3, 3, 1, 0.5, 2, 2.5),
      ('FTC-71', 2026, 0, 0, 0, 0, 0, 0),
      ('C-USED', 2026, 1, 1, 1, 0, 0, 1),
      ('PERM-1', 2026, 8, 8, 2, 1, 6, 7);

    INSERT INTO indus_one.probation_leave_monthly_accruals
      (employee_code, leave_type, accrual_month, amount, employment_type_snapshot, posted_to_balance, posted_at)
    VALUES
      ('P-OLD', 'CL', '2026-10-01', 1, 'probation', true, now()),
      ('P-OLD', 'SL', '2026-10-01', 1, 'probation', true, now()),
      ('P-OLD', 'CL', '2026-11-01', 1, 'probation', true, now()),
      ('P-OLD', 'SL', '2026-11-01', 1, 'probation', true, now()),
      ('P-OLD', 'CL', '2026-12-01', 1, 'probation', true, now()),
      ('P-OLD', 'SL', '2026-12-01', 1, 'probation', true, now());
  `);
}

async function monthsFor(db, code) {
  const { rows } = await db.query(
    `SELECT leave_type, accrual_month::text AS accrual_month
     FROM indus_one.probation_leave_monthly_accruals
     WHERE employee_code = $1
     ORDER BY accrual_month, leave_type`,
    [code],
  );
  return rows.map((r) => `${r.leave_type}:${String(r.accrual_month).slice(0, 7)}`);
}

async function amountsFor(db, code) {
  const { rows } = await db.query(
    `SELECT leave_type, accrual_month::text AS accrual_month, amount
     FROM indus_one.probation_leave_monthly_accruals
     WHERE employee_code = $1
     ORDER BY accrual_month, leave_type`,
    [code],
  );
  return rows.map((r) => `${r.leave_type}:${String(r.accrual_month).slice(0, 7)}:${Number(r.amount)}`);
}

async function balance(db, code) {
  const { rows } = await db.query(
    `SELECT opening_cl, opening_sl, used_cl, used_sl, unused_cl, unused_sl, cl_entitlement, sl_entitlement, pl_entitlement
     FROM indus_one.employee_leave_balances_yearly
     WHERE employee_code = $1 AND year = 2026`,
    [code],
  );
  return rows[0] || null;
}

describe('leave monthly accrual probation + contract', () => {
  let db;

  beforeEach(async () => {
    db = await bootstrapDb();
    await seedEmployees(db);
  });

  it('pre-migration runner skips contract and does not backfill a missed November when run in December', async () => {
    await db.query(`SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2026-11-01')`);
    await db.query(`SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2026-12-16')`);
    expect(await monthsFor(db, 'FTC-71')).toEqual([]);
    // P-MID joined 18 Nov: Nov run credits Nov; Dec run credits Dec only.
    expect(await monthsFor(db, 'P-MID')).toEqual(['CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12']);
  });

  it('after migration, contract and probation receive catch-up credits without duplicates', async () => {
    await db.exec(MIGRATION);
    await db.exec(HALF_MIGRATION);
    await db.exec(BACKFILL);
    await db.query(`SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2026-12-16')`);

    expect(await amountsFor(db, 'FTC-71')).toEqual([
      'CL:2026-11:0.5', 'SL:2026-11:0.5', 'CL:2026-12:1', 'SL:2026-12:1',
    ]);
    expect(await amountsFor(db, 'C-15')).toEqual([
      'CL:2026-11:1', 'SL:2026-11:1', 'CL:2026-12:1', 'SL:2026-12:1',
    ]);
    expect(await amountsFor(db, 'C-16')).toEqual([
      'CL:2026-11:0.5', 'SL:2026-11:0.5', 'CL:2026-12:1', 'SL:2026-12:1',
    ]);
    expect(await amountsFor(db, 'C-DEC')).toEqual(['CL:2026-12:1', 'SL:2026-12:1']);
    expect(await amountsFor(db, 'P-MID')).toEqual([
      'CL:2026-11:0.5', 'SL:2026-11:0.5', 'CL:2026-12:1', 'SL:2026-12:1',
    ]);
    expect(await monthsFor(db, 'P-TYPO')).toEqual([
      'CL:2026-10', 'SL:2026-10', 'CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12',
    ]);
    expect(await monthsFor(db, 'P-BLANK')).toEqual([
      'CL:2026-10', 'SL:2026-10', 'CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12',
    ]);
    expect(await monthsFor(db, 'C-OCT')).toEqual([
      'CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12',
    ]);
    expect(await monthsFor(db, 'C-USED')).toEqual([
      'CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12',
    ]);

    const usedContract = await balance(db, 'C-USED');
    expect(Number(usedContract.opening_cl)).toBe(3);
    expect(Number(usedContract.opening_sl)).toBe(3);
    expect(Number(usedContract.used_cl)).toBe(1);
    expect(Number(usedContract.used_sl)).toBe(0);
    expect(Number(usedContract.unused_cl)).toBe(2);
    expect(Number(usedContract.unused_sl)).toBe(3);

    const ftc = await balance(db, 'FTC-71');
    expect(Number(ftc.opening_cl)).toBe(1.5);
    expect(Number(ftc.opening_sl)).toBe(1.5);
    expect(Number(ftc.used_cl)).toBe(0);
    expect(Number(ftc.unused_cl)).toBe(1.5);

    const old = await balance(db, 'P-OLD');
    expect(Number(old.opening_cl)).toBe(3);
    expect(Number(old.opening_sl)).toBe(3);
    expect(Number(old.used_cl)).toBe(1);
    expect(Number(old.used_sl)).toBe(0.5);
    expect(Number(old.unused_cl)).toBe(2);
    expect(Number(old.unused_sl)).toBe(2.5);

    const perm = await balance(db, 'PERM-1');
    expect(Number(perm.opening_cl)).toBe(8);
    expect(Number(perm.used_cl)).toBe(2);
    expect(await monthsFor(db, 'PERM-1')).toEqual([]);
    expect(await monthsFor(db, 'VOU-1')).toEqual([]);
    expect(await monthsFor(db, 'PIP-1')).toEqual([]);
    expect(await monthsFor(db, 'CON-1')).toEqual([]);
    expect(await monthsFor(db, 'NP-1')).toEqual([]);
    expect(await monthsFor(db, 'C-INACT')).toEqual([]);
    expect(await monthsFor(db, 'C-FUTURE')).toEqual([]);
    expect(await monthsFor(db, 'C-JAN')).toEqual([]);

    const { rows: octContract } = await db.query(`
      SELECT count(*)::int AS n
      FROM indus_one.probation_leave_monthly_accruals a
      JOIN public.admin_ifsp_employee_master m
        ON upper(btrim(m.employee_code)) = a.employee_code
      WHERE a.accrual_month = DATE '2026-10-01'
        AND indus_one.normalize_employment_type_for_leave(m.employment_type) = 'contract'
    `);
    expect(octContract[0].n).toBe(0);

    const { rows: dup } = await db.query(`
      SELECT employee_code, leave_type, accrual_month, count(*) AS n
      FROM indus_one.probation_leave_monthly_accruals
      GROUP BY 1, 2, 3
      HAVING count(*) > 1
    `);
    expect(dup).toEqual([]);

    const again = await db.query(
      `SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2026-12-16') AS n`,
    );
    expect(Number(again.rows[0].n)).toBe(0);
    expect(Number((await balance(db, 'FTC-71')).opening_cl)).toBe(1.5);
  });

  it('corrects only migration-generated after-15th November credits and leaves October unchanged', async () => {
    await db.exec(MIGRATION);
    await db.exec(FULL_BACKFILL);
    await db.query(`SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2026-12-16')`);
    expect(Number((await balance(db, 'FTC-71')).opening_cl)).toBe(2);

    const beforeOct = await db.query(`
      SELECT employee_code, leave_type, amount, posted_to_balance
      FROM indus_one.probation_leave_monthly_accruals
      WHERE accrual_month = DATE '2026-10-01'
      ORDER BY employee_code, leave_type
    `);
    const beforeUsed = await balance(db, 'C-USED');
    const beforePMid = await amountsFor(db, 'P-MID');

    await db.exec(HALF_MIGRATION);
    await db.exec(CORRECTION);
    await db.exec(CORRECTION);

    expect(await amountsFor(db, 'FTC-71')).toEqual([
      'CL:2026-11:0.5', 'SL:2026-11:0.5', 'CL:2026-12:1', 'SL:2026-12:1',
    ]);
    expect(await amountsFor(db, 'C-16')).toEqual([
      'CL:2026-11:0.5', 'SL:2026-11:0.5', 'CL:2026-12:1', 'SL:2026-12:1',
    ]);
    expect(await amountsFor(db, 'C-15')).toEqual([
      'CL:2026-11:1', 'SL:2026-11:1', 'CL:2026-12:1', 'SL:2026-12:1',
    ]);
    expect(Number((await balance(db, 'FTC-71')).opening_cl)).toBe(1.5);
    expect(Number((await balance(db, 'FTC-71')).used_cl)).toBe(0);
    expect(Number((await balance(db, 'C-15')).opening_cl)).toBe(2);

    const afterUsed = await balance(db, 'C-USED');
    expect(Number(afterUsed.used_cl)).toBe(Number(beforeUsed.used_cl));
    expect(Number(afterUsed.opening_cl)).toBe(Number(beforeUsed.opening_cl));

    // Probation November credits were not created by the contract backfill.
    expect(await amountsFor(db, 'P-MID')).toEqual(beforePMid);

    const afterOct = await db.query(`
      SELECT employee_code, leave_type, amount, posted_to_balance
      FROM indus_one.probation_leave_monthly_accruals
      WHERE accrual_month = DATE '2026-10-01'
      ORDER BY employee_code, leave_type
    `);
    expect(afterOct.rows).toEqual(beforeOct.rows);
  });

  it('January 2027 accrual credits contract and probation automatically, including mid-month joiners', async () => {
    await db.exec(MIGRATION);
    await db.exec(HALF_MIGRATION);
    await db.exec(BACKFILL);
    await db.query(`SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2026-12-16')`);
    const beforeOct = await db.query(`
      SELECT employee_code, leave_type, amount, posted_to_balance
      FROM indus_one.probation_leave_monthly_accruals
      WHERE accrual_month = DATE '2026-10-01'
      ORDER BY employee_code, leave_type
    `);

    await db.query(`SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2027-01-01')`);

    expect(await monthsFor(db, 'FTC-71')).toEqual([
      'CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12', 'CL:2027-01', 'SL:2027-01',
    ]);
    expect(await monthsFor(db, 'C-OCT')).toEqual([
      'CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12', 'CL:2027-01', 'SL:2027-01',
    ]);
    expect(await monthsFor(db, 'C-DEC')).toEqual([
      'CL:2026-12', 'SL:2026-12', 'CL:2027-01', 'SL:2027-01',
    ]);
    expect(await amountsFor(db, 'C-JAN')).toEqual(['CL:2027-01:0.5', 'SL:2027-01:0.5']);
    expect(await amountsFor(db, 'C-FUTURE')).toEqual(['CL:2027-01:1', 'SL:2027-01:1']);
    expect(await monthsFor(db, 'P-OLD')).toEqual([
      'CL:2026-10', 'SL:2026-10', 'CL:2026-11', 'SL:2026-11', 'CL:2026-12', 'SL:2026-12',
      'CL:2027-01', 'SL:2027-01',
    ]);
    expect(await monthsFor(db, 'PERM-1')).toEqual([]);

    const afterOct = await db.query(`
      SELECT employee_code, leave_type, amount, posted_to_balance
      FROM indus_one.probation_leave_monthly_accruals
      WHERE accrual_month = DATE '2026-10-01'
      ORDER BY employee_code, leave_type
    `);
    expect(afterOct.rows).toEqual(beforeOct.rows);

    const janFtc = await db.query(
      `SELECT opening_cl, opening_sl FROM indus_one.employee_leave_balances_yearly
       WHERE employee_code = 'FTC-71' AND year = 2027`,
    );
    expect(Number(janFtc.rows[0].opening_cl)).toBe(1);
    expect(Number(janFtc.rows[0].opening_sl)).toBe(1);

    const janJoiner = await db.query(
      `SELECT opening_cl, opening_sl FROM indus_one.employee_leave_balances_yearly
       WHERE employee_code = 'C-JAN' AND year = 2027`,
    );
    expect(Number(janJoiner.rows[0].opening_cl)).toBe(0.5);
    expect(Number(janJoiner.rows[0].opening_sl)).toBe(0.5);

    const again = await db.query(
      `SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2027-01-01') AS n`,
    );
    expect(Number(again.rows[0].n)).toBe(0);
  });

  it('department is ignored; permanent entitlements stay annual', async () => {
    await db.exec(MIGRATION);
    await db.exec(HALF_MIGRATION);
    const { rows } = await db.query(`
      SELECT cl_entitlement, sl_entitlement, pl_entitlement
      FROM indus_one.compute_leave_entitlements('permanent', DATE '2020-01-01', NULL, 2026)
    `);
    expect(Number(rows[0].cl_entitlement)).toBe(8);
    expect(Number(rows[0].pl_entitlement)).toBe(18);

    const contractEnt = await db.query(`
      SELECT cl_entitlement, sl_entitlement, pl_entitlement
      FROM indus_one.compute_leave_entitlements('contract', DATE '2026-11-18', NULL, 2026)
    `);
    expect(Number(contractEnt.rows[0].cl_entitlement)).toBe(1.5);
    expect(Number(contractEnt.rows[0].sl_entitlement)).toBe(1.5);
    expect(Number(contractEnt.rows[0].pl_entitlement)).toBe(0);

    const onFifteenth = await db.query(`
      SELECT cl_entitlement FROM indus_one.compute_leave_entitlements('contract', DATE '2026-11-15', NULL, 2026)
    `);
    expect(Number(onFifteenth.rows[0].cl_entitlement)).toBe(2);

    const consultantEnt = await db.query(`
      SELECT cl_entitlement, pl_entitlement
      FROM indus_one.compute_leave_entitlements('consultant', DATE '2020-01-01', NULL, 2026)
    `);
    expect(Number(consultantEnt.rows[0].cl_entitlement)).toBe(0);
  });

  it('rollback restores probation-only current-month runner and does not reverse posted credits', async () => {
    await db.exec(MIGRATION);
    await db.exec(HALF_MIGRATION);
    await db.exec(BACKFILL);
    const before = await balance(db, 'FTC-71');
    await db.exec(HALF_ROLLBACK);
    await db.exec(ROLLBACK);
    await db.query(`SELECT indus_one.run_probation_leave_month_start_accrual(DATE '2026-12-16')`);
    const after = await balance(db, 'FTC-71');
    expect(Number(after.opening_cl)).toBe(Number(before.opening_cl));
    const { rows } = await db.query(`
      SELECT count(*)::int AS n FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'indus_one' AND p.proname = 'is_monthly_leave_accrual_employment_type'
    `);
    expect(rows[0].n).toBe(0);
  });
});
