-- =============================================================================
-- Half-day leave withdraw + P(OD): harden blank_register_row recompose
--
-- Indus One 202612031300 left blank_register_row recomposing only when
-- attendance_date_has_active_wfh_portion(...) is true. That helper covers active
-- 0.5 tour ledger rows, but when the register still holds P(OD)/{TYPE} with
-- tour_request_id (and the ledger row is missing / already cleared), DELETE is
-- skipped and recompose never runs — leave half stays on the Daily Register.
--
-- Fix: clear leave_request_id and always recompose when tour/WFH ownership or
-- composed P(OD)|WFH marks remain. Does not touch leave balances (Indus One
-- admin_leave_restore_balance / ledger remains source of truth).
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
  'Blank leave-owned register cells on withdraw; recompose when WFH/tour/P(OD) ownership remains. Balances stay with Indus One restore_balance.';

COMMIT;
