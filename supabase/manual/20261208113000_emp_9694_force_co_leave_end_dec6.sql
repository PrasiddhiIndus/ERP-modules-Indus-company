-- ONE-OFF FOLLOW-UP — emp 9694
-- Prior script reverted leave marks for 7–8 and cleared register rows, but Daily
-- Attendance can still paint CO from an approved leave request whose to_date
-- still covers 7–8 (gap-fill / sandwich enumeration).
--
-- This forces the leave request window to end on 2026-12-06 only.
-- Keeps Dec 6 C/O (leave_mark active). Does not touch Dec 6 register WO cell
-- (UI shows CO via leave overlay — writing CO on register would double-deduct).

BEGIN;

-- 1) See current leave requests
SELECT 'admin' AS src, id, employee_code, leave_type_code, from_date, to_date, days,
       status, overall_status, applied_day_marks
FROM indus_one.admin_leave_requests
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND from_date <= DATE '2026-12-08'
  AND to_date   >= DATE '2026-12-06'
  AND upper(btrim(coalesce(leave_type_code, ''))) IN ('CO', 'C/O', 'COMP', 'COMP OFF')
UNION ALL
SELECT 'lms', id, employee_code, leave_type_code, from_date, to_date, days,
       status, overall_status, NULL
FROM indus_one.leave_requests
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND from_date <= DATE '2026-12-08'
  AND to_date   >= DATE '2026-12-06'
  AND upper(btrim(coalesce(leave_type_code, leave_type, ''))) IN ('CO', 'C/O', 'COMP', 'COMP OFF');

-- 2) Shrink approved C/O leave that still covers 7 and/or 8 → end on Dec 6
UPDATE indus_one.admin_leave_requests r
SET
  to_date = DATE '2026-12-06',
  days = CASE
    WHEN coalesce(r.days, 0) > 1 THEN 1
    ELSE greatest(coalesce(r.days, 0), 1)
  END,
  paid_leave_days = CASE
    WHEN coalesce(r.paid_leave_days, 0) > 1 THEN 1
    ELSE r.paid_leave_days
  END,
  applied_day_marks = CASE
    WHEN r.applied_day_marks IS NULL THEN r.applied_day_marks
    ELSE coalesce((
      SELECT jsonb_agg(elem)
      FROM jsonb_array_elements(r.applied_day_marks) elem
      WHERE coalesce(elem->>'date', '') = '2026-12-06'
    ), '[]'::jsonb)
  END,
  remarks = coalesce(nullif(btrim(r.remarks), ''), '')
    || CASE WHEN coalesce(nullif(btrim(r.remarks), ''), '') = '' THEN '' ELSE E'\n' END
    || 'Admin follow-up 2026-12-08: force C/O leave end 2026-12-06; blank 7–8 in Daily Attendance.',
  updated_at = now()
WHERE indus_one.leave_attendance_norm_code(r.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND lower(btrim(coalesce(r.status, ''))) = 'approved'
  AND upper(btrim(coalesce(r.leave_type_code, ''))) IN ('CO', 'C/O', 'COMP', 'COMP OFF')
  AND r.from_date <= DATE '2026-12-06'
  AND r.to_date >= DATE '2026-12-07';

UPDATE indus_one.leave_requests lr
SET
  to_date = DATE '2026-12-06',
  days = CASE
    WHEN coalesce(lr.days, 0) > 1 THEN 1
    ELSE greatest(coalesce(lr.days, 0), 1)
  END,
  updated_at = now()
WHERE indus_one.leave_attendance_norm_code(lr.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND lower(btrim(coalesce(lr.status, ''))) = 'approved'
  AND upper(btrim(coalesce(lr.leave_type_code, lr.leave_type, ''))) IN ('CO', 'C/O', 'COMP', 'COMP OFF')
  AND lr.from_date <= DATE '2026-12-06'
  AND lr.to_date >= DATE '2026-12-07';

-- 3) Hard-ensure leave marks for 7–8 stay reverted
UPDATE indus_one.admin_leave_attendance_marks m
SET reverted = true
WHERE indus_one.leave_attendance_norm_code(m.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND m.register_date IN (DATE '2026-12-07', DATE '2026-12-08')
  AND coalesce(m.reverted, false) = false;

-- 4) Hard-ensure no register rows on 7–8 (restore C/O if a CO row still exists)
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT id, employee_code, register_date, mark
    FROM public.admin_attendance_register
    WHERE indus_one.leave_attendance_norm_code(employee_code)
            = indus_one.leave_attendance_norm_code('9694')
      AND register_date IN (DATE '2026-12-07', DATE '2026-12-08')
  LOOP
    IF upper(btrim(coalesce(r.mark, ''))) IN ('CO', 'C/O')
       OR upper(btrim(coalesce(r.mark, ''))) LIKE '%CO%' THEN
      PERFORM indus_one.comp_off_restore_for_co_unmark(r.employee_code, r.register_date, r.id);
    END IF;
  END LOOP;

  DELETE FROM public.admin_attendance_register
  WHERE indus_one.leave_attendance_norm_code(employee_code)
          = indus_one.leave_attendance_norm_code('9694')
    AND register_date IN (DATE '2026-12-07', DATE '2026-12-08');
END $$;

-- 5) Verify — expect only Dec 6 leave_mark CO active; no 7–8 register; leave to_date = Dec 6
SELECT 'leave_req_admin' AS src, from_date::text, to_date::text, days::text, status
FROM indus_one.admin_leave_requests
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND from_date <= DATE '2026-12-08'
  AND to_date   >= DATE '2026-12-06'
  AND upper(btrim(coalesce(leave_type_code, ''))) IN ('CO', 'C/O', 'COMP', 'COMP OFF')
UNION ALL
SELECT 'leave_req_lms', from_date::text, to_date::text, days::text, status
FROM indus_one.leave_requests
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND from_date <= DATE '2026-12-08'
  AND to_date   >= DATE '2026-12-06'
  AND upper(btrim(coalesce(leave_type_code, leave_type, ''))) IN ('CO', 'C/O', 'COMP', 'COMP OFF')
UNION ALL
SELECT 'register', register_date::text, mark, coalesce(leave_request_id::text, ''), ''
FROM public.admin_attendance_register
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND register_date BETWEEN DATE '2026-12-06' AND DATE '2026-12-08'
UNION ALL
SELECT 'leave_mark', register_date::text, applied_mark,
       CASE WHEN reverted THEN 'reverted' ELSE 'active' END, ''
FROM indus_one.admin_leave_attendance_marks
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND register_date BETWEEN DATE '2026-12-06' AND DATE '2026-12-08'
ORDER BY 1, 2;

COMMIT;
