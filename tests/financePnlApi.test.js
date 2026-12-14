/**
 * Phase 3 API layer (src/pages/finance/pl-redesign/api) against the real finance.pnl_* migrations
 * in PGlite, called through a supabase-js-shaped adapter as signed-in test users (RLS on).
 */
import { describe, test, expect, beforeAll } from 'vitest';
import { buildPnlDb, U, rowsAs } from './helpers/financePnlDb.js';
import { pgliteSupabase } from './helpers/pnlSupabaseAdapter.js';
import { createPnlApi } from '../src/pages/finance/pl-redesign/api/pnlApi.js';
import { ERROR_KINDS, PnlError, toPnlError, createPnlClient } from '../src/pages/finance/pl-redesign/api/client.js';

const opts = { retryDelayMs: 0 };

async function kindOf(promise) {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(PnlError);
    return e;
  }
  throw new Error('expected the call to fail');
}

describe('error mapping', { timeout: 60000 }, () => {
  test('P&L codes, permission, session and network errors map to kinds', () => {
    expect(toPnlError({ code: 'PL400', message: 'Sale revenue can have at most 2 decimals.', details: '{"field":"sale_revenue"}' }))
      .toMatchObject({ kind: 'validation', field: 'sale_revenue', message: 'Sale revenue can have at most 2 decimals.' });
    expect(toPnlError({ code: 'PL409', message: 'Changed by someone else.' }).kind).toBe('conflict');
    expect(toPnlError({ code: 'PL423', message: 'Closed.' }).kind).toBe('closed');
    expect(toPnlError({ code: 'PL404', message: 'Not found.' }).kind).toBe('not_found');
    expect(toPnlError({ code: '42501', message: 'permission denied for table pnl_sites' }))
      .toMatchObject({ kind: 'forbidden', message: 'You do not have permission to do this.' }); // raw DB text not shown
    expect(toPnlError({ code: 'PGRST301', message: 'JWT expired' }).kind).toBe('session_expired');
    expect(toPnlError(new TypeError('Failed to fetch')).kind).toBe('network');
    expect(toPnlError({ code: 'XX000', message: 'internal detail' }))
      .toMatchObject({ kind: 'unexpected', message: 'Something went wrong. Please try again.' });
  });

  test('select refuses anything that is not a finance.pnl_* relation', async () => {
    const c = createPnlClient({ schema: () => ({}) }, opts);
    await expect(c.select('sites')).rejects.toThrow(/Not a P&L relation/);
    await expect(c.select('period_entries')).rejects.toThrow(/Not a P&L relation/);
  });
});

describe('API layer on the real backend', { timeout: 60000 }, () => {
  let db;
  let sa; // Super Admin adapter
  let api;
  let site;
  let contract;
  let children;

  beforeAll(async () => {
    db = await buildPnlDb();
    sa = pgliteSupabase(db, U.superAdmin);
    api = createPnlApi(sa, opts);
  }, 120000);

  test('access and settings', async () => {
    expect(await api.access.me()).toEqual({ hasAccess: true, isAdmin: true, canCreateSites: true, siteTypeScope: null });
    const fire = await createPnlApi(pgliteSupabase(db, U.fireOnly), opts).access.me();
    expect(fire).toMatchObject({ hasAccess: true, isAdmin: false, siteTypeScope: ['fire'] });
    const outsider = await createPnlApi(pgliteSupabase(db, U.outsider), opts).access.me();
    expect(outsider.hasAccess).toBe(false);
    const s = await api.settings.get();
    // numeric comes back as text from PGlite and as a JSON number from PostgREST: screens always use Number()
    expect([Number(s.target_margin_pct), Number(s.warning_margin_pct), s.currency_code]).toEqual([12, 8, 'INR']);
  });

  test('site → contract → structure → budget → figures → reports', async () => {
    site = (await api.sites.create({ code: 'API-1', name: 'API Site', site_type: 'fire', client_name: 'Client' })).site;
    expect((await api.sites.list()).map((x) => x.code)).toContain('API-1');

    contract = (await api.contracts.create(site.id, { contract_no: 'C-API', start_month: '2026-04', end_month: '2027-03', contract_value: 1200000 })).contract;
    const comps = await api.components.list(contract.id);
    children = comps.filter((x) => x.parent_id);
    expect(comps.filter((x) => !x.parent_id).length).toBe(6);
    expect(children.length).toBeGreaterThan(0);

    let budgets = await api.budgets.list(contract.id);
    const draft = budgets.find((b) => b.status === 'draft');
    const saved = await api.budgets.saveDraft(contract.id, draft?.row_version ?? 0, {
      revenue: { sale: 100000, reimbursement: 5000, credit_note: 1000 },
      expenses: [{ component_id: children[0].id, monthly_amount: 50000 }],
    });
    await api.budgets.publish(saved.version.id, saved.version.row_version);
    budgets = await api.budgets.list(contract.id);
    const pub = budgets.find((b) => b.status === 'published');
    expect(pub.revenue_lines.length).toBe(3);
    expect(pub.expense_lines.map((e) => e.monthly_amount)).toEqual(['50000.00']);

    expect(await api.figures.get(contract.id, '2026-04')).toBeNull();
    const res = await api.figures.save(contract.id, '2026-04', 0, {
      sale_revenue: 100000, credit_note: 2000,
      reimbursements: [{ type: 'pf', amount: 3000 }],
      expenses: [{ component_id: children[0].id, amount: 55000.5 }],
    });
    expect(Number(res.totals.profit)).toBe(45999.5);
    const month = await api.figures.get(contract.id, '2026-04');
    expect(month.row_version).toBe(res.month.row_version);
    expect(month.revenue_lines.map((l) => l.line_type).sort()).toEqual(['credit_note', 'reimbursement', 'sale']);
    expect(month.expense_lines[0].amount).toBe('55000.50');

    const summary = await api.reports.monthSummary({ contractId: contract.id, from: '2026-04', to: '2026-06' });
    expect(summary.map((r) => r.period_key)).toEqual(['2026-04', '2026-05', '2026-06']);
    expect(summary[0]).toMatchObject({ revenue: '101000.00', expenses: '55000.50', profit: '45999.50', estimated_revenue: '104000.00' });
    const cm = await api.reports.componentMonth({ contractId: contract.id, from: '2026-04', to: '2026-04' });
    expect(cm.find((r) => r.component_id === children[0].id)).toMatchObject({ direct_expense: '55000.50', estimated_direct: '50000.00' });
  });

  test('a stale save is a conflict; bad input is a validation error with its field; nothing retried', async () => {
    const before = sa.calls.length;
    const stale = await kindOf(api.figures.save(contract.id, '2026-04', 0, { sale_revenue: 1 }));
    expect(stale.kind).toBe(ERROR_KINDS.conflict);
    const month = await api.figures.get(contract.id, '2026-04');
    const bad = await kindOf(api.figures.save(contract.id, '2026-04', month.row_version, { sale_revenue: 1.005 }));
    expect(bad.kind).toBe(ERROR_KINDS.validation);
    expect(bad.message).toMatch(/decimal/i);
    // 2 failed writes + 3 reads for get() — no extra attempts
    expect(sa.calls.slice(before).filter((c) => c.fn === 'pnl_save_monthly_figures').length).toBe(2);
  });

  test('a lost response is retried with the same request id and saves exactly once', async () => {
    const month = await api.figures.get(contract.id, '2026-04');
    sa.failNext('pnl_save_monthly_figures', 'after'); // committed, but the browser never hears back
    const res = await api.figures.save(contract.id, '2026-04', month.row_version, { sale_revenue: 120000 });
    const attempts = sa.calls.filter((c) => c.fn === 'pnl_save_monthly_figures').slice(-2);
    expect(attempts[0].args.p_request_id).toBe(attempts[1].args.p_request_id);
    expect(res.month.row_version).toBe(month.row_version + 1); // not +2
    const logged = await rowsAs(db, U.superAdmin, `SELECT count(*)::int n FROM finance.pnl_audit_log WHERE request_id = $1`, [attempts[0].args.p_request_id]);
    expect(logged[0].n).toBeGreaterThan(0);
  });

  test('a failure before the request reaches the server is retried and succeeds', async () => {
    const month = await api.figures.get(contract.id, '2026-04');
    sa.failNext('pnl_save_monthly_figures', 'before');
    const res = await api.figures.save(contract.id, '2026-04', month.row_version, { notes: 'retried' });
    expect(res.month.notes).toBe('retried');
  });

  test('network failures give up after the retry limit with kind network', async () => {
    const flaky = pgliteSupabase(db, U.superAdmin);
    const flakyApi = createPnlApi(flaky, { retryDelayMs: 0, retries: 2 });
    for (let i = 0; i < 3; i++) flaky.failNext('pnl_create_site', 'before');
    const e = await kindOf(flakyApi.sites.create({ code: 'NET-1', name: 'Never' }));
    expect(e.kind).toBe(ERROR_KINDS.network);
    expect(flaky.calls.filter((c) => c.fn === 'pnl_create_site').length).toBe(3);
  });

  test('closed months and permissions come back as their kinds', async () => {
    const month = await api.figures.get(contract.id, '2026-04');
    const closed = await api.figures.setStatus(contract.id, '2026-04', month.row_version, 'closed', 'month end');
    const e = await kindOf(api.figures.save(contract.id, '2026-04', closed.month.row_version, { sale_revenue: 1 }));
    expect(e.kind).toBe(ERROR_KINDS.closed);
    const reopenNoReason = await kindOf(api.figures.setStatus(contract.id, '2026-04', closed.month.row_version, 'open', null));
    expect(reopenNoReason.kind).toBe(ERROR_KINDS.validation);
    await api.figures.setStatus(contract.id, '2026-04', closed.month.row_version, 'open', 'correction');

    const outsider = createPnlApi(pgliteSupabase(db, U.outsider), opts);
    expect(await outsider.sites.list()).toEqual([]);
    expect((await kindOf(outsider.sites.create({ code: 'X', name: 'x' }))).kind).toBe(ERROR_KINDS.forbidden);
    expect((await kindOf(outsider.figures.save(contract.id, '2026-05', 0, { sale_revenue: 1 }))).kind).toBe(ERROR_KINDS.not_found);
  });

  test('per-site access and the fire scope are honoured through the API', async () => {
    const regular = (await api.sites.create({ code: 'API-R', name: 'Regular site', site_type: 'regular' })).site;
    await api.access.setSiteAccess(U.editor, site.id, 'edit');
    await api.access.setSiteAccess(U.fireOnly, regular.id, 'edit');

    const editor = createPnlApi(pgliteSupabase(db, U.editor), opts);
    expect((await editor.sites.list()).map((s) => s.code)).toEqual(['API-1']);
    expect((await editor.reports.monthSummary({ from: '2026-04', to: '2026-04' })).length).toBe(1);

    const fire = createPnlApi(pgliteSupabase(db, U.fireOnly), opts);
    expect(await fire.sites.list()).toEqual([]); // granted a regular site, but limited to fire sites
  });

  test('administrators see access; others cannot', async () => {
    const rows = await api.access.list();
    expect(rows.find((r) => r.user_id === U.editor)).toMatchObject({ has_page_key: true });
    const e = await kindOf(createPnlApi(pgliteSupabase(db, U.editor), opts).access.list());
    expect(e.kind).toBe(ERROR_KINDS.forbidden);
  });
});
