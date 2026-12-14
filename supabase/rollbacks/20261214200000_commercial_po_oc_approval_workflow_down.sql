-- Rollback for 20261214200000_commercial_po_oc_approval_workflow.sql (REVIEW ONLY).
--
-- Removes the PO/WO approval workflow objects. It does NOT touch billing.po_wo rows: OC No. and
-- approval_status values written by Finance / the workflow stay on the PO/WOs.
-- WARNING: dropping cm_po_wf / cm_po_wf_signoff / cm_po_wf_log loses the workflow's own OC No. Date,
-- Cost Center in Tally, signatures and audit trail. Export them first if they must be kept.
-- A COMMERCIAL_HOD row in cm_oc_signoff_assignees must be removed before the original CHECK can be restored.

BEGIN;

DROP TRIGGER IF EXISTS cm_po_wf_po_wo_guard ON billing.po_wo;
DROP TRIGGER IF EXISTS trg_cm_po_wf_log_immutable ON public.cm_po_wf_log;

DROP FUNCTION IF EXISTS public.cm_po_wf_my_signature_file();
DROP FUNCTION IF EXISTS public.cm_po_wf_signature_file(uuid, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_mark_notifications_read(bigint[]);
DROP FUNCTION IF EXISTS public.cm_po_wf_my_notifications(integer);
DROP FUNCTION IF EXISTS public.cm_po_wf_oc_details(uuid[]);
DROP FUNCTION IF EXISTS public.cm_po_wf_finance_approve(uuid, integer, text, date, text, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_finance_detail(uuid);
DROP FUNCTION IF EXISTS public.cm_po_wf_finance_list();
DROP FUNCTION IF EXISTS public.cm_po_wf_return(uuid, text, integer, text, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_approve(uuid, text, integer, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_submit(uuid, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_list_status(uuid[]);
DROP FUNCTION IF EXISTS public.cm_po_wf_state(uuid);
DROP FUNCTION IF EXISTS public.cm_po_wf_po_wo_guard();
DROP FUNCTION IF EXISTS public.cm_po_wf_set_po_fields(uuid, text, timestamptz, boolean, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_log_action(uuid, integer, text, text, text, jsonb, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_sign(uuid, text, integer, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_signature_valid(jsonb);
DROP FUNCTION IF EXISTS public.cm_po_wf_assert_assignee(text);
DROP FUNCTION IF EXISTS public.cm_po_wf_po_label(uuid);
DROP FUNCTION IF EXISTS public.cm_po_wf_notify(uuid[], uuid, text, text, text);
DROP FUNCTION IF EXISTS public.cm_po_wf_users_for_slot(text);
DROP FUNCTION IF EXISTS public.cm_po_wf_actor_name(uuid);
DROP FUNCTION IF EXISTS public.cm_po_wf_go_live();
DROP FUNCTION IF EXISTS public.cm_po_wf_is_mt_vertical(text);
DROP FUNCTION IF EXISTS public.cm_po_wf_is_finance_user();
DROP FUNCTION IF EXISTS public.cm_po_wf_commercial_access();
DROP FUNCTION IF EXISTS public.cm_po_wf_stage_label(text);
DROP FUNCTION IF EXISTS public.cm_po_wf_stages();
DROP FUNCTION IF EXISTS public.cm_po_wf_log_immutable();

DROP TABLE IF EXISTS public.cm_po_wf_notifications;
DROP TABLE IF EXISTS public.cm_po_wf_log;
DROP TABLE IF EXISTS public.cm_po_wf_signoff;
DROP TABLE IF EXISTS public.cm_po_wf;
DROP TABLE IF EXISTS public.cm_po_wf_settings;

-- Original slot list (fails if a COMMERCIAL_HOD assignment exists; remove it first).
ALTER TABLE public.cm_oc_signoff_assignees DROP CONSTRAINT IF EXISTS cm_oc_signoff_assignees_slot_check;
ALTER TABLE public.cm_oc_signoff_assignees ADD CONSTRAINT cm_oc_signoff_assignees_slot_check CHECK (slot IN (
  'COMMERCIAL_MANAGER', 'FINANCE', 'BILLING_IR_SALARY', 'HR_OPERATIONS', 'SAFETY_HEAD', 'TRAINING_MANAGER',
  'VP_COMMERCIAL', 'BILLING', 'IR', 'SALARY', 'OPERATIONS', 'ADMIN', 'PNC', 'ACCOUNTS', 'ARUN', 'ATIN'
));

COMMIT;

NOTIFY pgrst, 'reload schema';
