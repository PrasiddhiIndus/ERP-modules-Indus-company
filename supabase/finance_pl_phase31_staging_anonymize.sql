-- =============================================================================
-- Phase 3.1 — Staging anonymization helpers (APPROVED NON-PROD ONLY)
--
-- FORBIDDEN on production (wbyzhknaqcjqqtwopupl).
-- FORBIDDEN on retired staging (xjzhlbpgnpcmbdlufhwo) unless separately approved
-- (Phase 3.1 default: do not use that project).
--
-- Goal: remove or tokenize personal identifiers while preserving finance amounts,
-- period keys, site structures, budgets, and spreads for reconciliation tests.
--
-- Review every statement before running. Prefer disposable staging auth users
-- over mutating a full production people dump when possible.
-- =============================================================================

-- Abort banner — operator must confirm project in Dashboard before execute.
DO $$
BEGIN
  RAISE NOTICE 'Anonymize only on approved non-prod. Financial amounts must remain intact.';
END $$;

-- Example: tokenize profile display fields used by ERP UI (adjust columns to match schema).
-- UPDATE public.profiles
-- SET
--   full_name = CASE WHEN full_name IS NULL THEN NULL ELSE 'Staging User ' || left(id::text, 8) END,
--   phone = NULL
-- WHERE true;

-- Example: clear manager linkage display if sites.manager_user_id points at real staff
-- (keep UUID for FK integrity or remap to staging test users).
-- UPDATE finance.sites
-- SET remarks = CASE
--   WHEN remarks IS NULL THEN NULL
--   ELSE 'staging-anonymized'
-- END;

-- Do NOT zero or scramble:
--   finance.revenue_entry_lines.amount
--   finance.expense_entry_lines.amount
--   finance.budget_* amounts
--   finance.cost_allocations totals / periods
-- Those values are required for before/after reconciliation.

SELECT 'finance_pl_phase31_staging_anonymize.sql loaded as a template — uncomment after review' AS note;
