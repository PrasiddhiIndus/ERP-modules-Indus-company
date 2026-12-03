-- =============================================================================
-- Half-day leave withdrawal + P(OD) / half-tour: recompose register (ERP sync)
--
-- Bug: admin_leave_blank_register_row only recomposed when
-- attendance_date_has_active_wfh_portion(...) was true. That helper includes
-- half-tour ledger rows, but when the register still holds P(OD)/{TYPE} and
-- the DELETE path runs (or tour_request_id blocks delete), the leave half stays.
-- Full-day revert also skipped any row with tour_request_id without recomposing.
--
-- Fix: clear leave_request_id and always recompose when tour/WFH ownership or
-- composed P(OD)|WFH marks remain. Preserve punch / manual / salary paths.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('indus_one.admin_attendance_recompose_register_day(text, date)') IS NULL THEN
    RAISE EXCEPTION
      'indus_one.admin_attendance_recompose_register_day missing — apply Indus One portion migrations first';
  END IF;
  IF to_regprocedure('indus_one.admin_leave_blank_register_row(text, date, uuid)') IS NULL THEN
    RAISE EXCEPTION
      'indus_one.admin_leave_blank_register_row missing — apply leave attendance migrations first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION indus_one.admin_leave_blank_register_row(
  p_employee_code text,
  p_register_date date,
  p_request_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = indus_one, public
SET row_security = off
AS $$
DECLARE
  v_needs_recompose boolean := false;
BEGIN
  -- Combined day: clear leave FK only, then recompose so WFH / tour portion survives.
  v_needs_recompose :=
    indus_one.attendance_date_has_active_wfh_portion(p_employee_code, p_register_date)
    OR EXISTS (
      SELECT 1
      FROM indus_one.admin_tour_attendance_marks tm
      WHERE tm.register_date = p_register_date
        AND coalesce(tm.reverted, false) = false
        AND coalesce(tm.portion, 1) > 0
        AND coalesce(tm.portion, 1) < 1
        AND (
          public.emp_codes_match(tm.employee_code, p_employee_code)
          OR indus_one.leave_attendance_norm_code(tm.employee_code)
               = indus_one.leave_attendance_norm_code(p_employee_code)
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.admin_attendance_register r
      WHERE indus_one.leave_attendance_norm_code(r.employee_code)
              = indus_one.leave_attendance_norm_code(p_employee_code)
        AND r.register_date = p_register_date
        AND (
          r.tour_request_id IS NOT NULL
          OR r.wfh_request_id IS NOT NULL
          OR upper(btrim(coalesce(r.mark, ''))) LIKE 'P(OD)/%'
          OR upper(btrim(coalesce(r.mark, ''))) IN ('P/P(OD)', 'P(OD)/P', 'P(OD)')
          OR upper(btrim(coalesce(r.mark, ''))) LIKE 'WFH/%'
          OR upper(btrim(coalesce(r.mark, ''))) IN ('P/WFH', 'WFH/P', 'WFH')
        )
    );

  IF v_needs_recompose THEN
    IF p_request_id IS NOT NULL THEN
      UPDATE public.admin_attendance_register
      SET leave_request_id = NULL
      WHERE indus_one.leave_attendance_norm_code(employee_code)
              = indus_one.leave_attendance_norm_code(p_employee_code)
        AND register_date = p_register_date
        AND leave_request_id = p_request_id
        AND NOT indus_one.admin_leave_mark_is_manual(mark, mark_source);

      UPDATE indus_one.admin_leave_attendance_marks
      SET reverted = true
      WHERE leave_request_id = p_request_id
        AND register_date = p_register_date
        AND reverted = false;
    END IF;

    PERFORM indus_one.admin_attendance_recompose_register_day(
      p_employee_code, p_register_date
    );
    RETURN;
  END IF;

  -- Leave-only: blank/delete the leave-owned row — do NOT restore punch P.
  -- Never delete a row that still carries WFH or tour ownership.
  DELETE FROM public.admin_attendance_register
  WHERE indus_one.leave_attendance_norm_code(employee_code)
          = indus_one.leave_attendance_norm_code(p_employee_code)
    AND register_date = p_register_date
    AND wfh_request_id IS NULL
    AND tour_request_id IS NULL
    AND coalesce(upper(btrim(mark)), '') NOT LIKE 'WFH/%'
    AND coalesce(upper(btrim(mark)), '') NOT LIKE 'P(OD)/%'
    AND coalesce(upper(btrim(mark)), '') NOT IN (
      'P/WFH', 'WFH/P', 'WFH', 'P/P(OD)', 'P(OD)/P', 'P(OD)'
    )
    AND (
      p_request_id IS NULL
      OR leave_request_id = p_request_id
      OR indus_one.admin_leave_mark_is_half_day_leave(mark)
      OR coalesce(lower(btrim(mark_source)), '') = 'leave'
    );
END;
$$;

COMMENT ON FUNCTION indus_one.admin_leave_blank_register_row(text, date, uuid) IS
  'Blank leave-owned register cells on withdraw; recompose when WFH/tour/P(OD) ownership remains.';

CREATE OR REPLACE FUNCTION indus_one.admin_leave_revert_attendance(p_req indus_one.admin_leave_requests)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = indus_one, public
SET row_security = off
AS $$
DECLARE
  v_row record;
  v_cur record;
  v_mark_code text;
  v_applied_mark text;
  v_is_half_day boolean;
BEGIN
  v_is_half_day := indus_one.admin_leave_is_half_day(p_req.days);

  FOR v_row IN
    SELECT id, register_date, previous_mark, previous_mark_source, applied_mark, employee_code
    FROM indus_one.admin_leave_attendance_marks
    WHERE leave_request_id = p_req.id AND reverted = false
  LOOP
    v_mark_code := nullif(btrim(v_row.employee_code), '');
    v_applied_mark := coalesce(v_row.applied_mark, '');

    IF v_mark_code IS NULL OR btrim(v_mark_code) = '' THEN
      UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
      CONTINUE;
    END IF;

    -- Half-day leave (incl. P(OD)/{TYPE}, WFH/{TYPE}): blank + recompose path.
    IF v_is_half_day
       OR indus_one.admin_leave_mark_is_half_day_leave(v_applied_mark)
       OR upper(btrim(v_applied_mark)) LIKE 'WFH/%'
       OR upper(btrim(v_applied_mark)) LIKE 'P(OD)/%'
       OR upper(btrim(v_applied_mark)) IN ('P/P(OD)', 'P(OD)/P')
    THEN
      UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
      PERFORM indus_one.admin_leave_blank_register_row(
        v_mark_code, v_row.register_date, p_req.id
      );
      CONTINUE;
    END IF;

    SELECT r.mark, r.mark_source, r.leave_request_id, r.wfh_request_id, r.tour_request_id
    INTO v_cur
    FROM public.admin_attendance_register r
    WHERE indus_one.leave_attendance_norm_code(r.employee_code)
            = indus_one.leave_attendance_norm_code(v_mark_code)
      AND r.register_date = v_row.register_date
    LIMIT 1;

    IF NOT FOUND THEN
      UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
      CONTINUE;
    END IF;

    IF indus_one.admin_leave_mark_is_manual(v_cur.mark, v_cur.mark_source) THEN
      UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
      CONTINUE;
    END IF;

    -- Tour-owned cell: clear leave FK and recompose (do not leave stale P(OD)/leave).
    IF v_cur.tour_request_id IS NOT NULL
       OR upper(btrim(coalesce(v_cur.mark, ''))) LIKE 'P(OD)/%'
       OR upper(btrim(coalesce(v_cur.mark, ''))) IN ('P/P(OD)', 'P(OD)/P', 'P(OD)')
    THEN
      UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
      UPDATE public.admin_attendance_register
      SET leave_request_id = NULL
      WHERE indus_one.leave_attendance_norm_code(employee_code)
              = indus_one.leave_attendance_norm_code(v_mark_code)
        AND register_date = v_row.register_date
        AND leave_request_id = p_req.id;
      PERFORM indus_one.admin_attendance_recompose_register_day(
        v_mark_code, v_row.register_date
      );
      CONTINUE;
    END IF;

    IF v_cur.leave_request_id IS DISTINCT FROM p_req.id THEN
      UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
      -- Still recompose when another leave id is on a composed tour/WFH cell.
      IF v_cur.wfh_request_id IS NOT NULL
         OR upper(btrim(coalesce(v_cur.mark, ''))) LIKE 'WFH/%'
      THEN
        PERFORM indus_one.admin_attendance_recompose_register_day(
          v_mark_code, v_row.register_date
        );
      END IF;
      CONTINUE;
    END IF;

    -- If WFH still owns a portion, clear leave FK and recompose instead of restore/delete.
    IF v_cur.wfh_request_id IS NOT NULL
       OR EXISTS (
         SELECT 1 FROM indus_one.wfh_attendance_marks m
         WHERE m.register_date = v_row.register_date
           AND coalesce(m.reverted, false) = false
           AND public.emp_codes_match(m.employee_code, v_mark_code)
       )
    THEN
      UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
      UPDATE public.admin_attendance_register
      SET leave_request_id = NULL
      WHERE indus_one.leave_attendance_norm_code(employee_code)
              = indus_one.leave_attendance_norm_code(v_mark_code)
        AND register_date = v_row.register_date
        AND leave_request_id = p_req.id;
      PERFORM indus_one.admin_attendance_recompose_register_day(
        v_mark_code, v_row.register_date
      );
      CONTINUE;
    END IF;

    IF v_row.previous_mark IS NULL THEN
      DELETE FROM public.admin_attendance_register
      WHERE indus_one.leave_attendance_norm_code(employee_code)
              = indus_one.leave_attendance_norm_code(v_mark_code)
        AND register_date = v_row.register_date
        AND leave_request_id = p_req.id
        AND wfh_request_id IS NULL
        AND tour_request_id IS NULL;
    ELSE
      UPDATE public.admin_attendance_register
      SET
        mark = v_row.previous_mark,
        mark_source = v_row.previous_mark_source,
        leave_request_id = NULL
      WHERE indus_one.leave_attendance_norm_code(employee_code)
              = indus_one.leave_attendance_norm_code(v_mark_code)
        AND register_date = v_row.register_date
        AND leave_request_id = p_req.id
        AND wfh_request_id IS NULL
        AND tour_request_id IS NULL;
    END IF;

    UPDATE indus_one.admin_leave_attendance_marks SET reverted = true WHERE id = v_row.id;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION indus_one.admin_leave_revert_attendance(indus_one.admin_leave_requests) IS
  'Revert leave attendance marks; recompose P(OD)/tour/WFH combined days on withdraw.';

COMMIT;
