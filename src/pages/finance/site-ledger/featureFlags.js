/**
 * Site Ledger / P&L feature flags.
 *
 * Both flags default OFF (legacy autosave path) until the deployment enables them.
 *
 * Production enable (both together, after migration 20261130140000 is applied and verified):
 *   VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true
 *   VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE=true
 * An env value of true is locked: localStorage cannot switch it off in that build.
 * Explicit save is ON exactly when atomic is ON (never one without the other).
 *
 * Testing before the env is switched (staging / one browser):
 *   localStorage.setItem("indus.finance.pl.atomicConcurrency", "1")
 *
 * Rollback: rebuild with both env vars unset/false, after rolling back
 * 20261130141000_finance_pl_retire_legacy_writes.sql (see docs/finance-pl/PNL_CONCURRENCY_DEPLOY_RUNBOOK.md).
 */

export const EXPLICIT_FIGURE_SAVE_STORAGE_KEY = "indus.finance.pl.explicitFigureSave";
export const ATOMIC_CONCURRENCY_STORAGE_KEY = "indus.finance.pl.atomicConcurrency";

function parseFlag(raw) {
  if (raw == null || raw === "") return null;
  const v = String(raw).trim().toLowerCase();
  if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  if (v === "0" || v === "false" || v === "no" || v === "off") return false;
  return null;
}

function readEnvNamed(name) {
  try {
    return parseFlag(import.meta?.env?.[name]);
  } catch {
    return null;
  }
}

function readStorageNamed(key) {
  try {
    if (typeof localStorage === "undefined") return null;
    return parseFlag(localStorage.getItem(key));
  } catch {
    return null;
  }
}

/**
 * Resolution order:
 *   1. Deployment env ON  → ON, locked. A browser's localStorage cannot turn a production
 *      safety feature off (once legacy writes are retired in the database, the legacy path
 *      would only fail).
 *   2. localStorage value (opt-in for testing before the env is switched on).
 *   3. env OFF / unset    → OFF.
 */
function resolveFlag(storageKey, envName, overrides = undefined) {
  const env = overrides && "envValue" in overrides && overrides.envValue != null
    ? !!overrides.envValue
    : readEnvNamed(envName);
  if (env === true) return true;
  const storage = overrides && "storageValue" in overrides && overrides.storageValue != null
    ? !!overrides.storageValue
    : readStorageNamed(storageKey);
  if (storage != null) return storage;
  return false;
}

let warnedExplicitWithoutAtomic = false;

/**
 * Explicit Save + IndexedDB drafts. ON exactly when atomic concurrency (OCC) is ON:
 *   - atomic ON  → explicit ON (conflicts are resolved by the user, never by a background autosave);
 *   - atomic OFF → explicit OFF, even if its own flag is set. Explicit save without OCC would
 *     write through the legacy path with no revision check, so that combination never runs.
 * @param {{ envValue?: boolean|null, storageValue?: boolean|null }} [overrides]
 */
export function isExplicitFigureSaveEnabled(overrides = undefined) {
  const atomic = isAtomicConcurrencyEnabled();
  if (!atomic && !warnedExplicitWithoutAtomic
      && resolveFlag(EXPLICIT_FIGURE_SAVE_STORAGE_KEY, "VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE", overrides)) {
    warnedExplicitWithoutAtomic = true;
    try {
      console.warn("[Site Ledger] Explicit figure save is ignored: it requires VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true.");
    } catch { /* ignore */ }
  }
  return atomic;
}

/**
 * Phase 3: atomic period save + setup revision OCC.
 * Default OFF. Enable:
 *   VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true
 *   localStorage.setItem("indus.finance.pl.atomicConcurrency", "1")
 *
 * @param {{ envValue?: boolean|null, storageValue?: boolean|null }} [overrides]
 */
export function isAtomicConcurrencyEnabled(overrides = undefined) {
  return resolveFlag(
    ATOMIC_CONCURRENCY_STORAGE_KEY,
    "VITE_SITE_LEDGER_ATOMIC_CONCURRENCY",
    overrides,
  );
}
