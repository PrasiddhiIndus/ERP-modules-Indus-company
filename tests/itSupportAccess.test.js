import { describe, expect, it } from 'vitest';
import { ROLES } from '../src/config/roles.js';
import { isPathAllowed } from '../src/config/roles.js';
import {
  canAdmin,
  canAgent,
  canHardwareRaise,
  canOpenTicketDetail,
  canRaise,
  itSupportLandingPath,
  resolveHardwareSupportAccess,
  resolveItSupportAccess,
  resolveSoftwareSupportAccess,
} from '../src/pages/itSupport/itSupportAccess.js';

const activeUser = {
  role: ROLES.EXECUTIVE,
  is_active: true,
  allowed_modules: [],
  allowed_sub_modules: [],
};

const agent = {
  ...activeUser,
  allowed_sub_modules: ['itIs.helpdesk-agent'],
};

const admin = {
  ...activeUser,
  allowed_sub_modules: ['itIs.helpdesk-admin'],
};

const superAdmin = {
  role: ROLES.SUPER_ADMIN,
  is_active: true,
  allowed_modules: ['itIs'],
  allowed_sub_modules: [],
};

describe('IT Support open Raise / My Tickets', () => {
  it('lets every active user raise and see My Tickets for software and hardware', () => {
    const access = resolveItSupportAccess(activeUser);
    expect(canRaise(activeUser)).toBe(true);
    expect(canHardwareRaise(activeUser)).toBe(true);
    expect(access.hasAny).toBe(true);
    expect(access.software.canRaise).toBe(true);
    expect(access.software.canMyTickets).toBe(true);
    expect(access.hardware.canRaise).toBe(true);
    expect(access.hardware.canMyTickets).toBe(true);
  });

  it('keeps queue / masters / reports grant-gated for normal users', () => {
    const software = resolveSoftwareSupportAccess(activeUser);
    const hardware = resolveHardwareSupportAccess(activeUser);
    expect(software.canDashboard).toBe(false);
    expect(software.canQueue).toBe(false);
    expect(software.canMasters).toBe(false);
    expect(software.canReports).toBe(false);
    expect(hardware.canDashboard).toBe(false);
    expect(hardware.canQueue).toBe(false);
    expect(hardware.canMasters).toBe(false);
    expect(hardware.canReports).toBe(false);
    expect(canAgent(activeUser)).toBe(false);
    expect(canAdmin(activeUser)).toBe(false);
  });

  it('does not let raise-only users open someone else’s ticket detail', () => {
    expect(
      canOpenTicketDetail(activeUser, { support_type: 'software' }, { isOwner: false, isOnCc: false })
    ).toBe(false);
    expect(
      canOpenTicketDetail(activeUser, { support_type: 'software' }, { isOwner: true, isOnCc: false })
    ).toBe(true);
    expect(
      canOpenTicketDetail(activeUser, { support_type: 'hardware' }, { isOwner: false, isOnCc: true })
    ).toBe(true);
  });

  it('gives agents / admins / Super Admin restricted tabs', () => {
    expect(resolveSoftwareSupportAccess(agent).canQueue).toBe(true);
    expect(resolveSoftwareSupportAccess(admin).canMasters).toBe(true);
    expect(resolveSoftwareSupportAccess(admin).canReports).toBe(true);
    const sa = resolveItSupportAccess(superAdmin);
    expect(sa.software.canQueue).toBe(true);
    expect(sa.software.canMasters).toBe(true);
    expect(sa.hardware.canMasters).toBe(true);
  });

  it('lands general users on Software Raise', () => {
    expect(itSupportLandingPath(activeUser)).toBe('/app/it-support/software/raise');
    expect(itSupportLandingPath(agent)).toBe('/app/it-support/software');
  });

  it('allows open IT Support paths without itIs module grant', () => {
    const mods = new Set();
    const subs = new Set();
    expect(isPathAllowed('/app/it-support', mods, subs)).toBe(true);
    expect(isPathAllowed('/app/it-support/my', mods, subs)).toBe(true);
    expect(isPathAllowed('/app/it-support/software/raise', mods, subs)).toBe(true);
    expect(isPathAllowed('/app/it-support/hardware/raise', mods, subs)).toBe(true);
    expect(isPathAllowed('/app/it-support/tickets/abc', mods, subs)).toBe(true);
    expect(isPathAllowed('/app/it-support/software/queue', mods, subs)).toBe(false);
    expect(isPathAllowed('/app/it-support/software/masters', mods, subs)).toBe(false);
    expect(isPathAllowed('/app/it-support/reports', mods, subs)).toBe(false);
  });
});
