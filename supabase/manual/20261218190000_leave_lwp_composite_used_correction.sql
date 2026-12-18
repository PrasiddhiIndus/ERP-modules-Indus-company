-- REVIEW ONLY. Do not run against production until approved.
--
-- Recounts yearly used/unused PL, SL and CL from the attendance register,
-- counting LWP/PL, LWP/SL and LWP/CL as 0.5 paid leave.
-- Does not change attendance marks, leave requests, or leave history.
--
-- Preview first. Apply only the UPDATE block after review.
-- Rollback: supabase/manual/20261218190000_leave_lwp_composite_used_correction_down.sql

-- ---------------------------------------------------------------------------
-- Preview: employees whose stored used_* differs from register weights
-- ---------------------------------------------------------------------------
WITH register_used AS (
  SELECT
    public.norm_emp_code(r.employee_code) AS emp,
    extract(year FROM r.register_date)::int AS yr,
    coalesce(sum(indus_one.admin_leave_register_paid_leave_weight(r.mark, 'PL')), 0) AS used_pl,
    coalesce(sum(indus_one.admin_leave_register_paid_leave_weight(r.mark, 'SL')), 0) AS used_sl,
    coalesce(sum(indus_one.admin_leave_register_paid_leave_weight(r.mark, 'CL')), 0) AS used_cl
  FROM public.admin_attendance_register r
  WHERE r.register_date >= DATE '2026-01-01'
    AND r.register_date < DATE '2027-01-01'
  GROUP BY 1, 2
)
SELECT
  b.employee_code,
  b.year,
  b.opening_pl, b.used_pl AS stored_used_pl, u.used_pl AS register_used_pl, b.unused_pl AS stored_unused_pl,
  GREATEST(0, coalesce(b.opening_pl, 0) - u.used_pl) AS corrected_unused_pl,
  b.opening_sl, b.used_sl AS stored_used_sl, u.used_sl AS register_used_sl, b.unused_sl AS stored_unused_sl,
  GREATEST(0, coalesce(b.opening_sl, 0) - u.used_sl) AS corrected_unused_sl,
  b.opening_cl, b.used_cl AS stored_used_cl, u.used_cl AS register_used_cl, b.unused_cl AS stored_unused_cl,
  GREATEST(0, coalesce(b.opening_cl, 0) - u.used_cl) AS corrected_unused_cl
FROM indus_one.employee_leave_balances_yearly b
JOIN register_used u
  ON u.emp = public.norm_emp_code(b.employee_code)
 AND u.yr = b.year
WHERE b.year = 2026
  AND (
    coalesce(b.used_pl, 0) IS DISTINCT FROM u.used_pl
    OR coalesce(b.used_sl, 0) IS DISTINCT FROM u.used_sl
    OR coalesce(b.used_cl, 0) IS DISTINCT FROM u.used_cl
  )
ORDER BY b.employee_code;

-- Employee 11175 expected after recount (marks unchanged):
--   register CL 2 Dec = 1.0, LWP/CL 3 Dec = 0.5 → used_cl 1.5
--   opening_cl 2.5 − 1.5 → unused_cl 1.0
--   P/SL 28 Nov = 0.5 → used_sl 0.5 (already correct)
--
-- Read-only 2026 preview (18 Dec 2026): 16 yearly rows differ from register
-- weights, and every difference equals 0.5 per LWP/PL|SL|CL mark:
--   10102, 10199, 10935, 10936, 11175, 7016, 8929, 9588,
--   FTC-14, FTC-42, FTC-48, N-00009, N-00012, N-00014, N-00015, N-00018
-- Re-run the preview before any UPDATE. Do not rewrite attendance marks.

-- ---------------------------------------------------------------------------
-- Optional apply (review first). Snapshot current values before updating.
-- ---------------------------------------------------------------------------
-- BEGIN;
--
-- CREATE TABLE IF NOT EXISTS indus_one.leave_used_recount_20261218 AS
-- SELECT employee_code, year, used_pl, unused_pl, used_sl, unused_sl, used_cl, unused_cl, processed_at
-- FROM indus_one.employee_leave_balances_yearly
-- WHERE year = 2026;
--
-- WITH register_used AS (
--   SELECT
--     public.norm_emp_code(r.employee_code) AS emp,
--     extract(year FROM r.register_date)::int AS yr,
--     coalesce(sum(indus_one.admin_leave_register_paid_leave_weight(r.mark, 'PL')), 0) AS used_pl,
--     coalesce(sum(indus_one.admin_leave_register_paid_leave_weight(r.mark, 'SL')), 0) AS used_sl,
--     coalesce(sum(indus_one.admin_leave_register_paid_leave_weight(r.mark, 'CL')), 0) AS used_cl
--   FROM public.admin_attendance_register r
--   WHERE r.register_date >= DATE '2026-01-01'
--     AND r.register_date < DATE '2027-01-01'
--   GROUP BY 1, 2
-- )
-- UPDATE indus_one.employee_leave_balances_yearly b
-- SET
--   used_pl = u.used_pl,
--   unused_pl = GREATEST(0, coalesce(b.opening_pl, 0) - u.used_pl),
--   used_sl = u.used_sl,
--   unused_sl = GREATEST(0, coalesce(b.opening_sl, 0) - u.used_sl),
--   used_cl = u.used_cl,
--   unused_cl = GREATEST(0, coalesce(b.opening_cl, 0) - u.used_cl),
--   processed_at = now()
-- FROM register_used u
-- WHERE b.year = 2026
--   AND u.yr = b.year
--   AND u.emp = public.norm_emp_code(b.employee_code)
--   AND (
--     coalesce(b.used_pl, 0) IS DISTINCT FROM u.used_pl
--     OR coalesce(b.used_sl, 0) IS DISTINCT FROM u.used_sl
--     OR coalesce(b.used_cl, 0) IS DISTINCT FROM u.used_cl
--   );
--
-- COMMIT;

-- Half-day request 11175 / 2026-11-28 stored lwp_days = 0.5 with paid 0.5 and mark P/SL.
-- Leave that history unchanged unless a separate request-row cleanup is approved:
-- SELECT id, paid_leave_days, lwp_days, applied_day_marks
-- FROM indus_one.admin_leave_requests
-- WHERE id = '442a9934-c1aa-48e6-8dc0-76c7eadf4e9d';
