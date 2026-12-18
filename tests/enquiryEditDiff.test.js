import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  changesTouchDateApprovalKeys,
  diffEnquiryFields,
  enquiryEditSaveMode,
  enquiryPrimaryActionLabel,
  enquiryPrimaryActionSendsForL1,
  regretReasonMissing,
  regretReasonValue,
  hasDateApprovalValues,
  isCompletedDateAfterTargetDate,
  isCompletedDateBeforeTargetDate,
  isCompletedDateOnOrBeforeTargetDate,
  isDateApprovalChange,
  isEarlyCompletedDirectChange,
  isPastCompletedDateChange,
  isProgressDirectChange,
  normalizeEnquiryCompareValue,
  stripDateApprovalKeys,
  applyCompletedDateRule,
  syncCompletedDateForStatus,
} from '../src/pages/projects/enquiry/enquiryEditApi.js';
import { todayIso } from '../src/pages/projects/enquiry/enquiryDeadlines.js';

describe('enquiry edit field diff', () => {
  const fields = [
    { field_key: 'client_name', label: 'Client Name' },
    { field_key: 'current_status', label: 'Current Status' },
    { field_key: 'completed_on', label: 'Completed Date' },
  ];

  it('normalizes blank values', () => {
    expect(normalizeEnquiryCompareValue(null)).toBe('');
    expect(normalizeEnquiryCompareValue('  x  ')).toBe('x');
  });

  it('lists only changed fields with labels', () => {
    const before = { client_name: 'A', current_status: 'Not Started', completed_on: '' };
    const after = { client_name: 'A', current_status: 'Completed', completed_on: '2026-10-23' };
    expect(diffEnquiryFields(before, after, fields)).toEqual([
      {
        field_key: 'current_status',
        label: 'Current Status',
        old_value: 'Not Started',
        new_value: 'Completed',
      },
      {
        field_key: 'completed_on',
        label: 'Completed Date',
        old_value: null,
        new_value: '2026-10-23',
      },
    ]);
  });

  it('skips meta keys', () => {
    expect(
      diffEnquiryFields(
        { id: '1', serial_number: 9, client_name: 'A' },
        { id: '1', serial_number: 9, client_name: 'B' },
        fields
      )
    ).toEqual([
      { field_key: 'client_name', label: 'Client Name', old_value: 'A', new_value: 'B' },
    ]);
  });
});

describe('enquiry edit save mode — date L1', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not require L1 for Not Started / Work in Progress without date changes', () => {
    expect(
      isProgressDirectChange(
        [{ field_key: 'current_status', new_value: 'Work in Progress' }],
        { current_status: 'Work in Progress' }
      )
    ).toBe(true);
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'current_status', new_value: 'Not Started' }, { field_key: 'remarks', new_value: 'ok' }],
        { current_status: 'Not Started', remarks: 'ok' }
      )
    ).toBe('progress');
  });

  it('requires L1 for Target Date-only edits (matches Add Enquiry override behaviour)', () => {
    const beyond = [{ field_key: 'target_date', old_value: '2026-11-24', new_value: '2026-11-25' }];
    const beyondData = {
      current_status: 'Work in Progress',
      assigned_on_date: '2026-11-16',
      target_date: '2026-11-25',
    };
    expect(isDateApprovalChange(beyond, beyondData)).toBe(true);
    expect(changesTouchDateApprovalKeys(beyond)).toBe(true);
    expect(isProgressDirectChange(beyond, beyondData)).toBe(false);
    expect(enquiryEditSaveMode(beyond, beyondData)).toBe('l1');
    expect(enquiryPrimaryActionSendsForL1(enquiryEditSaveMode(beyond, beyondData))).toBe(true);

    const within = [{ field_key: 'target_date', old_value: '2026-11-24', new_value: '2026-11-20' }];
    const withinData = {
      current_status: 'Work in Progress',
      assigned_on_date: '2026-11-16',
      target_date: '2026-11-20',
    };
    expect(enquiryEditSaveMode(within, withinData)).toBe('l1');
  });

  it('requires L1 for on-time Completed Date changes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 13));

    const onTime = [
      { field_key: 'current_status', new_value: 'Completed' },
      { field_key: 'completed_on', new_value: '2026-11-13' },
    ];
    const onTimeData = {
      current_status: 'Completed',
      completed_on: '2026-11-13',
      target_date: '2026-11-13',
    };
    expect(isCompletedDateOnOrBeforeTargetDate('2026-11-13', '2026-11-13')).toBe(true);
    expect(isEarlyCompletedDirectChange(onTime, onTimeData)).toBe(false);
    expect(enquiryEditSaveMode(onTime, onTimeData)).toBe('completed');
    expect(enquiryPrimaryActionLabel(enquiryEditSaveMode(onTime, onTimeData))).toBe('Submit');
  });

  it('requires L1 for late Completed Date changes', () => {
    const late = [
      { field_key: 'current_status', new_value: 'Completed' },
      { field_key: 'completed_on', new_value: '2026-11-01' },
    ];
    const lateData = {
      current_status: 'Completed',
      completed_on: '2026-11-01',
      target_date: '2026-10-20',
    };
    expect(isCompletedDateAfterTargetDate('2026-11-01', '2026-10-20')).toBe(true);
    expect(enquiryEditSaveMode(late, lateData)).toBe('completed');
    expect(enquiryPrimaryActionSendsForL1(enquiryEditSaveMode(late, lateData))).toBe(false);
  });

  it('requires L1 when Completed Date is set on WIP (even if on/before Target)', () => {
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'completed_on', new_value: '2026-11-10' }],
        {
          current_status: 'Work in Progress',
          completed_on: '2026-11-10',
          target_date: '2026-11-20',
        }
      )
    ).toBe('l1');
  });

  it('requires L1 when Completed Date is earlier than Target Date', () => {
    const changes = [
      { field_key: 'current_status', new_value: 'Completed' },
      { field_key: 'completed_on', new_value: '2026-11-10' },
    ];
    const data = {
      current_status: 'Completed',
      completed_on: '2026-11-10',
      target_date: '2026-11-20',
    };
    expect(isCompletedDateBeforeTargetDate(data.completed_on, data.target_date)).toBe(true);
    expect(isEarlyCompletedDirectChange(changes, data)).toBe(false);
    expect(enquiryEditSaveMode(changes, data)).toBe('completed');
  });

  it('requires L1 when Target Date and Completed Date change together', () => {
    const onTimeBoth = [
      { field_key: 'current_status', new_value: 'Completed' },
      { field_key: 'completed_on', new_value: '2026-11-10' },
      { field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-25' },
    ];
    expect(
      enquiryEditSaveMode(onTimeBoth, {
        current_status: 'Completed',
        completed_on: '2026-11-10',
        assigned_on_date: '2026-11-16',
        target_date: '2026-11-25',
      })
    ).toBe('l1');

    const lateBoth = [
      { field_key: 'current_status', new_value: 'Completed' },
      { field_key: 'completed_on', new_value: '2026-11-26' },
      { field_key: 'target_date', old_value: '2026-11-24', new_value: '2026-11-25' },
    ];
    expect(
      enquiryEditSaveMode(lateBoth, {
        current_status: 'Completed',
        completed_on: '2026-11-26',
        assigned_on_date: '2026-11-16',
        target_date: '2026-11-25',
      })
    ).toBe('l1');
  });

  it('sets Completed Date to today when status becomes Completed, and clears it on reopen', () => {
    expect(
      syncCompletedDateForStatus({
        status: 'Completed',
        previousStatus: 'Work in Progress',
        previousCompletedOn: '',
        today: '2026-12-18',
      })
    ).toBe('2026-12-18');
    expect(
      syncCompletedDateForStatus({
        status: 'Work in Progress',
        previousStatus: 'Completed',
        previousCompletedOn: '2026-12-10',
        today: '2026-12-18',
      })
    ).toBe('');
    expect(
      applyCompletedDateRule(
        { current_status: 'Work in Progress', completed_on: '2026-12-10' },
        { current_status: 'Completed', completed_on: '2026-12-10' }
      ).completed_on
    ).toBe(null);
    expect(
      syncCompletedDateForStatus({
        status: 'Completed',
        previousStatus: 'Completed',
        previousCompletedOn: '2026-12-10',
        today: '2026-12-18',
      })
    ).toBe('2026-12-10');
    expect(
      applyCompletedDateRule(
        { current_status: 'Completed', completed_on: '2026-01-01' },
        { current_status: 'Work in Progress', completed_on: null }
      ).completed_on
    ).toBe(todayIso());
  });

  it('sends a status change on a completed enquiry through L1 and clears Completed Date', () => {
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', old_value: 'Completed', new_value: 'Work in Progress' },
          { field_key: 'completed_on', old_value: '2026-12-10', new_value: null },
        ],
        { current_status: 'Work in Progress', completed_on: null },
        { previouslyCompleted: true }
      )
    ).toBe('l1');
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'current_status', old_value: 'Completed', new_value: 'Not Started' }],
        { current_status: 'Not Started', completed_on: null },
        { previouslyCompleted: true, reopened: true }
      )
    ).toBe('l1');
    expect(enquiryPrimaryActionLabel('l1')).toBe('Send for L1 Approval');
    expect(
      applyCompletedDateRule(
        { current_status: 'Work in Progress', completed_on: '2026-12-10' },
        { current_status: 'Completed', completed_on: '2026-12-10' },
        { reopened: true }
      ).completed_on
    ).toBe(null);
    expect(
      applyCompletedDateRule(
        { current_status: 'Completed', completed_on: '' },
        { current_status: 'Completed', completed_on: '2026-12-10' },
        { reopened: true }
      ).completed_on
    ).toBe(todayIso());
  });

  it('sends a reopened enquiry back through L1 when it is marked Completed again', () => {
    const changes = [
      { field_key: 'current_status', old_value: 'Work in Progress', new_value: 'Completed' },
      { field_key: 'completed_on', old_value: null, new_value: '2026-12-18' },
    ];
    expect(
      enquiryEditSaveMode(
        changes,
        {
          current_status: 'Completed',
          completed_on: '2026-12-18',
          target_date: '2026-12-20',
        },
        { previouslyCompleted: true }
      )
    ).toBe('l1');
    expect(enquiryPrimaryActionSendsForL1('l1')).toBe(true);
    expect(
      enquiryEditSaveMode(changes, {
        current_status: 'Completed',
        completed_on: '2026-12-18',
        target_date: '2026-12-20',
      })
    ).toBe('completed');
  });

  it('allows Completed status-only when dates are unchanged (direct notify path)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 13));
    expect(
      enquiryEditSaveMode([{ field_key: 'current_status', new_value: 'Completed' }], {
        current_status: 'Completed',
        completed_on: '2026-11-13',
        target_date: '2026-11-20',
      })
    ).toBe('completed');
  });

  it('still sends Regret for L1', () => {
    expect(
      enquiryEditSaveMode([{ field_key: 'current_status', new_value: 'Regret' }], {
        current_status: 'Regret',
      })
    ).toBe('regret');
  });

  it('requires a Reason when Current Status is Regret', () => {
    expect(regretReasonMissing({ current_status: 'Regret', regret_reason: '' })).toBe(true);
    expect(regretReasonMissing({ current_status: 'Regret', regret_reason: '  Client withdrew  ' })).toBe(false);
    expect(regretReasonMissing({ current_status: 'Work in Progress', regret_reason: '' })).toBe(false);
    expect(regretReasonValue({ regret_reason: '  Too expensive  ' })).toBe('Too expensive');
    expect(enquiryPrimaryActionLabel('regret')).toBe('Send Regret for L1 Approval');
  });

  it('sends Order Lost for L1 even when Completed Date would look on-time', () => {
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', new_value: 'Order Lost' },
          { field_key: 'completed_on', new_value: '2026-11-10' },
        ],
        {
          current_status: 'Order Lost',
          completed_on: '2026-11-10',
          target_date: '2026-11-20',
        }
      )
    ).toBe('l1');
    expect(
      enquiryPrimaryActionSendsForL1(
        enquiryEditSaveMode([{ field_key: 'current_status', new_value: 'Order Lost' }], {
          current_status: 'Order Lost',
          target_date: '2026-11-20',
        })
      )
    ).toBe(true);
  });

  it('requires L1 for Target-only edits even when a prior completed_on exists on WIP', () => {
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-25' }],
        {
          current_status: 'Work in Progress',
          completed_on: '2026-11-10',
          target_date: '2026-11-25',
        }
      )
    ).toBe('l1');
  });

  it('allows remarks-only on Completed without date changes (direct)', () => {
    expect(
      enquiryEditSaveMode([{ field_key: 'remarks', new_value: 'note' }], {
        current_status: 'Completed',
        completed_on: '2026-11-26',
        target_date: '2026-11-20',
        remarks: 'note',
      })
    ).toBe('completed');
  });

  it('compares earlier, equal, and later Completed vs Target', () => {
    expect(isCompletedDateBeforeTargetDate('2026-11-10', '2026-11-13')).toBe(true);
    expect(isCompletedDateOnOrBeforeTargetDate('2026-11-13', '2026-11-13')).toBe(true);
    expect(isCompletedDateAfterTargetDate('2026-11-14', '2026-11-13')).toBe(true);

    expect(isCompletedDateBeforeTargetDate('2026-11-13', '2026-11-13')).toBe(false);
    expect(isCompletedDateAfterTargetDate('2026-11-13', '2026-11-13')).toBe(false);
    expect(isCompletedDateBeforeTargetDate('', '2026-11-13')).toBe(false);
    expect(isCompletedDateAfterTargetDate('2026-11-10', '')).toBe(false);
  });

  it('legacy past-completed helper still detects past values', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 13));
    expect(isPastCompletedDateChange([{ field_key: 'completed_on', new_value: '2026-11-01' }])).toBe(true);
  });

  it('primary button label matches date L1 save mode', () => {
    expect(enquiryPrimaryActionLabel('completed')).toBe('Submit');
    expect(enquiryPrimaryActionLabel('progress')).toBe('Submit');
    expect(enquiryPrimaryActionLabel('direct')).toBe('Submit');
    expect(enquiryPrimaryActionLabel('l1')).toBe('Send for L1 Approval');
    expect(enquiryPrimaryActionLabel('regret')).toBe('Send Regret for L1 Approval');
    expect(enquiryPrimaryActionLabel('l1', { saving: true })).toBe('Sending…');
    expect(enquiryPrimaryActionLabel('completed', { saving: true })).toBe('Submitting…');
    expect(enquiryPrimaryActionSendsForL1('l1')).toBe(true);
    expect(enquiryPrimaryActionSendsForL1('completed')).toBe(false);
  });
});

describe('manager / approver bypass', () => {
  it('does not send for L1 when the actor can approve (managers update directly)', () => {
    const targetOnly = enquiryEditSaveMode(
      [{ field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-25' }],
      {
        current_status: 'Work in Progress',
        target_date: '2026-11-25',
      }
    );
    expect(targetOnly).toBe('l1');
    expect(enquiryPrimaryActionSendsForL1(targetOnly, true)).toBe(false);
    expect(enquiryPrimaryActionLabel(targetOnly, { canApprove: true })).toBe('Submit');

    const completedOnTime = enquiryEditSaveMode(
      [{ field_key: 'completed_on', new_value: '2026-11-10' }],
      {
        current_status: 'Completed',
        completed_on: '2026-11-10',
        target_date: '2026-11-20',
      }
    );
    expect(completedOnTime).toBe('l1');
    expect(enquiryPrimaryActionSendsForL1(completedOnTime, true)).toBe(false);
  });
});

describe('approval / rejection routing contract', () => {
  it('routes date edits to the L1 request path (pending until approve; reject keeps live dates)', () => {
    const targetMode = enquiryEditSaveMode(
      [{ field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-28' }],
      { current_status: 'Work in Progress', target_date: '2026-11-28' }
    );
    const completedMode = enquiryEditSaveMode(
      [{ field_key: 'completed_on', old_value: null, new_value: '2026-11-10' }],
      {
        current_status: 'Work in Progress',
        completed_on: '2026-11-10',
        target_date: '2026-11-20',
      }
    );
    const bothMode = enquiryEditSaveMode(
      [
        { field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-22' },
        { field_key: 'completed_on', old_value: null, new_value: '2026-11-21' },
      ],
      {
        current_status: 'Completed',
        target_date: '2026-11-22',
        completed_on: '2026-11-21',
      }
    );

    for (const mode of [targetMode, completedMode, bothMode]) {
      expect(mode).toBe('l1');
      // Non-manager primary action must call request_enquiry_edit (not apply_*).
      expect(enquiryPrimaryActionSendsForL1(mode, false)).toBe(true);
      // Live row is unchanged until decide_enquiry_edit(approve); reject discards proposed_data.
      expect(enquiryPrimaryActionSendsForL1(mode, false)).not.toBe(
        mode === 'progress' || mode === 'completed'
      );
    }
  });

  it('keeps Regret / Order Lost on the L1 request path alongside date rules', () => {
    expect(
      enquiryPrimaryActionSendsForL1(
        enquiryEditSaveMode([{ field_key: 'current_status', new_value: 'Regret' }], {
          current_status: 'Regret',
        })
      )
    ).toBe(true);
    expect(
      enquiryPrimaryActionSendsForL1(
        enquiryEditSaveMode([{ field_key: 'current_status', new_value: 'Order Lost' }], {
          current_status: 'Order Lost',
        })
      )
    ).toBe(true);
  });
});

describe('create-time date approval helpers', () => {
  it('detects Target Date or Completed Date on proposed create payload', () => {
    expect(hasDateApprovalValues({ client_name: 'A' })).toBe(false);
    expect(hasDateApprovalValues({ target_date: '2026-11-25' })).toBe(true);
    expect(hasDateApprovalValues({ completed_on: '2026-11-20' })).toBe(true);
    expect(hasDateApprovalValues({ target_date: '  ', completed_on: null })).toBe(false);
  });

  it('strips Target Date and Completed Date while keeping other fields', () => {
    expect(
      stripDateApprovalKeys({
        client_name: 'A',
        target_date: '2026-11-25',
        completed_on: '2026-11-20',
      })
    ).toEqual({
      client_name: 'A',
      target_date: null,
      completed_on: null,
    });
  });
});

describe('create-time Target Date override L1', () => {
  it('treats manual Target override as create L1 and edit Target-only as L1 too', async () => {
    const { isManualTargetDateOverride, calculatedTargetDate } = await import(
      '../src/pages/projects/enquiry/enquiryDeadlines.js'
    );
    const assigned = '2026-10-12';
    const auto = calculatedTargetDate(assigned);
    expect(auto).toBe('2026-10-20');
    expect(isManualTargetDateOverride({ assigned_on_date: assigned, target_date: auto })).toBe(false);
    expect(isManualTargetDateOverride({ assigned_on_date: assigned, target_date: '2026-10-25' })).toBe(true);
    // Edit-time Target-only now also requires L1 (aligned with Add).
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'target_date', old_value: auto, new_value: '2026-10-25' }],
        {
          current_status: 'Work in Progress',
          assigned_on_date: assigned,
          target_date: '2026-10-25',
        }
      )
    ).toBe('l1');
  });
});
