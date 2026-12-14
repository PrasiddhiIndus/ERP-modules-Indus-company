-- Commercial Add PO/WO access diagnostics. READ-ONLY: runs in a transaction that is rolled back.
-- Paste into the Supabase SQL editor (production or staging) and run.
--
-- For every profile the app treats as a Commercial PO Entry user, it evaluates the same
-- functions the billing.po_wo / po_rate_category policies use, as that user (auth.uid()),
-- for each Commercial MT line. A row with can_write_now = false is a user who sees
-- Add PO/WO but whose save is denied by row security today.
-- After applying 20261214250000, run the second query (at the end) for the post-migration result.

BEGIN;
SET LOCAL TRANSACTION READ ONLY;

WITH candidates AS (
  SELECT
    p.id,
    p.email,
    p.role,
    p.team,
    COALESCE(p.is_active, true) AS is_active,
    p.allowed_modules,
    to_jsonb(p) -> 'allowed_sub_modules' AS allowed_sub_modules
  FROM public.profiles p
  WHERE regexp_replace(lower(btrim(COALESCE(p.team, ''))), '[[:space:]_-]+', '', 'g') IN ('commercial', 'commercialmt', 'sales')
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements_text(COALESCE(p.allowed_modules, '[]'::jsonb)) m(v)
       WHERE regexp_replace(lower(btrim(m.v)), '[[:space:]_-]+', '', 'g') IN ('commercial', 'commercialmt', 'sales')
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements_text(COALESCE(to_jsonb(p) -> 'allowed_sub_modules', '[]'::jsonb)) s(v)
       WHERE lower(btrim(s.v)) LIKE 'commercialmt.po-entry%'
     )
),
lines(vertical) AS (
  VALUES ('MANP'), ('Training'), ('Fire Tender'), ('Fire Tender with Crew')
)
SELECT
  c.email,
  c.role,
  c.team,
  c.is_active,
  l.vertical,
  billing.normalize_vertical_code(l.vertical) AS vertical_code,
  chk.has_billing_access,
  chk.can_access_vertical,
  (chk.has_billing_access AND chk.can_access_vertical) AS can_write_now,
  chk.writer_after_migration AS will_write_after_20261214250000
FROM candidates c
CROSS JOIN lines l
CROSS JOIN LATERAL (
  SELECT
    set_config('request.jwt.claim.sub', c.id::text, true) AS s1,
    set_config('request.jwt.claims', json_build_object('sub', c.id, 'role', 'authenticated')::text, true) AS s2
) AS impersonate
CROSS JOIN LATERAL (
  SELECT
    billing.current_user_has_billing_access() AS has_billing_access,
    billing.current_user_can_access_vertical(l.vertical) AS can_access_vertical,
    NULL::boolean AS writer_after_migration
  WHERE impersonate.s1 IS NOT NULL AND impersonate.s2 IS NOT NULL
) AS chk
ORDER BY can_write_now, c.email, l.vertical;

-- Which access migrations are live (functions present / Fire Tender mapping):
SELECT
  billing.normalize_vertical_code('Fire Tender with Crew') AS ft_crew_maps_to,            -- fire_tender once 20261214230000 is live
  to_regprocedure('public.cm_po_wf_my_notifications(integer)') IS NOT NULL AS workflow_rpc_installed, -- 20261214200000
  to_regprocedure('billing.current_user_is_commercial_po_writer()') IS NOT NULL AS writer_policy_installed; -- 20261214250000

-- After 20261214250000 is applied: same users, post-migration result.
-- SELECT c.email, l.vertical,
--        (billing.current_user_has_billing_access() AND billing.current_user_can_access_vertical(l.vertical))
--        OR (billing.current_user_is_commercial_po_writer() AND billing.commercial_po_vertical_ok(l.vertical)) AS can_write
-- FROM public.profiles c
-- CROSS JOIN (VALUES ('MANP'), ('Training'), ('Fire Tender'), ('Fire Tender with Crew')) l(vertical)
-- CROSS JOIN LATERAL (SELECT set_config('request.jwt.claim.sub', c.id::text, true),
--                            set_config('request.jwt.claims', json_build_object('sub', c.id)::text, true)) i
-- WHERE c.email = 'someone@example.com';

ROLLBACK;
