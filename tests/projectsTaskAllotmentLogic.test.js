import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/supabase.js', () => ({ supabase: {} }));
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

import {
  EMPTY_FILTERS,
  applyFilters,
  canDecide,
  canEdit,
  canWork,
  employeeWorkload,
  iso,
  pendingActions,
  performance,
  summarize,
  today,
} from '../src/pages/projects/taskAllotment/taskLogic.js';
import { mapTask, taskAllotmentErrorMessage } from '../src/pages/projects/taskAllotment/taskAllotmentApi.js';
import { validateTaskForm } from '../src/pages/projects/taskAllotment/TaskFormModal.jsx';

const day = (n) => {
  const d = today();
  d.setDate(d.getDate() + n);
  return iso(d);
};

const row = (over = {}) =>
  mapTask({
    id: 't1', letter_no: 'TAL/2026/0001', client_name: 'Acme', site_location: 'Vatva', task_type: 'Site Visit',
    description: 'Inspect', priority: 'High', received_date: day(-5), assigned_date: day(-4), target_date: day(-1),
    status: 'Work in Progress', closure_date: null, approval_status: 'none', created_by: 'u-mgr',
    assignees: [{ employee_code: 'E-1', employee_name: 'Ravi', acknowledged_at: null }],
    ...over,
  });

const EMPLOYEES = [
  { code: 'E-1', name: 'Ravi', l1Code: 'E-L1' },
  { code: 'E-L1', name: 'Lead', l1Code: '' },
];

describe('Task Allotment client logic', () => {
  it('maps rows and derives overdue / performance', () => {
    const t = row();
    expect(t).toMatchObject({ letterNo: 'TAL/2026/0001', empCodes: ['E-1'], acknowledged: false });
    expect(summarize([t])).toMatchObject({ total: 1, wip: 1, over: 1, unack: 1 });
    const done = row({ status: 'Completed', closure_date: day(-2), approval_status: 'approved' });
    expect(performance(done)).toBe('Completed before Target');
  });

  it('mirrors the database permission rules', () => {
    const t = row({ approval_status: 'pending', status: 'Completed', closure_date: day(0) });
    const assignee = { can_access: true, user_id: 'u-1', employee_code: 'e-1' };
    const l1 = { can_access: true, user_id: 'u-l1', employee_code: 'E-L1' };
    const mgr = { can_access: true, is_manager: true, user_id: 'u-x', employee_code: 'E-M' };
    const viewer = { can_access: true, user_id: 'u-v', employee_code: 'E-V' };

    expect(canWork(t, assignee)).toBe(true);
    expect(canEdit(t, assignee)).toBe(false);
    expect(canDecide(t, assignee, EMPLOYEES)).toBe(false);
    expect(canDecide(t, l1, EMPLOYEES)).toBe(true);
    expect(canDecide(t, mgr, EMPLOYEES)).toBe(true);
    expect(canWork(t, viewer)).toBe(false);
    expect(canDecide(t, viewer, EMPLOYEES)).toBe(false);
    // 20261211200000: only L1 users edit; being the allotter alone is no longer enough.
    expect(canEdit(t, { can_access: true, user_id: 'u-mgr' })).toBe(false);

    expect(pendingActions([t], l1, EMPLOYEES).map((a) => a.kind)).toContain('approval');
    expect(pendingActions([row()], assignee, EMPLOYEES).map((a) => a.kind)).toEqual(['ack', 'overdue']);
  });

  it('filters by employee code, flags and search', () => {
    const a = row();
    const b = row({ id: 't2', letter_no: 'TAL/2026/0002', client_name: 'Beta', target_date: day(10),
      assignees: [{ employee_code: 'E-2', employee_name: 'Neha', acknowledged_at: day(0) }] });
    expect(applyFilters([a, b], { ...EMPTY_FILTERS, emp: 'e-2' }).map((t) => t.id)).toEqual(['t2']);
    expect(applyFilters([a, b], { ...EMPTY_FILTERS, flag: 'overdue' }).map((t) => t.id)).toEqual(['t1']);
    expect(applyFilters([a, b], { ...EMPTY_FILTERS, q: 'neha' }).map((t) => t.id)).toEqual(['t2']);
    expect(applyFilters([a, b], { ...EMPTY_FILTERS, flag: 'mine' }, { user_id: 'x', employee_code: 'E-1' }).map((t) => t.id)).toEqual(['t1']);
  });

  it('shows workload only for listed people, without dropping their tasks', () => {
    const a = row();
    const b = row({ id: 't2', assignees: [{ employee_code: 'E-2', employee_name: 'Neha' }, { employee_code: 'E-1', employee_name: 'Ravi' }] });
    const w = employeeWorkload([a, b], [{ code: 'e-1', name: 'Ravi' }]);
    expect(w.map((r) => r.code)).toEqual(['e-1']);
    expect(w[0].total).toBe(2);
    expect(employeeWorkload([a, b], [])).toEqual([]);
  });

  it('validates the allot form like the database does', () => {
    const ok = { client: 'A', site: 'B', type: 'Site Visit', desc: 'x', recv: day(0), asg: day(0), tgt: day(1), empCodes: ['E-1'] };
    expect(validateTaskForm(ok)).toEqual({});
    expect(validateTaskForm({ ...ok, tgt: day(-1) }).tgt).toMatch(/before the assigned/);
    expect(validateTaskForm({ ...ok, asg: day(-1) }).asg).toMatch(/before the received/);
    expect(validateTaskForm({ ...ok, empCodes: [] }).empCodes).toMatch(/at least one/);
    expect(validateTaskForm({ ...ok, client: ' ' }).client).toBe('Required');
  });

  it('explains setup and network errors', () => {
    expect(taskAllotmentErrorMessage({ code: '42P01', message: 'relation does not exist' }, 'Load tasks')).toMatch(/20261209150000/);
    expect(taskAllotmentErrorMessage({ code: 'PGRST202', message: 'Could not find the function' })).toMatch(/not set up/);
    expect(taskAllotmentErrorMessage({ message: 'Only Projects managers can allot tasks.' })).toBe('Only Projects managers can allot tasks.');
  });
});
