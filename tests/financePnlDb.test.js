/**
 * P&L module (finance.pnl_*) database tests on PGlite running the real migrations,
 * on top of the real Site Ledger finance migrations.
 */
import { describe, test, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildPnlDb, U, asUser, call, rid, expectCode, rowsAs } from './helpers/financePnlDb.js';

const j = (v) => JSON.stringify(v);
let db;
const S = {}; // ids created during setup

async function q(sql, params) {
  return (await db.query(sql, params)).rows;
}

beforeAll(async () => {
  db = await buildPnlDb();
  const a = await call(db, U.superAdmin, 'pnl_create_site', [rid(), j({ code: 'FIRE-1', name: 'Fire Site', site_type: 'fire', client_name: 'Client A' })]);
  const b = await call(db, U.superAdmin, 'pnl_create_site', [rid(), j({ code: 'REG-1', name: 'Regular Site', site_type: 'regular' })]);
  S.siteA = a.site.id;
  S.siteB = b.site.id;
  for (const [user, level] of [[U.editor, 'edit'], [U.editor2, 'edit'], [U.viewer, 'view'], [U.outsider, 'edit']]) {
    await call(db, U.superAdmin, 'pnl_set_site_access', [rid(), user, S.siteA, level]);
  }
  await call(db, U.superAdmin, 'pnl_set_access_grant', [rid(), U.fireOnly, 'all_sites_edit', null]);
  const c = await call(db, U.editor, 'pnl_create_contract', [rid(), S.siteA, j({ contract_no: 'C-2026', start_month: '2026-04', end_month: '2027-03', contract_value: 1200000 })]);
  S.contractA = c.contract.id;
  S.contractAVersion = c.contract.row_version;
  const kids = await q(`SELECT cc.id, l.name FROM finance.pnl_contract_components cc JOIN finance.pnl_component_library l ON l.id = cc.library_component_id
                        WHERE cc.contract_id = $1 AND cc.parent_id IS NOT NULL ORDER BY l.name`, [S.contractA]);
  S.kid = Object.fromEntries(kids.map((k) => [k.name, k.id]));
}, 120000);

describe('isolation from Site Ledger', { timeout: 60000 }, () => {
  test('Site Ledger data and privileges are unchanged', async () => {
    const pe = await q(`SELECT count(*)::int n FROM finance.period_entries`);
    const rl = await q(`SELECT amount::float a FROM finance.revenue_entry_lines`);
    expect(pe[0].n).toBe(1);
    expect(rl[0].a).toBe(100000);
    const priv = await q(`SELECT has_table_privilege('authenticated', 'finance.sites', 'INSERT') AS ins,
                                 has_table_privilege('authenticated', 'finance.period_entries', 'UPDATE') AS upd`);
    expect(priv[0]).toEqual({ ins: true, upd: true });
    expect((await q(`SELECT count(*)::int n FROM finance.sites`))[0].n).toBe(1);
  });

  test('every new object is a finance.pnl_* object', async () => {
    const rels = await q(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                          WHERE n.nspname = 'finance' AND c.relkind IN ('r','v','S','i') AND c.relname ILIKE '%pnl%' AND c.relname NOT LIKE 'pnl\\_%'`);
    expect(rels).toEqual([]);
    expect((await q(`SELECT count(*)::int n FROM pg_namespace WHERE nspname = 'profit_loss'`))[0].n).toBe(0);
  });

  test('authenticated cannot write pnl tables directly, even with finance default privileges', async () => {
    const priv = await q(`SELECT has_table_privilege('authenticated', 'finance.pnl_sites', 'INSERT') ins,
                                 has_table_privilege('authenticated', 'finance.pnl_monthly_figures', 'UPDATE') upd,
                                 has_table_privilege('authenticated', 'finance.pnl_audit_log', 'DELETE') del,
                                 has_table_privilege('anon', 'finance.pnl_sites', 'SELECT') anon_sel`);
    expect(priv[0]).toEqual({ ins: false, upd: false, del: false, anon_sel: false });
    await expect(asUser(db, U.superAdmin, `INSERT INTO finance.pnl_sites (code, name) VALUES ('X', 'X')`)).rejects.toThrow(/permission denied/);
  });

  test('internal helpers are not callable by users', async () => {
    await expect(asUser(db, U.superAdmin, `SELECT finance.pnl__money('1'::jsonb, 'x')`)).rejects.toThrow(/permission denied/);
  });
});

describe('access (RLS)', { timeout: 60000 }, () => {
  const visibleSites = async (uid) => (await rowsAs(db, uid, `SELECT code FROM finance.pnl_sites ORDER BY code`)).map((r) => r.code);

  test('administrators see every site', async () => {
    for (const uid of [U.superAdmin, U.superAdminPro, U.hod]) expect(await visibleSites(uid)).toEqual(['FIRE-1', 'REG-1']);
  });
  test('site users see only granted sites', async () => {
    expect(await visibleSites(U.editor)).toEqual(['FIRE-1']);
    expect(await visibleSites(U.viewer)).toEqual(['FIRE-1']);
  });
  test('fire-scoped all-sites user sees fire sites only', async () => {
    expect(await visibleSites(U.fireOnly)).toEqual(['FIRE-1']);
  });
  test('no page key, no profile, or module access without grants sees nothing', async () => {
    expect(await visibleSites(U.outsider)).toEqual([]);
    expect(await visibleSites(U.noProfile)).toEqual([]);
    expect(await visibleSites(U.financeModule)).toEqual([]);
    expect((await rowsAs(db, U.outsider, `SELECT count(*)::int n FROM finance.pnl_monthly_figures`))[0].n).toBe(0);
  });
  test('P&L access comes only from the pnl key, the pnl module, a grant or an administrator role', async () => {
    const access = async (uid) => (await rowsAs(db, uid, `SELECT finance.pnl_has_module_access() AS a`))[0].a;
    expect(await access(U.editor)).toBe(true); // pnl
    expect(await access(U.fireOnly)).toBe(true); // pnl + pnl.fire
    expect(await access(U.pnlModule)).toBe(true); // allowed_modules: pnl
    expect(await access(U.hod)).toBe(true);
    expect(await access(U.financeModule)).toBe(false); // Finance module alone: no P&L (W2)
    expect(await access(U.oldFinanceKey)).toBe(false); // finance.pnl keys no longer count (W1)
    expect(await access(U.outsider)).toBe(false); // finance.pl (Site Ledger key)
    expect(await access(U.noProfile)).toBe(false);
    for (const uid of [U.financeModule, U.oldFinanceKey, U.outsider]) {
      expect((await rowsAs(db, uid, `SELECT count(*)::int n FROM finance.pnl_component_library`))[0].n).toBe(0);
      expect((await rowsAs(db, uid, `SELECT count(*)::int n FROM finance.pnl_settings`))[0].n).toBe(0);
    }
    expect((await rowsAs(db, U.pnlModule, `SELECT count(*)::int n FROM finance.pnl_component_library`))[0].n).toBeGreaterThan(0);
    const scope = async (uid) => (await rowsAs(db, uid, `SELECT finance.pnl_site_type_scope() AS s`))[0].s;
    expect(await scope(U.fireOnly)).toEqual(['fire']);
    expect(await scope(U.editor)).toBeNull();
    expect(await scope(U.oldFinanceKey)).toBeNull();
  });

  test('the P&L key never makes a user a Site Ledger finance admin (production access rules)', async () => {
    // separate database with the Site Ledger / shared access functions exactly as production runs them
    const sldb = await buildPnlDb();
    await sldb.exec(readFileSync(new URL('./fixtures/siteLedgerProductionAccess.sql', import.meta.url), 'utf8'));
    const sl = async (uid) => (await rowsAs(sldb, uid, `SELECT finance.current_user_has_finance_admin() AS a`))[0].a;
    expect(await sl(U.editor)).toBe(false); // pnl
    expect(await sl(U.fireOnly)).toBe(false); // pnl + pnl.fire
    expect(await sl(U.pnlModule)).toBe(false); // allowed_modules: pnl
    expect(await sl(U.oldFinanceKey)).toBe(true); // why the finance.pnl key was dropped (W1)
    expect(await sl(U.outsider)).toBe(true); // finance.pl: Site Ledger's own key, unchanged
  }, 60000);

  test('pnl_list_access reports the pnl key', async () => {
    const rows = await rowsAs(db, U.superAdmin, `SELECT user_id, has_page_key FROM finance.pnl_list_access()`);
    const byId = Object.fromEntries(rows.map((r) => [r.user_id, r.has_page_key]));
    expect(byId[U.editor]).toBe(true);
    expect(byId[U.pnlModule]).toBe(true);
    expect(byId[U.oldFinanceKey]).toBe(false);
    expect(byId[U.financeModule]).toBe(false);
    await expect(asUser(db, U.editor, `SELECT * FROM finance.pnl_list_access()`)).rejects.toThrow(/Only administrators/);
  });

  test('write rights are enforced in the database', async () => {
    await expectCode(call(db, U.editor, 'pnl_create_site', [rid(), j({ code: 'E1', name: 'E' })]), 'PL403');
    await expectCode(call(db, U.fireOnly, 'pnl_create_site', [rid(), j({ code: 'R2', name: 'R', site_type: 'regular' })]), 'PL403');
    await expectCode(call(db, U.outsider, 'pnl_create_contract', [rid(), S.siteA, j({ contract_no: 'X', start_month: '2028-01', end_month: '2028-12' })]), 'PL404');
    await expectCode(call(db, U.viewer, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-04', 0, j({ sale_revenue: 1 })]), 'PL403');
    await expectCode(call(db, U.editor, 'pnl_set_site_access', [rid(), U.viewer, S.siteA, 'edit']), 'PL403');
    const f = await call(db, U.fireOnly, 'pnl_create_site', [rid(), j({ code: 'FIRE-2', name: 'Fire Two', site_type: 'fire' })]);
    expect(f.site.site_type).toBe('fire');
  });
});

describe('contracts and structure', { timeout: 60000 }, () => {
  test('a new contract gets the default structure and an empty draft estimate', async () => {
    const counts = await q(`SELECT count(*) FILTER (WHERE parent_id IS NULL)::int parents, count(*) FILTER (WHERE parent_id IS NOT NULL)::int kids
                            FROM finance.pnl_contract_components WHERE contract_id = $1`, [S.contractA]);
    expect(counts[0]).toEqual({ parents: 6, kids: 20 });
    const v = await q(`SELECT status, effective_from_month::text m FROM finance.pnl_budget_versions WHERE contract_id = $1`, [S.contractA]);
    expect(v).toEqual([{ status: 'draft', m: '2026-04-01' }]);
  });

  test('overlapping contracts and bad periods are rejected', async () => {
    await expectCode(call(db, U.editor, 'pnl_create_contract', [rid(), S.siteA, j({ contract_no: 'C-OVL', start_month: '2026-10', end_month: '2027-06' })]), 'PL400');
    await expectCode(call(db, U.editor, 'pnl_create_contract', [rid(), S.siteA, j({ contract_no: 'C-BAD', start_month: '2028-05', end_month: '2028-01' })]), 'PL400');
  });

  test('reorder works within a parent and is refused across parents', async () => {
    const [p] = await q(`SELECT id FROM finance.pnl_contract_components WHERE contract_id = $1 AND parent_id IS NULL ORDER BY sort_order LIMIT 1`, [S.contractA]);
    const kids = await q(`SELECT id FROM finance.pnl_contract_components WHERE parent_id = $1 ORDER BY sort_order`, [p.id]);
    const version = (await q(`SELECT row_version FROM finance.pnl_contracts WHERE id = $1`, [S.contractA]))[0].row_version;
    const reversed = kids.map((k) => k.id).reverse();
    const r = await call(db, U.editor, 'pnl_reorder_contract_components', [rid(), S.contractA, version, `{${reversed.join(',')}}`]);
    const now = await q(`SELECT id FROM finance.pnl_contract_components WHERE parent_id = $1 ORDER BY sort_order`, [p.id]);
    expect(now.map((k) => k.id)).toEqual(reversed);
    await expectCode(call(db, U.editor, 'pnl_reorder_contract_components', [rid(), S.contractA, r.contract_version, `{${reversed[0]},${p.id}}`]), 'PL400');
    // stale structure version
    await expectCode(call(db, U.editor, 'pnl_reorder_contract_components', [rid(), S.contractA, version, `{${reversed.join(',')}}`]), 'PL409');
  });
});

describe('budgets', { timeout: 60000 }, () => {
  test('draft, publish, and a later version takes over from its month', async () => {
    const d = await call(db, U.editor, 'pnl_save_budget_draft', [rid(), S.contractA, 1, j({
      revenue: { sale: 100000, reimbursement: 5000, credit_note: 1000 },
      expenses: [{ component_id: S.kid['Gross Salary'], monthly_amount: 50000 }, { component_id: S.kid['House Rent'], monthly_amount: 10000, remarks: 'flat' }],
    })]);
    await call(db, U.editor, 'pnl_publish_budget_version', [rid(), d.version.id, d.version.row_version]);
    // a new draft that may not start before the contract's first published version… then mid-contract
    const d2 = await call(db, U.editor, 'pnl_save_budget_draft', [rid(), S.contractA, 0, j({
      effective_from_month: '2026-10', revenue: { sale: 120000 }, expenses: [{ component_id: S.kid['Gross Salary'], monthly_amount: 60000 }],
    })]);
    await call(db, U.editor, 'pnl_publish_budget_version', [rid(), d2.version.id, d2.version.row_version]);
    const rows = await rowsAs(db, U.editor, `SELECT period_key, budget_version_no, estimated_revenue::float er, estimated_direct::float ed
                                              FROM finance.pnl_month_summary WHERE contract_id = $1 AND period_key IN ('2026-09','2026-10') ORDER BY 1`, [S.contractA]);
    expect(rows).toEqual([
      { period_key: '2026-09', budget_version_no: 1, er: 104000, ed: 60000 },
      { period_key: '2026-10', budget_version_no: 2, er: 120000, ed: 60000 },
    ]);
  });

  test('published versions cannot be edited', async () => {
    await expect(db.query(`UPDATE finance.pnl_budget_expense_lines SET monthly_amount = 1`)).rejects.toThrow(/cannot be changed/);
  });
});

describe('monthly figures', { timeout: 60000 }, () => {
  let version;
  test('save computes revenue, expenses, profit and margin (Site Ledger rules)', async () => {
    const r = await call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-04', 0, j({
      sale_revenue: 100000, credit_note: 2000,
      reimbursements: [{ type: 'pf', amount: 3000 }, { type: 'other', label: 'Night shift', amount: 1000 }],
      expenses: [{ component_id: S.kid['Gross Salary'], amount: 55000.5 }, { component_id: S.kid['House Rent'], amount: 10000 }],
    })]);
    version = r.month.row_version;
    expect(r.totals).toMatchObject({ revenue: 102000, direct: 65000.5, amortized: 0, expenses: 65000.5, profit: 36999.5 });
    expect(Number(r.totals.margin_pct)).toBeCloseTo(36.2740, 3);
  });

  test('a retried request is answered without writing twice', async () => {
    const id = rid();
    const args = [id, S.contractA, '2026-04', version, j({ sale_revenue: 110000 })];
    const first = await call(db, U.editor, 'pnl_save_monthly_figures', args);
    const again = await call(db, U.editor, 'pnl_save_monthly_figures', args);
    expect(first.replayed).toBe(false);
    expect(again.replayed).toBe(true);
    expect(again.month.row_version).toBe(first.month.row_version);
    version = first.month.row_version;
    const rv = await q(`SELECT row_version FROM finance.pnl_monthly_figures WHERE contract_id = $1 AND period_month = '2026-04-01'`, [S.contractA]);
    expect(rv[0].row_version).toBe(version);
  });

  test('a stale save is refused and nothing is overwritten', async () => {
    await call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-04', version, j({ sale_revenue: 120000 })]);
    const err = await expectCode(call(db, U.editor2, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-04', version, j({ sale_revenue: 1 })]), 'PL409');
    expect(err.message).toMatch(/Editor One/);
    const sale = await q(`SELECT rl.amount::float a FROM finance.pnl_revenue_lines rl JOIN finance.pnl_monthly_figures mf ON mf.id = rl.monthly_figure_id
                          WHERE mf.contract_id = $1 AND mf.period_month = '2026-04-01' AND rl.line_type = 'sale'`, [S.contractA]);
    expect(sale[0].a).toBe(120000);
  });

  test('two first saves of the same month: the second is refused', async () => {
    await call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-05', 0, j({ sale_revenue: 5 })]);
    await expectCode(call(db, U.editor2, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-05', 0, j({ sale_revenue: 6 })]), 'PL409');
    const n = await q(`SELECT count(*)::int n FROM finance.pnl_monthly_figures WHERE contract_id = $1 AND period_month = '2026-05-01'`, [S.contractA]);
    expect(n[0].n).toBe(1);
    await expect(db.query(`INSERT INTO finance.pnl_monthly_figures (contract_id, period_month) VALUES ($1, '2026-05-01')`, [S.contractA])).rejects.toThrow(/duplicate key/);
  });

  test('invalid amounts and months are rejected', async () => {
    await expectCode(call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-06', 0, j({ sale_revenue: 1.005 })]), 'PL400');
    await expectCode(call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-06', 0, j({ sale_revenue: -1 })]), 'PL400');
    await expectCode(call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2027-04', 0, j({ sale_revenue: 1 })]), 'PL400');
    await expectCode(call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-06', 0, j({ reimbursements: [{ type: 'other', amount: 5 }] })]), 'PL400');
    const n = await q(`SELECT count(*)::int n FROM finance.pnl_monthly_figures WHERE period_month = '2026-06-01'`);
    expect(n[0].n).toBe(0); // nothing half-saved
  });
});

describe('amortization', { timeout: 60000 }, () => {
  let schedule;
  test('installments are rounded to the paisa and sum exactly to the total', async () => {
    const r = await call(db, U.editor, 'pnl_save_amortization_schedule', [rid(), S.contractA, null, null, j({
      component_id: S.kid['Uniform / PPE'], description: 'Uniform issue', total_amount: 1000, start_month: '2026-06', months: 3,
    })]);
    schedule = r.schedule;
    const inst = await q(`SELECT period_month::text m, amount::text a FROM finance.pnl_amortization_installments WHERE schedule_id = $1 ORDER BY 1`, [schedule.id]);
    expect(inst).toEqual([{ m: '2026-06-01', a: '333.33' }, { m: '2026-07-01', a: '333.33' }, { m: '2026-08-01', a: '333.34' }]);
    const sum = await rowsAs(db, U.editor, `SELECT amortized_expenses::text a FROM finance.pnl_month_summary WHERE contract_id = $1 AND period_key = '2026-08'`, [S.contractA]);
    expect(sum[0].a).toBe('333.34');
  });

  test('pausing stops later months only', async () => {
    await call(db, U.editor, 'pnl_set_amortization_status', [rid(), schedule.id, schedule.row_version, 'paused', '2026-07']);
    const rows = await rowsAs(db, U.editor, `SELECT period_key, amortized_expenses::float a FROM finance.pnl_month_summary
                                              WHERE contract_id = $1 AND period_key IN ('2026-06','2026-07') ORDER BY 1`, [S.contractA]);
    expect(rows).toEqual([{ period_key: '2026-06', a: 333.33 }, { period_key: '2026-07', a: 0 }]);
  });

  test('remaining mode runs to the contract end', async () => {
    const r = await call(db, U.editor, 'pnl_save_amortization_schedule', [rid(), S.contractA, null, null, j({
      component_id: S.kid['House Rent'], description: 'Deposit', total_amount: 900, start_month: '2026-07', mode: 'remaining',
    })]);
    expect(r.schedule.months).toBe(9);
  });
});

describe('closed months', { timeout: 60000 }, () => {
  let monthVersion;
  test('only administrators close months; closed months reject changes', async () => {
    monthVersion = (await q(`SELECT row_version FROM finance.pnl_monthly_figures WHERE contract_id = $1 AND period_month = '2026-04-01'`, [S.contractA]))[0].row_version;
    await expectCode(call(db, U.editor, 'pnl_set_month_status', [rid(), S.contractA, '2026-04', monthVersion, 'closed', null]), 'PL403');
    const r = await call(db, U.hod, 'pnl_set_month_status', [rid(), S.contractA, '2026-04', monthVersion, 'closed', 'Books closed']);
    monthVersion = r.month.row_version;
    await expectCode(call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-04', monthVersion, j({ sale_revenue: 1 })]), 'PL423');
    await expectCode(call(db, U.editor, 'pnl_save_amortization_schedule', [rid(), S.contractA, null, null, j({
      component_id: S.kid['Bonus'], description: 'Back-dated', total_amount: 100, start_month: '2026-04', months: 2 })]), 'PL423');
  });
  test('reopening needs a reason', async () => {
    await expectCode(call(db, U.superAdmin, 'pnl_set_month_status', [rid(), S.contractA, '2026-04', monthVersion, 'open', null]), 'PL400');
    const r = await call(db, U.superAdmin, 'pnl_set_month_status', [rid(), S.contractA, '2026-04', monthVersion, 'open', 'Correction']);
    expect(r.month.status).toBe('open');
  });
});

describe('retire keeps history', { timeout: 60000 }, () => {
  test('a retired component keeps its saved amounts but takes no new ones', async () => {
    const version = (await q(`SELECT row_version FROM finance.pnl_contracts WHERE id = $1`, [S.contractA]))[0].row_version;
    await call(db, U.editor, 'pnl_set_contract_component_status', [rid(), S.kid['House Rent'], version, 'retired']);
    const hist = await rowsAs(db, U.editor, `SELECT direct_expense::float d FROM finance.pnl_component_month WHERE component_id = $1 AND period_key = '2026-04'`, [S.kid['House Rent']]);
    expect(hist).toEqual([{ d: 10000 }]);
    await expectCode(call(db, U.editor, 'pnl_save_monthly_figures', [rid(), S.contractA, '2026-09', 0, j({ expenses: [{ component_id: S.kid['House Rent'], amount: 1 }] })]), 'PL400');
  });
});

describe('audit trail', { timeout: 60000 }, () => {
  test('changes are recorded with who and which request', async () => {
    const rows = await q(`SELECT DISTINCT entity FROM finance.pnl_audit_log`);
    const entities = rows.map((r) => r.entity);
    for (const e of ['pnl_sites', 'pnl_contracts', 'pnl_monthly_figures', 'pnl_revenue_lines', 'pnl_expense_lines', 'pnl_budget_versions', 'pnl_amortization_schedules']) {
      expect(entities).toContain(e);
    }
    const last = await q(`SELECT actor_name, request_id FROM finance.pnl_audit_log WHERE entity = 'pnl_monthly_figures' ORDER BY id DESC LIMIT 1`);
    expect(last[0].actor_name).toBeTruthy();
    expect(last[0].request_id).toBeTruthy();
  });
  test('audit rows cannot be changed or deleted, even by the database owner', async () => {
    await expect(db.query(`UPDATE finance.pnl_audit_log SET note = 'x'`)).rejects.toThrow(/cannot be changed/);
    await expect(db.query(`DELETE FROM finance.pnl_audit_log`)).rejects.toThrow(/cannot be changed/);
    await expect(asUser(db, U.superAdmin, `DELETE FROM finance.pnl_audit_log`)).rejects.toThrow(/permission denied/);
  });
  test('site users see audit of their sites only', async () => {
    const other = await rowsAs(db, U.editor, `SELECT count(*)::int n FROM finance.pnl_audit_log WHERE site_id IS DISTINCT FROM $1`, [S.siteA]);
    expect(other[0].n).toBe(0);
  });
});

describe('renewal', { timeout: 60000 }, () => {
  test('copies the active structure and the latest estimate as a draft', async () => {
    const version = (await q(`SELECT row_version FROM finance.pnl_contracts WHERE id = $1`, [S.contractA]))[0].row_version;
    const r = await call(db, U.editor, 'pnl_renew_contract', [rid(), S.contractA, version, j({ contract_no: 'C-2027', end_month: '2028-03' })]);
    expect(r.contract.start_month).toBe('2027-04-01');
    const kids = await q(`SELECT count(*)::int n FROM finance.pnl_contract_components WHERE contract_id = $1 AND parent_id IS NOT NULL`, [r.contract.id]);
    expect(kids[0].n).toBe(19); // House Rent was retired
    const draft = await q(`SELECT bv.status, (SELECT monthly_amount::float FROM finance.pnl_budget_revenue_lines WHERE budget_version_id = bv.id AND line_type = 'sale') sale
                           FROM finance.pnl_budget_versions bv WHERE contract_id = $1`, [r.contract.id]);
    expect(draft).toEqual([{ status: 'draft', sale: 120000 }]);
    const old = await q(`SELECT status FROM finance.pnl_contracts WHERE id = $1`, [S.contractA]);
    expect(old[0].status).toBe('completed');
  });
});

describe('settings', { timeout: 60000 }, () => {
  test('administrators only, validated, versioned', async () => {
    await expectCode(call(db, U.editor, 'pnl_update_settings', [rid(), 1, j({ target_margin_pct: 15 })]), 'PL403');
    await expectCode(call(db, U.superAdmin, 'pnl_update_settings', [rid(), 1, j({ target_margin_pct: 5 })]), 'PL400');
    const r = await call(db, U.superAdmin, 'pnl_update_settings', [rid(), 1, j({ target_margin_pct: 15, warning_margin_pct: 9 })]);
    expect(Number(r.settings.target_margin_pct)).toBe(15);
    await expectCode(call(db, U.superAdmin, 'pnl_update_settings', [rid(), 1, j({ target_margin_pct: 16 })]), 'PL409');
  });
});
