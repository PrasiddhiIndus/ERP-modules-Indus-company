/** Demo payroll figures for HR Site › Payroll. No network, no eval. */

import { standardFormulaBook } from "./formulaCatalog";

export const MONTH = "October 2026";
export const MONTHS = ["October 2026", "September 2026", "August 2026", "July 2026"];
export const TODAY = "2026-11-14";
export const HOLD_REASONS = [
  "Attendance not confirmed",
  "Bank details pending",
  "Documents pending",
  "Under reconciliation",
  "Client approval pending",
  "Other",
];
export const FORMS = [
  ["sal", "Salary sheet"],
  ["alw", "Allowances sheet"],
  ["bank", "Bank transfer file"],
  ["slip", "Payslips"],
  ["pf", "PF ECR file"],
  ["esic", "ESIC contribution upload"],
  ["pt", "PT and LWF summary"],
  ["xiii", "Form XIII – Register of workmen"],
  ["xvi", "Form XVI – Muster roll"],
  ["xvii", "Form XVII – Register of wages"],
  ["xix", "Form XIX – Wage slips"],
  ["xx", "Form XX – Deductions register"],
  ["xxi", "Form XXI – Register of fines"],
  ["xxii", "Form XXII – Register of advances"],
  ["xxiii", "Form XXIII – Overtime register"],
];
export const FORMS_DEF = ["sal", "alw", "bank", "slip", "pf", "esic", "pt", "xiii", "xvi", "xvii", "xix"];
export const STEPS = ["Select site", "Attendance summary", "Salary sheet", "Allowances", "Review and lock"];
export const DIV = { Fire: "HR Fire", Safety: "HR Safety" };
const MONTH_SHORT = {
  January: "Jan",
  February: "Feb",
  March: "Mar",
  April: "Apr",
  May: "May",
  June: "Jun",
  July: "Jul",
  August: "Aug",
  September: "Sep",
  October: "Oct",
  November: "Nov",
  December: "Dec",
};

export function inr(n) {
  const v = Math.round(Number(n) || 0);
  return `₹${v.toLocaleString("en-IN")}`;
}

export function monthShort(label) {
  const name = String(label || MONTH).split(" ")[0];
  return MONTH_SHORT[name] || "Oct";
}

export function cycleDays(site) {
  if (!site || site.cyc !== "mid") return 31;
  const start = Math.min(28, Math.max(2, Number(site.cday) || 16));
  return 30 - start + 1 + (start - 1);
}

export function cycleText(site) {
  if (site?.cyc === "mid") {
    const d = Number(site.cday) || 16;
    return `${d} Sep – ${d - 1} Oct 2026`;
  }
  return "1 – 31 Oct 2026";
}

export function dueDate(site) {
  const day = Math.min(30, Math.max(1, Number(site?.day) || 1));
  return `2026-11-${String(day).padStart(2, "0")}`;
}

export function daysUntil(site) {
  return Math.round((new Date(dueDate(site)) - new Date(TODAY)) / 864e5);
}

export function maskAccount(value) {
  const digits = String(value || "").replace(/\s/g, "");
  if (!digits) return "";
  if (digits.length <= 4) return digits;
  return `•••• ${digits.slice(-4)}`;
}

const PC = (id, name, type, rule, sh, cat, cls, lg, ap) => ({ id, name, type, rule, sh, cat, cls, lg, ap });
const FX = (a, pr) => ({ k: "fix", a, pr });
const PCT = (p) => ({ k: "pct", of: ["EBASIC"], p });
const SY = (s) => ({ k: "sys", s });

export function standardComponents() {
  return [
    PC("EBASIC", "Earned Basic", "Earning", SY("basic"), "sal", "Basic Salary", "Fixed (All Sites)", "Basic × paid days ÷ cycle days", "All sites"),
    PC("HRA", "House Rent Allowance (HRA)", "Earning", PCT(5), "sal", "Allowance", "Site-specific", "5% of Earned Basic", "Selected sites"),
    PC("BONUS", "Bonus", "Earning", PCT(8.33), "sal", "Allowance", "Site-specific", "Earned Basic × 8.33%", "Selected sites"),
    PC("LEAVE", "Leave Wages / Leave Salary", "Earning", PCT(5), "sal", "Allowance", "Site-specific", "Earned Basic × 5%", "Selected sites"),
    PC("CONV", "Transportation / Conveyance (TPT)", "Earning", FX(1600, 1), "sal", "Allowance", "Site-specific", "₹1,600 pro-rata by paid days", "Selected sites"),
    PC("SPL", "Special / Other Allowances", "Earning", FX(0, 1), "sal", "Allowance", "Site-specific", "Fixed monthly rate, pro-rata", "Selected sites"),
    PC("WASH", "Washing Allowance", "Earning", FX(0, 1), "alw", "Allowance", "Site-specific", "Fixed monthly rate", "Allowance sheet"),
    PC("ADMIN", "Admin / Mobile Allowance", "Earning", FX(0, 1), "alw", "Allowance", "Site-specific", "Fixed monthly stipend", "Allowance sheet"),
    PC("FOOD", "Food Allowance", "Earning", { k: "x", x: "200*ratio*31" }, "alw", "Allowance", "Site-specific", "Daily rate × paid-day ratio × cycle days", "Allowance sheet"),
    PC("PERF", "Performance Incentive", "Earning", { k: "x", x: "ratio>=1?1000:0" }, "alw", "Incentive", "Site-specific", "₹1,000 when attendance is full", "Allowance sheet"),
    PC("VEH", "Vehicle Maintenance Allowance", "Earning", FX(0, 0), "alw", "Allowance", "Site-specific", "Fixed amount, not pro-rata", "Allowance sheet"),
    PC("OT", "Overtime (OT) / Public Holiday (PH)", "Earning", SY("ot"), "sal", "Overtime / Holiday", "Site-specific", "Capped OT hours × hourly rate × multiplier", "All sites"),
    PC("GROSS", "Gross Salary / Earning", "Total", SY("gross"), "sal", "Gross Earnings", "Fixed (All Sites)", "Sum of earnings on the sheet", "All sites"),
    PC("PF", "PF Amount (Employee Share)", "Deduction", SY("pf"), "sal", "Statutory Deduction", "Fixed (All Sites)", "12% of earned basic, up to the wage ceiling", "All sites"),
    PC("ESI", "ESI Amount (Employee Share)", "Deduction", SY("esi"), "sal", "Statutory Deduction", "Site-specific", "0.75% of gross when gross is within the coverage limit", "Selected sites"),
    PC("PT", "Professional Tax (P. Tax)", "Deduction", SY("pt"), "sal", "Statutory Deduction", "Site-specific", "State slab on gross", "Selected sites"),
    PC("LWF", "Labour Welfare Fund (LWF)", "Deduction", SY("lwf"), "sal", "Statutory Deduction", "Site-specific", "State amount in the configured months", "Selected sites"),
    PC("ADV", "Salary Advance / Recovery", "Deduction", SY("adv"), "sal", "Dynamic Deduction", "Site-specific", "Active loan instalments", "All sites"),
    PC("HELD", "Held Amount", "Deduction", SY("held"), "sal", "Dynamic Deduction", "Site-specific", "Amount withheld this month", "All sites"),
    PC("TDED", "Total Deductions", "Total", SY("tded"), "sal", "Total Deductions", "Fixed (All Sites)", "Sum of deductions", "All sites"),
    PC("NET", "Net Payable", "Total", SY("net"), "sal", "Net Payout", "Fixed (All Sites)", "Gross minus total deductions", "All sites"),
    PC("EPF_ER", "PF + EDLI + Admin (Employer)", "Employer", SY("epf"), "sal", "Employer contribution", "Fixed (All Sites)", "Employer PF, EPS, EDLI and admin", "All sites"),
    PC("ESI_ER", "ESI (Employer)", "Employer", SY("esier"), "sal", "Employer contribution", "Site-specific", "Employer ESI when coverage applies", "Where ESI applies"),
  ];
}

function blankEntry(components) {
  const entry = { ord: components.map((c) => c.id), saved: "" };
  components.forEach((c) => {
    entry[c.id] = {
      on: c.type === "Total" || ["EBASIC", "PF", "ADV", "HELD", "OT", "EPF_ER", "ESI_ER"].includes(c.id),
      label: "",
      rule: null,
      sh: c.sh || "sal",
    };
  });
  return entry;
}

export function defaultRates() {
  return {
    pfEE: 12,
    pfEPF: 3.67,
    eps: 8.33,
    edli: 0.5,
    adm: 0.5,
    ceil: 15000,
    esiEE: 0.75,
    esiER: 3.25,
    esiCov: 21000,
    effectiveFrom: "2026-04-01",
  };
}

export function defaultStates() {
  const names = [
    ["Gujarat", "GJ", true, true],
    ["Maharashtra", "MH", true, true],
    ["Madhya Pradesh", "MP", true, true],
    ["Odisha", "OD", true, true],
    ["Karnataka", "KA", true, true],
    ["Telangana", "TG", true, true],
    ["Uttar Pradesh", "UP", false, false],
    ["Jharkhand", "JH", true, false],
    ["Haryana", "HR", false, false],
    ["Rajasthan", "RJ", false, false],
    ["Delhi", "DL", false, false],
    ["Tamil Nadu", "TN", true, true],
    ["West Bengal", "WB", true, true],
    ["Kerala", "KL", true, true],
    ["Andhra Pradesh", "AP", true, true],
    ["Punjab", "PB", false, true],
  ];
  return names.map(([n, code, pt, lwf]) => ({
    n,
    code,
    pt,
    lwf,
    slabs:
      n === "Gujarat"
        ? [
            { f: 0, t: 12000, a: 0 },
            { f: 12001, t: null, a: 200 },
          ]
        : n === "Maharashtra"
          ? [
              { f: 0, t: 7500, a: 0 },
              { f: 7501, t: 10000, a: 175 },
              { f: 10001, t: null, a: 200 },
            ]
          : [],
    lw: n === "Gujarat" ? { e: 6, r: 12, m: ["Jun", "Dec"] } : { e: 0, r: 0, m: [] },
  }));
}

export function createSeed() {
  const components = standardComponents();
  const sites = [
    {
      id: 1,
      name: "AMNS Fire – Hazira",
      div: "Fire",
      att: 1,
      at: "02 Nov 2026, 10:15 am",
      oc: "OC-2041",
      pe: "ArcelorMittal Nippon Steel India Ltd",
      state: "Gujarat",
      addr: "Hazira Industrial Area, Surat, Gujarat",
      nature: "Fire services",
      cyc: "first",
      cday: 16,
      day: 7,
      forms: [...FORMS_DEF],
      otcap: 8,
      otx: 2,
      hold: false,
      holdR: "",
      ptOn: true,
      lwfOn: true,
    },
    {
      id: 2,
      name: "AMNS Safety – Pune",
      div: "Safety",
      att: 1,
      at: "03 Nov 2026, 4:40 pm",
      oc: "OC-2058",
      pe: "ArcelorMittal Nippon Steel India Ltd",
      state: "Maharashtra",
      addr: "FM Pune Plant, Pune, Maharashtra",
      nature: "Safety services",
      cyc: "first",
      cday: 16,
      day: 15,
      forms: [...FORMS_DEF],
      otcap: 8,
      otx: 2,
      hold: false,
      holdR: "",
      ptOn: true,
      lwfOn: true,
    },
    {
      id: 3,
      name: "BPCL Vadinar",
      div: "Fire",
      att: 1,
      at: "05 Nov 2026, 11:05 am",
      oc: "OC-2077",
      pe: "Bharat Petroleum Corporation Ltd",
      state: "Gujarat",
      addr: "Vadinar Refinery Area, Devbhumi Dwarka, Gujarat",
      nature: "Fire services",
      cyc: "mid",
      cday: 16,
      day: 20,
      forms: [...FORMS_DEF],
      otcap: 8,
      otx: 2,
      hold: false,
      holdR: "",
      ptOn: true,
      lwfOn: true,
    },
    {
      id: 4,
      name: "Alembic Research Center",
      div: "Safety",
      att: 0,
      at: "",
      oc: "OC-2093",
      pe: "Alembic Pharmaceuticals Ltd",
      state: "Gujarat",
      addr: "Alembic Road, Vadodara, Gujarat",
      nature: "Safety services",
      cyc: "first",
      cday: 16,
      day: 12,
      forms: [...FORMS_DEF],
      otcap: 8,
      otx: 2,
      hold: false,
      holdR: "",
      ptOn: true,
      lwfOn: true,
    },
  ];
  const raw = [
    ["Ramesh Patel", 1, 18000, 0, 2, 4, 6, "9876501001", "026001501234", "HDFC0000260", "100200300401", "4411223344"],
    ["Kiran Shah", 1, 24000, 1, 1, 4, 0, "9876501002", "026001509876", "HDFC0000260", "100200300402", "4411223345"],
    ["Imran Khan", 1, 15000, 3, 0, 4, 10, "9876501003", "026001507711", "SBIN0001234", "100200300403", "4411223346"],
    ["Asha Parmar", 1, 32000, 0, 0, 4, 0, "9876501004", "026001502200", "ICIC0001122", "100200300404", ""],
    ["Dinesh Solanki", 2, 16500, 0, 1, 4, 12, "9876502001", "441122880011", "MAHB0000441", "100200300405", "5511002201"],
    ["Meena Joshi", 2, 21000, 2, 2, 4, 0, "9876502002", "441122880022", "MAHB0000441", "100200300406", "5511002202"],
    ["Harsh Vyas", 2, 14000, 0, 0, 4, 8, "9876502003", "441122880033", "SBIN0004411", "100200300407", "5511002203"],
    ["Pooja Desai", 3, 19000, 1, 0, 4, 0, "9876503001", "330011223344", "BARB0VADINA", "100200300408", ""],
    ["Sanjay Rana", 3, 26000, 0, 3, 4, 0, "9876503002", "330011223355", "BARB0VADINA", "100200300409", ""],
    ["Nisha Mehta", 3, 13500, 4, 1, 4, 0, "9876503003", "330011223366", "SBIN0003300", "", "6611003301"],
    ["Vijay Thakor", 4, 17000, 0, 2, 4, 5, "9876504001", "220011009988", "HDFC0002200", "100200300411", "7711004401"],
    ["Lata Rathod", 4, 15500, 1, 1, 4, 0, "9876504002", "220011009977", "HDFC0002200", "100200300412", "7711004402"],
  ];
  const desig = [
    ["Fire Supervisor", "Fireman", "Fire Operator"],
    ["Safety Officer", "Safety Steward", "Safety Marshal"],
    ["Fire Supervisor", "Fireman", "Driver"],
    ["Safety Officer", "Safety Steward"],
  ];
  const count = {};
  const employees = raw.map((a, i) => {
    const site = a[1];
    const n = (count[site] = (count[site] || 0) + 1);
    return {
      id: i + 1,
      name: a[0],
      site,
      basic: a[2],
      ab: a[3],
      lv: a[4],
      wo: a[5],
      ot: a[6],
      uan: i !== 9,
      code: `IND${1001 + i}`,
      desig: desig[site - 1][(n - 1) % desig[site - 1].length],
      mob: a[7],
      bank: a[8],
      ifsc: a[9],
      uanNo: i === 9 ? "" : a[10],
      ip: a[11],
      rev: [],
      bonus: [],
      tr: [],
    };
  });
  const extras = {
    1: { on: ["HRA", "CONV", "ESI", "PT"], alw: ["PERF"] },
    2: { on: ["HRA", "SPL", "CONV", "ESI", "PT", "LWF"], alw: ["WASH"] },
    3: { on: ["CONV", "PT"], alw: ["PERF", "VEH"] },
    4: { on: ["HRA", "BONUS", "LEAVE", "SPL", "PT", "LWF"], alw: [] },
  };
  const siteMap = {};
  sites.forEach((s) => {
    siteMap[s.id] = blankEntry(components);
    const extra = extras[s.id];
    extra.on.forEach((id) => {
      siteMap[s.id][id].on = true;
    });
    extra.alw.forEach((id) => {
      siteMap[s.id][id].on = true;
      siteMap[s.id][id].sh = "alw";
    });
  });
  const loans = [
    {
      id: 1,
      emp: 3,
      type: "Advance",
      amt: 6000,
      mo: 3,
      emi: 2000,
      rem: 4000,
      status: "active",
      hist: [{ m: "September 2026", v: 2000 }],
    },
  ];
  const state = {
    month: MONTH,
    sites,
    employees,
    components,
    siteMap,
    rates: defaultRates(),
    rateHistory: [{ ...defaultRates(), note: "Starting values" }],
    states: defaultStates(),
    loans,
    nextLoanId: 2,
    runs: {},
    held: {},
    alwOv: {},
    formulaBook: standardFormulaBook(),
    nextFormulaId: standardFormulaBook().length + 1,
    log: [],
    ratesSaved: "",
    ui: {
      process: { div: "", siteId: 0, step: 1, chk: false },
      employeeId: 0,
      loanSite: 0,
      heldTab: "hold",
      histMonth: MONTH,
      reportTab: "sal",
      reportSite: 1,
      regTab: "clra",
      regSite: 1,
      setupSite: 1,
      formulaSite: 0,
      statTab: "c",
      statState: "Gujarat",
      statSite: 1,
      statQuery: "",
      revealBank: {},
    },
  };
  state.runs[1] = { status: "Locked", stage: 5, alwSel: ["PERF"], gen: true, rows: null };
  state.runs[2] = { status: "Processed", stage: 3, alwSel: [], gen: false, rows: null };
  state.runs[1].rows = employees.filter((e) => e.site === 1).map((e) => calcEmployee(state, e));
  state.loans = state.loans.map((l) => ({ ...l, rem: 2000, hist: [...l.hist, { m: MONTH, v: 2000 }] }));
  state.log = [
    { t: "02 Nov 2026, 6:10 pm", text: "Payroll locked: AMNS Fire – Hazira" },
    { t: "03 Nov 2026, 5:05 pm", text: "Attendance confirmed: AMNS Safety – Pune" },
  ];
  return state;
}

export function siteOf(state, id) {
  return state.sites.find((s) => s.id === Number(id));
}

export function empOf(state, id) {
  return state.employees.find((e) => e.id === Number(id));
}

export function siteEmployees(state, siteId) {
  return state.employees.filter((e) => e.site === Number(siteId));
}

export function sitesWithPeople(state) {
  return state.sites.filter((s) => siteEmployees(state, s.id).length);
}

export function stateOf(state, site) {
  return state.states.find((s) => s.n === (site?.state || "Gujarat")) || state.states[0];
}

export function siteRates(state, site) {
  if (site?.rt?.use === "custom" && site.rt.v) return { ...state.rates, ...site.rt.v };
  return state.rates;
}

export function statusOf(state, site) {
  const run = state.runs[site.id];
  if (run?.status === "Locked") return "Locked";
  if (site.hold) return "On hold";
  if (run) return "Processed";
  if (site.att) return "Ready";
  return "Attendance pending";
}

export function layout(state, siteId) {
  const entry = state.siteMap[siteId];
  if (!entry) return [];
  return entry.ord
    .map((id) => state.components.find((c) => c.id === id))
    .filter((c) => c && (c.type === "Total" || entry[c.id]?.on));
}

export function componentName(state, siteId, id) {
  const c = state.components.find((x) => x.id === id);
  if (!c) return id;
  const label = siteId ? state.siteMap[siteId]?.[id]?.label : "";
  return label || c.name;
}

export function ruleSummary(state, siteId, component) {
  const entry = siteId ? state.siteMap[siteId]?.[component.id] : null;
  const rule = entry?.rule || component.rule;
  if (!rule) return "—";
  if (rule.k === "sys") return component.lg || "Automatic";
  if (rule.k === "fix") return `${inr(rule.a)}${rule.pr ? " · pro-rata by paid days" : " · fixed"}`;
  if (rule.k === "pct") {
    const names = (rule.of || []).map((id) => componentName(state, siteId, id)).join(" + ") || "—";
    return `${rule.p}% of ${names}${rule.cap ? ` (base up to ${inr(rule.cap)})` : ""}`;
  }
  return `= ${rule.x || rule.expr || ""}`;
}

function readIdent(s, i) {
  let j = i;
  while (/[A-Za-z0-9_]/.test(s[j] || "")) j += 1;
  return [s.slice(i, j), j];
}

/** Allow-listed arithmetic. Rejects anything that is not a number, v.CODE, base, ratio, or R.field. */
export function evalExpr(src, ctx) {
  const s = String(src || "").replace(/\s+/g, "");
  if (!s) throw new Error("Enter an expression.");
  let i = 0;
  const peek = () => s[i];
  function parseExprBody() {
    const v = parseCmp();
    if (peek() === "?") {
      i += 1;
      const a = parseExprBody();
      if (peek() !== ":") throw new Error("Ternary is missing ':'.");
      i += 1;
      const b = parseExprBody();
      return v ? a : b;
    }
    return v;
  }
  function parseCmp() {
    let v = parseAdd();
    const ops = [">=", "<=", "==", ">", "<"];
    for (const op of ops) {
      if (s.startsWith(op, i)) {
        i += op.length;
        const r = parseAdd();
        if (op === ">=") return v >= r ? 1 : 0;
        if (op === "<=") return v <= r ? 1 : 0;
        if (op === "==") return v === r ? 1 : 0;
        if (op === ">") return v > r ? 1 : 0;
        return v < r ? 1 : 0;
      }
    }
    return v;
  }
  function parseAdd() {
    let v = parseMul();
    while (peek() === "+" || peek() === "-") {
      const op = s[i];
      i += 1;
      const r = parseMul();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  function parseMul() {
    let v = parseUnary();
    while (peek() === "*" || peek() === "/") {
      const op = s[i];
      i += 1;
      const r = parseUnary();
      v = op === "*" ? v * r : r === 0 ? 0 : v / r;
    }
    return v;
  }
  function parseUnary() {
    if (peek() === "-") {
      i += 1;
      return -parseUnary();
    }
    if (peek() === "(") {
      i += 1;
      const v = parseExprBody();
      if (peek() !== ")") throw new Error("Missing ')'.");
      i += 1;
      return v;
    }
    if (s.startsWith("v.", i)) {
      i += 2;
      const [name, j] = readIdent(s, i);
      if (!name) throw new Error("Missing component code after v.");
      i = j;
      return Number(ctx.v?.[name]) || 0;
    }
    if (s.startsWith("base", i) && !/[A-Za-z0-9_]/.test(s[i + 4] || "")) {
      i += 4;
      return Number(ctx.base) || 0;
    }
    if (s.startsWith("ratio", i) && !/[A-Za-z0-9_]/.test(s[i + 5] || "")) {
      i += 5;
      return Number(ctx.ratio) || 0;
    }
    if (s.startsWith("R.", i)) {
      i += 2;
      const [name, j] = readIdent(s, i);
      if (!name) throw new Error("Missing rate name after R.");
      i = j;
      return Number(ctx.R?.[name]) || 0;
    }
    if (/[0-9.]/.test(peek() || "")) {
      let j = i;
      while (/[0-9.]/.test(s[j] || "")) j += 1;
      const n = Number(s.slice(i, j));
      if (!Number.isFinite(n)) throw new Error("Not a number.");
      i = j;
      return n;
    }
    throw new Error("Only numbers, v.CODE, base, ratio and R.field are allowed.");
  }
  const value = parseExprBody();
  if (i !== s.length) throw new Error("Could not read the rest of the expression.");
  return Number(value) || 0;
}

export function exprError(src) {
  try {
    evalExpr(src, { v: {}, base: 1, ratio: 1, R: defaultRates() });
    return "";
  } catch (err) {
    return err.message || "Expression is not valid.";
  }
}

export function otInfo(state, emp) {
  const site = siteOf(state, emp.site);
  const days = cycleDays(site);
  const cap = site.otcap == null ? 8 : Number(site.otcap);
  const mult = site.otx == null ? 2 : Number(site.otx);
  const worked = Number(emp.ot) || 0;
  const hrs = Math.min(worked, cap);
  const pay = Math.round((emp.basic / days / 8) * hrs * mult);
  return { hrs, cap, mult, over: worked > cap, worked, pay };
}

function ptOf(gross, st, site) {
  if (site.ptOn === false || !st?.pt) return 0;
  const g = Math.round(gross);
  const slab = (st.slabs || []).find((b) => g >= b.f && (b.t == null || g <= b.t));
  return slab ? Number(slab.a) || 0 : 0;
}

function sysValue(kind, ctx, rates, site, state) {
  const ebasic = ctx.v.EBASIC || 0;
  const gross = ctx.v.GROSS || 0;
  if (kind === "basic") return ctx.base * ctx.ratio;
  if (kind === "ot") return otInfo(state, ctx.emp).pay;
  if (kind === "pf") return (Math.min(ebasic, rates.ceil) * rates.pfEE) / 100;
  if (kind === "esi") return gross <= rates.esiCov ? (gross * rates.esiEE) / 100 : 0;
  if (kind === "pt") return ptOf(gross, stateOf(state, site), site);
  if (kind === "lwf") {
    const st = stateOf(state, site);
    if (!st?.lwf) return 0;
    return (st.lw?.m || []).includes(monthShort(state.month)) ? Number(st.lw.e) || 0 : 0;
  }
  if (kind === "adv") return 0;
  if (kind === "held") return 0;
  if (kind === "epf") return (Math.min(ebasic, rates.ceil) * (rates.pfEPF + rates.eps + rates.edli + rates.adm)) / 100;
  if (kind === "esier") return gross <= rates.esiCov ? (gross * rates.esiER) / 100 : 0;
  return 0;
}

function evalRule(rule, ctx, rates, site, state) {
  if (!rule) return 0;
  if (rule.k === "fix") return (Number(rule.a) || 0) * (rule.pr ? ctx.ratio : 1);
  if (rule.k === "pct") {
    let base = (rule.of || []).reduce((t, id) => t + (Number(ctx.v[id]) || 0), 0);
    if (rule.cap) base = Math.min(base, Number(rule.cap) || 0);
    return (base * (Number(rule.p) || 0)) / 100;
  }
  if (rule.k === "x" || rule.k === "expr") return evalExpr(rule.x || rule.expr, ctx);
  if (rule.k === "sys") return sysValue(rule.s, ctx, rates, site, state);
  return 0;
}

export function attendance(emp, site) {
  const days = cycleDays(site);
  const paid = Math.max(0, days - (Number(emp.ab) || 0));
  const pres = Math.max(0, days - (Number(emp.ab) || 0) - (Number(emp.lv) || 0) - (Number(emp.wo) || 0));
  return { pres, paid, days };
}

export function calcEmployee(state, emp, opts = {}) {
  const full = opts.full === true;
  const salaryOnly = opts.salaryOnly === true;
  const site = siteOf(state, emp.site);
  const entry = state.siteMap[site.id];
  const att = attendance(emp, site);
  const ratio = full ? 1 : att.days ? att.paid / att.days : 0;
  const rates = siteRates(state, site);
  const run = state.runs[site.id];
  const lay = layout(state, site.id);
  const alwSel = run?.alwSel || [];
  const v = {};
  const earn = [];
  const ded = [];
  const er = [];
  const ctx = { base: emp.basic, ratio, v, R: rates, emp, site };
  const sum = (rows) => rows.reduce((t, row) => t + row.v, 0);
  for (const c of lay) {
    const en = entry[c.id];
    if (c.type === "Earning" && en.sh === "alw" && !full && (salaryOnly || !alwSel.includes(c.id))) continue;
    let val = 0;
    let ln = null;
    if (c.id === "GROSS") val = sum(earn);
    else if (c.id === "TDED") val = sum(ded);
    else if (c.id === "NET") val = (v.GROSS || 0) - (v.TDED || 0);
    else if (c.id === "ADV") {
      if (!full) {
        ln = state.loans
          .filter((l) => l.emp === emp.id && l.rem > 0 && l.status !== "closed")
          .map((l) => ({ id: l.id, v: Math.min(l.emi, l.rem) }));
        val = ln.reduce((t, q) => t + q.v, 0);
      }
    } else if (full && (c.id === "OT" || c.id === "HELD")) val = 0;
    else if (c.id === "PT" && site.ptOn === false) val = 0;
    else if (c.id === "LWF" && site.lwfOn === false) val = 0;
    else if (!full && state.alwOv[`${emp.id}:${c.id}`] != null) val = Number(state.alwOv[`${emp.id}:${c.id}`]) || 0;
    else val = evalRule(en.rule || c.rule, ctx, rates, site, state);
    val = Math.max(0, Math.round(val));
    v[c.id] = val;
    const item = { l: en.label || c.name, v: val, id: c.id, ln };
    if (c.type === "Earning") earn.push(item);
    else if (c.type === "Deduction") ded.push(item);
    else if (c.type === "Employer") er.push(item);
  }
  return {
    e: emp,
    earn,
    ded,
    er,
    v,
    gross: v.GROSS || 0,
    d: v.TDED || 0,
    net: v.NET || 0,
    erc: sum(er),
    paid: att.paid,
    att,
  };
}

export function rowsFor(state, site, opts) {
  const run = state.runs[site.id];
  if (run?.status === "Locked" && Array.isArray(run.rows) && !opts?.live) return run.rows;
  return siteEmployees(state, site.id).map((e) => calcEmployee(state, e, opts));
}

export function monthlyCtc(state, emp) {
  const row = calcEmployee(state, emp, { full: true });
  return row.gross + row.erc;
}

export function solveBasicForCtc(state, emp, target) {
  let lo = 0;
  let hi = Math.max(target, 1);
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    const row = calcEmployee(state, { ...emp, basic: mid }, { full: true });
    if (row.gross + row.erc < target) lo = mid;
    else hi = mid;
  }
  return Math.round(hi);
}

export function isHeld(state, empId) {
  return Boolean(state.held[empId]);
}

export function payableRows(state, rows) {
  return rows.filter((row) => !isHeld(state, row.e.id));
}

export function exceptionsFor(state, row) {
  const list = [];
  if (isHeld(state, row.e.id)) list.push(`On hold: ${state.held[row.e.id] || ""}`);
  if (!row.e.uanNo) list.push("UAN missing");
  if (otInfo(state, row.e).over) list.push("OT capped at site maximum");
  const days = row.att?.days || cycleDays(siteOf(state, row.e.site));
  if (row.paid < days - 2) list.push(`Low paid days (${row.paid})`);
  return list;
}

const HIST = {
  "September 2026": { f: 0.97, left: [[3, "Attendance not confirmed"]] },
  "August 2026": { f: 0.94, left: [] },
  "July 2026": { f: 0.92, left: [[10, "Bank details pending"]] },
};

export function monthSiteRows(state, month) {
  return sitesWithPeople(state).map((site) => {
    const rows = siteEmployees(state, site.id).map((e) => calcEmployee(state, e));
    const all = rows.reduce((t, c) => t + c.net, 0);
    if (month === MONTH) {
      const run = state.runs[site.id];
      const locked = run?.status === "Locked";
      const source = locked && run.rows ? run.rows : rows;
      const heldRows = source.filter((c) => isHeld(state, c.e.id));
      const pay = source.filter((c) => !isHeld(state, c.e.id));
      return {
        s: site,
        st: statusOf(state, site),
        n: locked ? pay.length : 0,
        net: locked ? pay.reduce((t, c) => t + c.net, 0) : 0,
        left: locked ? heldRows.length : rows.length,
        leftAmt: locked ? heldRows.reduce((t, c) => t + c.net, 0) : all,
        why: locked
          ? heldRows.map((c) => `${c.e.name}: ${state.held[c.e.id] || ""}`).join("; ")
          : site.hold
            ? site.holdR
            : !site.att
              ? "Attendance not approved"
              : run
                ? "Allowances and lock pending"
                : "Payroll not started",
      };
    }
    const h = HIST[month] || { f: 1, left: [] };
    const left = h.left.filter((x) => empOf(state, x[0])?.site === site.id);
    const leftAmt = left.reduce((t, x) => t + calcEmployee(state, empOf(state, x[0])).net * h.f, 0);
    return {
      s: site,
      st: "Locked",
      n: rows.length - left.length,
      net: Math.round(all * h.f - leftAmt),
      left: left.length,
      leftAmt: Math.round(leftAmt),
      why: left.map((x) => `${empOf(state, x[0]).name}: ${x[1]}`).join("; "),
    };
  });
}

export function stamp() {
  return new Date().toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}
