-- Rollback of 20261214210000_commercial_po_wo_mail_thread.sql.
-- Removes only the Commercial PO/WO email-thread rows and send-log rows, then restores the previous
-- CHECK constraints. Other departments' threads and logs are not touched.
BEGIN;

DROP FUNCTION IF EXISTS public.cm_po_wf_mail_event(uuid);

DELETE FROM public.oc_mail_thread WHERE department = 'commercial_po_wo';
DELETE FROM public.oc_signoff_notify_log WHERE department = 'commercial_po_wo';

ALTER TABLE public.oc_mail_thread DROP CONSTRAINT IF EXISTS oc_mail_thread_department_check;
ALTER TABLE public.oc_mail_thread ADD CONSTRAINT oc_mail_thread_department_check
  CHECK (department IN ('iev', 'maintenance', 'rm', 'commercial', 'marketing'));

ALTER TABLE public.oc_signoff_notify_log DROP CONSTRAINT IF EXISTS oc_signoff_notify_log_event_check;
ALTER TABLE public.oc_signoff_notify_log ADD CONSTRAINT oc_signoff_notify_log_event_check
  CHECK (event IN ('stage', 'created', 'oc_number', 'revision'));

-- 'marketing' is kept: it may already be in use and removing it could fail on existing rows.
ALTER TABLE public.oc_signoff_notify_log DROP CONSTRAINT IF EXISTS oc_signoff_notify_log_department_check;
ALTER TABLE public.oc_signoff_notify_log ADD CONSTRAINT oc_signoff_notify_log_department_check
  CHECK (department IN ('iev', 'maintenance', 'projects', 'rm', 'commercial', 'marketing'));

COMMIT;

NOTIFY pgrst, 'reload schema';
