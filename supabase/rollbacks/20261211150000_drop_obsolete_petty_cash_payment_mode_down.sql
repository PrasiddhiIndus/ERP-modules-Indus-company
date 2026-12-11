-- No-op rollback.
-- Payment Mode Master (petty_cash_payment_mode) must not be recreated.
-- Payment By Master (petty_cash_payment_by) and voucher.payment_by remain the source of truth.

SELECT 'petty_cash_payment_mode intentionally not restored'::text AS notice;
