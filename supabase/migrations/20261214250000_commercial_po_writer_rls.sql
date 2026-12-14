-- Commercial → Add PO/WO: row access for Commercial PO writers who are not Billing users.
--
-- Why saves were denied
--   Every billing.po_wo / po_rate_category / po_contact_log policy requires
--   billing.current_user_has_billing_access(). That function only recognises
--     team  IN ('billing','commercial','commercialmt','commercialrm')      (exact, no spaces)
--     allowed_modules IN (... same keys ...)
--     allowed_sub_modules LIKE 'commercialmt.%' / 'commercial.%' / ...
--   but the app opens Commercial → Contract Management (PO Entry) for more profiles:
--     * team stored as "Commercial MT" / "Commercial-MT" (spaces / punctuation)
--     * the legacy Sales bucket (team or module "sales"), which owns /app/commercial and is
--       already treated as a Commercial PO writer by billing.current_user_implied_vertical_codes()
--   Those users see the form, then billing.po_wo INSERT is rejected by row security and the
--   rate-category writes fail after it.
--
-- What this migration does (additive only)
--   * billing.current_user_is_commercial_po_writer(): active profile with Commercial MT
--     PO Entry access (team / module / sub-module commercialMt.po-entry), or legacy Sales.
--     Billing-team profiles are excluded: their access stays exactly as it is (grant-based).
--   * Extra PERMISSIVE policies, OR-ed with the existing ones, scoped to the Commercial MT
--     lines only (Manpower, Training, Fire Tender, Fire Tender with Crew):
--       billing.po_wo            SELECT / INSERT / UPDATE   (no DELETE)
--       billing.po_rate_category ALL, only on such a PO
--       billing.po_contact_log   ALL, only on such a PO
--   No other billing table (invoice, payment advice, credit notes, ...) is opened.
--
-- What it does not do
--   * does not change billing.current_user_has_billing_access() or any existing policy
--   * does not change grants, Finance / HR / Billing access, or any existing PO/WO row
--
-- Rollback: supabase/rollbacks/20261214250000_commercial_po_writer_rls_down.sql
-- Review only. Do not apply from this change set automatically.

DO $$
BEGIN
  IF to_regclass('billing.po_wo') IS NULL THEN
    RAISE EXCEPTION 'billing.po_wo is missing: apply the billing schema migrations first.';
  END IF;
  IF to_regprocedure('billing.normalize_vertical_code(text)') IS NULL THEN
    RAISE EXCEPTION 'billing.normalize_vertical_code(text) is missing: apply 20260808120000 first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Who is a Commercial PO writer
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION billing.current_user_is_commercial_po_writer()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, billing
SET row_security = off
AS $$
DECLARE
  p jsonb;
  team_key text;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  SELECT to_jsonb(pr) INTO p FROM public.profiles pr WHERE pr.id = auth.uid();
  IF p IS NULL THEN
    RETURN false;
  END IF;

  -- Deactivated accounts never write.
  IF lower(COALESCE(p ->> 'is_active', 'true')) = 'false' THEN
    RETURN false;
  END IF;

  team_key := regexp_replace(lower(btrim(COALESCE(p ->> 'team', ''))), '[[:space:]_-]+', '', 'g');

  -- Billing team keeps its current, grant-based access unchanged.
  IF team_key = 'billing' THEN
    RETURN false;
  END IF;

  IF team_key IN ('commercial', 'commercialmt', 'sales') THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(p -> 'allowed_modules') = 'array' THEN p -> 'allowed_modules' ELSE '[]'::jsonb END
    ) m(val)
    WHERE regexp_replace(lower(btrim(m.val)), '[[:space:]_-]+', '', 'g') IN ('commercial', 'commercialmt', 'sales')
  ) THEN
    RETURN true;
  END IF;

  -- Page-level access: Commercial MT → Contract Management (PO Entry) and its tabs only.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(p -> 'allowed_sub_modules') = 'array' THEN p -> 'allowed_sub_modules' ELSE '[]'::jsonb END
    ) s(val)
    WHERE lower(btrim(s.val)) = 'commercialmt.po-entry'
       OR lower(btrim(s.val)) LIKE 'commercialmt.po-entry.%'
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

-- Commercial MT lines written from Add PO/WO. MANP / BILL / Manpower → manpower,
-- Fire Tender with Crew → fire_tender (normalize_vertical_code, 20261214230000).
CREATE OR REPLACE FUNCTION billing.commercial_po_vertical_ok(p_vertical_raw text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, billing
AS $$
  SELECT COALESCE(billing.normalize_vertical_code(p_vertical_raw), 'manpower')
         IN ('manpower', 'training', 'fire_tender');
$$;

CREATE OR REPLACE FUNCTION billing.commercial_po_writer_can_access_po(p_po_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, billing
SET row_security = off
AS $$
DECLARE
  v text;
BEGIN
  IF p_po_id IS NULL OR NOT billing.current_user_is_commercial_po_writer() THEN
    RETURN false;
  END IF;
  SELECT vertical INTO v FROM billing.po_wo WHERE id = p_po_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  RETURN billing.commercial_po_vertical_ok(v);
END;
$$;

REVOKE ALL ON FUNCTION billing.current_user_is_commercial_po_writer() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION billing.commercial_po_vertical_ok(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION billing.commercial_po_writer_can_access_po(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION billing.current_user_is_commercial_po_writer() TO authenticated;
GRANT EXECUTE ON FUNCTION billing.commercial_po_vertical_ok(text) TO authenticated;
GRANT EXECUTE ON FUNCTION billing.commercial_po_writer_can_access_po(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- Additional permissive policies (existing billing_access_* policies untouched)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS commercial_po_writer_po_wo_select ON billing.po_wo;
CREATE POLICY commercial_po_writer_po_wo_select ON billing.po_wo
  FOR SELECT TO authenticated
  USING (
    (SELECT billing.current_user_is_commercial_po_writer())
    AND billing.commercial_po_vertical_ok(vertical)
  );

DROP POLICY IF EXISTS commercial_po_writer_po_wo_insert ON billing.po_wo;
CREATE POLICY commercial_po_writer_po_wo_insert ON billing.po_wo
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT billing.current_user_is_commercial_po_writer())
    AND billing.commercial_po_vertical_ok(vertical)
  );

DROP POLICY IF EXISTS commercial_po_writer_po_wo_update ON billing.po_wo;
CREATE POLICY commercial_po_writer_po_wo_update ON billing.po_wo
  FOR UPDATE TO authenticated
  USING (
    (SELECT billing.current_user_is_commercial_po_writer())
    AND billing.commercial_po_vertical_ok(vertical)
  )
  WITH CHECK (
    (SELECT billing.current_user_is_commercial_po_writer())
    AND billing.commercial_po_vertical_ok(vertical)
  );

DROP POLICY IF EXISTS commercial_po_writer_po_rate_category ON billing.po_rate_category;
CREATE POLICY commercial_po_writer_po_rate_category ON billing.po_rate_category
  FOR ALL TO authenticated
  USING (billing.commercial_po_writer_can_access_po(po_id))
  WITH CHECK (billing.commercial_po_writer_can_access_po(po_id));

DROP POLICY IF EXISTS commercial_po_writer_po_contact_log ON billing.po_contact_log;
CREATE POLICY commercial_po_writer_po_contact_log ON billing.po_contact_log
  FOR ALL TO authenticated
  USING (billing.commercial_po_writer_can_access_po(po_id))
  WITH CHECK (billing.commercial_po_writer_can_access_po(po_id));

COMMENT ON FUNCTION billing.current_user_is_commercial_po_writer() IS
  'Commercial MT PO Entry writer (team/module commercial, commercialMt, legacy sales, or sub-module commercialMt.po-entry). Billing team excluded. Used only by commercial_po_writer_* policies.';

NOTIFY pgrst, 'reload schema';
