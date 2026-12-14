/**
 * Renders all 11 P&L screens (server-side, react-dom/server) with data read from the real
 * finance.pnl_* backend in PGlite through the read-only API, and checks that:
 *   - every screen renders the backend's data,
 *   - every create / edit / save / delete / close / reopen control is disabled,
 *   - no editable amount, checkbox or type field is left enabled.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, test, expect, beforeAll } from 'vitest';
import { buildScreenFixture } from './helpers/pnlScreenFixture.js';
import { createPnlReadApi, loadPnlSnapshot } from '../src/pages/finance/pl-redesign/api/readApi.js';
import { deepFreeze, toViewModel } from '../src/pages/finance/pl-redesign/liveModel.js';
import { PlrContext } from '../src/pages/finance/pl-redesign/ui.jsx';
import DashboardView from '../src/pages/finance/pl-redesign/views/DashboardView.jsx';
import AllSitesView from '../src/pages/finance/pl-redesign/views/AllSitesView.jsx';
import SiteWorkspaceView from '../src/pages/finance/pl-redesign/views/SiteWorkspaceView.jsx';
import SiteSetupView from '../src/pages/finance/pl-redesign/views/SiteSetupView.jsx';
import EnterFiguresView from '../src/pages/finance/pl-redesign/views/EnterFiguresView.jsx';
import ReportsView from '../src/pages/finance/pl-redesign/views/ReportsView.jsx';
import SettingsView from '../src/pages/finance/pl-redesign/views/SettingsView.jsx';
import ComponentsView from '../src/pages/finance/pl-redesign/views/ComponentsView.jsx';
import ContractsView from '../src/pages/finance/pl-redesign/views/ContractsView.jsx';
import AllocationView from '../src/pages/finance/pl-redesign/views/AllocationView.jsx';
import BudgetActualView from '../src/pages/finance/pl-redesign/views/BudgetActualView.jsx';

const WRITE_LABELS = [
  '+ Add Site', '+ Add New Site', 'Edit site', 'Renew contract', 'Publish new version', 'Publish New Budget Version',
  'Add from library', 'Add from Library', '+ Add parent', '+ Add spread', 'Save', 'Save Margins', 'Reset Defaults',
  'Retire', 'Restore', 'Close month', 'Reopen month', 'Pause', 'Resume', '＋', '✎', '✕',
  'Edit contract', 'New budget version', 'Open draft', 'Open Budget Draft', 'New Budget Version', 'Add contract', 'Add parent',
  '+ New component', 'Rename', 'Hide', 'Offer', 'Edit', 'Discard', 'Save draft', 'Publish',
];

const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
const buttons = (html) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({ attrs: m[1], label: text(m[2]) }));

/** Throws if any write control is enabled or any editable value field is left open. */
function assertReadOnly(html, screen) {
  for (const b of buttons(html)) {
    if (WRITE_LABELS.includes(b.label)) expect(b.attrs, `${screen}: "${b.label}" must be disabled`).toMatch(/\bdisabled=""/);
  }
  for (const m of html.matchAll(/<input([^>]*)>/g)) {
    const a = m[1];
    if (/type="(number|checkbox|month)"|inputMode="decimal"|inputmode="decimal"/i.test(a)) expect(a, `${screen}: editable input ${a}`).toMatch(/\bdisabled=""|\breadOnly=""|readonly=""/i);
  }
  for (const m of html.matchAll(/<[^>]*\bdata-ro=""[^>]*>/g)) expect(m[0], `${screen}: marked control`).toMatch(/\bdisabled=""/);
  expect(html, `${screen}: reimbursement type picker`).not.toMatch(/aria-label="Reimbursement type"/);
  expect(html, `${screen}: add reimbursement`).not.toMatch(/Add reimbursement/);
}

describe('all 11 screens render backend data with every write control disabled', { timeout: 60000 }, () => {
  let fx;
  let data;

  beforeAll(async () => {
    fx = await buildScreenFixture();
    data = deepFreeze(toViewModel(await loadPnlSnapshot(createPnlReadApi(fx.sa, { retryDelayMs: 0 })), { today: new Date(2026, 11, 13) }));
  }, 180000);

  function render(Component, ui = {}) {
    const S = {
      ...data,
      drafts: {},
      ui: {
        view: 'dashboard',
        siteSetup: { selectedSiteId: null, search: '', status: 'All' },
        enterFigures: { siteId: fx.a1.id, fy: '2026-27', month: '2026-04', view: 'monthly' },
        reports: { preset: 'portfolio', siteId: fx.a1.id, fy: '2026-27', fromMonth: '2026-04', toMonth: '2026-06' },
        collapsed: {},
        dirty: false,
        ...ui,
      },
    };
    const noop = () => {};
    const ctx = {
      S, readOnly: true, update: noop, toast: noop, openModal: noop, closeModal: noop, goView: noop, openWorkspace: noop,
      openSetup: noop, gotoEnter: noop, guardLeave: (f) => f(), confirm: async () => false, ask: async () => null,
      saveDraft: noop, discardChanges: noop, reload: noop,
    };
    return renderToStaticMarkup(<PlrContext.Provider value={ctx}><Component /></PlrContext.Provider>);
  }

  test('Dashboard', () => {
    const html = render(DashboardView, { enterFigures: { siteId: fx.a1.id, fy: '2026-27', month: '2026-04', view: 'monthly' } });
    assertReadOnly(html, 'Dashboard');
    expect(text(html)).toContain('Alpha Fire');
    expect(text(html)).toContain('₹1,02,500'); // April revenue: 100000 + 3000 + 1500 − 2000
  });

  test('Sites', () => {
    const html = render(AllSitesView);
    assertReadOnly(html, 'Sites');
    expect(text(html)).toContain('A-2'); // latest contract of the renewed site
    expect(text(html)).toContain('SCR-N'); // site without contract is listed in the note
  });

  test('Site Workspace', () => {
    const html = render(SiteWorkspaceView, { siteSetup: { selectedSiteId: fx.a1.id, search: '', status: 'All' } });
    assertReadOnly(html, 'Workspace');
    expect(text(html)).toContain('Budget (v2)');
  });

  test('Site Setup (list and detail)', () => {
    assertReadOnly(render(SiteSetupView), 'Site Setup list');
    const html = render(SiteSetupView, { siteSetup: { selectedSiteId: fx.a1.id, search: '', status: 'All' } });
    assertReadOnly(html, 'Site Setup detail');
    expect(text(html)).toContain('Insurance');
    expect(text(html)).toContain('Paused from Jun 2026');
    expect(text(html)).toContain('Retired');
    expect(html).not.toMatch(/draggable="true"/);
  });

  test('Contracts & Budgets', () => {
    const html = render(ContractsView);
    assertReadOnly(html, 'Contracts');
    expect(text(html)).toContain('A-1');
    expect(text(html)).toContain('B-1');
  });

  test('Components', () => {
    const html = render(ComponentsView);
    assertReadOnly(html, 'Components');
    expect(text(html)).toContain('Library Components');
  });

  test('Monthly Figures: closed April and open May', () => {
    const apr = render(EnterFiguresView);
    assertReadOnly(apr, 'Monthly Figures April');
    expect(text(apr)).toContain('Closed');
    expect(text(apr)).toContain('Uniform recovery');
    expect(text(apr)).toContain('₹55,001'); // 55000.50 shown rounded
    const may = render(EnterFiguresView, { enterFigures: { siteId: fx.a1.id, fy: '2026-27', month: '2026-05', view: 'monthly' } });
    assertReadOnly(may, 'Monthly Figures May');
    expect(text(may)).toContain('Open');
    const ctd = render(EnterFiguresView, { enterFigures: { siteId: fx.a1.id, fy: '2026-27', month: '2026-05', view: 'contract' } });
    assertReadOnly(ctd, 'Monthly Figures contract to date');
  });

  test('Budget vs Actual', () => {
    const html = render(BudgetActualView);
    assertReadOnly(html, 'BvA');
    expect(text(html)).toContain('Alpha Fire');
  });

  test('Expense Allocation', () => {
    const html = render(AllocationView);
    assertReadOnly(html, 'Allocation');
    expect(text(html)).toContain('Insurance'); // active spread; the paused one is left out of "Active in range"
    expect(text(html)).not.toContain('Licence');
  });

  test('Reports: every preset', () => {
    for (const preset of ['portfolio', 'ie', 'bva', 'trend', 'heads', 'under', 'spreads', 'status']) {
      const html = render(ReportsView, { reports: { preset, siteId: fx.a1.id, fy: '2026-27', fromMonth: '2026-04', toMonth: '2026-06' } });
      assertReadOnly(html, `Reports ${preset}`);
    }
  });

  test('Settings', () => {
    const html = render(SettingsView);
    assertReadOnly(html, 'Settings');
    expect(html).toContain('value="P&amp;L administrator"');
    expect(text(html)).toContain('Read-only.');
  });
});
