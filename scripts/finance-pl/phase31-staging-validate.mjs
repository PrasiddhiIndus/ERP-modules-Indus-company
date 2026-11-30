#!/usr/bin/env node
/**
 * Phase 3.1 — Staging-only migration + RPC validation for finance concurrency.
 *
 * HARD GUARDS (abort immediately on failure):
 *  - Never uses production project ref wbyzhknaqcjqqtwopupl
 *  - Never uses retired staging project ref xjzhlbpgnpcmbdlufhwo
 *  - Never falls back to SUPABASE_URL / VITE_SUPABASE_URL / .env / .env.server
 *  - Requires explicit STAGING_PROJECT_REF + matching STAGING_SUPABASE_URL
 *  - Requires PHASE31_CONFIRM_REF equal to STAGING_PROJECT_REF
 *  - Requires STAGING_ENV_CLASS in {nonprod,staging,qa}
 *  - Never prints credential values (keys are redacted in all output)
 *
 * Credentials (local secrets only — do not commit):
 *   .env.server.staging  OR  process env:
 *     STAGING_SUPABASE_URL
 *     STAGING_SUPABASE_SERVICE_ROLE_KEY
 *     STAGING_PROJECT_REF=<approved-nonprod-ref>
 *     PHASE31_CONFIRM_REF=<same-ref>
 *     STAGING_ENV_CLASS=nonprod
 *
 * Optional:
 *   STAGING_DB_URL          direct Postgres URL (for JWT-impersonation write tests)
 *   PHASE31_APPLY=1         print apply instructions only (does not write via PostgREST)
 *   PHASE31_ROLLBACK=1      print rollback instructions (SQL must be run in staging editor/psql)
 *   PHASE31_SKIP_WRITE=1    identity + read recon only
 *   PHASE31_RUN_WRITES=1    attempt write suite via STAGING_DB_URL when present
 */

import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');
const PROD_REF = 'wbyzhknaqcjqqtwopupl';
const RETIRED_STAGING_REF = 'xjzhlbpgnpcmbdlufhwo';
const MIGRATION = join(ROOT, 'supabase/migrations/20261127140000_finance_period_concurrency_atomic.sql');
const ROLLBACK = join(ROOT, 'supabase/migrations/20261127140000_finance_period_concurrency_atomic.rollback.sql');
const STAGING_ENV_FILE = join(ROOT, '.env.server.staging');
const ALLOWED_ENV_CLASS = new Set(['nonprod', 'staging', 'qa']);

const results = [];
function record(name, status, detail = '') {
  results.push({ name, status, detail });
  const tag = status === 'PASS' ? 'PASS' : status === 'SKIP' ? 'SKIP' : 'FAIL';
  console.log(`[${tag}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function redact(value) {
  const s = String(value || '');
  if (!s) return '(empty)';
  if (s.length <= 8) return '***';
  return `${s.slice(0, 4)}…${s.slice(-4)} (len=${s.length})`;
}

function projectRefFromUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host.split('.')[0] || '';
  } catch {
    return '';
  }
}

/** Load KEY=VALUE from .env.server.staging without printing values. Never loads .env / .env.server. */
function loadStagingEnvFile() {
  if (!existsSync(STAGING_ENV_FILE)) return false;
  const text = readFileSync(STAGING_ENV_FILE, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = val;
    }
  }
  return true;
}

function assertNonProdIdentity({ url, projectRef, confirmRef, envClass }) {
  if (!url) throw new Error('ABORT: STAGING_SUPABASE_URL missing');
  if (!projectRef) throw new Error('ABORT: STAGING_PROJECT_REF missing (explicit approved non-prod ref required)');
  if (!confirmRef) {
    throw new Error('ABORT: PHASE31_CONFIRM_REF missing (must equal STAGING_PROJECT_REF)');
  }
  if (confirmRef !== projectRef) {
    throw new Error('ABORT: PHASE31_CONFIRM_REF does not match STAGING_PROJECT_REF');
  }
  if (!ALLOWED_ENV_CLASS.has(String(envClass || '').toLowerCase())) {
    throw new Error(
      `ABORT: STAGING_ENV_CLASS must be one of ${[...ALLOWED_ENV_CLASS].join(', ')} (got ${envClass || '(empty)'})`,
    );
  }

  const urlRef = projectRefFromUrl(url);
  if (!urlRef) throw new Error('ABORT: could not parse project ref from STAGING_SUPABASE_URL');
  if (urlRef !== projectRef) {
    throw new Error(
      `ABORT: URL ref (${urlRef}) does not match STAGING_PROJECT_REF (${projectRef})`,
    );
  }
  if (projectRef === PROD_REF || urlRef === PROD_REF) {
    throw new Error(`ABORT: PRODUCTION ref ${PROD_REF} is forbidden`);
  }
  if (projectRef === RETIRED_STAGING_REF || urlRef === RETIRED_STAGING_REF) {
    throw new Error(
      `ABORT: retired staging ref ${RETIRED_STAGING_REF} is not an approved Phase 3.1 target`,
    );
  }
  return urlRef;
}

async function countTable(client, table) {
  const { count, error } = await client.schema('finance').from(table).select('id', { count: 'exact', head: true });
  if (error) throw new Error(`${table}: ${error.message}`);
  return count;
}

async function sumAmounts(client, table, column = 'amount') {
  // PostgREST cannot SUM easily without RPC; sample checksum via limited fetch is weaker.
  // Prefer STAGING_DB_URL path for true financial recon when available.
  const { data, error } = await client.schema('finance').from(table).select(column).limit(10000);
  if (error) throw new Error(`${table} sum probe: ${error.message}`);
  return (data || []).reduce((acc, row) => acc + Number(row[column] || 0), 0);
}

async function main() {
  console.log('Phase 3.1 staging validator');
  console.log(`Guards: refuse prod=${PROD_REF}; refuse retired=${RETIRED_STAGING_REF}; no prod env fallback`);

  const loadedFile = loadStagingEnvFile();
  console.log(`Secrets file .env.server.staging: ${loadedFile ? 'loaded (values not printed)' : 'absent — using process env only'}`);

  // Explicit refusal of production env fallback
  if (process.env.SUPABASE_URL && !process.env.STAGING_SUPABASE_URL) {
    console.error('ABORT: SUPABASE_URL is set but STAGING_SUPABASE_URL is not. Refusing production fallback.');
    process.exit(2);
  }
  if (process.env.VITE_SUPABASE_URL && !process.env.STAGING_SUPABASE_URL) {
    console.error('ABORT: VITE_SUPABASE_URL present without STAGING_SUPABASE_URL. Refusing production fallback.');
    process.exit(2);
  }

  const url = String(process.env.STAGING_SUPABASE_URL || '').trim();
  const key = String(process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const projectRef = String(process.env.STAGING_PROJECT_REF || '').trim();
  const confirmRef = String(process.env.PHASE31_CONFIRM_REF || '').trim();
  const envClass = String(process.env.STAGING_ENV_CLASS || '').trim().toLowerCase();

  if (!url || !key || !projectRef || !confirmRef || !envClass) {
    console.error(`
Phase 3.1 blocked: approved non-production staging identity/credentials not configured.

Required (via .env.server.staging or process env — never commit secrets):
  STAGING_SUPABASE_URL=https://<approved-nonprod-ref>.supabase.co
  STAGING_SUPABASE_SERVICE_ROLE_KEY=<staging service_role only>
  STAGING_PROJECT_REF=<approved-nonprod-ref>
  PHASE31_CONFIRM_REF=<same approved-nonprod-ref>
  STAGING_ENV_CLASS=nonprod

Forbidden:
  ${PROD_REF} (production)
  ${RETIRED_STAGING_REF} (retired — not approved)
  Any fallback to .env / .env.server / SUPABASE_URL / VITE_SUPABASE_URL

See: docs/finance-pl/PNL_PHASE3_1_STAGING_PREP.md
`);
    process.exit(2);
  }

  let ref;
  try {
    ref = assertNonProdIdentity({ url, projectRef, confirmRef, envClass });
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(2);
  }

  console.log(`Identity OK: ref=${ref} class=${envClass}`);
  console.log(`Key present: ${redact(key)}`);
  console.log(
    `Flags: APPLY=${process.env.PHASE31_APPLY || '0'} ROLLBACK=${process.env.PHASE31_ROLLBACK || '0'} SKIP_WRITE=${process.env.PHASE31_SKIP_WRITE || '0'} RUN_WRITES=${process.env.PHASE31_RUN_WRITES || '0'}`,
  );

  const client = createClient(url.replace(/\/$/, ''), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Identity / connectivity probe
  const { data: sitesProbe, error: sitesErr } = await client
    .schema('finance')
    .from('sites')
    .select('id, code, name')
    .limit(3);
  if (sitesErr) {
    record('finance.sites identity probe', 'FAIL', sitesErr.message);
    console.error('Aborting — cannot positively identify finance schema on target.');
    process.exit(1);
  }
  record('finance.sites identity probe', 'PASS', `${sitesProbe?.length || 0} sample rows`);

  const before = {
    sites: await countTable(client, 'sites'),
    periods: await countTable(client, 'period_entries'),
    revLines: await countTable(client, 'revenue_entry_lines'),
    expLines: await countTable(client, 'expense_entry_lines'),
    structure: await countTable(client, 'site_expense_structure'),
    budgets: await countTable(client, 'budget_versions'),
  };
  console.log('Before counts:', before);

  let beforeRevSum = null;
  let beforeExpSum = null;
  try {
    beforeRevSum = await sumAmounts(client, 'revenue_entry_lines');
    beforeExpSum = await sumAmounts(client, 'expense_entry_lines');
    record('amount checksum sample (≤10k rows)', 'PASS', `rev=${beforeRevSum} exp=${beforeExpSum}`);
  } catch (e) {
    record('amount checksum sample', 'SKIP', String(e.message || e));
  }

  if (process.env.PHASE31_APPLY === '1') {
    console.log('NOTE: PostgREST cannot apply DDL. Apply on STAGING SQL editor / psql only:');
    console.log(`  ${MIGRATION}`);
    console.log('Then re-run without PHASE31_APPLY.');
    process.exit(0);
  }

  if (process.env.PHASE31_ROLLBACK === '1') {
    console.log('NOTE: Run rollback on STAGING SQL editor / psql only after write tests:');
    console.log(`  ${ROLLBACK}`);
    console.log('Then verify legacy write path + financial row integrity.');
    process.exit(0);
  }

  // Migration presence
  const { error: atomicErr } = await client.schema('finance').rpc('save_period_entry_atomic', {
    p_site_id: '00000000-0000-4000-8000-000000000000',
    p_period_key: '2099-01',
    p_notes: null,
    p_status: 'submitted',
    p_expected_revision: 0,
    p_request_id: 'phase31-probe',
    p_revenue_rows: [],
    p_expense_rows: [],
  });
  if (atomicErr && /Could not find the function|PGRST202|404/i.test(atomicErr.message || '')) {
    record('save_period_entry_atomic present', 'FAIL', 'migration not applied');
    console.error('Apply Phase 3 migration on this staging project, then re-run.');
    process.exit(3);
  }
  record('save_period_entry_atomic reachable', 'PASS', atomicErr ? `probe: ${atomicErr.message}` : 'ok');

  const { error: structErr } = await client.schema('finance').rpc('apply_site_structure_diff', {
    p_site_id: '00000000-0000-4000-8000-000000000000',
    p_expected_setup_revision: 0,
    p_remove_child_ids: [],
    p_upsert_rows: [],
    p_block_remove_with_history: true,
  });
  if (structErr && /Could not find the function|PGRST202|404/i.test(structErr.message || '')) {
    record('apply_site_structure_diff present', 'FAIL', structErr.message);
  } else {
    record('apply_site_structure_diff reachable', 'PASS', structErr ? `probe: ${structErr.message}` : 'ok');
  }

  const { error: revColErr } = await client.schema('finance').from('period_entries').select('id, revision').limit(1);
  record('period_entries.revision', revColErr ? 'FAIL' : 'PASS', revColErr?.message || '');
  const { error: setupColErr } = await client.schema('finance').from('sites').select('id, setup_revision').limit(1);
  record('sites.setup_revision', setupColErr ? 'FAIL' : 'PASS', setupColErr?.message || '');
  const { error: reqTableErr } = await client.schema('finance').from('period_save_requests').select('request_id').limit(1);
  record('period_save_requests table', reqTableErr ? 'FAIL' : 'PASS', reqTableErr?.message || '');

  if (process.env.PHASE31_SKIP_WRITE === '1') {
    record('write suite', 'SKIP', 'PHASE31_SKIP_WRITE=1');
  } else if (process.env.PHASE31_RUN_WRITES === '1') {
    if (!process.env.STAGING_DB_URL) {
      record(
        'authenticated write suite',
        'SKIP',
        'PHASE31_RUN_WRITES=1 but STAGING_DB_URL missing — use SQL pack supabase/finance_pl_phase31_staging_tests.sql',
      );
    } else {
      record(
        'authenticated write suite',
        'SKIP',
        'Direct DB write harness not embedded here — run supabase/finance_pl_phase31_staging_tests.sql on staging',
      );
    }
  } else {
    record(
      'authenticated write suite',
      'SKIP',
      'set PHASE31_RUN_WRITES=1 and run SQL pack with two JWT users / SQL editor',
    );
  }

  const after = {
    sites: await countTable(client, 'sites'),
    periods: await countTable(client, 'period_entries'),
    revLines: await countTable(client, 'revenue_entry_lines'),
    expLines: await countTable(client, 'expense_entry_lines'),
    structure: await countTable(client, 'site_expense_structure'),
    budgets: await countTable(client, 'budget_versions'),
  };
  console.log('After counts:', after);

  let drift = false;
  for (const k of Object.keys(before)) {
    if (before[k] !== after[k]) {
      drift = true;
      record(`count drift ${k}`, 'FAIL', `${before[k]} -> ${after[k]}`);
    }
  }
  if (!drift) record('row-count reconciliation (probe session)', 'PASS');

  if (beforeRevSum != null && beforeExpSum != null) {
    const afterRevSum = await sumAmounts(client, 'revenue_entry_lines');
    const afterExpSum = await sumAmounts(client, 'expense_entry_lines');
    if (afterRevSum === beforeRevSum && afterExpSum === beforeExpSum) {
      record('amount checksum reconciliation', 'PASS');
    } else {
      record(
        'amount checksum reconciliation',
        'FAIL',
        `rev ${beforeRevSum}->${afterRevSum}; exp ${beforeExpSum}->${afterExpSum}`,
      );
    }
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  console.log(`\nSummary: ${results.length} checks — ${results.filter((r) => r.status === 'PASS').length} PASS, ${results.filter((r) => r.status === 'SKIP').length} SKIP, ${failed.length} FAIL`);
  console.log('Production migration count this run: 0');
  if (failed.length) process.exit(4);
}

main().catch((e) => {
  console.error('ABORT:', e?.message || e);
  process.exit(1);
});
