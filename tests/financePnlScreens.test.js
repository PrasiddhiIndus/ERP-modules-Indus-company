/**
 * Phase 3 screens (read-only testing phase): the read-only API, the snapshot loader and the
 * screen model (liveModel.js + calc.js), run against the real finance.pnl_* migrations in PGlite
 * as signed-in test users. Data is written here only through the full API, inside PGlite.
 *
 * The key check: every figure the screens compute from the model equals the backend's own
 * reporting views (pnl_month_summary, pnl_component_month) for every contract-month.
 */
import { describe, test, expect, beforeAll } from 'vitest';
import { U } from './helpers/financePnlDb.js';
import { buildScreenFixture } from './helpers/pnlScreenFixture.js';
import { pgliteSupabase } from './helpers/pnlSupabaseAdapter.js';
import { READ_RPCS, createPnlReadApi, loadPnlSnapshot } from '../src/pages/finance/pl-redesign/api/readApi.js';
import { deepFreeze, toViewModel } from '../src/pages/finance/pl-redesign/liveModel.js';
import {
  childrenOf, compActual, compAmortized, compMonthEstimate, figFor, financialSummary,
} from '../src/pages/finance/pl-redesign/calc.js';

const opts = { retryDelayMs: 0 };
const TODAY = new Date(2026, 11, 13);
const close = (a, b) => expect(Math.abs(Number(a) - Number(b))).toBeLessThan(0.006);
const strip = (vm) => ({ ...vm, live: { ...vm.live, loadedAt: null } });

describe('screens on the real backend (read-only)', { timeout: 60000 }, () => {
  let db;
  let sa;
  let api;
  let siteA;
  let siteB;
  let a1;
  let a2;
  let b1;
  let kids;

  beforeAll(async () => {
    ({ db, sa, api, siteA, siteB, a1, a2, b1, kids } = await buildScreenFixture(opts));
  }, 180000);

  test('the read-only API exposes no write function and cannot be changed', () => {
    const ro = createPnlReadApi(sa, opts);
    const writeLike = /^(save|create|update|set|add|reorder|renew|publish|discard|setGrant|setSiteAccess|setStatus|setActive)/;
    for (const [group, fns] of Object.entries(ro)) {
      if (group === 'readOnly') continue;
      expect(Object.isFrozen(fns)).toBe(true);
      for (const name of Object.keys(fns)) expect(name).not.toMatch(writeLike);
    }
    expect(Object.isFrozen(ro)).toBe(true);
    expect(() => { ro.figures.save = () => {}; }).toThrow(TypeError);
  });

  test('loading every screen calls only read functions and selects', async () => {
    const spy = pgliteSupabase(db, U.superAdmin);
    await loadPnlSnapshot(createPnlReadApi(spy, opts));
    const fns = spy.calls.filter((c) => c.fn).map((c) => c.fn);
    expect(fns.length).toBeGreaterThan(0);
    for (const fn of fns) expect(READ_RPCS).toContain(fn);
    const rels = spy.calls.filter((c) => c.select).map((c) => c.select);
    for (const r of rels) expect(r).toMatch(/^pnl_/);
  });

  test('a failed read is reported to the screen only — never logged into the database', async () => {
    const spy = pgliteSupabase(db, U.superAdmin);
    spy.failNext('select:pnl_sites', 'error');
    await expect(loadPnlSnapshot(createPnlReadApi(spy, opts))).rejects.toMatchObject({ kind: 'unexpected' });
    expect(spy.calls.some((c) => c.fn === 'pnl_log_client_error')).toBe(false);
  });

  test('screen totals equal the backend views for every contract-month', async () => {
    const raw = await loadPnlSnapshot(createPnlReadApi(sa, opts));
    const S = toViewModel(raw, { today: TODAY });
    const summary = await api.reports.monthSummary();
    const compMonth = await api.reports.componentMonth();
    expect(summary.length).toBeGreaterThan(30);
    let checked = 0;
    for (const row of summary) {
      const rec = S.sites.find((x) => x.id === row.contract_id);
      const f = financialSummary(S, rec, figFor(S, rec.id, row.period_key), row.period_key);
      close(f.revenue, row.revenue);
      close(f.direct, row.direct_expenses);
      close(f.amort, row.amortized_expenses);
      close(f.totalExp, row.expenses);
      close(f.profit, row.profit);
      close(f.monthlyEst, row.estimated_expenses);
      close(f.estRevMonth, row.estimated_revenue);
      close(f.ctdTotal, row.ctd_expenses);
      expect(!!S.figures[rec.id][row.period_key]).toBe(row.has_figures);
      const topEst = childrenOf(rec, null).reduce((s, p) => s + compMonthEstimate(rec, p, row.period_key), 0);
      close(topEst, row.estimated_expenses);
      checked += 1;
    }
    for (const row of compMonth) {
      const rec = S.sites.find((x) => x.id === row.contract_id);
      const comp = rec.components.find((c) => c.id === row.component_id);
      expect(comp.removed).toBe(false); // every component the backend reports is on screen
      const fig = figFor(S, rec.id, row.period_key);
      close(compActual(rec, fig, comp), row.direct_expense);
      close(compAmortized(rec, comp, row.period_key), row.amortized_expense);
      close(compMonthEstimate(rec, comp, row.period_key), Number(row.estimated_direct) + Number(row.amortized_expense));
    }
    expect(checked).toBe(summary.length);
  }, 60000);

  test('versions, spreads, retired components, month status and renewals reach the screens', async () => {
    const S = toViewModel(await loadPnlSnapshot(createPnlReadApi(sa, opts)), { today: TODAY });
    const r1 = S.sites.find((x) => x.id === a1.id);
    const r2 = S.sites.find((x) => x.id === a2.id);
    expect([r1.version, r2.version, r1.siteGroup === r2.siteGroup]).toEqual([1, 2, true]);
    expect(r1.siteType).toBe('Fire');
    expect(r1.budgetVersion).toBe(2);
    expect(r1.monthEst['2026-06'].revenue).toBe(104000);
    expect(r1.monthEst['2026-07'].revenue).toBe(125000);
    expect(r1.components.find((c) => c.id === kids[0].id).remarks).toBe('revised');

    const apr = S.figures[a1.id]['2026-04'];
    expect(apr).toMatchObject({ saleRevenue: 100000, creditNote: 2000, status: 'closed', statusReason: 'month end' });
    expect(apr.reimbursements.map((x) => [x.type, x.label, x.amount])).toEqual([['PF', null, 3000], ['Other', 'Uniform recovery', 1500]]);
    expect(apr.remarks[kids[0].id]).toBe('over');
    expect(S.figures[a1.id]['2026-05'].status).toBe('open');

    const retired = r1.components.find((c) => c.id === kids[3].id);
    expect(retired).toMatchObject({ retired: true, removed: false }); // still carries May's figure

    const ins = r1.spreads.find((x) => x.expenseHead === 'Insurance');
    expect(Object.values(ins.byMonth)).toEqual([333.33, 333.33, 333.34]);
    const lic = r1.spreads.find((x) => x.expenseHead === 'Licence');
    expect(lic).toMatchObject({ active: false, status: 'paused', stoppedFromMonth: '2026-06' });
    expect(Object.keys(lic.byMonth).sort()).toEqual(['2026-04', '2026-05']);
    expect(Object.keys(lic.planned).length).toBe(12);

    expect(S.live.sitesWithoutContract.map((x) => x.code)).toEqual(['SCR-N']);
    expect(S.settings.margins).toEqual({ target: 12, warning: 8 });
    expect(S.user).toMatchObject({ isAdmin: true, role: 'P&L administrator' });
    expect(S.fyList[0]).toBe('2025-26');
    expect(S.fyList).toContain('2027-28');
  }, 60000);

  test('paged reads give the same screens when the server returns only a few rows per request', async () => {
    const full = toViewModel(await loadPnlSnapshot(createPnlReadApi(sa, opts)), { today: TODAY });
    const tiny = toViewModel(await loadPnlSnapshot(createPnlReadApi(pgliteSupabase(db, U.superAdmin, { maxRows: 3 }), opts)), { today: TODAY });
    expect(strip(tiny)).toEqual(strip(full));
  }, 120000);

  test('each user sees only their sites; no access means nothing is read', async () => {
    const fire = toViewModel(await loadPnlSnapshot(createPnlReadApi(pgliteSupabase(db, U.fireOnly), opts)), { today: TODAY });
    expect([...new Set(fire.sites.map((x) => x.code))]).toEqual(['SCR-F']); // granted B too, but limited to fire sites
    expect(fire.user.scope).toBe('Fire sites only');

    const viewer = toViewModel(await loadPnlSnapshot(createPnlReadApi(pgliteSupabase(db, U.viewer), opts)), { today: TODAY });
    expect(viewer.sites.map((x) => x.code)).toEqual(['SCR-R']);
    expect(Object.keys(viewer.figures)).toEqual([b1.id]);

    const spy = pgliteSupabase(db, U.outsider);
    const out = toViewModel(await loadPnlSnapshot(createPnlReadApi(spy, opts)), { today: TODAY });
    expect(out.live.noAccess).toBe(true);
    expect(out.sites).toEqual([]);
    expect(spy.calls.some((c) => c.select)).toBe(false);
  }, 60000);

  test('the loaded model is frozen: screen code cannot change a figure, site or setting', async () => {
    const S = deepFreeze(toViewModel(await loadPnlSnapshot(createPnlReadApi(sa, opts)), { today: TODAY }));
    expect(() => { S.figures[a1.id]['2026-04'].saleRevenue = 1; }).toThrow(TypeError);
    expect(() => { S.sites[0].components[0].estimate = 1; }).toThrow(TypeError);
    expect(() => { S.settings.margins.target = 1; }).toThrow(TypeError);
    expect(() => S.sites.push({})).toThrow(TypeError);
  });
});
