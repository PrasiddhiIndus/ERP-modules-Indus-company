/**
 * Projects → Task Allotment (migration 20261209150000).
 * Runs the real migration + rollback SQL in PGlite and checks access, validation and the
 * status / approval workflow as different users.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/supabase.js', () => ({ supabase: {} }));
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

import { buildDb, readMigration, readRollback } from '../scripts/security/rlsHarness.mjs';

const MIGRATION = '20261209150000_projects_task_allotment.sql';
const ROLLBACK = '20261209150000_projects_task_allotment_down.sql';

const U = (n) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USERS = {
  mgr: U(1), // role manager, Projects
  emp1: U(2), // Projects executive E-1 (L1 = E-L1)
  emp2: U(3), // Projects executive E-2 (L1 = E-L1)
  l1: U(4), // executive E-L1, L1 manager of E-1 / E-2
  dashOnly: U(5), // HR team with only projects.dashboard granted
  outsider: U(6), // no Projects access
  admin: U(7), // super admin
  mgr2: U(8), // second manager
};
const ENQ = '99999999-9999-4999-8999-999999999999';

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
  `);
  await db.exec(readMigration(MIGRATION));
  const profile = (id, role, team, code, subs = []) =>
    `insert into public.profiles (id, role, team, allowed_sub_modules, username, employee_code)
     values (${lit(id)}, ${lit(role)}, ${lit(team)}, ${lit(JSON.stringify(subs))}::jsonb, ${lit(role)}, ${lit(code)});`;
  await db.exec(`
    ${profile(USERS.mgr, 'manager', 'Projects', 'E-MGR')}
    ${profile(USERS.emp1, 'executive', 'Projects', 'E-1')}
    ${profile(USERS.emp2, 'executive', 'Projects', 'E-2')}
    ${profile(USERS.l1, 'executive', 'Projects', 'E-L1')}
    ${profile(USERS.dashOnly, 'executive', 'HR', 'E-HR', ['projects.dashboard'])}
    ${profile(USERS.outsider, 'executive', 'HR', 'E-OUT')}
    ${profile(USERS.admin, 'super_admin', null, null)}
    ${profile(USERS.mgr2, 'manager', 'Projects', 'E-MGR2')}
    insert into public.admin_ifsp_employee_master (employee_code, full_name, department, designation, status, l1_manager_code) values
      ('E-MGR', 'Mona Manager', 'Projects', 'Manager', 'Active', null),
      ('E-MGR2', 'Max Manager', 'Projects', 'Manager', 'Active', null),
      ('E-1', 'Ravi Patel', 'Projects', 'Design Engineer', 'Active', 'E-L1'),
      ('E-2', 'Neha Shah', 'Project', 'Estimation Engineer', 'active', 'E-L1'),
      ('E-L1', 'Lead Person', 'Projects', 'Lead Engineer', 'Active', null),
      ('E-OLD', 'Old Timer', 'Projects', 'Engineer', 'Inactive', null),
      ('E-HR', 'Hari HR', 'HR', 'Executive', 'Active', null);
    insert into projects.enquiries (id, serial_number, data)
      values (${lit(ENQ)}, 41, '{"client_name":"Orion Chemicals","location":"Dahej"}');
  `);
  return db;
}

async function as(db, uid, sql, { commit = true } = {}) {
  await db.exec(`BEGIN; SELECT set_config('test.uid', ${lit(uid)}, true); SET LOCAL ROLE authenticated;`);
  try {
    const res = await db.query(sql);
    await db.exec(commit ? 'COMMIT;' : 'ROLLBACK;');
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
      site_location: 'Vatva, Ahmedabad',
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

async function create(db, uid, over) {
  const r = await as(db, uid, `select projects.create_task_allotment(${payload(over)}) as id`);
  return r.ok ? r.rows[0].id : r;
}
const task = async (db, id) =>
  (await db.query(`select * from projects.task_allotments where id = ${lit(id)}`)).rows[0];

describe('Task Allotment migration', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('gates reading and reference data on Project Dashboard access', async () => {
    const out = await as(db, USERS.outsider, 'select projects.task_allotment_context() as c');
    expect(out.rows[0].c.can_access).toBe(false);
    expect((await as(db, USERS.outsider, 'select * from projects.task_allotment_employees()')).rows).toHaveLength(0);

    const dash = await as(db, USERS.dashOnly, 'select projects.task_allotment_context() as c');
    expect(dash.rows[0].c).toMatchObject({ can_access: true, is_manager: false });

    const mgr = await as(db, USERS.mgr, 'select projects.task_allotment_context() as c');
    expect(mgr.rows[0].c).toMatchObject({ can_access: true, is_manager: true, employee_code: 'e-mgr', display_name: 'Mona Manager' });

    const emps = (await as(db, USERS.emp1, 'select employee_code from projects.task_allotment_employees()')).rows.map((r) => r.employee_code);
    expect(emps).toEqual(expect.arrayContaining(['E-1', 'E-2', 'E-L1', 'E-MGR']));
    expect(emps).not.toContain('E-OLD');
    expect(emps).not.toContain('E-HR');

    const look = (await as(db, USERS.emp1, 'select projects.task_allotment_lookups() as l')).rows[0].l;
    expect(look.clients).toContain('Orion Chemicals');
    expect(look.enquiries[0]).toMatchObject({ id: ENQ, serial_number: 41 });
  });

  it('lets only managers allot, and validates input', async () => {
    const denied = await create(db, USERS.emp1);
    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/Only Projects managers/);

    expect((await create(db, USERS.mgr, { target_date: iso(-5) })).error).toMatch(/Target date cannot be before/);
    expect((await create(db, USERS.mgr, { assignees: [] })).error).toMatch(/at least one employee/);
    expect((await create(db, USERS.mgr, { assignees: ['E-OLD'] })).error).toMatch(/not an active Projects employee/);
    expect((await create(db, USERS.mgr, { assignees: ['E-HR'] })).error).toMatch(/not an active Projects employee/);
    expect((await create(db, USERS.mgr, { priority: 'Urgent' })).error).toMatch(/Priority/);
    expect((await create(db, USERS.mgr, { client_name: '  ' })).error).toMatch(/Client name is required/);

    const id = await create(db, USERS.mgr, { enquiry_id: ENQ, assignees: ['e-1', 'E-2', 'E-1'] });
    expect(typeof id).toBe('string');
    const t = await task(db, id);
    expect(t.letter_no).toMatch(/^TAL\/\d{4}\/\d{4}$/);
    expect(t).toMatchObject({ status: 'Not Started', approval_status: 'none', created_by_name: 'Mona Manager', enquiry_id: ENQ });
    const names = (await db.query(`select employee_name from projects.task_allotment_assignees where task_id = ${lit(id)} order by 1`)).rows;
    expect(names.map((r) => r.employee_name)).toEqual(['Neha Shah', 'Ravi Patel']);
  });

  it('blocks direct table writes for app users', async () => {
    const id = await create(db, USERS.mgr);
    for (const sql of [
      `insert into projects.task_allotments (letter_no, client_name, site_location, task_type, description, received_date, assigned_date, target_date) values ('X','a','b','c','d',current_date,current_date,current_date)`,
      `update projects.task_allotments set status = 'Completed' where id = ${lit(id)}`,
      `delete from projects.task_allotments where id = ${lit(id)}`,
      `insert into projects.task_allotment_events (task_id, kind, message) values (${lit(id)}, 'comment', 'x')`,
    ]) {
      const r = await as(db, USERS.admin, sql);
      expect(r.ok).toBe(false);
    }
    expect((await as(db, USERS.outsider, 'select count(*)::int n from projects.task_allotments')).rows[0].n).toBe(0);
  });

  it('runs the completion approval workflow', async () => {
    const id = await create(db, USERS.mgr, { assignees: ['E-1'] });
    const set = (uid, s, note) =>
      as(db, uid, `select projects.set_task_allotment_status(${lit(id)}, ${lit(s)}, ${lit(note)}) as a`);
    const decide = (uid, ok, note) =>
      as(db, uid, `select projects.decide_task_allotment_completion(${lit(id)}, ${ok}, ${lit(note)}) as a`);

    expect((await set(USERS.emp2, 'Work in Progress')).error).toMatch(/Only the assigned employees/);
    expect((await set(USERS.emp1, 'Work in Progress')).ok).toBe(true);
    const ack = (await db.query(`select acknowledged_at from projects.task_allotment_assignees where task_id = ${lit(id)}`)).rows[0];
    expect(ack.acknowledged_at).not.toBeNull();

    expect((await set(USERS.emp1, 'Completed')).rows[0].a).toBe('pending');
    expect((await task(db, id)).closure_date).not.toBeNull();
    expect((await decide(USERS.emp1, true)).error).toMatch(/cannot approve/);
    expect((await decide(USERS.dashOnly, true)).error).toMatch(/cannot approve/);
    expect((await decide(USERS.l1, false)).error).toMatch(/reason/);
    expect((await decide(USERS.l1, false, 'Drawings missing')).rows[0].a).toBe('rejected');
    expect(await task(db, id)).toMatchObject({ status: 'Work in Progress', approval_status: 'rejected', closure_date: null });

    expect((await set(USERS.emp1, 'Completed')).rows[0].a).toBe('pending');
    expect((await decide(USERS.mgr2, true, 'Good')).rows[0].a).toBe('approved');
    expect(await task(db, id)).toMatchObject({ approval_status: 'approved', decided_by_name: 'Max Manager' });

    expect((await set(USERS.emp1, 'Work in Progress')).error).toMatch(/Only an approver can reopen/);
    const edit = await as(db, USERS.mgr, `select projects.update_task_allotment(${lit(id)}, ${payload()}, null)`);
    expect(edit.error).toMatch(/can no longer be edited/);
    expect((await as(db, USERS.mgr, `select projects.delete_task_allotment(${lit(id)}, null)`)).error).toMatch(/Admin/);

    const kinds = (await db.query(`select kind from projects.task_allotment_events where task_id = ${lit(id)} order by id`)).rows.map((r) => r.kind);
    expect(kinds).toEqual(['created', 'status', 'status', 'rejected', 'status', 'approved']);
  });

  it('approves at once when a non-assignee approver completes the task', async () => {
    const id = await create(db, USERS.mgr, { assignees: ['E-2'] });
    const r = await as(db, USERS.mgr, `select projects.set_task_allotment_status(${lit(id)}, 'Completed', null) as a`);
    expect(r.rows[0].a).toBe('approved');
  });

  it('handles comments, acknowledgement, edits with conflict check, and deletion', async () => {
    const id = await create(db, USERS.mgr, { assignees: ['E-1', 'E-2'] });

    expect((await as(db, USERS.dashOnly, `select projects.comment_task_allotment(${lit(id)}, 'hi')`)).ok).toBe(false);
    expect((await as(db, USERS.emp1, `select projects.comment_task_allotment(${lit(id)}, ' On site tomorrow ')`)).ok).toBe(true);
    expect((await task(db, id)).latest_comment).toBe('On site tomorrow');

    expect((await as(db, USERS.emp1, `select projects.acknowledge_task_allotment(${lit(id)}, null)`)).ok).toBe(true);
    expect((await as(db, USERS.emp1, `select projects.acknowledge_task_allotment(${lit(id)}, 'E-2')`)).error).toMatch(/someone else/);
    expect((await as(db, USERS.mgr, `select projects.acknowledge_task_allotment(${lit(id)}, 'E-2')`)).ok).toBe(true);

    const stale = await as(db, USERS.mgr, `select projects.update_task_allotment(${lit(id)}, ${payload()}, '2000-01-01T00:00:00Z')`);
    expect(stale.error).toMatch(/changed by someone else/);

    const before = await task(db, id);
    expect((await as(db, USERS.emp1, `select projects.update_task_allotment(${lit(id)}, ${payload()}, null)`)).error).toMatch(/Only the person who allotted/);
    const upd = await as(
      db,
      USERS.mgr,
      `select projects.update_task_allotment(${lit(id)}, ${payload({ priority: 'Low', assignees: ['E-1', 'E-L1'] })}, ${lit(before.updated_at.toISOString())}) as at`
    );
    expect(upd.ok).toBe(true);
    const rows = (await db.query(`select employee_code, acknowledged_at from projects.task_allotment_assignees where task_id = ${lit(id)} order by 1`)).rows;
    expect(rows.map((r) => r.employee_code)).toEqual(['E-1', 'E-L1']);
    expect(rows[0].acknowledged_at).not.toBeNull(); // kept for E-1
    expect(rows[1].acknowledged_at).toBeNull();
    const last = (await db.query(`select message from projects.task_allotment_events where task_id = ${lit(id)} order by id desc limit 1`)).rows[0];
    expect(last.message).toMatch(/priority → Low/);
    expect(last.message).toMatch(/assigned to Lead Person, Ravi Patel/);

    expect((await as(db, USERS.emp1, `select projects.delete_task_allotment(${lit(id)}, null)`)).ok).toBe(false);
    expect((await as(db, USERS.mgr, `select projects.delete_task_allotment(${lit(id)}, 'Duplicate')`)).ok).toBe(true);
    expect(await task(db, id)).toBeUndefined();
    const ev = (await db.query(`select kind from projects.task_allotment_events where task_id = ${lit(id)} order by id desc limit 1`)).rows[0];
    expect(ev.kind).toBe('deleted');
    await expect(db.query(`delete from projects.task_allotment_events where task_id = ${lit(id)}`)).rejects.toThrow(/cannot be changed/);
  });

  it('rolls back cleanly', async () => {
    const fresh = await setup();
    await fresh.exec(readMigration('20261210100000_projects_task_allotment_workload_master.sql'));
    await fresh.exec(readRollback(ROLLBACK)); // base rollback also clears the Workload Master
    const left = await fresh.query(
      `select count(*)::int n from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'projects' and c.relname like 'task_allotment%'`
    );
    expect(left.rows[0].n).toBe(0);
    const fns = await fresh.query(`select count(*)::int n from pg_proc where proname like '%task_allotment%'`);
    expect(fns.rows[0].n).toBe(0);
  });
});

describe('Task Allotment workload master migration', () => {
  const WL = '20261210100000_projects_task_allotment_workload_master.sql';
  const WL_DOWN = '20261210100000_projects_task_allotment_workload_master_down.sql';
  let db;
  beforeAll(async () => {
    db = await setup();
    await db.exec(readMigration(WL));
  });

  const list = async (uid) =>
    (await as(db, uid, 'select employee_code from projects.task_allotment_workload_list()')).rows.map((r) => r.employee_code);

  it('seeds active Projects employees and lets everyone with access read the list', async () => {
    const codes = await list(USERS.emp1);
    expect(codes.sort()).toEqual(['E-1', 'E-2', 'E-L1', 'E-MGR', 'E-MGR2']);
    expect(await list(USERS.outsider)).toEqual([]);
    expect((await as(db, USERS.outsider, 'select * from projects.task_allotment_workload_members')).rows).toHaveLength(0);
  });

  it('lets only managers search, add and remove; writes are RPC-only', async () => {
    expect((await as(db, USERS.emp1, `select * from projects.task_allotment_search_employees('hari')`)).rows).toHaveLength(0);
    const found = (await as(db, USERS.mgr, `select * from projects.task_allotment_search_employees('hari')`)).rows;
    expect(found).toEqual([expect.objectContaining({ employee_code: 'E-HR', department: 'HR', is_member: false })]);
    expect((await as(db, USERS.mgr, `select * from projects.task_allotment_search_employees('old')`)).rows).toHaveLength(0);
    expect((await as(db, USERS.mgr, `select * from projects.task_allotment_search_employees('old', true)`)).rows).toHaveLength(1);

    const denied = await as(db, USERS.emp1, `select projects.task_allotment_add_workload_members('["E-HR"]')`);
    expect(denied.error).toMatch(/Only Projects managers/);
    expect((await as(db, USERS.mgr, `insert into projects.task_allotment_workload_members (employee_code, employee_name) values ('X','X')`)).ok).toBe(false);

    const bad = await as(db, USERS.mgr, `select projects.task_allotment_add_workload_members('["E-HR","NOPE"]')`);
    expect(bad.error).toMatch(/NOPE is not in Employee Master/);
    const add = await as(db, USERS.mgr, `select projects.task_allotment_add_workload_members('["e-hr","E-1"]') as n`);
    expect(add.rows[0].n).toBe(1); // E-1 already enabled
    expect(await list(USERS.emp1)).toContain('E-HR');
    const row = (await db.query(`select added_by_name from projects.task_allotment_workload_members where employee_code = 'E-HR'`)).rows[0];
    expect(row.added_by_name).toBe('Mona Manager');

    expect((await as(db, USERS.emp1, `select projects.task_allotment_remove_workload_member('E-HR')`)).ok).toBe(false);
    const rm = await as(db, USERS.mgr, `select projects.task_allotment_remove_workload_member('e-hr') as ok`);
    expect(rm.rows[0].ok).toBe(true);
    expect(await list(USERS.emp1)).not.toContain('E-HR');
  });

  it('does not touch tasks, assignees or history when an employee is removed', async () => {
    const id = await create(db, USERS.mgr, { assignees: ['E-1'] });
    expect(typeof id).toBe('string');
    const before = (await db.query(`select count(*)::int n from projects.task_allotment_events where task_id = ${lit(id)}`)).rows[0].n;
    expect((await as(db, USERS.mgr, `select projects.task_allotment_remove_workload_member('E-1')`)).ok).toBe(true);
    const asg = (await db.query(`select employee_code from projects.task_allotment_assignees where task_id = ${lit(id)}`)).rows;
    expect(asg).toEqual([{ employee_code: 'E-1' }]);
    const after = (await db.query(`select count(*)::int n from projects.task_allotment_events where task_id = ${lit(id)}`)).rows[0].n;
    expect(after).toBe(before);
    // Still assignable even though hidden from workload
    expect(typeof (await create(db, USERS.mgr, { assignees: ['E-1'] }))).toBe('string');
    const em = (await db.query(`select count(*)::int n from public.admin_ifsp_employee_master`)).rows[0].n;
    expect(em).toBe(7);
  });

  it('rolls back without touching tasks', async () => {
    await db.exec(readRollback(WL_DOWN));
    expect((await db.query(`select to_regclass('projects.task_allotment_workload_members') r`)).rows[0].r).toBeNull();
    expect((await db.query(`select count(*)::int n from projects.task_allotments`)).rows[0].n).toBeGreaterThan(0);
  });
});
