/**
 * Task Allotment page key + Master Access (migration 20261211210000), and the row-level
 * deletion request / external approval path, run against the real migrations in PGlite.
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
];
const MIGRATION = '20261211210000_task_allotment_page_and_master_access.sql';
const ROLLBACK = '20261211210000_task_allotment_page_and_master_access_down.sql';

const U = (n) => `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USERS = {
  admin: U(1),
  l1dept: U(2), // Projects Department L1
  l1grant: U(3), // explicit Task Allotment L1
  viewer: U(4), // Projects team, view only
  viewerMaster: U(5), // Projects team + Master Access key
  pageOnly: U(6), // HR team + Task Allotment page key only
  masterOnly: U(7), // HR team + Master Access key only (no page access)
  dashOnly: U(8), // HR team + projects.dashboard (pre-existing grant)
  fullProjects: U(9), // HR team + full Projects module
  outsider: U(10),
};

const lit = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const iso = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

async function setup({ withMigration = true } = {}) {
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
  const profile = (id, role, team, code, subs = [], mods = null) =>
    `insert into public.profiles (id, role, team, allowed_modules, allowed_sub_modules, username, email, employee_code)
     values (${lit(id)}, ${lit(role)}, ${lit(team)}, ${mods ? `${lit(JSON.stringify(mods))}::jsonb` : 'NULL'},
             ${lit(JSON.stringify(subs))}::jsonb, ${lit(role + '-' + id.slice(-2))}, ${lit(id.slice(-2) + '@x.test')}, ${lit(code)});`;
  await db.exec(`
    ${profile(USERS.admin, 'super_admin', null, null)}
    ${profile(USERS.l1dept, 'executive', 'Projects', 'E-L1')}
    ${profile(USERS.l1grant, 'executive', 'Projects', 'E-L2')}
    ${profile(USERS.viewer, 'executive', 'Projects', 'E-1')}
    ${profile(USERS.viewerMaster, 'executive', 'Projects', 'E-2', ['projects.task-allotment.master'])}
    ${profile(USERS.pageOnly, 'executive', 'HR', 'E-HR1', ['projects.task-allotment'])}
    ${profile(USERS.masterOnly, 'executive', 'HR', 'E-HR2', ['projects.task-allotment.master'])}
    ${profile(USERS.dashOnly, 'executive', 'HR', 'E-HR3', ['projects.dashboard'])}
    ${profile(USERS.fullProjects, 'executive', 'HR', 'E-HR4', [], ['projects'])}
    ${profile(USERS.outsider, 'executive', 'HR', 'E-OUT')}
    insert into public.admin_ifsp_employee_master (employee_code, full_name, department, designation, status, l1_manager_code) values
      ('E-L1', 'Lead One', 'Projects', 'Lead Engineer', 'Active', null),
      ('E-L2', 'Lead Two', 'Projects', 'Lead Engineer', 'Active', null),
      ('E-1', 'Ravi Patel', 'Projects', 'Design Engineer', 'Active', 'E-L1'),
      ('E-2', 'Neha Shah', 'Projects', 'Estimation Engineer', 'Active', 'E-L1'),
      ('E-3', 'Arun Rao', 'Projects', 'Engineer', 'Active', 'E-L1');
  `);
  for (const m of BASE) await db.exec(readMigration(m));
  await db.exec(`insert into projects.task_allotment_user_grants (user_id, grant_key, granted_by_name)
                 values (${lit(USERS.l1grant)}, 'l1', 'Test')`);
  if (withMigration) await db.exec(readMigration(MIGRATION));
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

const one = async (db, uid, sql) => (await as(db, uid, sql)).rows?.[0];
const canAccess = async (db, uid) => (await one(db, uid, 'select projects.task_allotment_can_access() as v')).v;
const canMaster = async (db, uid) => (await one(db, uid, 'select projects.task_allotment_can_manage_master() as v')).v;
const addMember = (db, uid, code) => as(db, uid, `select projects.task_allotment_add_workload_members(${lit(JSON.stringify([code]))}::jsonb) as n`);
const removeMember = (db, uid, code) => as(db, uid, `select projects.task_allotment_remove_workload_member(${lit(code)}) as ok`);
const members = async (db) =>
  (await db.query('select employee_code from projects.task_allotment_workload_members order by 1')).rows.map((r) => r.employee_code);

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

describe('Task Allotment page access (User Management key)', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('keeps every pre-existing route into Task Allotment', async () => {
    for (const uid of [USERS.admin, USERS.l1dept, USERS.viewer, USERS.dashOnly, USERS.fullProjects]) {
      expect(await canAccess(db, uid)).toBe(true);
    }
    expect(await canAccess(db, USERS.outsider)).toBe(false);
  });

  it('opens Task Allotment for the new page key alone', async () => {
    expect(await canAccess(db, USERS.pageOnly)).toBe(true);
    const ctx = (await one(db, USERS.pageOnly, 'select projects.task_allotment_context() as c')).c;
    expect(ctx.can_access).toBe(true);
    expect(ctx.is_l1).toBe(false);
  });

  it('does not open Task Allotment for Master Access without page access', async () => {
    expect(await canAccess(db, USERS.masterOnly)).toBe(false);
    expect(await canMaster(db, USERS.masterOnly)).toBe(false);
    expect((await addMember(db, USERS.masterOnly, 'E-3')).ok).toBe(false);
  });

  it('never reads or writes profiles', async () => {
    const before = (await db.query('select id, allowed_modules, allowed_sub_modules from public.profiles order by id')).rows;
    await db.exec(readMigration(MIGRATION)); // re-runnable
    const after = (await db.query('select id, allowed_modules, allowed_sub_modules from public.profiles order by id')).rows;
    expect(after).toEqual(before);
  });
});

describe('Task Allotment Master Access (Employee Workload Master)', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('keeps L1 and Admin able to manage the Workload Master, as before', async () => {
    for (const uid of [USERS.admin, USERS.l1dept, USERS.l1grant]) expect(await canMaster(db, uid)).toBe(true);
    expect((await addMember(db, USERS.l1dept, 'E-1')).ok).toBe(true);
    expect((await removeMember(db, USERS.l1grant, 'E-1')).rows[0].ok).toBe(true);
  });

  it('grants it to a non-L1 user only through the explicit key', async () => {
    expect(await canMaster(db, USERS.viewer)).toBe(false);
    const denied = await addMember(db, USERS.viewer, 'E-3');
    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/Master Access/);

    expect(await canMaster(db, USERS.viewerMaster)).toBe(true);
    // (Earlier migrations seed the Workload Master, so remove first, then add back.)
    expect((await removeMember(db, USERS.viewerMaster, 'E-3')).rows[0].ok).toBe(true);
    expect(await members(db)).not.toContain('E-3');
    expect((await addMember(db, USERS.viewerMaster, 'E-3')).rows[0].n).toBe(1);
    expect(await members(db)).toContain('E-3');
    expect((await as(db, USERS.viewerMaster, `select count(*)::int n from projects.task_allotment_search_employees('Arun', false)`)).rows[0].n).toBe(1);
    expect((await as(db, USERS.viewer, `select count(*)::int n from projects.task_allotment_search_employees('Arun', false)`)).rows[0].n).toBe(0);
  });

  it('is not implied by the full Projects module, page access or Project Dashboard', async () => {
    for (const uid of [USERS.fullProjects, USERS.pageOnly, USERS.dashOnly]) {
      expect(await canMaster(db, uid)).toBe(false);
      expect((await removeMember(db, uid, 'E-3')).ok).toBe(false);
    }
  });

  it('does not make a Master Access holder an L1 (no allotting, no approvals)', async () => {
    const ctx = (await one(db, USERS.viewerMaster, 'select projects.task_allotment_context() as c')).c;
    expect(ctx.is_l1).toBe(false);
    expect((await as(db, USERS.viewerMaster, `select projects.create_task_allotment(${payload({ assignees: ['E-3'] })})`)).ok).toBe(false);
  });

  it('stops working when the user is deactivated', async () => {
    await db.exec(`update public.profiles set is_active = false where id = ${lit(USERS.viewerMaster)}`);
    expect(await canMaster(db, USERS.viewerMaster)).toBe(false);
    await db.exec(`update public.profiles set is_active = true where id = ${lit(USERS.viewerMaster)}`);
  });
});

describe('Row deletion request and external approval (existing workflow)', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
    await addMember(db, USERS.admin, 'E-1');
  });

  it('submits a deletion request, keeps the task until approved, then archives it with an audit link', async () => {
    const id = (await one(db, USERS.l1grant, `select projects.create_task_allotment(${payload()}) as id`)).id;
    // Non-L1 cannot request deletion; direct delete is refused for everyone.
    expect((await as(db, USERS.viewer, `select projects.request_task_allotment_deletion(${lit(id)}, 'dup', null)`)).ok).toBe(false);
    expect((await as(db, USERS.admin, `select projects.delete_task_allotment(${lit(id)}, 'x')`)).error).toMatch(/needs L1 approval/);

    const rid = (await one(db, USERS.l1grant, `select projects.request_task_allotment_deletion(${lit(id)}, 'Duplicate entry', null) as id`)).id;
    let row = (await db.query(`select deleted_at from projects.task_allotments where id = ${lit(id)}`)).rows[0];
    expect(row.deleted_at).toBeNull();
    // Second request while one is pending is refused (no duplicate workflow).
    expect((await as(db, USERS.l1dept, `select projects.request_task_allotment_deletion(${lit(id)}, 'again', null)`)).ok).toBe(false);
    // Requester cannot approve their own request.
    expect((await as(db, USERS.l1grant, `select projects.decide_task_allotment_request(${lit(rid)}, true, null)`)).ok).toBe(false);

    // Approval from the Approvals section = the same RPC, without opening the task.
    expect((await one(db, USERS.l1dept, `select projects.decide_task_allotment_request(${lit(rid)}, true, 'ok') as a`)).a).toBe('approved');
    row = (await db.query(`select deleted_at from projects.task_allotments where id = ${lit(id)}`)).rows[0];
    expect(row.deleted_at).not.toBeNull();
    expect((await db.query(`select count(*)::int n from projects.task_allotments where id = ${lit(id)}`)).rows[0].n).toBe(1);
    const linked = (await db.query(`select action from projects.task_allotment_audit where request_id = ${lit(rid)}`)).rows;
    expect(linked.length).toBeGreaterThan(0);
  });

  it('rejection leaves the task untouched and is recorded', async () => {
    const id = (await one(db, USERS.l1grant, `select projects.create_task_allotment(${payload()}) as id`)).id;
    const rid = (await one(db, USERS.l1grant, `select projects.request_task_allotment_deletion(${lit(id)}, 'Not needed', null) as id`)).id;
    expect((await as(db, USERS.l1dept, `select projects.decide_task_allotment_request(${lit(rid)}, false, null)`)).error).toMatch(/reason/);
    expect((await one(db, USERS.l1dept, `select projects.decide_task_allotment_request(${lit(rid)}, false, 'Still needed') as a`)).a).toBe('rejected');
    const t = (await db.query(`select deleted_at from projects.task_allotments where id = ${lit(id)}`)).rows[0];
    expect(t.deleted_at).toBeNull();
    const req = (await db.query(`select status, decision_note from projects.task_allotment_change_requests where id = ${lit(rid)}`)).rows[0];
    expect(req).toMatchObject({ status: 'rejected', decision_note: 'Still needed' });
  });
});

describe('Rollback 20261211210000', () => {
  it('restores the previous rules without touching data', async () => {
    const db = await setup();
    await removeMember(db, USERS.viewerMaster, 'E-3');
    expect((await addMember(db, USERS.viewerMaster, 'E-3')).rows[0].n).toBe(1);
    await db.exec(readRollback(ROLLBACK));
    expect(await members(db)).toContain('E-3');
    expect(await canAccess(db, USERS.pageOnly)).toBe(false);
    expect(await canAccess(db, USERS.dashOnly)).toBe(true);
    expect((await removeMember(db, USERS.viewerMaster, 'E-1')).ok).toBe(false);
    expect((await removeMember(db, USERS.l1dept, 'E-1')).ok).toBe(true);
    const fn = (await db.query(`select to_regprocedure('projects.task_allotment_can_manage_master()') as f`)).rows[0].f;
    expect(fn).toBeNull();
  });
});
