-- Rollback Payment By Master additions only. Does not touch payment_mode.

DROP TRIGGER IF EXISTS trg_petty_cash_payment_by_before_write ON public.petty_cash_payment_by;
DROP FUNCTION IF EXISTS public.petty_cash_payment_by_before_write();
DROP TABLE IF EXISTS public.petty_cash_payment_by CASCADE;

ALTER TABLE public.petty_cash_voucher
  DROP COLUMN IF EXISTS payment_by;
