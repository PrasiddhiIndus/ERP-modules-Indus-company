-- Rollback: restore the previous Commercial workflow vertical check.

CREATE OR REPLACE FUNCTION public.cm_po_wf_is_mt_vertical(p_vertical text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(btrim(COALESCE(p_vertical, 'manp'))) IN ('', 'manp', 'manpower', 'bill', 'training', 'trng', 'fire tender', 'ft');
$$;
