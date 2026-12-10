-- Rollback contact_num on petty cash vendors.

ALTER TABLE public.petty_cash_vendor
  DROP COLUMN IF EXISTS contact_num;
