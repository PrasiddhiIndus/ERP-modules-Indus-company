-- Payment By Master: link selected people to Employee Master (no duplicate employee records).
-- voucher.payment_by remains text (person name at save time) for historical stability.
-- voucher.payment_mode is unchanged.
--
-- Rollback: supabase/rollbacks/20261211170000_petty_cash_payment_by_employee_link_down.sql

ALTER TABLE public.petty_cash_payment_by
  ADD COLUMN IF NOT EXISTS employee_master_id bigint;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_petty_cash_payment_by_employee_master'
  ) THEN
    ALTER TABLE public.petty_cash_payment_by
      ADD CONSTRAINT fk_petty_cash_payment_by_employee_master
      FOREIGN KEY (employee_master_id)
      REFERENCES public.admin_ifsp_employee_master(id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_petty_cash_payment_by_employee_master
  ON public.petty_cash_payment_by (employee_master_id)
  WHERE employee_master_id IS NOT NULL;

COMMENT ON COLUMN public.petty_cash_payment_by.employee_master_id IS
  'Optional link to Employee Master. Name is copied for display; employee data is not duplicated.';

COMMENT ON TABLE public.petty_cash_payment_by IS
  'Payment By Master — selected Employee Master people available on Daily Expense Entry. Names only in UI; payment_mode is separate.';
