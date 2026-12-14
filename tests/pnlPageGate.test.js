/**
 * P&L module page gate and User Management keys (pnl, pnl.fire, pnl.safety).
 *
 * - `pnl` / `pnl.fire` / `pnl.safety` open the P&L page only — not Site Ledger or other Finance pages.
 * - They show the Finance section in the sidebar; Super Admin / Super Admin Pro keep the page.
 * - Site Ledger's finance.pl keys and the Finance module are unchanged and do not grant P&L keys.
 * - In User Management the P&L page is opt-in under Finance: granting Finance or "all pages" never ticks it.
 */
import { describe, expect, it } from 'vitest';
import {
  NAV_MODULE_TREE,
  PNL_APP_PATH,
  PNL_SUBMODULE_KEY,
  ROLES,
  canSeeNavPath,
  canSeePnlPage,
  canSeeSubModule,
  getAccessibleModules,
  getAccessibleSubModulePaths,
  getNavVisibleModuleKeys,
  isPathAllowed,
  isPnlAccessKey,
} from '../src/config/roles.js';
import {
  applyModuleToggle,
  buildAccessTree,
  clearModule,
  moduleOwnsKey,
  selectAllPagesInModule,
} from '../src/pages/userManagement/accessTree/accessModel.js';

const SITE_LEDGER = '/app/accounts-finance/reports/site-ledger';
const profile = (subs, extra = {}) => ({ role: ROLES.MANAGER, allowed_modules: [], allowed_sub_modules: subs, ...extra });
const opens = (p, path) => isPathAllowed(path, getAccessibleModules(p), getAccessibleSubModulePaths(p));

describe('navigation lists (canSeeNavPath) follow the same rule as the sidebar', () => {
  const nav = (p) => {
    const mods = getAccessibleModules(p);
    return canSeeNavPath(PNL_APP_PATH, { profile: p, accessibleModules: mods, subModulePaths: getAccessibleSubModulePaths(p) });
  };
  it.each([[ROLES.SUPER_ADMIN], [ROLES.SUPER_ADMIN_PRO]])('%s sees the P&L page without a key', (role) => {
    const p = { role, allowed_modules: [], allowed_sub_modules: [] };
    expect(nav(p)).toBe(true);
    expect(canSeePnlPage(p, getAccessibleModules(p))).toBe(true);
  });
  it('a key holder sees it; Finance or Site Ledger holders without a pnl key do not', () => {
    expect(nav(profile(['pnl.safety']))).toBe(true);
    expect(nav(profile(['finance.pl']))).toBe(false);
    expect(nav(profile([], { allowed_modules: ['finance'] }))).toBe(false);
    expect(nav({ role: ROLES.ADMIN, allowed_modules: ['finance'], allowed_sub_modules: [] })).toBe(false);
  });
});

describe('route gate', () => {
  it.each([['pnl'], ['pnl.fire'], ['pnl.safety'], ['pnl', 'pnl.fire']])('%s opens the P&L page only', (...keys) => {
    const p = profile(keys);
    expect(opens(p, PNL_APP_PATH)).toBe(true);
    expect(opens(p, SITE_LEDGER)).toBe(false);
    expect(opens(p, '/app/accounts-finance/bank-formats')).toBe(false);
    expect(getNavVisibleModuleKeys(p, getAccessibleModules(p)).has('finance')).toBe(true);
  });

  it('no key: no P&L page, no Finance section', () => {
    const p = profile([]);
    expect(opens(p, PNL_APP_PATH)).toBe(false);
    expect(getNavVisibleModuleKeys(p, getAccessibleModules(p)).has('finance')).toBe(false);
  });

  it('Site Ledger keys are unchanged (they still open Finance routes; the database gives them no P&L data)', () => {
    const p = profile(['finance.pl']);
    expect(opens(p, SITE_LEDGER)).toBe(true);
    expect(canSeeSubModule(p, getAccessibleModules(p), PNL_SUBMODULE_KEY)).toBe(false);
  });

  it('Super Admin and Super Admin Pro keep the page', () => {
    for (const role of [ROLES.SUPER_ADMIN, ROLES.SUPER_ADMIN_PRO]) {
      const p = profile([], { role });
      expect(getAccessibleSubModulePaths(p).has(PNL_APP_PATH)).toBe(true);
      expect(opens(p, PNL_APP_PATH)).toBe(true);
    }
  });

  it('recognises only pnl keys', () => {
    expect(['pnl', 'pnl.fire', 'pnl.safety'].every(isPnlAccessKey)).toBe(true);
    expect(['finance.pl', 'pnlx', 'finance.pnl', ''].some(isPnlAccessKey)).toBe(false);
  });
});

describe('User Management access tree', () => {
  const financeDef = NAV_MODULE_TREE.find((m) => m.value === 'finance');
  const pnlDef = financeDef.subModules.find((s) => s.value === 'pnl');

  it('lists P&L as an opt-in Finance page with Fire / Safety scopes', () => {
    expect(pnlDef).toMatchObject({ optIn: true, pathPrefix: PNL_APP_PATH });
    expect(pnlDef.tabModules.map((t) => [t.value, t.optIn])).toEqual([['pnl.fire', true], ['pnl.safety', true]]);
    const tree = buildAccessTree('');
    const finance = (Array.isArray(tree) ? tree : tree.modules || []).find((m) => m.key === 'finance');
    expect(finance.pages.some((p) => p.key === 'pnl')).toBe(true);
  });

  it('Finance owns the pnl keys in the editor', () => {
    expect(moduleOwnsKey('finance', 'pnl')).toBe(true);
    expect(moduleOwnsKey('finance', 'pnl.fire')).toBe(true);
    expect(moduleOwnsKey('hr', 'pnl')).toBe(false);
  });

  it('granting Finance or "all pages" never ticks P&L, and keeps an existing P&L grant', () => {
    const form = { allowed_modules: [], allowed_sub_modules: ['pnl', 'pnl.fire', 'finance.bank-formats'] };
    const full = applyModuleToggle(form, 'finance');
    expect(full.allowed_modules).toContain('finance');
    expect(full.allowed_sub_modules).toEqual(expect.arrayContaining(['pnl', 'pnl.fire']));
    const tree = buildAccessTree('');
    const finance = (Array.isArray(tree) ? tree : tree.modules || []).find((m) => m.key === 'finance');
    const all = selectAllPagesInModule({ allowed_modules: [], allowed_sub_modules: [] }, finance);
    expect(all.allowed_sub_modules).not.toContain('pnl');
    expect(clearModule(form, finance).allowed_sub_modules).toEqual([]);
  });
});
