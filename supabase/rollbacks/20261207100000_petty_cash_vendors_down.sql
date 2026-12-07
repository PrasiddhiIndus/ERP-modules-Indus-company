-- Rollback petty cash vendor master (voucher paid_to text is unchanged).

DROP TRIGGER IF EXISTS trg_petty_cash_vendor_before_write ON public.petty_cash_vendor;
DROP FUNCTION IF EXISTS public.petty_cash_vendor_before_write();
DROP TABLE IF EXISTS public.petty_cash_vendor CASCADE;

COMMENT ON FUNCTION public.current_user_can_manage_petty_cash_masters() IS
  'True when the caller may add / edit / delete Petty Cash overhead and expense categories. Super Admin always; everyone else only with admin.petty-cash.manage-masters (the Admin role / Admin module do not grant it).';
