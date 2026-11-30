import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  diffEnquiryFields,
  enquiryEditSaveMode,
  hasDateApprovalValues,
  isCompletedDateBeforeTargetDate,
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

  it('requires L1 when Target Date changes, even on progress status', () => {
    const changes = [{ field_key: 'target_date', old_value: '2026-11-20', new_value: '2026-11-25' }];
    expect(isDateApprovalChange(changes)).toBe(true);
    expect(isProgressDirectChange(changes, { current_status: 'Work in Progress', target_date: '2026-11-25' })).toBe(
      false
    );
    expect(
      enquiryEditSaveMode(changes, { current_status: 'Work in Progress', target_date: '2026-11-25' })
    ).toBe('l1');
  });

  it('requires L1 when Completed Date is on or after Target Date', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 13));
    const past = [{ field_key: 'completed_on', old_value: '', new_value: '2026-11-01' }];
    expect(isPastCompletedDateChange(past)).toBe(true);
    // Past completed date with no / later target → still L1
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', new_value: 'Completed' },
          { field_key: 'completed_on', new_value: '2026-11-01' },
        ],
        { current_status: 'Completed', completed_on: '2026-11-01', target_date: '2026-10-20' }
      )
    ).toBe('l1');
    // Same-day Completed Date and Target Date → L1 (not strictly earlier)
    expect(
      enquiryEditSaveMode(
        [
          { field_key: 'current_status', new_value: 'Completed' },
          { field_key: 'completed_on', new_value: '2026-11-13' },
        ],
        { current_status: 'Completed', completed_on: '2026-11-13', target_date: '2026-11-13' }
      )
    ).toBe('l1');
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

  it('keeps L1 when Target Date also changes during Completed', () => {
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
          target_date: '2026-11-25',
        }
      )
    ).toBe('l1');
  });

  it('applies Completed immediately only when status alone changes to Completed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 13));
    expect(
      enquiryEditSaveMode([{ field_key: 'current_status', new_value: 'Completed' }], {
        current_status: 'Completed',
        completed_on: '2026-11-13',
      })
    ).toBe('completed');
  });

  it('treats same-day and missing dates as not earlier than target', () => {
    expect(isCompletedDateBeforeTargetDate('2026-11-13', '2026-11-13')).toBe(false);
    expect(isCompletedDateBeforeTargetDate('2026-11-14', '2026-11-13')).toBe(false);
    expect(isCompletedDateBeforeTargetDate('', '2026-11-13')).toBe(false);
    expect(isCompletedDateBeforeTargetDate('2026-11-10', '')).toBe(false);
    expect(isCompletedDateBeforeTargetDate('2026-11-10', '2026-11-13')).toBe(true);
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
