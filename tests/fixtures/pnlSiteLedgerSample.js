/** Small Site Ledger export used by the migration dry-run and runner tests. */
export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const SAMPLE = {
  sites: [
    { id: id(1), code: 'S1', name: 'Site one', work_order_no: 'WO-1', start: '2026-04', end: '2027-03', meta: { siteType: 'fire' } },
    { id: id(2), code: 'S2', name: 'Site two', work_order_no: null, start: null, end: null, meta: { siteType: 'shutdown', ocNumber: 'OC-2', estContractStart: '2026-05', estContractEnd: '2026-06' } },
  ],
  parents: [{ id: id(10), code: 'p', label: 'Manpower', sort: 1 }],
  children: [
    { id: id(20), code: 'a', label: 'Wages', parent: id(10), sort: 1 },
    { id: id(21), code: 'b', label: 'Wages', parent: id(10), sort: 2 },
    { id: id(22), code: 'c', label: 'Unused', parent: id(10), sort: 3 },
  ],
  structure: [{ site: id(1), parent: id(10), child: id(20), sort: 1 }, { site: id(2), parent: id(10), child: id(20), sort: 1 }],
  rev_heads: [{ id: id(30), code: 'saleRevenue', sign: 1 }, { id: id(31), code: 'creditNote', sign: -1 }, { id: id(32), code: 'esicBill', sign: 1 }],
  budgets: [{ id: id(40), site: id(1), eff: '2026-04', note: null }],
  budget_rev: [{ id: id(41), bv: id(40), head: id(30), amount: 1000 }, { id: id(42), bv: id(40), head: id(32), amount: -1 }],
  budget_exp: [{ id: id(43), bv: id(40), child: id(20), amount: 600.5 }],
  allocs: [{ id: id(50), site: id(1), child: id(20), total: 1000, start: '2026-04', months: 3, mode: 'fixed', note: 'PPE' }],
  periods: [
    { id: id(60), site: id(1), pk: '2026-04', notes: JSON.stringify({ reimbursements: [{ type: 'mwHike', label: 'MW hike', amount: 200 }, { type: 'other', label: '', amount: 100 }], creditNoteRemark: 'short', audit: { updatedBy: 'Tester', updatedAt: '2026-08-01T00:00:00Z' } }) },
    { id: id(61), site: id(2), pk: '2026-07', notes: 'plain note' },
  ],
  rev_lines: [
    { id: id(70), pe: id(60), head: id(30), amount: 5000.25 }, { id: id(71), pe: id(60), head: id(31), amount: 100 },
    { id: id(72), pe: id(60), head: id(32), amount: 300 }, { id: id(73), pe: id(61), head: id(30), amount: 10 },
  ],
  exp_lines: [
    { id: id(80), pe: id(60), child: id(20), amount: 2000.1 }, { id: id(81), pe: id(60), child: id(21), amount: 50 },
    { id: id(82), pe: id(61), child: id(20), amount: -7 },
  ],
  exp_zero_count: 3,
  settings: { target_margin: 12, warn_margin: 6 },
};

