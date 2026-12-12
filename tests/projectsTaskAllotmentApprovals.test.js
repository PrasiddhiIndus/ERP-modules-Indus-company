/**
 * Projects → Task Allotment: tab access, L1-only allotment, change approvals, audit trail
 * (migration 20261211200000). Runs the real migrations + rollback in PGlite as different users.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/supabase.js', () => ({ supabase: {} }));
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

import { buildDb, readMigration, readRollback } from '../scripts/security/rlsHarness.mjs';

const MIGRATIONS = [
  '20261209150000_projects_task_allotment.sql',
  '20261210100000_projects_task_allotment_workload_master.sql',
  '20261210110000_task_allotment_workload_search_projects_only.sql',
];
const MIGRATION = '20261211200000_task_allotment_access_approvals_audit.sql';
const ROLLBACK = '20261211200000_task_allotment_access_approvals_audit_down.sql';

const U = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USERS = {
  admin: U(1), // super admin
  l1dept: U(2), // Projects Department L1 (Employee Master mapping)
  l1grant: U(3), // explicit Task Allotment L1 grant
  mgrPlain: U(4), // role manager, not L1
  emp1: U(5), // assignee E-1
  emp2: U(6), // assignee E-2
  dashOnly: U(7), // HR team with projects.dashboard key
  outsider: U(8), // no Projects access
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
  const profile = (id, role, team, code, subs = []) =>
    `insert into public.profiles (id, role, team, allowed_sub_modules, username, email, employee_code)
     values (${lit(id)}, ${lit(role)}, ${lit(team)}, ${lit(JSON.stringify(subs))}::jsonb, ${lit(role + '-' + id.slice(-2))}, ${lit(id.slice(-2) + '@x.test')}, ${lit(code)});`;
  await db.exec(`
    ${profile(USERS.admin, 'super_admin', null, null)}
    ${profile(USERS.l1dept, 'executive', 'Projects', 'E-L1')}
    ${profile(USERS.l1grant, 'executive', 'Projects', 'E-L2')}
    ${profile(USERS.mgrPlain, 'manager', 'Projects', 'E-MGR')}
    ${profile(USERS.emp1, 'executive', 'Projects', 'E-1')}
    ${profile(USERS.emp2, 'executive', 'Projects', 'E-2')}
    ${profile(USERS.dashOnly, 'executive', 'HR', 'E-HR', ['projects.dashboard'])}
    ${profile(USERS.outsider, 'executive', 'HR', 'E-OUT')}
    insert into public.admin_ifsp_employee_master (employee_code, full_name, department, designation, status, l1_manager_code) values
      ('E-L1', 'Lead One', 'Projects', 'Lead Engineer', 'Active', null),
      ('E-L2', 'Lead Two', 'Projects', 'Lead Engineer', 'Active', null),
      ('E-MGR', 'Mona Manager', 'Projects', 'Manager', 'Active', null),
      ('E-1', 'Ravi Patel', 'Projects', 'Design Engineer', 'Active', 'E-L1'),
      ('E-2', 'Neha Shah', 'Projects', 'Estimation Engineer', 'Active', 'E-L1'),
      ('E-3', 'Arun Rao', 'Projects', 'Engineer', 'Active', 'E-L1'),
      ('E-HR', 'Hari HR', 'HR', 'Executive', 'Active', null);
  `);
  for (const m of MIGRATIONS) await db.exec(readMigration(m));
  if (withMigration) {
    await db.exec(readMigration(MIGRATION));
    // Explicit L1 grant (written as the owner, as the admin RPC is tested separately).
    await db.exec(`insert into projects.task_allotment_user_grants (user_id, grant_key, granted_by_name)
                   values (${lit(USERS.l1grant)}, 'l1', 'Test')`);
  }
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

async function create(db, uid, over) {
  const r = await as(db, uid, `select projects.create_task_allotment(${payload(over)}) as id`);
  return r.ok ? r.rows[0].id : r;
}
const task = async (db, id) => (await db.query(`select * from projects.task_allotments where id = ${lit(id)}`)).rows[0];
const ctx = async (db, uid) => (await as(db, uid, 'select projects.task_allotment_context() as c')).rows[0].c;
const audit = async (db, id) =>
  (await db.query(`select * from projects.task_allotment_audit where task_id = ${lit(id)} order by id`)).rows;
const setStatus = (db, uid, id, s) => as(db, uid, `select projects.set_task_allotment_status(${lit(id)}, ${lit(s)}, null) as a`);
const reqStatus = (db, uid, id, s, reason = 'Client asked for revision') =>
  as(db, uid, `select projects.request_task_allotment_status_change(${lit(id)}, ${lit(s)}, ${lit(reason)}, null) as id`);
const reqDelete = (db, uid, id, reason = 'Duplicate entry') =>
  as(db, uid, `select projects.request_task_allotment_deletion(${lit(id)}, ${lit(reason)}, null) as id`);
const decide = (db, uid, rid, ok, note = null) =>
  as(db, uid, `select projects.decide_task_allotment_request(${lit(rid)}, ${ok}, ${lit(note)}) as a`);

async function completedTask(db) {
  const id = await create(db, USERS.l1dept, { assignees: ['E-1'] });
  expect((await setStatus(db, USERS.emp1, id, 'Work in Progress')).ok).toBe(true);
  expect((await setStatus(db, USERS.emp1, id, 'Completed')).rows[0].a).toBe('pending');
  return id;
}

describe('Task Allotment L1 access and allotment', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('reports L1 status and tabs in the context', async () => {
    expect(await ctx(db, USERS.admin)).toMatchObject({ is_l1: true, is_admin: true, can_manage_access: true });
    expect(await ctx(db, USERS.l1dept)).toMatchObject({ is_l1: true, is_manager: true, can_manage_access: false });
    expect(await ctx(db, USERS.l1grant)).toMatchObject({ is_l1: true });
    expect(await ctx(db, USERS.mgrPlain)).toMatchObject({ is_l1: false, is_manager: false });
    const e = await ctx(db, USERS.emp1);
    expect(e).toMatchObject({ can_access: true, is_l1: false, tabs: { dashboard: true, register: true, employees: true } });
    expect((await ctx(db, USERS.outsider)).can_access).toBe(false);
  });

  it('lets only L1-authorised users create, edit and reassign tasks', async () => {
    for (const uid of [USERS.mgrPlain, USERS.emp1, USERS.dashOnly]) {
      const r = await create(db, uid);
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/Only L1-authorised/);
    }
    for (const uid of [USERS.l1dept, USERS.l1grant, USERS.admin]) {
      expect(typeof (await create(db, uid))).toBe('string');
    }
    const id = await create(db, USERS.l1dept);
    for (const uid of [USERS.mgrPlain, USERS.emp1]) {
      const r = await as(db, uid, `select projects.update_task_allotment(${lit(id)}, ${payload({ priority: 'Low' })}, null)`);
      expect(r.error).toMatch(/Only L1-authorised/);
    }
    expect((await as(db, USERS.l1grant, `select projects.update_task_allotment(${lit(id)}, ${payload({ priority: 'Low' })}, null)`)).ok).toBe(true);
  });

  it('keeps non-L1 users view-only, apart from assignees working their own task', async () => {
    const id = await create(db, USERS.l1dept, { assignees: ['E-1'] });
    expect((await as(db, USERS.dashOnly, `select count(*)::int n from projects.task_allotments where id = ${lit(id)}`)).rows[0].n).toBe(1);
    expect((await as(db, USERS.dashOnly, `select projects.comment_task_allotment(${lit(id)}, 'x')`)).ok).toBe(false);
    expect((await setStatus(db, USERS.emp2, id, 'Work in Progress')).error).toMatch(/Only the assigned employees or an L1/);
    expect((await setStatus(db, USERS.mgrPlain, id, 'Work in Progress')).ok).toBe(false);
    expect((await setStatus(db, USERS.emp1, id, 'Work in Progress')).ok).toBe(true);
    expect((await reqDelete(db, USERS.emp1, id)).error).toMatch(/Only L1-authorised/);
  });
});

describe('Task Allotment assignees come only from the Workload Master', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
    // Workload Master: everyone except E-3 (removed) — E-3 is an active Projects employee.
    await db.exec(`delete from projects.task_allotment_workload_members where employee_code = 'E-3'`);
  });

  it('lists only Workload Master members as assignable', async () => {
    const codes = (await as(db, USERS.l1dept, 'select employee_code from projects.task_allotment_employees()')).rows.map((r) => r.employee_code);
    expect(codes).toEqual(expect.arrayContaining(['E-1', 'E-2']));
    expect(codes).not.toContain('E-3');
    expect(codes).not.toContain('E-HR');
    expect((await as(db, USERS.outsider, 'select * from projects.task_allotment_employees()')).rows).toHaveLength(0);
  });

  it('rejects people outside the Workload Master, by name and without codes', async () => {
    const r = await create(db, USERS.l1dept, { assignees: ['E-3'] });
    expect(r.error).toMatch(/Arun Rao is not an active member of the Employee Workload Master/);
    expect(r.error).not.toMatch(/E-3/);
    expect((await create(db, USERS.l1dept, { assignees: ['E-HR'] })).ok).toBe(false);
  });

  it('keeps existing assignees on edit even after they leave the Workload Master', async () => {
    const id = await create(db, USERS.l1dept, { assignees: ['E-1', 'E-2'] });
    await db.exec(`delete from projects.task_allotment_workload_members where employee_code = 'E-2'`);
    const keep = await as(db, USERS.l1dept, `select projects.update_task_allotment(${lit(id)}, ${payload({ assignees: ['E-1', 'E-2'], priority: 'Low' })}, null)`);
    expect(keep.ok).toBe(true);
    const re = await as(db, USERS.l1dept, `select projects.update_task_allotment(${lit(id)}, ${payload({ assignees: ['E-1', 'E-3'] })}, null)`);
    expect(re.error).toMatch(/Workload Master/);
    const names = (await db.query(`select employee_name from projects.task_allotment_assignees where task_id = ${lit(id)} order by 1`)).rows;
    expect(names.map((x) => x.employee_name)).toEqual(['Neha Shah', 'Ravi Patel']);
  });
});

describe('Task Allotment tab permissions', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('lets only Admin / Super Admin manage tab access', async () => {
    expect((await as(db, USERS.l1dept, `select projects.task_allotment_set_tab_mode('register', 'selected')`)).error).toMatch(/Only an Admin/);
    expect((await as(db, USERS.emp1, `select projects.task_allotment_access_overview()`)).ok).toBe(false);
    expect((await as(db, USERS.emp1, `select * from projects.task_allotment_search_users('ravi')`)).ok).toBe(false);
    expect((await as(db, USERS.l1dept, `select projects.task_allotment_grant_access('["${USERS.emp1}"]', 'tab:register')`)).ok).toBe(false);
    expect((await as(db, USERS.emp1, `insert into projects.task_allotment_user_grants (user_id, grant_key) values ('${USERS.emp1}', 'l1')`)).ok).toBe(false);
    expect((await as(db, USERS.emp1, `update projects.task_allotment_tab_policy set mode = 'all'`)).ok).toBe(false);
  });

  it('restricts the Task Register tab to granted users, in the database', async () => {
    const id = await create(db, USERS.l1dept, { assignees: ['E-1'] });
    expect((await as(db, USERS.admin, `select projects.task_allotment_set_tab_mode('register', 'selected')`)).ok).toBe(true);

    expect((await ctx(db, USERS.emp1)).tabs).toEqual({ dashboard: true, register: false, employees: true });
    expect((await setStatus(db, USERS.emp1, id, 'Work in Progress')).ok).toBe(false);
    expect((await create(db, USERS.l1dept)).ok).toBe(false); // L1 also needs the tab
    expect((await ctx(db, USERS.admin)).tabs.register).toBe(true); // Super Admin preserved
    expect(typeof (await create(db, USERS.admin))).toBe('string');

    const g = await as(db, USERS.admin, `select projects.task_allotment_grant_access('["${USERS.emp1}","${USERS.l1dept}"]', 'tab:register') as n`);
    expect(g.rows[0].n).toBe(2);
    expect((await ctx(db, USERS.emp1)).tabs.register).toBe(true);
    expect((await setStatus(db, USERS.emp1, id, 'Work in Progress')).ok).toBe(true);
    expect(typeof (await create(db, USERS.l1dept))).toBe('string');

    expect((await as(db, USERS.admin, `select projects.task_allotment_revoke_access('${USERS.emp1}', 'tab:register') as ok`)).rows[0].ok).toBe(true);
    expect((await ctx(db, USERS.emp1)).tabs.register).toBe(false);
  });

  it('removes all access when no tab is visible, and refuses grants to users without Project Dashboard access', async () => {
    for (const tab of ['dashboard', 'employees']) {
      expect((await as(db, USERS.admin, `select projects.task_allotment_set_tab_mode('${tab}', 'selected')`)).ok).toBe(true);
    }
    expect((await ctx(db, USERS.emp2)).can_access).toBe(false);
    expect((await as(db, USERS.emp2, 'select count(*)::int n from projects.task_allotments')).rows[0].n).toBe(0);
    expect((await as(db, USERS.emp2, 'select count(*)::int n from projects.task_allotment_audit')).rows[0].n).toBe(0);
    expect((await as(db, USERS.admin, 'select count(*)::int n from projects.task_allotments')).rows[0].n).toBeGreaterThan(0);

    expect((await as(db, USERS.admin, `select projects.task_allotment_grant_access('["${USERS.emp2}"]', 'tab:employees')`)).ok).toBe(true);
    const c = await ctx(db, USERS.emp2);
    expect(c).toMatchObject({ can_access: true, tabs: { dashboard: false, register: false, employees: true } });

    const bad = await as(db, USERS.admin, `select projects.task_allotment_grant_access('["${USERS.outsider}"]', 'tab:dashboard')`);
    expect(bad.error).toMatch(/no Project Dashboard access/);

    const found = (await as(db, USERS.admin, `select * from projects.task_allotment_search_users('executive')`)).rows;
    expect(found.find((u) => u.user_id === USERS.outsider)?.has_base_access).toBe(false);

    const ov = (await as(db, USERS.admin, 'select projects.task_allotment_access_overview() as o')).rows[0].o;
    expect(ov.policies.find((p) => p.tab === 'register').mode).toBe('selected');
    expect(ov.grants.some((g2) => g2.grant_key === 'tab:employees' && g2.user_id === USERS.emp2)).toBe(true);
    expect(ov.recent.map((r) => r.action)).toEqual(expect.arrayContaining(['access_granted', 'access_revoked', 'tab_mode_changed']));
  });
});

describe('Task Allotment completed-task status changes need L1 approval', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('blocks direct status changes once Completed and keeps pending changes ineffective', async () => {
    const id = await completedTask(db);
    expect((await setStatus(db, USERS.emp1, id, 'Work in Progress')).error).toMatch(/needs L1 approval/);
    expect((await setStatus(db, USERS.l1dept, id, 'Not Started')).error).toMatch(/needs L1 approval/);
    expect((await reqStatus(db, USERS.emp1, id, 'Completed')).error).toMatch(/Not Started or Work in Progress/);
    expect((await reqStatus(db, USERS.emp1, id, 'Work in Progress', '  ')).error).toMatch(/reason/);
    expect((await reqStatus(db, USERS.emp2, id, 'Work in Progress')).ok).toBe(false);

    const r = await reqStatus(db, USERS.emp1, id, 'Work in Progress');
    expect(r.ok).toBe(true);
    const rid = r.rows[0].id;
    expect(await task(db, id)).toMatchObject({ status: 'Completed', approval_status: 'pending' });

    // Nothing can bypass the pending request
    expect((await reqStatus(db, USERS.emp1, id, 'Not Started')).error).toMatch(/already has a change request/);
    expect((await reqDelete(db, USERS.l1dept, id)).error).toMatch(/already has a change request/);
    expect((await as(db, USERS.l1dept, `select projects.decide_task_allotment_completion(${lit(id)}, true, null)`)).error).toMatch(/change request waiting/);
    expect((await as(db, USERS.l1dept, `select projects.update_task_allotment(${lit(id)}, ${payload()}, null)`)).error).toMatch(/change request waiting/);
    await expect(
      db.query(`insert into projects.task_allotment_change_requests (task_id, kind, from_status, to_status, reason) values (${lit(id)}, 'status_change', 'Completed', 'Not Started', 'x')`)
    ).rejects.toThrow(/duplicate key|unique/);

    // Requester, assignee and non-L1 cannot approve
    expect((await decide(db, USERS.emp1, rid, true)).error).toMatch(/Only an L1-authorised user other than the requester/);
    expect((await decide(db, USERS.mgrPlain, rid, true)).ok).toBe(false);
    expect((await decide(db, USERS.l1dept, rid, false)).error).toMatch(/reason/);

    const ackBefore = (await db.query(`select acknowledged_at from projects.task_allotment_assignees where task_id = ${lit(id)}`)).rows[0].acknowledged_at;
    expect((await decide(db, USERS.l1dept, rid, true, 'OK to rework')).rows[0].a).toBe('approved');
    expect(await task(db, id)).toMatchObject({ status: 'Work in Progress', approval_status: 'none', closure_date: null });
    const asg = (await db.query(`select employee_code, acknowledged_at from projects.task_allotment_assignees where task_id = ${lit(id)}`)).rows;
    expect(asg).toEqual([{ employee_code: 'E-1', acknowledged_at: ackBefore }]);
    expect((await decide(db, USERS.l1grant, rid, true)).error).toMatch(/already approved/);
  });

  it('keeps the task Completed when the request is rejected, and lets the requester withdraw', async () => {
    const id = await completedTask(db);
    const rid = (await reqStatus(db, USERS.emp1, id, 'Not Started')).rows[0].id;
    expect((await decide(db, USERS.l1grant, rid, false, 'Not needed')).rows[0].a).toBe('rejected');
    expect(await task(db, id)).toMatchObject({ status: 'Completed', approval_status: 'pending' });

    const rid2 = (await reqStatus(db, USERS.emp1, id, 'Work in Progress')).rows[0].id;
    expect((await as(db, USERS.emp2, `select projects.cancel_task_allotment_request(${lit(rid2)})`)).error).toMatch(/Only the requester/);
    expect((await as(db, USERS.emp1, `select projects.cancel_task_allotment_request(${lit(rid2)})`)).ok).toBe(true);
    const reqs = (await db.query(`select status from projects.task_allotment_change_requests where task_id = ${lit(id)} order by requested_at`)).rows;
    expect(reqs.map((x) => x.status)).toEqual(['rejected', 'cancelled']);
    // Decided requests are frozen, even for the owner
    await expect(db.query(`update projects.task_allotment_change_requests set status = 'approved' where id = ${lit(rid)}`)).rejects.toThrow(/already decided/);
    await expect(db.query(`delete from projects.task_allotment_change_requests where id = ${lit(rid)}`)).rejects.toThrow(/cannot be deleted/);
  });

  it('still applies to an approved completion, and lets an Admin approve their own request', async () => {
    const id = await completedTask(db);
    expect((await as(db, USERS.l1dept, `select projects.decide_task_allotment_completion(${lit(id)}, true, null) as a`)).rows[0].a).toBe('approved');
    const rid = (await reqStatus(db, USERS.admin, id, 'Work in Progress')).rows[0].id;
    expect((await decide(db, USERS.admin, rid, true)).rows[0].a).toBe('approved');
    expect((await task(db, id)).status).toBe('Work in Progress');
  });

  it('marks a request superseded if the task moved on before approval', async () => {
    const id = await completedTask(db);
    const rid = (await reqStatus(db, USERS.emp1, id, 'Work in Progress')).rows[0].id;
    // Simulate an out-of-band change by the owner (bypassing RPCs)
    await db.exec(`update projects.task_allotments set status = 'Work in Progress', closure_date = null, approval_status = 'none' where id = ${lit(id)}`);
    expect((await decide(db, USERS.l1dept, rid, true)).rows[0].a).toBe('superseded');
  });
});

describe('Task Allotment deletion needs L1 approval', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('never deletes before approval and keeps the task on rejection', async () => {
    const id = await create(db, USERS.l1dept, { assignees: ['E-1', 'E-2'] });
    expect((await as(db, USERS.l1dept, `select projects.delete_task_allotment(${lit(id)}, 'x')`)).error).toMatch(/needs L1 approval/);
    await expect(db.query(`delete from projects.task_allotments where id = ${lit(id)}`)).rejects.toThrow(/cannot be deleted directly/);
    expect((await as(db, USERS.admin, `delete from projects.task_allotments where id = ${lit(id)}`)).ok).toBe(false);

    expect((await reqDelete(db, USERS.l1dept, id, ' ')).error).toMatch(/reason/);
    const rid = (await reqDelete(db, USERS.l1dept, id)).rows[0].id;
    expect((await task(db, id)).deleted_at).toBeNull();
    expect((await decide(db, USERS.l1dept, rid, true)).ok).toBe(false); // own request
    expect((await decide(db, USERS.l1grant, rid, false, 'Still needed')).rows[0].a).toBe('rejected');
    const kept = await task(db, id);
    expect(kept.deleted_at).toBeNull();
    expect((await db.query(`select count(*)::int n from projects.task_allotment_assignees where task_id = ${lit(id)}`)).rows[0].n).toBe(2);
  });

  it('archives the task on approval and keeps the request history', async () => {
    const id = await create(db, USERS.l1dept, { assignees: ['E-1'] });
    const r1 = (await reqDelete(db, USERS.l1dept, id, 'Wrong client')).rows[0].id;
    expect((await decide(db, USERS.l1grant, r1, false, 'Fix client instead')).ok).toBe(true);
    const r2 = (await reqDelete(db, USERS.l1dept, id, 'Duplicate of TAL/0001')).rows[0].id;
    expect((await decide(db, USERS.l1grant, r2, true)).rows[0].a).toBe('approved');

    const t = await task(db, id);
    expect(t.deleted_at).not.toBeNull();
    expect(t.deleted_by_name).toBe('Lead Two');
    const reqs = (await as(db, USERS.emp1, `select status, reason, requested_by_name, decided_by_name from projects.task_allotment_change_requests where task_id = ${lit(id)} order by requested_at`)).rows;
    expect(reqs).toEqual([
      { status: 'rejected', reason: 'Wrong client', requested_by_name: 'Lead One', decided_by_name: 'Lead Two' },
      { status: 'approved', reason: 'Duplicate of TAL/0001', requested_by_name: 'Lead One', decided_by_name: 'Lead Two' },
    ]);
    // Archived tasks are frozen
    expect((await as(db, USERS.l1dept, `select projects.update_task_allotment(${lit(id)}, ${payload()}, null)`)).error).toMatch(/no longer exists/);
    expect((await setStatus(db, USERS.emp1, id, 'Work in Progress')).error).toMatch(/no longer exists/);
    expect((await as(db, USERS.emp1, `select projects.comment_task_allotment(${lit(id)}, 'x')`)).ok).toBe(false);
    expect((await reqDelete(db, USERS.l1dept, id)).error).toMatch(/no longer exists/);
  });
});

describe('Task Allotment audit trail', () => {
  let db;
  beforeAll(async () => {
    db = await setup();
  });

  it('records creator, field changes with old/new values, assignees, and request decisions', async () => {
    const id = await create(db, USERS.l1dept, { assignees: ['E-1'] });
    await as(db, USERS.l1grant, `select projects.update_task_allotment(${lit(id)}, ${payload({ priority: 'Low', assignees: ['E-1', 'E-2'] })}, null)`);
    await setStatus(db, USERS.emp1, id, 'Completed');
    const rid = (await reqStatus(db, USERS.emp1, id, 'Work in Progress', 'Missed a drawing')).rows[0].id;
    await decide(db, USERS.l1dept, rid, true, 'Go ahead');

    const rows = await audit(db, id);
    const find = (pred) => rows.find(pred);
    expect(find((r) => r.action === 'created')).toMatchObject({ actor_id: USERS.l1dept, actor_name: 'Lead One' });
    expect(find((r) => r.field === 'priority')).toMatchObject({ action: 'updated', old_value: 'High', new_value: 'Low', actor_name: 'Lead Two' });
    expect(find((r) => r.action === 'assignee_added' && r.new_value === 'Neha Shah')).toMatchObject({ actor_name: 'Lead Two' });
    expect(find((r) => r.action === 'request_submitted')).toMatchObject({
      field: 'status', old_value: 'Completed', new_value: 'Work in Progress', request_id: rid, note: 'Missed a drawing', actor_name: 'Ravi Patel',
    });
    expect(find((r) => r.action === 'request_approved')).toMatchObject({ request_id: rid, note: 'Go ahead', actor_name: 'Lead One' });
    const applied = rows.filter((r) => r.field === 'status' && r.action === 'updated');
    expect(applied.at(-1)).toMatchObject({ old_value: 'Completed', new_value: 'Work in Progress', request_id: rid, actor_name: 'Lead One' });
    rows.forEach((r) => expect(r.created_at).toBeInstanceOf(Date));
  });

  it('is readable with access but cannot be written, changed or deleted by anyone', async () => {
    const id = await create(db, USERS.l1dept);
    expect((await as(db, USERS.emp2, `select count(*)::int n from projects.task_allotment_audit where task_id = ${lit(id)}`)).rows[0].n).toBeGreaterThan(0);
    expect((await as(db, USERS.outsider, `select count(*)::int n from projects.task_allotment_audit`)).rows[0].n).toBe(0);
    expect((await as(db, USERS.admin, `insert into projects.task_allotment_audit (task_id, action) values (${lit(id)}, 'created')`)).ok).toBe(false);
    expect((await as(db, USERS.admin, `update projects.task_allotment_audit set actor_name = 'x'`)).ok).toBe(false);
    expect((await as(db, USERS.admin, `delete from projects.task_allotment_audit`)).ok).toBe(false);
    await expect(db.query(`update projects.task_allotment_audit set actor_name = 'x'`)).rejects.toThrow(/cannot be changed/);
    await expect(db.query(`delete from projects.task_allotment_audit`)).rejects.toThrow(/cannot be changed/);
    await expect(db.query(`truncate projects.task_allotment_audit`)).rejects.toThrow(/cannot be changed/);
    // Access-change entries are Admin-only
    expect((await as(db, USERS.emp1, `select count(*)::int n from projects.task_allotment_audit where task_id is null`)).rows[0].n).toBe(0);
  });

  it('rejects a stale edit (optimistic concurrency) without writing audit rows', async () => {
    const id = await create(db, USERS.l1dept);
    const before = (await audit(db, id)).length;
    const r = await as(db, USERS.l1dept, `select projects.update_task_allotment(${lit(id)}, ${payload({ priority: 'Low' })}, '2000-01-01T00:00:00Z')`);
    expect(r.error).toMatch(/changed by someone else/);
    expect((await audit(db, id)).length).toBe(before);
  });
});

describe('Task Allotment approvals migration rollback', () => {
  it('restores the previous functions and drops the new objects', async () => {
    const db = await setup();
    const id = await create(db, USERS.l1dept);
    await db.exec(readRollback(ROLLBACK));
    for (const t of ['task_allotment_audit', 'task_allotment_change_requests', 'task_allotment_user_grants', 'task_allotment_tab_policy']) {
      expect((await db.query(`select to_regclass('projects.${t}') r`)).rows[0].r).toBeNull();
    }
    // Previous rule is back: role manager can allot again, direct delete works.
    expect((await ctx(db, USERS.mgrPlain)).is_manager).toBe(true);
    expect((await as(db, USERS.mgrPlain, `select projects.delete_task_allotment(${lit(id)}, 'rollback test')`)).ok).toBe(true);
    const left = await db.query(`select count(*)::int n from pg_proc where proname in ('task_allotment_is_l1', 'decide_task_allotment_request', 'task_allotment_base_access_for')`);
    expect(left.rows[0].n).toBe(0);
  });
});
