/**
 * Production runner: Site Ledger → new P&L (plan: docs/profit-loss/SITE_LEDGER_TO_PNL_MIGRATION_PLAN.md).
 *
 *   node scripts/pnl-migration/run.mjs --export <export.json> --dry-run <reconciliation.json>            (check only)
 *   node scripts/pnl-migration/run.mjs --export <export.json> --dry-run <reconciliation.json> --execute  (writes)
 *
 * Safety:
 * - You sign in with your own P&L administrator account in this terminal; the password is not echoed or stored.
 * - Site Ledger is only read. The new P&L is written only through its own RPCs (RLS, permissions, validation,
 *   version checks and audit apply); only the 9 RPCs listed in PARAMS can be called.
 * - Refuses unless the dry-run reconciliation is for this exact export (sha256) and has no problems, the live
 *   Site Ledger still matches the export, and you are a P&L administrator.
 * - Without --execute nothing is written. With it you must type the confirmation phrase.
 * - Idempotent: request ids come from Site Ledger row ids, so re-running (same account) resumes and never duplicates.
 * - Afterwards it reconciles production against the export and writes the report and source → target mapping to
 *   docs/profit-loss/migration-run-<timestamp>/.
 */
import { readFileSync, writeFileSync, mkdirSync, openSync, closeSync, unlinkSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import readline from "node:readline";
import { createClient } from "@supabase/supabase-js";
import { migrate } from "./siteLedgerToPnl.mjs";
import { reconcile, exportHash, parseExport, TARGET_TABLES } from "./reconcile.mjs";
import {
  PRODUCTION_REF,
  assertLinkedProduction,
  assertPnlUiWritesOff,
  linkedFin,
  siteLedgerFreshnessSql,
  dbQuery,
} from "./linkedDb.mjs";
import { openLinkedPg, pgFin } from "./linkedPg.mjs";

const RUN_LOCK = resolve("scripts/pnl-migration/.resume.lock");
function acquireRunLock() {
  try {
    const fd = openSync(RUN_LOCK, "wx");
    writeFileSync(fd, `${process.pid} ${new Date().toISOString()}`);
    closeSync(fd);
  } catch {
    throw new Error(`Another migration runner holds ${RUN_LOCK}. Stop it first; only one runner may run.`);
  }
}
function releaseRunLock() {
  try { if (existsSync(RUN_LOCK)) unlinkSync(RUN_LOCK); } catch { /* ignore */ }
}

export const PARAMS = {
  pnl_create_library_component: ["p_request_id", "p_kind", "p_name", "p_default_parent_id"],
  pnl_create_site: ["p_request_id", "p_data"],
  pnl_create_contract: ["p_request_id", "p_site_id", "p_data"],
  pnl_add_contract_component: ["p_request_id", "p_contract_id", "p_expected_version", "p_data"],
  pnl_save_budget_draft: ["p_request_id", "p_contract_id", "p_expected_version", "p_data"],
  pnl_publish_budget_version: ["p_request_id", "p_version_id", "p_expected_version"],
  pnl_save_amortization_schedule: ["p_request_id", "p_contract_id", "p_schedule_id", "p_expected_version", "p_data"],
  pnl_save_monthly_figures: ["p_request_id", "p_contract_id", "p_period_month", "p_expected_version", "p_payload"],
  pnl_update_settings: ["p_request_id", "p_expected_version", "p_data"],
};
export const CONFIRM = (n) => `MIGRATE ${n} SITES`;
const isNetwork = (e) => /fetch failed|network|ECONN|ETIMEDOUT|socket|Initialising login role|did not return JSON|i\/o timeout|connection reset|EOF/i.test(String(e?.message || e));

/** Every row of a table, 1000 at a time (PostgREST page size), ordered by id. */
export async function fetchAll(fin, table, cols) {
  const out = [];
  const select = cols.split(",").includes("id") ? cols : `${cols},id`;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await fin.from(table).select(select).order("id").range(from, from + 999);
    if (error) throw new Error(`Reading ${table}: ${error.message}`);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

/** The I/O migrate() needs, through the API as the signed-in user. */
function sleepMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function apiIo(fin, { log = () => {} } = {}) {
  // One RPC at a time (no parallel CLI / network fan-out).
  let chain = Promise.resolve();
  const serialized = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  const call = (fn, args) => serialized(async () => {
    const names = PARAMS[fn];
    if (!names) throw new Error(`Refusing to call ${fn}: not one of the migration's RPCs.`);
    const named = Object.fromEntries(names.map((n, i) => [n, args[i] ?? null]));
    for (let attempt = 1; ; attempt += 1) {
      const { data, error } = await fin.rpc(fn, named);
      if (!error) return data;
      // Same request id on retry: server replays instead of duplicating.
      if (attempt < 6 && isNetwork(error)) {
        log(`  transient error on ${fn}, retry ${attempt}/5`);
        await sleepMs(1500 * attempt);
        continue;
      }
      const e = new Error(`${fn}: ${error.message}${error.code ? ` [${error.code}]` : ""}`);
      e.cause = error;
      throw e;
    }
  });
  const one = async (q) => { const { data, error } = await q; if (error) throw new Error(error.message); return data; };
  const read = {
    siteCodes: async () => fetchAll(fin, "pnl_sites", "id,code"),
    library: async () => fetchAll(fin, "pnl_component_library", "id,kind,name"),
    draftOf: async (contractId) => (await one(fin.from("pnl_budget_versions").select("id,row_version").eq("contract_id", contractId).eq("status", "draft")))[0] || null,
    settingsVersion: async () => (await one(fin.from("pnl_settings").select("row_version")))[0].row_version,
    monthCountByCode: async () => {
      const sites = await fetchAll(fin, "pnl_sites", "id,code");
      const contracts = await fetchAll(fin, "pnl_contracts", "id,site_id");
      const months = await fetchAll(fin, "pnl_monthly_figures", "id,contract_id");
      const siteOf = Object.fromEntries(contracts.map((c) => [c.id, c.site_id]));
      const codeOf = Object.fromEntries(sites.map((s) => [s.id, String(s.code).trim().toLowerCase()]));
      const out = {};
      for (const m of months) {
        const code = codeOf[siteOf[m.contract_id]];
        if (code) out[code] = (out[code] || 0) + 1;
      }
      return out;
    },
  };
  return { call, read };
}

/** Live Site Ledger vs the export: counts and totals must be equal (read only). */
export async function siteLedgerMatchesExport(fin, src) {
  const sumOf = (rows) => rows.reduce((x, r) => x + Math.round(Number(r.amount) * 100), 0);
  const [sites, periods, rev, exp, budgets, allocs] = await Promise.all([
    fetchAll(fin, "sites", "id"), fetchAll(fin, "period_entries", "id"), fetchAll(fin, "revenue_entry_lines", "id,amount"),
    fetchAll(fin, "expense_entry_lines", "id,amount"), fetchAll(fin, "budget_versions", "id"), fetchAll(fin, "cost_allocations", "id"),
  ]);
  const live = { sites: sites.length, periods: periods.length, rev_lines: rev.length, rev_sum: sumOf(rev), exp_lines: exp.filter((r) => Number(r.amount) !== 0).length,
    exp_sum: sumOf(exp), budgets: budgets.length, allocs: allocs.length };
  const exported = { sites: src.sites.length, periods: src.periods.length, rev_lines: src.rev_lines.length, rev_sum: sumOf(src.rev_lines), exp_lines: src.exp_lines.length,
    exp_sum: sumOf(src.exp_lines), budgets: src.budgets.length, allocs: src.allocs.length };
  const diff = Object.keys(live).filter((k) => live[k] !== exported[k]);
  return { ok: diff.length === 0, live, exported, diff };
}

/** Checks, then (execute) migrate + reconcile. Returns { ok, report }. Throws on a failed check. */
export async function runMigration({ fin, src, exportText, dryRun, execute, confirm, log = console.log, checkFresh = siteLedgerMatchesExport }) {
  // 1. The dry run must be for this exact export, and clean.
  if (dryRun?.kind !== "dry_run" || dryRun.export_sha256 !== exportHash(exportText)) throw new Error("The dry-run report is not for this export. Repeat the dry run on this export first.");
  if (!dryRun.ok || dryRun.problems?.length) throw new Error("The dry run reported problems; fix them first.");
  // 2. The signed-in user must be a P&L administrator.
  const { data: admin, error: ae } = await fin.rpc("pnl_is_administrator");
  if (ae || admin !== true) throw new Error("The signed-in user is not a P&L administrator.");
  // 3. Site Ledger must not have changed since the export.
  const fresh = await checkFresh(fin, src);
  if (!fresh.ok) throw new Error(`Site Ledger changed since the export (${fresh.diff.join(", ")}). Re-export and repeat the dry run.`);
  // 4. The new P&L may hold only this migration's own sites.
  const codes = new Set(src.sites.map((s) => String(s.code).trim().slice(0, 40).toLowerCase()));
  const existing = await fetchAll(fin, "pnl_sites", "id,code");
  const foreign = existing.filter((s) => !codes.has(s.code.toLowerCase()));
  if (foreign.length) throw new Error(`The new P&L already has ${foreign.length} site(s) that are not from Site Ledger.`);
  log(`Checks passed: dry run clean for this export; administrator; Site Ledger unchanged (${fresh.live.sites} sites, ${fresh.live.periods} months); new P&L has ${existing.length} migrated site(s) already.`);
  if (!execute) return { ok: true, checked: true, report: null };

  // 5. Confirmation, then the migration (single-flight).
  if (!(await confirm(CONFIRM(src.sites.length)))) throw new Error("Not confirmed; nothing written.");
  acquireRunLock();
  try {
    const io = apiIo(fin, { log });
    const out = await migrate(src, { ...io, log });
    // 6. Reconcile production against the export — stop on any mismatch.
    const tables = {};
    for (const [t, cols] of Object.entries(TARGET_TABLES)) tables[t] = await fetchAll(fin, t, cols);
    const report = { kind: "production_run", export_sha256: exportHash(exportText), at: new Date().toISOString(), ...reconcile(src, tables, out.excluded), sites: Object.values(out.sites) };
    if (!report.ok) {
      const msg = `RECONCILIATION MISMATCH (${report.problems.length}). First: ${report.problems[0]}`;
      log(msg);
      throw new Error(msg);
    }
    return { ok: true, report, mapping: out.mapping };
  } finally {
    releaseRunLock();
  }
}

/* ---------------------------------------------------------------- command line */

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };

function readEnv() {
  const env = {};
  for (const line of readFileSync(resolve(".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(VITE_SUPABASE_URL|VITE_SUPABASE_ANON_KEY)\s*=\s*"?([^"\s]+)"?/);
    if (m) env[m[1]] = m[2];
  }
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) throw new Error(".env needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.");
  return env;
}

function ask(question, { hidden = false } = {}) {
  return new Promise((done) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); done(a); });
  });
}

async function main() {
  const exportPath = arg("--export");
  const dryRunPath = arg("--dry-run");
  const execute = process.argv.includes("--execute");
  const viaLinkedDb = process.argv.includes("--via-linked-db");
  const confirmPhrase = arg("--confirm-phrase");
  if (!exportPath || !dryRunPath) {
    throw new Error("Usage: node scripts/pnl-migration/run.mjs --export <export.json> --dry-run <reconciliation.json> [--execute] [--via-linked-db] [--confirm-phrase \"MIGRATE N SITES\"]");
  }
  const exportText = readFileSync(exportPath, "utf8");
  const src = parseExport(exportText);
  const dryRun = JSON.parse(readFileSync(dryRunPath, "utf8"));
  assertPnlUiWritesOff(process.env, readFileSync(resolve(".env"), "utf8"));
  console.log(execute ? "MODE: EXECUTE — will write to the new P&L after the checks and confirmation." : "MODE: CHECK ONLY — nothing will be written.");

  let supabase = null;
  let pgClient = null;
  let fin;
  if (viaLinkedDb) {
    assertLinkedProduction();
    // Prefer one persistent Postgres connection (pooler URL). Fall back to per-call CLI if pg open fails.
    try {
      pgClient = await openLinkedPg();
      fin = pgFin(pgClient, { rpcNames: PARAMS, log: console.log });
      console.log(`I/O: linked Postgres session on ${PRODUCTION_REF} (Site Ledger SELECT; P&L RPCs only).`);
    } catch (e) {
      console.log(`I/O: Postgres session unavailable (${String(e.message || e).slice(0, 80)}); falling back to linked CLI.`);
      fin = linkedFin({ rpcNames: PARAMS, log: console.log });
    }
  } else {
    const env = readEnv();
    if (!String(env.VITE_SUPABASE_URL || "").includes(PRODUCTION_REF)) {
      throw new Error(`VITE_SUPABASE_URL is not production ${PRODUCTION_REF}. Nothing written.`);
    }
    supabase = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: true } });
    const email = (process.env.PNL_MIGRATION_EMAIL || (await ask("P&L administrator email: "))).trim();
    const password = process.env.PNL_MIGRATION_PASSWORD || (await ask("Password (not shown): ", { hidden: true }));
    const { error: se } = await supabase.auth.signInWithPassword({ email, password });
    if (se) throw new Error(`Sign-in failed: ${se.message}`);
    fin = supabase.schema("finance");
  }

  const checkFresh = viaLinkedDb && !pgClient
    ? async (_fin, s) => siteLedgerFreshnessSql(s, dbQuery)
    : siteLedgerMatchesExport;

  const res = await runMigration({
    fin, src, exportText, dryRun, execute, checkFresh,
    confirm: async (phrase) => {
      if (confirmPhrase != null) return confirmPhrase === phrase;
      return (await ask(`Type "${phrase}" to write to production: `)).trim() === phrase;
    },
  });
  if (res.checked) { console.log("Check complete. Run again with --execute to migrate."); return 0; }
  const dir = resolve(`docs/profit-loss/migration-run-${res.report.at.replace(/[:.]/g, "-")}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/reconciliation.json`, JSON.stringify(res.report, null, 2));
  writeFileSync(`${dir}/mapping.json`, JSON.stringify(res.mapping, null, 1));
  console.log(`${res.ok ? "RECONCILED: every total matches." : "RECONCILIATION PROBLEMS — see the report; do not enable writes."}\nReport and mapping: ${dir}`);
  if (!res.ok) for (const p of res.report.problems.slice(0, 20)) console.log(`  - ${p}`);
  if (supabase) await supabase.auth.signOut();
  if (pgClient) await pgClient.end().catch(() => {});
  return res.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`STOPPED: ${e.message}\nIf the migration had started, running the same command again with the same account resumes it without duplicates.`);
    process.exit(1);
  });
}
