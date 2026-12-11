import { describe, it, expect } from 'vitest';
import { computePF } from '../src/modules/payroll/calc/statutory.js';
import {
  canPunchSyncOverwriteExisting,
  filterChangedRegisterUpserts,
  filterUpsertsRespectingManualPriority,
  isLeaveMarkSource,
  isPurplePresentPunch,
  isRegisterUpsertNoop,
  punchesToPresentRegisterRows,
  registerMarkFromPunchWindow,
} from '../shared/attendanceRegisterSync.mjs';
import { createAuthMiddleware } from '../server/authMiddleware.js';
import {
  applyManualRegisterRowsToMarks,
  buildMonthlyRegisterGrid,
  buildRegisterEmployeeList,
  canGapFillApprovedLeaveOverlayDay,
  canLeaveSandwichApplyToExisting,
  canPunchFillCompOffDay,
  computeEmployeeRegisterSummary,
  finalizeRegisterMarksAndRemarks,
  isCompOffLeaveTypeCode,
  isEmployeeRelevantForRegisterMonth,
  isInactiveEmployeeRelevantForRegisterMonth,
  mergeApprovedLeaveMarksIntoManualMarks,
  mergeApprovedTourIntoRegisterView,
  normalizeRegisterMarkForDb,
  registerMarkCompositeDisplayParts,
  registerMarkDisplayValue,
  registerSummaryLeaveCredit,
  resolveRegisterCellDisplayMark,
  REGISTER_CO_PUNCH_FIRST,
  REGISTER_CO_PUNCH_SECOND,
} from '../src/lib/attendanceDaily.js';
import {
  applyLeaveBalanceMarkDelta,
  buildInsufficientLeaveBalanceMessage,
  leaveDayFraction,
  validatePaidLeaveBalancesForMarkChanges,
  validatePlClSlConsecutiveMark,
  validatePlClSlMarksForUpserts,
} from '../src/lib/attendanceLeaveLimits.js';

describe('registerMarkFromPunchWindow (legacy, pre-2026-12 / no onDate)', () => {
  it('marks half day when out is on cutoff', () => {
    expect(registerMarkFromPunchWindow({ punchIn: '08:30', punchOut: '13:00' })).toBe('HD');
  });

  it('marks purple present when last punch is before noon', () => {
    expect(registerMarkFromPunchWindow({ punchIn: '08:30', punchOut: '11:45' })).toBe('P');
  });

  it('marks present for full day window', () => {
    expect(registerMarkFromPunchWindow({ punchIn: '08:30', punchOut: '18:00' })).toBe('P');
  });

  it('keeps late punch-in as present when out is after cutoff', () => {
    expect(registerMarkFromPunchWindow({ punchIn: '13:15', punchOut: '18:00' })).toBe('P');
    expect(registerMarkFromPunchWindow({ punchIn: '13:15', punchOut: '' })).toBe('P');
  });

  it('flags purple present for afternoon first punch or early last punch', () => {
    expect(isPurplePresentPunch({ punchIn: '12:00', punchOut: '18:00' })).toBe(true);
    expect(isPurplePresentPunch({ punchIn: '14:30', punchOut: '18:00' })).toBe(true);
    expect(isPurplePresentPunch({ punchIn: '15:00', punchOut: '18:00' })).toBe(true);
    expect(isPurplePresentPunch({ punchIn: '08:30', punchOut: '11:30' })).toBe(true);
    expect(isPurplePresentPunch({ punchIn: '08:30', punchOut: '18:00' })).toBe(false);
    expect(isPurplePresentPunch({ punchIn: '09:00', punchOut: '' })).toBe(false);
  });

  it('keeps single morning punch as present', () => {
    expect(registerMarkFromPunchWindow({ punchIn: '09:00', punchOut: '' })).toBe('P');
  });
});

describe('punchesToPresentRegisterRows', () => {
  it('derives HD or P from grouped punch times', () => {
    const rows = punchesToPresentRegisterRows([
      { empCode: '101', punchDate: '2026-07-10', punchTime: '08:30' },
      { empCode: '101', punchDate: '2026-07-10', punchTime: '13:00' },
      { empCode: '102', punchDate: '2026-07-10', punchTime: '08:30' },
      { empCode: '102', punchDate: '2026-07-10', punchTime: '18:00' },
      { empCode: '103', punchDate: '2026-07-10', punchTime: '09:00' },
    ]);
    const byCode = Object.fromEntries(rows.map((r) => [r.employee_code, r.mark]));
    expect(byCode['101']).toBe('HD');
    expect(byCode['102']).toBe('P');
    expect(byCode['103']).toBe('P');
    expect(rows.every((r) => r.mark_source === 'punch')).toBe(true);
  });
});

describe('computePF', () => {
  it('splits employer contribution into EPF 3.67% within 12% cap', () => {
    const result = computePF({ pfWages: 15000, applicable: true });
    expect(result.employeeContribution).toBe(1800);
    expect(result.epsContribution).toBe(1249.5);
    expect(result.employerContribution).toBe(550.5);
    expect(result.employerContribution + result.epsContribution).toBeCloseTo(1800, 1);
  });
});

describe('canPunchSyncOverwriteExisting', () => {
  it('does not overwrite approved leave marks', () => {
    const existing = { mark: 'PL', mark_source: 'leave', leave_request_id: 'abc' };
    expect(canPunchSyncOverwriteExisting(existing)).toBe(false);
  });

  it('does not overwrite composite half-day leave marks', () => {
    expect(canPunchSyncOverwriteExisting({ mark: 'P/SL', mark_source: 'leave', leave_request_id: 'x' })).toBe(
      false
    );
    expect(canPunchSyncOverwriteExisting({ mark: 'P/CL', mark_source: 'punch' })).toBe(false);
  });

  it('does not overwrite half-day WFH composites or WFH-owned rows', () => {
    expect(canPunchSyncOverwriteExisting({ mark: 'P/WFH', mark_source: 'wfh', wfh_request_id: 'w1' })).toBe(
      false
    );
    expect(
      canPunchSyncOverwriteExisting({
        mark: 'WFH/SL',
        mark_source: 'leave',
        leave_request_id: 'l1',
        wfh_request_id: 'w1',
      })
    ).toBe(false);
  });

  it('does not overwrite manual HR marks', () => {
    expect(canPunchSyncOverwriteExisting({ mark: 'CL', mark_source: 'manual' })).toBe(false);
    expect(canPunchSyncOverwriteExisting({ mark: 'WO', mark_source: 'manual' })).toBe(false);
    expect(canPunchSyncOverwriteExisting({ mark: 'P', mark_source: 'manual' })).toBe(false);
  });

  it('allows punch-derived P and HD to update each other', () => {
    expect(canPunchSyncOverwriteExisting({ mark: 'P', mark_source: 'punch' })).toBe(true);
    expect(canPunchSyncOverwriteExisting({ mark: 'HD', mark_source: 'punch' })).toBe(true);
  });

  it('allows overwrite on empty cell', () => {
    expect(canPunchSyncOverwriteExisting(null)).toBe(true);
  });

  it('allows punch sync to replace auto WO and auto holiday', () => {
    expect(canPunchSyncOverwriteExisting({ mark: 'WO', mark_source: 'auto_wo' })).toBe(true);
    expect(canPunchSyncOverwriteExisting({ mark: 'NH/PH', mark_source: 'auto_holiday' })).toBe(true);
  });
});

describe('filterChangedRegisterUpserts', () => {
  it('skips identical auto_wo rows and keeps real changes', () => {
    const existing = [
      {
        employee_code: '101',
        register_date: '2026-08-02',
        mark: 'WO',
        mark_source: 'auto_wo',
        mark_remark: null,
        leave_request_id: null,
        tour_request_id: null,
      },
    ];
    const incoming = [
      {
        employee_code: '101',
        register_date: '2026-08-02',
        mark: 'WO',
        mark_source: 'auto_wo',
        leave_request_id: null,
        updated_at: '2026-08-06T12:00:00.000Z',
      },
      {
        employee_code: '102',
        register_date: '2026-08-02',
        mark: 'WO',
        mark_source: 'auto_wo',
        leave_request_id: null,
        updated_at: '2026-08-06T12:00:00.000Z',
      },
      {
        employee_code: '101',
        register_date: '2026-08-03',
        mark: 'P',
        mark_source: 'punch',
        leave_request_id: null,
        updated_at: '2026-08-06T12:00:00.000Z',
      },
    ];
    expect(isRegisterUpsertNoop(incoming[0], existing[0])).toBe(true);
    const changed = filterChangedRegisterUpserts(incoming, existing);
    expect(changed).toHaveLength(2);
    expect(changed.map((r) => r.employee_code)).toEqual(['102', '101']);
  });
});

describe('filterUpsertsRespectingManualPriority', () => {
  it('blocks punch/tour/auto writes over a saved manual cell', () => {
    const existing = [
      {
        employee_code: '101',
        register_date: '2026-08-03',
        mark: 'CL',
        mark_source: 'manual',
      },
    ];
    const incoming = [
      {
        employee_code: '101',
        register_date: '2026-08-03',
        mark: 'P',
        mark_source: 'punch',
      },
      {
        employee_code: '101',
        register_date: '2026-08-03',
        mark: 'T',
        mark_source: 'tour',
      },
      {
        employee_code: '101',
        register_date: '2026-08-03',
        mark: 'WO',
        mark_source: 'auto_wo',
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toEqual([]);
  });

  it('allows a later manual edit to replace a previous manual mark', () => {
    const existing = [
      {
        employee_code: '101',
        register_date: '2026-08-03',
        mark: 'CL',
        mark_source: 'manual',
      },
    ];
    const incoming = [
      {
        employee_code: '101',
        register_date: '2026-08-03',
        mark: 'P',
        mark_source: 'manual',
      },
    ];
    expect(filterUpsertsRespectingManualPriority(incoming, existing)).toHaveLength(1);
  });
});

describe('isLeaveMarkSource', () => {
  it('detects leave linkage', () => {
    expect(isLeaveMarkSource('punch', 'req-1')).toBe(true);
    expect(isLeaveMarkSource('leave', null)).toBe(true);
  });
});

describe('mergeApprovedLeaveMarksIntoManualMarks', () => {
  const monthKey = '2026-07';

  it('adds approved leave marks for display', () => {
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      {},
      { '101': { 10: 'PL' } },
      { monthKey }
    );
    expect(merged['101'][10]).toBe('PL');
  });

  it('keeps leave marks from admin_attendance_register for display', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'PL',
        mark_source: 'leave',
        leave_request_id: 'req-1',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'PL' } },
      {},
      { monthKey, registerRows }
    );
    expect(merged['101'][10]).toBe('PL');
  });

  it('Indus One approved leave overlays register leave mark', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'CL',
        mark_source: 'leave',
        leave_request_id: 'req-1',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'CL' } },
      { '101': { 10: 'PL' } },
      { monthKey, registerRows }
    );
    expect(merged['101'][10]).toBe('PL');
  });

  it('keeps register LWP when leave overlay would paint PL (FTC-13 sandwich)', () => {
    const registerRows = [
      {
        employee_code: 'FTC-13',
        register_date: '2026-10-20',
        mark: 'LWP',
        mark_source: 'leave',
        leave_request_id: 'req-lwp',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { 'FTC-13': { 20: 'LWP' } },
      { 'FTC-13': { 20: 'PL' } },
      { monthKey: '2026-10', registerRows }
    );
    expect(merged['FTC-13'][20]).toBe('LWP');
  });

  it('restores non-leave marks from fresh register rows after rejection', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'P',
        mark_source: 'punch',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'P' } },
      {},
      { monthKey, registerRows }
    );
    expect(merged['101'][10]).toBe('P');
  });

  it('does not strip manual PL marks without leave linkage', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'PL',
        mark_source: 'manual',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'PL' } },
      {},
      { monthKey, registerRows }
    );
    expect(merged['101'][10]).toBe('PL');
  });

  it('machine punch + approved PL composes to P/PL (half leave + half present)', () => {
    // Indus One portion model: punch no longer fully replaces approved leave;
    // PL with biometric Present becomes the half-day composite (same as P/CO, P/CL).
    const punches = [{ empCode: '101', punchDate: '2026-07-10' }];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'P' } },
      { '101': { 10: 'PL' } },
      { monthKey, punches }
    );
    expect(merged['101'][10]).toBe('P/PL');
  });

  it('stores P/CO when approved CO has punch (half-day consume)', () => {
    const punches = [{ empCode: '2661', punchDate: '2026-10-08' }];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '2661': { 8: 'P' } },
      { '2661': { 8: 'CO' } },
      { monthKey: '2026-10', punches }
    );
    expect(merged['2661'][8]).toBe('P/CO');
    // Stored P/CO display follows punch window (same as other P/* half-day marks).
    expect(
      resolveRegisterCellDisplayMark('P/CO', { punchIn: '09:00', punchOut: '18:00' })
    ).toBe('P/CO');
    expect(
      resolveRegisterCellDisplayMark('P/CO', { punchIn: '14:00', punchOut: '18:00' })
    ).toBe('CO/P');
    // Legacy full-CO cell + punch still resolves to display-only CO|P / P|CO.
    expect(
      resolveRegisterCellDisplayMark('CO', { punchIn: '09:00', punchOut: '18:00' })
    ).toBe(REGISTER_CO_PUNCH_FIRST);
    expect(
      resolveRegisterCellDisplayMark('CO', { punchIn: '09:00', punchOut: '11:30' })
    ).toBe(REGISTER_CO_PUNCH_SECOND);
    expect(registerMarkDisplayValue(REGISTER_CO_PUNCH_FIRST)).toBe('CO | P');
    expect(registerMarkCompositeDisplayParts(REGISTER_CO_PUNCH_FIRST)).toEqual({
      present: 'CO',
      leave: 'P',
      combined: REGISTER_CO_PUNCH_FIRST,
      diagonal: true,
      coFirst: true,
    });
  });

  it('approved leave replaces blank and auto weekoff cells', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-12',
        mark: 'WO',
        mark_source: 'auto_wo',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 12: 'WO' } },
      { '101': { 4: 'CL', 12: 'SL' } },
      { monthKey, registerRows }
    );
    expect(merged['101'][4]).toBe('CL');
    expect(merged['101'][12]).toBe('SL');
  });

  it('emp 9694 Dec 6–8: WO wins over stale CO overlay; reverted leave-sourced CO is dropped', () => {
    // Dec 6: register WO (manual or auto) must not snap back to CO from a stale leave mark.
    // Dec 7–8: leave-sourced CO still on register after withdraw, but not in approved overlay → blank
    const registerRows = [
      {
        employee_code: '9694',
        register_date: '2026-12-06',
        mark: 'WO',
        mark_source: 'manual',
        leave_request_id: null,
      },
      {
        employee_code: '9694',
        register_date: '2026-12-07',
        mark: 'CO',
        mark_source: 'leave',
        leave_request_id: 'co-req-1',
      },
      {
        employee_code: '9694',
        register_date: '2026-12-08',
        mark: 'CO',
        mark_source: 'leave',
        leave_request_id: 'co-req-1',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '9694': { 6: 'WO', 7: 'CO', 8: 'CO' } },
      { '9694': { 6: 'CO' } },
      { monthKey: '2026-12', registerRows }
    );
    expect(merged['9694'][6]).toBe('WO');
    expect(merged['9694'][7]).toBeUndefined();
    expect(merged['9694'][8]).toBeUndefined();
  });

  it('CO does not overwrite auto weekoff; PL/CL/SL sandwich still can', () => {
    const registerRows = [
      {
        employee_code: '9694',
        register_date: '2026-12-06',
        mark: 'WO',
        mark_source: 'auto_wo',
        leave_request_id: null,
      },
      {
        employee_code: '101',
        register_date: '2026-12-06',
        mark: 'WO',
        mark_source: 'auto_wo',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '9694': { 6: 'WO' }, '101': { 6: 'WO' } },
      { '9694': { 6: 'CO' }, '101': { 6: 'PL' } },
      { monthKey: '2026-12', registerRows }
    );
    expect(merged['9694'][6]).toBe('WO');
    expect(merged['101'][6]).toBe('PL');
  });

  it('approved CO still applies on a blank working day', () => {
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '9694': {} },
      { '9694': { 5: 'CO' } },
      { monthKey: '2026-12', registerRows: [] }
    );
    expect(merged['9694'][5]).toBe('CO');
  });

  it('approved non-CO leave on 7–8 wins over cleared CO cells', () => {
    const registerRows = [
      {
        employee_code: '9694',
        register_date: '2026-12-07',
        mark: 'CO',
        mark_source: 'leave',
        leave_request_id: 'co-old',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '9694': { 7: 'CO' } },
      { '9694': { 7: 'PL', 8: 'PL' } },
      { monthKey: '2026-12', registerRows }
    );
    expect(merged['9694'][7]).toBe('PL');
    expect(merged['9694'][8]).toBe('PL');
  });

  it('manual weekoff is not replaced by approved leave (override scope)', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-12',
        mark: 'WO',
        mark_source: 'manual',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 12: 'WO' } },
      { '101': { 12: 'SL' } },
      { monthKey, registerRows }
    );
    expect(merged['101'][12]).toBe('WO');
  });

  it('keeps punch-derived HD from register even with stale leave_request_id', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'HD',
        mark_source: 'punch',
        leave_request_id: 'req-rejected',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'HD' } },
      {},
      { monthKey, registerRows, punches: [{ empCode: '101', punchDate: '2026-07-10' }] }
    );
    expect(merged['101'][10]).toBe('HD');
  });

  it('manual HD is not overwritten by approved leave (override scope)', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'HD',
        mark_source: 'manual',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'HD' } },
      { '101': { 10: 'P/CL' } },
      { monthKey, registerRows }
    );
    expect(merged['101'][10]).toBe('HD');
  });

  it('approved leave overlays punch HD when Indus One half-day leave is approved', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'HD',
        mark_source: 'punch',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'HD' } },
      { '101': { 10: 'P/CL' } },
      { monthKey, registerRows, punches: [{ empCode: '101', punchDate: '2026-07-10' }] }
    );
    expect(merged['101'][10]).toBe('P/CL');
  });

  it('approved half-day P/PL|P/CL|P/SL overlays punch Present', () => {
    // Punch sync may have overwritten the leave-sourced register cell to P; overlay must restore.
    for (const [emp, day, mark, iso] of [
      ['8720', 13, 'P/PL', '2026-10-13'],
      ['6385', 13, 'P/SL', '2026-10-13'],
      ['FTC-40', 13, 'P/CL', '2026-10-13'],
    ]) {
      const merged = mergeApprovedLeaveMarksIntoManualMarks(
        { [emp]: { [day]: 'P' } },
        { [emp]: { [day]: mark } },
        { monthKey: '2026-10', punches: [{ empCode: emp, punchDate: iso }] }
      );
      expect(merged[emp][day]).toBe(mark);
    }
  });

  it('keeps manual HD when Indus One CL is approved even if a punch exists', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'HD',
        mark_source: 'manual',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'HD' } },
      { '101': { 10: 'CL' } },
      { monthKey, registerRows, punches: [{ empCode: '101', punchDate: '2026-07-10' }] }
    );
    expect(merged['101'][10]).toBe('HD');
  });

  it('promotes Indus One CL over punch-sourced HD to P/CL (non-manual unchanged)', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'HD',
        mark_source: 'punch',
        leave_request_id: null,
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'HD' } },
      { '101': { 10: 'CL' } },
      { monthKey, registerRows, punches: [{ empCode: '101', punchDate: '2026-07-10' }] }
    );
    expect(merged['101'][10]).toBe('P/CL');
  });

  it('normalizes composite register marks case-insensitively', () => {
    expect(normalizeRegisterMarkForDb('P/Cl')).toBe('P/CL');
    expect(normalizeRegisterMarkForDb('p/pl')).toBe('P/PL');
  });

  it('keeps leave-sourced P/CL from register for display', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'P/Cl',
        mark_source: 'leave',
        leave_request_id: 'req-1',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'P/CL' } },
      { '101': { 10: 'CL' } },
      { monthKey, registerRows, punches: [{ empCode: '101', punchDate: '2026-07-10' }] }
    );
    expect(merged['101'][10]).toBe('P/CL');
  });

  it('manual stamp wins over Indus One leave overlay (override scope)', () => {
    const marks = applyManualRegisterRowsToMarks(
      { '101': { 10: 'P/CL' } },
      [
        {
          employee_code: '101',
          register_date: '2026-07-10',
          mark: 'HD',
          mark_source: 'manual',
        },
      ]
    );
    expect(marks['101'][10]).toBe('HD');
  });

  it('finalize path keeps saved manual HD over leave overlay', () => {
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'HD',
        mark_source: 'manual',
        leave_request_id: null,
      },
    ];
    const afterLeave = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'HD' } },
      { '101': { 10: 'P/CL' } },
      { monthKey, registerRows }
    );
    const finalized = finalizeRegisterMarksAndRemarks({
      marks: afterLeave,
      remarks: {},
      tourData: { marks: {}, remarks: {} },
      registerRows,
      monthKey,
    });
    expect(afterLeave['101'][10]).toBe('HD');
    expect(finalized.marks['101'][10]).toBe('HD');
  });

  it('splits composite marks into present and leave display parts', () => {
    expect(registerMarkCompositeDisplayParts('P/Cl')).toEqual({
      present: 'P',
      leave: 'CL',
      combined: 'P/CL',
      diagonal: true,
      presentFirst: true,
    });
  });

  it('counts P/PL, P/CL, and P/SL as 0.5 leave in register summary and balance/limits', () => {
    for (const mark of ['P/PL', 'P/CL', 'P/SL', 'p/pl', 'P / CL']) {
      expect(registerSummaryLeaveCredit(mark)).toBe(0.5);
      expect(leaveDayFraction(mark)).toBe(0.5);
    }
    expect(registerSummaryLeaveCredit('PL')).toBe(1);
    expect(leaveDayFraction('PL')).toBe(1);
    expect(registerSummaryLeaveCredit('LWP/PL')).toBe(0.5);
    expect(leaveDayFraction('LWP/PL')).toBe(0.5);
    expect(registerSummaryLeaveCredit('HD')).toBe(0.5);
  });

  it('register row summary counts each P/PL as 0.5 leave day', () => {
    const dayMarks = {};
    for (let day = 1; day <= 31; day += 1) {
      if (day === 5 || day === 12) dayMarks[day] = 'P/PL';
      else if (day <= 24) dayMarks[day] = 'P';
      else if (day <= 29) dayMarks[day] = 'WO';
      else dayMarks[day] = 'NH/PH';
    }
    const summary = computeEmployeeRegisterSummary(
      { empCode: '101', dayMarks },
      {},
      31,
      { year: 2026, month: 8 }
    );
    expect(summary.leave).toBe(1); // 2 × 0.5 P/PL
    expect(summary.weekoff).toBe(5);
    expect(summary.nhph).toBe(2);
    expect(summary.totalPresent).toBe(26); // 22 P + 2×1 P/PL + 2 NH/PH (summary display)
  });

  it('counts PL on weekly off in Leave total, but not in Total present', () => {
    // Oct 2026: Sun 18th + 3rd Sat 17th are weekly offs under sun_3rd_sat.
    const dayMarks = {};
    for (let day = 1; day <= 31; day += 1) dayMarks[day] = 'P';
    dayMarks[10] = 'P/PL';
    dayMarks[15] = 'PL';
    dayMarks[16] = 'PL';
    dayMarks[17] = 'PL'; // 3rd Saturday
    dayMarks[18] = 'PL'; // Sunday
    dayMarks[19] = 'PL';
    const summary = computeEmployeeRegisterSummary(
      { empCode: '6956', department: 'Project', dayMarks },
      {},
      31,
      { year: 2026, month: 10 }
    );
    expect(summary.leave).toBe(5.5); // 0.5 + five PLs as shown on the grid
  });
});

describe('comp-off balance summary vs detail ledger', () => {
  it('aggregates Available to Apply by earn month with the same status rules as detail', async () => {
    const { aggregateCompOffCreditsByEarnMonth, buildCompOffEmployeeRows, mapCompOffCreditDisplayStatus } =
      await import('../src/lib/compOffBalance.js');

    const credits = [
      {
        id: '1',
        employee_code: '9694',
        earned_date: '2026-10-04',
        credit_amount: 1,
        consumed_amount: 0,
        remaining_amount: 1,
        expiry_date: '9999-12-31',
        status: 'available',
      },
      {
        id: '2',
        employee_code: '9694',
        earned_date: '2026-10-12',
        credit_amount: 1,
        consumed_amount: 1,
        remaining_amount: 0,
        expiry_date: '9999-12-31',
        status: 'consumed',
      },
      {
        id: '3',
        employee_code: '9694',
        earned_date: '2026-09-01',
        credit_amount: 1,
        consumed_amount: 0,
        remaining_amount: 1,
        expiry_date: '2026-11-01',
        status: 'expired',
      },
    ];

    expect(mapCompOffCreditDisplayStatus(credits[0], '2026-12-08')).toBe('Available');
    expect(mapCompOffCreditDisplayStatus(credits[1], '2026-12-08')).toBe('Used');
    expect(mapCompOffCreditDisplayStatus(credits[2], '2026-12-08')).toBe('Expired');

    const byMonth = aggregateCompOffCreditsByEarnMonth(credits, '2026-12-08');
    expect(byMonth.get('9694|2026-10')).toEqual({
      earned: 2,
      used: 1,
      expired: 0,
      available: 1,
    });
    expect(byMonth.get('9694|2026-09')).toEqual({
      earned: 1,
      used: 0,
      expired: 1,
      available: 0,
    });

    const rows = buildCompOffEmployeeRows(
      [{ empCode: '9694', employeeName: 'Test', department: 'HR' }],
      [],
      2026,
      new Date('2026-12-08T12:00:00+05:30'),
      { creditRows: credits }
    );
    expect(rows[0].monthBalances['2026-10']).toBe(1);
    expect(rows[0].monthBalances['2026-09']).toBe(0);
    expect(rows[0].monthStats['2026-10'].available).toBe(1);
    expect(rows[0].monthStats['2026-09'].expired).toBe(1);
    expect(rows[0].availableNow).toBe(1);
  });

  it('does not inflate month cells from earned when monthly summary remaining is 0', async () => {
    const { buildCompOffEmployeeRows } = await import('../src/lib/compOffBalance.js');
    const rows = buildCompOffEmployeeRows(
      [{ empCode: '9694', employeeName: 'Test', department: 'HR' }],
      [
        {
          employee_code: '9694',
          month_key: '2026-10',
          earned: 1,
          used: 0,
          expired: 1,
          available: 0,
          remaining: 0,
        },
      ],
      2026
    );
    expect(rows[0].monthBalances['2026-10']).toBe(0);
  });
});

describe('comp-off leave overlay reconciliation', () => {
  it('treats COMP / C/O leave type aliases as CO', () => {
    expect(isCompOffLeaveTypeCode('CO')).toBe(true);
    expect(isCompOffLeaveTypeCode('C/O')).toBe(true);
    expect(isCompOffLeaveTypeCode('COMP')).toBe(true);
    expect(isCompOffLeaveTypeCode('COMP OFF')).toBe(true);
    expect(isCompOffLeaveTypeCode('PL')).toBe(false);
    expect(normalizeRegisterMarkForDb('COMP')).toBe('CO');
  });

  it('never gap-fills CO or reverted leave days', () => {
    const reverted = new Set(['req-1|2026-12-07', 'req-1|2026-12-08']);
    expect(
      canGapFillApprovedLeaveOverlayDay('2026-12-07', {
        leaveTypeCode: 'CO',
        proposedMark: 'CO',
        leaveRequestId: 'req-1',
        revertedDayKeys: reverted,
      })
    ).toBe(false);
    expect(
      canGapFillApprovedLeaveOverlayDay('2026-12-07', {
        leaveTypeCode: 'PL',
        proposedMark: 'CO',
        leaveRequestId: 'req-1',
        revertedDayKeys: new Set(),
      })
    ).toBe(false);
    expect(
      canGapFillApprovedLeaveOverlayDay('2026-12-07', {
        leaveTypeCode: 'PL',
        proposedMark: 'PL',
        leaveRequestId: 'req-1',
        revertedDayKeys: reverted,
      })
    ).toBe(false);
    expect(
      canGapFillApprovedLeaveOverlayDay('2026-12-06', {
        leaveTypeCode: 'PL',
        proposedMark: 'PL',
        leaveRequestId: 'req-1',
        revertedDayKeys: reverted,
      })
    ).toBe(true);
  });

  it('punch+CO skips reverted days and dates trimmed from applied_day_marks', () => {
    const reverted = new Set(['req-1|2026-12-07']);
    const appliedDates = new Set(['2026-12-06']);
    expect(
      canPunchFillCompOffDay('2026-12-07', {
        leaveRequestId: 'req-1',
        revertedDayKeys: reverted,
        appliedDates,
      })
    ).toBe(false);
    expect(
      canPunchFillCompOffDay('2026-12-08', {
        leaveRequestId: 'req-1',
        revertedDayKeys: new Set(),
        appliedDates,
      })
    ).toBe(false);
    expect(
      canPunchFillCompOffDay('2026-12-06', {
        leaveRequestId: 'req-1',
        revertedDayKeys: reverted,
        appliedDates,
      })
    ).toBe(true);
  });
});

describe('manual paid leave balance validation', () => {
  const balanceRow = {
    employee_code: '101',
    unused_pl: 1,
    used_pl: 17,
    opening_pl: 18,
    unused_cl: 0,
    used_cl: 8,
    opening_cl: 8,
  };

  it('blocks paid leave beyond available balance with available and shortfall', () => {
    const msg = buildInsufficientLeaveBalanceMessage({
      employeeName: 'Alex',
      empCode: '101',
      mark: 'PL',
      balanceRow: { ...balanceRow, unused_pl: 0.5 },
    });
    expect(msg).toMatch(/insufficient PL balance/i);
    expect(msg).toMatch(/0\.5 available/);
    expect(msg).toMatch(/1 requested/);
    expect(msg).toMatch(/shortfall 0\.5/);
    expect(msg).toMatch(/select LWP explicitly/i);
    expect(msg).not.toMatch(/kindly use/i);
  });

  it('allows paid leave within available balance and credits same-type replacement', () => {
    expect(
      buildInsufficientLeaveBalanceMessage({
        empCode: '101',
        mark: 'PL',
        balanceRow,
      })
    ).toBeNull();
    expect(
      buildInsufficientLeaveBalanceMessage({
        empCode: '101',
        mark: 'PL',
        previousMark: 'PL',
        balanceRow: { ...balanceRow, unused_pl: 0 },
      })
    ).toBeNull();
    expect(
      buildInsufficientLeaveBalanceMessage({
        empCode: '101',
        mark: 'LWP',
        balanceRow: { ...balanceRow, unused_pl: 0, unused_cl: 0 },
      })
    ).toBeNull();
  });

  it('blocks bulk multi-day marks that exceed running balance and does not auto-LWP', () => {
    const result = validatePaidLeaveBalancesForMarkChanges(
      [
        { empCode: '101', mark: 'CL', previousMark: '' },
        { empCode: '101', mark: 'CL', previousMark: '' },
      ],
      { '101': { ...balanceRow, unused_cl: 1, used_cl: 7, opening_cl: 8 } }
    );
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/insufficient CL balance/i);
    expect(result.message).toMatch(/shortfall/);
  });

  it('updates local balance row after a mark for same-session checks', () => {
    const next = applyLeaveBalanceMarkDelta(balanceRow, '', 'PL');
    expect(next.unused_pl).toBe(0);
    expect(next.used_pl).toBe(18);
  });
});

describe('manual register mark priority', () => {
  it('keeps a manual WO in the grid even when a punch exists that day', () => {
    const { rows } = buildMonthlyRegisterGrid(
      [{ empCode: '101', punchDate: '2026-08-02' }],
      [{ empCode: '101', employeeName: 'Test' }],
      { year: 2026, month: 8, manualMarks: { '101': { 2: 'WO' } } }
    );
    expect(rows[0].dayMarks[2]).toBe('WO');
  });

  it('does not overlay tour T on a saved manual mark', () => {
    const merged = mergeApprovedTourIntoRegisterView(
      { '101': { 3: 'CL' } },
      {},
      { marks: { '101': { 3: 'T' } }, remarks: { '101': { 3: 'Site visit' } } },
      {
        monthKey: '2026-08',
        registerRows: [{ employee_code: '101', register_date: '2026-08-03', mark: 'CL', mark_source: 'manual' }],
      }
    );
    expect(merged.marks['101'][3]).toBe('CL');
  });

  it('stamps manual register rows on top of overlay marks', () => {
    const marks = applyManualRegisterRowsToMarks(
      { '101': { 3: 'T' } },
      [{ employee_code: '101', register_date: '2026-08-03', mark: 'P', mark_source: 'manual' }]
    );
    expect(marks['101'][3]).toBe('P');
  });

  it('leave overlay does not overwrite manual WO / P(OD) / leave / HD across employees', () => {
    const registerRows = [
      { employee_code: '101', register_date: '2026-07-05', mark: 'WO', mark_source: 'manual' },
      { employee_code: '202', register_date: '2026-07-06', mark: 'P(OD)', mark_source: 'manual' },
      { employee_code: '303', register_date: '2026-07-07', mark: 'PL', mark_source: 'manual' },
      { employee_code: '404', register_date: '2026-07-08', mark: 'HD', mark_source: 'manual' },
      // auto WO still accepts sandwich/leave overlay
      { employee_code: '505', register_date: '2026-07-12', mark: 'WO', mark_source: 'auto_wo' },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      {
        '101': { 5: 'WO' },
        '202': { 6: 'P(OD)' },
        '303': { 7: 'PL' },
        '404': { 8: 'HD' },
        '505': { 12: 'WO' },
      },
      {
        '101': { 5: 'SL' },
        '202': { 6: 'CL' },
        '303': { 7: 'CL' },
        '404': { 8: 'P/CL' },
        '505': { 12: 'SL' },
      },
      { monthKey: '2026-07', registerRows }
    );
    expect(merged['101'][5]).toBe('WO');
    expect(merged['202'][6]).toBe('P(OD)');
    expect(merged['303'][7]).toBe('PL');
    expect(merged['404'][8]).toBe('HD');
    expect(merged['505'][12]).toBe('SL');
  });

  it('does not change punch-sourced P when leave overlays a non-manual day', () => {
    const punches = [{ empCode: '101', punchDate: '2026-07-10' }];
    const registerRows = [
      {
        employee_code: '101',
        register_date: '2026-07-10',
        mark: 'P',
        mark_source: 'punch',
      },
    ];
    const merged = mergeApprovedLeaveMarksIntoManualMarks(
      { '101': { 10: 'P' } },
      { '101': { 10: 'PL' } },
      { monthKey: '2026-07', punches, registerRows }
    );
    // Existing punch+leave compose rule unchanged (not a manual cell).
    expect(merged['101'][10]).toBe('P/PL');
  });

  it('sandwich sync still refuses manual WO cells', () => {
    expect(
      canLeaveSandwichApplyToExisting({
        mark: 'WO',
        mark_source: 'manual',
      })
    ).toBe(false);
    expect(
      canLeaveSandwichApplyToExisting({
        mark: 'WO',
        mark_source: 'auto_wo',
      })
    ).toBe(true);
  });
});

describe('validatePlClSlConsecutiveMark', () => {
  const emp = '101';
  const rows = [
    { employee_code: emp, register_date: '2026-08-04', mark: 'SL' },
    { employee_code: emp, register_date: '2026-08-05', mark: 'SL' },
    { employee_code: emp, register_date: '2026-08-06', mark: 'WO' },
    { employee_code: emp, register_date: '2026-08-07', mark: 'WO' },
  ];

  it('allows PL or CL after SL bridged through WO', () => {
    for (const mark of ['PL', 'CL', 'P/PL', 'LWP/CL']) {
      const check = validatePlClSlConsecutiveMark(rows, '2026-08-08', mark, { employeeCode: emp });
      expect(check.ok).toBe(true);
    }
  });

  it('allows SL continuation and CO after SL', () => {
    expect(
      validatePlClSlConsecutiveMark(rows, '2026-08-08', 'SL', { employeeCode: emp }).ok
    ).toBe(true);
    expect(
      validatePlClSlConsecutiveMark(rows, '2026-08-08', 'CO', { employeeCode: emp }).ok
    ).toBe(true);
  });

  it('allows any leave type next to CO (PL, CL, SL)', () => {
    const coRows = [
      { employee_code: emp, register_date: '2026-10-28', mark: 'CO' },
    ];
    expect(
      validatePlClSlConsecutiveMark(coRows, '2026-10-29', 'PL', { employeeCode: emp }).ok
    ).toBe(true);
    expect(
      validatePlClSlConsecutiveMark(coRows, '2026-10-29', 'P/PL', { employeeCode: emp }).ok
    ).toBe(true);
    expect(
      validatePlClSlConsecutiveMark(coRows, '2026-10-29', 'CL', { employeeCode: emp }).ok
    ).toBe(true);
    expect(
      validatePlClSlConsecutiveMark(coRows, '2026-10-29', 'SL', { employeeCode: emp }).ok
    ).toBe(true);
    expect(
      validatePlClSlConsecutiveMark(
        [{ employee_code: emp, register_date: '2026-10-28', mark: 'PL' }],
        '2026-10-29',
        'CO',
        { employeeCode: emp }
      ).ok
    ).toBe(true);
  });

  it('bridges NH/PH and NHPH between any leave types', () => {
    const nhRows = [
      { employee_code: emp, register_date: '2026-08-04', mark: 'PL' },
      { employee_code: emp, register_date: '2026-08-05', mark: 'NH/PH' },
    ];
    expect(
      validatePlClSlConsecutiveMark(nhRows, '2026-08-06', 'PL', { employeeCode: emp }).ok
    ).toBe(true);
    expect(
      validatePlClSlConsecutiveMark(
        [{ employee_code: emp, register_date: '2026-08-04', mark: 'CL' }, { employee_code: emp, register_date: '2026-08-05', mark: 'NHPH' }],
        '2026-08-06',
        'SL',
        { employeeCode: emp }
      ).ok
    ).toBe(true);
    expect(
      validatePlClSlConsecutiveMark(
        [
          { employee_code: emp, register_date: '2026-08-04', mark: 'CO' },
          { employee_code: emp, register_date: '2026-08-05', mark: 'WO' },
        ],
        '2026-08-06',
        'PL',
        { employeeCode: emp }
      ).ok
    ).toBe(true);
  });

  it('allows mixed leave types in bulk upserts', () => {
    const failures = validatePlClSlMarksForUpserts(rows, [
      { employee_code: emp, register_date: '2026-08-08', mark: 'PL' },
    ]);
    expect(failures).toHaveLength(0);
  });
});

describe('register employee month visibility (DOL)', () => {
  const march = { fromDate: '2026-03-01', toDate: '2026-03-31' };
  const april = { fromDate: '2026-04-01', toDate: '2026-04-30' };

  it('includes employees with no DOL in any month', () => {
    expect(isEmployeeRelevantForRegisterMonth(null, march.fromDate, march.toDate)).toBe(true);
    expect(isEmployeeRelevantForRegisterMonth('', march.fromDate, march.toDate)).toBe(true);
  });

  it('includes through DOL month and months before leaving', () => {
    expect(isEmployeeRelevantForRegisterMonth('2026-03-15', march.fromDate, march.toDate)).toBe(true);
    expect(isEmployeeRelevantForRegisterMonth('2026-03-31', march.fromDate, march.toDate)).toBe(true);
    expect(isEmployeeRelevantForRegisterMonth('2026-03-15', '2026-02-01', '2026-02-28')).toBe(true);
  });

  it('excludes months after the leaving month', () => {
    expect(isEmployeeRelevantForRegisterMonth('2026-03-15', april.fromDate, april.toDate)).toBe(false);
    expect(isEmployeeRelevantForRegisterMonth('2026-03-31', april.fromDate, april.toDate)).toBe(false);
  });

  it('requires DOL for inactive employee path', () => {
    expect(isInactiveEmployeeRelevantForRegisterMonth('2026-03-15', march.fromDate, march.toDate)).toBe(true);
    expect(isInactiveEmployeeRelevantForRegisterMonth(null, march.fromDate, march.toDate)).toBe(false);
    expect(isInactiveEmployeeRelevantForRegisterMonth('2026-03-15', april.fromDate, april.toDate)).toBe(false);
  });

  it('includes inactive DOL-month employees without register activity', () => {
    const list = buildRegisterEmployeeList(
      [],
      [{ empCode: 'E99', employeeName: 'Left', department: 'Ops', dateOfLeaving: '2026-03-15' }],
      { fromDate: march.fromDate, toDate: march.toDate }
    );
    expect(list).toHaveLength(1);
    expect(list[0].empCode).toBe('E99');
  });

  it('excludes active employees who left before the viewed month', () => {
    const list = buildRegisterEmployeeList(
      [{ empCode: 'E01', employeeName: 'Former', department: 'Ops', dateOfLeaving: '2026-03-15' }],
      [],
      { fromDate: april.fromDate, toDate: april.toDate }
    );
    expect(list).toHaveLength(0);
  });
});

describe('node-safe supabase imports', () => {
  it('can load leave management without a browser window', async () => {
    const { DEFAULT_ANNUAL_ENTITLEMENTS } = await import('../src/lib/leaveManagement.js');
    expect(DEFAULT_ANNUAL_ENTITLEMENTS.PL).toBe(18);
  });
});

describe('createAuthMiddleware', () => {
  it('exports required guards', () => {
    const guards = createAuthMiddleware({
      getSupabaseUrl: () => 'https://example.supabase.co',
      getServiceRoleKey: () => 'svc',
      getAnonKey: () => 'anon',
      HttpError: class extends Error {
        constructor(status, message) {
          super(message);
          this.status = status;
        }
      },
    });
    expect(typeof guards.requireAuth).toBe('function');
    expect(typeof guards.requireAdmin).toBe('function');
    expect(typeof guards.requireBillingAccess).toBe('function');
    expect(typeof guards.requireHrOrAdmin).toBe('function');
  });
});
