/**
 * Enquiry deletion requests go to the Indus One mapped L1.
 * Uses in-memory Postgres and the real deletion-approval migration.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readMigration } from '../scripts/security/rlsHarness.mjs';

const U = (n) => `d1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USERS = {
  requester: U(1),
  l1: U(2),
  other: U(3),
  noL1: U(4),
  admin: U(5),
};
const ENQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENQ_REJECT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function sliceUntil(sql, startMarker, endMarker) {
  const start = sql.indexOf(startMarker);
  const end = sql.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error(`Could not slice migration at ${startMarker}`);
  return sql.slice(start, end);
}

async function as(db, uid, sql) {
  await db.exec(`select set_config('test.uid', '${uid}', false); set role authenticated;`);
  try {
    const result = await db.query(sql);
    return { ok: true, rows: result.rows };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    await db.exec('reset role;');
  }
}

describe('enquiry deletion L1 approval', () => {
  let db;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role authenticated; create role service_role; create role anon;
      create schema auth;
      grant usage on schema auth to authenticated;
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      grant execute on function auth.uid() to public;

      create table public.profiles (
        id uuid primary key,
        role text,
        username text,
        email text,
        employee_code text,
        l1_manager_code text,
        l2_manager_code text
      );
      create table public.admin_ifsp_employee_master (
        id bigint generated always as identity primary key,
        employee_code text,
        l1_manager_code text,
        l2_manager_code text,
        updated_at timestamptz default now()
      );
      create function public.norm_emp_code(p text) returns text language sql immutable
        as $$ select nullif(lower(btrim(coalesce(p, ''))), '') $$;
      create function public.normalize_erp_role(r text) returns text language sql immutable
        as $$ select replace(lower(btrim(coalesce(r, ''))), ' ', '_') $$;
      create function public.current_user_can_access_module(m text) returns boolean language sql stable
        as $$ select exists (select 1 from public.profiles p where p.id = auth.uid()) $$;
      create function public.current_user_employee_code() returns text language sql stable
        as $$ select employee_code from public.profiles where id = auth.uid() $$;

      create schema projects;
      grant usage on schema projects to authenticated;
      create function projects.current_user_display_name() returns text language sql stable
        as $$ select coalesce(username, email) from public.profiles where id = auth.uid() $$;
      create function projects.current_user_is_enquiry_approver() returns boolean language sql stable
        as $$ select exists (
          select 1 from public.profiles p
          where p.id = auth.uid()
            and public.normalize_erp_role(p.role) in ('manager', 'admin', 'super_admin', 'super_admin_pro')
        ) $$;

      create table projects.enquiries (
        id uuid primary key,
        serial_number bigint,
        data jsonb not null default '{}'::jsonb
      );
      create table projects.enquiry_deletion_requests (
        id bigint generated always as identity primary key,
        enquiry_id uuid references projects.enquiries (id) on delete set null,
        enquiry_serial bigint,
        enquiry_client text,
        reason text,
        status text not null default 'pending',
        requested_by uuid not null,
        requested_by_name text,
        requested_at timestamptz not null default now(),
        decided_by uuid,
        decided_by_name text,
        decided_at timestamptz,
        decision_note text
      );
      alter table projects.enquiry_deletion_requests enable row level security;
      create policy enquiry_deletion_requests_select on projects.enquiry_deletion_requests
        for select to authenticated
        using (requested_by = auth.uid() or projects.current_user_is_enquiry_approver());
      grant select on projects.enquiry_deletion_requests to authenticated;
      grant select, delete on projects.enquiries to authenticated;
    `);

    const hierarchySql = readMigration('20261218160000_enquiry_regret_indus_one_l1.sql');
    await db.exec(
      sliceUntil(
        hierarchySql,
        'create or replace function projects.enquiry_indus_one_manager_codes',
        'create or replace function projects.current_user_is_enquiry_admin'
      )
    );
    await db.exec(
      sliceUntil(
        hierarchySql,
        'create or replace function projects.current_user_is_enquiry_edit_decider',
        '-- Direct table writes cannot mark Regret'
      )
    );
    await db.exec(readMigration('20261218170000_enquiry_deletion_indus_one_l1.sql'));

    await db.exec(`
      insert into public.profiles (id, role, username, employee_code, l1_manager_code) values
        ('${USERS.requester}', 'executive', 'Requester', 'E-REQ', 'E-L1'),
        ('${USERS.l1}', 'executive', 'L1 User', 'E-L1', null),
        ('${USERS.other}', 'executive', 'Other', 'E-OTH', 'E-L1'),
        ('${USERS.noL1}', 'executive', 'No L1', 'E-NONE', null),
        ('${USERS.admin}', 'admin', 'Admin', 'E-ADM', null);
      insert into public.admin_ifsp_employee_master (employee_code, l1_manager_code) values
        ('E-REQ', 'E-L1'),
        ('E-L1', null),
        ('E-OTH', 'E-L1'),
        ('E-NONE', null),
        ('E-ADM', null);
      insert into projects.enquiries (id, serial_number, data) values
        ('${ENQ}', 11, '{"client_name":"Acme","current_status":"Work in Progress"}'),
        ('${ENQ_REJECT}', 12, '{"client_name":"Beta","current_status":"Not Started"}');
    `);
  });

  it('blocks a deletion request when no L1 is mapped', async () => {
    const result = await as(
      db,
      USERS.noL1,
      `select projects.request_enquiry_deletion('${ENQ}', 'Duplicate') as id`
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/reporting manager is not set/i);
  });

  it('sends the request to the mapped L1 and keeps it hidden from other users', async () => {
    const created = await as(
      db,
      USERS.requester,
      `select projects.request_enquiry_deletion('${ENQ}', 'Duplicate entry') as id`
    );
    expect(created.ok).toBe(true);

    const stored = await db.query(
      `select l1_manager_code, reason, requested_by_name, status
         from projects.enquiry_deletion_requests
        where enquiry_id = '${ENQ}'`
    );
    expect(stored.rows[0]).toMatchObject({
      l1_manager_code: 'e-l1',
      reason: 'Duplicate entry',
      requested_by_name: 'Requester',
      status: 'pending',
    });

    const l1View = await as(
      db,
      USERS.l1,
      `select enquiry_serial, enquiry_client, requested_by_name, status
         from projects.enquiry_deletion_requests
        where status = 'pending'`
    );
    expect(l1View.ok).toBe(true);
    expect(l1View.rows).toEqual([
      {
        enquiry_serial: 11,
        enquiry_client: 'Acme',
        requested_by_name: 'Requester',
        status: 'pending',
      },
    ]);

    const otherView = await as(
      db,
      USERS.other,
      `select id from projects.enquiry_deletion_requests where status = 'pending'`
    );
    expect(otherView.rows).toEqual([]);
  });

  it('lets the mapped L1 reject and keeps the enquiry unchanged', async () => {
    const created = await as(
      db,
      USERS.requester,
      `select projects.request_enquiry_deletion('${ENQ_REJECT}', 'Wrong client') as id`
    );
    expect(created.ok).toBe(true);
    const requestId = created.rows[0].id;

    const denied = await as(
      db,
      USERS.other,
      `select projects.decide_enquiry_deletion(${requestId}, false, null)`
    );
    expect(denied.ok).toBe(false);

    const rejected = await as(
      db,
      USERS.l1,
      `select projects.decide_enquiry_deletion(${requestId}, false, 'Keep it') as status`
    );
    expect(rejected.ok).toBe(true);
    expect(rejected.rows[0].status).toBe('rejected');

    const enquiry = await db.query(
      `select data->>'client_name' as client, data->>'current_status' as status
         from projects.enquiries where id = '${ENQ_REJECT}'`
    );
    expect(enquiry.rows[0]).toEqual({ client: 'Beta', status: 'Not Started' });
  });

  it('deletes the enquiry only after the mapped L1 approves', async () => {
    const pending = await db.query(
      `select id from projects.enquiry_deletion_requests where enquiry_id = '${ENQ}' and status = 'pending'`
    );
    const requestId = pending.rows[0].id;
    const approved = await as(
      db,
      USERS.l1,
      `select projects.decide_enquiry_deletion(${requestId}, true, null) as status`
    );
    expect(approved.ok).toBe(true);
    expect(approved.rows[0].status).toBe('approved');

    const enquiry = await db.query(`select id from projects.enquiries where id = '${ENQ}'`);
    expect(enquiry.rows).toEqual([]);
    const audit = await db.query(
      `select status, decided_by_name from projects.enquiry_deletion_requests where id = ${requestId}`
    );
    expect(audit.rows[0]).toEqual({ status: 'approved', decided_by_name: 'L1 User' });
  });
});
