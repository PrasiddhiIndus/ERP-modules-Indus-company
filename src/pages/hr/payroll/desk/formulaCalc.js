const NOISE = new Set(["rounded", "off", "as", "per", "state", "is", "given", "the", "and", "or", "where", "this", "a", "an"]);

function cleanFormula(raw) {
  let text = String(raw || "").replace(/\s+/g, " ").trim();
  const round = /rounded\s+off/i.test(text);
  text = text.replace(/×/g, "*").replace(/÷/g, "/").replace(/\s+x\s+/gi, " * ");
  text = text.replace(/\(([^)]*)\)/g, (full, inner) => (/[0-9+\-*/]/.test(inner) ? full : " "));
  text = text.replace(/rounded\s+off/gi, " ");
  text = text.replace(/\bis\s+given\b/gi, " ");
  text = text.replace(/\s+/g, " ").trim();
  return { text, round };
}

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === " ") {
      i += 1;
      continue;
    }
    if ("+-*/()%".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i + 1;
      while (/[0-9.]/.test(text[j] || "")) j += 1;
      const value = Number(text.slice(i, j));
      if (!Number.isFinite(value)) throw new Error("This formula has a number that cannot be read.");
      tokens.push({ type: "num", value });
      i = j;
      continue;
    }
    let j = i;
    while (j < text.length) {
      const cur = text[j];
      if ("+-*()%".includes(cur)) break;
      if (cur === "/") {
        const prev = text[j - 1];
        const next = text[j + 1];
        const spaced = prev === " " || next === " ";
        const numeric = /[0-9)]/.test(prev || "") && /[0-9(]/.test(next || "");
        if (spaced || numeric) break;
      }
      j += 1;
    }
    const name = text.slice(i, j).trim().replace(/\s+/g, " ");
    if (name && !NOISE.has(name.toLowerCase())) tokens.push({ type: "name", value: name });
    i = j > i ? j : i + 1;
  }
  return tokens;
}

function parseTokens(tokens) {
  let i = 0;
  const peek = () => tokens[i];
  const eat = () => tokens[i++];

  function parseExpr() {
    let node = parseTerm();
    while (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = eat().value;
      node = { type: "bin", op, left: node, right: parseTerm() };
    }
    return node;
  }

  function parseTerm() {
    let node = parseFactor();
    while (peek()?.type === "op" && (peek().value === "*" || peek().value === "/" || peek().value === "%")) {
      const op = eat().value;
      node = { type: "bin", op, left: node, right: parseFactor() };
    }
    return node;
  }

  function parseFactor() {
    const token = peek();
    if (!token) throw new Error("The formula is incomplete.");
    if (token.type === "op" && token.value === "+") {
      eat();
      return parseFactor();
    }
    if (token.type === "op" && token.value === "-") {
      eat();
      return { type: "neg", value: parseFactor() };
    }
    if (token.type === "op" && token.value === "(") {
      eat();
      const inner = parseExpr();
      if (peek()?.value !== ")") throw new Error("A bracket is missing.");
      eat();
      return inner;
    }
    if (token.type === "num") {
      eat();
      return { type: "num", value: token.value };
    }
    if (token.type === "name") {
      eat();
      return { type: "name", value: token.value };
    }
    throw new Error("This formula cannot be calculated as written.");
  }

  const ast = parseExpr();
  if (i !== tokens.length) throw new Error("This formula cannot be calculated as written.");
  return ast;
}

function collectNames(ast, out = []) {
  if (!ast || typeof ast !== "object") return out;
  if (ast.type === "name" && !out.some((name) => name.toLowerCase() === ast.value.toLowerCase())) out.push(ast.value);
  if (ast.type === "neg") collectNames(ast.value, out);
  if (ast.left) collectNames(ast.left, out);
  if (ast.right) collectNames(ast.right, out);
  return out;
}

function evalAst(ast, values) {
  if (ast.type === "num") return ast.value;
  if (ast.type === "name") {
    const key = Object.keys(values).find((name) => name.toLowerCase() === ast.value.toLowerCase());
    const raw = key == null ? "" : values[key];
    if (raw === "" || raw == null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  if (ast.type === "neg") return -evalAst(ast.value, values);
  const left = evalAst(ast.left, values);
  const right = evalAst(ast.right, values);
  if (ast.op === "+") return left + right;
  if (ast.op === "-") return left - right;
  if (ast.op === "*") return left * right;
  if (ast.op === "%") return (left * right) / 100;
  if (ast.op === "/") {
    if (!right) throw new Error("Cannot divide by zero.");
    return left / right;
  }
  throw new Error("This formula cannot be calculated as written.");
}

function expressionAfterEquals(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "=" && depth === 0) {
      const right = text.slice(i + 1).trim();
      return right || text.slice(0, i).trim();
    }
  }
  return text;
}

/** The part of a formula that can be calculated, without a leading label before =. */
export function formulaExpression(formula) {
  const { text } = cleanFormula(formula);
  return expressionAfterEquals(text);
}

/** Read a payroll formula and list the amounts the calculator should ask for. */
export function analyzeFormula(formula) {
  const { text, round } = cleanFormula(formula);
  if (!text) return { names: [], error: "", round, ready: false };
  const source = expressionAfterEquals(text);
  try {
    const prepared = source.replace(/(\d+(?:\.\d+)?)\s*%/g, "($1/100)");
    const tokens = tokenize(prepared);
    if (!tokens.length) return { names: [], error: "Write the formula with numbers and + − × ÷.", round, ready: false };
    const ast = parseTokens(tokens);
    return { names: collectNames(ast), error: "", round, ready: true, ast };
  } catch (err) {
    return { names: [], error: err.message || "This formula cannot be calculated as written.", round, ready: false };
  }
}

/** Calculate a formula from the amounts entered for each named part. */
export function evaluateFormula(formula, values) {
  const analyzed = analyzeFormula(formula);
  if (!analyzed.ready) return { ...analyzed, result: null };
  try {
    let result = evalAst(analyzed.ast, values || {});
    if (analyzed.round) result = Math.round(result);
    if (!Number.isFinite(result)) return { ...analyzed, result: null, error: "This formula cannot be calculated as written." };
    return { ...analyzed, result };
  } catch (err) {
    return { ...analyzed, result: null, error: err.message || "This formula cannot be calculated as written." };
  }
}

/** Same formula text, ignoring spacing, case, and × ÷. */
export function formulaKey(formula) {
  return String(formula || "")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export function formatFormulaAmount(n) {
  if (!Number.isFinite(n)) return "—";
  const rounded = Math.round(n * 100) / 100;
  const digits = Number.isInteger(rounded) ? 0 : 2;
  return `₹${rounded.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}
