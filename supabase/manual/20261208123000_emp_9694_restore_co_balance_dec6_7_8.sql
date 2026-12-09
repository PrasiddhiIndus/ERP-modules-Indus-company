-- ONE-OFF / MANUAL ONLY — emp 9694
-- Restore C/O balance consumed on 2026-12-06, 2026-12-07, and 2026-12-08.
--
-- Context:
--   Manual Daily Attendance corrections removed CO on 6–8 Dec. Leave marks may
--   already be reverted. C/O ledger deduct rows can remain open when restore was
--   called with the wrong idempotency key (register UUID vs leave-apply NULL key),
--   or when the register row was already gone / rewritten before restore ran.
--
-- This script:
--   * Identifies open deducts (deduct amount > restore amount) for 6–8 only
--   * Restores against the same credit_id / earned_date that was consumed
--   * Writes audit rows (entry_type = 'restore') — never deletes history
--   * Is idempotent (re-run safe; will not double-credit)
--   * Does NOT modify attendance register, leave requests, other employees,
--     salary, or unrelated payroll logic
--
-- Run in Supabase SQL editor (service role). Review NOTICE + result grids, then COMMIT.
-- Prefer this over 20261208120000_…_dec7_8.sql (that file only covered 7–8).

BEGIN;

-- =============================================================================
-- 0) Inspect: open deducts + linked earned dates
-- =============================================================================
DO $$
DECLARE
  v_emp text := '9694';
  v_d6 date := DATE '2026-12-06';
  v_d7 date := DATE '2026-12-07';
  v_d8 date := DATE '2026-12-08';
  v_row record;
  v_before numeric;
BEGIN
  v_before := indus_one.get_comp_off_available_balance(v_emp, NULL);
  RAISE NOTICE '=== BEFORE available C/O balance for %: % ===', v_emp, v_before;

  RAISE NOTICE '--- Current attendance 6–8 (untouched by this script) ---';
  FOR v_row IN
    SELECT register_date, mark, mark_source
    FROM public.admin_attendance_register
    WHERE indus_one.leave_attendance_norm_code(employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND register_date IN (v_d6, v_d7, v_d8)
    ORDER BY register_date
  LOOP
    RAISE NOTICE 'register % → mark=% source=%',
      v_row.register_date, v_row.mark, v_row.mark_source;
  END LOOP;

  RAISE NOTICE '--- Open C/O deducts for 6–8 (net > 0) + earned dates ---';
  FOR v_row IN
    SELECT
      d.consumption_date,
      d.credit_id,
      c.earned_date,
      c.status AS credit_status,
      c.credit_amount,
      c.consumed_amount,
      c.remaining_amount,
      sum(CASE WHEN d.entry_type = 'deduct' THEN d.amount ELSE 0 END) AS deducted,
      sum(CASE WHEN d.entry_type = 'restore' THEN d.amount ELSE 0 END) AS restored,
      sum(CASE WHEN d.entry_type = 'deduct' THEN d.amount ELSE 0 END)
        - sum(CASE WHEN d.entry_type = 'restore' THEN d.amount ELSE 0 END) AS open_amount
    FROM indus_one.comp_off_deductions d
    JOIN indus_one.comp_off_credits c ON c.id = d.credit_id
    WHERE indus_one.leave_attendance_norm_code(d.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND d.consumption_date IN (v_d6, v_d7, v_d8)
    GROUP BY
      d.consumption_date, d.credit_id, c.earned_date, c.status,
      c.credit_amount, c.consumed_amount, c.remaining_amount
    HAVING
      sum(CASE WHEN d.entry_type = 'deduct' THEN d.amount ELSE 0 END)
        - sum(CASE WHEN d.entry_type = 'restore' THEN d.amount ELSE 0 END) > 0
    ORDER BY d.consumption_date, c.earned_date
  LOOP
    RAISE NOTICE
      'OPEN consume % → credit % earned % status=% open=% (deducted=% restored=% consumed_on_credit=%)',
      v_row.consumption_date,
      v_row.credit_id,
      v_row.earned_date,
      v_row.credit_status,
      v_row.open_amount,
      v_row.deducted,
      v_row.restored,
      v_row.consumed_amount;
  END LOOP;
END;
$$;

-- =============================================================================
-- 1) Restore open deducts for 6–8 only (idempotent, audit-preserving)
-- =============================================================================
DO $$
DECLARE
  v_emp text := '9694';
  v_d6 date := DATE '2026-12-06';
  v_d7 date := DATE '2026-12-07';
  v_d8 date := DATE '2026-12-08';
  v_open record;
  v_deduct indus_one.comp_off_deductions%ROWTYPE;
  v_restore_key text;
  v_reg_id uuid;
  v_to_restore numeric;
  v_restored_total numeric := 0;
  v_n int := 0;
  v_already_restored_for_deduct boolean;
BEGIN
  -- Prefer the existing restore RPC when the deduct row's own key maps cleanly.
  -- Fall back to credit-level net restore so leave-apply NULL keys and UUID keys
  -- both get closed without double-counting.
  FOR v_deduct IN
    SELECT d.*
    FROM indus_one.comp_off_deductions d
    WHERE indus_one.leave_attendance_norm_code(d.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND d.consumption_date IN (v_d6, v_d7, v_d8)
      AND d.entry_type = 'deduct'
    ORDER BY d.consumption_date, d.created_at NULLS LAST, d.id
  LOOP
    -- Skip deducts that already have a matching :restore for their exact key,
    -- or whose net for (credit_id, consumption_date) is already closed.
    v_already_restored_for_deduct := EXISTS (
      SELECT 1
      FROM indus_one.comp_off_deductions r
      WHERE r.entry_type = 'restore'
        AND r.idempotency_key = regexp_replace(v_deduct.idempotency_key, ':deduct$', ':restore')
    );
    IF v_already_restored_for_deduct THEN
      RAISE NOTICE 'SKIP deduct already has paired restore: %', v_deduct.idempotency_key;
      CONTINUE;
    END IF;

    -- Also skip when this credit+date is already net-closed (restore via other key).
    IF NOT EXISTS (
      SELECT 1
      FROM (
        SELECT
          sum(CASE WHEN x.entry_type = 'deduct' THEN x.amount ELSE 0 END)
            - sum(CASE WHEN x.entry_type = 'restore' THEN x.amount ELSE 0 END) AS open_amount
        FROM indus_one.comp_off_deductions x
        WHERE indus_one.leave_attendance_norm_code(x.employee_code)
                = indus_one.leave_attendance_norm_code(v_emp)
          AND x.consumption_date = v_deduct.consumption_date
          AND x.credit_id = v_deduct.credit_id
      ) n
      WHERE n.open_amount > 0
    ) THEN
      RAISE NOTICE 'SKIP net already closed: consume % credit %',
        v_deduct.consumption_date, v_deduct.credit_id;
      CONTINUE;
    END IF;

    -- Try canonical restore (uses register_id from the deduct row itself).
    PERFORM indus_one.comp_off_restore_for_co_unmark(
      v_deduct.employee_code,
      v_deduct.consumption_date,
      v_deduct.register_id
    );

    -- If the RPC restored via its reconstructed key, the matching restore now exists.
    IF EXISTS (
      SELECT 1
      FROM indus_one.comp_off_deductions r
      WHERE r.entry_type = 'restore'
        AND r.idempotency_key = regexp_replace(v_deduct.idempotency_key, ':deduct$', ':restore')
    ) THEN
      v_n := v_n + 1;
      v_restored_total := v_restored_total + coalesce(v_deduct.amount, 0);
      RAISE NOTICE 'Restored via RPC: consume % amount % credit % key %',
        v_deduct.consumption_date, v_deduct.amount, v_deduct.credit_id, v_deduct.idempotency_key;
      CONTINUE;
    END IF;

    -- Fallback: RPC key mismatch (e.g. employee_code casing / alternate key form).
    -- Restore against THIS deduct's idempotency_key so we never invent a second open.
    v_restore_key := regexp_replace(v_deduct.idempotency_key, ':deduct$', ':restore');
    IF v_restore_key IS NULL OR v_restore_key = v_deduct.idempotency_key THEN
      v_restore_key :=
        'manual|' || upper(btrim(v_emp)) || '|'
        || v_deduct.consumption_date::text || '|'
        || v_deduct.id::text || ':restore';
    END IF;

    IF EXISTS (
      SELECT 1 FROM indus_one.comp_off_deductions r WHERE r.idempotency_key = v_restore_key
    ) THEN
      RAISE NOTICE 'SKIP already restored key %', v_restore_key;
      CONTINUE;
    END IF;

    -- Cap restore to remaining open net for this credit+date (prevents over-restore
    -- when multiple deduct rows share a date but some already restored via other keys).
    SELECT greatest(
      coalesce(
        sum(CASE WHEN x.entry_type = 'deduct' THEN x.amount ELSE 0 END)
          - sum(CASE WHEN x.entry_type = 'restore' THEN x.amount ELSE 0 END),
        0
      ),
      0
    )
    INTO v_to_restore
    FROM indus_one.comp_off_deductions x
    WHERE indus_one.leave_attendance_norm_code(x.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND x.consumption_date = v_deduct.consumption_date
      AND x.credit_id = v_deduct.credit_id;

    IF v_to_restore IS NULL OR v_to_restore <= 0 THEN
      RAISE NOTICE 'SKIP no open amount for consume % credit %',
        v_deduct.consumption_date, v_deduct.credit_id;
      CONTINUE;
    END IF;

    -- Restore at most this deduct's amount (and never more than remaining open).
    v_to_restore := least(v_to_restore, coalesce(v_deduct.amount, 0));
    IF v_to_restore <= 0 THEN
      CONTINUE;
    END IF;

    UPDATE indus_one.comp_off_credits c
    SET
      consumed_amount = greatest(coalesce(c.consumed_amount, 0) - v_to_restore, 0),
      updated_at = now()
    WHERE c.id = v_deduct.credit_id;

    v_reg_id := v_deduct.register_id;
    IF v_reg_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.admin_attendance_register r WHERE r.id = v_reg_id
    ) THEN
      v_reg_id := NULL; -- avoid FK 23503; keep audit without dead register_id
    END IF;

    INSERT INTO indus_one.comp_off_deductions (
      employee_code, consumption_date, register_id, credit_id, amount, entry_type, idempotency_key
    ) VALUES (
      upper(btrim(v_deduct.employee_code)),
      v_deduct.consumption_date,
      v_reg_id,
      v_deduct.credit_id,
      v_to_restore,
      'restore',
      v_restore_key
    );

    PERFORM indus_one.comp_off_refresh_credit_status(v_deduct.credit_id);

    v_n := v_n + 1;
    v_restored_total := v_restored_total + v_to_restore;
    RAISE NOTICE 'Restored via fallback: consume % amount % credit % → key %',
      v_deduct.consumption_date, v_to_restore, v_deduct.credit_id, v_restore_key;
  END LOOP;

  -- Safety net: any credit still with net open on 6–8 after per-deduct pass
  -- (e.g. restores that used a different key than the deduct's :deduct → :restore).
  FOR v_open IN
    SELECT
      d.consumption_date,
      d.credit_id,
      c.earned_date,
      (
        sum(CASE WHEN d.entry_type = 'deduct' THEN d.amount ELSE 0 END)
        - sum(CASE WHEN d.entry_type = 'restore' THEN d.amount ELSE 0 END)
      ) AS open_amount
    FROM indus_one.comp_off_deductions d
    JOIN indus_one.comp_off_credits c ON c.id = d.credit_id
    WHERE indus_one.leave_attendance_norm_code(d.employee_code)
            = indus_one.leave_attendance_norm_code(v_emp)
      AND d.consumption_date IN (v_d6, v_d7, v_d8)
    GROUP BY d.consumption_date, d.credit_id, c.earned_date
    HAVING
      sum(CASE WHEN d.entry_type = 'deduct' THEN d.amount ELSE 0 END)
        - sum(CASE WHEN d.entry_type = 'restore' THEN d.amount ELSE 0 END) > 0
  LOOP
    v_to_restore := v_open.open_amount;
    v_restore_key :=
      'manual-net|' || upper(btrim(v_emp)) || '|'
      || v_open.consumption_date::text || '|'
      || v_open.credit_id::text || ':restore';

    IF EXISTS (
      SELECT 1 FROM indus_one.comp_off_deductions r WHERE r.idempotency_key = v_restore_key
    ) THEN
      RAISE NOTICE 'SKIP net-open already keyed %', v_restore_key;
      CONTINUE;
    END IF;

    UPDATE indus_one.comp_off_credits c
    SET
      consumed_amount = greatest(coalesce(c.consumed_amount, 0) - v_to_restore, 0),
      updated_at = now()
    WHERE c.id = v_open.credit_id;

    INSERT INTO indus_one.comp_off_deductions (
      employee_code, consumption_date, register_id, credit_id, amount, entry_type, idempotency_key
    ) VALUES (
      upper(btrim(v_emp)),
      v_open.consumption_date,
      NULL,
      v_open.credit_id,
      v_to_restore,
      'restore',
      v_restore_key
    );

    PERFORM indus_one.comp_off_refresh_credit_status(v_open.credit_id);

    v_n := v_n + 1;
    v_restored_total := v_restored_total + v_to_restore;
    RAISE NOTICE 'Restored net-open: consume % earned % amount % credit %',
      v_open.consumption_date, v_open.earned_date, v_to_restore, v_open.credit_id;
  END LOOP;

  RAISE NOTICE '=== Restore complete: % operation(s), total amount % ===', v_n, v_restored_total;
  RAISE NOTICE '=== AFTER available C/O balance for %: % ===',
    v_emp, indus_one.get_comp_off_available_balance(v_emp, NULL);
END;
$$;

-- =============================================================================
-- 2) Verify grids (attendance untouched)
-- =============================================================================

-- A) Ledger for 6–8: every entry + earned date
SELECT
  d.consumption_date,
  d.entry_type,
  d.amount,
  d.credit_id,
  c.earned_date,
  c.status AS credit_status,
  c.consumed_amount,
  c.remaining_amount,
  d.idempotency_key
FROM indus_one.comp_off_deductions d
JOIN indus_one.comp_off_credits c ON c.id = d.credit_id
WHERE indus_one.leave_attendance_norm_code(d.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND d.consumption_date IN (DATE '2026-12-06', DATE '2026-12-07', DATE '2026-12-08')
ORDER BY d.consumption_date, d.entry_type, d.idempotency_key;

-- B) Net by consumption_date + earned_date (expect open_amount = 0)
SELECT
  d.consumption_date,
  c.earned_date,
  sum(CASE WHEN d.entry_type = 'deduct' THEN d.amount ELSE 0 END) AS deducted,
  sum(CASE WHEN d.entry_type = 'restore' THEN d.amount ELSE 0 END) AS restored,
  sum(CASE WHEN d.entry_type = 'deduct' THEN d.amount ELSE 0 END)
    - sum(CASE WHEN d.entry_type = 'restore' THEN d.amount ELSE 0 END) AS open_amount
FROM indus_one.comp_off_deductions d
JOIN indus_one.comp_off_credits c ON c.id = d.credit_id
WHERE indus_one.leave_attendance_norm_code(d.employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND d.consumption_date IN (DATE '2026-12-06', DATE '2026-12-07', DATE '2026-12-08')
GROUP BY d.consumption_date, c.earned_date
ORDER BY d.consumption_date, c.earned_date;

-- C) Credits touched by 6–8 (earned-date view)
SELECT
  c.earned_date,
  c.status,
  c.credit_amount,
  c.consumed_amount,
  c.remaining_amount,
  c.expiry_date
FROM indus_one.comp_off_credits c
WHERE c.id IN (
  SELECT DISTINCT d.credit_id
  FROM indus_one.comp_off_deductions d
  WHERE indus_one.leave_attendance_norm_code(d.employee_code)
          = indus_one.leave_attendance_norm_code('9694')
    AND d.consumption_date IN (DATE '2026-12-06', DATE '2026-12-07', DATE '2026-12-08')
)
ORDER BY c.earned_date;

-- D) Available balance
SELECT indus_one.get_comp_off_available_balance('9694', NULL) AS co_available;

-- E) Confirm attendance for 6–8 was NOT modified by this script
SELECT register_date, mark, mark_source, leave_request_id
FROM public.admin_attendance_register
WHERE indus_one.leave_attendance_norm_code(employee_code)
        = indus_one.leave_attendance_norm_code('9694')
  AND register_date BETWEEN DATE '2026-12-06' AND DATE '2026-12-08'
ORDER BY register_date;

COMMIT;
-- If open_amount is not 0 or attendance looks wrong, run ROLLBACK instead
-- (re-run from BEGIN with COMMIT commented out while testing).
