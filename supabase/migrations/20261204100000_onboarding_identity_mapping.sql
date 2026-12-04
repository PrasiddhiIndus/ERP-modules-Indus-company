-- =============================================================================
-- Onboarding: recognise the person behind a Candidate Number and an Employee Code.
--
-- Problem: a candidate counted as linked only after "Create employee" in Recruitment. Somebody who
-- joined and was entered in Employee Master directly was therefore listed twice, their recruitment
-- documents stayed on the candidate, and the next change to the candidate could replace a correct
-- link with a second, empty Employee Master record.
--
-- Now the stored recruitment -> Employee Master mapping (employee_master_id, employee code, employee
-- ID) is checked against the person's name, contact details and joining date:
--   confident  -> linked automatically, and an unused onboarding draft is set aside (not deleted)
--   uncertain  -> shown to HR as a possible match; no second employee is created meanwhile
--
-- Data: the last block repairs links and documents for candidates already in onboarding. It changes
-- the candidate's link, sets aside duplicate drafts and fills empty checklist rows. Details of existing
-- employees are not changed and nothing is deleted. Safe to run again.
--
-- Requires: 20261203160000_recruitment_onboarding_employee_draft.sql
-- Rollback: supabase/rollbacks/20261204100000_onboarding_identity_mapping_down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Identity
-- ---------------------------------------------------------------------------

-- Same words in any order, ignoring titles; a missing middle name or surname is fine once two words agree.
CREATE OR REPLACE FUNCTION public.admin_recruitment_names_match(p_a text, p_b text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  WITH w AS (
    SELECT
      ARRAY(SELECT DISTINCT t FROM regexp_split_to_table(lower(coalesce(p_a, '')), '[^[:alnum:]]+') t
            WHERE t NOT IN ('', 'mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt')) AS a,
      ARRAY(SELECT DISTINCT t FROM regexp_split_to_table(lower(coalesce(p_b, '')), '[^[:alnum:]]+') t
            WHERE t NOT IN ('', 'mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt')) AS b
  )
  SELECT cardinality(a) > 0 AND cardinality(b) > 0 AND (
    (a <@ b AND b <@ a)
    OR (least(cardinality(a), cardinality(b)) >= 2 AND (a <@ b OR b <@ a))
  )
  FROM w
$$;

-- How one candidate and one employee compare.
--   contact: same mobile or email             stored: Recruitment already points to this employee
--   near:    joining dates within a month     dismissed: HR said it is another person
CREATE OR REPLACE FUNCTION public.admin_recruitment_compare_employee(
  p_candidate public.admin_recruitment_candidates,
  p_employee public.admin_ifsp_employee_master,
  OUT contact boolean,
  OUT same_name boolean,
  OUT stored boolean,
  OUT near boolean,
  OUT dismissed boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    coalesce(public.admin_recruitment_phone_key(p_employee.personal_no) = p_candidate.phone_key, false)
      OR coalesce(public.admin_recruitment_email_key(p_employee.email_id) = p_candidate.email_key, false),
    public.admin_recruitment_names_match(p_candidate.full_name, p_employee.full_name),
    coalesce(p_employee.id = p_candidate.employee_master_id, false)
      OR coalesce(lower(btrim(p_candidate.employee_code)) = lower(btrim(p_employee.employee_code)), false)
      OR coalesce(lower(btrim(p_candidate.employee_code)) = lower(btrim(p_employee.employee_id)), false)
      OR coalesce(btrim(p_candidate.employee_system_id) = btrim(p_employee.employee_id), false),
    coalesce(abs(p_employee.date_of_joining - coalesce(
      p_candidate.actual_joining_date,
      p_candidate.expected_joining_date,
      (SELECT o.joining_date FROM public.admin_recruitment_offers o
       WHERE o.candidate_id = p_candidate.id AND o.status = 'accepted' ORDER BY o.responded_at DESC NULLS LAST LIMIT 1)
    )) <= 31, false),
    EXISTS (
      SELECT 1 FROM public.admin_recruitment_events v
      WHERE v.candidate_id = p_candidate.id
        AND v.action = 'onboarding_not_same_person'
        AND v.details ->> 'employeeMasterId' = p_employee.id::text
    )
$$;

-- The existing employee this candidate certainly is, or NULL. A name alone is never enough, because
-- letter generation used to store the first employee with the same name.
CREATE OR REPLACE FUNCTION public.admin_recruitment_resolve_employee(p_candidate public.admin_recruitment_candidates)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH sure AS (
    SELECT e.id, m.stored
    FROM public.admin_ifsp_employee_master e
    CROSS JOIN LATERAL public.admin_recruitment_compare_employee(p_candidate, e) m
    WHERE coalesce(e.status, '') NOT IN ('Onboarding', 'Onboarding Cancelled')
      AND NOT m.dismissed
      AND m.same_name
      AND (m.contact OR (m.stored AND (m.near OR p_candidate.stage = 'employee_created')))
      -- Somebody who has left is the same joining only if the dates agree; otherwise it is a rejoiner.
      AND (public.admin_recruitment_employee_is_current(e.status) OR m.near OR p_candidate.stage = 'employee_created')
      AND NOT EXISTS (
        SELECT 1 FROM public.admin_recruitment_candidates x
        WHERE x.employee_master_id = e.id AND x.id <> p_candidate.id
          AND public.admin_recruitment_linked_employee(x) IS NOT NULL
      )
  )
  SELECT CASE
    WHEN (SELECT count(*) FROM sure WHERE stored) = 1 THEN (SELECT id FROM sure WHERE stored)
    WHEN (SELECT count(*) FROM sure) = 1 THEN (SELECT id FROM sure)
  END
$$;

-- Employees that may be this candidate, other than the candidate's own draft.
CREATE OR REPLACE FUNCTION public.admin_recruitment_employee_matches(p_candidate_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'employeeId', e.employee_id, 'employeeCode', e.employee_code,
           'name', e.full_name, 'designation', e.designation, 'status', e.status, 'sameContact', m.contact
         ) ORDER BY e.id), '[]'::jsonb)
  FROM public.admin_recruitment_candidates c
  CROSS JOIN public.admin_ifsp_employee_master e
  CROSS JOIN LATERAL public.admin_recruitment_compare_employee(c, e) m
  WHERE c.id = p_candidate_id
    AND NOT (e.id IS NOT DISTINCT FROM c.employee_master_id AND e.status = 'Onboarding')
    AND (
      e.id = public.admin_recruitment_linked_employee(c)
      OR (public.admin_recruitment_employee_is_current(e.status) AND m.contact)
      OR (
        public.admin_recruitment_employee_is_current(e.status) AND coalesce(e.status, '') <> 'Onboarding'
        AND m.same_name AND m.near AND NOT m.dismissed
      )
    )
$$;

-- ---------------------------------------------------------------------------
-- Linking
-- ---------------------------------------------------------------------------

-- A best guess stored on another candidate must not block the real link.
CREATE OR REPLACE FUNCTION public.admin_recruitment_release_guessed_links(p_employee_id bigint, p_candidate_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.admin_recruitment_candidates x
  SET employee_master_id = NULL, version = x.version + 1
  WHERE x.employee_master_id = p_employee_id
    AND x.id <> p_candidate_id
    AND public.admin_recruitment_linked_employee(x) IS NULL;
END;
$$;

-- The unused draft is kept, out of the way. Papers and policies added to it belong to the person.
CREATE OR REPLACE FUNCTION public.admin_recruitment_supersede_draft(p_draft_id bigint, p_employee_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  IF p_draft_id IS NULL OR p_draft_id = p_employee_id
     OR NOT EXISTS (
       SELECT 1 FROM public.admin_ifsp_employee_master
       WHERE id = p_draft_id AND status IN ('Onboarding', 'Onboarding Cancelled')
     ) THEN
    RETURN;
  END IF;
  PERFORM set_config('admin_recruitment.sync_source', 'recruitment', true);
  UPDATE public.admin_ifsp_employee_master SET
    status = 'Onboarding Cancelled',
    status_reason = 'Candidate linked to an existing employee record',
    status_changed_at = now(),
    updated_at = now()
  WHERE id = p_draft_id AND status = 'Onboarding';
  UPDATE public.admin_employee_joining_documents SET employee_master_id = p_employee_id
  WHERE employee_master_id = p_draft_id;
  UPDATE public.admin_employee_policy_assignments a SET employee_master_id = p_employee_id
  WHERE a.employee_master_id = p_draft_id
    AND NOT EXISTS (
      SELECT 1 FROM public.admin_employee_policy_assignments b
      WHERE b.employee_master_id = p_employee_id AND b.document_id = a.document_id
    );
  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_recruitment_apply_link(p_candidate_id uuid, p_employee_id bigint, p_automatic boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_draft bigint;
  v_emp record;
BEGIN
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  SELECT id INTO v_draft FROM public.admin_ifsp_employee_master
  WHERE id = v_c.employee_master_id AND status IN ('Onboarding', 'Onboarding Cancelled');
  SELECT employee_id, employee_code INTO v_emp FROM public.admin_ifsp_employee_master WHERE id = p_employee_id;

  PERFORM public.admin_recruitment_release_guessed_links(p_employee_id, p_candidate_id);
  UPDATE public.admin_recruitment_candidates
  SET employee_master_id = p_employee_id, version = version + 1
  WHERE id = p_candidate_id AND employee_master_id IS DISTINCT FROM p_employee_id;
  -- The event is what makes the link trusted, so it comes before the documents are brought over.
  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'onboarding', p_candidate_id, 'onboarding_linked', NULL, NULL,
    'Linked to existing employee ' || coalesce(v_emp.employee_code, v_emp.employee_id, p_employee_id::text) || ' (no employee data changed)',
    jsonb_build_object('employeeMasterId', p_employee_id, 'supersededDraftId', v_draft, 'automatic', p_automatic)
  );
  PERFORM public.admin_recruitment_supersede_draft(v_draft, p_employee_id);
  PERFORM public.admin_recruitment_pull_documents(p_candidate_id);
END;
$$;

-- HR: the suggested employee only has a similar name. A shared mobile number or email still has to be
-- corrected first, as before.
CREATE OR REPLACE FUNCTION public.admin_onboarding_not_same_person(p_candidate_id uuid, p_employee_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_e public.admin_ifsp_employee_master%rowtype;
  v_m record;
BEGIN
  PERFORM public.admin_recruitment_require('conversion');
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  SELECT * INTO v_e FROM public.admin_ifsp_employee_master WHERE id = p_employee_id;
  IF v_c.id IS NULL OR v_e.id IS NULL THEN
    RAISE EXCEPTION 'Candidate or employee not found.';
  END IF;
  SELECT * INTO v_m FROM public.admin_recruitment_compare_employee(v_c, v_e);
  IF v_m.contact THEN
    RAISE EXCEPTION 'Both records have the same mobile number or email. Correct it on the wrong record first.';
  END IF;
  IF public.admin_recruitment_linked_employee(v_c) = p_employee_id THEN
    RAISE EXCEPTION 'This candidate is already linked to that employee.';
  END IF;
  IF NOT v_m.dismissed THEN
    PERFORM public.admin_recruitment_log(
      p_candidate_id, v_c.requisition_id, 'onboarding', p_candidate_id, 'onboarding_not_same_person', NULL, NULL,
      'Confirmed as a different person from employee ' || coalesce(v_e.employee_code, v_e.employee_id),
      jsonb_build_object('employeeMasterId', p_employee_id)
    );
  END IF;
  RETURN public.admin_recruitment_sync_employee(p_candidate_id);
END;
$$;

-- An employee added or corrected in Employee Master after the candidate was accepted.
CREATE OR REPLACE FUNCTION public.admin_employee_master_recruitment_match()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF coalesce(current_setting('admin_recruitment.sync_source', true), '') <> '' THEN
    RETURN NULL;
  END IF;
  -- Employee Master must save even if recruitment cannot be matched.
  BEGIN
    FOR v_id IN
      SELECT c.id
      FROM public.admin_recruitment_candidates c
      LEFT JOIN public.admin_ifsp_employee_master cur ON cur.id = public.admin_recruitment_linked_employee(c)
      WHERE (
          public.admin_recruitment_is_onboarding(c.stage, c.outcome)
          OR (c.stage = 'employee_created' AND c.employee_master_id IS NULL)
        )
        AND (cur.id IS NULL OR cur.status = 'Onboarding')
        AND public.admin_recruitment_names_match(c.full_name, NEW.full_name)
        AND public.admin_recruitment_resolve_employee(c) = NEW.id
    LOOP
      PERFORM public.admin_recruitment_sync_employee_safe(v_id);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Recruitment match skipped for employee %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_employee_master_recruitment_match ON public.admin_ifsp_employee_master;
CREATE TRIGGER trg_employee_master_recruitment_match
  AFTER INSERT OR UPDATE OF full_name, personal_no, email_id, date_of_joining, employee_code, employee_id
  ON public.admin_ifsp_employee_master
  FOR EACH ROW
  WHEN (coalesce(NEW.status, '') NOT IN ('Onboarding', 'Onboarding Cancelled'))
  EXECUTE FUNCTION public.admin_employee_master_recruitment_match();

-- ---------------------------------------------------------------------------
-- Existing functions, with the parts that caused the problem changed
-- ---------------------------------------------------------------------------

-- Also brings over a later review of the very same file.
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
    AND (
      d.file IS NULL
      OR (
        d.file ->> 'objectKey' = cd.file ->> 'objectKey'
        AND d.status IS DISTINCT FROM cd.status
        AND cd.reviewed_at > coalesce(d.reviewed_at, '-infinity'::timestamptz)
      )
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;

  PERFORM set_config('admin_recruitment.sync_source', v_prev, true);
  RETURN v_count;
END;
$$;

-- Looks for the existing employee before creating or refreshing a draft.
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
  v_known bigint;
  v_revived boolean := false;
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;
  IF v_c.stage = 'employee_created' THEN
    IF v_c.employee_master_id IS NULL THEN
      v_known := public.admin_recruitment_resolve_employee(v_c);
      IF v_known IS NOT NULL THEN
        PERFORM public.admin_recruitment_apply_link(v_c.id, v_known, true);
        v_c.employee_master_id := v_known;
      END IF;
    END IF;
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
    PERFORM public.admin_recruitment_pull_documents(v_c.id);
    RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', v_e.id);
  END IF;

  -- Already in Employee Master under an employee code: link that record instead of keeping a second one.
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_recruitment:employee_conversion', 0));
  v_known := public.admin_recruitment_resolve_employee(v_c);
  IF v_known IS NOT NULL THEN
    PERFORM public.admin_recruitment_apply_link(v_c.id, v_known, true);
    RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', v_known);
  END IF;

  -- Candidate numbers are unique, so a draft that lost its link can be recognised and reused.
  IF v_e.id IS NULL THEN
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
      'Onboarding needs review — this person may already be in Employee Master',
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

-- A linked employee's checklist also updates Recruitment until the candidate is converted. Working on an
-- active employee's documents still needs only Employee Master access, so without Recruitment access the
-- change stays on the employee.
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
  v_draft boolean;
  v_by_link boolean := NEW.submitted_via = 'employee_link' AND NEW.status = 'submitted';
  v_prev text := coalesce(current_setting('admin_recruitment.sync_source', true), '');
BEGIN
  IF v_prev = 'recruitment' OR NEW.file IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT c.* INTO v_c
  FROM public.admin_recruitment_candidates c
  WHERE c.employee_master_id = NEW.employee_master_id
    AND public.admin_recruitment_linked_employee(c) = NEW.employee_master_id
  FOR UPDATE OF c;
  IF NOT FOUND OR NOT public.admin_recruitment_is_onboarding(v_c.stage, v_c.outcome) THEN
    RETURN NULL;
  END IF;
  v_draft := EXISTS (
    SELECT 1 FROM public.admin_ifsp_employee_master WHERE id = NEW.employee_master_id AND status = 'Onboarding'
  );
  IF v_draft THEN
    PERFORM public.admin_recruitment_require_for_onboarding('documents', 'documents');
  ELSIF auth.uid() IS NOT NULL AND NOT public.admin_recruitment_can('documents') THEN
    RETURN NULL;
  END IF;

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

-- A candidate already linked to an employee is completed by that link; nothing is created.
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
    SELECT e.id INTO p_link_employee_id FROM public.admin_ifsp_employee_master e
    WHERE e.id = public.admin_recruitment_linked_employee(v_c)
      AND coalesce(e.status, '') NOT IN ('Onboarding', 'Onboarding Cancelled');
  END IF;
  IF v_c.employee_master_id IS NOT NULL THEN
    SELECT * INTO v_d FROM public.admin_ifsp_employee_master
    WHERE id = v_c.employee_master_id AND status = 'Onboarding' FOR UPDATE;
  END IF;

  v_matches := public.admin_recruitment_employee_matches(p_candidate_id);

  IF p_link_employee_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_matches) m WHERE (m ->> 'id')::bigint = p_link_employee_id) THEN
      RAISE EXCEPTION 'The selected employee does not match this candidate.';
    END IF;
    PERFORM public.admin_recruitment_release_guessed_links(p_link_employee_id, p_candidate_id);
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

-- HR confirms the candidate is an existing employee.
CREATE OR REPLACE FUNCTION public.admin_onboarding_link_employee(p_candidate_id uuid, p_employee_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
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
    RAISE EXCEPTION 'The selected employee does not match this candidate.';
  END IF;
  PERFORM public.admin_recruitment_release_guessed_links(p_employee_id, p_candidate_id);
  IF EXISTS (SELECT 1 FROM public.admin_recruitment_candidates WHERE employee_master_id = p_employee_id AND id <> p_candidate_id) THEN
    RAISE EXCEPTION 'That employee is already linked to another recruitment record.';
  END IF;

  PERFORM public.admin_recruitment_apply_link(p_candidate_id, p_employee_id, false);
  RETURN jsonb_build_object('status', 'linked', 'employeeMasterId', p_employee_id);
END;
$$;

-- Possible matches are read live, and candidates without a record show their own documents.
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
    'documents', CASE WHEN l.employee_id IS NULL THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('key', cd.document_key, 'status', cd.status))
      FROM public.admin_recruitment_candidate_documents cd
      WHERE cd.candidate_id = c.id AND cd.file IS NOT NULL
    ), '[]'::jsonb) END,
    'issue', CASE
      WHEN jsonb_array_length(p.matches) > 0 THEN jsonb_build_object(
        'type', 'onboarding_needs_review', 'summary', 'This person may already be in Employee Master', 'matches', p.matches)
      WHEN i.action IN ('onboarding_needs_joining_date', 'onboarding_sync_failed') THEN jsonb_build_object(
        'type', i.action, 'summary', i.summary, 'matches', '[]'::jsonb, 'error', i.details ->> 'error')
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
  LEFT JOIN public.admin_ifsp_employee_master e ON e.id = l.employee_id
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN v_recruitment AND public.admin_recruitment_is_onboarding(c.stage, c.outcome) AND (e.id IS NULL OR e.status = 'Onboarding')
        THEN public.admin_recruitment_employee_matches(c.id)
      ELSE '[]'::jsonb
    END AS matches
  ) p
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
-- Grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.admin_recruitment_compare_employee(public.admin_recruitment_candidates, public.admin_ifsp_employee_master)',
    'public.admin_recruitment_resolve_employee(public.admin_recruitment_candidates)',
    'public.admin_recruitment_release_guessed_links(bigint, uuid)',
    'public.admin_recruitment_apply_link(uuid, bigint, boolean)',
    'public.admin_employee_master_recruitment_match()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_onboarding_not_same_person(uuid, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_onboarding_not_same_person(uuid, bigint) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Repair candidates already in onboarding. One failure does not stop the others.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_emp bigint;
  v_linked integer := 0;
  v_docs integer := 0;
BEGIN
  FOR v_c IN
    SELECT c.* FROM public.admin_recruitment_candidates c
    LEFT JOIN public.admin_ifsp_employee_master cur ON cur.id = public.admin_recruitment_linked_employee(c)
    WHERE (
        public.admin_recruitment_is_onboarding(c.stage, c.outcome)
        OR (c.stage = 'employee_created' AND c.employee_master_id IS NULL)
      )
      AND (cur.id IS NULL OR cur.status = 'Onboarding')
    ORDER BY c.created_at
  LOOP
    BEGIN
      v_emp := public.admin_recruitment_resolve_employee(v_c);
      IF v_emp IS NOT NULL THEN
        PERFORM public.admin_recruitment_apply_link(v_c.id, v_emp, true);
        v_linked := v_linked + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Candidate % not linked: %', v_c.candidate_no, SQLERRM;
    END;
  END LOOP;

  FOR v_c IN
    SELECT c.* FROM public.admin_recruitment_candidates c
    WHERE public.admin_recruitment_linked_employee(c) IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.admin_recruitment_candidate_documents d
        WHERE d.candidate_id = c.id AND d.file IS NOT NULL
      )
  LOOP
    BEGIN
      v_docs := v_docs + public.admin_recruitment_pull_documents(v_c.id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Documents of candidate % not copied: %', v_c.candidate_no, SQLERRM;
    END;
  END LOOP;
  RAISE NOTICE 'Onboarding repair: % candidate(s) linked, % more document(s) brought up to date.', v_linked, v_docs;
END;
$$;

NOTIFY pgrst, 'reload schema';
