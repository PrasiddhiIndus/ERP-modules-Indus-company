-- ONE-OFF / MANUAL ONLY — emp 9694
-- Withdraw C/O for 2026-12-07 and 2026-12-08 only.
-- Keep C/O on 2026-12-06 untouched.
--
-- Why a simple DELETE on the register is not enough:
-- Daily Attendance also paints C/O from indus_one.admin_leave_attendance_marks
-- (and applied_day_marks on the leave request). Those must be reverted / trimmed
-- for 7th–8th or the UI keeps showing CO.
--
-- Does NOT change the Indus One 3-day withdraw rule for anyone else.
-- Run in Supabase SQL editor (service role). Review NOTICE output, then COMMIT.

BEGIN;

DO $$
DECLARE
  v_emp text := '9694';
  v_d6 date := DATE '2026-12-06';
  v_d7 date := DATE '2026-12-07';
  v_d8 date := DATE '2026-12-08';
  v_row record;
  v_leave_ids uuid[] := ARRAY[]::uuid[];
  v_n int;
  v_days_removed numeric := 0;
BEGIN
  -- -------------------------------------------------------------------------
  -- 0) Sanity: Dec 6 must still exist as CO (or we warn; we never touch it)
  -- -------------------------------------------------------------------------
  SELECT count(*)::int INTO v_n
  FROM public.admin_attendance_register r
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(v_emp)
    AND r.register_date = v_d6
    AND (
      upper(btrim(coalesce(r.mark, ''))) IN ('CO', 'C/O')
      OR upper(btrim(coalesce(r.mark, ''))) LIKE '%CO%'
    );

  RAISE NOTICE 'Dec 6 CO register rows (kept): %', v_n;

  -- -------------------------------------------------------------------------
  -- 1) Collect leave request ids linked to 7th / 8th (register or leave marks)
  -- -------------------------------------------------------------------------
  SELECT coalesce(array_agg(DISTINCT x.leave_request_id), ARRAY[]::uuid[])
  INTO v_leave_ids
  FROM (
    SELECT r.leave_request_id
    FROM public.admin_attendance_register r
    WHERE indus_one.leave_attendance_norm_code(r.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND r.register_date IN (v_d7, v_d8)
      AND r.leave_request_id IS NOT NULL
    UNION
    SELECT m.leave_request_id
    FROM indus_one.admin_leave_attendance_marks m
    WHERE indus_one.leave_attendance_norm_code(m.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND m.register_date IN (v_d7, v_d8)
      AND m.leave_request_id IS NOT NULL
  ) x;

  RAISE NOTICE 'Linked leave_request_id(s) for 7–8: %', v_leave_ids;

  -- How many of 7/8 are currently active on leave marks or register (for days adjust)
  SELECT count(*)::numeric INTO v_days_removed
  FROM (
    SELECT m.register_date
    FROM indus_one.admin_leave_attendance_marks m
    WHERE indus_one.leave_attendance_norm_code(m.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND m.register_date IN (v_d7, v_d8)
      AND coalesce(m.reverted, false) = false
    UNION
    SELECT r.register_date
    FROM public.admin_attendance_register r
    WHERE indus_one.leave_attendance_norm_code(r.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND r.register_date IN (v_d7, v_d8)
      AND (
        upper(btrim(coalesce(r.mark, ''))) IN ('CO', 'C/O')
        OR upper(btrim(coalesce(r.mark, ''))) LIKE '%CO%'
        OR r.leave_request_id IS NOT NULL
      )
  ) days_src;

  IF v_days_removed IS NULL OR v_days_removed < 1 THEN
    v_days_removed := 2;
  END IF;
  RAISE NOTICE 'Days to remove from leave request: %', v_days_removed;

  -- -------------------------------------------------------------------------
  -- 2) Explicit C/O ledger restore for 7th & 8th (idempotent), then blank register
  -- -------------------------------------------------------------------------
  FOR v_row IN
    SELECT r.id, r.employee_code, r.register_date, r.mark
    FROM public.admin_attendance_register r
    WHERE indus_one.leave_attendance_norm_code(r.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND r.register_date IN (v_d7, v_d8)
  LOOP
    IF upper(btrim(coalesce(v_row.mark, ''))) IN ('CO', 'C/O')
       OR upper(btrim(coalesce(v_row.mark, ''))) LIKE '%CO%' THEN
      PERFORM indus_one.comp_off_restore_for_co_unmark(
        v_row.employee_code,
        v_row.register_date,
        v_row.id
      );
      RAISE NOTICE 'Restored C/O ledger for % (register %)', v_row.register_date, v_row.id;
    END IF;
  END LOOP;

  -- Also restore when register already gone but a deduct row remains
  FOR v_row IN
    SELECT d.employee_code, d.consumption_date, d.register_id
    FROM indus_one.comp_off_deductions d
    WHERE indus_one.leave_attendance_norm_code(d.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND d.consumption_date IN (v_d7, v_d8)
      AND d.entry_type = 'deduct'
      AND NOT EXISTS (
        SELECT 1
        FROM indus_one.comp_off_deductions r
        WHERE r.idempotency_key = regexp_replace(d.idempotency_key, ':deduct$', ':restore')
          AND r.entry_type = 'restore'
      )
  LOOP
    PERFORM indus_one.comp_off_restore_for_co_unmark(
      v_row.employee_code,
      v_row.consumption_date,
      v_row.register_id
    );
    RAISE NOTICE 'Restored orphan C/O deduct for %', v_row.consumption_date;
  END LOOP;

  DELETE FROM public.admin_attendance_register r
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(v_emp)
    AND r.register_date IN (v_d7, v_d8);

  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE 'Deleted register rows for 7–8: %', v_n;

  -- -------------------------------------------------------------------------
  -- 3) Revert leave overlay marks for 7th & 8th only (keeps Dec 6)
  -- -------------------------------------------------------------------------
  UPDATE indus_one.admin_leave_attendance_marks m
  SET reverted = true
  WHERE indus_one.leave_attendance_norm_code(m.employee_code)
          = indus_one.leave_attendance_norm_code(v_emp)
    AND m.register_date IN (v_d7, v_d8)
    AND coalesce(m.reverted, false) = false;

  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE 'Reverted leave attendance marks for 7–8: %', v_n;

  -- -------------------------------------------------------------------------
  -- 4) Trim applied_day_marks + reduce days on linked leave requests (7–8 only)
  -- -------------------------------------------------------------------------
  IF cardinality(v_leave_ids) > 0 THEN
    UPDATE indus_one.admin_leave_requests r
    SET
      days = greatest(coalesce(r.days, 0) - v_days_removed, 0),
      paid_leave_days = greatest(coalesce(r.paid_leave_days, 0) - v_days_removed, 0),
      applied_day_marks = CASE
        WHEN r.applied_day_marks IS NULL THEN r.applied_day_marks
        ELSE coalesce((
          SELECT jsonb_agg(elem)
          FROM jsonb_array_elements(r.applied_day_marks) elem
          WHERE coalesce(elem->>'date', '') NOT IN (v_d7::text, v_d8::text)
        ), '[]'::jsonb)
      END,
      -- If leave spanned Dec 6–8, shrink end to Dec 6 so Dec 6 C/O stays valid.
      to_date = CASE
        WHEN r.from_date <= v_d6 AND r.to_date >= v_d7 THEN v_d6
        ELSE r.to_date
      END,
      remarks = coalesce(nullif(btrim(r.remarks), ''), '')
        || CASE WHEN coalesce(nullif(btrim(r.remarks), ''), '') = '' THEN '' ELSE E'\n' END
        || 'Admin one-off 2026-12-08: withdraw C/O for 2026-12-07 and 2026-12-08 only; keep 2026-12-06.',
      updated_at = now()
    WHERE r.id = ANY (v_leave_ids)
      AND indus_one.leave_attendance_norm_code(r.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp);

    GET DIAGNOSTICS v_n = ROW_COUNT;
    RAISE NOTICE 'Updated admin_leave_requests: %', v_n;

    UPDATE indus_one.leave_requests lr
    SET
      days = greatest(coalesce(lr.days, 0) - v_days_removed, 0),
      to_date = CASE
        WHEN lr.from_date <= v_d6 AND lr.to_date >= v_d7 THEN v_d6
        ELSE lr.to_date
      END,
      updated_at = now()
    WHERE lr.id = ANY (v_leave_ids)
      AND indus_one.leave_attendance_norm_code(lr.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp);

    GET DIAGNOSTICS v_n = ROW_COUNT;
    RAISE NOTICE 'Updated leave_requests: %', v_n;
  ELSE
    RAISE NOTICE 'No leave_request_id linked — register/leave-mark cleanup only.';
  END IF;

  -- -------------------------------------------------------------------------
  -- 5) Verify
  -- -------------------------------------------------------------------------
  RAISE NOTICE '--- verify register ---';
  FOR v_row IN
    SELECT r.register_date, r.mark, r.mark_source
    FROM public.admin_attendance_register r
    WHERE indus_one.leave_attendance_norm_code(r.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND r.register_date IN (v_d6, v_d7, v_d8)
    ORDER BY r.register_date
  LOOP
    RAISE NOTICE 'register % → % (%)', v_row.register_date, v_row.mark, v_row.mark_source;
  END LOOP;

  RAISE NOTICE '--- verify leave marks (active only) ---';
  FOR v_row IN
    SELECT m.register_date, m.applied_mark, m.reverted
    FROM indus_one.admin_leave_attendance_marks m
    WHERE indus_one.leave_attendance_norm_code(m.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND m.register_date IN (v_d6, v_d7, v_d8)
      AND coalesce(m.reverted, false) = false
    ORDER BY m.register_date
  LOOP
    RAISE NOTICE 'leave-mark % → %', v_row.register_date, v_row.applied_mark;
  END LOOP;

  RAISE NOTICE 'C/O available balance: %',
    indus_one.get_comp_off_available_balance(v_emp, NULL);
END;
$$;

-- Final grid check (should show Dec 6 only)
SELECT 'register' AS src, r.register_date, r.mark, r.leave_request_id::text AS ref
FROM public.admin_attendance_register r
WHERE indus_one.leave_attendance_norm_code(r.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND r.register_date BETWEEN DATE '2026-12-06' AND DATE '2026-12-08'
UNION ALL
SELECT 'leave_mark', m.register_date, m.applied_mark,
       CASE WHEN m.reverted THEN 'reverted' ELSE 'active' END
FROM indus_one.admin_leave_attendance_marks m
WHERE indus_one.leave_attendance_norm_code(m.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND m.register_date BETWEEN DATE '2026-12-06' AND DATE '2026-12-08'
ORDER BY 2, 1;

-- Expect: Dec 6 CO present; Dec 7–8 absent or leave_mark=reverted; no active CO on 7–8.

COMMIT;
-- If anything looks wrong in the result grid above, run ROLLBACK instead
-- (re-run from BEGIN with COMMIT commented out while testing).
