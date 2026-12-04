-- Recruitment Documents: count every checklist row the same way the UI lists them.
--
-- admin_recruitment_candidate_overview only exposed required-document tallies, so
-- counters showed 5 or 6/6 while the Documents tab listed all 7 rows (required + optional).
-- Add verified / pending / rejected / submitted / under_review totals from the same
-- candidate_documents rows. Also seed new checklist types onto candidates who are
-- still collecting (documents or ready_to_join).
--
-- DROP + CREATE is required: CREATE OR REPLACE VIEW cannot reshape columns when
-- admin_recruitment_candidates gained fields (e.g. expected_ctc_breakup) after the
-- original overview was created (error 42P16).

DROP VIEW IF EXISTS public.admin_recruitment_candidate_overview;

CREATE VIEW public.admin_recruitment_candidate_overview
WITH (security_invoker = true) AS
SELECT
  c.*,
  r.requisition_no,
  r.designation AS requisition_designation,
  r.department AS requisition_department,
  r.location AS requisition_location,
  r.status AS requisition_status,
  r.employment_type AS requisition_employment_type,
  li.status AS latest_interview_status,
  li.scheduled_at AS latest_interview_at,
  ni.next_interview_at,
  lo.id AS offer_id,
  lo.status AS offer_status,
  lo.offer_ref,
  lo.valid_until AS offer_valid_until,
  lo.joining_date AS offer_joining_date,
  lo.monthly_gross AS offer_monthly_gross,
  la.id AS appointment_id,
  la.status AS appointment_status,
  la.appointment_ref,
  coalesce(d.required_total, 0) AS docs_required_total,
  coalesce(d.required_verified, 0) AS docs_required_verified,
  coalesce(d.to_review, 0) AS docs_to_review,
  coalesce(d.total, 0) AS docs_total,
  coalesce(d.verified, 0) AS docs_verified,
  coalesce(d.pending, 0) AS docs_pending,
  coalesce(d.submitted, 0) AS docs_submitted,
  coalesce(d.under_review, 0) AS docs_under_review,
  coalesce(d.rejected, 0) AS docs_rejected
FROM public.admin_recruitment_candidates c
LEFT JOIN public.admin_recruitment_requisitions r ON r.id = c.requisition_id
LEFT JOIN LATERAL (
  SELECT i.status, i.scheduled_at
  FROM public.admin_recruitment_interviews i
  WHERE i.candidate_id = c.id
  ORDER BY i.scheduled_at DESC
  LIMIT 1
) li ON true
LEFT JOIN LATERAL (
  SELECT min(i.scheduled_at) AS next_interview_at
  FROM public.admin_recruitment_interviews i
  WHERE i.candidate_id = c.id AND i.status = 'scheduled'
) ni ON true
LEFT JOIN LATERAL (
  SELECT o.*
  FROM public.admin_recruitment_offers o
  WHERE o.candidate_id = c.id
  ORDER BY o.created_at DESC
  LIMIT 1
) lo ON true
LEFT JOIN LATERAL (
  SELECT a.*
  FROM public.admin_recruitment_appointments a
  WHERE a.candidate_id = c.id
  ORDER BY a.created_at DESC
  LIMIT 1
) la ON true
LEFT JOIN LATERAL (
  SELECT
    count(*) FILTER (WHERE x.required) AS required_total,
    count(*) FILTER (WHERE x.required AND x.status = 'verified') AS required_verified,
    count(*) FILTER (WHERE x.status IN ('submitted', 'under_review')) AS to_review,
    count(*) AS total,
    count(*) FILTER (WHERE x.status = 'verified') AS verified,
    count(*) FILTER (WHERE x.status = 'pending') AS pending,
    count(*) FILTER (WHERE x.status = 'submitted') AS submitted,
    count(*) FILTER (WHERE x.status = 'under_review') AS under_review,
    count(*) FILTER (WHERE x.status = 'rejected') AS rejected
  FROM public.admin_recruitment_candidate_documents x
  WHERE x.candidate_id = c.id
) d ON true;

REVOKE ALL ON public.admin_recruitment_candidate_overview FROM anon, authenticated;
GRANT SELECT ON public.admin_recruitment_candidate_overview TO authenticated, service_role;

-- Keep checklist rows in sync for every candidate still collecting documents.
CREATE OR REPLACE FUNCTION public.admin_recruitment_document_type_save(
  p_key text,
  p_label text,
  p_description text DEFAULT NULL,
  p_required boolean DEFAULT true,
  p_active boolean DEFAULT true,
  p_sort_order integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_label text := public.admin_recruitment_clean(p_label);
  v_key text := public.admin_recruitment_clean(p_key);
  v_row public.admin_recruitment_document_types%rowtype;
BEGIN
  PERFORM public.admin_recruitment_require('settings');
  IF v_label IS NULL THEN
    RAISE EXCEPTION 'Document name is required.';
  END IF;
  IF v_key IS NULL THEN
    v_key := left(trim(BOTH '_' FROM regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g')), 40);
    IF length(v_key) < 2 THEN
      v_key := 'doc_' || substr(md5(v_label), 1, 6);
    END IF;
    IF EXISTS (SELECT 1 FROM public.admin_recruitment_document_types WHERE key = v_key) THEN
      v_key := left(v_key, 33) || '_' || substr(md5(v_label || clock_timestamp()::text), 1, 6);
    END IF;
  END IF;

  INSERT INTO public.admin_recruitment_document_types (key, label, description, required, active, sort_order)
  VALUES (
    v_key, v_label, public.admin_recruitment_clean(p_description),
    coalesce(p_required, true), coalesce(p_active, true),
    coalesce(p_sort_order, (SELECT coalesce(max(sort_order), 0) + 10 FROM public.admin_recruitment_document_types))
  )
  ON CONFLICT (key) DO UPDATE SET
    label = excluded.label,
    description = excluded.description,
    required = excluded.required,
    active = excluded.active,
    sort_order = coalesce(p_sort_order, public.admin_recruitment_document_types.sort_order)
  RETURNING * INTO v_row;

  UPDATE public.admin_recruitment_candidate_documents d
  SET label = v_row.label, required = v_row.required
  WHERE d.document_key = v_row.key
    AND d.status <> 'verified'
    AND EXISTS (
      SELECT 1 FROM public.admin_recruitment_candidates c
      WHERE c.id = d.candidate_id
        AND c.outcome IS NULL
        AND c.stage IN ('documents', 'ready_to_join')
    );

  IF v_row.active THEN
    INSERT INTO public.admin_recruitment_candidate_documents (candidate_id, document_key, label, required)
    SELECT c.id, v_row.key, v_row.label, v_row.required
    FROM public.admin_recruitment_candidates c
    WHERE c.outcome IS NULL
      AND c.stage IN ('documents', 'ready_to_join')
    ON CONFLICT (candidate_id, document_key) DO NOTHING;
  END IF;

  PERFORM public.admin_recruitment_log(NULL, NULL, 'settings', NULL, 'document_type_saved', NULL, NULL,
    'Document checklist updated: ' || v_row.label, jsonb_build_object('key', v_row.key, 'required', v_row.required, 'active', v_row.active));
  RETURN to_jsonb(v_row);
END;
$$;
