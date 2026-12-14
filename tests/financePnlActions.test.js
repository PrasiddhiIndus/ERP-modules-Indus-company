/**
 * P&L write workflows through the screens' actions layer (actions.js), on the real finance.pnl_*
 * migrations in PGlite, as isolated test users. Each test does what a screen does: load the
 * screen model, act on a record from it (its row versions), and read the result back.
 *
 * Covers: sites, contracts (create / edit / renew), components (add / rename / reorder / retire /
 * restore), budget drafts (save / publish / discard), spreads (add / edit / pause / resume /
 * cancel), monthly figures (save / close / reopen), settings and access; plus validation,
 * permissions, conflicts (stale versions), duplicate requests, lost responses, injected
 * failures, rollback of a failed save, and exact decimal totals. Nothing here touches Supabase.
 */
import { describe, test, expect, beforeAll } from 'vitest';
import { U } from './helpers/financePnlDb.js';
import { buildScreenFixture } from './helpers/pnlScreenFixture.js';
import { pgliteSupabase } from './helpers/pnlSupabaseAdapter.js';
import { createPnlApi } from '../src/pages/finance/pl-redesign/api/pnlApi.js';
import { createPnlReadApi, loadPnlSnapshot } from '../src/pages/finance/pl-redesign/api/readApi.js';
import { toViewModel } from '../src/pages/finance/pl-redesign/liveModel.js';
import { createPnlActions, formChildIds, monthChildIds } from '../src/pages/finance/pl-redesign/actions.js';

const opts = { retryDelayMs: 0 };
const TODAY = new Date(2026, 11, 13);
const T = 120000;

describe('P&L write workflows (actions layer, PGlite)', { timeout: 60000 }, () => {
  let db;
  let siteA;
  let siteB;
  let a1;
  let a2;
  let b1;
  let kids;

  const clientFor = (uid) => pgliteSupabase(db, uid);
  const actionsFor = (uid, client = clientFor(uid)) => createPnlActions(createPnlApi(client, opts));
  const modelFor = async (uid) => toViewModel(await loadPnlSnapshot(createPnlReadApi(clientFor(uid), opts), { withEditRights: true }), { today: TODAY });
  const recOf = async (uid, contractId) => (await modelFor(uid)).sites.find((s) => s.id === contractId);
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const fails = async (promise, kind) => {
    const e = await promise.then(() => null, (err) => err);
    expect(e, `expected a ${kind} error`).toBeTruthy();
    expect(e.kind).toBe(kind);
    return e;
  };
  const sa = () => actionsFor(U.superAdmin);

  beforeAll(async () => {
    ({ db, siteA, siteB, a1, a2, b1, kids } = await buildScreenFixture(opts));
  }, 180000);

  test('the read-only API cannot be used for writes', () => {
    expect(() => createPnlActions(createPnlReadApi(clientFor(U.superAdmin), opts))).toThrow(/writes enabled/);
  });

  test('sites: create with a first contract, edit, deactivate; stale version is a conflict', async () => {
    const a = sa();
    const created = await a.createSite({ code: 'NEW-1', name: 'New Site', site_type: 'safety', client_name: 'C' });
    await a.createContract(created.site.id, { contract_no: 'N-1', start_month: '2027-01', end_month: '2027-12', contract_value: 250000.75 });
    let vm = await modelFor(U.superAdmin);
    const rec = vm.sites.find((s) => s.code === 'NEW-1');
    expect(rec).toMatchObject({ siteTypeKey: 'safety', contractNo: 'N-1', startMonth: '2027-01', endMonth: '2027-12', contractValue: 250000.75, canEdit: true });
    expect(rec.budgetDraft).toBeTruthy(); // contract creation opens a draft

    const row = vm.live.siteRows.find((s) => s.code === 'NEW-1');
    await a.updateSite(row, { name: 'New Site Renamed', status: 'on_hold', site_type: 'safety' });
    await fails(a.updateSite(row, { name: 'Stale' }), 'conflict'); // row is the pre-edit version
    vm = await modelFor(U.superAdmin);
    const row2 = vm.live.siteRows.find((s) => s.code === 'NEW-1');
    expect(row2).toMatchObject({ name: 'New Site Renamed', statusKey: 'on_hold' });
    await a.setSiteActive(row2, false);
    expect((await modelFor(U.superAdmin)).live.siteRows.find((s) => s.code === 'NEW-1').active).toBe(false);

    await fails(a.createSite({ code: 'NEW-1', name: 'Dup', site_type: 'fire' }), 'validation');
    // a site editor without an all-sites edit grant cannot create sites
    await fails(actionsFor(U.editor).createSite({ code: 'NEW-2', name: 'X', site_type: 'fire' }), 'forbidden');
  }, T);

  test('contracts: edit, renewal, and the end month cannot cut off saved months', async () => {
    const a = sa();
    let rec = await recOf(U.superAdmin, b1.id);
    await a.updateContract(rec, { notes: 'checked', contract_value: 650000 });
    await fails(a.updateContract(rec, { notes: 'stale' }), 'conflict');
    rec = await recOf(U.superAdmin, b1.id);
    expect(rec).toMatchObject({ contractNotes: 'checked', contractValue: 650000 });
    const e = await fails(a.updateContract(rec, { end_month: '2026-02' }), 'validation');
    expect(e.field).toBe('end_month'); // March has figures

    await a.renewContract(rec, { contract_no: 'B-2', end_month: '2027-12' });
    const vm = await modelFor(U.superAdmin);
    const b2 = vm.sites.find((s) => s.contractNo === 'B-2');
    expect(b2).toMatchObject({ startMonth: '2027-01', siteGroup: siteB.id, version: 2, renewedFromId: b1.id });
    expect(b2.components.map((c) => c.name).sort()).toEqual(rec.components.filter((c) => !c.retired).map((c) => c.name).sort());
  }, T);

  test('components: add from library and by name, rename, reorder, retire and restore', async () => {
    const a = sa();
    let rec = await recOf(U.superAdmin, a2.id);
    const vm = await modelFor(U.superAdmin);
    const parent = rec.components.find((c) => !c.parentId);
    const lib = vm.library.find((l) => l.kind === 'child' && l.active && !rec.components.some((c) => c.libId === l.id));
    await a.addComponent(rec, { parentId: parent.id, libraryComponentId: lib.id });
    await fails(a.addComponent(rec, { parentId: parent.id, name: 'Stale add' }), 'conflict'); // contract version moved
    rec = await recOf(U.superAdmin, a2.id);
    await a.addComponent(rec, { parentId: parent.id, name: 'Night allowance' });
    rec = await recOf(U.superAdmin, a2.id);
    const added = rec.components.find((c) => c.name === 'Night allowance');
    expect(added).toMatchObject({ parentId: parent.id, retired: false });
    await fails(a.addComponent(rec, { parentId: parent.id, name: '   ' }), 'validation');

    // rename the library entry (shared)
    const libEntry = (await modelFor(U.superAdmin)).library.find((l) => l.id === added.libId);
    await a.renameLibraryComponent(libEntry, 'Night shift allowance');
    expect((await recOf(U.superAdmin, a2.id)).components.find((c) => c.id === added.id).name).toBe('Night shift allowance');

    // reorder: reverse one sibling group
    rec = await recOf(U.superAdmin, a2.id);
    const group = rec.components.filter((c) => c.parentId === parent.id && !c.removed).sort((x, y) => x.order - y.order).map((c) => c.id);
    await a.reorderComponents(rec, [...group].reverse());
    rec = await recOf(U.superAdmin, a2.id);
    expect(rec.components.filter((c) => c.parentId === parent.id && !c.removed).sort((x, y) => x.order - y.order).map((c) => c.id)).toEqual([...group].reverse());
    await fails(a.reorderComponents(rec, group.slice(1)), 'validation'); // must list the whole group

    // retire (no figures → hidden) then restore
    await a.retireComponent(rec, added.id);
    rec = await recOf(U.superAdmin, a2.id);
    expect(rec.components.find((c) => c.id === added.id)?.retired ?? true).toBe(true);
    await a.restoreComponent(rec, added.id);
    expect((await recOf(U.superAdmin, a2.id)).components.find((c) => c.id === added.id).retired).toBe(false);
  }, T);

  test('budget: draft from the version in force, publish, discard, and rules', async () => {
    const a = sa();
    let rec = await recOf(U.superAdmin, a1.id);
    expect(rec.published.versionNo).toBe(2);
    const ids = formChildIds(rec);
    // the screen pre-fills a new draft from the version in force and changes one line
    const draft = {
      effectiveFrom: '2026-10',
      notes: 'Q3 revision',
      revenue: { sale: '130000', reimbursement: '5000', credit_note: '' },
      expenses: Object.fromEntries(ids.map((id) => [id, { amount: String(rec.published.expenses[id]?.amount ?? ''), remarks: rec.published.expenses[id]?.remarks ?? '' }])),
    };
    draft.expenses[kids[1].id] = { amount: '26000.25', remarks: '' };

    // client validation stops 3 decimals before any call
    const bad = { ...draft, expenses: { ...draft.expenses, [kids[0].id]: { amount: '1.005' } } };
    const ve = await fails(a.saveBudgetDraft(rec, bad), 'validation');
    expect(ve.detail.errors[`expenses.${kids[0].id}`]).toMatch(/2 decimals/);

    await a.saveBudgetDraft(rec, draft);
    rec = await recOf(U.superAdmin, a1.id);
    expect(rec.budgetDraft).toMatchObject({ effectiveFrom: '2026-10', notes: 'Q3 revision' });
    expect(rec.budgetDraft.expenses[kids[1].id].amount).toBe(26000.25);
    expect(rec.budgetDraft.revenue.sale).toBe(130000);

    const before = rec;
    await a.publishBudgetDraft(rec);
    await fails(a.publishBudgetDraft(before), 'conflict'); // stale: the draft changed (it was published)
    rec = await recOf(U.superAdmin, a1.id);
    expect(rec.budgetVersion).toBe(3);
    expect(rec.budgetDraft).toBeNull();
    expect(rec.monthEst['2026-09'].revenue).toBe(120000 + 5000);
    expect(rec.monthEst['2026-10'].revenue).toBe(130000 + 5000);

    // a new estimate cannot take effect in or before a closed month (April is closed)
    await a.saveBudgetDraft(rec, { ...draft, effectiveFrom: '2026-04' });
    rec = await recOf(U.superAdmin, a1.id);
    await fails(a.publishBudgetDraft(rec), 'closed');
    await a.discardBudgetDraft(rec);
    expect((await recOf(U.superAdmin, a1.id)).budgetDraft).toBeNull();
  }, T);

  test('spreads: add, edit, pause, resume, cancel', async () => {
    const a = sa();
    let rec = await recOf(U.superAdmin, a2.id);
    const child = rec.components.find((c) => c.parentId && !c.retired);
    await a.saveSpread(rec, null, { component_id: child.id, description: 'Medical cover', total_amount: 10000, start_month: '2027-04', months: 3, mode: 'fixed' });
    rec = await recOf(U.superAdmin, a2.id);
    let sp = rec.spreads.find((s) => s.expenseHead === 'Medical cover');
    expect(Object.values(sp.byMonth).reduce((x, y) => x + y, 0)).toBeCloseTo(10000, 2);
    expect(sp.byMonth['2027-06']).toBeCloseTo(3333.34, 2); // last installment takes the rounding

    await a.saveSpread(rec, sp, { component_id: child.id, description: 'Medical cover', total_amount: 12000, start_month: '2027-04', months: 4, mode: 'fixed' });
    await fails(a.saveSpread(rec, sp, { component_id: child.id, description: 'stale', total_amount: 1, start_month: '2027-04', months: 1, mode: 'fixed' }), 'conflict');
    rec = await recOf(U.superAdmin, a2.id);
    sp = rec.spreads.find((s) => s.expenseHead === 'Medical cover');
    expect(sp.months).toBe(4);
    expect(sp.byMonth['2027-05']).toBe(3000);

    await a.setSpreadStatus(sp, 'paused', '2027-06');
    rec = await recOf(U.superAdmin, a2.id);
    sp = rec.spreads.find((s) => s.expenseHead === 'Medical cover');
    expect(sp).toMatchObject({ status: 'paused', stoppedFromMonth: '2027-06', active: false });
    expect(sp.byMonth['2027-06'] ?? 0).toBe(0);
    await a.setSpreadStatus(sp, 'active', null);
    rec = await recOf(U.superAdmin, a2.id);
    sp = rec.spreads.find((s) => s.expenseHead === 'Medical cover');
    expect(sp.byMonth['2027-06']).toBe(3000);
    await a.setSpreadStatus(sp, 'cancelled', '2027-05');
    rec = await recOf(U.superAdmin, a2.id);
    sp = rec.spreads.find((s) => s.expenseHead === 'Medical cover');
    expect(sp.status).toBe('cancelled');
    expect(sp.byMonth['2027-04']).toBe(3000);
    expect(sp.byMonth['2027-05'] ?? 0).toBe(0);
    await fails(a.saveSpread(rec, null, { component_id: child.id, description: 'Bad', total_amount: 0, start_month: '2027-04', months: 2, mode: 'fixed' }), 'validation');
  }, T);

  test('month form sends active items and retired items only where the month already has a line', () => {
    const rec = { components: [
      { id: 'p', parentId: null }, { id: 'a', parentId: 'p' }, { id: 'r', parentId: 'p', retired: true }, { id: 'x', parentId: 'p', removed: true },
    ] };
    expect(monthChildIds(rec)).toEqual(['a']);
    expect(monthChildIds(rec, ['r'])).toEqual(['a', 'r']);
    expect(formChildIds(rec)).toEqual(['a', 'r']);
  });

  test('monthly figures: save, edit, exact decimals, conflict between two editors', async () => {
    const admin = sa();
    // give two editors edit rights on site A (as an administrator, through the actions)
    await admin.setSiteAccess(U.editor, siteA.id, 'edit');
    await admin.setSiteAccess(U.editor2, siteA.id, 'edit');
    const e1 = actionsFor(U.editor);
    const e2 = actionsFor(U.editor2);
    const rec1 = await recOf(U.editor, a1.id);
    const rec2 = await recOf(U.editor2, a1.id);
    expect(rec1.canEdit).toBe(true);
    const fig = {
      saleRevenue: '100000.10', creditNote: '0.20',
      reimbursements: [{ type: 'PF', amount: '0.1' }, { type: 'esic', amount: '0.2' }, { type: 'other', label: 'Arrear recovery', amount: '10' }],
      actuals: { [kids[0].id]: '0.1', [kids[1].id]: '0.2' },
      remarks: { [kids[1].id]: 'petty' },
      notes: 'June',
    };
    // both opened June before anyone saved it (revision 0); the first save wins
    await e1.saveMonth(rec1, '2026-06', fig, 0);
    await fails(e2.saveMonth(rec2, '2026-06', { ...fig, saleRevenue: '1' }, 0), 'conflict');

    let rec = await recOf(U.editor, a1.id);
    const f = (await modelFor(U.editor)).figures[a1.id]['2026-06'];
    expect(f.saleRevenue).toBe(100000.1);
    // the screen model keeps display labels; reimbursementCode maps them back for the next save
    expect(f.reimbursements.map((r) => [r.type, r.amount]).sort()).toEqual([['ESIC', 0.2], ['Other', 10], ['PF', 0.1]]);
    expect(f.reimbursements.find((r) => r.type === 'Other').label).toBe('Arrear recovery');
    // totals are computed in numeric by the database: 0.1 + 0.2 is exactly 0.3 (in JS floats it is 0.30000000000000004)
    const totals = await createPnlApi(clientFor(U.editor), opts).figures.totals(a1.id, '2026-06');
    // revenue 100000.10 − 0.20 + 0.1 + 0.2 + 10; expenses 0.3 + Insurance's last installment 333.34
    expect(totals).toMatchObject({ direct: 0.3, amortized: 333.34, expenses: 333.64, revenue: 100010.2, profit: 99676.56 });
    expect(f.revision).toBeGreaterThan(0);

    // edit with the loaded revision; then the old revision is stale
    await e1.saveMonth(rec, '2026-06', { ...fig, actuals: { [kids[0].id]: '0', [kids[1].id]: '0.2' }, remarks: {} }, f.revision);
    await fails(e1.saveMonth(rec, '2026-06', fig, f.revision), 'conflict');
    const f2 = (await modelFor(U.editor)).figures[a1.id]['2026-06'];
    expect(f2.actuals[kids[0].id] ?? 0).toBe(0); // 0 with no remarks removes the line
    rec = await recOf(U.editor, a1.id);

    // client validation: 3 decimals, negative, missing "other" label
    const v = await fails(e1.saveMonth(rec, '2026-07', { saleRevenue: '1.001', creditNote: '-1', reimbursements: [{ type: 'other', amount: '1' }], actuals: {} }, 0), 'validation');
    expect(Object.keys(v.detail.errors).sort()).toEqual(['credit_note', 'reimbursements.0.label', 'sale_revenue']);
    // outside the contract window → backend validation
    await fails(e1.saveMonth(rec, '2028-01', { saleRevenue: '1', actuals: {} }, 0), 'validation');
  }, T);

  test('month close and reopen: closed months refuse saves; reopen needs a reason; admins only', async () => {
    const admin = sa();
    let rec = await recOf(U.superAdmin, a1.id);
    let f = (await modelFor(U.superAdmin)).figures[a1.id]['2026-05'];
    await fails(actionsFor(U.editor).closeMonth(await recOf(U.editor, a1.id), '2026-05', f.revision, 'x'), 'forbidden');
    await admin.closeMonth(rec, '2026-05', f.revision, 'May done');
    f = (await modelFor(U.superAdmin)).figures[a1.id]['2026-05'];
    expect(f.status).toBe('closed');
    await fails(actionsFor(U.editor).saveMonth(await recOf(U.editor, a1.id), '2026-05', { saleRevenue: '1', actuals: {} }, f.revision), 'closed');
    await fails(admin.reopenMonth(rec, '2026-05', f.revision, ''), 'validation');
    await admin.reopenMonth(rec, '2026-05', f.revision, 'Late invoice');
    f = (await modelFor(U.superAdmin)).figures[a1.id]['2026-05'];
    expect(f).toMatchObject({ status: 'open', statusReason: 'Late invoice' });
    // closing a month nobody saved creates it closed
    rec = await recOf(U.superAdmin, a1.id);
    await admin.closeMonth(rec, '2026-08', 0, null);
    expect((await modelFor(U.superAdmin)).figures[a1.id]['2026-08'].status).toBe('closed');
    // the audit log (table triggers) records the close and the reopen with its reason
    const audit = await rows(`select after_data ->> 'status' s, after_data ->> 'status_reason' r from finance.pnl_audit_log
                              where entity = 'pnl_monthly_figures' and contract_id = $1 and period_month = '2026-05-01' and action = 'update' order by id`, [a1.id]);
    expect(audit.map((x) => [x.s, x.r])).toEqual(expect.arrayContaining([['closed', 'May done'], ['open', 'Late invoice']]));
  }, T);

  test('duplicate request and lost response: the same request id saves once', async () => {
    const client = clientFor(U.superAdmin);
    const a = actionsFor(U.superAdmin, client);
    const rec = await recOf(U.superAdmin, a1.id);
    const requestId = '00000000-0000-4000-a000-0000000000d1';
    const fig = { saleRevenue: '5000', actuals: { [kids[1].id]: '100' } };
    const r1 = await a.saveMonth(rec, '2026-09', fig, 0, { requestId });
    const r2 = await a.saveMonth(rec, '2026-09', fig, 0, { requestId }); // a double click / retry
    expect(r1.replayed).toBe(false);
    expect(r2).toEqual({ ...r1, replayed: true }); // the stored result, not a second save
    const saved = await rows(`select count(*)::int n from finance.pnl_request_log where request_id = $1`, [requestId]);
    expect(saved[0].n).toBe(1);
    const auditRows = await rows(`select count(*)::int n from finance.pnl_audit_log where request_id = $1`, [requestId]);
    const auditOnce = auditRows[0].n;

    // the server saves but the response is lost: the client retries with the same id and gets the saved result
    client.failNext('pnl_save_monthly_figures', 'after');
    const rec2 = await recOf(U.superAdmin, a1.id);
    const f = (await modelFor(U.superAdmin)).figures[a1.id]['2026-09'];
    const res = await a.saveMonth(rec2, '2026-09', { ...fig, saleRevenue: '6000' }, f.revision);
    expect(res.month.row_version).toBe(f.revision + 1);
    expect((await modelFor(U.superAdmin)).figures[a1.id]['2026-09'].saleRevenue).toBe(6000);
    // and the original request id still recorded only once in the audit log
    expect((await rows(`select count(*)::int n from finance.pnl_audit_log where request_id = $1`, [requestId]))[0].n).toBe(auditOnce);
  }, T);

  test('a failed save changes nothing (whole-request rollback) and failures are reported, not hidden', async () => {
    const client = clientFor(U.superAdmin);
    const a = actionsFor(U.superAdmin, client);
    const rec = await recOf(U.superAdmin, a1.id);
    // one bad line after a good one: the backend rejects the request and keeps nothing of it
    const bogus = { ...rec, components: [...rec.components, { id: '00000000-0000-4000-b000-00000000beef', parentId: kids[0].parent_id, removed: false }] };
    await fails(a.saveMonth(bogus, '2026-11', { saleRevenue: '777', actuals: { [kids[1].id]: '50', '00000000-0000-4000-b000-00000000beef': '1' } }, 0), 'validation');
    expect((await rows(`select count(*)::int n from finance.pnl_monthly_figures where contract_id = $1 and period_month = '2026-11-01'`, [a1.id]))[0].n).toBe(0);

    // an injected server failure surfaces as "unexpected"; nothing is saved
    client.failNext('pnl_save_monthly_figures', 'error');
    await fails(a.saveMonth(rec, '2026-11', { saleRevenue: '1', actuals: {} }, 0), 'unexpected');
    expect((await rows(`select count(*)::int n from finance.pnl_monthly_figures where contract_id = $1 and period_month = '2026-11-01'`, [a1.id]))[0].n).toBe(0);
  }, T);

  test('permissions: viewers, Fire-only scope and outsiders cannot write', async () => {
    const viewerRec = await recOf(U.viewer, b1.id);
    expect(viewerRec.canEdit).toBe(false);
    await fails(actionsFor(U.viewer).saveMonth(viewerRec, '2026-04', { saleRevenue: '1', actuals: {} }, 0), 'forbidden');
    await fails(actionsFor(U.viewer).updateContract(viewerRec, { notes: 'x' }), 'forbidden');

    // fire-only user: view on the regular site B, but no editing and no site of another type
    const fireRec = await recOf(U.fireOnly, a1.id);
    expect(fireRec.canEdit).toBe(false);
    expect((await modelFor(U.fireOnly)).sites.every((s) => s.siteTypeKey === 'fire')).toBe(true);
    await fails(actionsFor(U.fireOnly).saveMonth(fireRec, '2026-10', { saleRevenue: '1', actuals: {} }, 0), 'forbidden');

    // outsider: no access at all; the contract does not exist for them
    const out = actionsFor(U.outsider);
    await fails(out.saveMonth({ id: a1.id, components: [] }, '2026-10', { saleRevenue: '1', actuals: {} }, 0), 'not_found');
    await fails(out.setAccessGrant(U.outsider, 'administer', 'self'), 'forbidden');
    await fails(actionsFor(U.editor).setSiteAccess(U.editor, siteB.id, 'edit'), 'forbidden');
    expect((await modelFor(U.outsider)).live.noAccess).toBe(true);
  }, T);

  test('settings: margins update with version check; rules; administrators only', async () => {
    const a = sa();
    let vm = await modelFor(U.superAdmin);
    await fails(a.updateMargins(vm.settings.rowVersion, 10, 10), 'validation');
    await fails(actionsFor(U.editor).updateMargins(vm.settings.rowVersion, 15, 9), 'forbidden');
    await a.updateMargins(vm.settings.rowVersion, 15.5, 9.25);
    await fails(a.updateMargins(vm.settings.rowVersion, 14, 9), 'conflict');
    vm = await modelFor(U.superAdmin);
    expect(vm.settings.margins).toEqual({ target: 15.5, warning: 9.25 });
  }, T);

  test('access: administrators grant and remove module-wide and site access', async () => {
    const a = sa();
    await a.setAccessGrant(U.editor2, 'all_sites_edit', 'pilot');
    let list = (await modelFor(U.superAdmin)).live.access;
    expect(list.find((r) => r.user_id === U.editor2).grant_scope).toBe('all_sites_edit');
    // with an all-sites edit grant the user may create sites
    const created = await actionsFor(U.editor2).createSite({ code: 'ED2-1', name: 'Editor Two Site', site_type: 'regular' });
    expect(created.site.code).toBe('ED2-1');
    await a.setAccessGrant(U.editor2, null, null);
    list = (await modelFor(U.superAdmin)).live.access;
    expect(list.find((r) => r.user_id === U.editor2)?.grant_scope ?? null).toBeNull();
    await fails(actionsFor(U.editor2).createSite({ code: 'ED2-2', name: 'X', site_type: 'regular' }), 'forbidden');
    // non-administrators never receive the access list
    expect((await modelFor(U.editor)).live.access).toBeNull();
  }, T);
});
