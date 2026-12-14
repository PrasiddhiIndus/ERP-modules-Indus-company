-- Commercial PO/WO save is denied by billing.po_wo RLS for Fire Tender lines.
--
-- billing.current_user_has_billing_access() already allows Commercial users.
-- The write policy also requires billing.current_user_can_access_vertical(vertical).
-- Commercial PO writers are implied only for manpower and training, so Fire Tender
-- and Fire Tender with Crew fail that check. The live mapper already turns
-- Fire Tender with Crew into fire_tender; the remaining denial is the missing
-- fire_tender implied code. This migration keeps that mapper and adds the code.
--
-- This migration:
--   * lets Commercial PO writers save the Fire Tender line they already use on Add PO/WO
--   * keeps that Fire Tender code off the Billing team, whose lines stay grant-based
--   * maps Fire Tender with Crew onto that same Fire Tender line
-- It does not change the RLS policy, table grants, or Finance / HR access.
-- Existing PO/WO rows are not updated.
--
-- Review only. Do not apply from this change set automatically.

CREATE OR REPLACE FUNCTION billing.normalize_vertical_code(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  raw text;
  cleaned text;
BEGIN
  raw := lower(btrim(COALESCE(p_raw, '')));
  IF raw = '' THEN RETURN NULL; END IF;

  cleaned := regexp_replace(raw, '\s+', '_', 'g');
  cleaned := regexp_replace(cleaned, '[^a-z0-9_]', '', 'g');

  IF cleaned IN ('bill', 'manp', 'manpower', 'mp') THEN RETURN 'manpower'; END IF;
  IF cleaned IN ('train', 'trng', 'training') THEN RETURN 'training'; END IF;
  IF cleaned IN ('rm', 'r_m', 'randm') THEN RETURN 'rm'; END IF;
  IF cleaned IN ('mm', 'm_m', 'maintenance') THEN RETURN 'mm'; END IF;
  IF cleaned IN ('amc') THEN RETURN 'amc'; END IF;
  IF cleaned IN ('iev') THEN RETURN 'iev'; END IF;
  IF cleaned IN ('projects', 'project') THEN RETURN 'projects'; END IF;
  IF cleaned IN (
    'fire_tender', 'firetender', 'ft',
    'fire_tender_with_crew', 'firetenderwithcrew', 'ft_with_crew'
  ) THEN
    RETURN 'fire_tender';
  END IF;

  IF cleaned = 'randm' THEN RETURN 'rm'; END IF;

  RETURN cleaned;
END;
$$;

CREATE OR REPLACE FUNCTION billing.current_user_implied_vertical_codes()
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, billing
SET row_security = off
AS $$
DECLARE
  p public.profiles%ROWTYPE;
  codes text[] := ARRAY[]::text[];
BEGIN
  SELECT * INTO p FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND THEN RETURN codes; END IF;

  IF billing.profile_has_module_prefix(
    p, ARRAY['commercial', 'commercialmt', 'sales']
  ) THEN
    codes := codes || ARRAY['manpower', 'training'];
    -- Billing keeps grant-based lines. Commercial PO writers also use Fire Tender.
    IF lower(btrim(COALESCE(p.team, ''))) <> 'billing' THEN
      codes := codes || ARRAY['fire_tender'];
    END IF;
  END IF;

  IF billing.profile_has_module_prefix(
    p, ARRAY['commercialrm', 'r&m']
  ) THEN
    codes := codes || ARRAY['rm', 'mm', 'amc', 'iev'];
  END IF;

  IF billing.profile_has_module_prefix(p, ARRAY['maintenance']) THEN
    codes := codes || ARRAY['mm'];
  END IF;

  IF billing.profile_has_module_prefix(p, ARRAY['projects']) THEN
    codes := codes || ARRAY['projects'];
  END IF;

  RETURN (
    SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::text[])
    FROM unnest(codes) AS x
  );
END;
$$;
