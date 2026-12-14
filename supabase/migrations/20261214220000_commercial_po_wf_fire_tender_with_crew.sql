-- Let Fire Tender with Crew PO/WOs use the existing Commercial approval workflow.
-- Additive: replaces only the vertical check. Existing PO/WO rows are not changed.

CREATE OR REPLACE FUNCTION public.cm_po_wf_is_mt_vertical(p_vertical text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(btrim(COALESCE(p_vertical, 'manp'))) IN (
    '', 'manp', 'manpower', 'bill', 'training', 'trng', 'fire tender', 'ft',
    'fire tender with crew', 'firetenderwithcrew'
  );
$$;
