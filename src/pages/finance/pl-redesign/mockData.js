/**
 * P&L Redesign prototype — MOCK DATA ONLY.
 *
 * Everything in this file is static demo data for the redesigned P&L frontend.
 * None of it is read from or written to Supabase / the ERP backend, and none of
 * it reflects real sites, contracts, or financial figures.
 */

export const MOCK_DATA_NOTICE =
  "Prototype with mock data. Nothing on these pages is read from or saved to the ERP database.";

export const STORAGE_KEY = "erp_pl_redesign_prototype_v1";

export const FY_LIST = ["2024-25", "2025-26", "2026-27"];
export const MONTH_LABELS = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"];
export const REIMB_TYPES = ["PF", "ESIC", "Impact of M.W. Hike on Salary", "NH/PH", "Gratuity", "Bonus", "Arrears", "Other"];
export const SITE_STATUSES = ["Active", "On Hold", "Completed", "Draft"];
export const SITE_TYPES = ["Fire Safety", "Industrial Safety", "Facility Services"];

let seq = 0;
export const uid = (p = "id") => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function defaultUI() {
  return {
    view: "dashboard",
    siteSetup: { selectedSiteId: null, search: "", status: "All" },
    enterFigures: { siteId: null, fy: "2025-26", month: "2025-04", view: "monthly" },
    reports: { preset: "portfolio", siteId: null, fy: "2025-26", fromMonth: "2025-04", toMonth: "2025-06" },
    collapsed: {},
    dirty: false,
    lastSaved: null,
    saving: false,
  };
}

export const defaultSettings = () => ({ margins: { target: 12, warning: 8 } });

export const defaultUser = () => ({
  name: "Demo User",
  initials: "DU",
  title: "Finance Manager",
  role: "Super Admin",
  scope: "All sites",
  permissions: ["finance", "finance_pl", "fire_safety", "site_access", "super_admin"],
});

function comps(siteKey, tree) {
  const out = [];
  tree.forEach((p, pi) => {
    const pid = `${siteKey}_p${pi + 1}`;
    out.push({ id: pid, name: p.name, parentId: null, order: pi + 1, estimate: p.estimate || 0, remarks: p.remarks || "" });
    (p.children || []).forEach((ch, ci) => {
      out.push({ id: `${pid}_c${ci + 1}`, name: ch.name, parentId: pid, order: ci + 1, estimate: ch.estimate || 0, remarks: ch.remarks || "" });
    });
  });
  return out;
}

function leafOf(site) {
  return site.components.filter((c) => !c.removed && !site.components.some((x) => !x.removed && x.parentId === c.id));
}

export function seedState() {
  const sites = [
    {
      id: "site_sky", name: "Skyline Residency", code: "SKY-PUN-01",
      siteGroup: "skyline", version: 1, siteType: "Fire Safety",
      client: "Skyline Developers Pvt Ltd", contractNo: "CTR-2025-001",
      contractDate: "2025-04-01", contractStart: "2025-04-01", contractEnd: "2026-03-31",
      location: "Pune, Maharashtra", status: "Active",
      contractValue: 8500000, estimatedRevenue: 9000000,
      active: true, budgetVersion: 2,
      budgetHistory: [
        { version: 1, createdAt: "2025-04-02T10:00:00", effectiveFrom: "2025-04", totalBudget: 3950000, estimatedRevenue: 9000000, notes: "Initial contract estimate" },
        { version: 2, createdAt: "2025-05-15T14:30:00", effectiveFrom: "2025-05", totalBudget: 3950000, estimatedRevenue: 9000000, notes: "Reviewed with PM — no change" },
      ],
      spreads: [
        { id: "sp_sky1", expenseHead: "Insurance Premium", componentName: "Insurance Premium", totalAmount: 120000, startMonth: "2025-04", months: 12, active: true, notes: "Annual policy amortized" },
        { id: "sp_sky2", expenseHead: "Software Licence", componentName: "Software Licence", totalAmount: 60000, startMonth: "2025-05", months: 6, active: true, notes: "ERP licence allocation" },
      ],
      components: comps("sky", [
        { name: "Manpower Costs", remarks: "Core salary & benefits", children: [
          { name: "Salary", estimate: 2400000, remarks: "Site staff" },
          { name: "PF", estimate: 180000, remarks: "Employer contribution" },
          { name: "ESIC", estimate: 60000 },
          { name: "Gratuity", estimate: 80000 },
          { name: "Bonus", estimate: 120000, remarks: "Statutory bonus" },
        ] },
        { name: "Facilities & Utilities", children: [
          { name: "House Rent", estimate: 480000, remarks: "Site office" },
          { name: "Electricity", estimate: 120000 },
          { name: "Water", estimate: 30000 },
          { name: "Insurance Premium", estimate: 120000, remarks: "Annual policy — spread over 12 months" },
          { name: "Software Licence", estimate: 60000, remarks: "ERP licence — spread over 6 months" },
        ] },
        { name: "Vehicle & Travel", children: [
          { name: "Vehicle Maintenance", estimate: 96000 },
          { name: "Fuel", estimate: 144000 },
          { name: "Travel & Conveyance", estimate: 72000 },
        ] },
        { name: "Safety & Compliance", children: [
          { name: "Safety Training", estimate: 80000 },
          { name: "PPE & Uniforms", estimate: 60000 },
          { name: "Fire Equipment Maintenance", estimate: 180000 },
          { name: "Audit Fees", estimate: 40000 },
        ] },
        { name: "Administrative Costs", children: [
          { name: "Office Supplies", estimate: 36000 },
          { name: "Communication", estimate: 24000 },
          { name: "Professional Fees", estimate: 60000 },
        ] },
      ]),
    },
    {
      id: "site_mall", name: "Metro Mall", code: "MML-BLR-02",
      siteGroup: "metro-mall", version: 1, siteType: "Fire Safety",
      client: "Metro Retail Infra LLP", contractNo: "CTR-2025-002",
      contractDate: "2025-05-12", contractStart: "2025-05-01", contractEnd: "2026-04-30",
      location: "Bengaluru, Karnataka", status: "Active",
      contractValue: 5400000, estimatedRevenue: 5700000,
      active: true, budgetVersion: 1,
      budgetHistory: [{ version: 1, createdAt: "2025-05-13T09:15:00", effectiveFrom: "2025-05", totalBudget: 2150000, estimatedRevenue: 5700000, notes: "Initial" }],
      spreads: [
        { id: "sp_mall1", expenseHead: "Insurance Premium", componentName: "Insurance Premium", totalAmount: 90000, startMonth: "2025-05", months: 12, active: true, notes: "" },
        { id: "sp_mall2", expenseHead: "House Rent", componentName: "House Rent", totalAmount: 180000, startMonth: "2025-05", months: 9, active: true, notes: "Temporary office" },
      ],
      components: comps("mall", [
        { name: "Manpower Costs", children: [
          { name: "Salary", estimate: 1200000 },
          { name: "PF", estimate: 90000 },
          { name: "ESIC", estimate: 30000 },
        ] },
        { name: "Facilities & Utilities", children: [
          { name: "House Rent", estimate: 240000, remarks: "Site office" },
          { name: "Insurance Premium", estimate: 90000, remarks: "Annual policy" },
          { name: "Electricity", estimate: 72000 },
        ] },
        { name: "Safety & Compliance", children: [
          { name: "Safety Training", estimate: 40000 },
          { name: "PPE & Uniforms", estimate: 30000 },
        ] },
        { name: "Administrative Costs", children: [
          { name: "Office Supplies", estimate: 18000 },
          { name: "Professional Fees", estimate: 30000 },
        ] },
      ]),
    },
    {
      id: "site_tech", name: "Tech Park Phase II", code: "TPK-HYD-07",
      siteGroup: "tech-park", version: 2, siteType: "Industrial Safety",
      client: "Deccan Tech Parks Ltd", contractNo: "CTR-2024-014",
      contractDate: "2024-11-20", contractStart: "2024-11-01", contractEnd: "2025-10-31",
      location: "Hyderabad, Telangana", status: "On Hold",
      contractValue: 6800000, estimatedRevenue: 7200000,
      active: true, budgetVersion: 3,
      budgetHistory: [
        { version: 1, createdAt: "2024-11-22T11:00:00", effectiveFrom: "2024-11", totalBudget: 2900000, estimatedRevenue: 7200000, notes: "Original" },
        { version: 2, createdAt: "2025-01-10T16:45:00", effectiveFrom: "2025-01", totalBudget: 2950000, estimatedRevenue: 7200000, notes: "Added pressure switch" },
        { version: 3, createdAt: "2025-02-20T10:30:00", effectiveFrom: "2025-02", totalBudget: 3000000, estimatedRevenue: 7200000, notes: "Price revision" },
      ],
      spreads: [
        { id: "sp_tech1", expenseHead: "Insurance Premium", componentName: "Insurance Premium", totalAmount: 150000, startMonth: "2024-12", months: 12, active: true, notes: "" },
      ],
      components: comps("tech", [
        { name: "Manpower Costs", children: [
          { name: "Salary", estimate: 1800000 },
          { name: "PF", estimate: 135000 },
        ] },
        { name: "Facilities & Utilities", children: [
          { name: "House Rent", estimate: 360000 },
          { name: "Insurance Premium", estimate: 150000 },
        ] },
        { name: "Safety & Compliance", children: [
          { name: "Fire Equipment Maintenance", estimate: 240000 },
          { name: "Audit Fees", estimate: 30000 },
        ] },
        { name: "Administrative Costs", children: [{ name: "Office Supplies", estimate: 24000 }] },
      ]),
    },
    {
      id: "site_hosp", name: "Hospital Complex", code: "HSP-CHN-03",
      siteGroup: "hospital", version: 1, siteType: "Facility Services",
      client: "Carewell Hospitals Trust", contractNo: "CTR-2023-008",
      contractDate: "2023-08-05", contractStart: "2023-08-01", contractEnd: "2025-03-31",
      location: "Chennai, Tamil Nadu", status: "Completed",
      contractValue: 4950000, estimatedRevenue: 5200000,
      active: true, budgetVersion: 1,
      budgetHistory: [{ version: 1, createdAt: "2023-08-06T12:00:00", effectiveFrom: "2023-08", totalBudget: 1750000, estimatedRevenue: 5200000, notes: "Final" }],
      spreads: [],
      components: comps("hosp", [
        { name: "Manpower Costs", children: [
          { name: "Salary", estimate: 1200000 },
          { name: "PF", estimate: 90000 },
          { name: "ESIC", estimate: 30000 },
        ] },
        { name: "Facilities & Utilities", children: [
          { name: "House Rent", estimate: 240000 },
          { name: "Electricity", estimate: 60000 },
        ] },
        { name: "Safety & Compliance", children: [{ name: "Fire Equipment Maintenance", estimate: 100000 }] },
        { name: "Administrative Costs", children: [{ name: "Professional Fees", estimate: 30000 }] },
      ]),
    },
  ];

  /* Component library + link spreads to their child head */
  const libMap = new Map();
  sites.forEach((s) => {
    s.components.forEach((c) => {
      const key = c.name.toLowerCase();
      if (!libMap.has(key)) libMap.set(key, { id: `lib_${libMap.size + 1}`, name: c.name });
      c.libId = libMap.get(key).id;
    });
    s.spreads.forEach((sp) => {
      const c = s.components.find((x) => x.name === sp.componentName && x.parentId);
      if (c) sp.componentId = c.id;
    });
  });

  /* Mock figures for Apr / May / Jun 2025 */
  const figures = {};
  const seedMonths = ["2025-04", "2025-05", "2025-06"];
  sites.forEach((site) => {
    figures[site.id] = {};
    seedMonths.forEach((mk, idx) => {
      const actuals = {};
      let total = 0;
      leafOf(site).forEach((c) => {
        const val = Math.round(((Number(c.estimate) || 0) / 12) * [1, 0.93, 1.12][idx] / 500) * 500;
        actuals[c.id] = val;
        total += val;
      });
      const reimbursements = [
        { id: `${site.id}_${mk}_r1`, type: "PF", amount: 18500 },
        { id: `${site.id}_${mk}_r2`, type: "ESIC", amount: 6200 },
      ];
      if (idx === 2) reimbursements.push({ id: `${site.id}_${mk}_r3`, type: "Impact of M.W. Hike on Salary", amount: 32500 });
      figures[site.id][mk] = {
        saleRevenue: Math.round((total * 1.42) / 500) * 500,
        creditNote: idx === 1 ? 25000 : 0,
        reimbursements,
        actuals,
        revision: 1,
        savedAt: new Date(2025, 3 + idx, 15, 10, 0).toISOString(),
      };
    });
  });

  const ui = defaultUI();
  ui.enterFigures.siteId = sites[0].id;
  ui.reports.siteId = sites[0].id;

  return { sites, figures, library: Array.from(libMap.values()), drafts: {}, settings: defaultSettings(), user: defaultUser(), ui };
}
