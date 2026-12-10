-- Admin → Petty Cash → Overhead & Vendor Master
-- Add optional contact number on petty_cash_vendor for Add / Edit Vendor.
--
-- Rollback: supabase/rollbacks/20261210120000_petty_cash_vendor_contact_num_down.sql

ALTER TABLE public.petty_cash_vendor
  ADD COLUMN IF NOT EXISTS contact_num text;

COMMENT ON COLUMN public.petty_cash_vendor.contact_num IS
  'Optional vendor contact phone number shown in Overhead & Vendor Master.';
