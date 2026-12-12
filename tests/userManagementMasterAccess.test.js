/**
 * User Management: Task Allotment page key + separate Master Access, and the guarantee that
 * existing permissions are unchanged (no stored key is added, removed or reinterpreted).
 * Database side: tests/projectsTaskAllotmentMasterAccess.test.js.
 */
import { describe, expect, it } from 'vitest';
import {
  NAV_MODULE_TREE,
  PETTY_CASH_APP_PATH,
  PETTY_CASH_MANAGE_MASTERS_KEY,
  TASK_ALLOTMENT_APP_PATH,
  TASK_ALLOTMENT_MASTER_KEY,
  TASK_ALLOTMENT_SUBMODULE_KEY,
  canSeeNavPath,
  getAccessibleModules,
  getAccessibleSubModulePaths,
  isPathAllowed,
} from '../src/config/roles.js';
import {
  OPT_IN_SUB_MODULE_KEYS,
  applyModuleToggle,
  applySubToggle,
  buildAccessTree,
  clearTabs,
  selectAllTabs,
} from '../src/pages/userManagement/accessTree/accessModel.js';

const profile = (over = {}) => ({
  id: 'u1',
  role: 'executive',
  team: 'HR',
  email: 'u1@x.test',
  allowed_modules: [],
  allowed_sub_modules: [],
  is_active: true,
  ...over,
});
const access = (p) => {
  const mods = getAccessibleModules(p);
  const paths = getAccessibleSubModulePaths(p);
  return {
    mods,
    paths,
    opens: (path) => isPathAllowed(path, mods, paths, p),
    sees: (path) => canSeeNavPath(path, { profile: p, accessibleModules: mods, subModulePaths: paths }),
  };
};
const projectsPage = (key) => NAV_MODULE_TREE.find((m) => m.value === 'projects').subModules.find((s) => s.value === key);
const treePage = (modKey, pageKey) => buildAccessTree('').find((m) => m.key === modKey).pages.find((p) => p.key === pageKey);

describe('Page registry: Task Allotment', () => {
  it('lists Task Allotment as its own Projects page with a separate opt-in Master Access', () => {
    const page = projectsPage(TASK_ALLOTMENT_SUBMODULE_KEY);
    expect(page).toMatchObject({ label: 'Task Allotment', pathPrefix: TASK_ALLOTMENT_APP_PATH });
    expect(page.optIn).toBeFalsy(); // a normal page: included with the full Projects module
    expect(page.tabModules).toEqual([expect.objectContaining({ value: TASK_ALLOTMENT_MASTER_KEY, optIn: true, master: true })]);
  });

  it('shows the page and its Master Access in the User Management tree', () => {
    const page = treePage('projects', TASK_ALLOTMENT_SUBMODULE_KEY);
    expect(page.tabs).toEqual([expect.objectContaining({ key: TASK_ALLOTMENT_MASTER_KEY, optIn: true, master: true })]);
    expect(page.infoNote).toMatch(/Master Access/);
    // The existing Petty Cash master permission is marked as Master Access too (same key).
    const petty = treePage('admin', 'admin.petty-cash');
    expect(petty.tabs.find((t) => t.key === PETTY_CASH_MANAGE_MASTERS_KEY)).toMatchObject({ master: true, optIn: true });
  });

  it('keeps every page / tab key unique (no duplicate permissions)', () => {
    const keys = NAV_MODULE_TREE.flatMap((m) =>
      (m.subModules || []).flatMap((s) => [s.value, ...(s.tabModules || []).map((t) => t.value)])
    );
    const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
    // Pre-existing shared IT/IS helpdesk paths have distinct keys; nothing may repeat.
    expect(dupes).toEqual([]);
  });
});

describe('Existing permissions are preserved', () => {
  it('Project Dashboard holders still open and see Task Allotment', () => {
    const a = access(profile({ allowed_sub_modules: ['projects.dashboard'] }));
    expect(a.opens(TASK_ALLOTMENT_APP_PATH)).toBe(true);
    expect(a.sees(TASK_ALLOTMENT_APP_PATH)).toBe(true);
    expect(a.opens('/app/projects/dashboard')).toBe(true);
  });

  it('full Projects module and Projects team still open Task Allotment', () => {
    expect(access(profile({ allowed_modules: ['projects'] })).sees(TASK_ALLOTMENT_APP_PATH)).toBe(true);
    expect(access(profile({ team: 'Projects' })).sees(TASK_ALLOTMENT_APP_PATH)).toBe(true);
  });

  it('users without Projects access still cannot open it', () => {
    const a = access(profile({ allowed_sub_modules: ['finance.pl'] }));
    expect(a.opens(TASK_ALLOTMENT_APP_PATH)).toBe(false);
  });

  it('does not change the routes of a typical existing profile', () => {
    const p = profile({ allowed_sub_modules: ['projects.dashboard', 'projects.enquiry', 'finance.pl', 'admin.petty-cash'] });
    expect([...getAccessibleSubModulePaths(p)].sort()).toEqual(
      ['/app/projects/dashboard', '/app/projects/enquiry', '/app/accounts-finance', PETTY_CASH_APP_PATH].sort()
    );
  });

  it('editing another permission leaves stored keys as they were', () => {
    const form = { allowed_modules: [], allowed_sub_modules: ['projects.dashboard', 'admin.petty-cash', PETTY_CASH_MANAGE_MASTERS_KEY] };
    const next = applySubToggle(form, 'finance.pl');
    expect(next.allowed_sub_modules).toEqual([...form.allowed_sub_modules, 'finance.pl']);
  });
});

describe('New page access', () => {
  it('opens only Task Allotment for the page key alone (not the Project Dashboard)', () => {
    const a = access(profile({ allowed_sub_modules: [TASK_ALLOTMENT_SUBMODULE_KEY] }));
    expect(a.opens(TASK_ALLOTMENT_APP_PATH)).toBe(true);
    expect(a.sees(TASK_ALLOTMENT_APP_PATH)).toBe(true);
    expect(a.opens('/app/projects/dashboard')).toBe(false);
    expect(a.mods.has('projects')).toBe(false);
  });
});

describe('Master Access is configured independently of page access', () => {
  it('Master Access alone opens no page', () => {
    const a = access(profile({ allowed_sub_modules: [TASK_ALLOTMENT_MASTER_KEY] }));
    expect(a.opens(TASK_ALLOTMENT_APP_PATH)).toBe(false);
    expect([...a.paths]).toEqual([]);
  });

  it('ticking or clearing the page never adds or removes Master Access', () => {
    const base = { allowed_modules: [], allowed_sub_modules: [TASK_ALLOTMENT_MASTER_KEY] };
    const page = treePage('projects', TASK_ALLOTMENT_SUBMODULE_KEY);
    const on = applySubToggle(base, TASK_ALLOTMENT_SUBMODULE_KEY);
    expect(on.allowed_sub_modules.sort()).toEqual([TASK_ALLOTMENT_MASTER_KEY, TASK_ALLOTMENT_SUBMODULE_KEY].sort());
    const all = selectAllTabs(base, page);
    expect(all.allowed_sub_modules).toContain(TASK_ALLOTMENT_MASTER_KEY);
    const cleared = clearTabs(on, page);
    expect(cleared.allowed_sub_modules).toEqual([TASK_ALLOTMENT_MASTER_KEY]);

    const pageOnly = { allowed_modules: [], allowed_sub_modules: [TASK_ALLOTMENT_SUBMODULE_KEY] };
    expect(selectAllTabs(pageOnly, page).allowed_sub_modules).not.toContain(TASK_ALLOTMENT_MASTER_KEY);
  });

  it('ticking Master Access does not grant the page, and unticking keeps the page', () => {
    const pageOnly = { allowed_modules: [], allowed_sub_modules: [TASK_ALLOTMENT_SUBMODULE_KEY] };
    const both = applySubToggle(pageOnly, TASK_ALLOTMENT_MASTER_KEY);
    expect(both.allowed_sub_modules.sort()).toEqual([TASK_ALLOTMENT_MASTER_KEY, TASK_ALLOTMENT_SUBMODULE_KEY].sort());
    expect(applySubToggle(both, TASK_ALLOTMENT_MASTER_KEY).allowed_sub_modules).toEqual([TASK_ALLOTMENT_SUBMODULE_KEY]);
    expect(applySubToggle({ allowed_modules: [], allowed_sub_modules: [] }, TASK_ALLOTMENT_MASTER_KEY).allowed_sub_modules).toEqual([
      TASK_ALLOTMENT_MASTER_KEY,
    ]);
  });

  it('granting the full module keeps Master Access (it is never implied, never dropped)', () => {
    expect(OPT_IN_SUB_MODULE_KEYS.has(TASK_ALLOTMENT_MASTER_KEY)).toBe(true);
    const form = { allowed_modules: [], allowed_sub_modules: [TASK_ALLOTMENT_SUBMODULE_KEY, TASK_ALLOTMENT_MASTER_KEY, 'projects.dashboard'] };
    const full = applyModuleToggle(form, 'projects');
    expect(full.allowed_modules).toEqual(['projects']);
    expect(full.allowed_sub_modules).toEqual([TASK_ALLOTMENT_MASTER_KEY]);
    const petty = applyModuleToggle({ allowed_modules: [], allowed_sub_modules: ['admin.petty-cash', PETTY_CASH_MANAGE_MASTERS_KEY] }, 'admin');
    expect(petty.allowed_sub_modules).toEqual(['admin.petty-cash', PETTY_CASH_MANAGE_MASTERS_KEY]);
  });
});
