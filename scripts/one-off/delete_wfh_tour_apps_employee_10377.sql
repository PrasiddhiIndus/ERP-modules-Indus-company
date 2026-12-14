-- =============================================================================
-- ONE-OFF (MANUAL REVIEW): Delete WFH + Tour applications for employee 10377
-- =============================================================================
-- Scope
--   • Identify employee via public.admin_ifsp_employee_master (Employee Master)
--   • Delete ONLY that employee's WFH / Tour application rows and directly
--     associated application / approval history
--   • Do NOT touch Daily Attendance Register marks (mark / mark_source / etc.)
--
-- Related tables inspected
--   Applications (targets):
--     indus_one.wfh_requests
--     indus_one.admin_tour_requests   (approval authority; L1/L2 stamps on row)
--     indus_one.tour_requests         (LMS mirror; same id as admin row)
--   Application apply-audit (NOT the daily register):
--     indus_one.wfh_attendance_marks
--       FK → wfh_requests(id) ON DELETE CASCADE
--     indus_one.admin_tour_attendance_marks
--       FK → admin_tour_requests(id) ON DELETE CASCADE
--   Approval / notification history (entity_id = request id):
--     indus_one.workflow_notification_log   (module_code in wfh|tour)
--     indus_one.approval_whatsapp_outbox    (module_code in wfh|tour)
--     indus_one.approval_email_outbox       (module_code in wfh|tour; if present)
--     indus_one.notifications              (metadata request/entity id; optional)
--   Daily Attendance Register (PRESERVE marks):
--     public.admin_attendance_register
--       wfh_request_id  → wfh_requests(id)          ON DELETE SET NULL
--       tour_request_id → admin_tour_requests(id)  ON DELETE SET NULL
--     Deleting requests only nulls those linkage columns. Marks stay.
--     USER triggers on the register are disabled during delete so C/O side
--     effects from tour_request_id SET NULL do not run.
--
-- Intentionally NOT deleted / NOT modified as marks
--   • public.admin_attendance_register.mark / mark_source / leave_request_id
--   • Other employees' WFH/Tour rows
--   • Leave applications, balances, Employee Master, shared holiday/rules data
--
-- Safety
--   • Single transaction; aborts if Employee Master is ambiguous or mark digest drifts
--   • Defaults to ROLLBACK — change final statement to COMMIT only after review
--
-- DO NOT auto-run on production. Execute manually in a SQL editor after review.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = public, indus_one;

DO $$
DECLARE
  c_target_code text := '10377';
  v_master_hits int;
  v_master_id bigint;
  v_emp_code text;
  v_user_id uuid;
  v_full_name text;
  rec record;

  v_wfh_ids uuid[];
  v_tour_ids uuid[];

  v_wfh_marks_n int := 0;
  v_tour_marks_n int := 0;
  v_wa_n int := 0;
  v_log_n int := 0;
  v_email_n int := 0;
  v_notif_n int := 0;
  v_reg_linked_wfh int := 0;
  v_reg_linked_tour int := 0;
  v_reg_mark_digest_before text;
  v_reg_mark_digest_after text;
  v_reg_orphan_links int := 0;
  v_deleted_wfh int := 0;
  v_deleted_admin_tour int := 0;
  v_deleted_lms_tour int := 0;
  v_has_email_outbox boolean;
  v_has_notifications boolean;
  v_has_wfh_marks boolean;
  v_has_tour_marks boolean;
  v_triggers_disabled boolean := false;
BEGIN
  -- ---------------------------------------------------------------------------
  -- 1) Resolve employee via Employee Master
  -- ---------------------------------------------------------------------------
  SELECT count(*)::int
  INTO v_master_hits
  FROM public.admin_ifsp_employee_master m
  WHERE public.emp_codes_match(m.employee_code, c_target_code)
     OR nullif(btrim(m.employee_code), '') = c_target_code
     OR nullif(btrim(m.employee_id::text), '') = c_target_code;

  IF v_master_hits = 0 THEN
    RAISE EXCEPTION
      'Employee Master: no row for code %. Aborting (no deletes).',
      c_target_code;
  END IF;
  IF v_master_hits > 1 THEN
    RAISE EXCEPTION
      'Employee Master: % rows match code %. Resolve ambiguity before delete.',
      v_master_hits, c_target_code;
  END IF;

  SELECT
    m.id,
    nullif(btrim(m.employee_code::text), ''),
    m.user_id,
    nullif(btrim(m.full_name), '')
  INTO v_master_id, v_emp_code, v_user_id, v_full_name
  FROM public.admin_ifsp_employee_master m
  WHERE public.emp_codes_match(m.employee_code, c_target_code)
     OR nullif(btrim(m.employee_code), '') = c_target_code
     OR nullif(btrim(m.employee_id::text), '') = c_target_code;

  IF v_emp_code IS NULL THEN
    RAISE EXCEPTION 'Employee Master id % has empty employee_code.', v_master_id;
  END IF;

  RAISE NOTICE '=== TARGET EMPLOYEE === master_id=% code=% user_id=% name=%',
    v_master_id, v_emp_code, v_user_id, coalesce(v_full_name, '—');

  -- ---------------------------------------------------------------------------
  -- 2) Collect application ids (this employee only)
  -- ---------------------------------------------------------------------------
  SELECT coalesce(array_agg(w.id ORDER BY w.submitted_at DESC), ARRAY[]::uuid[])
  INTO v_wfh_ids
  FROM indus_one.wfh_requests w
  WHERE public.emp_codes_match(w.employee_code, v_emp_code)
     OR w.employee_master_id = v_master_id
     OR (v_user_id IS NOT NULL AND w.user_id = v_user_id);

  SELECT coalesce(array_agg(DISTINCT x.id), ARRAY[]::uuid[])
  INTO v_tour_ids
  FROM (
    SELECT a.id
    FROM indus_one.admin_tour_requests a
    WHERE public.emp_codes_match(a.employee_code, v_emp_code)
       OR a.employee_master_id = v_master_id
       OR (v_user_id IS NOT NULL AND a.user_id = v_user_id)
    UNION
    SELECT t.id
    FROM indus_one.tour_requests t
    WHERE public.emp_codes_match(t.employee_code, v_emp_code)
       OR (v_user_id IS NOT NULL AND t.user_id = v_user_id)
  ) x;

  RAISE NOTICE '--- WFH applications (% rows) ---', coalesce(cardinality(v_wfh_ids), 0);
  FOR rec IN
    SELECT id, status, l1_status, from_date, to_date, days, work_location, submitted_at
    FROM indus_one.wfh_requests
    WHERE id = ANY (v_wfh_ids)
    ORDER BY submitted_at DESC
  LOOP
    RAISE NOTICE 'WFH id=% status=% l1=% %→% days=% loc=% submitted=%',
      rec.id, rec.status, rec.l1_status, rec.from_date, rec.to_date, rec.days,
      rec.work_location, rec.submitted_at;
  END LOOP;

  RAISE NOTICE '--- Tour admin applications ---';
  FOR rec IN
    SELECT id, status, overall_status, l1_status, l2_status, from_date, to_date,
           location, submitted_at
    FROM indus_one.admin_tour_requests
    WHERE id = ANY (v_tour_ids)
    ORDER BY submitted_at DESC
  LOOP
    RAISE NOTICE 'TOUR(admin) id=% status=% overall=% L1=% L2=% %→% loc=% submitted=%',
      rec.id, rec.status, rec.overall_status, rec.l1_status, rec.l2_status,
      rec.from_date, rec.to_date, rec.location, rec.submitted_at;
  END LOOP;

  RAISE NOTICE '--- Tour LMS mirror applications ---';
  FOR rec IN
    SELECT id, status, from_date, to_date, destination, submitted_at
    FROM indus_one.tour_requests
    WHERE id = ANY (v_tour_ids)
    ORDER BY submitted_at DESC NULLS LAST
  LOOP
    RAISE NOTICE 'TOUR(LMS) id=% status=% %→% dest=% submitted=%',
      rec.id, rec.status, rec.from_date, rec.to_date, rec.destination, rec.submitted_at;
  END LOOP;

  v_has_wfh_marks := to_regclass('indus_one.wfh_attendance_marks') IS NOT NULL;
  v_has_tour_marks := to_regclass('indus_one.admin_tour_attendance_marks') IS NOT NULL;
  v_has_email_outbox := to_regclass('indus_one.approval_email_outbox') IS NOT NULL;
  v_has_notifications := to_regclass('indus_one.notifications') IS NOT NULL;

  IF v_has_wfh_marks THEN
    SELECT count(*)::int INTO v_wfh_marks_n
    FROM indus_one.wfh_attendance_marks m
    WHERE m.wfh_request_id = ANY (v_wfh_ids);
  END IF;

  IF v_has_tour_marks THEN
    SELECT count(*)::int INTO v_tour_marks_n
    FROM indus_one.admin_tour_attendance_marks m
    WHERE m.tour_request_id = ANY (v_tour_ids);
  END IF;

  IF to_regclass('indus_one.approval_whatsapp_outbox') IS NOT NULL THEN
    SELECT count(*)::int INTO v_wa_n
    FROM indus_one.approval_whatsapp_outbox o
    WHERE lower(btrim(o.module_code)) IN ('wfh', 'tour')
      AND (o.entity_id = ANY (v_wfh_ids) OR o.entity_id = ANY (v_tour_ids));
  END IF;

  IF to_regclass('indus_one.workflow_notification_log') IS NOT NULL THEN
    SELECT count(*)::int INTO v_log_n
    FROM indus_one.workflow_notification_log l
    WHERE lower(btrim(l.module_code)) IN ('wfh', 'tour')
      AND (l.entity_id = ANY (v_wfh_ids) OR l.entity_id = ANY (v_tour_ids));
  END IF;

  IF v_has_email_outbox THEN
    EXECUTE $q$
      SELECT count(*)::int
      FROM indus_one.approval_email_outbox o
      WHERE lower(btrim(o.module_code)) IN ('wfh', 'tour')
        AND (o.entity_id = ANY ($1) OR o.entity_id = ANY ($2))
    $q$
    INTO v_email_n
    USING v_wfh_ids, v_tour_ids;
  END IF;

  IF v_has_notifications THEN
    SELECT count(*)::int INTO v_notif_n
    FROM indus_one.notifications n
    WHERE (
        n.metadata ? 'entity_id'
        AND nullif(n.metadata->>'entity_id', '')::uuid IS NOT NULL
        AND (
          (n.metadata->>'entity_id')::uuid = ANY (v_wfh_ids)
          OR (n.metadata->>'entity_id')::uuid = ANY (v_tour_ids)
        )
      )
      OR (
        n.metadata ? 'request_id'
        AND nullif(n.metadata->>'request_id', '')::uuid IS NOT NULL
        AND (
          (n.metadata->>'request_id')::uuid = ANY (v_wfh_ids)
          OR (n.metadata->>'request_id')::uuid = ANY (v_tour_ids)
        )
      )
      OR (
        n.metadata ? 'wfh_request_id'
        AND nullif(n.metadata->>'wfh_request_id', '')::uuid IS NOT NULL
        AND (n.metadata->>'wfh_request_id')::uuid = ANY (v_wfh_ids)
      )
      OR (
        n.metadata ? 'tour_request_id'
        AND nullif(n.metadata->>'tour_request_id', '')::uuid IS NOT NULL
        AND (n.metadata->>'tour_request_id')::uuid = ANY (v_tour_ids)
      );
  END IF;

  SELECT count(*)::int INTO v_reg_linked_wfh
  FROM public.admin_attendance_register reg
  WHERE public.emp_codes_match(reg.employee_code, v_emp_code)
    AND reg.wfh_request_id = ANY (v_wfh_ids);

  SELECT count(*)::int INTO v_reg_linked_tour
  FROM public.admin_attendance_register reg
  WHERE public.emp_codes_match(reg.employee_code, v_emp_code)
    AND reg.tour_request_id = ANY (v_tour_ids);

  SELECT md5(string_agg(
    concat_ws('|',
      reg.id::text,
      coalesce(reg.mark, ''),
      coalesce(reg.mark_source, ''),
      coalesce(reg.leave_request_id::text, ''),
      coalesce(reg.register_date::text, '')
    ),
    ',' ORDER BY reg.id
  ))
  INTO v_reg_mark_digest_before
  FROM public.admin_attendance_register reg
  WHERE public.emp_codes_match(reg.employee_code, v_emp_code);

  RAISE NOTICE '=== ASSOCIATED HISTORY COUNTS (will delete) ===';
  RAISE NOTICE 'wfh_attendance_marks (apply audit): %', v_wfh_marks_n;
  RAISE NOTICE 'admin_tour_attendance_marks (apply audit): %', v_tour_marks_n;
  RAISE NOTICE 'approval_whatsapp_outbox: %', v_wa_n;
  RAISE NOTICE 'workflow_notification_log: %', v_log_n;
  RAISE NOTICE 'approval_email_outbox: %', v_email_n;
  RAISE NOTICE 'notifications (metadata-linked): %', v_notif_n;

  RAISE NOTICE '=== REGISTER (PRESERVE MARKS) ===';
  RAISE NOTICE 'rows linked via wfh_request_id (FK SET NULL only): %', v_reg_linked_wfh;
  RAISE NOTICE 'rows linked via tour_request_id (FK SET NULL only): %', v_reg_linked_tour;
  RAISE NOTICE 'mark digest before: %', coalesce(v_reg_mark_digest_before, '<none>');

  IF coalesce(cardinality(v_wfh_ids), 0) = 0
     AND coalesce(cardinality(v_tour_ids), 0) = 0 THEN
    RAISE NOTICE 'No WFH/Tour applications found for %. Nothing to delete.', v_emp_code;
    RETURN;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 3) Delete history + applications
  -- ---------------------------------------------------------------------------
  BEGIN
    ALTER TABLE public.admin_attendance_register DISABLE TRIGGER USER;
    v_triggers_disabled := true;

    IF to_regclass('indus_one.approval_whatsapp_outbox') IS NOT NULL THEN
      DELETE FROM indus_one.approval_whatsapp_outbox o
      WHERE lower(btrim(o.module_code)) IN ('wfh', 'tour')
        AND (o.entity_id = ANY (v_wfh_ids) OR o.entity_id = ANY (v_tour_ids));
    END IF;

    IF to_regclass('indus_one.workflow_notification_log') IS NOT NULL THEN
      DELETE FROM indus_one.workflow_notification_log l
      WHERE lower(btrim(l.module_code)) IN ('wfh', 'tour')
        AND (l.entity_id = ANY (v_wfh_ids) OR l.entity_id = ANY (v_tour_ids));
    END IF;

    IF v_has_email_outbox THEN
      EXECUTE $q$
        DELETE FROM indus_one.approval_email_outbox o
        WHERE lower(btrim(o.module_code)) IN ('wfh', 'tour')
          AND (o.entity_id = ANY ($1) OR o.entity_id = ANY ($2))
      $q$
      USING v_wfh_ids, v_tour_ids;
    END IF;

    IF v_has_notifications THEN
      DELETE FROM indus_one.notifications n
      WHERE (
          n.metadata ? 'entity_id'
          AND nullif(n.metadata->>'entity_id', '')::uuid IS NOT NULL
          AND (
            (n.metadata->>'entity_id')::uuid = ANY (v_wfh_ids)
            OR (n.metadata->>'entity_id')::uuid = ANY (v_tour_ids)
          )
        )
        OR (
          n.metadata ? 'request_id'
          AND nullif(n.metadata->>'request_id', '')::uuid IS NOT NULL
          AND (
            (n.metadata->>'request_id')::uuid = ANY (v_wfh_ids)
            OR (n.metadata->>'request_id')::uuid = ANY (v_tour_ids)
          )
        )
        OR (
          n.metadata ? 'wfh_request_id'
          AND nullif(n.metadata->>'wfh_request_id', '')::uuid IS NOT NULL
          AND (n.metadata->>'wfh_request_id')::uuid = ANY (v_wfh_ids)
        )
        OR (
          n.metadata ? 'tour_request_id'
          AND nullif(n.metadata->>'tour_request_id', '')::uuid IS NOT NULL
          AND (n.metadata->>'tour_request_id')::uuid = ANY (v_tour_ids)
        );
    END IF;

    IF v_has_wfh_marks AND coalesce(cardinality(v_wfh_ids), 0) > 0 THEN
      DELETE FROM indus_one.wfh_attendance_marks m
      WHERE m.wfh_request_id = ANY (v_wfh_ids);
    END IF;

    IF v_has_tour_marks AND coalesce(cardinality(v_tour_ids), 0) > 0 THEN
      DELETE FROM indus_one.admin_tour_attendance_marks m
      WHERE m.tour_request_id = ANY (v_tour_ids);
    END IF;

    IF coalesce(cardinality(v_wfh_ids), 0) > 0 THEN
      DELETE FROM indus_one.wfh_requests r
      WHERE r.id = ANY (v_wfh_ids);
      GET DIAGNOSTICS v_deleted_wfh = ROW_COUNT;
    END IF;

    IF coalesce(cardinality(v_tour_ids), 0) > 0 THEN
      DELETE FROM indus_one.tour_requests t
      WHERE t.id = ANY (v_tour_ids);
      GET DIAGNOSTICS v_deleted_lms_tour = ROW_COUNT;

      DELETE FROM indus_one.admin_tour_requests a
      WHERE a.id = ANY (v_tour_ids);
      GET DIAGNOSTICS v_deleted_admin_tour = ROW_COUNT;
    END IF;

    ALTER TABLE public.admin_attendance_register ENABLE TRIGGER USER;
    v_triggers_disabled := false;
  EXCEPTION
    WHEN OTHERS THEN
      IF v_triggers_disabled THEN
        ALTER TABLE public.admin_attendance_register ENABLE TRIGGER USER;
      END IF;
      RAISE;
  END;

  -- ---------------------------------------------------------------------------
  -- 4) Verify register marks unchanged
  -- ---------------------------------------------------------------------------
  SELECT md5(string_agg(
    concat_ws('|',
      reg.id::text,
      coalesce(reg.mark, ''),
      coalesce(reg.mark_source, ''),
      coalesce(reg.leave_request_id::text, ''),
      coalesce(reg.register_date::text, '')
    ),
    ',' ORDER BY reg.id
  ))
  INTO v_reg_mark_digest_after
  FROM public.admin_attendance_register reg
  WHERE public.emp_codes_match(reg.employee_code, v_emp_code);

  IF coalesce(v_reg_mark_digest_before, '') IS DISTINCT FROM coalesce(v_reg_mark_digest_after, '') THEN
    RAISE EXCEPTION
      'ABORT: Daily Attendance Register mark digest changed for %. before=% after=%',
      v_emp_code, v_reg_mark_digest_before, v_reg_mark_digest_after;
  END IF;

  SELECT count(*)::int INTO v_reg_orphan_links
  FROM public.admin_attendance_register reg
  WHERE public.emp_codes_match(reg.employee_code, v_emp_code)
    AND (
      reg.wfh_request_id = ANY (v_wfh_ids)
      OR reg.tour_request_id = ANY (v_tour_ids)
    );

  RAISE NOTICE '=== DELETE RESULT ===';
  RAISE NOTICE 'deleted wfh_requests: %', v_deleted_wfh;
  RAISE NOTICE 'deleted tour_requests (LMS): %', v_deleted_lms_tour;
  RAISE NOTICE 'deleted admin_tour_requests: %', v_deleted_admin_tour;
  RAISE NOTICE 'register mark digest after: % (unchanged OK)',
    coalesce(v_reg_mark_digest_after, '<none>');
  RAISE NOTICE 'register rows still pointing at deleted request ids (expect 0): %',
    v_reg_orphan_links;

  IF EXISTS (
    SELECT 1 FROM indus_one.wfh_requests r
    WHERE public.emp_codes_match(r.employee_code, v_emp_code)
       OR r.employee_master_id = v_master_id
       OR (v_user_id IS NOT NULL AND r.user_id = v_user_id)
  ) THEN
    RAISE EXCEPTION 'ABORT: residual wfh_requests remain for %.', v_emp_code;
  END IF;

  IF EXISTS (
    SELECT 1 FROM indus_one.admin_tour_requests a
    WHERE public.emp_codes_match(a.employee_code, v_emp_code)
       OR a.employee_master_id = v_master_id
       OR (v_user_id IS NOT NULL AND a.user_id = v_user_id)
  ) OR EXISTS (
    SELECT 1 FROM indus_one.tour_requests t
    WHERE public.emp_codes_match(t.employee_code, v_emp_code)
       OR (v_user_id IS NOT NULL AND t.user_id = v_user_id)
  ) THEN
    RAISE EXCEPTION 'ABORT: residual tour requests remain for %.', v_emp_code;
  END IF;

  RAISE NOTICE '=== SUCCESS (transaction still open) ===';
  RAISE NOTICE 'Review NOTICE output. Script defaults to ROLLBACK.';
  RAISE NOTICE 'To persist: change final ROLLBACK to COMMIT.';
END $$;

-- Optional verify (before COMMIT decision):
-- SELECT id, status, from_date, to_date FROM indus_one.wfh_requests
--  WHERE public.emp_codes_match(employee_code, '10377');
-- SELECT id, status, from_date, to_date FROM indus_one.admin_tour_requests
--  WHERE public.emp_codes_match(employee_code, '10377');
-- SELECT register_date, mark, mark_source, wfh_request_id, tour_request_id
--  FROM public.admin_attendance_register
--  WHERE public.emp_codes_match(employee_code, '10377')
--  ORDER BY register_date;

-- SAFETY DEFAULT: undo everything. Replace with COMMIT only after review.
ROLLBACK;
-- COMMIT;
