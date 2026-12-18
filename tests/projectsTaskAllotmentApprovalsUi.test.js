/**
 * Task Allotment: row-level "Request deletion", the Approvals section outside the task drawer,
 * and Master Access in the client. Database side: tests/projectsTaskAllotmentMasterAccess.test.js
 * and tests/projectsTaskAllotmentApprovals.test.js.
 */
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../src/lib/supabase.js', () => ({ supabase: {} }));
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

import {
  EMPTY_FILTERS,
  approvalQueue,
  canDeleteTaskDirectly,
  canManageMaster,
  canRequestDeletion,
  iso,
  today,
} from '../src/pages/projects/taskAllotment/taskLogic.js';
import { mapRequest, mapTask } from '../src/pages/projects/taskAllotment/taskAllotmentApi.js';
import RegisterView from '../src/pages/projects/taskAllotment/RegisterView.jsx';
import TaskApprovalRequests, {
  TaskDeletionRequests,
  TaskStatusRequests,
  describeApproval,
} from '../src/pages/projects/taskAllotment/TaskApprovalRequests.jsx';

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
    updated_at: '2026-12-10T10:00:00Z', updated_by_name: 'Ravi Patel',
    assignees: [{ employee_code: 'E-1', employee_name: 'Ravi Patel', designation: 'Design Engineer', acknowledged_at: day(-3) }],
    ...over,
  });
const req = (over = {}) =>
  mapRequest({
    id: 'r1', task_id: 't1', letter_no: 'TAL/2026/0001', kind: 'deletion', reason: 'Duplicate entry', status: 'pending',
    requested_by: 'u-l1b', requested_by_name: 'Lead Two', requested_at: '2026-12-11T09:00:00Z', ...over,
  });
const ALL = { dashboard: true, register: true, employees: true };
const L1 = { can_access: true, is_l1: true, is_manager: true, user_id: 'u-l1', employee_code: 'E-L1', tabs: ALL };
const L1B = { ...L1, user_id: 'u-l1b', employee_code: 'E-L2' };
const VIEWER = { can_access: true, is_l1: false, is_manager: false, user_id: 'u-v', employee_code: 'E-V', tabs: ALL };
const ASSIGNEE = { can_access: true, is_l1: false, user_id: 'u-1', employee_code: 'E-1', tabs: ALL };
const EMPLOYEES = [{ code: 'E-1', name: 'Ravi Patel', l1Code: 'E-L1' }];

const registerHtml = (ctx, tasks, requests = []) =>
  renderToStaticMarkup(
    React.createElement(RegisterView, {
      tasks,
      ctx,
      employees: EMPLOYEES,
      clients: [],
      requestsByTask: new Map(requests.map((r) => [r.taskId, r])),
      filters: EMPTY_FILTERS,
      setFilters: () => {},
      page: 1,
      setPage: () => {},
      pageSize: 15,
      setPageSize: () => {},
      onStatusChange: () => {},
      onCommentSave: () => {},
      onOpenTask: () => {},
      onRequestDeletion: async () => ({ ok: true }),
    })
  );

const CREATOR = { ...VIEWER, user_id: 'u-l1' };
const ADMIN = { can_access: true, is_admin: true, is_l1: true, is_manager: true, user_id: 'u-admin', employee_code: 'E-ADM', tabs: ALL };

describe('Row-level deletion request', () => {
  it('lets the creator and Admin delete directly, and keeps other L1 users on a request', () => {
    const t = row();
    expect(canDeleteTaskDirectly(t, L1)).toBe(true);
    expect(canDeleteTaskDirectly(t, CREATOR)).toBe(true);
    expect(canDeleteTaskDirectly(t, ADMIN)).toBe(true);
    expect(canDeleteTaskDirectly(t, L1B)).toBe(false);
    expect(canRequestDeletion(t, L1, null)).toBe(true);
    expect(canRequestDeletion(t, L1B, null)).toBe(true);
    expect(canRequestDeletion(t, CREATOR, null)).toBe(true);
    expect(canRequestDeletion(t, L1, req())).toBe(false);
    expect(canRequestDeletion(t, VIEWER, null)).toBe(false);
    expect(canRequestDeletion(t, ASSIGNEE, null)).toBe(false);
    expect(canRequestDeletion(row({ deleted_at: '2026-12-11T00:00:00Z' }), L1, null)).toBe(false);
    expect(canRequestDeletion(t, { ...L1, tabs: { ...ALL, register: false } }, null)).toBe(false);
  });

  it('shows a direct delete for the creator and an L1 request for another L1 user', () => {
    expect(registerHtml(L1, [row()])).toContain('aria-label="Delete TAL/2026/0001"');
    const html = registerHtml(L1B, [row()]);
    expect(html).toContain('aria-label="Request deletion of TAL/2026/0001 (needs L1 approval)"');
    expect(html).not.toMatch(/aria-label="Request deletion[^"]*"[^>]*disabled/);
  });

  it('disables the icon while a deletion or status request is pending', () => {
    expect(registerHtml(L1B, [row()], [req()])).toMatch(/disabled=""[^>]*aria-label="Deletion already awaiting L1 approval"|aria-label="Deletion already awaiting L1 approval"[^>]*disabled/);
    const pendingStatus = req({ kind: 'status_change', from_status: 'Completed', to_status: 'Work in Progress' });
    expect(registerHtml(L1B, [row({ status: 'Completed' })], [pendingStatus])).toContain('A change request is pending on this task');
  });

  it('hides the icon from view-only users and assignees who did not create the task', () => {
    for (const ctx of [VIEWER, ASSIGNEE]) {
      const html = registerHtml(ctx, [row()]);
      expect(html).not.toContain('Request deletion of');
      expect(html).not.toContain('Delete TAL/');
      expect(html).not.toContain('Deletion already awaiting');
    }
  });
});

describe('Approval queue outside the drawer', () => {
  const completed = row({ id: 't2', letter_no: 'TAL/2026/0002', status: 'Completed', approval_status: 'pending', closure_date: day(0) });

  it('lists change requests and completion approvals the user may decide', () => {
    const { toDecide, mine } = approvalQueue([row(), completed], L1, EMPLOYEES, [req()]);
    expect(toDecide.map((i) => i.type).sort()).toEqual(['completion', 'request']);
    expect(mine).toEqual([]);
  });

  it('never offers your own request for approval; lists it as withdrawable instead', () => {
    const { toDecide, mine } = approvalQueue([row()], L1B, EMPLOYEES, [req()]);
    expect(toDecide).toEqual([]);
    expect(mine.map((i) => i.request.id)).toEqual(['r1']);
  });

  it('gives view-only users and assignees nothing to decide', () => {
    for (const ctx of [VIEWER, ASSIGNEE]) {
      expect(approvalQueue([row(), completed], ctx, EMPLOYEES, [req()]).toDecide.filter((i) => i.type === 'request')).toEqual([]);
    }
    // The assignee never approves their own completion.
    expect(approvalQueue([completed], ASSIGNEE, EMPLOYEES, []).toDecide).toEqual([]);
  });

  it('holds back a completion decision while a change request is pending on that task (DB rule)', () => {
    const r = req({ id: 'r2', task_id: 't2', kind: 'status_change', from_status: 'Completed', to_status: 'On Hold' });
    const { toDecide } = approvalQueue([completed], L1, EMPLOYEES, [r]);
    expect(toDecide.map((i) => i.type)).toEqual(['request']);
  });

  it('skips requests whose task is not loaded (archived) and non-pending requests', () => {
    expect(approvalQueue([], L1, EMPLOYEES, [req()]).toDecide).toEqual([]);
    expect(approvalQueue([row()], L1, EMPLOYEES, [req({ status: 'approved' })]).toDecide).toEqual([]);
  });

  const actions = { decideRequest: vi.fn(), decide: vi.fn(), cancelRequest: vi.fn() };
  const banners = (ctx, tasks, requests) =>
    renderToStaticMarkup(React.createElement(TaskApprovalRequests, { tasks, ctx, employees: EMPLOYEES, requests, actions }));

  it('shows the Enquiry-style banners: amber for status requests, rose for deletions', () => {
    const status = req({ id: 'r3', task_id: 't3', kind: 'status_change', from_status: 'Completed', to_status: 'Work in Progress' });
    const html = banners(L1, [row(), completed, row({ id: 't3', letter_no: 'TAL/2026/0003', status: 'Completed' })], [req(), status]);
    expect(html).toContain('2 task status requests waiting for your L1 approval'); // status change + completion
    expect(html).toContain('1 task deletion request waiting for your approval');
    expect(html).toContain('border-amber-200 bg-amber-50');
    expect(html).toContain('border-rose-200 bg-rose-50');
    expect((html.match(/>Review</g) || []).length).toBe(2);
  });

  it('uses the same markup as the Enquiry approval banners', async () => {
    const { readFileSync } = await import('node:fs');
    const enquiry = readFileSync('src/pages/projects/enquiry/EnquiryDeletionRequests.jsx', 'utf8');
    const html = renderToStaticMarkup(React.createElement(TaskDeletionRequests, { items: approvalQueue([row()], L1, EMPLOYEES, [req()]).toDecide, actions }));
    for (const cls of [
      'mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-900',
      'rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700',
    ]) {
      expect(enquiry).toContain(cls);
      expect(html).toContain(cls);
    }
  });

  it('shows nothing to users with nothing to decide (view-only, assignee, own request)', () => {
    expect(banners(VIEWER, [row(), completed], [req()])).toBe('');
    expect(banners(ASSIGNEE, [completed], [])).toBe('');
    expect(banners(L1B, [row()], [req()])).toBe(''); // own request: never self-approved
    expect(renderToStaticMarkup(React.createElement(TaskStatusRequests, { items: [], actions }))).toBe('');
  });

  it('describes each request with requester, reason and the requested change (names only)', () => {
    const status = req({ kind: 'status_change', from_status: 'Completed', to_status: 'Work in Progress', reason: 'Client revision' });
    const [item] = approvalQueue([row({ status: 'Completed' })], L1, EMPLOYEES, [status]).toDecide;
    expect(describeApproval(item)).toMatchObject({
      requestedBy: 'Lead Two',
      note: 'Client revision',
      changes: [{ label: 'Status', oldValue: 'Completed', newValue: 'Work in Progress' }],
    });
    const [comp] = approvalQueue([completed], L1, EMPLOYEES, []).toDecide;
    const d = describeApproval(comp);
    expect(d.requestedBy).toBe('Ravi Patel');
    expect(d.changes[0]).toMatchObject({ label: 'Completion', newValue: 'Approved' });
    expect(JSON.stringify(d)).not.toContain('E-1');
    const [del] = approvalQueue([row()], L1, EMPLOYEES, [req()]).toDecide;
    expect(describeApproval(del)).toMatchObject({ requestedBy: 'Lead Two', note: 'Duplicate entry', changes: [] });
  });
});

describe('Master Access in the client', () => {
  it('follows the database flag when present', () => {
    expect(canManageMaster({ ...VIEWER, can_manage_master: true })).toBe(true);
    expect(canManageMaster({ ...L1, can_manage_master: false })).toBe(false);
  });

  it('falls back to L1 (today\'s rule) before the migration, and needs page access', () => {
    expect(canManageMaster(L1)).toBe(true);
    expect(canManageMaster(VIEWER)).toBe(false);
    expect(canManageMaster({ can_access: false, can_manage_master: true })).toBe(false);
  });
});
