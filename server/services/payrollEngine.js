/**
 * Payroll calculation. Pure functions — no database, no eval.
 * Component rules: fix | pct | expr | sys. Expressions use a small parser
 * (numbers, + - * / parentheses, comparisons, ternary, min/max, v.CODE, base, ratio, R.*).
 */

const SYS = new Set(["basic", "ot", "gross", "pf", "esi", "pt", "lwf", "adv", "held", "tded", "net", "epf", "esier"]);

export function inrRound(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.round(n));
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function tokenize(expr) {
  const src = String(expr || "").trim();
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\n") {
      i += 1;
      continue;
    }
    if ("()+-*/?:,".includes(c)) {
      out.push({ t: c });
      i += 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if ([">=", "<=", "==", "!=", "&&", "||"].includes(two)) {
      out.push({ t: two });
      i += 2;
      continue;
    }
    if (c === ">" || c === "<") {
      out.push({ t: c });
      i += 1;
      continue;
    }
    if ((c >= "0" && c <= "9") || (c === "." && src[i + 1] >= "0" && src[i + 1] <= "9")) {
      let j = i + 1;
      while (j < src.length && ((src[j] >= "0" && src[j] <= "9") || src[j] === ".")) j += 1;
      out.push({ t: "num", v: Number(src.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j += 1;
      let name = src.slice(i, j);
      if (src[j] === ".") {
        let k = j + 1;
        while (k < src.length && /[A-Za-z0-9_]/.test(src[k])) k += 1;
        name = `${name}.${src.slice(j + 1, k)}`;
        j = k;
      }
      out.push({ t: "id", v: name });
      i = j;
      continue;
    }
    throw new Error(`Cannot read "${c}" in the formula.`);
  }
  return out;
}

function compile(expr) {
  const tokens = tokenize(expr);
  let i = 0;
  const peek = () => tokens[i];
  const eat = (t) => {
    if (!peek() || peek().t !== t) throw new Error(`Expected ${t} in the formula.`);
    i += 1;
  };
  function parseTernary() {
    const left = parseOr();
    if (peek()?.t === "?") {
      i += 1;
      const yes = parseTernary();
      eat(":");
      const no = parseTernary();
      return (scope) => (left(scope) ? yes(scope) : no(scope));
    }
    return left;
  }
  function parseOr() {
    let left = parseAnd();
    while (peek()?.t === "||") {
      i += 1;
      const right = parseAnd();
      const prev = left;
      left = (scope) => prev(scope) || right(scope);
    }
    return left;
  }
  function parseAnd() {
    let left = parseCmp();
    while (peek()?.t === "&&") {
      i += 1;
      const right = parseCmp();
      const prev = left;
      left = (scope) => prev(scope) && right(scope);
    }
    return left;
  }
  function parseCmp() {
    let left = parseAdd();
    const ops = new Set([">=", "<=", ">", "<", "==", "!="]);
    while (ops.has(peek()?.t)) {
      const op = peek().t;
      i += 1;
      const right = parseAdd();
      const prev = left;
      left = (scope) => {
        const a = prev(scope);
        const b = right(scope);
        if (op === ">=") return a >= b;
        if (op === "<=") return a <= b;
        if (op === ">") return a > b;
        if (op === "<") return a < b;
        if (op === "==") return a === b;
        return a !== b;
      };
    }
    return left;
  }
  function parseAdd() {
    let left = parseMul();
    while (peek()?.t === "+" || peek()?.t === "-") {
      const op = peek().t;
      i += 1;
      const right = parseMul();
      const prev = left;
      left = (scope) => (op === "+" ? prev(scope) + right(scope) : prev(scope) - right(scope));
    }
    return left;
  }
  function parseMul() {
    let left = parseUnary();
    while (peek()?.t === "*" || peek()?.t === "/") {
      const op = peek().t;
      i += 1;
      const right = parseUnary();
      const prev = left;
      left = (scope) => (op === "*" ? prev(scope) * right(scope) : prev(scope) / right(scope));
    }
    return left;
  }
  function parseUnary() {
    if (peek()?.t === "-") {
      i += 1;
      const inner = parseUnary();
      return (scope) => -inner(scope);
    }
    return parsePrimary();
  }
  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new Error("Formula ended early.");
    if (tok.t === "num") {
      i += 1;
      return () => tok.v;
    }
    if (tok.t === "(") {
      i += 1;
      const inner = parseTernary();
      eat(")");
      return inner;
    }
    if (tok.t === "id") {
      i += 1;
      if (peek()?.t === "(") {
        if (tok.v !== "min" && tok.v !== "max") throw new Error(`"${tok.v}" is not allowed in a formula.`);
        i += 1;
        const args = [];
        if (peek()?.t !== ")") {
          args.push(parseTernary());
          while (peek()?.t === ",") {
            i += 1;
            args.push(parseTernary());
          }
        }
        eat(")");
        return (scope) => {
          const vals = args.map((fn) => num(fn(scope)));
          return tok.v === "min" ? Math.min(...vals) : Math.max(...vals);
        };
      }
      return (scope) => lookup(scope, tok.v);
    }
    throw new Error("Formula could not be read.");
  }
  const fn = parseTernary();
  if (i < tokens.length) throw new Error("Unexpected text at the end of the formula.");
  return fn;
}

const compiled = new Map();

export function evalFormula(expr, scope) {
  const key = String(expr || "").trim();
  if (!key) throw new Error("Enter a formula.");
  let fn = compiled.get(key);
  if (!fn) {
    fn = compile(key);
    compiled.set(key, fn);
  }
  const value = fn(scope);
  return num(value);
}

function lookup(scope, name) {
  if (Object.prototype.hasOwnProperty.call(scope, name)) return num(scope[name]);
  if (name.startsWith("v.")) {
    const code = name.slice(2);
    return num(scope.v?.[code]);
  }
  if (name.startsWith("R.")) return num(scope.R?.[name.slice(2)]);
  throw new Error(`"${name}" is not available in this formula.`);
}

export function validateLayout(components) {
  const ordered = [...(components || [])].sort((a, b) => num(a.sortOrder) - num(b.sortOrder));
  const seen = new Set();
  for (const comp of ordered) {
    const deps = comp.rule?.k === "pct" ? comp.rule.of || [] : [];
    for (const dep of deps) {
      if (!seen.has(dep)) {
        throw new Error(`${comp.code} cannot use ${dep}, because that component is not above it.`);
      }
    }
    seen.add(comp.code);
  }
  return true;
}

export function describeRule(rule) {
  const r = rule || {};
  if (r.k === "fix") return r.prorata ? `Fixed ₹${r.amount || 0}, pro-rata by paid days` : `Fixed ₹${r.amount || 0}`;
  if (r.k === "pct") return `${r.percent || 0}% of ${(r.of || []).join(", ") || "the components above"}`;
  if (r.k === "expr") return r.expr || "Custom expression";
  if (r.k === "sys") return "Automatic";
  return "Not set";
}

function componentValue(comp, ctx) {
  const rule = comp.rule || {};
  const { base, ratio, values, rates, cycleDays, otHours, otCap, otMultiplier, ptSlabs, lwf, month, loans, heldAmount, isHeld, grossSoFar, deductionSoFar } = ctx;
  if (rule.k === "fix") {
    const amount = num(rule.amount);
    return amount * (rule.prorata ? ratio : 1);
  }
  if (rule.k === "pct") {
    const baseSum = (rule.of || []).reduce((sum, code) => sum + num(values[code]), 0);
    const capped = rule.cap != null && rule.cap !== "" ? Math.min(baseSum, num(rule.cap)) : baseSum;
    return capped * (num(rule.percent) / 100);
  }
  if (rule.k === "expr") {
    return evalFormula(rule.expr, {
      base,
      ratio,
      gross: grossSoFar,
      v: values,
      R: rates,
    });
  }
  const fn = rule.fn || rule.s;
  if (rule.k === "sys" || SYS.has(fn)) {
    const ebasic = num(values.EBASIC);
    const gross = grossSoFar;
    if (fn === "basic") return base * ratio;
    if (fn === "ot") {
      const hours = Math.min(num(otHours), num(otCap, 8));
      const hourly = cycleDays > 0 ? base / cycleDays / 8 : 0;
      return hours * hourly * num(otMultiplier, 2);
    }
    if (fn === "gross") return gross;
    if (fn === "pf") return Math.min(ebasic, num(rates.pfWageCeiling, 15000)) * (num(rates.pfEmployee, 12) / 100);
    if (fn === "esi") return gross <= num(rates.esiCoverageGross, 21000) ? gross * (num(rates.esiEmployee, 0.75) / 100) : 0;
    if (fn === "pt") return ptAmount(gross, ptSlabs);
    if (fn === "lwf") return lwfDue(month, lwf) ? num(lwf?.employeeAmt) : 0;
    if (fn === "adv") return (loans || []).reduce((sum, loan) => sum + Math.min(num(loan.monthlyDeduction), num(loan.balance)), 0);
    if (fn === "held") {
      if (!isHeld && !num(heldAmount)) return 0;
      if (num(heldAmount) > 0) return num(heldAmount);
      return Math.max(0, gross - deductionSoFar);
    }
    if (fn === "tded") return deductionSoFar;
    if (fn === "net") return Math.max(0, gross - deductionSoFar);
    if (fn === "epf") {
      const wage = Math.min(ebasic, num(rates.pfWageCeiling, 15000));
      const pct = num(rates.pfEmployerEpf, 3.67) + num(rates.eps, 8.33) + num(rates.edli, 0.5) + num(rates.admin, 0.5);
      return wage * (pct / 100);
    }
    if (fn === "esier") return gross <= num(rates.esiCoverageGross, 21000) ? gross * (num(rates.esiEmployer, 3.25) / 100) : 0;
  }
  return 0;
}

export function ptAmount(gross, slabs) {
  const g = num(gross);
  const rows = [...(slabs || [])].sort((a, b) => num(a.fromAmt ?? a.from) - num(b.fromAmt ?? b.from));
  for (const slab of rows) {
    const from = num(slab.fromAmt ?? slab.from);
    const to = slab.toAmt ?? slab.to;
    const open = to == null || to === "" || Number(to) >= 1e12;
    if (g >= from && (open || g <= num(to))) return num(slab.taxAmt ?? slab.tax ?? slab.a);
  }
  return 0;
}

export function lwfDue(month, lwf) {
  if (!lwf) return false;
  const months = lwf.months || [];
  return months.map((m) => Number(m)).includes(Number(month));
}

function included(comp, allowanceCodes) {
  if (comp.enabled === false) return false;
  if (comp.type === "total") return true;
  if (comp.sheet === "allowance") return (allowanceCodes || []).includes(comp.code);
  return true;
}

/**
 * @returns component values, totals, paid days, and exception labels.
 */
export function calcEmployee(input) {
  const cycleDays = Math.max(1, num(input.cycleDays, 30));
  const paidDays = Math.min(cycleDays, Math.max(0, num(input.paidDays, cycleDays)));
  const ratio = paidDays / cycleDays;
  const base = num(input.basicMonthly);
  const rates = input.rates || {};
  const layout = [...(input.components || [])].sort((a, b) => num(a.sortOrder) - num(b.sortOrder));
  const values = {};
  const earningCodes = [];
  const deductionCodes = [];
  let grossSoFar = 0;
  let deductionSoFar = 0;

  const ctxBase = {
    base,
    ratio,
    values,
    rates,
    cycleDays,
    otHours: num(input.otHours),
    otCap: num(input.otCapHours, 8),
    otMultiplier: num(input.otMultiplier, 2),
    ptSlabs: input.ptApplicable === false ? [] : input.ptSlabs || [],
    lwf: input.lwfApplicable === false ? null : input.lwf,
    month: num(input.month),
    loans: input.loans || [],
    heldAmount: num(input.heldAmount),
    isHeld: Boolean(input.isHeld),
  };

  for (const comp of layout) {
    if (!included(comp, input.allowanceCodes)) {
      values[comp.code] = 0;
      continue;
    }
    const raw = componentValue(comp, { ...ctxBase, grossSoFar, deductionSoFar });
    const rounded = comp.type === "total" ? inrRound(raw) : inrRound(raw);
    values[comp.code] = rounded;
    if (comp.type === "earning") {
      earningCodes.push(comp.code);
      grossSoFar += rounded;
    } else if (comp.type === "deduction") {
      deductionCodes.push(comp.code);
      deductionSoFar += rounded;
    } else if (comp.code === "GROSS") {
      values.GROSS = inrRound(grossSoFar);
      grossSoFar = values.GROSS;
    } else if (comp.code === "TDED") {
      values.TDED = inrRound(deductionSoFar);
      deductionSoFar = values.TDED;
    } else if (comp.code === "NET") {
      values.NET = inrRound(Math.max(0, grossSoFar - deductionSoFar));
    }
  }

  if (values.GROSS == null) values.GROSS = inrRound(grossSoFar);
  if (values.TDED == null) values.TDED = inrRound(deductionSoFar);
  if (values.NET == null) values.NET = inrRound(Math.max(0, values.GROSS - values.TDED));

  const employer = layout
    .filter((c) => c.type === "employer" && included(c, input.allowanceCodes))
    .reduce((sum, c) => sum + num(values[c.code]), 0);

  const exceptions = [];
  if (input.uanMissing && num(values.PF) > 0) exceptions.push("UAN missing");
  if (paidDays < cycleDays - 2) exceptions.push("Low paid days");
  if (num(input.otHours) > num(input.otCapHours, 8)) exceptions.push("OT capped");
  if (input.isHeld) exceptions.push(input.holdReason ? `On hold: ${input.holdReason}` : "On hold");

  return {
    values,
    gross: values.GROSS,
    totalDeductions: values.TDED,
    net: values.NET,
    employerCost: inrRound(employer),
    paidDays,
    cycleDays,
    ratio,
    otCapped: num(input.otHours) > num(input.otCapHours, 8),
    exceptions,
  };
}

/** Monthly CTC at full attendance = gross + employer contributions. */
export function monthlyCtc(basicMonthly, input) {
  const row = calcEmployee({
    ...input,
    basicMonthly,
    paidDays: input.cycleDays,
    otHours: 0,
    isHeld: false,
    heldAmount: 0,
    loans: [],
  });
  return row.gross + row.employerCost;
}

export function solveBasicForCtc(targetCtc, input) {
  const target = inrRound(targetCtc);
  if (target <= 0) return 0;
  let low = 0;
  let high = Math.max(target, 1);
  while (monthlyCtc(high, input) < target && high < target * 20) high *= 2;
  for (let step = 0; step < 40; step += 1) {
    const mid = (low + high) / 2;
    if (monthlyCtc(mid, input) >= target) high = mid;
    else low = mid;
  }
  const rounded = inrRound(high);
  const down = Math.max(0, rounded - 1);
  return Math.abs(monthlyCtc(down, input) - target) <= Math.abs(monthlyCtc(rounded, input) - target) ? down : rounded;
}

export const DEFAULT_RATES = {
  pfEmployee: 12,
  pfEmployerEpf: 3.67,
  eps: 8.33,
  edli: 0.5,
  admin: 0.5,
  pfWageCeiling: 15000,
  esiEmployee: 0.75,
  esiEmployer: 3.25,
  esiCoverageGross: 21000,
};

export function standardComponents() {
  const sys = (fn) => ({ k: "sys", fn });
  const rows = [
    ["EBASIC", "Earned Basic", "earning", "fixed_all", "salary", sys("basic"), true],
    ["HRA", "House Rent Allowance (HRA)", "earning", "fixed_all", "salary", { k: "pct", of: ["EBASIC"], percent: 5 }, true],
    ["BONUS", "Bonus", "earning", "fixed_all", "salary", { k: "pct", of: ["EBASIC"], percent: 8.33 }, false],
    ["LEAVE", "Leave Wages / Leave Salary", "earning", "fixed_all", "salary", { k: "pct", of: ["EBASIC"], percent: 5 }, false],
    ["CONV", "Transportation / Conveyance (TPT)", "earning", "fixed_all", "salary", { k: "fix", amount: 1600, prorata: true }, true],
    ["SPL", "Special / Other Allowances", "earning", "site_specific", "salary", { k: "fix", amount: 0, prorata: true }, false],
    ["WASH", "Washing Allowance", "earning", "site_specific", "allowance", { k: "fix", amount: 0, prorata: true }, false],
    ["ADMIN", "Admin / Mobile Allowance", "earning", "site_specific", "allowance", { k: "fix", amount: 0, prorata: false }, false],
    ["FOOD", "Food Allowance", "earning", "site_specific", "allowance", { k: "fix", amount: 0, prorata: true }, false],
    ["PERF", "Performance Incentive", "earning", "site_specific", "allowance", { k: "expr", expr: "ratio>=1?1000:0" }, false],
    ["VEH", "Vehicle Maintenance Allowance", "earning", "site_specific", "allowance", { k: "fix", amount: 0, prorata: false }, false],
    ["OT", "Overtime (OT) / Public Holiday (PH)", "earning", "fixed_all", "salary", sys("ot"), true],
    ["GROSS", "Gross Salary / Earning", "total", "fixed_all", "salary", sys("gross"), true],
    ["PF", "PF Amount (Employee Share)", "deduction", "fixed_all", "salary", sys("pf"), true],
    ["ESI", "ESI Amount (Employee Share)", "deduction", "fixed_all", "salary", sys("esi"), true],
    ["PT", "Professional Tax (P. Tax)", "deduction", "fixed_all", "salary", sys("pt"), true],
    ["LWF", "Labour Welfare Fund (LWF)", "deduction", "fixed_all", "salary", sys("lwf"), true],
    ["ADV", "Salary Advance / Recovery", "deduction", "fixed_all", "salary", sys("adv"), true],
    ["HELD", "Held Amount", "deduction", "fixed_all", "salary", sys("held"), true],
    ["TDED", "Total Deductions", "total", "fixed_all", "salary", sys("tded"), true],
    ["NET", "Net Payable", "total", "fixed_all", "salary", sys("net"), true],
    ["EPF_ER", "PF + EDLI + Admin (Employer)", "employer", "fixed_all", "salary", sys("epf"), true],
    ["ESI_ER", "ESI (Employer)", "employer", "fixed_all", "salary", sys("esier"), true],
  ];
  return rows.map((row, index) => ({
    code: row[0],
    name: row[1],
    type: row[2],
    rateClass: row[3],
    sheet: row[4],
    rule: row[5],
    enabled: row[6],
    sortOrder: index + 1,
  }));
}
