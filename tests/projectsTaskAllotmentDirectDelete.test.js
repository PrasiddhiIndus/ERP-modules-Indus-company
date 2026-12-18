/**
 * Task Allotment deletion: creator and Admin / Super Admin archive directly;
 * any other L1 user still needs L1 approval. Runs the real migrations in PGlite.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/supabase.js', () => ({ supabase: {} }));
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

import { buildDb, readMigration, readRollback } from '../scripts/security/rlsHarness.mjs';

const BASE = [
  '20261209150000_projects_task_allotment.sql',
  '20261210100000_projects_task_allotment_workload_master.sql',
  '20261210110000_task_allotment_workload_search_projects_only.sql',
  '20261211200000_task_allotment_access_approvals_audit.sql',
  '20261211210000_task_allotment_page_and_master_access.sql',
];
const MIGRATION = '20261218180000_task_allotment_creator_admin_direct_delete.sql';
const ROLLBACK = '20261218180000_task_allotment_creator_admin_direct_delete_down.sql';

const U = (n) => `f2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USERS = {
  superAdmin: U(1),
  admin: U(2),
  l1dept: U(3),
  l1grant: U(4),
  creator: U(5),
  assignee: U(6),
};

const lit = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const iso = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

async function setup() {
  const db = await buildDb();
  await db.exec(`
    alter table public.profiles add column if not exists employee_code text;
    alter table projects.enquiries add column if not exists serial_number bigint;
    alter table projects.enquiries add column if not exists data jsonb not null default '{}'::jsonb;
    grant usage on schema projects to authenticated;
    create table public.admin_ifsp_employee_master (
      id bigint generated always as identity primary key, employee_code text, full_name text,
      department text, designation text, status text, l1_manager_code text);
    create function public.current_user_is_projects_department_l1() returns boolean
      language sql stable as $$ select auth.uid() = '${USERS.l1dept}'::uuid $$;
    grant execute on function public.current_user_is_projects_department_l1() to authenticated;
  `);
  const profile = (id, role, team, code) =>
    `insert into public.profiles (id, role, team, allowed_sub_modules, username, email, employee_code)
     values (${lit(id)}, ${lit(role)}, ${lit(team)}, '[]'::jsonb, ${lit(role + '-' + id.slice(-2))}, ${lit(id.slice(-2) + '@x.test')}, ${lit(code)});`;
  await db.exec(`
    ${profile(USERS.superAdmin, 'super_admin', null, null)}
    ${profile(USERS.admin, 'admin', null, null)}
    ${profile(USERS.l1dept, 'executive', 'Projects', 'E-L1')}
    ${profile(USERS.l1grant, 'executive', 'Projects', 'E-L2')}
    ${profile(USERS.creator, 'executive', 'Projects', 'E-C')}
    ${profile(USERS.assignee, 'executive', 'Projects', 'E-1')}
    insert into public.admin_ifsp_employee_master (employee_code, full_name, department, designation, status, l1_manager_code) values
      ('E-L1', 'Lead One', 'Projects', 'Lead Engineer', 'Active', null),
      ('E-L2', 'Lead Two', 'Projects', 'Lead Engineer', 'Active', null),
      ('E-C', 'Casey Creator', 'Projects', 'Engineer', 'Active', 'E-L1'),
      ('E-1', 'Ravi Patel', 'Projects', 'Design Engineer', 'Active', 'E-L1');
  `);
  for (const m of BASE) await db.exec(readMigration(m));
  await db.exec(`
    insert into projects.task_allotment_user_grants (user_id, grant_key, granted_by_name) values
      (${lit(USERS.l1grant)}, 'l1', 'Test');
  `);
  await db.exec(readMigration(MIGRATION));
  return db;
}

async function as(db, uid, sql) {
  await db.exec(`BEGIN; SELECT set_config('test.uid', ${lit(uid)}, true); SET LOCAL ROLE authenticated;`);
  try {
    const res = await db.query(sql);
    await db.exec('COMMIT;');
    return { ok: true, rows: res.rows };
  } catch (err) {
    await db.exec('ROLLBACK;');
    return { ok: false, error: err.message };
  }
}

const payload = (over = {}) =>
  lit(
    JSON.stringify({
      client_name: 'Sunrise Textiles',
      site_location: 'Vatva',
      task_type: 'Site Visit',
      description: 'Inspect sprinkler layout',
      priority: 'High',
      received_date: iso(-2),
      assigned_date: iso(-1),
      target_date: iso(5),
      assignees: ['E-1'],
      ...over,
    })
  ) + '::jsonb';

const create = async (db, uid) => (await as(db, uid, `select projects.create_task_allotment(${payload()}) as id`)).rows[0].id;
const task = async (db, id) => (await db.query(`select * from projects.task_allotments where id = ${lit(id)}`)).rows[0];
const del = (db, uid, id, reason = 'No longer needed') =>
  as(db, uid, `select projects.delete_task_allotment(${lit(id)}, ${lit(reason)})`);
const reqDelete = (db, uid, id, reason = 'Duplicate entry') =>
  as(db, uid, `select projects.request_task_allotment_deletion(${lit(id)}, ${lit(reason)}, null) as id`);
const decide = (db, uid, rid, ok, note = null) =>
  as(db, uid, `select projects.decide_task_allotment_request(${lit(rid)}, ${ok}, ${lit(note)}) as a`);

describe('Task Allotment creator and admin direct delete', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('archives a task when its creator deletes it, and keeps the row and audit', async () => {
    const id = await create(db, USERS.l1dept);
    expect((await reqDelete(db, USERS.l1dept, id)).error).toMatch(/delete this task directly/);
    expect((await del(db, USERS.l1dept, id, 'Created in error')).ok).toBe(true);
    const row = await task(db, id);
    expect(row.deleted_at).not.toBeNull();
    expect(row.deleted_by).toBe(USERS.l1dept);
    expect((await db.query(`select count(*)::int n from projects.task_allotments where id = ${lit(id)}`)).rows[0].n).toBe(1);
    const audit = (await db.query(`select action, note from projects.task_allotment_audit where task_id = ${lit(id)} and action = 'deleted'`)).rows;
    expect(audit.length).toBeGreaterThan(0);
    const events = (await db.query(`select message from projects.task_allotment_events where task_id = ${lit(id)} and kind = 'deleted'`)).rows;
    expect(events.some((e) => String(e.message).includes('Created in error'))).toBe(true);
  });

  it('lets a creator who is not L1 delete their own task', async () => {
    const id = await create(db, USERS.l1dept);
    await db.exec(`update projects.task_allotments set created_by = ${lit(USERS.creator)} where id = ${lit(id)}`);
    expect((await del(db, USERS.creator, id, 'Mine to remove')).ok).toBe(true);
    expect((await task(db, id)).deleted_at).not.toBeNull();
  });

  it('lets Admin and Super Admin delete directly', async () => {
    const adminTask = await create(db, USERS.l1dept);
    const superTask = await create(db, USERS.l1dept);
    expect((await reqDelete(db, USERS.admin, adminTask)).error).toMatch(/delete this task directly/);
    expect((await del(db, USERS.admin, adminTask, 'Admin cleanup')).ok).toBe(true);
    expect((await del(db, USERS.superAdmin, superTask, 'Super admin cleanup')).ok).toBe(true);
    expect((await task(db, adminTask)).deleted_at).not.toBeNull();
    expect((await task(db, superTask)).deleted_at).not.toBeNull();
  });

  it('keeps another L1 user on the existing request, reject and approve path', async () => {
    const id = await create(db, USERS.l1dept);
    expect((await del(db, USERS.l1grant, id, 'Not mine')).error).toMatch(/needs L1 approval/);
    expect((await del(db, USERS.assignee, id, 'Not mine')).ok).toBe(false);
    expect((await reqDelete(db, USERS.assignee, id)).ok).toBe(false);

    const rid = (await reqDelete(db, USERS.l1grant, id, 'Wrong client')).rows[0].id;
    expect((await task(db, id)).deleted_at).toBeNull();
    expect((await decide(db, USERS.l1grant, rid, true)).ok).toBe(false);
    expect((await decide(db, USERS.l1dept, rid, false, 'Still needed')).rows[0].a).toBe('rejected');
    expect((await task(db, id)).deleted_at).toBeNull();

    const rid2 = (await reqDelete(db, USERS.l1grant, id, 'Duplicate')).rows[0].id;
    expect((await decide(db, USERS.l1dept, rid2, true)).rows[0].a).toBe('approved');
    expect((await task(db, id)).deleted_at).not.toBeNull();
    const reqs = (await db.query(`select status, requested_by from projects.task_allotment_change_requests where task_id = ${lit(id)} order by requested_at`)).rows;
    expect(reqs).toEqual([
      { status: 'rejected', requested_by: USERS.l1grant },
      { status: 'approved', requested_by: USERS.l1grant },
    ]);
  });

  it('refuses a direct delete while a deletion request is waiting, and hard delete stays blocked', async () => {
    const id = await create(db, USERS.l1dept);
    await reqDelete(db, USERS.l1grant, id, 'Please remove');
    expect((await del(db, USERS.l1dept, id, 'Skip approval')).error).toMatch(/waiting for L1 approval/);
    expect((await task(db, id)).deleted_at).toBeNull();
    await expect(db.query(`delete from projects.task_allotments where id = ${lit(id)}`)).rejects.toThrow(/cannot be deleted directly/);
  });

  it('rollback restores L1 approval for every caller', async () => {
    const rollbackDb = await setup();
    const id = await create(rollbackDb, USERS.l1dept);
    await rollbackDb.exec(readRollback(ROLLBACK));
    expect((await del(rollbackDb, USERS.superAdmin, id, 'x')).error).toMatch(/needs L1 approval/);
    expect((await reqDelete(rollbackDb, USERS.l1dept, id, 'After rollback')).ok).toBe(true);
  });
});
