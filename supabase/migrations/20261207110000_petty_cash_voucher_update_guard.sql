-- Petty Cash: allow master managers to update vouchers safely.
-- Keeps voucher_no / created_by / created_at immutable and trims free-text fields.
-- RLS already limits UPDATE to current_user_can_manage_petty_cash_masters().
--
-- Rollback: supabase/rollbacks/20261207110000_petty_cash_voucher_update_guard_down.sql

CREATE OR REPLACE FUNCTION public.petty_cash_voucher_before_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Identity fields stay fixed for audit trail / voucher numbering.
  NEW.voucher_no := OLD.voucher_no;
  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;

  NEW.description := btrim(NEW.description);
  NEW.paid_to := btrim(NEW.paid_to);
  NEW.expense_category_name := btrim(NEW.expense_category_name);
  IF NEW.remarks IS NOT NULL THEN
    NEW.remarks := nullif(btrim(NEW.remarks), '');
  END IF;
  IF NEW.attachments IS NULL THEN
    NEW.attachments := COALESCE(OLD.attachments, '[]'::jsonb);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_petty_cash_voucher_before_update ON public.petty_cash_voucher;
CREATE TRIGGER trg_petty_cash_voucher_before_update
  BEFORE UPDATE ON public.petty_cash_voucher
  FOR EACH ROW EXECUTE FUNCTION public.petty_cash_voucher_before_update();

COMMENT ON FUNCTION public.petty_cash_voucher_before_update() IS
  'Petty Cash voucher edits: trim text fields; never change voucher_no, created_by, or created_at.';
