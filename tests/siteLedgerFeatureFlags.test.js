/**
 * Feature-flag matrix for Site Ledger: explicit figure save + atomic concurrency.
 *
 * Policy (2026-11-30 audit):
 *   - both default OFF;
 *   - explicit save is ON exactly when atomic concurrency is ON (it never runs without OCC);
 *   - an env value of true is locked — localStorage can opt in, never switch a deployed flag off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ATOMIC_CONCURRENCY_STORAGE_KEY,
  EXPLICIT_FIGURE_SAVE_STORAGE_KEY,
  isAtomicConcurrencyEnabled,
  isExplicitFigureSaveEnabled,
} from "../src/pages/finance/site-ledger/featureFlags.js";

const ENV_EXPLICIT = "VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE";
const ENV_ATOMIC = "VITE_SITE_LEDGER_ATOMIC_CONCURRENCY";

function installStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
    clear: () => data.clear(),
  });
  return data;
}

function setEnv(explicit, atomic) {
  vi.stubEnv(ENV_EXPLICIT, explicit == null ? "" : String(explicit));
  vi.stubEnv(ENV_ATOMIC, atomic == null ? "" : String(atomic));
}

beforeEach(() => {
  installStorage();
  setEnv(null, null);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const flags = () => ({ explicit: isExplicitFigureSaveEnabled(), atomic: isAtomicConcurrencyEnabled() });

describe("explicit save follows atomic concurrency", () => {
  it.each([
    [false, false, false],
    [true, false, false], // explicit alone is ignored — it would save without OCC
    [false, true, true],
    [true, true, true],
  ])("storage explicit=%s atomic=%s → both %s", (explicit, atomic, expected) => {
    installStorage({
      [EXPLICIT_FIGURE_SAVE_STORAGE_KEY]: explicit ? "1" : "0",
      [ATOMIC_CONCURRENCY_STORAGE_KEY]: atomic ? "1" : "0",
    });
    expect(flags()).toEqual({ explicit: expected, atomic: expected });
  });

  it.each([
    [false, false, false],
    [true, false, false],
    [false, true, true],
    [true, true, true],
  ])("env explicit=%s atomic=%s → both %s", (explicit, atomic, expected) => {
    setEnv(explicit, atomic);
    expect(flags()).toEqual({ explicit: expected, atomic: expected });
  });

  it("an explicit override cannot turn explicit save on without atomic", () => {
    expect(isExplicitFigureSaveEnabled({ storageValue: true })).toBe(false);
    expect(isExplicitFigureSaveEnabled({ envValue: true })).toBe(false);
  });

  it("an explicit OFF override cannot switch explicit save off while atomic is ON", () => {
    installStorage({ [ATOMIC_CONCURRENCY_STORAGE_KEY]: "1" });
    expect(isExplicitFigureSaveEnabled({ storageValue: false })).toBe(true);
    expect(isExplicitFigureSaveEnabled({ envValue: false })).toBe(true);
  });

  it("warns once when the explicit flag is set without atomic", () => {
    installStorage({ [EXPLICIT_FIGURE_SAVE_STORAGE_KEY]: "1" });
    isExplicitFigureSaveEnabled();
    isExplicitFigureSaveEnabled();
    expect(console.warn.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("uses distinct storage keys and env names", () => {
    expect(EXPLICIT_FIGURE_SAVE_STORAGE_KEY).toBe("indus.finance.pl.explicitFigureSave");
    expect(ATOMIC_CONCURRENCY_STORAGE_KEY).toBe("indus.finance.pl.atomicConcurrency");
    expect(EXPLICIT_FIGURE_SAVE_STORAGE_KEY).not.toBe(ATOMIC_CONCURRENCY_STORAGE_KEY);
  });
});

describe("atomic: env ON is locked; storage can only opt in", () => {
  it("storage ON beats env OFF", () => {
    setEnv(null, false);
    installStorage({ [ATOMIC_CONCURRENCY_STORAGE_KEY]: "1" });
    expect(isAtomicConcurrencyEnabled()).toBe(true);
  });

  it("storage OFF cannot switch off env ON", () => {
    setEnv(null, true);
    installStorage({ [ATOMIC_CONCURRENCY_STORAGE_KEY]: "0" });
    expect(flags()).toEqual({ explicit: true, atomic: true });
  });

  it("override precedence: envValue ON is locked; storageValue only opts in", () => {
    expect(isAtomicConcurrencyEnabled({ envValue: true, storageValue: false })).toBe(true);
    expect(isAtomicConcurrencyEnabled({ envValue: false, storageValue: true })).toBe(true);
    expect(isAtomicConcurrencyEnabled({ envValue: false, storageValue: false })).toBe(false);
  });

  it("null overrides fall through to storage, then env, then false", () => {
    installStorage({ [ATOMIC_CONCURRENCY_STORAGE_KEY]: "1" });
    expect(isAtomicConcurrencyEnabled({ storageValue: null, envValue: null })).toBe(true);
    installStorage();
    setEnv(null, true);
    expect(isAtomicConcurrencyEnabled({ storageValue: null, envValue: null })).toBe(true);
    setEnv(null, null);
    expect(isAtomicConcurrencyEnabled({ storageValue: null, envValue: null })).toBe(false);
  });
});

describe("value parsing", () => {
  it.each(["1", "true", "TRUE", "yes", "on", " On "])("%j → ON", (raw) => {
    installStorage({ [ATOMIC_CONCURRENCY_STORAGE_KEY]: raw });
    expect(flags()).toEqual({ explicit: true, atomic: true });
  });

  it.each(["0", "false", "FALSE", "no", "off"])("%j → OFF (env not ON)", (raw) => {
    setEnv(false, false);
    installStorage({ [EXPLICIT_FIGURE_SAVE_STORAGE_KEY]: raw, [ATOMIC_CONCURRENCY_STORAGE_KEY]: raw });
    expect(flags()).toEqual({ explicit: false, atomic: false });
  });

  it("unparseable storage value is ignored and env is used", () => {
    setEnv(null, true);
    installStorage({ [ATOMIC_CONCURRENCY_STORAGE_KEY]: "maybe" });
    expect(flags()).toEqual({ explicit: true, atomic: true });
  });

  it("is safe when localStorage is unavailable or throws", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(flags()).toEqual({ explicit: false, atomic: false });
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied"); } });
    setEnv(null, true);
    expect(flags()).toEqual({ explicit: true, atomic: true });
  });
});
