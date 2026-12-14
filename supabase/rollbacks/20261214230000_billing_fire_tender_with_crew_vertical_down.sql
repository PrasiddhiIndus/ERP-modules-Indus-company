-- Rollback: restore billing.normalize_vertical_code to the Fire Tender mapping
-- from 20260810160000_billing_cycle_tracker.sql. PO/WO rows are not changed.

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
  IF cleaned IN ('fire_tender', 'firetender', 'ft') THEN RETURN 'fire_tender'; END IF;

  -- Label-ish inputs already stripped of punctuation (r&m → rm via cleaned)
  IF cleaned = 'randm' THEN RETURN 'rm'; END IF;

  RETURN cleaned;
END;
$$;
