/**
 * Persistent Postgres I/O for the migration runner (much faster than one CLI login per RPC).
 * Uses the linked project's pooler URL from supabase/.temp/pooler-url (never printed).
 * Site Ledger: SELECT only. Writes: only the allow-listed finance.pnl_* RPCs, as a Super Admin.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { PRODUCTION_REF, linkedProjectRef, sqlArg, asAdminSelect } from "./linkedDb.mjs";

const READ_TABLES = new Set([
  "pnl_sites", "pnl_contracts", "pnl_monthly_figures", "pnl_revenue_lines", "pnl_expense_lines",
  "pnl_amortization_schedules", "pnl_amortization_installments", "pnl_budget_revenue_lines",
  "pnl_budget_expense_lines", "pnl_budget_versions", "pnl_component_library", "pnl_settings",
  "sites", "period_entries", "revenue_entry_lines", "expense_entry_lines", "budget_versions", "cost_allocations",
]);
const IDENT = /^[a-z_][a-z0-9_]*$/;
const READ_RPCS = new Set(["pnl_is_administrator"]);

function poolerUrl(read = readFileSync) {
  const url = String(read("supabase/.temp/pooler-url", "utf8")).trim();
  if (!url.startsWith("postgres")) throw new Error("supabase/.temp/pooler-url is missing or invalid.");
  const parsed = new URL(url);
  if (!parsed.password) throw new Error("pooler-url has no password; use linked CLI I/O instead.");
  return url;
}

/** Open one client; caller must end() it. Verifies linked production ref first. */
export async function openLinkedPg({ read = readFileSync } = {}) {
  const ref = linkedProjectRef(read);
  if (ref !== PRODUCTION_REF) throw new Error(`Linked project is ${ref}, expected production ${PRODUCTION_REF}.`);
  const client = new pg.Client({ connectionString: poolerUrl(read), ssl: { rejectUnauthorized: false } });
  await client.connect();
  return client;
}

/**
 * supabase.schema("finance") stand-in over a live pg client.
 * @param {import('pg').Client} client
 */
export function pgFin(client, { rpcNames, log = () => {} } = {}) {
  return {
    async rpc(fn, named = {}) {
      const names = rpcNames[fn];
      if (!names && !READ_RPCS.has(fn)) {
        return { data: null, error: { message: `Refusing to call ${fn}: not one of the migration's RPCs.` } };
      }
      const args = (names || []).map((n) => sqlArg(named[n] ?? null)).join(", ");
      try {
        const sql = asAdminSelect(`finance.${fn}(${args})`);
        const res = await client.query(sql);
        const row = res.rows[res.rows.length - 1];
        return { data: row?.r ?? null, error: null };
      } catch (e) {
        log(`  rpc ${fn} failed`);
        return { data: null, error: { message: String(e.message || e) } };
      }
    },
    from(table) {
      if (!READ_TABLES.has(table) || !IDENT.test(table)) throw new Error(`Refusing to read ${table}`);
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
          const params = [];
          const where = q.where.length
            ? ` where ${q.where.map(([c, v]) => { params.push(v); return `${c} = $${params.length}`; }).join(" and ")}`
            : "";
          const sql = `select ${q.cols} from finance.${table}${where} order by 1 offset ${Number(q.from)} limit ${Number(q.to) - Number(q.from) + 1}`;
          return client.query(sql, params)
            .then((r) => ({ data: r.rows, error: null }))
            .catch((e) => ({ data: null, error: { message: e.message } }))
            .then(ok, ko);
        },
      };
      return b;
    },
  };
}
