import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  diffEnquiryFields,
  enquiryEditSaveMode,
  enquiryPrimaryActionLabel,
  enquiryPrimaryActionSendsForL1,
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
} from '../src/pages/projects/enquiry/enquiryEditApi.js';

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

describe('enquiry edit save mode', () => {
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

  it('saves any Target Date change without L1 on progress status', () => {
    const beyond = [{ field_key: 'target_date', old_value: '2026-11-24', new_value: '2026-11-25' }];
    const beyondData = {
      current_status: 'Work in Progress',
      assigned_on_date: '2026-11-16',
      target_date: '2026-11-25',
    };
    expect(isDateApprovalChange(beyond, beyondData)).toBe(false);
    expect(isProgressDirectChange(beyond, beyondData)).toBe(true);
    expect(enquiryEditSaveMode(beyond, beyondData)).toBe('progress');

    const within = [{ field_key: 'target_date', old_value: '2026-11-24', new_value: '2026-11-20' }];
    const withinData = {
      current_status: 'Work in Progress',
      assigned_on_date: '2026-11-16',
      target_date: '2026-11-20',
    };
    expect(enquiryEditSaveMode(within, withinData)).toBe('progress');
  });

  it('requires L1 only when Completed Date is after Target Date', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 13));

    // Later than target → L1
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', new_value: 'Completed' },
          { field_key: 'completed_on', new_value: '2026-11-01' },
        ],
        { current_status: 'Completed', completed_on: '2026-11-01', target_date: '2026-10-20' }
      )
    ).toBe('l1');
    expect(
      isCompletedDateAfterTargetDate('2026-11-01', '2026-10-20')
    ).toBe(true);
    expect(
      enquiryPrimaryActionLabel(
        enquiryEditSaveMode(
          [
            { field_key: 'current_status', new_value: 'Completed' },
            { field_key: 'completed_on', new_value: '2026-11-01' },
          ],
          { current_status: 'Completed', completed_on: '2026-11-01', target_date: '2026-10-20' }
        )
      )
    ).toBe('Send for L1 Approval');

    // Same-day Completed Date and Target Date → Submit (no L1)
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', new_value: 'Completed' },
          { field_key: 'completed_on', new_value: '2026-11-13' },
        ],
        { current_status: 'Completed', completed_on: '2026-11-13', target_date: '2026-11-13' }
      )
    ).toBe('completed');
    expect(isCompletedDateOnOrBeforeTargetDate('2026-11-13', '2026-11-13')).toBe(true);
    expect(
      enquiryPrimaryActionLabel(
        enquiryEditSaveMode(
          [
            { field_key: 'current_status', new_value: 'Completed' },
            { field_key: 'completed_on', new_value: '2026-11-13' },
          ],
          { current_status: 'Completed', completed_on: '2026-11-13', target_date: '2026-11-13' }
        )
      )
    ).toBe('Submit');
  });

  it('submits when Completed Date is set on/before Target even if status is still WIP', () => {
    // Conflicting old path: progress blocked completed_on → fallthrough L1.
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'completed_on', new_value: '2026-11-10' }],
        {
          current_status: 'Work in Progress',
          completed_on: '2026-11-10',
          target_date: '2026-11-20',
        }
      )
    ).toBe('completed');
    expect(
      enquiryPrimaryActionLabel(
        enquiryEditSaveMode(
          [{ field_key: 'completed_on', new_value: '2026-11-10' }],
          {
            current_status: 'Work in Progress',
            completed_on: '2026-11-10',
            target_date: '2026-11-20',
          }
        )
      )
    ).toBe('Submit');
  });

  it('applies Completed immediately when Completed Date is earlier than Target Date', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 13));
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
    expect(isEarlyCompletedDirectChange(changes, data)).toBe(true);
    expect(enquiryEditSaveMode(changes, data)).toBe('completed');
  });

  it('allows Completed with Target Date change when Completed Date is still on or before Target', () => {
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', new_value: 'Completed' },
          { field_key: 'completed_on', new_value: '2026-11-10' },
          { field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-25' },
        ],
        {
          current_status: 'Completed',
          completed_on: '2026-11-10',
          assigned_on_date: '2026-11-16',
          target_date: '2026-11-25',
        }
      )
    ).toBe('completed');
  });

  it('keeps L1 when Completed Date is after the final Target Date', () => {
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', new_value: 'Completed' },
          { field_key: 'completed_on', new_value: '2026-11-26' },
          { field_key: 'target_date', old_value: '2026-11-24', new_value: '2026-11-25' },
        ],
        {
          current_status: 'Completed',
          completed_on: '2026-11-26',
          assigned_on_date: '2026-11-16',
          target_date: '2026-11-25',
        }
      )
    ).toBe('l1');
  });

  it('applies Completed immediately when status alone changes to Completed with on-time date', () => {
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

  it('sends Order Lost for L1 even when Completed Date would look on-time', () => {
    // Regression: auto-filled completed_on used to route Order Lost into `completed`.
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

  it('does not promote WIP to Completed on Target-only edits when a prior completed_on exists', () => {
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-25' }],
        {
          current_status: 'Work in Progress',
          completed_on: '2026-11-10',
          target_date: '2026-11-25',
        }
      )
    ).toBe('progress');
  });

  it('sends L1 for remarks on an already-late Completed row (DB blocks direct apply)', () => {
    expect(
      enquiryEditSaveMode([{ field_key: 'remarks', new_value: 'note' }], {
        current_status: 'Completed',
        completed_on: '2026-11-26',
        target_date: '2026-11-20',
        remarks: 'note',
      })
    ).toBe('l1');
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

  it('primary button label matches Completed Date vs Target Date save mode', () => {
    expect(enquiryPrimaryActionLabel('completed')).toBe('Submit');
    expect(enquiryPrimaryActionLabel('progress')).toBe('Submit');
    expect(enquiryPrimaryActionLabel('direct')).toBe('Submit');
    expect(enquiryPrimaryActionLabel('l1')).toBe('Send for L1 Approval');
    expect(enquiryPrimaryActionLabel('regret')).toBe('Send Regret for L1 Approval');
    expect(enquiryPrimaryActionLabel('l1', { saving: true })).toBe('Sending…');
    expect(enquiryPrimaryActionLabel('completed', { saving: true })).toBe('Submitting…');
    expect(enquiryPrimaryActionSendsForL1('l1')).toBe(true);
    expect(enquiryPrimaryActionSendsForL1('completed')).toBe(false);
    expect(enquiryPrimaryActionSendsForL1('l1', true)).toBe(false);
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
  it('treats only a changed auto Target Date as create L1 (auto value stays direct)', async () => {
    const { isManualTargetDateOverride, calculatedTargetDate } = await import(
      '../src/pages/projects/enquiry/enquiryDeadlines.js'
    );
    const assigned = '2026-10-12';
    const auto = calculatedTargetDate(assigned);
    expect(auto).toBe('2026-10-20');
    expect(isManualTargetDateOverride({ assigned_on_date: assigned, target_date: auto })).toBe(false);
    expect(isManualTargetDateOverride({ assigned_on_date: assigned, target_date: '2026-10-25' })).toBe(true);
    // Edit-time Target-only still uses progress (unchanged by create override rule).
    expect(
      enquiryEditSaveMode(
        [{ field_key: 'target_date', old_value: auto, new_value: '2026-10-25' }],
        {
          current_status: 'Work in Progress',
          assigned_on_date: assigned,
          target_date: '2026-10-25',
        }
      )
    ).toBe('progress');
  });
});
