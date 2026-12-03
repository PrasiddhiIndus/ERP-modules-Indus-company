import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ATTENDANCE_SYNC_SCHEDULE,
  matchAttendanceSyncScheduleSlot,
  parseAttendanceSyncSchedule,
  zonedClockParts,
} from '../server/attendanceEtime.js';

describe('attendance Auto Sync schedule', () => {
  it('defaults to the five Raw Attendance clock times', () => {
    expect(parseAttendanceSyncSchedule('')).toEqual([...DEFAULT_ATTENDANCE_SYNC_SCHEDULE]);
    expect(DEFAULT_ATTENDANCE_SYNC_SCHEDULE).toEqual(['09:00', '11:00', '13:00', '14:00', '19:00']);
  });

  it('parses and sorts unique HH:mm values', () => {
    expect(parseAttendanceSyncSchedule('19:00, 9:00, 09:00, 14:00')).toEqual([
      '09:00',
      '14:00',
      '19:00',
    ]);
  });

  it('matches the current Asia/Kolkata minute to a schedule slot', () => {
    // 2026-12-02 09:00 IST = 2026-12-02 03:30 UTC
    const now = new Date('2026-12-02T03:30:20.000Z');
    const parts = zonedClockParts(now, 'Asia/Kolkata');
    expect(parts.hhmm).toBe('09:00');
    expect(matchAttendanceSyncScheduleSlot(DEFAULT_ATTENDANCE_SYNC_SCHEDULE, 'Asia/Kolkata', now)).toEqual({
      slot: '09:00',
      key: '2026-12-02|09:00',
      parts: expect.objectContaining({ hour: 9, minute: 0 }),
    });
    expect(
      matchAttendanceSyncScheduleSlot(DEFAULT_ATTENDANCE_SYNC_SCHEDULE, 'Asia/Kolkata', new Date('2026-12-02T03:31:00.000Z'))
    ).toBeNull();
  });
});
