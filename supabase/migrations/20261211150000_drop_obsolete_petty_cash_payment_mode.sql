-- Cleanup: remove obsolete Payment Mode *Master table* only (petty_cash_payment_mode).
-- Does NOT drop or alter voucher.payment_mode (Cash/UPI/Bank/Other column).
-- Does NOT touch Payment By Master (petty_cash_payment_by) or voucher.payment_by.
--
-- Rollback: supabase/rollbacks/20261211150000_drop_obsolete_petty_cash_payment_mode_down.sql

-- DROP POLICY/TRIGGER ... ON table fails with 42P01 if the table is already absent.
DO $$
BEGIN
  IF to_regclass('public.petty_cash_payment_mode') IS NOT NULL THEN
    DROP POLICY IF EXISTS petty_cash_payment_mode_select ON public.petty_cash_payment_mode;
    DROP POLICY IF EXISTS petty_cash_payment_mode_insert ON public.petty_cash_payment_mode;
    DROP POLICY IF EXISTS petty_cash_payment_mode_update ON public.petty_cash_payment_mode;
    DROP POLICY IF EXISTS petty_cash_payment_mode_delete ON public.petty_cash_payment_mode;
    DROP TRIGGER IF EXISTS trg_petty_cash_payment_mode_before_write ON public.petty_cash_payment_mode;
    DROP TABLE IF EXISTS public.petty_cash_payment_mode CASCADE;
  END IF;
  DROP FUNCTION IF EXISTS public.petty_cash_payment_mode_before_write();
END $$;

DROP INDEX IF EXISTS public.uq_petty_cash_payment_mode_name;

COMMENT ON TABLE public.petty_cash_payment_by IS
  'Petty Cash Payment By Master — people names for the Payment By field. Independent of voucher.payment_mode (Cash/UPI/Bank/Other).';
