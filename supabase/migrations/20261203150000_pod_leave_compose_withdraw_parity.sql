-- =============================================================================
-- P(OD) + Leave compose / withdraw parity (shared Indus One engine)
--
-- Bug: admin_attendance_compose_day_mark preferred stale leave applied_mark
-- values like P/CL or P(OD)/CL even after the tour/punch half was withdrawn.
-- That invented Present+leave (or blocked the register write), while ERP overlays
-- kept painting P/CL from the leave ledger.
--
-- Expected (Indus One portion model):
--   half tour + half leave → P(OD)/{TYPE}
--   half leave + punch     → P/{TYPE}
--   half leave alone       → {TYPE} (no invented P/)
--   withdraw tour          → leave type remains
--   withdraw leave         → tour half remains (recompose / overlay)
--
-- Balances: unchanged — Indus One admin_leave_restore_balance / ledger only.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure(
    'indus_one.admin_attendance_compose_day_mark(numeric, text, numeric, boolean, numeric)'
  ) IS NULL THEN
    RAISE EXCEPTION
      'admin_attendance_compose_day_mark missing — apply Indus One half-day tour migrations first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION indus_one.admin_attendance_compose_day_mark(
  p_leave_portion numeric,
  p_leave_applied_mark text,
  p_wfh_portion numeric,
  p_has_punch boolean,
  p_tour_portion numeric DEFAULT 0
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_leave_type text;
  v_leave_full text;
  v_tour_half boolean := coalesce(p_tour_portion, 0) > 0 AND coalesce(p_tour_portion, 0) < 1;
BEGIN
  -- Full-day tour: exclusive P(OD)
  IF coalesce(p_tour_portion, 0) >= 1 THEN
    RETURN 'P(OD)';
  END IF;

  -- Full-day WFH
  IF coalesce(p_wfh_portion, 0) >= 1 THEN
    RETURN 'WFH';
  END IF;

  -- Full-day leave
  IF coalesce(p_leave_portion, 0) >= 1 THEN
    v_leave_full := upper(btrim(coalesce(p_leave_applied_mark, '')));
    IF v_leave_full = 'L' THEN
      RETURN 'PL';
    END IF;
    RETURN nullif(btrim(p_leave_applied_mark), '');
  END IF;

  v_leave_type := indus_one.attendance_leave_type_from_mark(p_leave_applied_mark);

  -- Half tour combinations (tour portion is the source of truth — ignore stale P/ on leave mark)
  IF v_tour_half THEN
    IF coalesce(p_leave_portion, 0) = 0.5 THEN
      IF v_leave_type IS NULL THEN
        v_leave_type := 'PL';
      END IF;
      RETURN 'P(OD)/' || v_leave_type;
    END IF;

    IF coalesce(p_wfh_portion, 0) = 0.5 THEN
      RETURN 'P(OD)/WFH';
    END IF;

    IF p_has_punch THEN
      RETURN 'P/P(OD)';
    END IF;

    RETURN NULL;
  END IF;

  -- Half WFH + half leave
  IF coalesce(p_wfh_portion, 0) = 0.5 AND coalesce(p_leave_portion, 0) = 0.5 THEN
    IF v_leave_type IS NULL THEN
      v_leave_type := 'PL';
    END IF;
    RETURN 'WFH/' || v_leave_type;
  END IF;

  -- Half WFH + punch
  IF coalesce(p_wfh_portion, 0) = 0.5 AND coalesce(p_leave_portion, 0) = 0 AND p_has_punch THEN
    RETURN 'P/WFH';
  END IF;

  -- Half leave: only compose Present+leave when a punch actually exists.
  -- Stale applied_mark P/CL or P(OD)/CL after tour withdraw must not invent P/.
  IF coalesce(p_leave_portion, 0) = 0.5 THEN
    IF v_leave_type IS NULL THEN
      v_leave_type := 'PL';
    END IF;
    IF p_has_punch THEN
      RETURN 'P/' || v_leave_type;
    END IF;
    RETURN v_leave_type;
  END IF;

  -- Half WFH alone, no punch: ledger-only
  IF coalesce(p_wfh_portion, 0) = 0.5 AND NOT p_has_punch THEN
    RETURN NULL;
  END IF;

  IF p_has_punch THEN
    RETURN 'P';
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION indus_one.admin_attendance_compose_day_mark(numeric, text, numeric, boolean, numeric) IS
  'Compose register mark from leave/WFH/tour portions. Half tour+leave=P(OD)/{TYPE}; half leave alone={TYPE} without punch; P/{TYPE} only with punch.';

-- Store half-day leave ledger marks as the leave type (CL/SL/…), not stale P/{TYPE}.
-- Register cell still comes from recompose (P(OD)/{TYPE}, P/{TYPE}, or type alone).
CREATE OR REPLACE FUNCTION indus_one.admin_leave_write_register_mark(
  p_req indus_one.admin_leave_requests,
  p_reg_code text,
  p_date date,
  p_mark text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = indus_one, public
SET row_security = off
AS $$
DECLARE
  v_mark text := indus_one.admin_leave_normalize_register_mark(p_mark);
  v_applied text;
  v_prev_mark text;
  v_prev_source text;
  v_prev_leave_id uuid;
  v_prev_wfh_id uuid;
  v_prev_tour_id uuid;
  v_row_exists boolean;
  v_can_apply boolean;
  v_prev_src text;
  v_prev_mark_u text;
  v_wfh_half boolean := false;
  v_wfh_approved_half boolean := false;
  v_tour_half boolean := false;
  v_tour_approved_half boolean := false;
  v_cohab_half boolean := false;
  v_cohab_approved boolean := false;
  v_is_half boolean;
BEGIN
  v_is_half := indus_one.admin_leave_is_half_day(p_req.days);

  SELECT r.mark, r.mark_source, r.leave_request_id, r.wfh_request_id, r.tour_request_id
  INTO v_prev_mark, v_prev_source, v_prev_leave_id, v_prev_wfh_id, v_prev_tour_id
  FROM public.admin_attendance_register r
  WHERE indus_one.leave_attendance_norm_code(r.employee_code)
          = indus_one.leave_attendance_norm_code(p_reg_code)
    AND r.register_date = p_date
  LIMIT 1;

  v_row_exists := FOUND;
  v_can_apply := true;
  v_prev_src := coalesce(lower(btrim(v_prev_source)), '');
  v_prev_mark_u := upper(btrim(coalesce(v_prev_mark, '')));

  v_wfh_half := indus_one.attendance_date_has_blocking_half_wfh(p_reg_code, p_date);
  v_wfh_approved_half := indus_one.attendance_date_has_approved_half_wfh(p_reg_code, p_date);

  IF NOT v_wfh_half THEN
    IF v_prev_wfh_id IS NOT NULL OR v_prev_src = 'wfh' OR v_prev_mark_u IN ('WFH', 'P/WFH')
       OR v_prev_mark_u LIKE 'WFH/%'
    THEN
      SELECT coalesce(m.portion, 1) = 0.5
      INTO v_wfh_half
      FROM indus_one.wfh_attendance_marks m
      WHERE m.register_date = p_date
        AND coalesce(m.reverted, false) = false
        AND (
          m.wfh_request_id = v_prev_wfh_id
          OR public.emp_codes_match(m.employee_code, p_reg_code)
        )
      ORDER BY m.created_at DESC NULLS LAST
      LIMIT 1;
      v_wfh_half := coalesce(v_wfh_half, false);
      v_wfh_approved_half := v_wfh_half;
    END IF;
  END IF;

  v_tour_half := indus_one.attendance_date_has_blocking_half_tour(p_reg_code, p_date);
  v_tour_approved_half := indus_one.attendance_date_has_approved_half_tour(p_reg_code, p_date);

  IF NOT v_tour_half THEN
    IF v_prev_tour_id IS NOT NULL OR v_prev_src = 'tour'
       OR v_prev_mark_u LIKE 'P(OD)/%' OR v_prev_mark_u = 'P/P(OD)'
    THEN
      SELECT coalesce(m.portion, 1) = 0.5
      INTO v_tour_half
      FROM indus_one.admin_tour_attendance_marks m
      WHERE m.register_date = p_date
        AND coalesce(m.reverted, false) = false
        AND (
          m.tour_request_id = v_prev_tour_id
          OR public.emp_codes_match(m.employee_code, p_reg_code)
        )
      ORDER BY m.created_at DESC NULLS LAST
      LIMIT 1;
      v_tour_half := coalesce(v_tour_half, false);
      v_tour_approved_half := v_tour_half;
    END IF;
  END IF;

  v_cohab_half := v_wfh_half OR v_tour_half;
  v_cohab_approved := v_wfh_approved_half OR v_tour_approved_half;

  IF v_row_exists THEN
    IF v_prev_mark_u = 'WO'
       AND v_prev_src IN ('', 'auto_wo', 'auto')
    THEN
      v_can_apply := true;
    ELSIF v_prev_mark_u IN ('NH/PH', 'NHPH')
       AND v_prev_src IN ('', 'auto_holiday', 'auto')
    THEN
      v_can_apply := true;
    ELSIF indus_one.admin_leave_mark_is_manual(v_prev_mark, v_prev_source) THEN
      v_can_apply := false;
    ELSIF v_cohab_half AND v_is_half THEN
      v_can_apply := true;
    ELSIF NOT v_is_half
      AND (
        v_prev_wfh_id IS NOT NULL
        OR v_prev_src = 'wfh'
        OR v_prev_mark_u = 'WFH'
        OR v_cohab_half
      )
    THEN
      v_can_apply := false;
    ELSIF NOT v_is_half
      AND NOT indus_one.admin_leave_mark_is_punch(v_prev_mark, v_prev_source)
      AND v_prev_leave_id IS DISTINCT FROM p_req.id
      AND coalesce(lower(btrim(v_prev_source)), '') = 'leave'
    THEN
      v_can_apply := false;
    END IF;
  ELSIF v_cohab_half AND NOT v_is_half THEN
    v_can_apply := false;
  END IF;

  IF NOT v_can_apply THEN
    RETURN;
  END IF;

  -- Ledger stores the leave type for half-day (CL), not P/CL — recompose owns combinations.
  v_applied := coalesce(v_mark, p_mark);
  IF v_is_half THEN
    v_applied := coalesce(
      indus_one.attendance_leave_type_from_mark(v_applied),
      nullif(upper(btrim(v_applied)), ''),
      'PL'
    );
  END IF;

  INSERT INTO indus_one.admin_leave_attendance_marks (
    leave_request_id, employee_code, register_date, applied_mark,
    previous_mark, previous_mark_source, reverted
  ) VALUES (
    p_req.id, p_reg_code, p_date, v_applied,
    CASE WHEN v_row_exists THEN v_prev_mark ELSE NULL END,
    CASE WHEN v_row_exists THEN v_prev_source ELSE NULL END,
    false
  )
  ON CONFLICT (leave_request_id, register_date) DO UPDATE
  SET
    applied_mark = EXCLUDED.applied_mark,
    employee_code = EXCLUDED.employee_code,
    previous_mark = EXCLUDED.previous_mark,
    previous_mark_source = EXCLUDED.previous_mark_source,
    reverted = false;

  IF v_cohab_half AND v_is_half THEN
    IF v_cohab_approved THEN
      PERFORM indus_one.admin_attendance_recompose_register_day(p_reg_code, p_date);
    END IF;
    RETURN;
  END IF;

  -- Non-cohab half leave: write composed mark (P/{TYPE} with punch, else type alone).
  IF v_is_half THEN
    v_mark := indus_one.admin_attendance_compose_day_mark(
      0.5,
      v_applied,
      0,
      public.admin_attendance_employee_has_raw_punch(p_reg_code, p_date),
      0
    );
    IF v_mark IS NULL THEN
      RETURN;
    END IF;
  END IF;

  IF v_row_exists THEN
    UPDATE public.admin_attendance_register
    SET mark = v_mark, mark_source = 'leave', leave_request_id = p_req.id
    WHERE indus_one.leave_attendance_norm_code(employee_code)
            = indus_one.leave_attendance_norm_code(p_reg_code)
      AND register_date = p_date;
  ELSE
    BEGIN
      INSERT INTO public.admin_attendance_register (
        employee_code, register_date, mark, mark_source, leave_request_id
      ) VALUES (
        p_reg_code, p_date, v_mark, 'leave', p_req.id
      );
    EXCEPTION
      WHEN unique_violation THEN
        UPDATE public.admin_attendance_register
        SET mark = v_mark, mark_source = 'leave', leave_request_id = p_req.id
        WHERE indus_one.leave_attendance_norm_code(employee_code)
                = indus_one.leave_attendance_norm_code(p_reg_code)
          AND register_date = p_date
          AND (
            (
              upper(btrim(coalesce(mark, ''))) = 'WO'
              AND coalesce(lower(btrim(mark_source)), '') IN ('', 'auto_wo', 'auto')
            )
            OR (
              upper(btrim(coalesce(mark, ''))) IN ('NH/PH', 'NHPH')
              AND coalesce(lower(btrim(mark_source)), '') IN ('', 'auto_holiday', 'auto')
            )
            OR NOT indus_one.admin_leave_mark_is_manual(mark, mark_source)
          );
    END;
  END IF;
END;
$$;

COMMENT ON FUNCTION indus_one.admin_leave_write_register_mark(indus_one.admin_leave_requests, text, date, text) IS
  'Leave register write; half-day ledger stores leave type; recompose builds P(OD)/{TYPE} or P/{TYPE}.';

-- Repair stale half-day leave ledger marks that still say P/CL or P(OD)/CL after tour withdraw.
UPDATE indus_one.admin_leave_attendance_marks m
SET applied_mark = coalesce(
  indus_one.attendance_leave_type_from_mark(m.applied_mark),
  m.applied_mark
)
WHERE coalesce(m.reverted, false) = false
  AND upper(btrim(coalesce(m.applied_mark, ''))) ~ '^(P|P\(OD\)|WFH)/'
  AND EXISTS (
    SELECT 1
    FROM indus_one.admin_leave_requests lr
    WHERE lr.id = m.leave_request_id
      AND indus_one.admin_leave_is_half_day(lr.days)
  );

-- Recompose open half-day leave days so register matches the fixed compose rules.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT DISTINCT m.employee_code, m.register_date
    FROM indus_one.admin_leave_attendance_marks m
    JOIN indus_one.admin_leave_requests lr ON lr.id = m.leave_request_id
    WHERE coalesce(m.reverted, false) = false
      AND indus_one.admin_leave_is_half_day(lr.days)
      AND lr.status IN ('approved')
      AND m.register_date >= (current_date - 60)
  LOOP
    BEGIN
      PERFORM indus_one.admin_attendance_recompose_register_day(r.employee_code, r.register_date);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'pod+leave recompose % %: %', r.employee_code, r.register_date, SQLERRM;
    END;
  END LOOP;
END $$;

COMMIT;
