-- =============================================================================
-- Phase 3.1 — Staging-only finance concurrency / atomic-save test pack
--
-- RUN ONLY on an approved non-production Supabase project.
-- FORBIDDEN: production wbyzhknaqcjqqtwopupl
-- FORBIDDEN: retired staging xjzhlbpgnpcmbdlufhwo
--
-- Prerequisites:
--   1. Phase 3 migration applied on this project
--   2. Representative finance data present
--   3. Two test users with finance.user_site_access on the same site
--      (replace :site_id, :user_a, :user_b below)
--
-- How to run:
--   Supabase SQL Editor on the APPROVED staging project, or psql to STAGING_DB_URL.
--   For RLS/auth.uid() tests, run each block while authenticated as that user,
--   or use set_config('request.jwt.claim.sub', '<uuid>', true) in a transaction
--   when connected as a role that respects those claims (same pattern as PGlite harness).
--
-- This file does not print secrets. Do not paste service_role keys into SQL.
-- =============================================================================

-- Identity banner — confirm you are NOT on production before continuing.
SELECT
  current_database() AS db,
  inet_server_addr() AS server_addr,
  current_setting('request.jwt.claim.sub', true) AS jwt_sub;

-- ---------------------------------------------------------------------------
-- 0) Baseline reconciliation snapshot
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE IF NOT EXISTS phase31_baseline AS
SELECT
  (SELECT count(*) FROM finance.sites) AS sites,
  (SELECT count(*) FROM finance.period_entries) AS periods,
  (SELECT count(*) FROM finance.revenue_entry_lines) AS rev_lines,
  (SELECT count(*) FROM finance.expense_entry_lines) AS exp_lines,
  (SELECT count(*) FROM finance.site_expense_structure) AS structure,
  (SELECT count(*) FROM finance.budget_versions) AS budgets,
  (SELECT coalesce(sum(amount), 0) FROM finance.revenue_entry_lines) AS rev_sum,
  (SELECT coalesce(sum(amount), 0) FROM finance.expense_entry_lines) AS exp_sum;

SELECT * FROM phase31_baseline;

-- Replace these with staging test identifiers before write blocks:
--   site_id  = <uuid>
--   user_a   = <uuid with user_site_access>
--   user_b   = <uuid with user_site_access>
--   child_id / revenue_head_id from existing structure

-- ---------------------------------------------------------------------------
-- 1) Two users / stale revision rejection
-- Expect: first save ok; second with stale expected_revision → REVISION_CONFLICT
-- ---------------------------------------------------------------------------
-- Example (adjust IDs):
-- SELECT finance.save_period_entry_atomic(
--   '<site_id>'::uuid, '2099-11', 'user-a notes', 'submitted',
--   1, 'phase31-user-a-1',
--   '[{"revenue_head_id":"<rev_head>","amount":10}]'::jsonb,
--   '[{"child_head_id":"<child>","amount":5}]'::jsonb
-- );

-- ---------------------------------------------------------------------------
-- 2) Simultaneous saves (run from two sessions with same expected_revision)
-- Expect: one OK (revision bump); other REVISION_CONFLICT; no double apply
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 3) Idempotency — same request_id replay after “network loss”
-- Expect: idempotent_replay / same revision; no duplicated line effects
-- ---------------------------------------------------------------------------
-- SELECT finance.save_period_entry_atomic(..., p_request_id := 'phase31-idem-1', ...);
-- SELECT finance.save_period_entry_atomic(... same request_id and payload ...);

-- ---------------------------------------------------------------------------
-- 4) Same request_id, different payload
-- Expect: original commit retained (no silent overwrite)
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 5) Full rollback after line replacement failure
-- Expect: raised error; notes/lines unchanged vs pre-call snapshot
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 6) Revenue / expense line integrity + period notes consistency
-- Expect: header notes and line sets match successful atomic result only
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 7) Site structure concurrency + dependency-aware removal
-- Expect: stale setup_revision → conflict; dependent child delete blocked
-- ---------------------------------------------------------------------------
-- SELECT finance.apply_site_structure_diff(
--   '<site_id>'::uuid, <expected_setup_revision>,
--   ARRAY['<structure_row_id>']::uuid[],
--   '[]'::jsonb,
--   true
-- );

-- ---------------------------------------------------------------------------
-- 8) RLS / user_site_access
-- Expect: user without access → PERMISSION_DENIED; with access → OK
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 9) New period creation under concurrency
-- Expect: one winner; loser conflict or unique handling without duplicate money
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 10) Post-test reconciliation (must match baseline if tests clean up,
--     or document intentional delta for disposable 2099-* periods only)
-- ---------------------------------------------------------------------------
SELECT
  b.*,
  (SELECT count(*) FROM finance.sites) AS sites_now,
  (SELECT count(*) FROM finance.period_entries) AS periods_now,
  (SELECT coalesce(sum(amount), 0) FROM finance.revenue_entry_lines) AS rev_sum_now,
  (SELECT coalesce(sum(amount), 0) FROM finance.expense_entry_lines) AS exp_sum_now
FROM phase31_baseline b;

-- ---------------------------------------------------------------------------
-- 11) Rollback verification (manual)
-- After write tests: run 20261127140000_finance_period_concurrency_atomic.rollback.sql
-- Then confirm:
--   - save_period_entry_atomic / apply_site_structure_diff gone
--   - period_save_requests gone
--   - historical rev/exp sums unchanged
--   - app with flags OFF still uses legacy persistence
-- Re-apply migration only on staging if continuing QA.
-- =============================================================================
