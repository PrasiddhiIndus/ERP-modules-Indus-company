-- Remove Employee Master link from Payment By Master (keeps name rows).

DROP INDEX IF EXISTS public.uq_petty_cash_payment_by_employee_master;

ALTER TABLE public.petty_cash_payment_by
  DROP CONSTRAINT IF EXISTS fk_petty_cash_payment_by_employee_master;

ALTER TABLE public.petty_cash_payment_by
  DROP COLUMN IF EXISTS employee_master_id;
