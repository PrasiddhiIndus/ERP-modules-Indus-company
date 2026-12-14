-- =============================================================================
-- Commercial → PO/WO Management: one email thread per PO/WO for the whole approval lifecycle
-- (submit, Commercial Manager, Commercial HOD, Finance, returns, completion).
--
-- Reuses the existing Mail Outreach email infrastructure:
--   * public.oc_mail_thread        — thread per (department, record); new department 'commercial_po_wo'
--                                    (record = billing.po_wo.id). Existing rows are not touched.
--   * public.oc_signoff_notify_log — one row per emailed event, so an event is never emailed twice.
--   * Sender mailbox               — a Verified mailbox from CRM Outreach → Sender Mailboxes (API server).
--
-- New: public.cm_po_wf_mail_event(po_id) — the latest workflow event of a PO/WO and its participants
-- (PO Creator + assigned Commercial Manager / Commercial HOD / Finance). Called only by the API server
-- (service_role), which checks that the caller is the person who performed that event.
--
-- Depends on 20261214200000_commercial_po_oc_approval_workflow.sql. Changes no existing PO/WO data.
-- The two CHECK constraints are recreated as supersets of their current values (nothing is narrowed).
-- Rollback: supabase/rollbacks/20261214210000_commercial_po_wo_mail_thread_down.sql
-- =============================================================================

BEGIN;

ALTER TABLE public.oc_mail_thread DROP CONSTRAINT IF EXISTS oc_mail_thread_department_check;
ALTER TABLE public.oc_mail_thread ADD CONSTRAINT oc_mail_thread_department_check
  CHECK (department IN ('iev', 'maintenance', 'rm', 'commercial', 'marketing', 'commercial_po_wo'));

ALTER TABLE public.oc_signoff_notify_log DROP CONSTRAINT IF EXISTS oc_signoff_notify_log_department_check;
ALTER TABLE public.oc_signoff_notify_log ADD CONSTRAINT oc_signoff_notify_log_department_check
  CHECK (department IN ('iev', 'maintenance', 'projects', 'rm', 'commercial', 'marketing', 'commercial_po_wo'));

ALTER TABLE public.oc_signoff_notify_log DROP CONSTRAINT IF EXISTS oc_signoff_notify_log_event_check;
ALTER TABLE public.oc_signoff_notify_log ADD CONSTRAINT oc_signoff_notify_log_event_check
  CHECK (event IN ('stage', 'created', 'oc_number', 'revision',
                   'submitted', 'resubmitted', 'approved', 'returned', 'completed'));

CREATE OR REPLACE FUNCTION public.cm_po_wf_mail_event(p_po_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wf public.cm_po_wf%ROWTYPE;
  v_log public.cm_po_wf_log%ROWTYPE;
  v_po jsonb;
BEGIN
  SELECT * INTO v_wf FROM public.cm_po_wf WHERE po_id = p_po_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- Latest emailed action. 'finance_details' is written in the same transaction as 'completed'.
  SELECT * INTO v_log FROM public.cm_po_wf_log
   WHERE po_id = p_po_id AND action IN ('submitted', 'resubmitted', 'approved', 'returned', 'completed')
   ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
           'id', p.id, 'po_wo_number', p.po_wo_number, 'legal_name', p.legal_name,
           'location_name', p.location_name, 'oc_number', p.oc_number)
    INTO v_po
    FROM billing.po_wo p WHERE p.id = p_po_id;

  RETURN jsonb_build_object(
    'po', v_po,
    'workflow', jsonb_build_object(
      'status', v_wf.status, 'current_stage', v_wf.current_stage, 'round', v_wf.round,
      'submitted_by', v_wf.submitted_by, 'oc_date', v_wf.oc_date, 'cost_center_tally', v_wf.cost_center_tally),
    'event', jsonb_build_object(
      'id', v_log.id, 'action', v_log.action, 'stage', v_log.stage, 'return_to', v_log.return_to,
      'round', v_log.round, 'actor_id', v_log.actor_id, 'actor_name', v_log.actor_name,
      'remarks', v_log.remarks, 'created_at', v_log.created_at),
    -- Only the people in this PO/WO's approval chain. Nobody is added because of their role (e.g. Super Admin).
    'participants', jsonb_build_object(
      'creator_user_id', v_wf.submitted_by,
      'assignees', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('slot', a.slot, 'employee_code', a.employee_code,
                                            'employee_name', a.employee_name) ORDER BY a.slot)
          FROM public.cm_oc_signoff_assignees a
         WHERE a.slot IN ('COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE')), '[]'::jsonb))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cm_po_wf_mail_event(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_mail_event(uuid) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
