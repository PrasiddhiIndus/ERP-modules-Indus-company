/**
 * Commercial PO/WO approval emails + Finance list, on real Postgres (PGlite):
 * migration 20261214210000 (single email thread per PO/WO, service-only mail event) and its rollback,
 * recipient exclusions (Super Admin only when assigned), and the Finance list fields used by
 * Finance → Master PO At Glance (department-wise listing).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDb, asUser, newPo, U } from './helpers/commercialPoWfDb.js';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const MAIL_SQL = read('supabase/migrations/20261214210000_commercial_po_wo_mail_thread.sql');
const MAIL_DOWN_SQL = read('supabase/rollbacks/20261214210000_commercial_po_wo_mail_thread_down.sql');
const NOTIFY_LOG_SQL = read('supabase/migrations/20261117121000_oc_signoff_notify_log.sql');
const THREAD_SQL = read('supabase/migrations/20261119160000_po_at_glance_dept_mail_thread.sql');
// Production state after the Marketing migration (20261202140000) widened oc_mail_thread.
const MARKETING_THREAD_CHECK = `
  ALTER TABLE public.oc_mail_thread DROP CONSTRAINT IF EXISTS oc_mail_thread_department_check;
  ALTER TABLE public.oc_mail_thread ADD CONSTRAINT oc_mail_thread_department_check
    CHECK (department IN ('iev', 'maintenance', 'rm', 'commercial', 'marketing'));`;

const SUPER_ADMIN = 'c0000000-0000-4000-8000-0000000000aa';

async function mailDb({ migrate = true } = {}) {
  const db = await buildDb();
  await db.exec(NOTIFY_LOG_SQL);
  await db.exec(THREAD_SQL);
  await db.exec(MARKETING_THREAD_CHECK);
  await db.exec(`
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS role text;
    INSERT INTO public.profiles (id, team, username, employee_code, role) VALUES
      ('${SUPER_ADMIN}', 'commercial', 'superadmin', 'E0SA', 'super_admin');
    INSERT INTO public.cm_oc_signoff_assignees (slot, employee_code, employee_name) VALUES
      ('COMMERCIAL_HOD', 'E004', 'HOD Person');`);
  if (migrate) await db.exec(MAIL_SQL);
  return db;
}

const submit = (db, uid, po, r = null) => asUser(db, uid, 'SELECT public.cm_po_wf_submit($1, $2) AS s', [po, r]);
const approve = (db, uid, po, stage, round = 1, r = null) =>
  asUser(db, uid, 'SELECT public.cm_po_wf_approve($1, $2, $3, $4) AS s', [po, stage, round, r]);
const giveBack = (db, uid, po, stage, to, r, round = 1) =>
  asUser(db, uid, 'SELECT public.cm_po_wf_return($1, $2, $3, $4, $5) AS s', [po, stage, round, to, r]);
const financeApprove = (db, po, round = 1) =>
  asUser(db, U.finance, 'SELECT public.cm_po_wf_finance_approve($1, $2, $3, $4, $5, $6) AS s',
    [po, round, 'IFSPL-MANP-OC-26/27-00077', '2026-12-14', 'CC-MUMBAI', 'ok']);
/** As the API server (service_role). */
const mailEvent = async (db, po) => {
  await db.exec('SET ROLE service_role');
  try {
    return (await db.query('SELECT public.cm_po_wf_mail_event($1) AS e', [po])).rows[0].e;
  } finally {
    await db.exec('RESET ROLE');
  }
};

describe('migration 20261214210000 — single email thread per Commercial PO/WO', () => {
  it('applies without touching existing thread / send-log rows of other departments', async () => {
    const db = await mailDb({ migrate: false });
    await db.exec(`
      INSERT INTO public.oc_mail_thread (department, oc_id, mailbox, latest_message_id, subject)
        VALUES ('marketing', gen_random_uuid(), 'm@x', 'msg-1', 'Marketing PO At Glance — A');
      INSERT INTO public.oc_signoff_notify_log (idempotency_key, department, oc_id, event)
        VALUES ('iev:1:stage', 'iev', gen_random_uuid(), 'stage');`);
    const snap = async () => ({
      t: (await db.query('SELECT * FROM public.oc_mail_thread ORDER BY oc_id')).rows,
      l: (await db.query('SELECT * FROM public.oc_signoff_notify_log ORDER BY id')).rows,
    });
    const before = await snap();
    await db.exec(MAIL_SQL);
    expect(await snap()).toEqual(before);
  });

  it('accepts the PO/WO thread and its events, and still accepts every existing value', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await db.exec(`INSERT INTO public.oc_mail_thread (department, oc_id, mailbox, latest_message_id, subject)
      VALUES ('commercial_po_wo', '${po}', 'm@x', 'msg-1', 'Commercial PO/WO Approval — New Client · PO-NEW-1')`);
    for (const ev of ['submitted', 'resubmitted', 'approved', 'returned', 'completed', 'stage', 'created', 'oc_number', 'revision']) {
      await db.query(`INSERT INTO public.oc_signoff_notify_log (idempotency_key, department, oc_id, event)
        VALUES ($1, 'commercial_po_wo', $2, $3)`, [`k:${ev}`, po, ev]);
    }
    for (const dept of ['iev', 'maintenance', 'rm', 'commercial', 'marketing']) {
      await db.query(`INSERT INTO public.oc_mail_thread (department, oc_id, mailbox, latest_message_id, subject)
        VALUES ($1, gen_random_uuid(), 'm@x', 'm', 's')`, [dept]);
    }
    await expect(db.query(`INSERT INTO public.oc_mail_thread (department, oc_id, mailbox, latest_message_id, subject)
      VALUES ('hr', gen_random_uuid(), 'm@x', 'm', 's')`)).rejects.toThrow(/check/i);
    // One thread row per PO/WO: a second row for the same PO/WO is rejected (stage updates reuse it).
    await expect(db.exec(`INSERT INTO public.oc_mail_thread (department, oc_id, mailbox, latest_message_id, subject)
      VALUES ('commercial_po_wo', '${po}', 'm@x', 'msg-2', 'another')`)).rejects.toThrow(/duplicate|unique/i);
    // The same event key is recorded once (no duplicate emails).
    await expect(db.query(`INSERT INTO public.oc_signoff_notify_log (idempotency_key, department, oc_id, event)
      VALUES ('k:approved', 'commercial_po_wo', $1, 'approved')`, [po])).rejects.toThrow(/duplicate|unique/i);
  });

  it('app users cannot call the mail event function (API server only)', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await submit(db, U.creator, po);
    await expect(asUser(db, U.creator, 'SELECT public.cm_po_wf_mail_event($1)', [po])).rejects.toThrow(/permission denied/i);
  });

  it('the mail event follows the lifecycle: submit → Manager → HOD → Finance, with the acting user', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    expect(await mailEvent(db, po)).toBeNull(); // not in the workflow: nothing to email

    await submit(db, U.creator, po);
    let e = await mailEvent(db, po);
    expect(e.event).toMatchObject({ action: 'submitted', stage: 'CREATOR', actor_id: U.creator, round: 1 });
    expect(e.po).toMatchObject({ id: po, po_wo_number: 'PO-NEW-1', legal_name: 'New Client' });
    const submittedId = e.event.id;

    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER');
    e = await mailEvent(db, po);
    expect(e.event).toMatchObject({ action: 'approved', stage: 'COMMERCIAL_MANAGER', actor_id: U.manager });
    expect(e.event.id).toBeGreaterThan(submittedId); // a new idempotency key per action

    await approve(db, U.hod, po, 'COMMERCIAL_HOD');
    e = await mailEvent(db, po);
    expect(e.event).toMatchObject({ action: 'approved', stage: 'COMMERCIAL_HOD', actor_id: U.hod });

    await financeApprove(db, po);
    e = await mailEvent(db, po);
    // 'finance_details' (same transaction) is not emailed separately; 'completed' carries the OC details.
    expect(e.event).toMatchObject({ action: 'completed', stage: 'FINANCE', actor_id: U.finance });
    expect(e.po.oc_number).toBe('IFSPL-MANP-OC-26/27-00077');
    expect(e.workflow).toMatchObject({ status: 'approved', oc_date: '2026-12-14', cost_center_tally: 'CC-MUMBAI' });
  });

  it('returns and resubmissions are events of the same PO/WO (same thread)', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER');
    await giveBack(db, U.hod, po, 'COMMERCIAL_HOD', 'CREATOR', 'Fix the rate');
    let e = await mailEvent(db, po);
    expect(e.event).toMatchObject({ action: 'returned', stage: 'COMMERCIAL_HOD', return_to: 'CREATOR', remarks: 'Fix the rate', actor_id: U.hod });
    expect(e.po.id).toBe(po);
    await submit(db, U.creator, po, 'Rate fixed');
    e = await mailEvent(db, po);
    expect(e.event).toMatchObject({ action: 'resubmitted', round: 2, actor_id: U.creator });
  });

  it('participants are the creator and the assigned approvers only — never an unassigned Super Admin', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await submit(db, U.creator, po);
    const e = await mailEvent(db, po);
    expect(e.participants.creator_user_id).toBe(U.creator);
    expect(e.participants.assignees.map((a) => a.slot)).toEqual(['COMMERCIAL_HOD', 'COMMERCIAL_MANAGER', 'FINANCE']);
    expect(e.participants.assignees.map((a) => a.employee_code)).not.toContain('E0SA');
    // Older Commercial PO At Glance boxes in the same table are not PO/WO participants.
    expect(e.participants.assignees.map((a) => a.slot)).not.toContain('BILLING_IR_SALARY');
  });

  it('in-app notifications: an unassigned Super Admin receives none for the whole lifecycle', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER');
    await giveBack(db, U.hod, po, 'COMMERCIAL_HOD', 'CREATOR', 'Fix');
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 2);
    await approve(db, U.hod, po, 'COMMERCIAL_HOD', 2);
    await financeApprove(db, po, 2);
    const n = await db.query(`SELECT count(*)::int AS n FROM public.cm_po_wf_notifications WHERE user_id = $1`, [SUPER_ADMIN]);
    expect(n.rows[0].n).toBe(0);
    // The creator and assigned approvers did get theirs.
    const users = (await db.query('SELECT DISTINCT user_id FROM public.cm_po_wf_notifications')).rows.map((r) => r.user_id);
    expect(users).toEqual(expect.arrayContaining([U.creator, U.manager, U.hod, U.finance]));
  });

  it('a Super Admin assigned as Commercial HOD is a participant and is notified', async () => {
    const db = await mailDb();
    await db.exec(`UPDATE public.cm_oc_signoff_assignees SET employee_code = 'E0SA', employee_name = 'Super Admin'
                    WHERE slot = 'COMMERCIAL_HOD'`);
    const po = await newPo(db);
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER');
    const e = await mailEvent(db, po);
    expect(e.participants.assignees.find((a) => a.slot === 'COMMERCIAL_HOD').employee_code).toBe('E0SA');
    const n = await db.query(`SELECT kind FROM public.cm_po_wf_notifications WHERE user_id = $1`, [SUPER_ADMIN]);
    expect(n.rows.map((r) => r.kind)).toEqual(['action_required']);
  });

  it('rollback removes only the PO/WO thread rows and the new function', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await db.exec(`
      INSERT INTO public.oc_mail_thread (department, oc_id, mailbox, latest_message_id, subject) VALUES
        ('commercial_po_wo', '${po}', 'm@x', 'msg-1', 's'), ('marketing', gen_random_uuid(), 'm@x', 'm', 's');
      INSERT INTO public.oc_signoff_notify_log (idempotency_key, department, oc_id, event) VALUES
        ('a', 'commercial_po_wo', '${po}', 'approved'), ('b', 'rm', gen_random_uuid(), 'stage');`);
    await db.exec(MAIL_DOWN_SQL);
    expect((await db.query('SELECT department FROM public.oc_mail_thread')).rows).toEqual([{ department: 'marketing' }]);
    expect((await db.query('SELECT department FROM public.oc_signoff_notify_log')).rows).toEqual([{ department: 'rm' }]);
    expect((await db.query(`SELECT to_regprocedure('public.cm_po_wf_mail_event(uuid)') AS f`)).rows[0].f).toBeNull();
    await db.exec(MAIL_SQL); // re-applies cleanly
  });
});

describe('Finance list rows for the department-wise Master PO At Glance', () => {
  it('returns PO date and the stages signed in the current round', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await db.query(`UPDATE billing.po_wo SET po_date = '2026-12-01' WHERE id = $1`, [po]);
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER');
    await approve(db, U.hod, po, 'COMMERCIAL_HOD');
    let rows = await asUser(db, U.finance, 'SELECT * FROM public.cm_po_wf_finance_list()');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ po_id: po, status: 'pending', current_stage: 'FINANCE', oc_no: null });
    expect(rows[0].signed_slots).toEqual(['COMMERCIAL_HOD', 'COMMERCIAL_MANAGER', 'CREATOR']);
    expect(rows[0].po_date).toBeTruthy();
    await financeApprove(db, po);
    rows = await asUser(db, U.finance, 'SELECT * FROM public.cm_po_wf_finance_list()');
    expect(rows[0].signed_slots).toEqual(['COMMERCIAL_HOD', 'COMMERCIAL_MANAGER', 'CREATOR', 'FINANCE']);
    expect(rows[0]).toMatchObject({ status: 'approved', oc_no: 'IFSPL-MANP-OC-26/27-00077', cost_center_tally: 'CC-MUMBAI' });
  });

  it('only signatures of the current round count after a return and resubmission', async () => {
    const db = await mailDb();
    const po = await newPo(db);
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER');
    await approve(db, U.hod, po, 'COMMERCIAL_HOD');
    await giveBack(db, U.finance, po, 'FINANCE', 'CREATOR', 'Wrong site');
    expect(await asUser(db, U.finance, 'SELECT * FROM public.cm_po_wf_finance_list()')).toHaveLength(0);
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 2);
    await approve(db, U.hod, po, 'COMMERCIAL_HOD', 2);
    const rows = await asUser(db, U.finance, 'SELECT * FROM public.cm_po_wf_finance_list()');
    expect(rows).toHaveLength(1); // one row per PO/WO, no duplicate for the earlier round
    expect(rows[0]).toMatchObject({ round: 2, signed_slots: ['COMMERCIAL_HOD', 'COMMERCIAL_MANAGER', 'CREATOR'] });
  });
});
