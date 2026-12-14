-- =============================================================================
-- Commercial → PO/WO Management: PO/WO approval workflow
--   PO Creator (submits) → Commercial Manager → Commercial HOD → Finance
--
-- REVIEW ONLY — do not run in production without review. Rollback:
--   supabase/rollbacks/20261214200000_commercial_po_oc_approval_workflow_down.sql
--
-- ADDITIVE AND OPT-IN
--   * No existing row in billing.po_wo, cm_oc_* or any other table is inserted, updated or deleted by this
--     migration. Nothing is back-filled.
--   * A PO/WO enters the workflow ONLY when its creator explicitly submits it, and only if it is a
--     Manpower / Training / Fire Tender PO/WO created on/after go-live (cm_po_wf_settings.go_live_at = the
--     moment this migration runs). Existing PO/WOs keep their approval status and are never moved.
--
-- Where things live
--   * Workflow state, signatures, audit trail and notifications: new cm_po_wf_* tables, keyed by
--     billing.po_wo.id.
--   * Approvers: the existing Commercial Sign-off Assignment rows (cm_oc_signoff_assignees). Existing
--     assignments are kept; COMMERCIAL_HOD becomes an assignable slot (CHECK constraint only).
--   * OC No.: the existing billing.po_wo.oc_number (the column Billing already reads), written only by
--     Finance through cm_po_wf_finance_approve. OC No. Date and Cost Center in Tally have no PO/WO column,
--     so they are stored on the workflow row (cm_po_wf.oc_date / cost_center_tally).
--   * Final status: billing.po_wo.approval_status ('sent_for_approval' → 'approved', or 'rejected' when
--     returned to the creator), the field Billing already shows.
--
-- PO At Glance (Commercial): its pages are removed from the app, but its tables are NOT dropped.
--   cm_oc_master / cm_oc_contacts / cm_oc_signoff / cm_oc_po_history / work-order files hold historical
--   POs, signatures and attachments, and cm_oc_signoff_assignees + cm_oc_employee_options +
--   cm_oc_current_user_can_configure are reused by Sign-off Assignment. cm_oc_master's OC No. / OC date /
--   Cost Center stay readable in Commercial for PO/WOs that have no workflow row (cm_po_wf_oc_details).
--
-- Safeguards
--   * Every action is a SECURITY DEFINER RPC that locks the row, checks the stage, the round (stale
--     screens) and that the caller is the assigned approver. Clients cannot write the cm_po_wf_* tables.
--   * billing.po_wo guard: ONLY for PO/WOs that have a workflow row, oc_number / approval_status /
--     approval_sent_at keep their stored value unless written by these RPCs (so a stale Commercial or
--     Billing save cannot undo Finance's OC No. or the approval). Other PO/WOs return immediately; the
--     trigger never raises.
--   * Append-only audit trail (cm_po_wf_log, no FK: survives PO/WO deletion).
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Commercial HOD becomes an assignable Sign-off Assignment slot (constraint only; no rows touched)
-- ---------------------------------------------------------------------------
ALTER TABLE public.cm_oc_signoff_assignees DROP CONSTRAINT IF EXISTS cm_oc_signoff_assignees_slot_check;
ALTER TABLE public.cm_oc_signoff_assignees ADD CONSTRAINT cm_oc_signoff_assignees_slot_check CHECK (slot IN (
  'COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE', 'BILLING_IR_SALARY', 'HR_OPERATIONS', 'SAFETY_HEAD',
  'TRAINING_MANAGER',
  'VP_COMMERCIAL', 'BILLING', 'IR', 'SALARY', 'OPERATIONS', 'ADMIN', 'PNC', 'ACCOUNTS', 'ARUN', 'ATIN'
));

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cm_po_wf_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  go_live_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.cm_po_wf_settings (id, go_live_at) VALUES (true, now()) ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE public.cm_po_wf_settings IS
  'Commercial PO/WO approval workflow: only PO/WOs created on/after go_live_at can be submitted.';

CREATE TABLE IF NOT EXISTS public.cm_po_wf (
  po_id uuid PRIMARY KEY REFERENCES billing.po_wo(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending', 'returned', 'approved')),
  current_stage text CHECK (current_stage IN ('CREATOR', 'COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE')),
  round integer NOT NULL DEFAULT 1 CHECK (round >= 1),
  submitted_by uuid NOT NULL,
  first_submitted_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  last_action text,
  last_action_by uuid,
  last_action_at timestamptz NOT NULL DEFAULT now(),
  last_remarks text,
  completed_at timestamptz,
  completed_by uuid,
  oc_date date,
  cost_center_tally text CHECK (cost_center_tally IS NULL OR char_length(cost_center_tally) <= 120),
  finance_set_by uuid,
  finance_set_at timestamptz,
  CONSTRAINT cm_po_wf_stage_matches_status CHECK (
    (status = 'approved' AND current_stage IS NULL)
    OR (status = 'returned' AND current_stage = 'CREATOR')
    OR (status = 'pending' AND current_stage IN ('COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE'))
  )
);
CREATE INDEX IF NOT EXISTS idx_cm_po_wf_status ON public.cm_po_wf (status, current_stage);

COMMENT ON TABLE public.cm_po_wf IS
  'One row per Commercial PO/WO submitted for approval. Written only by the cm_po_wf_* RPCs.';

-- Current signatures (one per stage). A return clears the later ones; every signature stays in cm_po_wf_log.
CREATE TABLE IF NOT EXISTS public.cm_po_wf_signoff (
  po_id uuid NOT NULL REFERENCES public.cm_po_wf(po_id) ON DELETE CASCADE,
  slot text NOT NULL CHECK (slot IN ('CREATOR', 'COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE')),
  round integer NOT NULL,
  signed_user_id uuid NOT NULL,
  signed_by text NOT NULL,
  employee_code text,
  signature jsonb,
  remarks text,
  signed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (po_id, slot)
);

CREATE TABLE IF NOT EXISTS public.cm_po_wf_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  po_id uuid NOT NULL,
  round integer,
  action text NOT NULL CHECK (action IN ('submitted', 'resubmitted', 'approved', 'returned', 'finance_details', 'completed')),
  stage text,
  return_to text,
  actor_id uuid,
  actor_name text,
  remarks text,
  changes jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cm_po_wf_log_po ON public.cm_po_wf_log (po_id, id DESC);

COMMENT ON TABLE public.cm_po_wf_log IS
  'Commercial PO/WO approval audit trail (who, stage, remarks, timestamps, OC changes). Append-only.';

CREATE TABLE IF NOT EXISTS public.cm_po_wf_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  po_id uuid,
  kind text NOT NULL CHECK (kind IN ('action_required', 'approved', 'returned', 'completed', 'info')),
  title text NOT NULL,
  body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_cm_po_wf_notifications_user ON public.cm_po_wf_notifications (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. RLS: no direct client access; reads and writes go through the RPCs below.
-- ---------------------------------------------------------------------------
ALTER TABLE public.cm_po_wf_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_po_wf ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_po_wf_signoff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_po_wf_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_po_wf_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.cm_po_wf_settings, public.cm_po_wf, public.cm_po_wf_signoff, public.cm_po_wf_log,
  public.cm_po_wf_notifications FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cm_po_wf_settings, public.cm_po_wf, public.cm_po_wf_signoff, public.cm_po_wf_log,
  public.cm_po_wf_notifications TO service_role;

CREATE OR REPLACE FUNCTION public.cm_po_wf_log_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'The approval audit trail cannot be changed or removed.' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_cm_po_wf_log_immutable ON public.cm_po_wf_log;
CREATE TRIGGER trg_cm_po_wf_log_immutable
  BEFORE UPDATE OR DELETE ON public.cm_po_wf_log
  FOR EACH ROW EXECUTE FUNCTION public.cm_po_wf_log_immutable();

-- ---------------------------------------------------------------------------
-- 4. Internal helpers (not callable by clients)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_stages()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY['CREATOR', 'COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE'];
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_stage_label(p_slot text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_slot
    WHEN 'CREATOR' THEN 'PO Creator'
    WHEN 'COMMERCIAL_MANAGER' THEN 'Commercial Manager'
    WHEN 'COMMERCIAL_HOD' THEN 'Commercial HOD'
    WHEN 'FINANCE' THEN 'Finance'
    ELSE p_slot END;
$$;

-- Commercial (Manpower / Training) access: the Commercial module / PO At Glance rule, or the Contract
-- Management sub-item.
CREATE OR REPLACE FUNCTION public.cm_po_wf_commercial_access()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.cm_oc_current_user_has_access()
    OR EXISTS (
      SELECT 1 FROM public.profiles p
       CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(to_jsonb(p.allowed_sub_modules)) = 'array' THEN to_jsonb(p.allowed_sub_modules) ELSE '[]'::jsonb END
       ) s(v)
       WHERE p.id = auth.uid() AND lower(btrim(s.v)) = 'commercialmt.po-entry'
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_is_finance_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.oc_current_user_is_finance() OR public.finance_po_current_user_has_master_access();
$$;

-- Manpower / Training / Fire Tender PO/WO (the Commercial MT line; R&M is a separate module).
CREATE OR REPLACE FUNCTION public.cm_po_wf_is_mt_vertical(p_vertical text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(btrim(COALESCE(p_vertical, 'manp'))) IN ('', 'manp', 'manpower', 'bill', 'training', 'trng', 'fire tender', 'ft', 'fire tender with crew', 'firetenderwithcrew');
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_go_live()
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT go_live_at FROM public.cm_po_wf_settings WHERE id;
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_actor_name(p_user uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT nullif(btrim(e.full_name), '') FROM public.admin_ifsp_employee_master e
      WHERE e.user_id = p_user ORDER BY CASE WHEN lower(coalesce(e.status, '')) = 'active' THEN 0 ELSE 1 END, e.id DESC LIMIT 1),
    (SELECT COALESCE(nullif(btrim(p.username), ''), nullif(btrim(p.email), '')) FROM public.profiles p WHERE p.id = p_user),
    'Unknown user');
$$;

-- Logins linked to the employee assigned to a slot (profiles first, then Employee Master).
CREATE OR REPLACE FUNCTION public.cm_po_wf_users_for_slot(p_slot text)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT u FROM (
    SELECT p.id AS u
      FROM public.cm_oc_signoff_assignees a
      JOIN public.profiles p ON lower(btrim(p.employee_code)) = lower(btrim(a.employee_code))
     WHERE a.slot = p_slot
    UNION
    SELECT e.user_id
      FROM public.cm_oc_signoff_assignees a
      JOIN public.admin_ifsp_employee_master e ON lower(btrim(e.employee_code)) = lower(btrim(a.employee_code))
     WHERE a.slot = p_slot
  ) x WHERE u IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_notify(p_users uuid[], p_po_id uuid, p_kind text, p_title text, p_body text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.cm_po_wf_notifications (user_id, po_id, kind, title, body)
  SELECT DISTINCT u, p_po_id, p_kind, p_title, p_body
    FROM unnest(COALESCE(p_users, ARRAY[]::uuid[])) AS t(u)
   WHERE u IS NOT NULL AND u IS DISTINCT FROM auth.uid();
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_po_label(p_po_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT concat_ws(' · ',
    COALESCE(nullif(btrim(p.po_wo_number), ''), 'PO/WO'),
    nullif(btrim(p.legal_name), ''),
    nullif(btrim(p.location_name), ''))
  FROM billing.po_wo p WHERE p.id = p_po_id;
$$;

-- Caller must be the employee assigned to the slot in Sign-off Assignment.
CREATE OR REPLACE FUNCTION public.cm_po_wf_assert_assignee(p_slot text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_a public.cm_oc_signoff_assignees%ROWTYPE;
  v_code text := nullif(btrim(COALESCE(public.oc_current_employee_code(), '')), '');
BEGIN
  SELECT * INTO v_a FROM public.cm_oc_signoff_assignees WHERE slot = p_slot;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No one is assigned to the % stage yet. Set it in Commercial → PO/WO Management → Sign-off Assignment.',
      public.cm_po_wf_stage_label(p_slot) USING ERRCODE = '42501';
  END IF;
  IF v_code IS NULL OR lower(btrim(v_a.employee_code)) <> lower(v_code) THEN
    RAISE EXCEPTION 'Only % (%) can sign the % stage.', v_a.employee_name, v_a.employee_code,
      public.cm_po_wf_stage_label(p_slot) USING ERRCODE = '42501';
  END IF;
END;
$$;

-- Records the caller's signature for a stage. Same rule as PO At Glance: the signer needs their Indus One
-- digital signature on file (cm_oc_user_signature).
-- True for an Indus One signature file of the signer's own employee code (signature/{code}/…), the same rule
-- the signature-file server routes use. Anything else (no file, another code's folder, '..') is not a signature.
CREATE OR REPLACE FUNCTION public.cm_po_wf_signature_valid(p_sig jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(
    nullif(btrim(p_sig ->> 'employeeCode'), '') IS NOT NULL
    AND char_length(btrim(COALESCE(p_sig ->> 'objectKey', ''))) > char_length('signature/' || btrim(p_sig ->> 'employeeCode') || '/')
    AND left(btrim(p_sig ->> 'objectKey'), char_length('signature/' || btrim(p_sig ->> 'employeeCode') || '/'))
        = 'signature/' || btrim(p_sig ->> 'employeeCode') || '/'
    AND position('..' in (p_sig ->> 'objectKey')) = 0,
    false);
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_sign(p_po_id uuid, p_slot text, p_round integer, p_remarks text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_sig jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.cm_po_wf_signoff s WHERE s.po_id = p_po_id AND s.slot = p_slot) THEN
    RAISE EXCEPTION 'The % stage is already signed.', public.cm_po_wf_stage_label(p_slot) USING ERRCODE = 'P0001';
  END IF;
  -- The signer's own saved signature (Indus One), captured at signing time; never anyone else's.
  v_sig := public.cm_oc_user_signature(v_uid);
  IF NOT public.cm_po_wf_signature_valid(v_sig) THEN
    RAISE EXCEPTION 'No digital signature was found for your employee code. Upload your signature in Indus One, then sign again.'
      USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.cm_po_wf_signoff (po_id, slot, round, signed_user_id, signed_by, employee_code, signature, remarks)
  VALUES (p_po_id, p_slot, p_round, v_uid, public.cm_po_wf_actor_name(v_uid),
          COALESCE(nullif(btrim(COALESCE(public.oc_current_employee_code(), '')), ''), v_sig ->> 'employeeCode'),
          v_sig, nullif(btrim(COALESCE(p_remarks, '')), ''));
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_log_action(
  p_po_id uuid, p_round integer, p_action text, p_stage text, p_remarks text,
  p_changes jsonb DEFAULT NULL, p_return_to text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.cm_po_wf_log (po_id, round, action, stage, return_to, actor_id, actor_name, remarks, changes)
  VALUES (p_po_id, p_round, p_action, p_stage, p_return_to, auth.uid(),
          CASE WHEN auth.uid() IS NULL THEN 'System' ELSE public.cm_po_wf_actor_name(auth.uid()) END,
          nullif(btrim(COALESCE(p_remarks, '')), ''), p_changes);
END;
$$;

-- Writes the PO/WO's own status / OC No. (the only place the workflow touches billing.po_wo).
CREATE OR REPLACE FUNCTION public.cm_po_wf_set_po_fields(p_po_id uuid, p_approval_status text, p_sent_at timestamptz,
  p_set_oc boolean DEFAULT false, p_oc_no text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM set_config('cm_po_wf.writing', 'on', true);
  UPDATE billing.po_wo SET
    approval_status = p_approval_status,
    approval_sent_at = COALESCE(p_sent_at, approval_sent_at),
    oc_number = CASE WHEN p_set_oc THEN p_oc_no ELSE oc_number END,
    updated_at = now()
  WHERE id = p_po_id;
  PERFORM set_config('cm_po_wf.writing', 'off', true);
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Guard on billing.po_wo — workflow PO/WOs only; never raises, never touches other rows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_po_wo_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('cm_po_wf.writing', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_po_wf w WHERE w.po_id = OLD.id) THEN
    RETURN NEW;
  END IF;
  NEW.oc_number := OLD.oc_number;
  NEW.approval_status := OLD.approval_status;
  NEW.approval_sent_at := OLD.approval_sent_at;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cm_po_wf_po_wo_guard ON billing.po_wo;
CREATE TRIGGER cm_po_wf_po_wo_guard
  BEFORE UPDATE ON billing.po_wo
  FOR EACH ROW EXECUTE FUNCTION public.cm_po_wf_po_wo_guard();

REVOKE ALL ON FUNCTION public.cm_po_wf_po_wo_guard() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. State (Commercial form, View PO/WO, Finance)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_state(p_po_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_po billing.po_wo%ROWTYPE;
  v_wf public.cm_po_wf%ROWTYPE;
  v_has boolean;
  v_code text := lower(btrim(COALESCE(public.oc_current_employee_code(), '')));
  v_eligible boolean;
  v_reason text;
  v_go_live timestamptz := public.cm_po_wf_go_live();
BEGIN
  IF v_uid IS NULL OR NOT (public.cm_po_wf_commercial_access() OR public.cm_po_wf_is_finance_user()) THEN
    RAISE EXCEPTION 'You do not have access to Commercial PO/WO approvals.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_po FROM billing.po_wo WHERE id = p_po_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('exists', false);
  END IF;
  SELECT * INTO v_wf FROM public.cm_po_wf WHERE po_id = p_po_id;
  v_has := FOUND;

  v_eligible := v_has OR (
    public.cm_po_wf_is_mt_vertical(v_po.vertical)
    AND v_go_live IS NOT NULL AND v_po.created_at >= v_go_live
    AND NOT COALESCE((to_jsonb(v_po) ->> 'is_supplementary')::boolean, false)
  );
  v_reason := CASE
    WHEN v_eligible THEN NULL
    WHEN NOT public.cm_po_wf_is_mt_vertical(v_po.vertical) THEN 'not_commercial_mt'
    WHEN COALESCE((to_jsonb(v_po) ->> 'is_supplementary')::boolean, false) THEN 'supplementary'
    ELSE 'existing_po' END;

  RETURN jsonb_build_object(
    'exists', true,
    'po_id', p_po_id,
    'eligible', v_eligible,
    'ineligible_reason', v_reason,
    'in_workflow', v_has,
    'status', CASE WHEN v_has THEN v_wf.status ELSE 'not_submitted' END,
    'current_stage', CASE WHEN v_has THEN v_wf.current_stage ELSE 'CREATOR' END,
    'round', CASE WHEN v_has THEN v_wf.round ELSE 0 END,
    'submitted_by', v_wf.submitted_by,
    'submitted_by_name', CASE WHEN v_has THEN public.cm_po_wf_actor_name(v_wf.submitted_by) END,
    'is_submitter', v_has AND v_wf.submitted_by = v_uid,
    'submitted_at', v_wf.submitted_at,
    'completed_at', v_wf.completed_at,
    'last_action', v_wf.last_action,
    'last_action_at', v_wf.last_action_at,
    'last_remarks', v_wf.last_remarks,
    'approval_status', v_po.approval_status,
    'oc', jsonb_build_object(
      'oc_no', CASE WHEN v_has THEN v_po.oc_number END,
      'oc_date', v_wf.oc_date,
      'cost_center_tally', v_wf.cost_center_tally,
      'finance_set_at', v_wf.finance_set_at),
    'is_finance_user', public.cm_po_wf_is_finance_user(),
    'can_commercial', public.cm_po_wf_commercial_access(),
    'my_signature_available', public.cm_po_wf_signature_valid(public.cm_oc_user_signature(v_uid)),
    'signoff', COALESCE((
      SELECT jsonb_object_agg(s.slot, jsonb_build_object(
        'signed_by', s.signed_by, 'signed_at', s.signed_at, 'employee_code', s.employee_code,
        'remarks', s.remarks, 'round', s.round, 'signed_user_id', s.signed_user_id,
        'has_signature', public.cm_po_wf_signature_valid(s.signature)))
        FROM public.cm_po_wf_signoff s WHERE s.po_id = p_po_id), '{}'::jsonb),
    'assignees', COALESCE((
      SELECT jsonb_object_agg(a.slot, jsonb_build_object(
        'employee_code', a.employee_code, 'employee_name', a.employee_name,
        'is_me', v_code <> '' AND lower(btrim(a.employee_code)) = v_code,
        'has_signature', EXISTS (
          SELECT 1 FROM public.cm_po_wf_users_for_slot(a.slot) u
           WHERE public.cm_po_wf_signature_valid(public.cm_oc_user_signature(u)))))
        FROM public.cm_oc_signoff_assignees a
       WHERE a.slot IN ('COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE')), '{}'::jsonb),
    'log', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', l.id, 'round', l.round, 'action', l.action, 'stage', l.stage, 'return_to', l.return_to,
        'actor_name', l.actor_name, 'remarks', l.remarks, 'changes', l.changes, 'created_at', l.created_at)
        ORDER BY l.id DESC)
        FROM public.cm_po_wf_log l WHERE l.po_id = p_po_id), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_list_status(p_po_ids uuid[])
RETURNS TABLE (po_id uuid, status text, current_stage text, round integer, submitted_at timestamptz, completed_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT (public.cm_po_wf_commercial_access() OR public.cm_po_wf_is_finance_user()) THEN
    RAISE EXCEPTION 'You do not have access to Commercial PO/WO approvals.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT w.po_id, w.status, w.current_stage, w.round, w.submitted_at, w.completed_at
      FROM public.cm_po_wf w WHERE w.po_id = ANY (COALESCE(p_po_ids, ARRAY[]::uuid[]));
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Submit / resubmit (PO Creator)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_submit(p_po_id uuid, p_remarks text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_po billing.po_wo%ROWTYPE;
  v_wf public.cm_po_wf%ROWTYPE;
  v_has boolean;
  v_round integer;
  v_action text;
  v_go_live timestamptz := public.cm_po_wf_go_live();
BEGIN
  IF v_uid IS NULL OR NOT public.cm_po_wf_commercial_access() THEN
    RAISE EXCEPTION 'You do not have access to Commercial PO/WO Management.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_po FROM billing.po_wo WHERE id = p_po_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Save the PO/WO before submitting it.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_wf FROM public.cm_po_wf WHERE po_id = p_po_id FOR UPDATE;
  v_has := FOUND;
  IF v_has AND v_wf.status <> 'returned' THEN
    RAISE EXCEPTION 'This PO/WO is already %.',
      CASE v_wf.status WHEN 'pending' THEN 'submitted and waiting for approval' ELSE 'approved' END USING ERRCODE = 'P0001';
  END IF;
  IF v_has AND v_wf.submitted_by IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Only the PO Creator (%) can resubmit this PO/WO.', public.cm_po_wf_actor_name(v_wf.submitted_by)
      USING ERRCODE = '42501';
  END IF;
  IF NOT v_has THEN
    -- Existing PO/WOs are never moved into the workflow.
    IF NOT public.cm_po_wf_is_mt_vertical(v_po.vertical) THEN
      RAISE EXCEPTION 'Only Manpower / Training / Fire Tender / Fire Tender with Crew PO/WOs use this approval workflow.' USING ERRCODE = 'P0001';
    END IF;
    IF v_go_live IS NULL OR v_po.created_at < v_go_live THEN
      RAISE EXCEPTION 'This PO/WO was created before the approval workflow went live and keeps its existing status.'
        USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE((to_jsonb(v_po) ->> 'is_supplementary')::boolean, false) THEN
      RAISE EXCEPTION 'Supplementary PO rows are not submitted separately.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF nullif(btrim(COALESCE(v_po.legal_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the client before submitting.' USING ERRCODE = 'P0001';
  END IF;

  v_round := CASE WHEN v_has THEN v_wf.round + 1 ELSE 1 END;
  v_action := CASE WHEN v_has THEN 'resubmitted' ELSE 'submitted' END;

  IF v_has THEN
    DELETE FROM public.cm_po_wf_signoff WHERE po_id = p_po_id;
    UPDATE public.cm_po_wf SET
      status = 'pending', current_stage = 'COMMERCIAL_MANAGER', round = v_round, submitted_at = now(),
      last_action = v_action, last_action_by = v_uid, last_action_at = now(),
      last_remarks = nullif(btrim(COALESCE(p_remarks, '')), ''), completed_at = NULL, completed_by = NULL
    WHERE po_id = p_po_id;
  ELSE
    INSERT INTO public.cm_po_wf (po_id, status, current_stage, round, submitted_by, last_action, last_action_by, last_remarks)
    VALUES (p_po_id, 'pending', 'COMMERCIAL_MANAGER', 1, v_uid, v_action, v_uid, nullif(btrim(COALESCE(p_remarks, '')), ''));
  END IF;

  PERFORM public.cm_po_wf_sign(p_po_id, 'CREATOR', v_round, p_remarks);
  PERFORM public.cm_po_wf_set_po_fields(p_po_id, 'sent_for_approval', now());
  PERFORM public.cm_po_wf_log_action(p_po_id, v_round, v_action, 'CREATOR', p_remarks);

  PERFORM public.cm_po_wf_notify(
    ARRAY(SELECT public.cm_po_wf_users_for_slot('COMMERCIAL_MANAGER')), p_po_id, 'action_required',
    'PO/WO waiting for your signature (Commercial Manager)',
    public.cm_po_wf_po_label(p_po_id) || CASE WHEN v_has THEN ' — resubmitted after correction' ELSE '' END);

  RETURN public.cm_po_wf_state(p_po_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Approve and sign (Commercial Manager, Commercial HOD). Finance signs in Master PO At Glance.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_approve(p_po_id uuid, p_stage text, p_round integer, p_remarks text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_wf public.cm_po_wf%ROWTYPE;
  v_next text;
  v_label text;
BEGIN
  IF v_uid IS NULL OR NOT public.cm_po_wf_commercial_access() THEN
    RAISE EXCEPTION 'You do not have access to Commercial PO/WO Management.' USING ERRCODE = '42501';
  END IF;
  IF p_stage NOT IN ('COMMERCIAL_MANAGER', 'COMMERCIAL_HOD') THEN
    RAISE EXCEPTION 'Finance signs in Finance → Master PO At Glance.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM billing.po_wo WHERE id = p_po_id FOR UPDATE;
  SELECT * INTO v_wf FROM public.cm_po_wf WHERE po_id = p_po_id FOR UPDATE;
  IF NOT FOUND OR v_wf.status <> 'pending' THEN
    RAISE EXCEPTION 'This PO/WO is not waiting for approval.' USING ERRCODE = 'P0001';
  END IF;
  IF v_wf.current_stage IS DISTINCT FROM p_stage THEN
    RAISE EXCEPTION 'This PO/WO is waiting for %, not %.', public.cm_po_wf_stage_label(v_wf.current_stage),
      public.cm_po_wf_stage_label(p_stage) USING ERRCODE = 'P0001';
  END IF;
  IF p_round IS DISTINCT FROM v_wf.round THEN
    RAISE EXCEPTION 'This PO/WO changed since you opened it. Reload and review it again.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.cm_po_wf_assert_assignee(p_stage);

  PERFORM public.cm_po_wf_sign(p_po_id, p_stage, v_wf.round, p_remarks);
  v_next := CASE p_stage WHEN 'COMMERCIAL_MANAGER' THEN 'COMMERCIAL_HOD' ELSE 'FINANCE' END;
  UPDATE public.cm_po_wf SET
    current_stage = v_next, last_action = 'approved', last_action_by = v_uid, last_action_at = now(),
    last_remarks = nullif(btrim(COALESCE(p_remarks, '')), '')
  WHERE po_id = p_po_id;
  PERFORM public.cm_po_wf_log_action(p_po_id, v_wf.round, 'approved', p_stage, p_remarks);

  v_label := public.cm_po_wf_po_label(p_po_id);
  PERFORM public.cm_po_wf_notify(
    ARRAY(SELECT public.cm_po_wf_users_for_slot(v_next)), p_po_id, 'action_required',
    CASE v_next WHEN 'COMMERCIAL_HOD' THEN 'PO/WO waiting for your signature (Commercial HOD)'
                ELSE 'PO/WO waiting for Finance: enter OC details and sign' END,
    v_label);
  PERFORM public.cm_po_wf_notify(ARRAY[v_wf.submitted_by], p_po_id, 'approved',
    public.cm_po_wf_stage_label(p_stage) || ' signed your PO/WO', v_label || ' — next: ' || public.cm_po_wf_stage_label(v_next));

  RETURN public.cm_po_wf_state(p_po_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. Return (reject) with remarks — to the PO Creator, or to an earlier approver for re-review.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_return(
  p_po_id uuid, p_stage text, p_round integer, p_return_to text, p_remarks text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_wf public.cm_po_wf%ROWTYPE;
  v_stages text[] := public.cm_po_wf_stages();
  v_to text := COALESCE(nullif(btrim(p_return_to), ''), 'CREATOR');
  v_recipients uuid[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'You do not have access to this PO/WO.' USING ERRCODE = '42501';
  END IF;
  IF p_stage = 'FINANCE' THEN
    IF NOT public.cm_po_wf_is_finance_user() THEN
      RAISE EXCEPTION 'Only the Finance Department can act on the Finance stage.' USING ERRCODE = '42501';
    END IF;
  ELSIF NOT public.cm_po_wf_commercial_access() THEN
    RAISE EXCEPTION 'You do not have access to Commercial PO/WO Management.' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(COALESCE(p_remarks, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter remarks explaining what must be corrected.' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM billing.po_wo WHERE id = p_po_id FOR UPDATE;
  SELECT * INTO v_wf FROM public.cm_po_wf WHERE po_id = p_po_id FOR UPDATE;
  IF NOT FOUND OR v_wf.status <> 'pending' THEN
    RAISE EXCEPTION 'This PO/WO is not waiting for approval.' USING ERRCODE = 'P0001';
  END IF;
  IF v_wf.current_stage IS DISTINCT FROM p_stage THEN
    RAISE EXCEPTION 'This PO/WO is waiting for %, not %.', public.cm_po_wf_stage_label(v_wf.current_stage),
      public.cm_po_wf_stage_label(p_stage) USING ERRCODE = 'P0001';
  END IF;
  IF p_round IS DISTINCT FROM v_wf.round THEN
    RAISE EXCEPTION 'This PO/WO changed since you opened it. Reload and review it again.' USING ERRCODE = 'P0001';
  END IF;
  IF array_position(v_stages, v_to) IS NULL OR array_position(v_stages, v_to) >= array_position(v_stages, p_stage) THEN
    RAISE EXCEPTION 'A PO/WO can only be returned to an earlier stage.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.cm_po_wf_assert_assignee(p_stage);

  -- Signatures from the return stage on are cleared (they stay in the audit trail).
  DELETE FROM public.cm_po_wf_signoff s
   WHERE s.po_id = p_po_id AND s.slot = ANY (v_stages[array_position(v_stages, v_to):array_length(v_stages, 1)]);

  UPDATE public.cm_po_wf SET
    status = CASE WHEN v_to = 'CREATOR' THEN 'returned' ELSE 'pending' END,
    current_stage = v_to,
    last_action = 'returned', last_action_by = v_uid, last_action_at = now(),
    last_remarks = btrim(p_remarks)
  WHERE po_id = p_po_id;
  IF v_to = 'CREATOR' THEN
    PERFORM public.cm_po_wf_set_po_fields(p_po_id, 'rejected', NULL);
  END IF;
  PERFORM public.cm_po_wf_log_action(p_po_id, v_wf.round, 'returned', p_stage, p_remarks, NULL, v_to);

  v_recipients := ARRAY[v_wf.submitted_by];
  IF v_to <> 'CREATOR' THEN
    v_recipients := v_recipients || ARRAY(SELECT public.cm_po_wf_users_for_slot(v_to));
  END IF;
  PERFORM public.cm_po_wf_notify(v_recipients, p_po_id, 'returned',
    'PO/WO returned by ' || public.cm_po_wf_stage_label(p_stage) || ' to ' || public.cm_po_wf_stage_label(v_to),
    public.cm_po_wf_po_label(p_po_id) || ' — ' || btrim(p_remarks));

  RETURN public.cm_po_wf_state(p_po_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- 10. Finance (Finance → Master PO At Glance → Commercial OC approvals)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_finance_list()
RETURNS TABLE (
  po_id uuid, po_wo_number text, legal_name text, location_name text, site_id text, vertical text,
  total_contract_value numeric, start_date date, end_date date,
  status text, current_stage text, round integer, submitted_by_name text, submitted_at timestamptz,
  completed_at timestamptz, oc_no text, oc_date date, cost_center_tally text, last_remarks text,
  po_date date, signed_slots text[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.cm_po_wf_is_finance_user() THEN
    RAISE EXCEPTION 'Only the Finance Department can open Commercial OC approvals.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT w.po_id, p.po_wo_number, p.legal_name, p.location_name, p.site_id, p.vertical,
           p.total_contract_value, p.start_date, p.end_date,
           w.status, w.current_stage, w.round, public.cm_po_wf_actor_name(w.submitted_by), w.submitted_at,
           w.completed_at, p.oc_number, w.oc_date, w.cost_center_tally, w.last_remarks,
           p.po_date,
           -- Stages signed in the current round (Finance → Master PO At Glance "Approval" column).
           COALESCE((SELECT array_agg(s.slot ORDER BY s.slot) FROM public.cm_po_wf_signoff s
                      WHERE s.po_id = w.po_id AND s.round = w.round), '{}')
      FROM public.cm_po_wf w
      JOIN billing.po_wo p ON p.id = w.po_id
     WHERE w.status = 'approved'
        OR (w.status = 'pending' AND w.current_stage = 'FINANCE')
     ORDER BY CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END, w.last_action_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_finance_detail(p_po_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.cm_po_wf_is_finance_user() THEN
    RAISE EXCEPTION 'Only the Finance Department can open Commercial OC approvals.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_po_wf w WHERE w.po_id = p_po_id) THEN
    RAISE EXCEPTION 'This PO/WO has not been submitted for approval.' USING ERRCODE = 'P0001';
  END IF;
  SELECT to_jsonb(p) - 'update_history' INTO v_po FROM billing.po_wo p WHERE p.id = p_po_id;
  RETURN jsonb_build_object('po', v_po, 'workflow', public.cm_po_wf_state(p_po_id));
END;
$$;

-- Finance enters OC No. / OC No. Date / Cost Center in Tally and signs; this completes the workflow.
CREATE OR REPLACE FUNCTION public.cm_po_wf_finance_approve(
  p_po_id uuid, p_round integer, p_oc_no text, p_oc_date date, p_cost_center_tally text, p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_wf public.cm_po_wf%ROWTYPE;
  v_po billing.po_wo%ROWTYPE;
  v_oc text := nullif(btrim(COALESCE(p_oc_no, '')), '');
  v_cc text := nullif(btrim(COALESCE(p_cost_center_tally, '')), '');
  v_changes jsonb;
  v_label text;
BEGIN
  IF v_uid IS NULL OR NOT public.cm_po_wf_is_finance_user() THEN
    RAISE EXCEPTION 'Only the Finance Department can sign the Finance stage.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_po FROM billing.po_wo WHERE id = p_po_id FOR UPDATE;
  SELECT * INTO v_wf FROM public.cm_po_wf WHERE po_id = p_po_id FOR UPDATE;
  IF NOT FOUND OR v_wf.status <> 'pending' OR v_wf.current_stage IS DISTINCT FROM 'FINANCE' THEN
    RAISE EXCEPTION 'This PO/WO is not waiting for Finance.' USING ERRCODE = 'P0001';
  END IF;
  IF p_round IS DISTINCT FROM v_wf.round THEN
    RAISE EXCEPTION 'This PO/WO changed since you opened it. Reload and review it again.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.cm_po_wf_assert_assignee('FINANCE');
  IF v_oc IS NULL OR p_oc_date IS NULL OR v_cc IS NULL THEN
    RAISE EXCEPTION 'Enter OC No., OC No. Date and Cost Center in Tally before signing.' USING ERRCODE = 'P0001';
  END IF;
  IF char_length(v_oc) > 80 OR char_length(v_cc) > 120 THEN
    RAISE EXCEPTION 'OC No. (80) or Cost Center in Tally (120) is too long.' USING ERRCODE = '22001';
  END IF;

  v_changes := jsonb_strip_nulls(jsonb_build_object(
    'oc_no', CASE WHEN v_po.oc_number IS DISTINCT FROM v_oc THEN jsonb_build_object('from', v_po.oc_number, 'to', v_oc) END,
    'oc_date', CASE WHEN v_wf.oc_date IS DISTINCT FROM p_oc_date THEN jsonb_build_object('from', v_wf.oc_date, 'to', p_oc_date) END,
    'cost_center_tally', CASE WHEN v_wf.cost_center_tally IS DISTINCT FROM v_cc
                              THEN jsonb_build_object('from', v_wf.cost_center_tally, 'to', v_cc) END));

  PERFORM public.cm_po_wf_sign(p_po_id, 'FINANCE', v_wf.round, p_remarks);
  UPDATE public.cm_po_wf SET
    status = 'approved', current_stage = NULL,
    oc_date = p_oc_date, cost_center_tally = v_cc, finance_set_by = v_uid, finance_set_at = now(),
    last_action = 'completed', last_action_by = v_uid, last_action_at = now(),
    last_remarks = nullif(btrim(COALESCE(p_remarks, '')), ''), completed_at = now(), completed_by = v_uid
  WHERE po_id = p_po_id;
  PERFORM public.cm_po_wf_set_po_fields(p_po_id, 'approved', NULL, true, v_oc);

  IF v_changes <> '{}'::jsonb THEN
    PERFORM public.cm_po_wf_log_action(p_po_id, v_wf.round, 'finance_details', 'FINANCE', NULL, v_changes);
  END IF;
  PERFORM public.cm_po_wf_log_action(p_po_id, v_wf.round, 'completed', 'FINANCE', p_remarks);

  v_label := public.cm_po_wf_po_label(p_po_id);
  PERFORM public.cm_po_wf_notify(
    ARRAY[v_wf.submitted_by]
      || ARRAY(SELECT public.cm_po_wf_users_for_slot('COMMERCIAL_MANAGER'))
      || ARRAY(SELECT public.cm_po_wf_users_for_slot('COMMERCIAL_HOD')),
    p_po_id, 'completed', 'PO/WO approved — OC details entered by Finance',
    v_label || ' — OC No. ' || v_oc);

  RETURN public.cm_po_wf_state(p_po_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- 11. Read-only OC details for Commercial (Add / Edit / View PO/WO, list, Contact Log)
--     Workflow PO/WOs: billing.po_wo.oc_number + cm_po_wf.oc_date / cost_center_tally (Finance).
--     Other PO/WOs: the latest Commercial PO At Glance record (cm_oc_master) with the same PO/WO No.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cm_po_wf_oc_details(p_po_ids uuid[])
RETURNS TABLE (
  po_id uuid, source text, oc_no text, oc_date date, cost_center_tally text,
  wf_status text, current_stage text, match_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT (public.cm_po_wf_commercial_access() OR public.cm_po_wf_is_finance_user()) THEN
    RAISE EXCEPTION 'You do not have access to Commercial Contract Management.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    WITH wanted AS (
      SELECT p.id, p.oc_number, lower(btrim(COALESCE(p.po_wo_number, ''))) AS k
        FROM billing.po_wo p WHERE p.id = ANY (COALESCE(p_po_ids, ARRAY[]::uuid[]))
    ),
    legacy AS (
      SELECT w.id, m.oc_no, m.oc_date, m.cost_center_tally,
             count(*) OVER (PARTITION BY w.id) AS n,
             row_number() OVER (PARTITION BY w.id ORDER BY m.created_at DESC) AS rn
        FROM wanted w
        JOIN public.cm_oc_master m ON w.k <> '' AND lower(btrim(m.po_wo_no)) = w.k
    )
    SELECT w.id,
           CASE WHEN f.po_id IS NOT NULL THEN 'workflow' WHEN l.id IS NOT NULL THEN 'po_at_glance' ELSE 'none' END,
           CASE WHEN f.po_id IS NOT NULL THEN CASE WHEN f.finance_set_at IS NOT NULL THEN w.oc_number END ELSE l.oc_no END,
           CASE WHEN f.po_id IS NOT NULL THEN f.oc_date ELSE l.oc_date END,
           CASE WHEN f.po_id IS NOT NULL THEN f.cost_center_tally ELSE l.cost_center_tally END,
           COALESCE(f.status, 'not_submitted'),
           f.current_stage,
           COALESCE(l.n, 0)::integer
      FROM wanted w
      LEFT JOIN public.cm_po_wf f ON f.po_id = w.id
      LEFT JOIN legacy l ON l.id = w.id AND l.rn = 1;
END;
$$;

-- ---------------------------------------------------------------------------
-- 12. In-app notifications (own only)
-- ---------------------------------------------------------------------------
-- Signature image for one signed box (server route /api/commercial/po-wo/signature-file). Returns the
-- signature captured when that stage was signed, so a box only ever shows its own signer's signature.
-- NULL when the stage is unsigned or its signature is not a valid Indus One file.
CREATE OR REPLACE FUNCTION public.cm_po_wf_signature_file(p_po_id uuid, p_slot text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sig jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT (public.cm_po_wf_commercial_access() OR public.cm_po_wf_is_finance_user()) THEN
    RAISE EXCEPTION 'You do not have access to Commercial PO/WO approvals.' USING ERRCODE = '42501';
  END IF;
  SELECT s.signature INTO v_sig FROM public.cm_po_wf_signoff s
   WHERE s.po_id = p_po_id AND s.slot = upper(btrim(COALESCE(p_slot, '')));
  IF NOT public.cm_po_wf_signature_valid(v_sig) THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'employeeCode', btrim(v_sig ->> 'employeeCode'),
    'objectKey', btrim(v_sig ->> 'objectKey'),
    'contentType', COALESCE(nullif(btrim(v_sig ->> 'contentType'), ''), 'image/png'));
END;
$$;

-- The signed-in user's own saved signature, for the preview shown before they sign. NULL when none is on file.
CREATE OR REPLACE FUNCTION public.cm_po_wf_my_signature_file()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sig jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT (public.cm_po_wf_commercial_access() OR public.cm_po_wf_is_finance_user()) THEN
    RAISE EXCEPTION 'You do not have access to Commercial PO/WO approvals.' USING ERRCODE = '42501';
  END IF;
  v_sig := public.cm_oc_user_signature(auth.uid());
  IF NOT public.cm_po_wf_signature_valid(v_sig) THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'employeeCode', btrim(v_sig ->> 'employeeCode'),
    'objectKey', btrim(v_sig ->> 'objectKey'),
    'contentType', COALESCE(nullif(btrim(v_sig ->> 'contentType'), ''), 'image/png'));
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_my_notifications(p_limit integer DEFAULT 40)
RETURNS TABLE (id bigint, po_id uuid, kind text, title text, body text, created_at timestamptz, read_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT n.id, n.po_id, n.kind, n.title, n.body, n.created_at, n.read_at
    FROM public.cm_po_wf_notifications n
   WHERE n.user_id = auth.uid()
   ORDER BY n.created_at DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 200);
$$;

CREATE OR REPLACE FUNCTION public.cm_po_wf_mark_notifications_read(p_ids bigint[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer;
BEGIN
  UPDATE public.cm_po_wf_notifications SET read_at = now()
   WHERE user_id = auth.uid() AND read_at IS NULL
     AND (p_ids IS NULL OR id = ANY (p_ids));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- ---------------------------------------------------------------------------
-- 13. Grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.cm_po_wf_log_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_go_live() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_actor_name(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_users_for_slot(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_notify(uuid[], uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_po_label(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_assert_assignee(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_sign(uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_signature_valid(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_log_action(uuid, integer, text, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_set_po_fields(uuid, text, timestamptz, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_po_wf_commercial_access() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_is_finance_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_state(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_list_status(uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_submit(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_approve(uuid, text, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_return(uuid, text, integer, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_finance_list() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_finance_detail(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_finance_approve(uuid, integer, text, date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_oc_details(uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_signature_file(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_my_signature_file() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_my_notifications(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cm_po_wf_mark_notifications_read(bigint[]) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.cm_po_wf_commercial_access() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_is_finance_user() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_state(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_list_status(uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_submit(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_approve(uuid, text, integer, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_return(uuid, text, integer, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_finance_list() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_finance_detail(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_finance_approve(uuid, integer, text, date, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_oc_details(uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_signature_file(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_my_signature_file() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_my_notifications(integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cm_po_wf_mark_notifications_read(bigint[]) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
