-- ONE-OFF / MANUAL ONLY — emp 9694
-- Restore the expired 1-day C/O credit earned on 2026-10-04.
--
-- Why this is needed:
--   Employee Master "C/O expires" was unchecked (co.expiry_mode = never).
--   indus_one.comp_off_resync_expiry only updates status IN ('available','partial')
--   with expiry_date >= today — it does NOT revive already-expired credits.
--   Earned 04-Oct-2026 + 2 months ⇒ expiry ~04-Dec-2026; as of 08-Dec that
--   credit is status=expired and no longer in Available to Apply.
--
-- This script:
--   * Verifies the existing credit (no INSERT / no duplicate)
--   * Extends expiry to never (9999-12-31) to match the unticked checkbox
--   * Refreshes status → available (or partial if any consumed)
--   * Ensures employee co.expiry_mode = never so the expiry job will not re-expire it
--   * Does NOT touch attendance, leave, other employees, or salary
--
-- Run in Supabase SQL editor (service role). Review NOTICE + grids, then COMMIT.

BEGIN;

-- =============================================================================
-- 0) Verify current state
-- =============================================================================
DO $$
DECLARE
  v_emp text := '9694';
  v_earned date := DATE '2026-10-04';
  v_row record;
  v_before numeric;
  v_n int := 0;
  v_co_expires boolean;
BEGIN
  v_before := indus_one.get_comp_off_available_balance(v_emp, NULL);
  v_co_expires := public.admin_rule_co_expires(v_emp, (now() AT TIME ZONE 'Asia/Kolkata')::date);

  RAISE NOTICE '=== BEFORE available C/O for %: % ===', v_emp, v_before;
  RAISE NOTICE '=== Employee C/O expires flag (true=months, false=never): % ===', v_co_expires;

  FOR v_row IN
    SELECT
      c.id,
      c.earned_date,
      c.credit_amount,
      c.consumed_amount,
      c.remaining_amount,
      c.expiry_date,
      c.status,
      c.source_type
    FROM indus_one.comp_off_credits c
    WHERE indus_one.leave_attendance_norm_code(c.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND c.earned_date = v_earned
    ORDER BY c.created_at NULLS LAST, c.id
  LOOP
    v_n := v_n + 1;
    RAISE NOTICE
      'CREDIT id=% earned=% amount=% consumed=% remaining=% expiry=% status=% source=%',
      v_row.id,
      v_row.earned_date,
      v_row.credit_amount,
      v_row.consumed_amount,
      v_row.remaining_amount,
      v_row.expiry_date,
      v_row.status,
      v_row.source_type;
  END LOOP;

  IF v_n = 0 THEN
    RAISE EXCEPTION
      'No C/O credit found for emp % earned %. Aborting — will not invent a new credit.',
      v_emp, v_earned;
  END IF;
END;
$$;

-- =============================================================================
-- 1) Ensure employee never-expires flag (matches unchecked "C/O expires")
-- =============================================================================
DO $$
DECLARE
  v_emp text := '9694';
  v_label text;
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  -- Only set never if not already never (idempotent; no other employees).
  IF public.admin_rule_co_expires(v_emp, v_today) THEN
    SELECT coalesce(nullif(btrim(m.full_name), ''), v_emp) || ' (' || v_emp || ')'
    INTO v_label
    FROM public.admin_ifsp_employee_master m
    WHERE indus_one.leave_attendance_norm_code(m.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
    LIMIT 1;

    IF v_label IS NULL THEN
      v_label := v_emp || ' (' || v_emp || ')';
    END IF;

    -- ticked=false → value "never" (see admin_employee_attendance_flags_save)
    PERFORM public.admin_employee_flag_apply(
      'co.expiry_mode',
      indus_one.comp_off_norm_emp(v_emp),
      v_label,
      false,                 -- unticked → never expire
      '"never"'::jsonb,
      '"months"'::jsonb
    );
    RAISE NOTICE 'Set co.expiry_mode = never for %', v_emp;
  ELSE
    RAISE NOTICE 'co.expiry_mode already never for % — left unchanged', v_emp;
  END IF;
END;
$$;

-- =============================================================================
-- 2) Revive the 2026-10-04 credit(s) that still have remaining balance
--    Update in place — never INSERT a second credit for the same earn.
-- =============================================================================
DO $$
DECLARE
  v_emp text := '9694';
  v_earned date := DATE '2026-10-04';
  v_credit record;
  v_restored int := 0;
  v_new_status text;
BEGIN
  FOR v_credit IN
    SELECT c.id, c.status, c.credit_amount, c.consumed_amount, c.remaining_amount, c.expiry_date
    FROM indus_one.comp_off_credits c
    WHERE indus_one.leave_attendance_norm_code(c.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND c.earned_date = v_earned
      AND c.status IS DISTINCT FROM 'revoked'
      AND coalesce(c.remaining_amount, 0) > 0
    ORDER BY c.created_at NULLS LAST, c.id
    FOR UPDATE
  LOOP
    -- Already usable and never-expiring → skip (idempotent re-run)
    IF v_credit.status IN ('available', 'partial')
       AND v_credit.expiry_date = DATE '9999-12-31' THEN
      RAISE NOTICE 'SKIP already available/never-expire credit %', v_credit.id;
      CONTINUE;
    END IF;

    UPDATE indus_one.comp_off_credits c
    SET
      expiry_date = DATE '9999-12-31',
      updated_at = now()
    WHERE c.id = v_credit.id;

    -- Recompute status from remaining / expiry (will not re-expire: expiry is far future)
    PERFORM indus_one.comp_off_refresh_credit_status(v_credit.id);

    SELECT c.status INTO v_new_status
    FROM indus_one.comp_off_credits c
    WHERE c.id = v_credit.id;

    v_restored := v_restored + 1;
    RAISE NOTICE
      'Restored credit %: remaining=% status % → % expiry → 9999-12-31',
      v_credit.id,
      v_credit.remaining_amount,
      v_credit.status,
      v_new_status;
  END LOOP;

  IF v_restored = 0 THEN
    -- Distinguish "already good" vs "nothing left to restore"
    IF EXISTS (
      SELECT 1
      FROM indus_one.comp_off_credits c
      WHERE indus_one.leave_attendance_norm_code(c.employee_code)
              = indus_one.leave_attendance_norm_code(v_emp)
        AND c.earned_date = v_earned
        AND c.status IN ('available', 'partial')
        AND c.expiry_date = DATE '9999-12-31'
        AND coalesce(c.remaining_amount, 0) > 0
    ) THEN
      RAISE NOTICE 'No update needed — Oct-4 credit already Available with never-expiry.';
    ELSE
      RAISE EXCEPTION
        'Could not restore: no non-revoked credit with remaining > 0 for emp % earned %. Check verify grid.',
        v_emp, v_earned;
    END IF;
  END IF;

  RAISE NOTICE '=== AFTER available C/O for %: % ===',
    v_emp, indus_one.get_comp_off_available_balance(v_emp, NULL);
END;
$$;

-- =============================================================================
-- 3) Verify grids
-- =============================================================================

-- A) The Oct-4 credit row (expect status available/partial, expiry 9999-12-31)
SELECT
  c.id,
  c.employee_code,
  c.earned_date,
  c.credit_amount,
  c.consumed_amount,
  c.remaining_amount,
  c.expiry_date,
  c.status,
  c.source_type,
  CASE
    WHEN c.status = 'revoked' THEN 'Revoked'
    WHEN c.status = 'expired'
      OR (c.remaining_amount > 0 AND c.expiry_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
          AND c.status IS DISTINCT FROM 'consumed')
      THEN 'Expired'
    WHEN c.status = 'consumed' OR c.remaining_amount <= 0 THEN 'Used'
    ELSE 'Available'
  END AS display_status
FROM indus_one.comp_off_credits c
WHERE indus_one.leave_attendance_norm_code(c.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND c.earned_date = DATE '2026-10-04'
ORDER BY c.created_at NULLS LAST, c.id;

-- B) Available balance (should include the restored 1 day if remaining was 1)
SELECT indus_one.get_comp_off_available_balance('9694', NULL) AS co_available;

-- C) Ledger display via RPC (Earned / Available to Apply view)
SELECT *
FROM indus_one.fetch_comp_off_credit_ledger('9694', 2026)
WHERE earned_date = DATE '2026-10-04';

-- D) Monthly summary Oct 2026 — earned / used / expired / available for this emp
SELECT employee_code, month_key, earned, used, expired, available, remaining
FROM indus_one.fetch_comp_off_monthly_summary(2026)
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND month_key = '2026-10';

-- E) Confirm no duplicate credits invented for that earn date
SELECT count(*) AS credit_rows_for_oct4,
       sum(credit_amount) AS total_earned,
       sum(remaining_amount) FILTER (
         WHERE status IN ('available', 'partial') AND expiry_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date
       ) AS available_remaining
FROM indus_one.comp_off_credits c
WHERE indus_one.leave_attendance_norm_code(c.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND c.earned_date = DATE '2026-10-04';

-- F) Employee flag
SELECT public.admin_rule_co_expires('9694', current_date) AS co_expires_still_months;

COMMIT;
-- If display_status is not Available or co_available did not rise, ROLLBACK instead.
