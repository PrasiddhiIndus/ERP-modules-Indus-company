/**
 * Task Allotment client rules for tab access, L1-only actions, change requests and the
 * "names only" Workload Master display (migration 20261211200000). The database enforces the
 * same rules (tests/projectsTaskAllotmentApprovals.test.js); these keep the UI in step.
 */
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../src/lib/supabase.js', () => ({ supabase: {} }));
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

import {
  EMPTY_FILTERS,
  applyFilters,
  canAllot,
  canCancelRequest,
  canDecide,
  canDecideRequest,
  canEdit,
  canWork,
  iso,
  isL1,
  pendingActions,
  statusNeedsRequest,
  tabAccess,
  today,
} from '../src/pages/projects/taskAllotment/taskLogic.js';
import { mapRequest, mapTask } from '../src/pages/projects/taskAllotment/taskAllotmentApi.js';
import EmployeeView from '../src/pages/projects/taskAllotment/EmployeeView.jsx';
import WorkloadMasterView from '../src/pages/projects/taskAllotment/WorkloadMasterView.jsx';

const day = (n) => {
  const d = today();
  d.setDate(d.getDate() + n);
  return iso(d);
};
const row = (over = {}) =>
  mapTask({
    id: 't1', letter_no: 'TAL/2026/0001', client_name: 'Acme', site_location: 'Vatva', task_type: 'Site Visit',
    description: 'Inspect', priority: 'High', received_date: day(-5), assigned_date: day(-4), target_date: day(3),
    status: 'Work in Progress', closure_date: null, approval_status: 'none', created_by: 'u-l1',
    assignees: [{ employee_code: 'E-1', employee_name: 'Ravi Patel', designation: 'Design Engineer', acknowledged_at: day(-3) }],
    ...over,
  });
const ALL = { dashboard: true, register: true, employees: true };
const L1 = { can_access: true, is_l1: true, is_manager: true, user_id: 'u-l1', employee_code: 'E-L1', tabs: ALL };
const L1B = { ...L1, user_id: 'u-l1b', employee_code: 'E-L2' };
const ADMIN = { can_access: true, is_l1: true, is_admin: true, user_id: 'u-adm', employee_code: null, tabs: ALL };
const ASSIGNEE = { can_access: true, is_l1: false, user_id: 'u-1', employee_code: 'e-1', tabs: ALL };
const VIEWER = { can_access: true, is_l1: false, is_manager: false, user_id: 'u-v', employee_code: 'E-V', tabs: ALL };
const MGR_PLAIN = { ...VIEWER, user_id: 'u-mgr' }; // role manager without L1 → is_l1 false from the database

describe('Task Allotment tab permissions (client)', () => {
  it('reads tab access from the context and keeps every tab open before the migration', () => {
    expect(tabAccess({ can_access: true })).toEqual(ALL);
    expect(tabAccess({ tabs: { dashboard: true, register: false, employees: true } })).toEqual({ dashboard: true, register: false, employees: true });
  });

  it('turns task actions off without the Task Register tab, even for L1', () => {
    const noRegister = { ...L1, tabs: { ...ALL, register: false } };
    const t = row();
    expect(canAllot(noRegister)).toBe(false);
    expect(canEdit(t, noRegister)).toBe(false);
    expect(canWork(t, noRegister)).toBe(false);
    expect(canWork(t, { ...ASSIGNEE, tabs: { ...ALL, register: false } })).toBe(false);
  });
});

describe('Task Allotment L1 / non-L1 access (client)', () => {
  it('lets only L1 allot and edit; others are view-only except assignees on their task', () => {
    const t = row();
    expect(isL1(L1)).toBe(true);
    expect(isL1({ is_manager: true })).toBe(true); // pre-migration context
    expect(canAllot(L1)).toBe(true);
    expect(canAllot(ADMIN)).toBe(true);
    for (const c of [VIEWER, MGR_PLAIN, ASSIGNEE]) {
      expect(canAllot(c)).toBe(false);
      expect(canEdit(t, c)).toBe(false);
    }
    expect(canEdit(t, { ...VIEWER, user_id: 'u-l1' })).toBe(false); // allotter but no longer L1
    expect(canWork(t, ASSIGNEE)).toBe(true);
    expect(canWork(t, VIEWER)).toBe(false);
    expect(canDecide(t, VIEWER)).toBe(false);
  });

  it('freezes archived tasks', () => {
    const t = row({ deleted_at: '2026-12-11T10:00:00Z' });
    expect(t.deletedAt).toBe('2026-12-11T10:00:00Z');
    expect(canEdit(t, L1)).toBe(false);
    expect(canWork(t, ASSIGNEE)).toBe(false);
    expect(canDecide(t, ADMIN)).toBe(false);
  });
});

describe('Task Allotment change requests (client)', () => {
  const req = mapRequest({
    id: 'r1', task_id: 't1', letter_no: 'TAL/2026/0001', kind: 'status_change', from_status: 'Completed',
    to_status: 'Work in Progress', reason: 'Rework', status: 'pending', requested_by: 'u-1', requested_by_name: 'Ravi Patel',
    requested_at: '2026-12-11T09:00:00Z',
  });

  it('routes Completed status changes through a request', () => {
    expect(statusNeedsRequest(row({ status: 'Completed', closure_date: day(0), approval_status: 'approved' }))).toBe(true);
    expect(statusNeedsRequest(row({ status: 'Completed', closure_date: day(0), approval_status: 'pending' }))).toBe(true);
    expect(statusNeedsRequest(row())).toBe(false);
  });

  it('lets an L1 other than the requester (and not an assignee) decide; Admin always', () => {
    const t = row({ status: 'Completed', closure_date: day(0), approval_status: 'approved' });
    expect(canDecideRequest(req, t, L1)).toBe(true);
    expect(canDecideRequest(req, t, ASSIGNEE)).toBe(false);
    expect(canDecideRequest(req, t, VIEWER)).toBe(false);
    expect(canDecideRequest({ ...req, requestedBy: 'u-l1' }, t, L1)).toBe(false); // own request
    expect(canDecideRequest({ ...req, requestedBy: 'u-l1' }, t, L1B)).toBe(true);
    expect(canDecideRequest({ ...req, requestedBy: 'u-adm' }, t, ADMIN)).toBe(true);
    const asAssigneeL1 = { ...L1, employee_code: 'E-1' };
    expect(canDecideRequest(req, t, asAssigneeL1)).toBe(false);
    expect(canDecideRequest({ ...req, status: 'approved' }, t, L1)).toBe(false);
  });

  it('lets the requester or an Admin withdraw', () => {
    expect(canCancelRequest(req, ASSIGNEE)).toBe(true);
    expect(canCancelRequest(req, L1)).toBe(false);
    expect(canCancelRequest(req, ADMIN)).toBe(true);
  });

  it('lists requests awaiting the user and filters the register by them', () => {
    const t = row({ status: 'Completed', closure_date: day(0), approval_status: 'approved' });
    const other = row({ id: 't2', letter_no: 'TAL/2026/0002' });
    const byTask = new Map([[t.id, req]]);
    expect(pendingActions([t], L1, [], byTask)[0]).toMatchObject({ kind: 'request', rank: 0 });
    expect(pendingActions([t], ASSIGNEE, [], byTask).map((a) => a.kind)).not.toContain('request');
    expect(applyFilters([t, other], { ...EMPTY_FILTERS, flag: 'request' }, L1, byTask).map((x) => x.id)).toEqual(['t1']);
    expect(applyFilters([t, other], { ...EMPTY_FILTERS }, L1, byTask)).toHaveLength(2);
  });
});

describe('Workload Master and Employee View show names, never codes', () => {
  const people = [
    { code: 'EMP-7781', name: 'Ravi Patel', designation: 'Design Engineer', department: 'Projects', status: 'Active', inMaster: true },
    { code: 'EMP-9902', name: 'Neha Shah', designation: 'Estimation Engineer', department: 'Projects', status: 'Inactive', inMaster: true },
  ];

  it('Employee View', () => {
    const html = renderToStaticMarkup(
      React.createElement(EmployeeView, { tasks: [], employees: people, configured: true, onOpenEmployee: () => {} })
    );
    expect(html).toContain('Ravi Patel');
    expect(html).toContain('Design Engineer');
    expect(html).not.toMatch(/EMP-7781|EMP-9902/);
  });

  it('Workload Master', () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkloadMasterView, { members: people, canEdit: true, busy: false, onAdd: () => {}, onRemove: () => {} })
    );
    expect(html).toContain('Neha Shah');
    expect(html).not.toMatch(/EMP-7781|EMP-9902/);
  });
});
