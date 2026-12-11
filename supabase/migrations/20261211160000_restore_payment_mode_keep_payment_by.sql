-- Fix mistaken rename of voucher.payment_mode → payment_by.
-- Restores Payment Mode (Cash/UPI/Bank/Other) and keeps Payment By as a separate optional people field.
--
-- Does NOT drop Payment By Master (petty_cash_payment_by).
-- Does NOT delete expense rows.
--
-- Rollback: supabase/rollbacks/20261211160000_restore_payment_mode_keep_payment_by_down.sql

-- 1) Ensure payment_by exists and is nullable (historical blank allowed).
ALTER TABLE public.petty_cash_voucher
  ADD COLUMN IF NOT EXISTS payment_by text;

ALTER TABLE public.petty_cash_voucher
  DROP CONSTRAINT IF EXISTS petty_cash_voucher_payment_by_not_blank;

-- Drop NOT NULL if present (renamed payment_mode carried NOT NULL onto payment_by).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'petty_cash_voucher'
      AND column_name = 'payment_by'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.petty_cash_voucher
      ALTER COLUMN payment_by DROP NOT NULL;
  END IF;
END $$;

-- 2) If payment_mode was renamed away, recreate it and recover values from payment_by when they look like modes.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'petty_cash_voucher' AND column_name = 'payment_mode'
  ) THEN
    ALTER TABLE public.petty_cash_voucher
      ADD COLUMN payment_mode text;

    -- Recover classic mode values that were moved into payment_by by the mistaken rename.
    UPDATE public.petty_cash_voucher v
    SET payment_mode = CASE lower(btrim(v.payment_by))
      WHEN 'cash'  THEN 'Cash'
      WHEN 'upi'   THEN 'UPI'
      WHEN 'bank'  THEN 'Bank'
      WHEN 'other' THEN 'Other'
      ELSE NULL
    END
    WHERE lower(btrim(COALESCE(v.payment_by, ''))) IN ('cash', 'upi', 'bank', 'other');

    -- Remaining blanks get a safe default so NOT NULL + check can be applied.
    UPDATE public.petty_cash_voucher
    SET payment_mode = 'Other'
    WHERE btrim(COALESCE(payment_mode, '')) = '';

    ALTER TABLE public.petty_cash_voucher
      ALTER COLUMN payment_mode SET NOT NULL;

    -- Clear payment_by when it only held a payment-mode label (those are not people).
    -- Safe now that payment_by is nullable.
    UPDATE public.petty_cash_voucher
    SET payment_by = NULL
    WHERE lower(btrim(COALESCE(payment_by, ''))) IN ('cash', 'upi', 'bank', 'other');
  END IF;
END $$;

-- 3) Also clear mode-labels from payment_by when payment_mode already exists
--    (partially applied runs / both columns present).
UPDATE public.petty_cash_voucher
SET payment_by = NULL
WHERE lower(btrim(COALESCE(payment_by, ''))) IN ('cash', 'upi', 'bank', 'other');

-- 4) Restore / ensure original Payment Mode check.
ALTER TABLE public.petty_cash_voucher
  DROP CONSTRAINT IF EXISTS petty_cash_voucher_payment_mode_check;

ALTER TABLE public.petty_cash_voucher
  DROP CONSTRAINT IF EXISTS petty_cash_voucher_payment_mode_not_blank;

UPDATE public.petty_cash_voucher SET payment_mode = 'Cash'  WHERE lower(btrim(payment_mode)) = 'cash';
UPDATE public.petty_cash_voucher SET payment_mode = 'UPI'   WHERE lower(btrim(payment_mode)) = 'upi';
UPDATE public.petty_cash_voucher SET payment_mode = 'Bank'  WHERE lower(btrim(payment_mode)) = 'bank';
UPDATE public.petty_cash_voucher SET payment_mode = 'Other' WHERE lower(btrim(payment_mode)) = 'other';

UPDATE public.petty_cash_voucher
SET payment_mode = 'Other'
WHERE payment_mode IS NOT NULL
  AND payment_mode NOT IN ('Cash', 'UPI', 'Bank', 'Other');

-- Ensure NOT NULL on payment_mode if the column exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'petty_cash_voucher' AND column_name = 'payment_mode'
  ) THEN
    UPDATE public.petty_cash_voucher
    SET payment_mode = 'Other'
    WHERE btrim(COALESCE(payment_mode, '')) = '';

    ALTER TABLE public.petty_cash_voucher
      ALTER COLUMN payment_mode SET NOT NULL;
  END IF;
END $$;

ALTER TABLE public.petty_cash_voucher
  ADD CONSTRAINT petty_cash_voucher_payment_mode_check
  CHECK (payment_mode IN ('Cash', 'UPI', 'Bank', 'Other'));

COMMENT ON COLUMN public.petty_cash_voucher.payment_mode IS
  'Payment Mode: Cash, UPI, Bank, or Other. Unchanged original field — independent of Payment By.';

COMMENT ON COLUMN public.petty_cash_voucher.payment_by IS
  'Optional Payment By person name from Payment By Master. May be blank on historical expenses.';

-- 5) Keep Payment By Master; remove method-like seeds if any leaked in.
DELETE FROM public.petty_cash_payment_by
WHERE lower(btrim(name)) IN (
  'cash', 'upi', 'bank', 'other', 'bank transfer', 'cheque', 'neft', 'rtgs', 'card'
);

-- 6) Ensure mistaken Payment Mode master table stays gone (column payment_mode remains).
-- DROP TRIGGER ... ON table fails with 42P01 if the table is already absent, so guard it.
DO $$
BEGIN
  IF to_regclass('public.petty_cash_payment_mode') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_petty_cash_payment_mode_before_write ON public.petty_cash_payment_mode;
    DROP TABLE IF EXISTS public.petty_cash_payment_mode CASCADE;
  END IF;
  DROP FUNCTION IF EXISTS public.petty_cash_payment_mode_before_write();
END $$;
