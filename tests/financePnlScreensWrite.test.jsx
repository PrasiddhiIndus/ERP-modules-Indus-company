/**
 * The screens with writes switched on (react-dom/server), using data read from the real
 * finance.pnl_* backend in PGlite as different test users. Checks that write controls are offered
 * exactly where the database would allow the change, and blocked (disabled, with the reason) where
 * it would not: administrator vs site editor vs viewer vs Fire-only user, open vs closed months,
 * months outside the contract, the latest contract vs an earlier one.
 *
 * The saves themselves are covered by financePnlActions.test.js (same actions the screens call).
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, test, expect, beforeAll } from 'vitest';
import { U } from './helpers/financePnlDb.js';
import { buildScreenFixture } from './helpers/pnlScreenFixture.js';
import { pgliteSupabase } from './helpers/pnlSupabaseAdapter.js';
import { createPnlApi } from '../src/pages/finance/pl-redesign/api/pnlApi.js';
import { createPnlReadApi, loadPnlSnapshot } from '../src/pages/finance/pl-redesign/api/readApi.js';
import { deepFreeze, toViewModel } from '../src/pages/finance/pl-redesign/liveModel.js';
import { ADMIN_ONLY_TITLE, NO_EDIT_TITLE, PlrContext } from '../src/pages/finance/pl-redesign/ui.jsx';
import { saveErrorText } from '../src/pages/finance/pl-redesign/PlRedesignApp.jsx';
import AllSitesView from '../src/pages/finance/pl-redesign/views/AllSitesView.jsx';
import SiteSetupView from '../src/pages/finance/pl-redesign/views/SiteSetupView.jsx';
import EnterFiguresView from '../src/pages/finance/pl-redesign/views/EnterFiguresView.jsx';
import SettingsView from '../src/pages/finance/pl-redesign/views/SettingsView.jsx';
import ComponentsView from '../src/pages/finance/pl-redesign/views/ComponentsView.jsx';
import ContractsView from '../src/pages/finance/pl-redesign/views/ContractsView.jsx';

const opts = { retryDelayMs: 0 };
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
const esc = (s) => s.replace(/&/g, '&amp;');
const buttons = (html) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({ attrs: m[1], label: text(m[2]) }));
const button = (html, label) => {
  const b = buttons(html).find((x) => x.label === label);
  expect(b, `button "${label}"`).toBeTruthy();
  return b;
};
const enabled = (html, label) => expect(button(html, label).attrs, `"${label}" enabled`).not.toMatch(/\bdisabled=""/);
const disabledWith = (html, label, reason) => {
  const b = button(html, label);
  expect(b.attrs, `"${label}" disabled`).toMatch(/\bdisabled=""/);
  if (reason) expect(b.attrs).toContain(`title="${esc(reason)}"`);
};
const amountInputs = (html) => [...html.matchAll(/<input([^>]*inputMode="decimal"[^>]*)>/gi)].map((m) => m[1]);

describe('screens with writes on: controls follow the database permissions', { timeout: 60000 }, () => {
  let fx;
  const models = {};

  const load = async (uid) => deepFreeze(toViewModel(await loadPnlSnapshot(createPnlReadApi(pgliteSupabase(fx.db, uid), opts), { withEditRights: true }), { today: new Date(2026, 11, 13) }));

  beforeAll(async () => {
    fx = await buildScreenFixture(opts);
    // a site editor with edit rights on site A only
    await fx.api.access.setSiteAccess(U.editor, fx.siteA.id, 'edit');
    for (const [k, uid] of Object.entries({ admin: U.superAdmin, editor: U.editor, viewer: U.viewer, fire: U.fireOnly })) models[k] = await load(uid);
  }, 180000);

  function render(Component, who, ui = {}) {
    const S = {
      ...models[who],
      ui: {
        view: 'dashboard',
        siteSetup: { selectedSiteId: null, search: '', status: 'All' },
        enterFigures: { siteId: fx.a1.id, fy: '2026-27', month: '2026-05', view: 'monthly' },
        reports: { preset: 'portfolio', siteId: fx.a1.id, fy: '2026-27', fromMonth: '2026-04', toMonth: '2026-06' },
        collapsed: {},
        dirty: false,
        efDraft: null,
        ...ui,
      },
    };
    const noop = () => {};
    const ctx = {
      S, readOnly: false, perform: async () => ({ ok: true }), update: noop, toast: noop, openModal: noop, closeModal: noop, goView: noop,
      openWorkspace: noop, openSetup: noop, gotoEnter: noop, guardLeave: (f) => f(), confirm: async () => false, ask: async () => null,
      saveDraft: noop, discardChanges: noop, reload: noop,
    };
    return renderToStaticMarkup(<PlrContext.Provider value={ctx}><Component /></PlrContext.Provider>);
  }

  test('edit rights come from the database for each user', () => {
    const can = (who, id) => models[who].sites.find((s) => s.id === id)?.canEdit;
    expect(can('admin', fx.a1.id)).toBe(true);
    expect(can('editor', fx.a1.id)).toBe(true);
    expect(models.editor.sites.some((s) => s.id === fx.b1.id)).toBe(false); // no access to site B
    expect(can('viewer', fx.b1.id)).toBe(false);
    expect(can('fire', fx.a1.id)).toBe(false);
    expect(models.admin.live.access.length).toBeGreaterThan(0);
    expect(models.editor.live.access).toBeNull();
  });

  test('edit rights equal the database answer (pnl_can_edit_site) for every user and site', async () => {
    const users = { admin: U.superAdmin, editor: U.editor, viewer: U.viewer, fire: U.fireOnly };
    for (const [who, uid] of Object.entries(users)) {
      const api = createPnlApi(pgliteSupabase(fx.db, uid), opts);
      for (const row of models[who].live.siteRows) {
        expect(row.canEdit, `${who} @ ${row.code}`).toBe(!!(await api.access.canEditSite(row.id)));
      }
    }
    // an all-sites edit grant without administrator rights
    await fx.api.access.setGrant(U.editor2, 'all_sites_edit', 'test');
    const m = await load(U.editor2);
    const api = createPnlApi(pgliteSupabase(fx.db, U.editor2), opts);
    for (const row of m.live.siteRows) expect(row.canEdit).toBe(!!(await api.access.canEditSite(row.id)));
    expect(m.live.siteRows.length).toBeGreaterThan(0);
    await fx.api.access.setGrant(U.editor2, null, null);
  }, 60000);

  test('Monthly Figures: open month is editable for an editor; Close is for administrators', () => {
    const html = render(EnterFiguresView, 'editor');
    expect(amountInputs(html).length).toBeGreaterThan(3);
    expect(amountInputs(html).every((a) => !/\bdisabled=""/.test(a))).toBe(true);
    expect(html).toMatch(/aria-label="Add reimbursement line"/);
    disabledWith(html, 'Save', 'No changes to save'); // nothing typed yet
    disabledWith(html, 'Close month', ADMIN_ONLY_TITLE);
    enabled(render(EnterFiguresView, 'admin'), 'Close month');
  });

  test('Monthly Figures: a closed month takes no entries; administrators may reopen it', () => {
    const ui = { enterFigures: { siteId: fx.a1.id, fy: '2026-27', month: '2026-04', view: 'monthly' } };
    const ed = render(EnterFiguresView, 'editor', ui);
    expect(amountInputs(ed)).toHaveLength(0);
    expect(text(ed)).toContain('This month is closed');
    expect(text(ed)).toContain('Reason: month end');
    disabledWith(ed, 'Reopen month', ADMIN_ONLY_TITLE);
    enabled(render(EnterFiguresView, 'admin', ui), 'Reopen month');
  });

  test('Monthly Figures: outside the contract and view-only access take no entries', () => {
    const out = render(EnterFiguresView, 'admin', { enterFigures: { siteId: fx.a1.id, fy: '2025-26', month: '2026-03', view: 'monthly' } });
    expect(amountInputs(out)).toHaveLength(0);
    expect(text(out)).toContain('outside the contract period');
    const viewer = render(EnterFiguresView, 'viewer', { enterFigures: { siteId: fx.b1.id, fy: '2026-27', month: '2026-05', view: 'monthly' } });
    expect(amountInputs(viewer)).toHaveLength(0);
    disabledWith(viewer, 'Save', NO_EDIT_TITLE);
  });

  test('Monthly Figures: unsaved entries drive the totals and enable Save', () => {
    const rec = models.editor.sites.find((s) => s.id === fx.a1.id);
    const kid = rec.components.find((c) => c.parentId && !c.retired);
    const efDraft = {
      siteId: fx.a1.id, month: '2026-05', revision: 1, rebased: false,
      form: { saleRevenue: '123456.78', creditNote: '', reimbursements: [{ key: 'k1', type: 'other', label: '', amount: '10' }], actuals: { [kid.id]: '1.005' }, remarks: {}, notes: '' },
    };
    const html = render(EnterFiguresView, 'editor', { efDraft, dirty: true });
    enabled(html, 'Save');
    enabled(html, 'Discard');
    expect(text(html)).toContain('Unsaved changes');
    expect(text(html)).toContain('₹1,23,467'); // 123456.78 + 10 shown rounded
    expect(html).toContain('placeholder="Describe (required)"'); // "Other" asks for a description
    disabledWith(html, 'Close month', ADMIN_ONLY_TITLE); // editor: not an administrator
    disabledWith(render(EnterFiguresView, 'admin', { efDraft, dirty: true }), 'Close month', 'Save or discard your entries first.');
    const rebased = render(EnterFiguresView, 'editor', { efDraft: { ...efDraft, rebased: true }, dirty: true });
    expect(text(rebased)).toContain('Someone else saved this month');
  });

  test('Site Setup: latest contract is editable; an earlier one cannot be renewed; rename is for administrators', () => {
    const a2 = render(SiteSetupView, 'editor', { siteSetup: { selectedSiteId: fx.a2.id, search: '', status: 'All' } });
    for (const l of ['Edit site', 'Edit contract', 'Renew contract', '+ Add parent', '+ Add spread']) enabled(a2, l);
    expect(a2).toMatch(/draggable="true"/);
    // rename changes the shared library: administrators only
    expect(buttons(a2).filter((b) => b.label === '✎').every((b) => b.attrs.includes(`title="${esc(ADMIN_ONLY_TITLE)}"`))).toBe(true);
    const a1 = render(SiteSetupView, 'admin', { siteSetup: { selectedSiteId: fx.a1.id, search: '', status: 'All' } });
    disabledWith(a1, 'Renew contract', 'Renew the latest contract (A-2).');
    enabled(a1, 'New budget version');
    expect(buttons(a1).some((b) => b.label === '✎' && !/disabled=""/.test(b.attrs))).toBe(true);
  });

  test('Site Setup: view-only and Fire-only users get every write control disabled with the reason', () => {
    const fire = render(SiteSetupView, 'fire', { siteSetup: { selectedSiteId: fx.a1.id, search: '', status: 'All' } });
    for (const l of ['Edit site', 'Edit contract', '+ Add parent', '+ Add spread']) disabledWith(fire, l, NO_EDIT_TITLE);
    expect(fire).not.toMatch(/draggable="true"/);
    const list = render(SiteSetupView, 'fire');
    disabledWith(list, '+ Add New Site');
    enabled(render(SiteSetupView, 'admin'), '+ Add New Site');
    // a site without a contract can get one from the list
    enabled(render(SiteSetupView, 'admin'), 'Add contract');
  });

  test('Sites, Contracts and Components follow the same rights', () => {
    const sites = render(AllSitesView, 'viewer');
    disabledWith(sites, '+ Add Site');
    expect(sites).toMatch(/type="checkbox"[^>]*disabled=""/);
    expect(render(AllSitesView, 'admin')).not.toMatch(/type="checkbox"[^>]*disabled=""/);
    const comps = render(ComponentsView, 'editor');
    enabled(comps, '+ New component'); // site editors may add library entries
    expect(buttons(comps).filter((b) => b.label === 'Rename').every((b) => /disabled=""/.test(b.attrs))).toBe(true);
    expect(buttons(render(ComponentsView, 'admin')).some((b) => b.label === 'Hide' && !/disabled=""/.test(b.attrs))).toBe(true);
    expect(text(render(ContractsView, 'admin'))).toContain('A-2');
  });

  test('Settings: administrators edit margins and access; others see why not', () => {
    const admin = render(SettingsView, 'admin');
    expect(admin).toMatch(/id="plrSetTarget"(?![^>]*disabled="")/);
    expect(text(admin)).toContain('P&L access');
    expect(admin).toContain('Search people');
    expect(text(admin)).not.toContain('Read-only.');
    const editor = render(SettingsView, 'editor');
    expect(editor).toMatch(/id="plrSetTarget"[^>]*disabled=""/);
    expect(text(editor)).not.toContain('Search people');
  });

  test('save errors read clearly for each failure kind', () => {
    expect(saveErrorText({ kind: 'network' })).toMatch(/cannot save twice/);
    expect(saveErrorText({ kind: 'session_expired' })).toMatch(/Sign in again/);
    expect(saveErrorText({ kind: 'forbidden', message: 'You can view this site but not enter figures.' })).toMatch(/^Not allowed/);
    expect(saveErrorText({ kind: 'unexpected', message: 'boom' })).toBe('Not saved: boom.');
  });

  test('the write API is created only with writes on (read-only API refuses)', async () => {
    const { createPnlActions } = await import('../src/pages/finance/pl-redesign/actions.js');
    expect(() => createPnlActions(createPnlReadApi(fx.sa, opts))).toThrow();
    expect(typeof createPnlActions(createPnlApi(fx.sa, opts)).saveMonth).toBe('function');
  });
});
