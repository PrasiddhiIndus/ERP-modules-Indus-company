-- =============================================================================
-- Recruitment → Onboarding → Employee Master, one continuous record.
--
--   Offer accepted  → an Employee Master row is created with status 'Onboarding', prefilled
--                     from the candidate, the accepted offer and the requisition.
--   Before joining  → candidate and draft stay in step in both directions; documents uploaded
--                     on either side show on the other with the same status.
--   Joined          → the existing conversion activates that same row (no second employee).
--   Closed          → the draft becomes 'Onboarding Cancelled' (nothing is deleted).
--
-- No existing employee or candidate row is changed by this migration. Candidates who are already
-- past offer acceptance get their draft the next time they change, or from Onboarding → Create record.
-- A draft has no employee code and uses the candidate number as a temporary employee ID, so the
-- code and ID sequences only move when somebody really joins.
--
-- Deploy the frontend and API server first, then apply this file.
-- Rollback: supabase/rollbacks/20261203160000_recruitment_onboarding_employee_draft_down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Employees a candidate must not be duplicated against.
CREATE OR REPLACE FUNCTION public.admin_recruitment_employee_is_current(p_status text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT coalesce(lower(btrim(p_status)), 'active')
    NOT IN ('inactive', 'left', 'resigned', 'terminated', 'exited', 'relieved', 'onboarding cancelled')
$$;

-- Offer accepted up to joined, and still open.
CREATE OR REPLACE FUNCTION public.admin_recruitment_is_onboarding(p_stage text, p_outcome text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_outcome IS NULL
    AND p_stage IN ('offer_accepted', 'appointment', 'documents', 'ready_to_join', 'joined')
$$;

-- Changes made on the Employee Master side of a candidate still in recruitment need the same
-- recruitment permission as making them in Recruitment. Direct database sessions are trusted.
CREATE OR REPLACE FUNCTION public.admin_recruitment_require_for_onboarding(p_cap text, p_what text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL AND coalesce(auth.role(), '') NOT IN ('anon', 'authenticated') THEN
    RETURN;
  END IF;
  IF NOT public.admin_recruitment_can(p_cap) THEN
    RAISE EXCEPTION 'This person is still in recruitment. You need Recruitment % access to change %.', p_cap, p_what
      USING ERRCODE = '42501';
  END IF;
END;
$$;

-- Same onboarding problem again: keep one timeline entry instead of one per retry.
CREATE OR REPLACE FUNCTION public.admin_recruitment_log_onboarding_issue(
  p_candidate_id uuid,
  p_action text,
  p_summary text,
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_last record;
BEGIN
  SELECT action, details INTO v_last
  FROM public.admin_recruitment_events
  WHERE candidate_id = p_candidate_id AND entity_type = 'onboarding'
  ORDER BY id DESC LIMIT 1;
  IF FOUND AND v_last.action = p_action AND v_last.details = p_details THEN
    RETURN;
  END IF;
  PERFORM public.admin_recruitment_log(
    p_candidate_id, (SELECT requisition_id FROM public.admin_recruitment_candidates WHERE id = p_candidate_id),
    'onboarding', p_candidate_id, p_action, NULL, NULL, p_summary, p_details
  );
END;
$$;

-- Letter generation used to store a best-guess employee (even by name) on the candidate. Such a guess
-- is not a link: only a conversion, the candidate's own draft or HR's confirmation is.
CREATE OR REPLACE FUNCTION public.admin_recruitment_linked_employee(p_candidate public.admin_recruitment_candidates)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id
  FROM public.admin_ifsp_employee_master e
  WHERE e.id = p_candidate.employee_master_id
    AND (
      p_candidate.stage = 'employee_created'
      OR e.status IN ('Onboarding', 'Onboarding Cancelled')
      OR EXISTS (
        SELECT 1 FROM public.admin_recruitment_events v
        WHERE v.candidate_id = p_candidate.id
          AND v.action = 'onboarding_linked'
          AND v.details ->> 'employeeMasterId' = e.id::text
      )
    )
$$;

-- Current employees with the candidate's mobile or email, other than the candidate's own draft.
CREATE OR REPLACE FUNCTION public.admin_recruitment_employee_matches(p_candidate_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'employeeId', e.employee_id, 'employeeCode', e.employee_code,
           'name', e.full_name, 'designation', e.designation, 'status', e.status
         ) ORDER BY e.id), '[]'::jsonb)
  FROM public.admin_recruitment_candidates c
  JOIN public.admin_ifsp_employee_master e
    ON public.admin_recruitment_employee_is_current(e.status)
   AND (
     (c.phone_key IS NOT NULL AND public.admin_recruitment_phone_key(e.personal_no) = c.phone_key)
     OR (c.email_key IS NOT NULL AND public.admin_recruitment_email_key(e.email_id) = c.email_key)
     OR e.id = public.admin_recruitment_linked_employee(c)
   )
  WHERE c.id = p_candidate_id
    AND NOT (e.id IS NOT DISTINCT FROM c.employee_master_id AND e.status = 'Onboarding')
$$;

-- Mandatory Employee Master details still missing before activation. The employee code is not
-- listed: it is allotted when the draft is activated.
CREATE OR REPLACE FUNCTION public.admin_onboarding_missing_fields(p_employee public.admin_ifsp_employee_master)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('key', f.key, 'label', f.label) ORDER BY f.pos), '[]'::jsonb)
  FROM (VALUES
    (1, 'employment_type', 'Employment type', p_employee.employment_type),
    (2, 'date_of_joining', 'Date of joining', p_employee.date_of_joining::text),
    (3, 'department', 'Department', p_employee.department),
    (4, 'designation', 'Designation', CASE WHEN lower(btrim(p_employee.designation)) = 'pending' THEN NULL ELSE p_employee.designation END),
    (5, 'personal_no', 'Personal phone', p_employee.personal_no),
    (6, 'aadhar_no', 'Aadhaar number', p_employee.aadhar_no),
    (7, 'pan_card_no', 'PAN', p_employee.pan_card_no),
    (8, 'bank_account_no', 'Bank account', p_employee.bank_account_no),
    (9, 'ifsc_code', 'IFSC', p_employee.ifsc_code),
    (10, 'l1_manager_code', 'L1 manager', p_employee.l1_manager_code)
  ) AS f(pos, key, label, value)
  WHERE btrim(coalesce(f.value, '')) = ''
$$;

-- ---------------------------------------------------------------------------
-- Documents: copy recruitment uploads into empty Employee Master checklist rows.
-- A document that already has a file on the employee is never overwritten.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_recruitment_pull_documents(p_candidate_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp bigint;
  v_count integer;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  SELECT public.admin_recruitment_linked_employee(c) INTO v_emp FROM public.admin_recruitment_candidates c WHERE c.id = p_candidate_id;
  IF v_emp IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);

  INSERT INTO public.admin_employee_master_documents (employee_master_id, document_key, label, required)
  SELECT v_emp, t.key, t.label, t.required
  FROM public.admin_recruitment_document_types t
  WHERE t.active
     OR EXISTS (
       SELECT 1 FROM public.admin_recruitment_candidate_documents cd
       WHERE cd.candidate_id = p_candidate_id AND cd.document_key = t.key AND cd.file IS NOT NULL
     )
  ON CONFLICT (employee_master_id, document_key) DO NOTHING;

  UPDATE public.admin_employee_master_documents d SET
    status = cd.status,
    file = cd.file,
    submitted_at = cd.submitted_at,
    submitted_via = CASE cd.submitted_via WHEN 'candidate_link' THEN 'employee_link' ELSE cd.submitted_via END,
    submission_count = cd.submission_count,
    reviewed_by = cd.reviewed_by,
    reviewed_by_name = cd.reviewed_by_name,
    reviewed_at = cd.reviewed_at,
    rejection_reason = cd.rejection_reason,
    version = d.version + 1
  FROM public.admin_recruitment_candidate_documents cd
  WHERE d.employee_master_id = v_emp
    AND cd.candidate_id = p_candidate_id
    AND cd.document_key = d.document_key
    AND cd.file IS NOT NULL
    AND d.file IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- Create or refresh the Employee Master draft for one candidate.
-- Safe to repeat: the candidate row and a shared lock are held, and an existing draft is reused.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_recruitment_sync_employee(
  p_candidate_id uuid,
  p_refresh_offer boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_o public.admin_recruitment_offers%rowtype;
  v_r public.admin_recruitment_requisitions%rowtype;
  v_e public.admin_ifsp_employee_master%rowtype;
  v_matches jsonb;
  v_doj date;
  v_email text;
  v_id bigint;
  v_revived boolean := false;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;
  IF v_c.stage = 'employee_created' THEN
    RETURN jsonb_build_object('status', 'converted', 'employeeMasterId', v_c.employee_master_id);
  END IF;
  SELECT * INTO v_e FROM public.admin_ifsp_employee_master
  WHERE id = public.admin_recruitment_linked_employee(v_c) FOR UPDATE;

  -- Closed, or moved back before acceptance: keep the draft, take it out of onboarding.
  IF NOT public.admin_recruitment_is_onboarding(v_c.stage, v_c.outcome) THEN
    IF v_e.status = 'Onboarding' THEN
      PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
      UPDATE public.admin_ifsp_employee_master SET
        status = 'Onboarding Cancelled',
        status_reason = coalesce('Recruitment closed: ' || replace(v_c.outcome, '_', ' '), 'Recruitment moved back before offer acceptance'),
        status_changed_at = now(),
        updated_at = now()
      WHERE id = v_e.id;
      PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
      PERFORM public.admin_recruitment_log(
        v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_cancelled', NULL, NULL,
        'Onboarding stopped — the Employee Master draft was cancelled, not deleted',
        jsonb_build_object('employeeMasterId', v_e.id)
      );
    END IF;
    RETURN jsonb_build_object('status', 'not_onboarding');
  END IF;

  SELECT * INTO v_o FROM public.admin_recruitment_offers
  WHERE candidate_id = p_candidate_id AND status = 'accepted'
  ORDER BY responded_at DESC NULLS LAST LIMIT 1;
  SELECT * INTO v_r FROM public.admin_recruitment_requisitions WHERE id = v_c.requisition_id;
  v_doj := coalesce(v_c.actual_joining_date, v_c.expected_joining_date, v_o.joining_date);

  -- Linked to somebody who is already an employee: that record is theirs, leave it alone.
  IF v_e.id IS NOT NULL AND coalesce(v_e.status, '') NOT IN ('Onboarding', 'Onboarding Cancelled') THEN
    RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', v_e.id);
  END IF;

  -- Candidate numbers are unique, so a draft that lost its link can be recognised and reused.
  IF v_e.id IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('admin_recruitment:employee_conversion', 0));
    SELECT * INTO v_e FROM public.admin_ifsp_employee_master e
    WHERE e.employee_id = v_c.candidate_no AND e.status IN ('Onboarding', 'Onboarding Cancelled')
      AND NOT EXISTS (SELECT 1 FROM public.admin_recruitment_candidates x WHERE x.employee_master_id = e.id)
    ORDER BY e.id DESC LIMIT 1 FOR UPDATE;
    IF v_e.id IS NOT NULL THEN
      UPDATE public.admin_recruitment_candidates SET employee_master_id = v_e.id WHERE id = v_c.id;
    END IF;
  END IF;

  IF v_e.id IS NOT NULL THEN
    v_revived := v_e.status = 'Onboarding Cancelled';
    PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
    UPDATE public.admin_ifsp_employee_master e SET
      status = 'Onboarding',
      status_reason = CASE WHEN v_revived THEN NULL ELSE e.status_reason END,
      status_changed_at = CASE WHEN v_revived THEN now() ELSE e.status_changed_at END,
      full_name = s.full_name,
      personal_no = s.personal_no,
      email_id = s.email_id,
      gender = s.gender,
      date_of_birth = s.date_of_birth,
      qualification = s.qualification,
      educational_qualification = s.qualification,
      other_experience = s.other_experience,
      years_of_experience = s.years_of_experience,
      date_of_joining = s.date_of_joining,
      designation = s.designation,
      department = s.department,
      location = s.location,
      updated_at = now()
    FROM (
      SELECT
        coalesce(public.admin_recruitment_clean(v_c.full_name), v_e.full_name) AS full_name,
        coalesce(v_c.phone, v_e.personal_no) AS personal_no,
        coalesce(v_c.email, v_e.email_id) AS email_id,
        coalesce(v_c.gender, v_e.gender) AS gender,
        coalesce(v_c.date_of_birth, v_e.date_of_birth) AS date_of_birth,
        coalesce(v_c.qualification, v_e.educational_qualification, v_e.qualification) AS qualification,
        coalesce(v_e.other_experience, v_c.experience_years) AS other_experience,
        coalesce(v_e.years_of_experience, v_c.experience_years) AS years_of_experience,
        coalesce(v_doj, v_e.date_of_joining) AS date_of_joining,
        CASE WHEN p_refresh_offer OR v_revived OR lower(btrim(v_e.designation)) IN ('', 'pending')
             THEN coalesce(public.admin_recruitment_clean(v_o.designation), public.admin_recruitment_clean(v_r.designation), v_e.designation)
             ELSE v_e.designation END AS designation,
        CASE WHEN p_refresh_offer OR v_revived OR btrim(v_e.department) = ''
             THEN coalesce(public.admin_recruitment_clean(v_o.department), public.admin_recruitment_clean(v_r.department), v_e.department)
             ELSE v_e.department END AS department,
        CASE WHEN p_refresh_offer OR v_revived OR btrim(coalesce(v_e.location, '')) = ''
             THEN coalesce(public.admin_recruitment_clean(v_o.location), public.admin_recruitment_clean(v_r.location), v_e.location)
             ELSE v_e.location END AS location
    ) s
    WHERE e.id = v_e.id
      AND (v_revived OR (
        e.full_name, e.personal_no, e.email_id, e.gender, e.date_of_birth, e.educational_qualification,
        e.other_experience, e.years_of_experience, e.date_of_joining, e.designation, e.department, e.location
      ) IS DISTINCT FROM (
        s.full_name, s.personal_no, s.email_id, s.gender, s.date_of_birth, s.qualification,
        s.other_experience, s.years_of_experience, s.date_of_joining, s.designation, s.department, s.location
      ));
    PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
    IF v_revived THEN
      PERFORM public.admin_recruitment_log(
        v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_resumed', NULL, NULL,
        'Onboarding resumed on the same Employee Master draft', jsonb_build_object('employeeMasterId', v_e.id)
      );
    END IF;
    PERFORM public.admin_recruitment_pull_documents(v_c.id);
    -- An earlier problem is over: say so, or Onboarding would keep showing it.
    IF (SELECT action FROM public.admin_recruitment_events
        WHERE candidate_id = v_c.id AND entity_type = 'onboarding' ORDER BY id DESC LIMIT 1)
       IN ('onboarding_needs_review', 'onboarding_needs_joining_date', 'onboarding_sync_failed') THEN
      PERFORM public.admin_recruitment_log(
        v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_synced', NULL, NULL,
        'Employee Master draft is up to date again', jsonb_build_object('employeeMasterId', v_e.id)
      );
    END IF;
    RETURN jsonb_build_object('status', 'draft', 'created', false, 'employeeMasterId', v_e.id);
  END IF;

  v_matches := public.admin_recruitment_employee_matches(p_candidate_id);
  IF jsonb_array_length(v_matches) > 0 THEN
    PERFORM public.admin_recruitment_log_onboarding_issue(
      v_c.id, 'onboarding_needs_review',
      'Onboarding needs review — an employee with the same mobile number or email already exists',
      jsonb_build_object('matches', v_matches)
    );
    RETURN jsonb_build_object('status', 'duplicate', 'matches', v_matches);
  END IF;

  IF v_doj IS NULL THEN
    PERFORM public.admin_recruitment_log_onboarding_issue(
      v_c.id, 'onboarding_needs_joining_date',
      'Set the expected joining date to create the Employee Master draft'
    );
    RETURN jsonb_build_object('status', 'needs_joining_date');
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = auth.uid();
  INSERT INTO public.admin_ifsp_employee_master (
    employee_id, employment_type, employee_code, full_name, designation, date_of_joining,
    personal_no, email_id, gender, date_of_birth, location, qualification, educational_qualification,
    other_experience, years_of_experience, department, status, created_by, updated_by
  ) VALUES (
    v_c.candidate_no, NULL, NULL, v_c.full_name,
    coalesce(public.admin_recruitment_clean(v_o.designation), public.admin_recruitment_clean(v_r.designation), 'Pending'),
    v_doj, v_c.phone, v_c.email, v_c.gender, v_c.date_of_birth,
    coalesce(public.admin_recruitment_clean(v_o.location), public.admin_recruitment_clean(v_r.location)),
    v_c.qualification, v_c.qualification, v_c.experience_years, v_c.experience_years,
    coalesce(public.admin_recruitment_clean(v_o.department), public.admin_recruitment_clean(v_r.department), ''),
    'Onboarding', coalesce(v_email, ''), coalesce(v_email, '')
  )
  RETURNING id INTO v_id;
  UPDATE public.admin_recruitment_candidates SET employee_master_id = v_id WHERE id = v_c.id;
  PERFORM public.admin_recruitment_pull_documents(v_c.id);
  PERFORM public.admin_recruitment_log(
    v_c.id, v_c.requisition_id, 'onboarding', v_c.id, 'onboarding_started', NULL, NULL,
    'Employee Master draft created for onboarding', jsonb_build_object('employeeMasterId', v_id)
  );
  RETURN jsonb_build_object('status', 'draft', 'created', true, 'employeeMasterId', v_id);
END;
$$;

-- Recruitment must never be blocked by onboarding: a failure is recorded on the timeline and can
-- be retried from Onboarding.
CREATE OR REPLACE FUNCTION public.admin_recruitment_sync_employee_safe(
  p_candidate_id uuid,
  p_refresh_offer boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_error text;
BEGIN
  BEGIN
    PERFORM public.admin_recruitment_sync_employee(p_candidate_id, p_refresh_offer);
  EXCEPTION WHEN OTHERS THEN
    v_error := SQLERRM;
    PERFORM public.admin_recruitment_log_onboarding_issue(
      p_candidate_id, 'onboarding_sync_failed',
      'Employee Master draft could not be updated — retry from Onboarding',
      jsonb_build_object('error', v_error)
    );
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_recruitment_candidate_onboarding_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(current_setting('admin_recruitment.sync_source', true), '') = 'employee' THEN
    RETURN NULL;
  END IF;
  PERFORM public.admin_recruitment_sync_employee_safe(NEW.id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_recruitment_candidate_onboarding_sync ON public.admin_recruitment_candidates;
CREATE TRIGGER trg_admin_recruitment_candidate_onboarding_sync
  AFTER UPDATE OF stage, outcome, full_name, phone, email, gender, date_of_birth, qualification,
    experience_years, expected_joining_date, actual_joining_date
  ON public.admin_recruitment_candidates
  FOR EACH ROW
  WHEN (
    (
      public.admin_recruitment_is_onboarding(NEW.stage, NEW.outcome)
      OR public.admin_recruitment_is_onboarding(OLD.stage, OLD.outcome)
    )
    AND NEW.stage <> 'employee_created'
    AND (
      OLD.stage, OLD.outcome, OLD.full_name, OLD.phone, OLD.email, OLD.gender, OLD.date_of_birth,
      OLD.qualification, OLD.experience_years, OLD.expected_joining_date, OLD.actual_joining_date
    ) IS DISTINCT FROM (
      NEW.stage, NEW.outcome, NEW.full_name, NEW.phone, NEW.email, NEW.gender, NEW.date_of_birth,
      NEW.qualification, NEW.experience_years, NEW.expected_joining_date, NEW.actual_joining_date
    )
  )
  EXECUTE FUNCTION public.admin_recruitment_candidate_onboarding_sync();

-- An accepted offer can still be revised. Carry the revision to the candidate and the draft.
CREATE OR REPLACE FUNCTION public.admin_recruitment_offer_onboarding_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.joining_date IS NOT NULL AND NEW.joining_date IS DISTINCT FROM OLD.joining_date THEN
    UPDATE public.admin_recruitment_candidates c SET
      expected_joining_date = NEW.joining_date,
      joining_reminder_for = NULL
    WHERE c.id = NEW.candidate_id
      AND public.admin_recruitment_is_onboarding(c.stage, c.outcome)
      AND c.stage <> 'joined'
      AND c.expected_joining_date IS DISTINCT FROM NEW.joining_date;
  END IF;
  IF (OLD.designation, OLD.department, OLD.location) IS DISTINCT FROM (NEW.designation, NEW.department, NEW.location)
     AND EXISTS (
       SELECT 1 FROM public.admin_recruitment_candidates c
       WHERE c.id = NEW.candidate_id AND public.admin_recruitment_is_onboarding(c.stage, c.outcome)
     ) THEN
    PERFORM public.admin_recruitment_sync_employee_safe(NEW.candidate_id, true);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_recruitment_offer_onboarding_sync ON public.admin_recruitment_offers;
CREATE TRIGGER trg_admin_recruitment_offer_onboarding_sync
  AFTER UPDATE OF designation, department, location, joining_date ON public.admin_recruitment_offers
  FOR EACH ROW
  WHEN (
    OLD.status = 'accepted' AND NEW.status = 'accepted'
    AND (OLD.designation, OLD.department, OLD.location, OLD.joining_date)
      IS DISTINCT FROM (NEW.designation, NEW.department, NEW.location, NEW.joining_date)
  )
  EXECUTE FUNCTION public.admin_recruitment_offer_onboarding_sync();

-- ---------------------------------------------------------------------------
-- Employee Master draft → candidate
-- ---------------------------------------------------------------------------

-- A draft becomes an employee only through Recruitment (joined → create employee), so joining
-- checks, code allotment and the audit trail are never skipped.
CREATE OR REPLACE FUNCTION public.admin_employee_master_onboarding_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND coalesce(current_setting('admin_recruitment.sync_source', true), '') <> 'recruitment' THEN
    RAISE EXCEPTION 'The status of an onboarding record changes from Recruitment. Mark the candidate as joined and create the employee there, or close the candidate.';
  END IF;
  -- Correcting Probation before the person has joined is not a confirmation.
  IF OLD.confirmation_date IS NULL AND NEW.confirmation_date = CURRENT_DATE
     AND NEW.employment_type IS DISTINCT FROM OLD.employment_type THEN
    NEW.confirmation_date := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- Runs after trg_employee_master_employment_type_leave_before (triggers fire in name order).
DROP TRIGGER IF EXISTS trg_employee_master_onboarding_guard ON public.admin_ifsp_employee_master;
CREATE TRIGGER trg_employee_master_onboarding_guard
  BEFORE UPDATE ON public.admin_ifsp_employee_master
  FOR EACH ROW
  WHEN (OLD.status IN ('Onboarding', 'Onboarding Cancelled'))
  EXECUTE FUNCTION public.admin_employee_master_onboarding_guard();

CREATE OR REPLACE FUNCTION public.admin_employee_master_onboarding_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_phone text := public.admin_recruitment_clean(NEW.personal_no);
  v_email text := public.admin_recruitment_clean(NEW.email_id);
  v_profile boolean;
  v_joining boolean;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  IF v_prev = 'recruitment' THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE employee_master_id = NEW.id FOR UPDATE;
  IF NOT FOUND OR NOT public.admin_recruitment_is_onboarding(v_c.stage, v_c.outcome) THEN
    RETURN NULL;
  END IF;

  v_profile := (OLD.full_name, OLD.personal_no, OLD.email_id, OLD.gender, OLD.date_of_birth, OLD.educational_qualification)
    IS DISTINCT FROM (NEW.full_name, NEW.personal_no, NEW.email_id, NEW.gender, NEW.date_of_birth, NEW.educational_qualification)
    AND (
      coalesce(public.admin_recruitment_clean(NEW.full_name), v_c.full_name), coalesce(v_phone, v_c.phone),
      coalesce(v_email, v_c.email), coalesce(public.admin_recruitment_clean(NEW.gender), v_c.gender),
      coalesce(NEW.date_of_birth, v_c.date_of_birth),
      coalesce(public.admin_recruitment_clean(NEW.educational_qualification), v_c.qualification)
    ) IS DISTINCT FROM (v_c.full_name, v_c.phone, v_c.email, v_c.gender, v_c.date_of_birth, v_c.qualification);
  v_joining := NEW.date_of_joining IS DISTINCT FROM OLD.date_of_joining
    AND NEW.date_of_joining IS DISTINCT FROM CASE WHEN v_c.stage = 'joined' THEN v_c.actual_joining_date ELSE v_c.expected_joining_date END;
  IF NOT v_profile AND NOT v_joining THEN
    RETURN NULL;
  END IF;

  IF v_profile THEN
    PERFORM public.admin_recruitment_require_for_onboarding('candidates', 'candidate details');
    IF v_phone IS NOT NULL AND public.admin_recruitment_phone_key(v_phone) IS NULL THEN
      RAISE EXCEPTION 'Enter a valid 10-digit mobile number.';
    END IF;
    IF v_email IS NOT NULL AND v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RAISE EXCEPTION 'Enter a valid email address.';
    END IF;
  END IF;
  IF v_joining THEN
    PERFORM public.admin_recruitment_require_for_onboarding('joining', 'the joining date');
    IF v_c.stage = 'joined' AND NEW.date_of_joining > public.admin_recruitment_today() THEN
      RAISE EXCEPTION 'The joining date cannot be in the future.';
    END IF;
    IF v_c.stage <> 'joined' AND NEW.date_of_joining < public.admin_recruitment_today() THEN
      RAISE EXCEPTION 'The expected joining date cannot be in the past.';
    END IF;
  END IF;

  PERFORM set_config('admin_recruitment.sync_source', 'employee', true);
  BEGIN
    UPDATE public.admin_recruitment_candidates c SET
      full_name = CASE WHEN v_profile THEN coalesce(public.admin_recruitment_clean(NEW.full_name), c.full_name) ELSE c.full_name END,
      phone = CASE WHEN v_profile THEN coalesce(v_phone, c.phone) ELSE c.phone END,
      phone_key = CASE WHEN v_profile THEN public.admin_recruitment_phone_key(coalesce(v_phone, c.phone)) ELSE c.phone_key END,
      email = CASE WHEN v_profile THEN coalesce(v_email, c.email) ELSE c.email END,
      email_key = CASE WHEN v_profile THEN public.admin_recruitment_email_key(coalesce(v_email, c.email)) ELSE c.email_key END,
      gender = CASE WHEN v_profile THEN coalesce(public.admin_recruitment_clean(NEW.gender), c.gender) ELSE c.gender END,
      date_of_birth = CASE WHEN v_profile THEN coalesce(NEW.date_of_birth, c.date_of_birth) ELSE c.date_of_birth END,
      qualification = CASE WHEN v_profile THEN coalesce(public.admin_recruitment_clean(NEW.educational_qualification), c.qualification) ELSE c.qualification END,
      expected_joining_date = CASE WHEN v_joining AND c.stage <> 'joined' THEN NEW.date_of_joining ELSE c.expected_joining_date END,
      actual_joining_date = CASE WHEN v_joining AND c.stage = 'joined' THEN NEW.date_of_joining ELSE c.actual_joining_date END,
      joining_reminder_for = CASE WHEN v_joining THEN NULL ELSE c.joining_reminder_for END,
      version = c.version + 1
    WHERE c.id = v_c.id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Another active candidate already uses this mobile number or email.';
  END;
  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);

  IF v_profile THEN
    PERFORM public.admin_recruitment_log(
      v_c.id, v_c.requisition_id, 'candidate', v_c.id, 'profile_updated', NULL, NULL,
      'Profile updated from Employee Master onboarding', jsonb_build_object('source', 'employee_master')
    );
  END IF;
  IF v_joining THEN
    PERFORM public.admin_recruitment_log(
      v_c.id, v_c.requisition_id, 'joining', v_c.id, 'joining_planned', NULL, NULL,
      'Joining date changed to ' || to_char(NEW.date_of_joining, 'DD Mon YYYY') || ' from Employee Master onboarding',
      jsonb_build_object('previous', OLD.date_of_joining, 'expected', NEW.date_of_joining, 'source', 'employee_master')
    );
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_employee_master_onboarding_sync ON public.admin_ifsp_employee_master;
CREATE TRIGGER trg_employee_master_onboarding_sync
  AFTER UPDATE OF full_name, personal_no, email_id, gender, date_of_birth, educational_qualification, date_of_joining
  ON public.admin_ifsp_employee_master
  FOR EACH ROW
  WHEN (OLD.status = 'Onboarding' AND NEW.status = 'Onboarding')
  EXECUTE FUNCTION public.admin_employee_master_onboarding_sync();

-- ---------------------------------------------------------------------------
-- Documents: same file and status on both checklists
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_recruitment_document_mirror()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp bigint;
  v_status text;
  v_old_key text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.file ->> 'objectKey' END;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  IF v_prev = 'employee' OR NEW.file IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT e.id, e.status INTO v_emp, v_status
  FROM public.admin_recruitment_candidates c
  JOIN public.admin_ifsp_employee_master e ON e.id = public.admin_recruitment_linked_employee(c)
  WHERE c.id = NEW.candidate_id;
  IF v_emp IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
  INSERT INTO public.admin_employee_master_documents AS d (
    employee_master_id, document_key, label, required, status, file, submitted_at, submitted_via,
    submission_count, reviewed_by, reviewed_by_name, reviewed_at, rejection_reason
  ) VALUES (
    v_emp, NEW.document_key, NEW.label, NEW.required, NEW.status, NEW.file, NEW.submitted_at,
    CASE NEW.submitted_via WHEN 'candidate_link' THEN 'employee_link' ELSE NEW.submitted_via END,
    NEW.submission_count, NEW.reviewed_by, NEW.reviewed_by_name, NEW.reviewed_at, NEW.rejection_reason
  )
  ON CONFLICT (employee_master_id, document_key) DO UPDATE SET
    status = EXCLUDED.status,
    file = EXCLUDED.file,
    submitted_at = EXCLUDED.submitted_at,
    submitted_via = EXCLUDED.submitted_via,
    submission_count = EXCLUDED.submission_count,
    reviewed_by = EXCLUDED.reviewed_by,
    reviewed_by_name = EXCLUDED.reviewed_by_name,
    reviewed_at = EXCLUDED.reviewed_at,
    rejection_reason = EXCLUDED.rejection_reason,
    version = d.version + 1
  -- An existing employee's own document is only replaced if it came from this candidate.
  WHERE (v_status = 'Onboarding' OR d.file IS NULL OR d.file ->> 'objectKey' = v_old_key)
    AND (d.status, d.file, d.rejection_reason) IS DISTINCT FROM (EXCLUDED.status, EXCLUDED.file, EXCLUDED.rejection_reason);
  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_recruitment_document_mirror ON public.admin_recruitment_candidate_documents;
CREATE TRIGGER trg_admin_recruitment_document_mirror
  AFTER INSERT OR UPDATE OF status, file, rejection_reason ON public.admin_recruitment_candidate_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.admin_recruitment_document_mirror();

CREATE OR REPLACE FUNCTION public.admin_employee_document_mirror()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_from text;
  v_doc uuid;
  v_by_link boolean := NEW.submitted_via = 'employee_link' AND NEW.status = 'submitted';
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  IF v_prev = 'recruitment' OR NEW.file IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT c.* INTO v_c
  FROM public.admin_recruitment_candidates c
  JOIN public.admin_ifsp_employee_master e ON e.id = c.employee_master_id AND e.status = 'Onboarding'
  WHERE c.employee_master_id = NEW.employee_master_id
  FOR UPDATE OF c;
  IF NOT FOUND OR NOT public.admin_recruitment_is_onboarding(v_c.stage, v_c.outcome) THEN
    RETURN NULL;
  END IF;
  PERFORM public.admin_recruitment_require_for_onboarding('documents', 'documents');

  SELECT status INTO v_from FROM public.admin_recruitment_candidate_documents
  WHERE candidate_id = v_c.id AND document_key = NEW.document_key;

  PERFORM set_config('admin_recruitment.sync_source', 'employee', true);
  INSERT INTO public.admin_recruitment_candidate_documents AS d (
    candidate_id, document_key, label, required, status, file, submitted_at, submitted_via,
    submission_count, reviewed_by, reviewed_by_name, reviewed_at, rejection_reason
  ) VALUES (
    v_c.id, NEW.document_key, NEW.label, NEW.required, NEW.status, NEW.file, NEW.submitted_at,
    CASE NEW.submitted_via WHEN 'employee_link' THEN 'candidate_link' ELSE NEW.submitted_via END,
    NEW.submission_count, NEW.reviewed_by, NEW.reviewed_by_name, NEW.reviewed_at, NEW.rejection_reason
  )
  ON CONFLICT (candidate_id, document_key) DO UPDATE SET
    status = EXCLUDED.status,
    file = EXCLUDED.file,
    submitted_at = EXCLUDED.submitted_at,
    submitted_via = EXCLUDED.submitted_via,
    submission_count = EXCLUDED.submission_count,
    reviewed_by = EXCLUDED.reviewed_by,
    reviewed_by_name = EXCLUDED.reviewed_by_name,
    reviewed_at = EXCLUDED.reviewed_at,
    rejection_reason = EXCLUDED.rejection_reason,
    version = d.version + 1
  WHERE (d.status, d.file, d.rejection_reason) IS DISTINCT FROM (EXCLUDED.status, EXCLUDED.file, EXCLUDED.rejection_reason)
  RETURNING id INTO v_doc;
  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
  IF v_doc IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM public.admin_recruitment_log(
    v_c.id, v_c.requisition_id, 'document', v_doc,
    CASE NEW.status
      WHEN 'under_review' THEN 'document_review_started'
      WHEN 'verified' THEN 'document_verified'
      WHEN 'rejected' THEN 'document_rejected'
      ELSE CASE WHEN v_from = 'rejected' THEN 'document_resubmitted' ELSE 'document_submitted' END
    END,
    coalesce(v_from, 'pending'), NEW.status,
    NEW.label || ' ' || replace(NEW.status, '_', ' ')
      || CASE WHEN NEW.status = 'rejected' THEN ' — ' || coalesce(NEW.rejection_reason, '') ELSE '' END
      || CASE WHEN v_by_link THEN ' by the candidate' ELSE ' in Onboarding' END,
    jsonb_build_object('documentKey', NEW.document_key, 'fileName', NEW.file ->> 'fileName', 'source', 'employee_master'),
    CASE WHEN v_by_link THEN 'candidate' END,
    CASE WHEN v_by_link THEN v_c.full_name END
  );
  PERFORM public.admin_recruitment_refresh_readiness(v_c.id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_employee_document_mirror ON public.admin_employee_master_documents;
CREATE TRIGGER trg_admin_employee_document_mirror
  AFTER INSERT OR UPDATE OF status, file, rejection_reason ON public.admin_employee_master_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.admin_employee_document_mirror();

-- Opening an employee's checklist also brings in what they uploaded during recruitment.
CREATE OR REPLACE FUNCTION public.admin_employee_document_seed(p_employee_master_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer := 0;
  v_candidate uuid;
BEGIN
  PERFORM public.admin_employee_document_require_admin();
  IF NOT EXISTS (SELECT 1 FROM public.admin_ifsp_employee_master WHERE id = p_employee_master_id) THEN
    RAISE EXCEPTION 'Employee not found.';
  END IF;

  INSERT INTO public.admin_employee_master_documents (employee_master_id, document_key, label, required)
  SELECT p_employee_master_id, t.key, t.label, t.required
  FROM public.admin_recruitment_document_types t
  WHERE t.active
  ON CONFLICT (employee_master_id, document_key) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  SELECT id INTO v_candidate FROM public.admin_recruitment_candidates WHERE employee_master_id = p_employee_master_id;
  IF v_candidate IS NOT NULL THEN
    v_count := v_count + public.admin_recruitment_pull_documents(v_candidate);
  END IF;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- Conversion: activate the draft instead of inserting a second employee
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_recruitment_convert_to_employee(
  p_candidate_id uuid,
  p_employee_code text DEFAULT NULL,
  p_link_employee_id bigint DEFAULT NULL,
  p_employment_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_d public.admin_ifsp_employee_master%rowtype;
  v_a public.admin_ifsp_employee_master%rowtype;
  v_matches jsonb;
  v_missing jsonb;
  v_emp record;
  v_code text;
  v_asked text := public.admin_recruitment_clean(p_employee_code);
  v_sys_id text;
  v_seq integer;
  v_type text;
  v_email text;
  v_year integer := extract(year FROM current_date)::integer;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  PERFORM public.admin_recruitment_require('conversion');

  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;

  IF v_c.stage = 'employee_created' AND v_c.employee_master_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'status', 'converted', 'alreadyConverted', true,
      'employeeMasterId', v_c.employee_master_id,
      'employeeId', v_c.employee_system_id,
      'employeeCode', v_c.employee_code
    );
  END IF;
  IF v_c.outcome IS NOT NULL THEN
    RAISE EXCEPTION 'This candidate is closed (%).', replace(v_c.outcome, '_', ' ');
  END IF;
  IF v_c.stage <> 'joined' THEN
    RAISE EXCEPTION 'Only candidates marked as Joined can be converted to employees.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('admin_recruitment:employee_conversion', 0));

  -- Creates the draft for people who joined before drafts existed, or whose sync had failed.
  IF p_link_employee_id IS NULL THEN
    PERFORM public.admin_recruitment_sync_employee(p_candidate_id);
    SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id;
  END IF;
  IF v_c.employee_master_id IS NOT NULL THEN
    SELECT * INTO v_d FROM public.admin_ifsp_employee_master
    WHERE id = v_c.employee_master_id AND status = 'Onboarding' FOR UPDATE;
  END IF;

  v_matches := public.admin_recruitment_employee_matches(p_candidate_id);

  IF p_link_employee_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_matches) m WHERE (m ->> 'id')::bigint = p_link_employee_id) THEN
      RAISE EXCEPTION 'The selected employee does not match this candidate''s mobile number or email.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.admin_recruitment_candidates WHERE employee_master_id = p_link_employee_id AND id <> p_candidate_id) THEN
      RAISE EXCEPTION 'That employee is already linked to another recruitment record.';
    END IF;
    SELECT id, employee_id, employee_code INTO v_emp FROM public.admin_ifsp_employee_master WHERE id = p_link_employee_id;

    PERFORM public.admin_recruitment_supersede_draft(v_d.id, v_emp.id);
    UPDATE public.admin_recruitment_candidates SET
      stage = 'employee_created',
      employee_master_id = v_emp.id,
      employee_system_id = v_emp.employee_id,
      employee_code = v_emp.employee_code,
      converted_at = now(),
      converted_by = auth.uid(),
      converted_by_name = public.admin_recruitment_actor_name(auth.uid()),
      version = version + 1
    WHERE id = p_candidate_id;
    PERFORM public.admin_recruitment_pull_documents(p_candidate_id);
    PERFORM public.admin_recruitment_log(
      p_candidate_id, v_c.requisition_id, 'conversion', p_candidate_id, 'employee_linked', 'joined', 'employee_created',
      'Linked to existing employee ' || coalesce(v_emp.employee_code, v_emp.employee_id, v_emp.id::text) || ' (no employee data changed)',
      jsonb_build_object('employeeMasterId', v_emp.id, 'supersededDraftId', v_d.id)
    );
    RETURN jsonb_build_object(
      'status', 'converted', 'linked', true,
      'employeeMasterId', v_emp.id, 'employeeId', v_emp.employee_id, 'employeeCode', v_emp.employee_code
    );
  END IF;

  IF jsonb_array_length(v_matches) > 0 THEN
    RETURN jsonb_build_object('status', 'duplicate', 'matches', v_matches);
  END IF;
  IF v_d.id IS NULL THEN
    RAISE EXCEPTION 'The onboarding record could not be prepared. Open Onboarding and try again.';
  END IF;

  -- Employment type must be chosen explicitly, here or earlier in Onboarding.
  v_type := replace(lower(btrim(coalesce(public.admin_recruitment_clean(p_employment_type), v_d.employment_type, ''))), ' ', '_');
  IF v_type <> '' AND v_type NOT IN ('permanent', 'consultant', 'voucher', 'probation', 'contract', 'pip', 'notice_period') THEN
    RAISE EXCEPTION 'Invalid employment type.';
  END IF;

  v_a := v_d;
  v_a.employment_type := v_type;
  v_a.date_of_joining := coalesce(v_c.actual_joining_date, v_d.date_of_joining);
  v_missing := public.admin_onboarding_missing_fields(v_a);
  IF jsonb_array_length(v_missing) > 0 THEN
    RETURN jsonb_build_object('status', 'incomplete', 'missing', v_missing, 'employeeMasterId', v_d.id);
  END IF;

  -- A code HR already reserved on the draft is kept; otherwise the shared allocator issues one.
  v_code := public.admin_recruitment_clean(v_d.employee_code);
  IF v_code IS NULL OR (v_asked IS NOT NULL AND lower(v_asked) <> lower(v_code)) THEN
    BEGIN
      v_code := public.hr_allocate_shared_employee_code(v_asked, NULL::uuid);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM ILIKE '%permission denied%' THEN
        RAISE EXCEPTION 'You do not have permission to allocate employee codes.' USING ERRCODE = '42501';
      END IF;
      RAISE;
    END;
  END IF;
  IF v_code IS NULL OR btrim(v_code) = '' THEN
    RAISE EXCEPTION 'Could not allocate an employee code. Enter one manually.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.admin_ifsp_employee_master e
    WHERE lower(btrim(coalesce(e.employee_code, ''))) = lower(v_code) AND e.id <> v_d.id
  ) THEN
    RAISE EXCEPTION 'Employee code % already exists in Employee Master.', v_code;
  END IF;

  IF v_d.employee_id ~ '^\d+$' THEN
    v_sys_id := v_d.employee_id;
  ELSE
    SELECT coalesce(max(
      CASE
        WHEN trim(coalesce(e.employee_id, '')) ~ '^\d+$' THEN trim(e.employee_id)::integer
        WHEN trim(coalesce(e.employee_id, '')) ~* '^IFSPL-EMP-(\d+)$' THEN substring(trim(e.employee_id) FROM '(?i)IFSPL-EMP-(\d+)')::integer
        ELSE 0
      END
    ), 0) + 1
      INTO v_seq
    FROM public.admin_ifsp_employee_master e;
    LOOP
      v_sys_id := lpad(v_seq::text, 5, '0');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.admin_ifsp_employee_master e WHERE e.employee_id = v_sys_id);
      v_seq := v_seq + 1;
      IF v_seq > 99999 THEN
        RAISE EXCEPTION 'Employee ID limit reached.';
      END IF;
    END LOOP;
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = auth.uid();

  PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
  UPDATE public.admin_ifsp_employee_master SET
    employee_id = v_sys_id,
    employee_code = v_code,
    employment_type = v_type,
    date_of_joining = v_a.date_of_joining,
    status = 'Active',
    status_reason = NULL,
    status_changed_by = coalesce(v_email, status_changed_by),
    status_changed_at = now(),
    updated_by = coalesce(v_email, updated_by),
    updated_at = now()
  WHERE id = v_d.id;

  -- The leave trigger only acts when the type or joining date changes. On a draft both can already
  -- be right, so give the new employee the entitlement an inserted row would have received.
  IF indus_one.normalize_employment_type_for_leave(v_d.employment_type) = indus_one.normalize_employment_type_for_leave(v_type)
     AND v_d.date_of_joining = v_a.date_of_joining THEN
    INSERT INTO indus_one.employee_employment_type_changes (
      employee_master_id, employee_code, old_employment_type, new_employment_type, confirmation_date, leave_recalculated_year
    ) VALUES (v_d.id, upper(btrim(v_code)), NULL, v_type, v_d.confirmation_date, v_year);
    PERFORM indus_one.recalculate_employee_leave_entitlements(upper(btrim(v_code)), v_year);
  END IF;

  UPDATE public.admin_recruitment_candidates SET
    stage = 'employee_created',
    employee_system_id = v_sys_id,
    employee_code = v_code,
    converted_at = now(),
    converted_by = auth.uid(),
    converted_by_name = public.admin_recruitment_actor_name(auth.uid()),
    version = version + 1
  WHERE id = p_candidate_id;
  PERFORM public.admin_recruitment_pull_documents(p_candidate_id);
  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);

  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'conversion', p_candidate_id, 'employee_created', 'joined', 'employee_created',
    'Employee activated in Employee Master — code ' || v_code || ', ID ' || v_sys_id || ', type ' || v_type,
    jsonb_build_object(
      'employeeMasterId', v_d.id,
      'employeeCode', v_code,
      'employeeId', v_sys_id,
      'employmentType', v_type
    )
  );

  RETURN jsonb_build_object(
    'status', 'converted', 'linked', false,
    'employeeMasterId', v_d.id, 'employeeId', v_sys_id, 'employeeCode', v_code,
    'employmentType', v_type
  );
END;
$$;

-- The person turned out to be an existing employee: keep the unused draft, out of the way.
CREATE OR REPLACE FUNCTION public.admin_recruitment_supersede_draft(p_draft_id bigint, p_employee_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  IF p_draft_id IS NULL OR p_draft_id = p_employee_id THEN
    RETURN;
  END IF;
  PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
  UPDATE public.admin_ifsp_employee_master SET
    status = 'Onboarding Cancelled',
    status_reason = 'Candidate linked to an existing employee record',
    status_changed_at = now(),
    updated_at = now()
  WHERE id = p_draft_id AND status = 'Onboarding';
  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
END;
$$;

-- ---------------------------------------------------------------------------
-- Onboarding page
-- ---------------------------------------------------------------------------

-- Create the draft, or retry after a failed sync. Errors reach the user here.
CREATE OR REPLACE FUNCTION public.admin_onboarding_sync_candidate(p_candidate_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (public.admin_recruitment_can('joining') OR public.admin_recruitment_can('conversion')) THEN
    RAISE EXCEPTION 'You do not have permission for this recruitment action.' USING ERRCODE = '42501';
  END IF;
  RETURN public.admin_recruitment_sync_employee(p_candidate_id);
END;
$$;

-- Before joining: HR confirms the candidate is an existing employee (for example a rejoiner).
CREATE OR REPLACE FUNCTION public.admin_onboarding_link_employee(p_candidate_id uuid, p_employee_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_draft bigint;
  v_emp record;
BEGIN
  PERFORM public.admin_recruitment_require('conversion');
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;
  IF NOT public.admin_recruitment_is_onboarding(v_c.stage, v_c.outcome) THEN
    RAISE EXCEPTION 'This candidate is not in onboarding.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_recruitment:employee_conversion', 0));
  IF public.admin_recruitment_linked_employee(v_c) = p_employee_id THEN
    RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', p_employee_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.admin_recruitment_employee_matches(p_candidate_id)) m
    WHERE (m ->> 'id')::bigint = p_employee_id
  ) THEN
    RAISE EXCEPTION 'The selected employee does not match this candidate''s mobile number or email.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_recruitment_candidates WHERE employee_master_id = p_employee_id AND id <> p_candidate_id) THEN
    RAISE EXCEPTION 'That employee is already linked to another recruitment record.';
  END IF;

  v_draft := public.admin_recruitment_linked_employee(v_c);
  SELECT id, employee_id, employee_code INTO v_emp FROM public.admin_ifsp_employee_master WHERE id = p_employee_id;
  UPDATE public.admin_recruitment_candidates
  SET employee_master_id = p_employee_id, version = version + 1
  WHERE id = p_candidate_id;
  PERFORM public.admin_recruitment_supersede_draft(v_draft, p_employee_id);
  PERFORM public.admin_recruitment_pull_documents(p_candidate_id);
  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'onboarding', p_candidate_id, 'onboarding_linked', NULL, NULL,
    'Linked to existing employee ' || coalesce(v_emp.employee_code, v_emp.employee_id) || ' (no employee data changed)',
    jsonb_build_object('employeeMasterId', p_employee_id, 'supersededDraftId', v_draft)
  );
  RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', p_employee_id);
END;
$$;

-- One read for the Onboarding page: recruitment links, candidates still without a record, and the
-- real status of every collected document wherever it was uploaded.
CREATE OR REPLACE FUNCTION public.admin_onboarding_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_recruitment boolean := public.admin_recruitment_can('view');
  v_candidates jsonb;
  v_documents jsonb;
  v_types jsonb;
BEGIN
  PERFORM public.admin_employee_document_require_admin();

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'candidateId', c.id,
    'candidateNo', c.candidate_no,
    'name', c.full_name,
    'stage', c.stage,
    'requisitionNo', r.requisition_no,
    'designation', coalesce(o.designation, r.designation),
    'department', coalesce(o.department, r.department),
    'joiningDate', coalesce(c.actual_joining_date, c.expected_joining_date, o.joining_date),
    'offerEmploymentType', coalesce(o.employment_type, r.employment_type),
    'reportingTo', a.reporting_to,
    'employeeMasterId', l.employee_id,
    'issue', CASE WHEN i.action IN ('onboarding_needs_review', 'onboarding_needs_joining_date', 'onboarding_sync_failed')
      THEN jsonb_build_object('type', i.action, 'summary', i.summary, 'matches', coalesce(i.details -> 'matches', '[]'::jsonb), 'error', i.details ->> 'error')
    END
  ) ORDER BY c.created_at), '[]'::jsonb)
    INTO v_candidates
  FROM public.admin_recruitment_candidates c
  CROSS JOIN LATERAL (SELECT public.admin_recruitment_linked_employee(c) AS employee_id) l
  LEFT JOIN public.admin_recruitment_requisitions r ON r.id = c.requisition_id
  LEFT JOIN LATERAL (
    SELECT * FROM public.admin_recruitment_offers x
    WHERE x.candidate_id = c.id AND x.status = 'accepted' ORDER BY x.responded_at DESC NULLS LAST LIMIT 1
  ) o ON true
  LEFT JOIN LATERAL (
    SELECT x.reporting_to FROM public.admin_recruitment_appointments x
    WHERE x.candidate_id = c.id AND x.status <> 'cancelled' ORDER BY x.created_at DESC LIMIT 1
  ) a ON true
  LEFT JOIN LATERAL (
    SELECT x.action, x.summary, x.details FROM public.admin_recruitment_events x
    WHERE x.candidate_id = c.id AND x.entity_type = 'onboarding' ORDER BY x.id DESC LIMIT 1
  ) i ON true
  WHERE (l.employee_id IS NOT NULL AND (c.stage = 'employee_created' OR c.outcome IS NULL))
     OR (v_recruitment AND l.employee_id IS NULL AND public.admin_recruitment_is_onboarding(c.stage, c.outcome));

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'employeeMasterId', b.employee_master_id, 'key', b.document_key, 'status', b.status
  )), '[]'::jsonb)
    INTO v_documents
  FROM (
    SELECT DISTINCT ON (s.employee_master_id, s.document_key) s.employee_master_id, s.document_key, s.status
    FROM (
      SELECT d.employee_master_id, d.document_key, d.status, 1 AS pref
      FROM public.admin_employee_master_documents d WHERE d.file IS NOT NULL
      UNION ALL
      SELECT public.admin_recruitment_linked_employee(c), cd.document_key, cd.status, 2
      FROM public.admin_recruitment_candidate_documents cd
      JOIN public.admin_recruitment_candidates c ON c.id = cd.candidate_id
      WHERE public.admin_recruitment_linked_employee(c) IS NOT NULL AND cd.file IS NOT NULL
      UNION ALL
      SELECT j.employee_master_id,
             CASE j.doc_kind WHEN 'bank_proof' THEN 'bank' WHEN 'experience' THEN 'prev_employment' ELSE j.doc_kind END,
             'submitted', 3
      FROM public.admin_employee_joining_documents j
      WHERE j.doc_kind IN ('aadhaar', 'pan', 'photo', 'bank_proof', 'education', 'experience')
    ) s
    ORDER BY s.employee_master_id, s.document_key, s.pref
  ) b;

  SELECT coalesce(jsonb_agg(jsonb_build_object('key', t.key, 'label', t.label, 'required', t.required) ORDER BY t.sort_order, t.label), '[]'::jsonb)
    INTO v_types
  FROM public.admin_recruitment_document_types t WHERE t.active;

  RETURN jsonb_build_object(
    'candidates', v_candidates,
    'documents', v_documents,
    'documentTypes', v_types,
    'canSync', public.admin_recruitment_can('joining') OR public.admin_recruitment_can('conversion'),
    'canLink', public.admin_recruitment_can('conversion')
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Employee directory: same view, without people who have not joined yet (it read every status
-- other than Inactive as Active).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.ifspl_all_employees
WITH (security_invoker = on)
AS
-- In-house employees (Admin / IFSPL Employee Master)
SELECT
  'in_house'::text AS employee_type,
  'admin_ifsp_employee_master'::text AS source_table,
  m.id::text AS source_id,
  nullif(btrim(coalesce(m.employee_code, '')), '') AS employee_code,
  nullif(btrim(coalesce(m.employee_id, '')), '') AS system_employee_id,
  nullif(btrim(coalesce(m.full_name, '')), '') AS full_name,
  nullif(btrim(coalesce(m.designation, '')), '') AS designation,
  nullif(btrim(coalesce(m.department, '')), '') AS department,
  null::text AS category_name,
  nullif(btrim(coalesce(m.father_name, '')), '') AS father_name,
  nullif(btrim(coalesce(m.personal_no, '')), '') AS phone_no,
  m.date_of_joining AS date_of_joining,
  m.date_of_leaving AS date_of_leaving,
  CASE
    WHEN lower(btrim(coalesce(m.status, ''))) = 'inactive' THEN false
    ELSE true
  END AS is_active,
  CASE
    WHEN lower(btrim(coalesce(m.status, ''))) = 'inactive' THEN 'Inactive'
    ELSE 'Active'
  END AS status,
  nullif(btrim(coalesce(m.employment_type, '')), '') AS employment_type,
  nullif(btrim(coalesce(m.location, '')), '') AS location,
  null::text AS pf_no,
  null::text AS esic_no,
  m.created_at,
  m.updated_at
FROM public.admin_ifsp_employee_master m
WHERE lower(btrim(coalesce(m.status, ''))) NOT IN ('onboarding', 'onboarding cancelled')

UNION ALL

-- Site employees (HR / people)
SELECT
  'site'::text AS employee_type,
  'people'::text AS source_table,
  p.id::text AS source_id,
  nullif(btrim(coalesce(p.unique_code, '')), '') AS employee_code,
  null::text AS system_employee_id,
  nullif(btrim(coalesce(p.full_name, '')), '') AS full_name,
  nullif(btrim(coalesce(p.designation, '')), '') AS designation,
  null::text AS department,
  nullif(btrim(coalesce(p.category_name, '')), '') AS category_name,
  nullif(btrim(coalesce(p.father_name, '')), '') AS father_name,
  nullif(btrim(coalesce(p.phone_no, '')), '') AS phone_no,
  p.joining_date AS date_of_joining,
  p.leaving_date AS date_of_leaving,
  coalesce(p.is_active, true) AS is_active,
  CASE
    WHEN coalesce(p.is_active, true) THEN 'Active'
    ELSE 'Inactive'
  END AS status,
  null::text AS employment_type,
  null::text AS location,
  nullif(btrim(coalesce(p.pf_no, '')), '') AS pf_no,
  nullif(btrim(coalesce(p.esic_no, '')), '') AS esic_no,
  p.created_at,
  null::timestamptz AS updated_at
FROM public.people p;

-- ---------------------------------------------------------------------------
-- Grants: internal functions are not callable by signed-in users
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.admin_recruitment_require_for_onboarding(text, text)',
    'public.admin_recruitment_log_onboarding_issue(uuid, text, text, jsonb)',
    'public.admin_recruitment_employee_matches(uuid)',
    'public.admin_recruitment_linked_employee(public.admin_recruitment_candidates)',
    'public.admin_recruitment_pull_documents(uuid)',
    'public.admin_recruitment_sync_employee(uuid, boolean)',
    'public.admin_recruitment_sync_employee_safe(uuid, boolean)',
    'public.admin_recruitment_supersede_draft(bigint, bigint)',
    'public.admin_recruitment_candidate_onboarding_sync()',
    'public.admin_recruitment_offer_onboarding_sync()',
    'public.admin_employee_master_onboarding_guard()',
    'public.admin_employee_master_onboarding_sync()',
    'public.admin_recruitment_document_mirror()',
    'public.admin_employee_document_mirror()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'public.admin_recruitment_convert_to_employee(uuid, text, bigint, text)',
    'public.admin_employee_document_seed(bigint)',
    'public.admin_onboarding_sync_candidate(uuid)',
    'public.admin_onboarding_link_employee(uuid, bigint)',
    'public.admin_onboarding_overview()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.admin_recruitment_sync_employee(uuid, boolean) IS
  'Creates or refreshes the Employee Master draft (status Onboarding) of one candidate. Idempotent.';

NOTIFY pgrst, 'reload schema';
