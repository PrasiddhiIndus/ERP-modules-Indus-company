import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../src/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }));

import {
  ROLES,
  MAINTENANCE_ENQUIRY_EDIT_KEY,
  MAINTENANCE_ENQUIRY_VIEW_KEY,
  getAccessibleModules,
  getAccessibleSubModulePaths,
  getOpenableMaintenanceEnquiryTabs,
  getOpenableProjectsEnquiryTabs,
  isMaintenanceEnquiryViewOnly,
  isProjectsEnquiryViewOnly,
  isPathAllowed,
  toggleMaintenanceEnquiryAccessLevel,
} from '../src/config/roles.js';
import { applyEnquiryLevelToggle } from '../src/pages/userManagement/accessTree/accessModel.js';
import { lockedFieldChanges, diffEnquiryFields } from '../src/pages/maintenance/enquiryRegister/enquiryEditApi.js';
import { mtEnqTableName } from '../src/pages/maintenance/enquiryRegister/maintenanceEnquiryApi.js';

const profile = (allowed_sub_modules, extra = {}) => ({
  role: ROLES.EXECUTIVE,
  team: 'sales',
  allowed_modules: [],
  allowed_sub_modules,
  ...extra,
});

const access = (p) => {
  const mods = getAccessibleModules(p);
  const paths = getAccessibleSubModulePaths(p);
  return {
    tabs: getOpenableMaintenanceEnquiryTabs(p, mods, paths),
    projectTabs: getOpenableProjectsEnquiryTabs(p, mods, paths),
    can: (path) => isPathAllowed(path, mods, paths),
  };
};

describe('Maintenance Enquiry Register access', () => {
  it('opens with the page grant, without opening Projects Enquiry', () => {
    const a = access(profile(['maintenance.enquiry-register']));
    expect(a.can('/app/maintenance/enquiry-register/enquiry-database')).toBe(true);
    expect(a.tabs).toEqual(['enquiry-dashboard', 'enquiry-database', 'enquiry-dropdown']);
    expect(a.can('/app/projects/enquiry/enquiry-database')).toBe(false);
  });

  it('shows KPI to managers and above only', () => {
    const a = access(profile(['maintenance.enquiry-register'], { role: ROLES.MANAGER }));
    expect(a.tabs).toContain('enquiry-kpi');
  });

  it('is closed without a Maintenance grant', () => {
    const a = access(profile(['projects.enquiry']));
    expect(a.tabs).toEqual([]);
  });

  it('view-only follows its own keys, independent of Projects', () => {
    expect(isMaintenanceEnquiryViewOnly(profile([MAINTENANCE_ENQUIRY_VIEW_KEY]))).toBe(true);
    expect(isMaintenanceEnquiryViewOnly(profile([MAINTENANCE_ENQUIRY_VIEW_KEY, MAINTENANCE_ENQUIRY_EDIT_KEY]))).toBe(false);
    expect(isMaintenanceEnquiryViewOnly(profile(['projects.enquiry.view']))).toBe(false);
    expect(isProjectsEnquiryViewOnly(profile([MAINTENANCE_ENQUIRY_VIEW_KEY]))).toBe(false);
    expect(isMaintenanceEnquiryViewOnly(profile([MAINTENANCE_ENQUIRY_VIEW_KEY], { role: ROLES.SUPER_ADMIN }))).toBe(false);
  });

  it('Edit implies View; removing View removes Edit', () => {
    expect(toggleMaintenanceEnquiryAccessLevel([], MAINTENANCE_ENQUIRY_EDIT_KEY).sort()).toEqual(
      [MAINTENANCE_ENQUIRY_EDIT_KEY, MAINTENANCE_ENQUIRY_VIEW_KEY].sort()
    );
    expect(
      toggleMaintenanceEnquiryAccessLevel([MAINTENANCE_ENQUIRY_VIEW_KEY, MAINTENANCE_ENQUIRY_EDIT_KEY], MAINTENANCE_ENQUIRY_VIEW_KEY)
    ).toEqual([]);
  });

  it('User Management toggles route to the right module', () => {
    const next = applyEnquiryLevelToggle({ allowed_modules: [], allowed_sub_modules: ['projects.enquiry.view'] }, MAINTENANCE_ENQUIRY_VIEW_KEY);
    expect(next.allowed_sub_modules.sort()).toEqual(['projects.enquiry.view', MAINTENANCE_ENQUIRY_VIEW_KEY].sort());
    const projects = applyEnquiryLevelToggle({ allowed_modules: [], allowed_sub_modules: [] }, 'projects.enquiry.edit');
    expect(projects.allowed_sub_modules.sort()).toEqual(['projects.enquiry.edit', 'projects.enquiry.view']);
  });
});

describe('Maintenance Enquiry Register edits', () => {
  it('allows only post-save fields to change', () => {
    const fields = [{ field_key: 'client_name', label: 'Client Name' }];
    const changes = diffEnquiryFields(
      { client_name: 'A', current_status: 'Not Started', remarks: '' },
      { client_name: 'B', current_status: 'Completed', remarks: 'done' },
      fields
    );
    expect(lockedFieldChanges(changes)).toEqual(['Client Name']);
    expect(lockedFieldChanges(changes.filter((c) => c.field_key !== 'client_name'))).toEqual([]);
  });
});

describe('Maintenance Enquiry Register data separation', () => {
  it('maps every table to maintenance.enquiry_register*', () => {
    for (const name of ['enquiries', 'enquiry_field_definitions', 'enquiry_dropdown_kinds', 'enquiry_dropdown_options',
      'enquiry_field_change_history', 'enquiry_deletion_requests', 'enquiry_drafts']) {
      expect(mtEnqTableName(name)).toMatch(/^enquiry_register(_|$)/);
    }
  });

  it('migration never touches the projects schema or the existing Maintenance Enquiry Master', () => {
    const sql = readFileSync(
      resolve(__dirname, '../supabase/migrations/20261207120000_maintenance_enquiry_register.sql'),
      'utf8'
    ).replace(/^\s*--.*$/gm, '')
      .replace(/comment on [\s\S]*?';/gi, '');
    expect(sql).not.toMatch(/\bprojects\./);
    expect(sql).not.toMatch(/maintenance_enquiries\b|maintenance\.enquiries\b/);
    expect(sql).not.toMatch(/using \(true\)/i);
  });
});
