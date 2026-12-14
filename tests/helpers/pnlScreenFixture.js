/**
 * Shared P&L screen fixture (PGlite, real migrations): two fire / regular sites with contracts,
 * two budget versions, spreads (one paused), saved and closed months, a retired component with
 * figures, a renewal, a site without a contract, and per-site access for the fire-only and
 * viewer test users. Written only through the full API, inside PGlite.
 */
import { buildPnlDb, U } from './financePnlDb.js';
import { pgliteSupabase } from './pnlSupabaseAdapter.js';
import { createPnlApi } from '../../src/pages/finance/pl-redesign/api/pnlApi.js';

export async function buildScreenFixture(opts = { retryDelayMs: 0 }) {
  let db, sa, api, siteA, siteB, a1, a2, b1, kids;
  const draftVersion = async (id) => (await api.budgets.list(id)).find((b) => b.status === 'draft')?.row_version ?? 0;
  const contractVersion = async (id) => (await api.contracts.list()).find((c) => c.id === id).row_version;
  db = await buildPnlDb();
  sa = pgliteSupabase(db, U.superAdmin);
  api = createPnlApi(sa, opts);

  siteA = (await api.sites.create({ code: 'SCR-F', name: 'Alpha Fire', site_type: 'fire', client_name: 'Client A' })).site;
  siteB = (await api.sites.create({ code: 'SCR-R', name: 'Beta Regular', site_type: 'regular' })).site;
  await api.sites.create({ code: 'SCR-N', name: 'No Contract', site_type: 'fire' });

  a1 = (await api.contracts.create(siteA.id, { contract_no: 'A-1', start_month: '2026-04', end_month: '2027-03', contract_value: 1500000 })).contract;
  b1 = (await api.contracts.create(siteB.id, { contract_no: 'B-1', start_month: '2026-01', end_month: '2026-12', contract_value: 600000 })).contract;
  kids = (await api.components.list(a1.id)).filter((c) => c.parent_id);

  // budget v1 from April, v2 from July
  let d = await api.budgets.saveDraft(a1.id, await draftVersion(a1.id), {
    effective_from_month: '2026-04',
    revenue: { sale: 100000, reimbursement: 5000, credit_note: 1000 },
    expenses: [{ component_id: kids[0].id, monthly_amount: 50000, remarks: 'base' }, { component_id: kids[1].id, monthly_amount: 20000 }],
  });
  await api.budgets.publish(d.version.id, d.version.row_version);
  d = await api.budgets.saveDraft(a1.id, await draftVersion(a1.id), {
    effective_from_month: '2026-07',
    revenue: { sale: 120000, reimbursement: 5000, credit_note: 0 },
    expenses: [{ component_id: kids[0].id, monthly_amount: 60000, remarks: 'revised' }, { component_id: kids[1].id, monthly_amount: 25000 }, { component_id: kids[3].id, monthly_amount: 700 }],
  });
  await api.budgets.publish(d.version.id, d.version.row_version);

  // spreads: one with rounding, one paused from June
  await api.amortization.save(a1.id, null, null, { component_id: kids[2].id, description: 'Insurance', total_amount: 1000, start_month: '2026-04', months: 3, mode: 'fixed' });
  const sp = (await api.amortization.save(a1.id, null, null, { component_id: kids[0].id, description: 'Licence', total_amount: 12000, start_month: '2026-04', months: 12, mode: 'fixed' })).schedule;
  await api.amortization.setStatus(sp.id, sp.row_version, 'paused', '2026-06');

  // figures: April (closed), May (with a component later retired)
  const apr = await api.figures.save(a1.id, '2026-04', 0, {
    sale_revenue: 100000, credit_note: 2000,
    reimbursements: [{ type: 'pf', amount: 3000 }, { type: 'other', amount: 1500, label: 'Uniform recovery' }],
    expenses: [{ component_id: kids[0].id, amount: 55000.5, remarks: 'over' }, { component_id: kids[1].id, amount: 19000 }],
  });
  await api.figures.setStatus(a1.id, '2026-04', apr.month.row_version, 'closed', 'month end');
  await api.figures.save(a1.id, '2026-05', 0, { sale_revenue: 90000, expenses: [{ component_id: kids[3].id, amount: 1000 }, { component_id: kids[1].id, amount: 21000 }] });
  await api.components.setStatus(kids[3].id, await contractVersion(a1.id), 'retired');

  await api.figures.save(b1.id, '2026-03', 0, { sale_revenue: 40000, expenses: [] });

  a2 = (await api.contracts.renew(a1.id, await contractVersion(a1.id), { contract_no: 'A-2', end_month: '2028-03' })).contract;

  await api.access.setSiteAccess(U.fireOnly, siteA.id, 'view');
  await api.access.setSiteAccess(U.fireOnly, siteB.id, 'view');
  await api.access.setSiteAccess(U.viewer, siteB.id, 'view');
  return { db, sa, api, siteA, siteB, a1, a2, b1, kids };
}
