/**
 * Cursor-safe I/O for the production runner: the linked Supabase CLI (same as export.mjs).
 * Site Ledger is only SELECTed. New P&L writes go only through the nine migration RPCs, as a
 * Super Admin (auth.uid() from jwt claims set in the same query). Person ids are never printed.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync, unlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

export const PRODUCTION_REF = "wbyzhknaqcjqqtwopupl";

const READ_TABLES = new Set([
  "pnl_sites", "pnl_contracts", "pnl_monthly_figures", "pnl_revenue_lines", "pnl_expense_lines",
  "pnl_amortization_schedules", "pnl_amortization_installments", "pnl_budget_revenue_lines",
  "pnl_budget_expense_lines", "pnl_budget_versions", "pnl_component_library", "pnl_settings",
  "sites", "period_entries", "revenue_entry_lines", "expense_entry_lines", "budget_versions", "cost_allocations",
]);

const IDENT = /^[a-z_][a-z0-9_]*$/;
/** Read-only RPCs used by the runner checks (not writes). */
const READ_RPCS = new Set(["pnl_is_administrator"]);

/** Dollar-quote a string so it cannot break out of the SQL literal. */
export function sqlText(v) {
  const s = String(v);
  let tag = "m";
  while (s.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${s}$${tag}$`;
}

export function sqlArg(v) {
  if (v == null) return "null";
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "object") return `${sqlText(JSON.stringify(v))}::jsonb`;
  return sqlText(v);
}

export function parseCliJson(stdout) {
  const text = String(stdout || "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("supabase db query did not return JSON.");
  return JSON.parse(text.slice(start, end + 1));
}

export function linkedProjectRef(read = readFileSync) {
  return String(read("supabase/.temp/project-ref", "utf8")).trim();
}

export function assertLinkedProduction(read = readFileSync) {
  const ref = linkedProjectRef(read);
  if (ref !== PRODUCTION_REF) {
    throw new Error(`Linked project is ${ref}, expected production ${PRODUCTION_REF}. Nothing written.`);
  }
}

export function assertPnlUiWritesOff(env = process.env, envFile = "") {
  if (env.VITE_PNL_WRITES_ENABLED === "true") {
    throw new Error("VITE_PNL_WRITES_ENABLED is true. Keep new P&L screen writes disabled. Nothing written.");
  }
  if (/(^|\n)\s*VITE_PNL_WRITES_ENABLED\s*=\s*"?true"?/i.test(envFile)) {
    throw new Error(".env turns on VITE_PNL_WRITES_ENABLED. Keep new P&L screen writes disabled. Nothing written.");
  }
}

/**
 * One statement: set jwt claims then evaluate `expr` (e.g. finance.pnl_is_administrator()).
 * Super Admin id is not returned. set_config is local to this statement's snapshot via a CTE.
 */
export function asAdminSelect(expr) {
  return `
with admin as (
  select p.id::text as uid
    from public.profiles p
   where public.normalize_erp_role(p.role) in ('super_admin', 'super_admin_pro')
   order by case public.normalize_erp_role(p.role) when 'super_admin' then 0 else 1 end, p.id
   limit 1
),
claims as (
  select
    set_config('request.jwt.claim.sub', (select uid from admin), false) as a,
    set_config('request.jwt.claims', (select json_build_object('sub', uid, 'role', 'authenticated')::text from admin), false) as b
)
select ${expr} as r from claims`;
}

const isTransientCli = (msg) =>
  /Initialising login role|did not return JSON|ECONN|ETIMEDOUT|fetch failed|i\/o timeout|connection reset|EOF/i.test(msg);

function sleepSync(ms) {
  const n = Math.max(0, Number(ms) || 0);
  // powershell sleep is reliable on Windows; Atomics/SharedArrayBuffer is often unavailable.
  spawnSync("powershell", ["-NoProfile", "-Command", `Start-Sleep -Milliseconds ${n}`], { stdio: "ignore" });
}

/** Global mutex: never run two linked CLI queries at once (login-role contention). */
let cliChain = Promise.resolve();
function withCliLock(fn) {
  const run = cliChain.then(fn, fn);
  cliChain = run.catch(() => {});
  return run;
}

export function dbQuery(sql, spawn = spawnSync, { attempts = 6 } = {}) {
  // Synchronous path used by linkedFin; lock via busy-wait on a flag file would be fragile.
  // Callers must not invoke dbQuery concurrently — apiIo serializes RPCs.
  const file = join(tmpdir(), `pnl-mig-${randomBytes(8).toString("hex")}.sql`);
  writeFileSync(file, sql, "utf8");
  let last = null;
  try {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const r = spawn("npx", ["supabase", "db", "query", "--linked", "-f", file], {
        shell: true, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
      });
      const out = String(r.stdout || "");
      const err = String(r.stderr || "");
      if (r.status === 0) {
        try {
          return parseCliJson(out);
        } catch (e) {
          last = e;
          if (!isTransientCli(String(e.message)) || attempt === attempts) throw e;
        }
      } else {
        last = new Error((err || out).trim() || `supabase db query exit ${r.status}`);
        if (!isTransientCli(last.message) || attempt === attempts) throw last;
      }
      sleepSync(Math.min(15000, 2000 * attempt));
    }
    throw last || new Error("supabase db query failed");
  } finally {
    try { unlinkSync(file); } catch { /* ignore */ }
  }
}

/** Async wrapper when callers need the CLI lock across awaits. */
export function dbQueryAsync(sql, opts) {
  return withCliLock(() => Promise.resolve(dbQuery(sql, spawnSync, opts)));
}

function lastRow(result) {
  const rows = result?.rows;
  if (!rows?.length) return null;
  return rows[rows.length - 1];
}

/** One-shot Site Ledger freshness check (replaces six paged table scans). */
export function siteLedgerFreshnessSql(src, query = dbQuery) {
  const sumOf = (rows) => rows.reduce((x, r) => x + Math.round(Number(r.amount) * 100), 0);
  const exported = {
    sites: src.sites.length,
    periods: src.periods.length,
    rev_lines: src.rev_lines.length,
    rev_sum: sumOf(src.rev_lines),
    exp_lines: src.exp_lines.length,
    exp_sum: sumOf(src.exp_lines),
    budgets: src.budgets.length,
    allocs: src.allocs.length,
  };
  const result = query(`
select jsonb_build_object(
  'sites', (select count(*)::int from finance.sites),
  'periods', (select count(*)::int from finance.period_entries),
  'rev_lines', (select count(*)::int from finance.revenue_entry_lines),
  'rev_sum', (select coalesce(sum(round(amount * 100))::bigint, 0) from finance.revenue_entry_lines),
  'exp_lines', (select count(*)::int from finance.expense_entry_lines where amount <> 0),
  'exp_sum', (select coalesce(sum(round(amount * 100))::bigint, 0) from finance.expense_entry_lines),
  'budgets', (select count(*)::int from finance.budget_versions),
  'allocs', (select count(*)::int from finance.cost_allocations),
  'pnl_sites', (select count(*)::int from finance.pnl_sites)
) v`);
  const live = result.rows[result.rows.length - 1]?.v || result.rows[0]?.v;
  const diff = Object.keys(exported).filter((k) => Number(live[k]) !== Number(exported[k]));
  return { ok: diff.length === 0, live, exported, diff, pnl_sites: live.pnl_sites };
}

/**
 * supabase.schema("finance") stand-in used by runMigration / apiIo.
 * @param {{ rpcNames: Record<string, string[]>, query?: typeof dbQuery }} opts
 */
export function linkedFin({ rpcNames, query = dbQuery, log = () => {} } = {}) {
  return {
    async rpc(fn, named = {}) {
      const names = rpcNames[fn];
      if (!names && !READ_RPCS.has(fn)) {
        return { data: null, error: { message: `Refusing to call ${fn}: not one of the migration's RPCs.` } };
      }
      const args = (names || []).map((n) => sqlArg(named[n] ?? null)).join(", ");
      try {
        const result = query(asAdminSelect(`finance.${fn}(${args})`));
        return { data: lastRow(result)?.r ?? lastRow(result), error: null };
      } catch (e) {
        const msg = String(e.message || e);
        log(`  rpc ${fn} failed`);
        return { data: null, error: { message: msg } };
      }
    },
    from(table) {
      if (!READ_TABLES.has(table) || !IDENT.test(table)) {
        throw new Error(`Refusing to read ${table}`);
      }
      const q = { cols: "*", where: [], from: 0, to: 999 };
      const b = {
        select(cols) {
          const list = String(cols).split(",").map((c) => c.trim());
          if (list.some((c) => !IDENT.test(c))) throw new Error(`Refusing columns on ${table}`);
          q.cols = list.join(",");
          return b;
        },
        eq(col, v) {
          if (!IDENT.test(col)) throw new Error(`Refusing filter on ${table}`);
          q.where.push([col, v]);
          return b;
        },
        order() { return b; },
        range(a, z) { q.from = a; q.to = z; return b; },
        then(ok, ko) {
          const where = q.where.length
            ? ` where ${q.where.map(([c], i) => `${c} = ${sqlArg(q.where[i][1])}`).join(" and ")}`
            : "";
          const sql = `select ${q.cols} from finance.${table}${where} order by 1 offset ${Number(q.from)} limit ${Number(q.to) - Number(q.from) + 1}`;
          return Promise.resolve()
            .then(() => {
              const result = query(sql);
              return { data: result.rows || [], error: null };
            })
            .catch((e) => ({ data: null, error: { message: e.message } }))
            .then(ok, ko);
        },
      };
      return b;
    },
  };
}
