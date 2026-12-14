/**
 * Commercial → PO/WO Management approval workflow, executed on real Postgres (PGlite):
 * migration 20261214200000 + its rollback, sequential signatures, rejection / resubmission,
 * notifications, Sign-off Assignment routing and existing-PO regression cases.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildDb, asUser, newPo, U, PO, MIGRATION_SQL, ROLLBACK_SQL } from './helpers/commercialPoWfDb.js';

// Each test boots its own PGlite database; allow for slow starts when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const state = async (db, uid, po) => (await asUser(db, uid, 'SELECT public.cm_po_wf_state($1) AS s', [po]))[0].s;
const submit = (db, uid, po, remarks = null) => asUser(db, uid, 'SELECT public.cm_po_wf_submit($1, $2) AS s', [po, remarks]);
const approve = (db, uid, po, stage, round, remarks = null) =>
  asUser(db, uid, 'SELECT public.cm_po_wf_approve($1, $2, $3, $4) AS s', [po, stage, round, remarks]);
const giveBack = (db, uid, po, stage, round, to, remarks) =>
  asUser(db, uid, 'SELECT public.cm_po_wf_return($1, $2, $3, $4, $5) AS s', [po, stage, round, to, remarks]);
const financeApprove = (db, uid, po, round, oc, date, cc, remarks = null) =>
  asUser(db, uid, 'SELECT public.cm_po_wf_finance_approve($1, $2, $3, $4, $5, $6) AS s', [po, round, oc, date, cc, remarks]);
const notes = (db, uid) => asUser(db, uid, 'SELECT * FROM public.cm_po_wf_my_notifications(50)');
const poRow = async (db, id) => (await db.query('SELECT * FROM billing.po_wo WHERE id = $1', [id])).rows[0];

async function assignHod(db) {
  await db.exec(`INSERT INTO public.cm_oc_signoff_assignees (slot, employee_code, employee_name) VALUES ('COMMERCIAL_HOD', 'E004', 'HOD Person')`);
}

async function toFinance(db, po) {
  await submit(db, U.creator, po);
  await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1);
  await approve(db, U.hod, po, 'COMMERCIAL_HOD', 1);
}

describe('migration safety', () => {
  it('applies without changing any existing PO/WO, PO At Glance record or assignment', async () => {
    const db = await buildDb({ migrate: false });
    const snap = async () => ({
      po: (await db.query('SELECT * FROM billing.po_wo ORDER BY id')).rows,
      oc: (await db.query('SELECT * FROM public.cm_oc_master ORDER BY id')).rows,
      asg: (await db.query('SELECT * FROM public.cm_oc_signoff_assignees ORDER BY slot')).rows,
    });
    const before = await snap();
    await db.exec(MIGRATION_SQL);
    expect(await snap()).toEqual(before);
    expect((await db.query('SELECT count(*)::int AS n FROM public.cm_po_wf')).rows[0].n).toBe(0);
  });

  it('rollback removes every new object and leaves PO/WOs and assignments as they were', async () => {
    const db = await buildDb();
    const po = await newPo(db);
    await submit(db, U.creator, po);
    const asgBefore = (await db.query('SELECT * FROM public.cm_oc_signoff_assignees ORDER BY slot')).rows;
    await db.exec(ROLLBACK_SQL);
    const left = (await db.query(
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'cm_po_wf%'`)).rows[0].n;
    expect(left).toBe(0);
    expect((await db.query(`SELECT to_regclass('public.cm_po_wf') AS t`)).rows[0].t).toBeNull();
    expect((await db.query('SELECT * FROM public.cm_oc_signoff_assignees ORDER BY slot')).rows).toEqual(asgBefore);
    expect((await poRow(db, po)).approval_status).toBe('sent_for_approval'); // PO/WO data kept as it was
    // Can be applied again after a rollback.
    await db.exec(MIGRATION_SQL);
  });
});

describe('existing POs are never moved into the workflow', () => {
  let db;
  beforeEach(async () => { db = await buildDb(); await assignHod(db); });

  it('PO/WOs created before go-live cannot be submitted and keep their status', async () => {
    const s = await state(db, U.creator, PO.legacy);
    expect(s).toMatchObject({ eligible: false, ineligible_reason: 'existing_po', in_workflow: false });
    await expect(submit(db, U.creator, PO.legacy)).rejects.toThrow(/created before the approval workflow went live/);
    await expect(submit(db, U.creator, PO.legacyApproved)).rejects.toThrow(/created before/);
    expect((await poRow(db, PO.legacy)).approval_status).toBe('draft');
    expect((await poRow(db, PO.legacyApproved)).approval_status).toBe('approved');
  });

  it('R&M PO/WOs are not part of this workflow', async () => {
    const po = await newPo(db, { vertical: 'R&M', number: 'RM-1' });
    expect((await state(db, U.creator, po)).ineligible_reason).toBe('not_commercial_mt');
    await expect(submit(db, U.creator, po)).rejects.toThrow(/Manpower \/ Training \/ Fire Tender/);
  });

  it('Fire Tender with Crew PO/WOs can enter the same approval workflow', async () => {
    const po = await newPo(db, { vertical: 'Fire Tender with Crew', number: 'FTC-1' });
    expect((await state(db, U.creator, po)).eligible).toBe(true);
    await submit(db, U.creator, po);
    expect((await poRow(db, po)).approval_status).toBe('sent_for_approval');
  });

  it('the PO/WO guard does nothing for PO/WOs outside the workflow', async () => {
    await asUser(db, U.creator, `UPDATE billing.po_wo SET oc_number = 'X', approval_status = 'approved', remarks = 'r' WHERE id = $1`, [PO.legacy]);
    expect(await poRow(db, PO.legacy)).toMatchObject({ oc_number: 'X', approval_status: 'approved', remarks: 'r' });
  });

  it('legacy PO At Glance OC details still display for PO/WOs without a workflow', async () => {
    const rows = await asUser(db, U.creator, 'SELECT * FROM public.cm_po_wf_oc_details($1)', [[PO.legacy, PO.legacyApproved]]);
    const legacy = rows.find((r) => r.po_id === PO.legacy);
    expect(legacy).toMatchObject({ source: 'po_at_glance', oc_no: 'OC-LEGACY-9', cost_center_tally: 'CC-LEG', wf_status: 'not_submitted' });
    expect(rows.find((r) => r.po_id === PO.legacyApproved).source).toBe('none');
  });
});

describe('sequential approval: Creator → Commercial Manager → Commercial HOD → Finance', () => {
  let db;
  let po;
  beforeEach(async () => {
    db = await buildDb();
    await assignHod(db);
    po = await newPo(db);
  });

  it('runs the full flow, signs each stage once, and completes with Finance OC details', async () => {
    let s = await state(db, U.creator, po);
    expect(s).toMatchObject({ eligible: true, status: 'not_submitted', current_stage: 'CREATOR' });

    await submit(db, U.creator, po, 'please review');
    s = await state(db, U.creator, po);
    expect(s).toMatchObject({ status: 'pending', current_stage: 'COMMERCIAL_MANAGER', round: 1, is_submitter: true });
    expect(s.signoff.CREATOR).toMatchObject({ employee_code: 'E001', remarks: 'please review' });
    expect(s.signoff.CREATOR.signed_at).toBeTruthy();
    expect(await poRow(db, po)).toMatchObject({ approval_status: 'sent_for_approval' });
    expect((await notes(db, U.manager)).map((n) => n.kind)).toEqual(['action_required']);

    // Out of order and unauthorised signatures are refused.
    await expect(approve(db, U.hod, po, 'COMMERCIAL_HOD', 1)).rejects.toThrow(/waiting for Commercial Manager/);
    await expect(approve(db, U.outsider, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/Only Manager Person \(E003\)/);
    await expect(approve(db, U.manager, po, 'FINANCE', 1)).rejects.toThrow(/Finance signs in Finance/);

    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1, 'ok');
    await expect(approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/waiting for Commercial HOD/);
    await approve(db, U.hod, po, 'COMMERCIAL_HOD', 1);
    s = await state(db, U.creator, po);
    expect(s.current_stage).toBe('FINANCE');
    expect(Object.keys(s.signoff).sort()).toEqual(['COMMERCIAL_HOD', 'COMMERCIAL_MANAGER', 'CREATOR']);

    // Finance: only the assigned Finance user, with all three OC fields.
    await expect(financeApprove(db, U.manager, po, 1, 'OC-1', '2026-12-14', 'CC1')).rejects.toThrow(/Only the Finance Department/);
    await expect(financeApprove(db, U.financeOther, po, 1, 'OC-1', '2026-12-14', 'CC1')).rejects.toThrow(/Only Finance Person/);
    await expect(financeApprove(db, U.finance, po, 1, 'OC-1', null, 'CC1')).rejects.toThrow(/Enter OC No\., OC No\. Date and Cost Center/);
    await financeApprove(db, U.finance, po, 1, 'IFSPL-OC-77', '2026-12-14', 'CC-TALLY-5', 'done');

    s = await state(db, U.creator, po);
    expect(s).toMatchObject({ status: 'approved', current_stage: null });
    expect(s.oc).toMatchObject({ oc_no: 'IFSPL-OC-77', oc_date: '2026-12-14', cost_center_tally: 'CC-TALLY-5' });
    expect(Object.keys(s.signoff).sort()).toEqual(['COMMERCIAL_HOD', 'COMMERCIAL_MANAGER', 'CREATOR', 'FINANCE']);
    expect(await poRow(db, po)).toMatchObject({ approval_status: 'approved', oc_number: 'IFSPL-OC-77' });
    expect(s.log.map((l) => l.action)).toEqual(['completed', 'finance_details', 'approved', 'approved', 'submitted']);

    const details = await asUser(db, U.creator, 'SELECT * FROM public.cm_po_wf_oc_details($1)', [[po]]);
    expect(details[0]).toMatchObject({ source: 'workflow', oc_no: 'IFSPL-OC-77', cost_center_tally: 'CC-TALLY-5', wf_status: 'approved' });

    // The completed record reaches the creator, Manager and HOD.
    for (const uid of [U.creator, U.manager, U.hod]) {
      expect((await notes(db, uid)).some((n) => n.kind === 'completed')).toBe(true);
    }
    await expect(financeApprove(db, U.finance, po, 1, 'OC-2', '2026-12-14', 'CC')).rejects.toThrow(/not waiting for Finance/);
  });

  it('a stale screen (old round) cannot sign', async () => {
    await submit(db, U.creator, po);
    await giveBack(db, U.manager, po, 'COMMERCIAL_MANAGER', 1, 'CREATOR', 'fix rate');
    await submit(db, U.creator, po);
    await expect(approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/changed since you opened it/);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 2);
  });

  it('a signer without an Indus One signature cannot sign', async () => {
    await db.exec(`UPDATE public.cm_oc_signoff_assignees SET employee_code = 'E007', employee_name = 'No Sig' WHERE slot = 'COMMERCIAL_MANAGER'`);
    await submit(db, U.creator, po);
    await expect(approve(db, U.noSignature, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/No digital signature/);
  });

  it('a stage with no one assigned cannot be signed', async () => {
    await db.exec(`DELETE FROM public.cm_oc_signoff_assignees WHERE slot = 'COMMERCIAL_HOD'`);
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1);
    await expect(approve(db, U.hod, po, 'COMMERCIAL_HOD', 1)).rejects.toThrow(/No one is assigned to the Commercial HOD stage/);
  });

  it('users without Commercial access cannot submit or read the workflow', async () => {
    await expect(submit(db, U.finance, po)).rejects.toThrow(/do not have access/);
    await expect(asUser(db, U.creator, 'SELECT * FROM public.cm_po_wf')).rejects.toThrow(/permission denied/);
    await expect(asUser(db, U.creator, `INSERT INTO public.cm_po_wf_signoff (po_id, slot, round, signed_user_id, signed_by) VALUES ($1, 'COMMERCIAL_MANAGER', 1, $2, 'x')`, [po, U.creator]))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(db, U.creator, 'SELECT * FROM public.cm_po_wf_log')).rejects.toThrow(/permission denied/);
  });

  it('the Contract Management sub-item holder can also submit', async () => {
    const po2 = await newPo(db, { by: U.creator2, number: 'PO-NEW-2' });
    await submit(db, U.creator2, po2);
    expect((await state(db, U.creator2, po2)).status).toBe('pending');
  });
});

describe('rejection and resubmission', () => {
  let db;
  let po;
  beforeEach(async () => {
    db = await buildDb();
    await assignHod(db);
    po = await newPo(db);
  });

  it('return to the creator needs remarks, marks the PO/WO rejected and clears signatures', async () => {
    await submit(db, U.creator, po);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1);
    await expect(giveBack(db, U.hod, po, 'COMMERCIAL_HOD', 1, 'CREATOR', '  ')).rejects.toThrow(/Enter remarks/);
    await expect(giveBack(db, U.hod, po, 'COMMERCIAL_HOD', 1, 'FINANCE', 'x')).rejects.toThrow(/earlier stage/);
    await giveBack(db, U.hod, po, 'COMMERCIAL_HOD', 1, 'CREATOR', 'Wrong contract value');

    const s = await state(db, U.creator, po);
    expect(s).toMatchObject({ status: 'returned', current_stage: 'CREATOR', last_remarks: 'Wrong contract value' });
    expect(s.signoff).toEqual({});
    expect((await poRow(db, po)).approval_status).toBe('rejected');
    const n = await notes(db, U.creator);
    expect(n.find((x) => x.kind === 'returned').body).toContain('Wrong contract value');

    // Only the PO Creator can resubmit; the next round starts again at the Commercial Manager.
    await expect(submit(db, U.outsider, po)).rejects.toThrow(/Only the PO Creator/);
    await submit(db, U.creator, po, 'corrected');
    const s2 = await state(db, U.creator, po);
    expect(s2).toMatchObject({ status: 'pending', current_stage: 'COMMERCIAL_MANAGER', round: 2 });
    expect(Object.keys(s2.signoff)).toEqual(['CREATOR']);
    expect((await poRow(db, po)).approval_status).toBe('sent_for_approval');
    expect(s2.log.map((l) => l.action)).toEqual(['resubmitted', 'returned', 'approved', 'submitted']);
  });

  it('Finance can return to the HOD for re-review; only the HOD signature is cleared', async () => {
    await toFinance(db, po);
    await giveBack(db, U.finance, po, 'FINANCE', 1, 'COMMERCIAL_HOD', 'Check cost centre');
    const s = await state(db, U.hod, po);
    expect(s).toMatchObject({ status: 'pending', current_stage: 'COMMERCIAL_HOD' });
    expect(Object.keys(s.signoff).sort()).toEqual(['COMMERCIAL_MANAGER', 'CREATOR']);
    expect((await poRow(db, po)).approval_status).toBe('sent_for_approval');
    expect((await notes(db, U.hod)).some((x) => x.kind === 'returned')).toBe(true);
    await approve(db, U.hod, po, 'COMMERCIAL_HOD', 1);
    expect((await state(db, U.hod, po)).current_stage).toBe('FINANCE');
  });

  it('a submitted PO/WO cannot be submitted twice', async () => {
    await submit(db, U.creator, po);
    await expect(submit(db, U.creator, po)).rejects.toThrow(/already submitted/);
  });
});

describe('PO/WO guard and Finance-owned OC No.', () => {
  it('a stale Commercial / Billing save cannot undo the approval or Finance OC No.; other fields still save', async () => {
    const db = await buildDb();
    await assignHod(db);
    const po = await newPo(db);
    await toFinance(db, po);
    await financeApprove(db, U.finance, po, 1, 'OC-FIN-1', '2026-12-14', 'CC9');
    await asUser(db, U.creator,
      `UPDATE billing.po_wo SET oc_number = NULL, approval_status = 'draft', approval_sent_at = NULL, remarks = 'edited' WHERE id = $1`, [po]);
    expect(await poRow(db, po)).toMatchObject({ oc_number: 'OC-FIN-1', approval_status: 'approved', remarks: 'edited' });
    expect((await poRow(db, po)).approval_sent_at).not.toBeNull();
  });
});

describe('Sign-off Assignment', () => {
  it('Commercial HOD becomes assignable; existing assignments are kept and route signatures', async () => {
    const db = await buildDb();
    const rows = (await db.query('SELECT slot, employee_code FROM public.cm_oc_signoff_assignees ORDER BY slot')).rows;
    expect(rows).toEqual([
      { slot: 'BILLING_IR_SALARY', employee_code: 'E099' },
      { slot: 'COMMERCIAL_MANAGER', employee_code: 'E003' },
      { slot: 'FINANCE', employee_code: 'E005' },
    ]);
    await assignHod(db);
    const po = await newPo(db);
    await submit(db, U.creator, po);
    // Re-assigning the Manager slot moves who can sign.
    await db.exec(`UPDATE public.cm_oc_signoff_assignees SET employee_code = 'E006', employee_name = 'Outsider' WHERE slot = 'COMMERCIAL_MANAGER'`);
    await expect(approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/Only Outsider/);
    await approve(db, U.outsider, po, 'COMMERCIAL_MANAGER', 1);
    const s = await state(db, U.hod, po);
    expect(s.assignees.COMMERCIAL_HOD).toMatchObject({ employee_code: 'E004', is_me: true });
  });
});

describe('digital signatures: fetching, authorization, signing and sequencing', () => {
  let db;
  let po;
  const sigFile = async (uid, slot) =>
    (await asUser(db, uid, 'SELECT public.cm_po_wf_signature_file($1, $2) AS f', [po, slot]))[0].f;
  const mySig = async (uid) => (await asUser(db, uid, 'SELECT public.cm_po_wf_my_signature_file() AS f'))[0].f;
  const signoffRows = async () =>
    (await db.query('SELECT slot, signed_user_id, employee_code, signature FROM public.cm_po_wf_signoff WHERE po_id = $1 ORDER BY signed_at', [po])).rows;

  beforeEach(async () => {
    db = await buildDb();
    await assignHod(db);
    po = await newPo(db);
  });

  it('each signed stage returns the signature of the login that signed it, captured at signing', async () => {
    await toFinance(db, po);
    await financeApprove(db, U.finance, po, 1, 'OC-77', '2026-12-14', 'CC-77');

    const expected = { CREATOR: 'E001', COMMERCIAL_MANAGER: 'E003', COMMERCIAL_HOD: 'E004', FINANCE: 'E005' };
    for (const [slot, code] of Object.entries(expected)) {
      // Any Commercial or Finance user viewing the PO/WO sees the same, correct signer's file.
      for (const viewer of [U.creator, U.finance]) {
        const f = await sigFile(viewer, slot);
        expect(f).toEqual({ employeeCode: code, objectKey: `signature/${code}/sign-${code}.png`, contentType: 'image/png' });
      }
    }
    const rows = await signoffRows();
    expect(rows.map((r) => [r.slot, r.signed_user_id, r.employee_code])).toEqual([
      ['CREATOR', U.creator, 'E001'],
      ['COMMERCIAL_MANAGER', U.manager, 'E003'],
      ['COMMERCIAL_HOD', U.hod, 'E004'],
      ['FINANCE', U.finance, 'E005'],
    ]);
    const s = await state(db, U.creator, po);
    for (const slot of Object.keys(expected)) expect(s.signoff[slot].has_signature).toBe(true);
  });

  it('a stage that is not signed yet returns no signature (never someone else\'s)', async () => {
    await submit(db, U.creator, po);
    expect(await sigFile(U.manager, 'COMMERCIAL_MANAGER')).toBeNull();
    expect(await sigFile(U.manager, 'FINANCE')).toBeNull();
    expect(await sigFile(U.manager, 'NOT_A_STAGE')).toBeNull();
    expect((await sigFile(U.manager, 'CREATOR')).employeeCode).toBe('E001');
  });

  it('the signature preview is always the signed-in user\'s own, or nothing when none is on file', async () => {
    expect((await mySig(U.manager)).objectKey).toBe('signature/E003/sign-E003.png');
    expect((await mySig(U.hod)).objectKey).toBe('signature/E004/sign-E004.png');
    expect(await mySig(U.noSignature)).toBeNull();
    // A record pointing into another employee's folder is treated as "no signature", not shown.
    expect(await mySig(U.wrongFolder)).toBeNull();
  });

  it('state flags missing signatures for the current user and for each assigned approver', async () => {
    await db.exec(`UPDATE public.cm_oc_signoff_assignees SET employee_code = 'E007', employee_name = 'No Sig' WHERE slot = 'COMMERCIAL_MANAGER'`);
    const s = await state(db, U.creator, po);
    expect(s.my_signature_available).toBe(true);
    expect(s.assignees.COMMERCIAL_MANAGER).toMatchObject({ employee_code: 'E007', has_signature: false });
    expect(s.assignees.COMMERCIAL_HOD).toMatchObject({ employee_code: 'E004', has_signature: true });
    expect(s.assignees.FINANCE).toMatchObject({ employee_code: 'E005', has_signature: true });
    expect((await state(db, U.noSignature, po)).my_signature_available).toBe(false);
    expect((await state(db, U.wrongFolder, po)).my_signature_available).toBe(false);
  });

  it('nobody can sign with a missing signature or a file from another employee\'s folder', async () => {
    await expect(submit(db, U.wrongFolder, po)).rejects.toThrow(/No digital signature was found/);
    await expect(submit(db, U.noSignature, po)).rejects.toThrow(/No digital signature was found/);
    expect(await signoffRows()).toHaveLength(0);
    expect(await db.query('SELECT 1 FROM public.cm_po_wf WHERE po_id = $1', [po]).then((r) => r.rows)).toHaveLength(0);

    await db.exec(`UPDATE public.cm_oc_signoff_assignees SET employee_code = 'E009', employee_name = 'Wrong Folder' WHERE slot = 'COMMERCIAL_MANAGER'`);
    await submit(db, U.creator, po);
    await expect(approve(db, U.wrongFolder, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/No digital signature was found/);
    expect((await signoffRows()).map((r) => r.slot)).toEqual(['CREATOR']);
  });

  it('only the assigned approver signs, once, in order; no one signs ahead of the current stage', async () => {
    await submit(db, U.creator, po);
    // Out of order: HOD and Finance cannot sign while the Manager stage is open.
    await expect(approve(db, U.hod, po, 'COMMERCIAL_HOD', 1)).rejects.toThrow();
    await expect(financeApprove(db, U.finance, po, 1, 'OC-1', '2026-12-14', 'CC')).rejects.toThrow();
    // Unauthorized: someone else cannot sign the Manager stage.
    await expect(approve(db, U.hod, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/Only Manager Person \(E003\)/);
    await expect(approve(db, U.creator, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow(/Only Manager Person/);
    await approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1);
    // Duplicate: the Manager cannot sign again.
    await expect(approve(db, U.manager, po, 'COMMERCIAL_MANAGER', 1)).rejects.toThrow();
    expect((await signoffRows()).map((r) => r.slot)).toEqual(['CREATOR', 'COMMERCIAL_MANAGER']);
    const s = await state(db, U.hod, po);
    expect(s.current_stage).toBe('COMMERCIAL_HOD');
    expect(s.signoff.COMMERCIAL_MANAGER.signed_user_id).toBe(U.manager);
    expect(new Date(s.signoff.COMMERCIAL_MANAGER.signed_at).getTime()).toBeGreaterThan(0);
  });

  it('a signature cleared by a return is no longer served; the re-signed one is', async () => {
    await toFinance(db, po);
    await giveBack(db, U.finance, po, 'FINANCE', 1, 'COMMERCIAL_HOD', 'check value');
    expect(await sigFile(U.creator, 'COMMERCIAL_HOD')).toBeNull();
    expect((await sigFile(U.creator, 'COMMERCIAL_MANAGER')).employeeCode).toBe('E003');
    await approve(db, U.hod, po, 'COMMERCIAL_HOD', 1);
    expect((await sigFile(U.creator, 'COMMERCIAL_HOD')).employeeCode).toBe('E004');
  });

  it('users without Commercial or Finance access cannot fetch signatures', async () => {
    await submit(db, U.creator, po);
    await expect(sigFile(U.stranger, 'CREATOR')).rejects.toThrow(/do not have access/);
    await expect(mySig(U.stranger)).rejects.toThrow(/do not have access/);
  });
});
