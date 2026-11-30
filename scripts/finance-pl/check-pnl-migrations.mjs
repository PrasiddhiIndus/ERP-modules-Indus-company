#!/usr/bin/env node
/**
 * CI guard for the Finance → P&L concurrency rollout (run before the production build).
 *
 * Fails when:
 *   1. the "retire legacy writes" migration (B) sits in supabase/migrations/ — where
 *      `supabase db push` would apply it together with everything else — unless the build is
 *      the atomic frontend AND PNL_ATOMIC_FRONTEND_LIVE=true confirms it is already live;
 *   2. migration B exists without migration A;
 *   3. explicit figure save is switched on without atomic concurrency;
 *   4. atomic concurrency is switched on but migration A is not in the repo.
 *
 * Usage: node scripts/finance-pl/check-pnl-migrations.mjs   (reads process.env)
 */
import { existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const MIGRATION_A = "20261130140000_finance_pl_concurrency_atomic.sql";
export const MIGRATION_B = "20261130141000_finance_pl_retire_legacy_writes.sql";

const isOn = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

/**
 * @param {{ migrations: string[], manual: string[], env: Record<string, string|undefined> }} input
 * @returns {string[]} problems (empty = OK)
 */
export function checkPnlMigrations({ migrations, manual, env }) {
  const problems = [];
  const atomic = isOn(env.VITE_SITE_LEDGER_ATOMIC_CONCURRENCY);
  const explicit = isOn(env.VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE);
  const frontendLive = isOn(env.PNL_ATOMIC_FRONTEND_LIVE);
  const hasA = migrations.includes(MIGRATION_A);
  const bInMigrations = migrations.some((f) => /finance_pl_retire_legacy_writes/.test(f));
  const bAnywhere = bInMigrations || manual.some((f) => /finance_pl_retire_legacy_writes/.test(f));

  if (bInMigrations && !(atomic && frontendLive)) {
    problems.push(
      `${MIGRATION_B} is in supabase/migrations/, so "supabase db push" would apply it now. `
      + "It breaks every figure save on a frontend without atomic concurrency. Keep it in supabase/manual/ "
      + "until the atomic frontend is live, then set VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true and "
      + "PNL_ATOMIC_FRONTEND_LIVE=true for this build.",
    );
  }
  if (bAnywhere && !hasA) {
    problems.push(`${MIGRATION_B} exists but ${MIGRATION_A} is missing from supabase/migrations/.`);
  }
  if (explicit && !atomic) {
    problems.push(
      "VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE=true without VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true: "
      + "explicit save requires atomic concurrency (set both, or neither).",
    );
  }
  if (atomic && !hasA) {
    problems.push(`VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true but ${MIGRATION_A} is not in supabase/migrations/.`);
  }
  return problems;
}

function list(dir) {
  const p = resolve(ROOT, dir);
  return existsSync(p) ? readdirSync(p).filter((f) => f.endsWith(".sql")) : [];
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = checkPnlMigrations({
    migrations: list("supabase/migrations"),
    manual: list("supabase/manual"),
    env: process.env,
  });
  if (problems.length) {
    for (const msg of problems) console.error(`✖ P&L migration guard: ${msg}`);
    process.exit(1);
  }
  console.log("✓ P&L migration guard: order and flags are safe.");
}
