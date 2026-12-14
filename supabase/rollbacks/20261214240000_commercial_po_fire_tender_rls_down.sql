-- Rollback for 20261214240000_commercial_po_fire_tender_rls.sql
-- Restores the billing vertical functions that are live before this migration:
--   normalize_vertical_code already maps Fire Tender with Crew onto fire_tender
--   current_user_implied_vertical_codes gives Commercial PO writers manpower and training only
-- RLS policies and PO/WO rows are left unchanged.
--
-- Review plan:
--   1. Apply this rollback only if the Commercial Fire Tender save change must be withdrawn.
--   2. After rollback, Commercial users can again save Manpower and Training.
--   3. Fire Tender and Fire Tender with Crew saves return to the current vertical denial.
--   4. Billing users keep whatever vertical grants they already have.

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
