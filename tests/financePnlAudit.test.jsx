/**
 * P&L multi-user concurrency, data-integrity and destructive-operation audit (PGlite, real
 * migrations, separate signed-in test users). Every test:
 *   - records the database state first (all business tables of finance.pnl_*),
 *   - acts as separate users through the same API / actions / form logic the screens use,
 *   - checks the final database state directly (SQL), not through the UI model,
 *   - checks that no unrelated row changed, and that versions and the audit trail moved as expected,
 *   - reloads the screen model afterwards and checks it matches the database.
 *
 * PGlite runs one connection, so "at the same time" means interleaved: both users load the same
 * version, then both save. Real parallel transactions (locks, advisory locks) are reviewed in the
 * SQL and listed as needing a real Postgres in docs/profit-loss/PNL_CONCURRENCY_AUDIT.md.
 */
import { describe, test, expect, beforeAll } from 'vitest';
import { U } from './helpers/financePnlDb.js';
import { buildScreenFixture } from './helpers/pnlScreenFixture.js';
import { pgliteSupabase } from './helpers/pnlSupabaseAdapter.js';
import { createPnlApi } from '../src/pages/finance/pl-redesign/api/pnlApi.js';
import { createPnlReadApi, loadPnlSnapshot } from '../src/pages/finance/pl-redesign/api/readApi.js';
import { toViewModel } from '../src/pages/finance/pl-redesign/liveModel.js';
import { createPnlActions } from '../src/pages/finance/pl-redesign/actions.js';
import { monthFormOf, monthSavePayload, rebaseMonthDraft, budgetFormOf, marginsFormOf, restoredMonthDraft, newMonthDraft } from '../src/pages/finance/pl-redesign/forms.js';
import { createUnsavedStore } from '../src/pages/finance/pl-redesign/unsavedStore.js';

/** sessionStorage stand-in. */
export const fakeStorage = () => {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
};

const opts = { retryDelayMs: 0 };
const TODAY = new Date(2026, 11, 13);
const T = 120000;

const TABLES = [
  'pnl_settings', 'pnl_access_grants', 'pnl_sites', 'pnl_site_access', 'pnl_component_library', 'pnl_contracts',
  'pnl_contract_components', 'pnl_budget_versions', 'pnl_budget_revenue_lines', 'pnl_budget_expense_lines',
  'pnl_amortization_schedules', 'pnl_amortization_installments', 'pnl_monthly_figures', 'pnl_revenue_lines', 'pnl_expense_lines',
];

describe('P&L concurrency and data-integrity audit', { timeout: 60000 }, () => {
  let db;
  let fx;
  let C; // the audit contract
  let P1; let P2; let c1; let c2; let c3;

  const client = (uid) => pgliteSupabase(db, uid);
  const apiFor = (uid, cl = client(uid)) => createPnlApi(cl, opts);
  const actionsFor = (uid, cl = client(uid)) => createPnlActions(apiFor(uid, cl));
  const modelFor = async (uid) => toViewModel(await loadPnlSnapshot(createPnlReadApi(client(uid), opts), { withEditRights: true }), { today: TODAY });
  const recOf = async (uid, id = C) => (await modelFor(uid)).sites.find((s) => s.id === id);
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const contractVersion = async (id = C) => Number((await q('select row_version from finance.pnl_contracts where id = $1', [id]))[0].row_version);
  const fails = async (promise, kind) => {
    const e = await promise.then(() => null, (err) => err);
    expect(e, `expected a ${kind} error`).toBeTruthy();
    expect(e.kind, e.message).toBe(kind);
    return e;
  };

  /** Every business row, keyed table → id → row (json). */
  const snapshot = async () => {
    const out = {};
    for (const t of TABLES) {
      const rs = await q(`select coalesce(to_jsonb(x) ->> 'id', to_jsonb(x) ->> 'user_id', 'settings') as k, to_jsonb(x) as r from finance.${t} x`);
      out[t] = Object.fromEntries(rs.map((r) => [r.k, JSON.stringify(r.r)]));
    }
    return out;
  };
  /** Rows added / removed / changed between two snapshots: [{ table, id, op }]. */
  const diff = (a, b) => {
    const out = [];
    for (const t of TABLES) {
      for (const id of new Set([...Object.keys(a[t]), ...Object.keys(b[t])])) {
        if (!(id in a[t])) out.push({ table: t, id, op: 'insert' });
        else if (!(id in b[t])) out.push({ table: t, id, op: 'delete' });
        else if (a[t][id] !== b[t][id]) out.push({ table: t, id, op: 'update' });
      }
    }
    return out;
  };
  const only = (changes, allowed) => {
    const bad = changes.filter((c) => !allowed(c));
    expect(bad, `unexpected row changes: ${JSON.stringify(bad)}`).toEqual([]);
  };
  const lines = async (month) => q(
    `select l.contract_component_id as comp, l.amount::text, l.remarks from finance.pnl_expense_lines l
       join finance.pnl_monthly_figures mf on mf.id = l.monthly_figure_id
      where mf.contract_id = $1 and mf.period_month = $2::date order by 1`, [C, `${month}-01`]);
  const revenue = async (month) => q(
    `select l.line_type, l.reimbursement_type, l.label, l.amount::text from finance.pnl_revenue_lines l
       join finance.pnl_monthly_figures mf on mf.id = l.monthly_figure_id
      where mf.contract_id = $1 and mf.period_month = $2::date order by 1, l.sort_order`, [C, `${month}-01`]);
  const monthRow = async (month) => (await q('select * from finance.pnl_monthly_figures where contract_id = $1 and period_month = $2::date', [C, `${month}-01`]))[0];

  beforeAll(async () => {
    fx = await buildScreenFixture(opts);
    db = fx.db;
    const sa = fx.api;
    const site = (await sa.sites.create({ code: 'AUD', name: 'Audit Site', site_type: 'fire', client_name: 'Audit' })).site;
    C = (await sa.contracts.create(site.id, { contract_no: 'AUD-1', start_month: '2027-01', end_month: '2027-12', contract_value: 1200000 })).contract.id;
    for (const u of [U.editor, U.editor2]) await sa.access.setSiteAccess(u, site.id, 'edit');
    await sa.access.setSiteAccess(U.viewer, site.id, 'view');
    P1 = (await sa.components.add(C, await contractVersion(), { name: 'Audit Manpower' })).component.id;
    P2 = (await sa.components.add(C, await contractVersion(), { name: 'Audit Overheads' })).component.id;
    c1 = (await sa.components.add(C, await contractVersion(), { parent_id: P1, name: 'Audit Guards' })).component.id;
    c2 = (await sa.components.add(C, await contractVersion(), { parent_id: P1, name: 'Audit Supervisors' })).component.id;
    c3 = (await sa.components.add(C, await contractVersion(), { parent_id: P2, name: 'Audit Uniforms' })).component.id;
    const draft = (await q("select id, row_version from finance.pnl_budget_versions where contract_id = $1 and status = 'draft'", [C]))[0];
    const saved = await sa.budgets.saveDraft(C, Number(draft.row_version), {
      revenue: { sale: 100000 },
      expenses: [{ component_id: c1, monthly_amount: 40000 }, { component_id: c2, monthly_amount: 10000 }, { component_id: c3, monthly_amount: 2000 }],
    });
    await sa.budgets.publish(saved.version.id, saved.version.row_version);
  }, 180000);

  /* ───────────── 1. Multi-user concurrency ───────────── */

  test('R1 · after a conflict, "Keep my entries" keeps the other user\'s saved values in fields this user did not touch', async () => {
    await apiFor(U.superAdmin).figures.save(C, '2027-01', 0, {
      sale_revenue: 100000, expenses: [{ component_id: c1, amount: 40000 }], notes: 'base',
    });
    // A and B open the same month (same revision)
    const savedA = (await modelFor(U.editor)).figures[C]['2027-01'];
    const draftA = { revision: savedA.revision, base: monthFormOf(savedA), form: monthFormOf(savedA) };
    const savedB = (await modelFor(U.editor2)).figures[C]['2027-01'];
    const formB = monthFormOf(savedB);
    // B changes guards, adds supervisors and a note — and saves first
    formB.actuals[c1] = '41000';
    formB.actuals[c2] = '9000';
    formB.notes = 'B checked attendance';
    const recB = await recOf(U.editor2);
    const pB = monthSavePayload({ base: monthFormOf(savedB), form: formB }, recB);
    await actionsFor(U.editor2).saveMonth(recB, '2027-01', pB.fig, savedB.revision);

    // A only changes sale revenue; the save is refused as a conflict
    draftA.form.saleRevenue = '105000';
    const recA = await recOf(U.editor);
    const pA = monthSavePayload(draftA, recA);
    await fails(actionsFor(U.editor).saveMonth(recA, '2027-01', pA.fig, draftA.revision), 'conflict');

    // "Keep my entries": reload, put A's changes on top of the latest saved month, save again
    const before = await snapshot();
    const latest = (await modelFor(U.editor)).figures[C]['2027-01'];
    const rebased = rebaseMonthDraft(draftA, latest);
    const recA2 = await recOf(U.editor);
    await actionsFor(U.editor).saveMonth(recA2, '2027-01', monthSavePayload(rebased, recA2).fig, rebased.revision);
    // the screen showed B's values under A's change before the second save
    expect(rebased.form.actuals[c1]).toBe('41000');
    expect(rebased.form.notes).toBe('B checked attendance');
    expect(rebased.form.saleRevenue).toBe('105000');

    expect(await lines('2027-01')).toEqual([
      { comp: c1, amount: '41000.00', remarks: null },
      { comp: c2, amount: '9000.00', remarks: null },
    ].sort((x, y) => x.comp.localeCompare(y.comp)));
    expect((await revenue('2027-01')).find((r) => r.line_type === 'sale').amount).toBe('105000.00');
    expect((await monthRow('2027-01')).notes).toBe('B checked attendance');
    const mf = (await monthRow('2027-01')).id;
    only(diff(before, await snapshot()), (c) => (c.table === 'pnl_monthly_figures' && c.id === mf) || c.table === 'pnl_revenue_lines');
  }, T);

  test('R2 · the budget editor never saves over a draft changed by someone else after it was opened', async () => {
    const sa = apiFor(U.superAdmin);
    const d0 = (await sa.budgets.saveDraft(C, 0, { effective_from_month: '2027-07', revenue: { sale: 110000 },
      expenses: [{ component_id: c1, monthly_amount: 42000 }, { component_id: c2, monthly_amount: 10000 }, { component_id: c3, monthly_amount: 2000 }] })).version;
    // A opens the editor
    const recA = await recOf(U.editor);
    const formA = budgetFormOf(recA);
    // B changes the draft
    const recB = await recOf(U.editor2);
    const formB = budgetFormOf(recB);
    formB.expenses[c3].amount = '2500';
    await actionsFor(U.editor2).saveBudgetDraft(recB, formB);
    // A's screen reloads for another reason (any save, Refresh, or "Load latest" after a conflict) ...
    const recA2 = await recOf(U.editor);
    expect(recA2.budgetDraft.rowVersion).toBeGreaterThan(d0.row_version);
    // ... and A, still holding the form opened before B's change, saves
    formA.expenses[c1].amount = '43000';
    const before = await snapshot();
    await fails(actionsFor(U.editor).saveBudgetDraft(recA2, formA), 'conflict');
    expect(diff(before, await snapshot())).toEqual([]);
    const line = await q('select monthly_amount::text from finance.pnl_budget_expense_lines where budget_version_id = $1 and contract_component_id = $2', [d0.id, c3]);
    expect(line[0].monthly_amount).toBe('2500.00'); // B's change survives
    // publishing the draft A has not seen is refused too
    await fails(actionsFor(U.editor).publishBudgetDraft(recA2, formA), 'conflict');
    await sa.budgets.discardDraft(d0.id, (await recOf(U.superAdmin)).budgetDraft.rowVersion);
  }, T);

  test('R3 · margins: an administrator\'s stale form cannot overwrite margins changed by another administrator', async () => {
    // A starts editing (the form keeps the version it started from) ...
    const formA = { ...marginsFormOf((await modelFor(U.superAdmin)).settings), target: '15', warning: '9' };
    // ... B saves other margins, and A's screen reloads meanwhile
    const vmB = await modelFor(U.superAdminPro);
    await actionsFor(U.superAdminPro).updateMargins(marginsFormOf(vmB.settings).rowVersion, '14', '7');
    const vmA2 = await modelFor(U.superAdmin);
    expect(vmA2.settings.rowVersion).toBeGreaterThan(formA.rowVersion);
    await fails(actionsFor(U.superAdmin).updateMargins(formA.rowVersion, formA.target, formA.warning), 'conflict');
    const s = (await q('select target_margin_pct::numeric::float8 as t, warning_margin_pct::numeric::float8 as w from finance.pnl_settings'))[0];
    expect(s).toEqual({ t: 14, w: 7 });
    await actionsFor(U.superAdmin).updateMargins(vmA2.settings.rowVersion, '12', '8');
  }, T);

  test('two editors save the same month at the same revision: the second is refused, nothing of it is written', async () => {
    const sa = apiFor(U.superAdmin);
    await sa.figures.save(C, '2027-02', 0, { sale_revenue: 1000 });
    const v = (await monthRow('2027-02')).row_version;
    await apiFor(U.editor).figures.save(C, '2027-02', v, { expenses: [{ component_id: c1, amount: 500 }] });
    const before = await snapshot();
    await fails(apiFor(U.editor2).figures.save(C, '2027-02', v, { expenses: [{ component_id: c1, amount: 700 }], sale_revenue: 2 }), 'conflict');
    expect(diff(before, await snapshot())).toEqual([]);
    expect(await lines('2027-02')).toEqual([{ comp: c1, amount: '500.00', remarks: null }]);
  }, T);

  test('administrator closes a month while an editor is entering it: the save is refused, the closed month is unchanged', async () => {
    const editorLoaded = await monthRow('2027-02');
    await apiFor(U.superAdmin).figures.setStatus(C, '2027-02', editorLoaded.row_version, 'closed', null);
    const before = await snapshot();
    await fails(apiFor(U.editor).figures.save(C, '2027-02', editorLoaded.row_version, { sale_revenue: 9 }), 'closed'); // closed is reported first
    const now = await monthRow('2027-02');
    await fails(apiFor(U.editor).figures.save(C, '2027-02', now.row_version, { sale_revenue: 9 }), 'closed');
    expect(diff(before, await snapshot())).toEqual([]);
    await apiFor(U.superAdmin).figures.setStatus(C, '2027-02', now.row_version, 'open', 'audit test');
  }, T);

  test('a component retired while another user enters figures for it: the whole save is refused (nothing partial)', async () => {
    const sa = apiFor(U.superAdmin);
    const tmp = (await sa.components.add(C, await contractVersion(), { parent_id: P2, name: 'Audit Temp' })).component.id;
    const v = (await monthRow('2027-01')).row_version;
    await sa.components.setStatus(tmp, await contractVersion(), 'retired');
    const before = await snapshot();
    await fails(apiFor(U.editor).figures.save(C, '2027-01', v, { sale_revenue: 1, expenses: [{ component_id: c3, amount: 77 }, { component_id: tmp, amount: 5 }] }), 'validation');
    expect(diff(before, await snapshot())).toEqual([]);
  }, T);

  test('editor publishes while another edits the same draft: the stale edit is refused, the published version is intact', async () => {
    const sa = apiFor(U.superAdmin);
    const d = (await sa.budgets.saveDraft(C, 0, { effective_from_month: '2027-08', revenue: { sale: 120000 },
      expenses: [{ component_id: c1, monthly_amount: 45000 }] })).version;
    await apiFor(U.editor).budgets.publish(d.id, d.row_version);
    const before = await snapshot();
    await fails(apiFor(U.editor2).budgets.saveDraft(C, d.row_version, { revenue: { sale: 1 } }), 'conflict');
    expect(diff(before, await snapshot())).toEqual([]);
    const pub = await q('select count(*)::int as n from finance.pnl_budget_expense_lines where budget_version_id = $1', [d.id]);
    expect(pub[0].n).toBe(1);
  }, T);

  test('two editors add the same library component: one wins, the other is told it already exists', async () => {
    const lib = (await apiFor(U.superAdmin).library.create('child', 'Audit Shared Item', null)).component.id;
    const v = await contractVersion();
    await apiFor(U.editor).components.add(C, v, { parent_id: P2, library_component_id: lib });
    await fails(apiFor(U.editor2).components.add(C, v, { parent_id: P2, library_component_id: lib }), 'conflict');
    await fails(apiFor(U.editor2).components.add(C, await contractVersion(), { parent_id: P2, library_component_id: lib }), 'validation');
    expect((await q('select count(*)::int as n from finance.pnl_contract_components where contract_id = $1 and library_component_id = $2', [C, lib]))[0].n).toBe(1);
  }, T);

  test('users with other sites or Fire/Safety scope cannot read or change this site', async () => {
    const before = await snapshot();
    await fails(apiFor(U.viewer).figures.save(C, '2027-03', 0, { sale_revenue: 1 }), 'forbidden');
    await fails(apiFor(U.outsider).figures.save(C, '2027-03', 0, { sale_revenue: 1 }), 'not_found');
    await fails(apiFor(U.fireOnly).figures.save(C, '2027-03', 0, { sale_revenue: 1 }), 'not_found');
    expect((await modelFor(U.fireOnly)).sites.some((s) => s.id === C)).toBe(false);
    expect(diff(before, await snapshot())).toEqual([]);
  }, T);

  /* ───────────── 2–3. Data loss and component lifecycle ───────────── */

  test('R4 · retiring a parent and restoring it brings back the children retired with it (not ones retired before)', async () => {
    const sa = apiFor(U.superAdmin);
    const early = (await sa.components.add(C, await contractVersion(), { parent_id: P2, name: 'Audit Early Retired' })).component.id;
    await sa.components.setStatus(early, await contractVersion(), 'retired');
    await sa.components.setStatus(P2, await contractVersion(), 'retired');
    const st = async (id) => (await q('select status from finance.pnl_contract_components where id = $1', [id]))[0].status;
    expect(await st(c3)).toBe('retired');
    await sa.components.setStatus(P2, await contractVersion(), 'active');
    expect(await st(P2)).toBe('active');
    expect(await st(c3)).toBe('active'); // retired with the parent → restored with it
    expect(await st(early)).toBe('retired'); // retired on its own earlier → stays retired
    const rec = await recOf(U.editor);
    expect(rec.components.find((c) => c.id === c3)).toMatchObject({ parentId: P2, retired: false });
  }, T);

  test('R5 · re-adding a retired child cannot move it (and its history) to another parent', async () => {
    const sa = apiFor(U.superAdmin);
    await sa.figures.save(C, '2027-03', 0, { expenses: [{ component_id: c2, amount: 3000 }] });
    await sa.components.setStatus(c2, await contractVersion(), 'retired');
    const lib = (await q('select library_component_id as l from finance.pnl_contract_components where id = $1', [c2]))[0].l;
    const before = await snapshot();
    await fails(sa.components.add(C, await contractVersion(), { parent_id: P2, library_component_id: lib }), 'validation');
    expect(diff(before, await snapshot())).toEqual([]);
    expect((await q('select parent_id from finance.pnl_contract_components where id = $1', [c2]))[0].parent_id).toBe(P1);
    // re-adding under its own parent restores it in place, history intact
    await sa.components.add(C, await contractVersion(), { parent_id: P1, library_component_id: lib });
    expect((await q('select parent_id, status from finance.pnl_contract_components where id = $1', [c2]))[0]).toEqual({ parent_id: P1, status: 'active' });
    expect(await lines('2027-03')).toEqual([{ comp: c2, amount: '3000.00', remarks: null }]);
  }, T);

  test('R6 · saving the budget never touches lines of components the editor does not show', async () => {
    const sa = apiFor(U.superAdmin);
    // a draft with a line for c2, then c2 is retired (it has figures, so it stays visible in history)
    const d = (await sa.budgets.saveDraft(C, 0, { effective_from_month: '2027-09',
      expenses: [{ component_id: c1, monthly_amount: 1 }, { component_id: c2, monthly_amount: 2 }] })).version;
    await sa.components.setStatus(c2, await contractVersion(), 'retired');
    const rec = await recOf(U.editor);
    const form = budgetFormOf(rec);
    expect(Object.keys(form.expenses)).not.toContain(c2); // the editor lists active items only
    form.expenses[c1].amount = '5';
    await actionsFor(U.editor).saveBudgetDraft(rec, form);
    const ls = await q('select contract_component_id as comp, monthly_amount::text as a from finance.pnl_budget_expense_lines where budget_version_id = $1 order by 1', [d.id]);
    expect(ls.find((l) => l.comp === c2)?.a).toBe('2.00');
    await sa.budgets.discardDraft(d.id, (await recOf(U.superAdmin)).budgetDraft.rowVersion);
    await sa.components.add(C, await contractVersion(), { parent_id: P1, library_component_id: (await q('select library_component_id as l from finance.pnl_contract_components where id = $1', [c2]))[0].l });
  }, T);

  test('retired components keep their history: figures, budget lines and screen rows stay', async () => {
    const sa = apiFor(U.superAdmin);
    await sa.components.setStatus(c2, await contractVersion(), 'retired');
    expect(await lines('2027-03')).toEqual([{ comp: c2, amount: '3000.00', remarks: null }]);
    const rec = await recOf(U.editor);
    expect(rec.components.find((c) => c.id === c2)).toMatchObject({ retired: true, removed: false });
    const t = await apiFor(U.editor).figures.totals(C, '2027-03');
    expect(Number(t.direct)).toBe(3000);
    await sa.components.add(C, await contractVersion(), { parent_id: P1, library_component_id: (await q('select library_component_id as l from finance.pnl_contract_components where id = $1', [c2]))[0].l });
  }, T);

  test('hiding a library component used by a site keeps the site\'s component and its figures', async () => {
    const sa = apiFor(U.superAdmin);
    const lib = (await q('select library_component_id as l from finance.pnl_contract_components where id = $1', [c1]))[0].l;
    const ver = Number((await q('select row_version from finance.pnl_component_library where id = $1', [lib]))[0].row_version);
    const before = await snapshot();
    await sa.library.update(lib, ver, { isActive: false });
    only(diff(before, await snapshot()), (c) => c.table === 'pnl_component_library' && c.id === lib);
    const rec = await recOf(U.editor);
    expect(rec.components.find((c) => c.id === c1)).toMatchObject({ retired: false });
    await sa.library.update(lib, ver + 1, { isActive: true });
  }, T);

  test('a partial save (one field) leaves every other line of the month untouched', async () => {
    const before = await snapshot();
    const mf = await monthRow('2027-01');
    await apiFor(U.editor).figures.save(C, '2027-01', mf.row_version, { credit_note: 250 });
    const changes = diff(before, await snapshot());
    only(changes, (c) => (c.table === 'pnl_monthly_figures' && c.id === mf.id) || (c.table === 'pnl_revenue_lines' && c.op === 'insert'));
    expect(changes.filter((c) => c.table === 'pnl_revenue_lines')).toHaveLength(1);
  }, T);

  test('renewing a contract leaves the old contract\'s figures, budgets and components exactly as they were', async () => {
    const oldRows = async () => {
      const s = await snapshot();
      return JSON.stringify(TABLES.map((t) => Object.entries(s[t]).filter(([, r]) => r.includes(C) && !(t === 'pnl_contracts')).sort(([x], [y]) => x.localeCompare(y))));
    };
    const before = await oldRows();
    const vm = await recOf(U.superAdmin);
    await actionsFor(U.superAdmin).renewContract(vm, { contract_no: 'AUD-2', end_month: '2028-12', contract_value: 1300000 });
    expect(await oldRows()).toBe(before);
    expect((await q('select status from finance.pnl_contracts where id = $1', [C]))[0].status).toBe('completed');
  }, T);

  test('discarding a draft is audited, including its lines', async () => {
    const sa = apiFor(U.superAdmin);
    const C2 = (await q("select id from finance.pnl_contracts where contract_no = 'AUD-2'"))[0].id;
    const d = (await q("select id, row_version from finance.pnl_budget_versions where contract_id = $1 and status = 'draft'", [C2]))[0];
    const nLines = (await q('select count(*)::int as n from finance.pnl_budget_expense_lines where budget_version_id = $1', [d.id]))[0].n;
    await sa.budgets.discardDraft(d.id, Number(d.row_version));
    const audit = await q("select action, entity from finance.pnl_audit_log where (before_data ->> 'budget_version_id' = $1 or entity_id::text = $1) and action in ('delete', 'discard')", [d.id]);
    expect(audit.filter((a) => a.entity === 'pnl_budget_expense_lines')).toHaveLength(nLines);
    expect(audit.some((a) => a.action === 'discard')).toBe(true);
  }, T);

  /* ───────────── 4. Failure and recovery ───────────── */

  test('session expiry: month entries kept in the tab come back over the latest figures and never overwrite a save made meanwhile', async () => {
    const storage = fakeStorage();
    const sa = apiFor(U.superAdmin);
    await sa.figures.save(C, '2027-05', 0, { sale_revenue: 5000, expenses: [{ component_id: c1, amount: 100 }] });
    // A starts entering May (the page keeps the draft in the tab while A types)
    const recA = await recOf(U.editor);
    const draft = { siteId: C, month: '2027-05', ...newMonthDraft((await modelFor(U.editor)).figures[C]['2027-05']) };
    draft.form.actuals[c3] = '700';
    createUnsavedStore(U.editor, { storage }).saveMonth(draft);
    // A's session expires; B saves May meanwhile
    const v = (await monthRow('2027-05')).row_version;
    await apiFor(U.editor2).figures.save(C, '2027-05', v, { sale_revenue: 5100, notes: 'B' });
    // A signs in again in the same tab: the page loads and restores A's entries
    const kept = createUnsavedStore(U.editor, { storage }).loadMonth();
    expect(kept.draft.form.actuals[c3]).toBe('700');
    const site = (await modelFor(U.editor)).sites.find((x) => x.id === C);
    const saved = (await modelFor(U.editor)).figures[C]['2027-05'];
    const r = restoredMonthDraft(kept.draft, site, saved);
    expect(r.draft.rebased).toBe(true);
    expect(r.draft.form.saleRevenue).toBe('5100'); // B's value shown, not A's stale 5000
    await actionsFor(U.editor).saveMonth(site, '2027-05', monthSavePayload(r.draft).fig, r.draft.revision);
    expect((await revenue('2027-05')).find((x) => x.line_type === 'sale').amount).toBe('5100.00');
    expect((await monthRow('2027-05')).notes).toBe('B');
    expect((await lines('2027-05')).map((l) => [l.comp, l.amount])).toEqual([[c1, '100.00'], [c3, '700.00']].sort((x, y) => x[0].localeCompare(y[0])));
    void recA;
  }, T);

  test('kept month entries are not restored into a month closed meanwhile, or for a user who lost edit rights', async () => {
    const saved = (await modelFor(U.editor)).figures[C]['2027-05'];
    const draft = { siteId: C, month: '2027-05', ...newMonthDraft(saved) };
    draft.form.saleRevenue = '1';
    const site = (await modelFor(U.editor)).sites.find((x) => x.id === C);
    expect(restoredMonthDraft(draft, site, { ...saved, status: 'closed' }).reason).toMatch(/closed/);
    expect(restoredMonthDraft(draft, { ...site, canEdit: false }, saved).reason).toMatch(/no longer edit/);
    expect(restoredMonthDraft(draft, undefined, saved).reason).toMatch(/no longer available/);
    expect(restoredMonthDraft({ ...draft, month: '2029-01' }, site, saved).reason).toMatch(/outside/);
    expect(restoredMonthDraft({ ...draft, form: draft.base }, site, saved)).toEqual({ reason: null }); // nothing changed
    // the viewer cannot get a save through with a kept draft either
    await fails(actionsFor(U.viewer).saveMonth(site, '2027-05', monthSavePayload(draft).fig, saved.revision), 'forbidden');
  }, T);

  test('kept budget entries opened at an older draft version are refused on save (conflict), not written over the newer draft', async () => {
    const storage = fakeStorage();
    const sa = apiFor(U.superAdmin);
    const d = (await sa.budgets.saveDraft(C, 0, { effective_from_month: '2027-10', revenue: { sale: 1 } })).version;
    const rec = await recOf(U.editor);
    const form = budgetFormOf(rec);
    form.revenue.sale = '2';
    createUnsavedStore(U.editor, { storage }).saveBudget(C, form);
    await sa.budgets.saveDraft(C, d.row_version, { revenue: { sale: 3 } }); // someone else, while A was away
    const kept = createUnsavedStore(U.editor, { storage }).loadBudget(C);
    await fails(actionsFor(U.editor).saveBudgetDraft(await recOf(U.editor), kept.form), 'conflict');
    expect((await q("select monthly_amount::text a from finance.pnl_budget_revenue_lines where budget_version_id = $1 and line_type = 'sale'", [d.id]))[0].a).toBe('3.00');
    await sa.budgets.discardDraft(d.id, (await recOf(U.superAdmin)).budgetDraft.rowVersion);
  }, T);

  test('R7 · a save whose response is lost on every automatic retry is not duplicated when the user clicks Save again', async () => {
    const cl = client(U.editor);
    const a = actionsFor(U.editor, cl);
    const rec = await recOf(U.editor);
    const data = { component_id: c1, description: 'Audit retry spread', total_amount: 1200, start_month: '2027-04', months: 6, mode: 'fixed' };
    for (let i = 0; i < 3; i += 1) cl.failNext('pnl_save_amortization_schedule', 'after');
    await fails(a.saveSpread(rec, null, data), 'network');
    await a.saveSpread(rec, null, data); // the user clicks Save again with the same entries
    const n = (await q("select count(*)::int as n from finance.pnl_amortization_schedules where description = 'Audit retry spread'"))[0].n;
    expect(n).toBe(1);
  }, T);

  test('lost response on a month save: the retry replays, the month is saved once', async () => {
    const cl = client(U.editor);
    const mf = await monthRow('2027-01');
    cl.failNext('pnl_save_monthly_figures', 'after');
    const before = await snapshot();
    await apiFor(U.editor, cl).figures.save(C, '2027-01', mf.row_version, { notes: 'once' });
    expect((await monthRow('2027-01')).row_version).toBe(mf.row_version + 1);
    only(diff(before, await snapshot()), (c) => c.table === 'pnl_monthly_figures' && c.id === mf.id);
  }, T);
});

describe('audit fixes — unit rules', { timeout: 60000 }, () => {
  test('month changes: only edited fields count; amounts compare as numbers, text trimmed', async () => {
    const { monthChanges, onlyChanged, hasMonthChanges } = await import('../src/pages/finance/pl-redesign/forms.js');
    const base = monthFormOf({ saleRevenue: 100, actuals: { a: 5, b: 7 }, remarks: { b: 'x' }, notes: 'n', reimbursements: [{ type: 'pf', amount: 10 }] });
    const form = structuredClone(base);
    expect(hasMonthChanges(monthChanges(base, form))).toBe(false);
    form.saleRevenue = '100.00'; // same number
    form.actuals.a = '5';
    form.remarks.b = ' x ';
    expect(hasMonthChanges(monthChanges(base, form))).toBe(false);
    form.actuals.b = '8';
    form.notes = 'n2';
    const c = monthChanges(base, form);
    expect(c).toMatchObject({ sale: false, credit: false, reimbursements: false, notes: true, expenses: ['b'] });
    const full = { sale_revenue: 100, credit_note: 0, reimbursements: [{ type: 'pf', amount: 10 }], notes: 'n2',
      expenses: [{ component_id: 'a', amount: 5 }, { component_id: 'b', amount: 8, remarks: 'x' }] };
    expect(onlyChanged(full, c)).toEqual({ notes: 'n2', expenses: [{ component_id: 'b', amount: 8, remarks: 'x' }] });
  });

  test('keep my entries: my reimbursement list and amounts win; everything else is the latest', () => {
    const saved = { revision: 3, saleRevenue: 10, creditNote: 0, actuals: { a: 1 }, remarks: {}, notes: 'old', reimbursements: [] };
    const draft = { revision: 3, base: monthFormOf(saved), form: monthFormOf(saved) };
    draft.form.reimbursements.push({ key: 'n1', type: 'pf', label: '', amount: '50' });
    const latest = { revision: 4, saleRevenue: 20, creditNote: 5, actuals: { a: 2, b: 3 }, remarks: {}, notes: 'theirs', reimbursements: [{ type: 'esic', amount: 9 }] };
    const r = rebaseMonthDraft(draft, latest);
    expect(r.revision).toBe(4);
    expect(r.form).toMatchObject({ saleRevenue: '20', creditNote: '5', notes: 'theirs', actuals: { a: '2', b: '3' } });
    expect(r.form.reimbursements.map((x) => [x.type, x.amount])).toEqual([['pf', '50']]);
    expect(r.base.reimbursements.map((x) => [x.type, x.amount])).toEqual([['esic', '9']]);
  });

  test('request ids: reused only for an identical write after a network failure', async () => {
    const { createPnlClient } = await import('../src/pages/finance/pl-redesign/api/client.js');
    const seen = [];
    let fail = 0;
    const fake = { schema: () => ({ rpc: async (fn, args) => { seen.push(args.p_request_id); if (fail > 0) { fail -= 1; throw new TypeError('Failed to fetch'); } return { data: { ok: true }, error: null }; } }) };
    const c = createPnlClient(fake, { retries: 0, retryDelayMs: 0, reportErrors: false });
    fail = 1;
    await expect(c.write('pnl_x', { a: 1 })).rejects.toMatchObject({ kind: 'network' });
    await c.write('pnl_x', { a: 1 }); // same entries → same id
    expect(seen[1]).toBe(seen[0]);
    await c.write('pnl_x', { a: 1 }); // settled → a new action gets a new id
    expect(seen[2]).not.toBe(seen[1]);
    fail = 1;
    await expect(c.write('pnl_x', { a: 2 })).rejects.toMatchObject({ kind: 'network' });
    await c.write('pnl_x', { a: 3 }); // different entries → new id
    expect(seen[4]).not.toBe(seen[3]);
  });

  test('closing or reloading the tab with unsaved entries asks first', async () => {
    const { warnBeforeUnload } = await import('../src/pages/finance/pl-redesign/PlRedesignApp.jsx');
    const ev = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined };
    warnBeforeUnload(ev);
    expect(ev.prevented).toBe(true);
    expect(ev.returnValue).toBe('');
  });
});

describe('unsaved entries — tab store and leaving the page', { timeout: 60000 }, () => {
  test('the store is per user: another user\'s entries in the tab are deleted, never returned', () => {
    const storage = fakeStorage();
    const a = createUnsavedStore('user-a', { storage });
    a.saveMonth({ siteId: 's', month: '2027-01' });
    a.saveBudget('c1', { x: 1 });
    expect(createUnsavedStore('user-a', { storage }).loadBudget('c1').form).toEqual({ x: 1 });
    const b = createUnsavedStore('user-b', { storage });
    expect(b.loadMonth()).toBeNull();
    expect([...storage._m.keys()]).toEqual([]); // user-a's entries removed when user-b signed in
  });

  test('entries expire after 12 hours and are removed when cleared; no user or no storage → nothing kept', () => {
    const storage = fakeStorage();
    let t = 0;
    const st = createUnsavedStore('u', { storage, now: () => t });
    st.saveMonth({ m: 1 });
    st.saveBudget('c', { f: 1 });
    t = 12 * 3600 * 1000 + 1;
    expect(st.loadMonth()).toBeNull();
    expect(st.loadBudget('c')).toBeNull();
    t += 1000; // later writes purge the expired entries
    st.saveBudget('c', { f: 2 });
    st.clearBudget('c');
    expect(storage._m.size).toBe(0);
    expect(createUnsavedStore(null, { storage })).toBeNull();
    const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() {}, key: () => null, length: 0 };
    const sb = createUnsavedStore('u', { storage: blocked });
    expect(() => sb.saveMonth({})).not.toThrow();
    expect(sb.loadMonth()).toBeNull();
  });

  test('leaving through a link is detected; same page, new tab, downloads and other sites are not', async () => {
    const { leavingLinkTarget } = await import('../src/pages/finance/pl-redesign/PlRedesignApp.jsx');
    const here = { href: 'http://localhost:5173/app/accounts-finance/pl-redesign', origin: 'http://localhost:5173', pathname: '/app/accounts-finance/pl-redesign' };
    const ev = (href, extra = {}, attrs = {}) => ({
      button: 0, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra,
      target: { closest: () => (href == null ? null : { getAttribute: (k) => (k === 'href' ? href : attrs[k] ?? null), target: attrs.target || '', hasAttribute: (k) => k in attrs }) },
    });
    expect(leavingLinkTarget(ev('/app/accounts-finance/reports/site-ledger'), here)).toBe('/app/accounts-finance/reports/site-ledger');
    expect(leavingLinkTarget(ev('/app/dashboard?x=1#y'), here)).toBe('/app/dashboard?x=1#y');
    expect(leavingLinkTarget(ev('/app/accounts-finance/pl-redesign'), here)).toBeNull();
    expect(leavingLinkTarget(ev('/app/dashboard', { ctrlKey: true }), here)).toBeNull();
    expect(leavingLinkTarget(ev('/app/dashboard', { button: 1 }), here)).toBeNull();
    expect(leavingLinkTarget(ev('/app/dashboard', {}, { target: '_blank' }), here)).toBeNull();
    expect(leavingLinkTarget(ev('/files/x.csv', {}, { download: '' }), here)).toBeNull();
    expect(leavingLinkTarget(ev('https://example.com/'), here)).toBeNull();
    expect(leavingLinkTarget(ev(null), here)).toBeNull();
  });
});

describe('signed recoveries in the forms (mirror of migration 20261214190000)', () => {
  test('expense and estimate lines may be negative only with a remark; every other amount stays 0 or more', async () => {
    const { monthlyFiguresPayload, budgetDraftPayload, moneyError } = await import('../src/pages/finance/pl-redesign/validation.js');
    const fig = (amount, remark) => ({ saleRevenue: '10', creditNote: '', reimbursements: [], actuals: { k: amount }, remarks: remark ? { k: remark } : {}, notes: '' });
    expect(monthlyFiguresPayload(fig('-43140', ''), ['k']).errors['expenses.k']).toMatch(/needs a remark/);
    const ok = monthlyFiguresPayload(fig('-43140', 'Mess recovery'), ['k']);
    expect(ok.errors).toEqual({});
    expect(ok.payload.expenses).toEqual([{ component_id: 'k', amount: -43140, remarks: 'Mess recovery' }]);
    expect(monthlyFiguresPayload(fig('-1.234', 'x'), ['k']).errors['expenses.k']).toMatch(/2 decimals/);
    expect(monthlyFiguresPayload(fig('--5', 'x'), ['k']).errors['expenses.k']).toMatch(/number/);
    expect(monthlyFiguresPayload({ ...fig('1', ''), saleRevenue: '-5' }, ['k']).errors.sale_revenue).toMatch(/0 or more/);
    expect(moneyError('-1')).toMatch(/0 or more/); // default unchanged
    const draft = (amount, remarks) => ({ effectiveFrom: '2026-04', revenue: {}, expenses: { k: { amount, remarks } } });
    expect(budgetDraftPayload(draft('-2', ''), ['k']).errors['expenses.k']).toMatch(/needs a remark/);
    expect(budgetDraftPayload(draft('-2', 'Recovery estimate'), ['k']).payload.expenses).toEqual([{ component_id: 'k', monthly_amount: -2, remarks: 'Recovery estimate' }]);
  });

  test('single lines show their sign; positive amounts look exactly as before', async () => {
    const { inr, inrSigned } = await import('../src/pages/finance/pl-redesign/calc.js');
    expect(inrSigned(-43140)).toBe('-₹43,140');
    expect(inrSigned(43140)).toBe(inr(43140));
  });
});
