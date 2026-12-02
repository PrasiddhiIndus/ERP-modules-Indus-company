-- ONE-OFF / MANUAL ONLY — Ayush Pandey (emp 9563), Projects
-- Withdraw approved leave covering:
--   2026-11-18, 2026-11-19 (PL)
--   2026-11-21, 2026-11-22 (CL, incl. Sunday sandwich)
--   2026-11-23, 2026-11-24 (CL)
--
-- Live check constraints (as of 2026-11-30):
--   status IN ('pending','approved','rejected','cancelled')  -- no 'withdrawn'
--   overall_status IN ('PENDING','APPROVED','REJECTED')
-- Indus One withdraw display: status cancelled + overall REJECTED with L1/L2 APPROVED.
-- Restores balance via existing approved→rejected/cancelled trigger.
-- Does NOT change the Indus One 3-day withdraw rule for anyone else.

DO $$
DECLARE
  v_ids uuid[] := ARRAY[
    'd0bb01b7-cdd4-44b9-8cfa-a1b4e768ab93'::uuid, -- PL 18–19
    '12140935-5c99-4536-aafb-924863b69ead'::uuid, -- CL 21 (+ sandwich 22)
    '72d992d4-5371-4d93-b2e0-e19fbdbf97b8'::uuid  -- CL 23–24
  ];
  v_updated int;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM indus_one.admin_leave_requests r
    WHERE r.id = ANY (v_ids)
      AND r.employee_code = '9563'
  ) THEN
    RAISE EXCEPTION 'Expected Ayush 9563 leave rows not found — aborting.';
  END IF;

  UPDATE indus_one.admin_leave_requests r
  SET
    status = 'cancelled',
    overall_status = 'REJECTED',
    decided_at = coalesce(r.decided_at, now()),
    remarks = coalesce(nullif(btrim(r.remarks), ''), '')
      || CASE WHEN coalesce(nullif(btrim(r.remarks), ''), '') = '' THEN '' ELSE E'\n' END
      || 'Admin one-off withdraw 2026-11-30: restore Nov leave (app 3-day rule blocked employee withdraw).',
    updated_at = now()
  WHERE r.id = ANY (v_ids)
    AND r.employee_code = '9563'
    AND lower(btrim(coalesce(r.status, ''))) = 'approved';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RAISE NOTICE 'admin_leave_requests cancelled/withdrawn: %', v_updated;

  UPDATE indus_one.leave_requests lr
  SET
    status = 'cancelled',
    overall_status = 'REJECTED',
    decided_at = coalesce(lr.decided_at, now()),
    updated_at = now()
  WHERE lr.id = ANY (v_ids)
    AND lower(btrim(coalesce(lr.status, ''))) = 'approved';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RAISE NOTICE 'leave_requests cancelled/withdrawn: %', v_updated;

  -- Register cells that leave-revert may skip (manual / unlinked PL on 18–19).
  DELETE FROM public.admin_attendance_register r
  WHERE r.employee_code = '9563'
    AND r.register_date IN (DATE '2026-11-18', DATE '2026-11-19', DATE '2026-11-21')
    AND upper(btrim(coalesce(r.mark, ''))) IN ('PL', 'CL');

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RAISE NOTICE 'cleared orphan PL/CL register rows: %', v_updated;
END;
$$;
