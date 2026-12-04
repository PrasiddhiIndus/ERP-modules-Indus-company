-- Recruitment: joining date and conversion come straight after the offer, the appointment letter after conversion.
--
--   offer accepted, or offer letter skipped  ->  date of joining + Convert to Employee Master  ->  appointment letter
--
-- * New action admin_recruitment_join_and_convert: saves the joining date and converts in one step. The conversion
--   itself is the existing admin_recruitment_convert_to_employee, so the employee record, duplicate checks, mandatory
--   details, codes and mapping are the same as before.
-- * The existing appointment letter actions also work once the candidate is an employee.
-- * Stages, tables and existing records are unchanged. Candidates already in Appointment, Documents, Ready to join or
--   Joined can finish the way they started, or be converted from where they are.
--
-- Requires 20261204100000_onboarding_identity_mapping.sql.

-- A closed candidate gets no letters; an employee does.
CREATE OR REPLACE FUNCTION public.admin_recruitment_assert_letter_open(p_candidate public.admin_recruitment_candidates)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_candidate.outcome IS NOT NULL THEN
    RAISE EXCEPTION 'This candidate is closed (%). Reopen the candidate before continuing.',
      replace(p_candidate.outcome, '_', ' ');
  END IF;
END;
$$;

-- Moves a Selected candidate past the offer letter. Taken out of admin_recruitment_appointment_generate so both ways
-- of skipping the letter follow the same rules and leave the same record. The caller checks access and locks the row.
CREATE OR REPLACE FUNCTION public.admin_recruitment_skip_offer(
  p_candidate_id uuid,
  p_payload jsonb,
  p_next_step text,
  p_before text
)
RETURNS public.admin_recruitment_offers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_r public.admin_recruitment_requisitions%rowtype;
  v_o public.admin_recruitment_offers%rowtype;
  v_requested_join date := public.admin_recruitment_date(p_payload ->> 'joiningDate');
  v_join date;
  v_gross numeric;
  v_designation text;
  v_department text;
  v_location text;
  v_employment text;
  v_has_draft boolean := false;
BEGIN
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id;
  IF EXISTS (
    SELECT 1 FROM public.admin_recruitment_offers
    WHERE candidate_id = p_candidate_id
      AND status IN ('generated', 'sent', 'viewed', 'accepted')
  ) THEN
    RAISE EXCEPTION 'This candidate already has an offer. Record the response or withdraw it before skipping the offer letter.';
  END IF;

  v_gross := v_c.expected_ctc;
  IF v_gross IS NULL OR v_gross <= 0 THEN
    RAISE EXCEPTION 'Save this candidate''s CTC (CTC calculator on the candidate page) before %.', p_before;
  END IF;

  PERFORM public.admin_recruitment_use_requisition(v_c.requisition_id, v_c.id);
  SELECT * INTO v_r FROM public.admin_recruitment_requisitions WHERE id = v_c.requisition_id;

  SELECT * INTO v_o FROM public.admin_recruitment_offers
  WHERE candidate_id = p_candidate_id AND status = 'draft'
  FOR UPDATE;
  v_has_draft := FOUND;

  v_join := coalesce(v_requested_join, v_c.expected_joining_date);
  IF v_has_draft THEN
    v_join := coalesce(v_join, v_o.joining_date);
  END IF;
  IF v_join IS NULL THEN
    RAISE EXCEPTION 'Enter the joining date.';
  END IF;

  v_designation := coalesce(
    public.admin_recruitment_clean(p_payload ->> 'designation'),
    CASE WHEN v_has_draft THEN NULLIF(v_o.designation, '') END,
    v_r.designation,
    NULLIF(v_c.current_designation, ''),
    'Pending'
  );
  v_department := coalesce(
    public.admin_recruitment_clean(p_payload ->> 'department'),
    CASE WHEN v_has_draft THEN NULLIF(v_o.department, '') END,
    v_r.department
  );
  v_location := coalesce(
    public.admin_recruitment_clean(p_payload ->> 'location'),
    CASE WHEN v_has_draft THEN NULLIF(v_o.location, '') END,
    v_r.location
  );
  v_employment := coalesce(
    public.admin_recruitment_clean(p_payload ->> 'employmentType'),
    CASE WHEN v_has_draft THEN NULLIF(v_o.employment_type, '') END,
    v_r.employment_type,
    'Permanent'
  );

  IF v_has_draft THEN
    UPDATE public.admin_recruitment_offers SET
      status = 'accepted',
      offer_ref = coalesce(offer_ref, public.admin_recruitment_next_ref('OFR')),
      designation = v_designation,
      department = v_department,
      location = v_location,
      employment_type = v_employment,
      monthly_gross = v_gross,
      annual_ctc = v_gross * 12,
      joining_date = v_join,
      terms = CASE
        WHEN p_payload ? 'terms' THEN public.admin_recruitment_clean(p_payload ->> 'terms')
        ELSE terms
      END,
      responded_at = now(),
      response_note = 'Offer letter skipped — ' || p_next_step || '.',
      response_channel = 'recorded_by_staff',
      response_recorded_by = auth.uid(),
      response_recorded_by_name = public.admin_recruitment_actor_name(auth.uid()),
      version = version + 1
    WHERE id = v_o.id
    RETURNING * INTO v_o;
  ELSE
    INSERT INTO public.admin_recruitment_offers (
      candidate_id, offer_ref, status, designation, department, location, employment_type,
      monthly_gross, annual_ctc, joining_date, terms,
      responded_at, response_note, response_channel, response_recorded_by, response_recorded_by_name,
      created_by, created_by_name
    ) VALUES (
      p_candidate_id, public.admin_recruitment_next_ref('OFR'), 'accepted',
      v_designation, v_department, v_location, v_employment,
      v_gross, v_gross * 12, v_join,
      public.admin_recruitment_clean(p_payload ->> 'terms'),
      now(), 'Offer letter skipped — ' || p_next_step || '.', 'recorded_by_staff',
      auth.uid(), public.admin_recruitment_actor_name(auth.uid()),
      auth.uid(), public.admin_recruitment_actor_name(auth.uid())
    )
    RETURNING * INTO v_o;
  END IF;

  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'offer', v_o.id, 'offer_accepted', NULL, 'accepted',
    'Offer letter skipped — ' || p_next_step,
    jsonb_build_object('skipOfferLetter', true, 'joiningDate', v_join)
  );
  PERFORM public.admin_recruitment_set_stage(
    p_candidate_id, 'offer_accepted', 'Offer letter skipped',
    jsonb_build_object('skipOfferLetter', true)
  );
  RETURN v_o;
END;
$$;

-- ---------------------------------------------------------------------------
-- Date of joining + conversion
-- ---------------------------------------------------------------------------
-- Returns what admin_recruitment_convert_to_employee returns: converted, duplicate {matches} or incomplete {missing}.
-- When it cannot convert yet, the joining date is kept and the candidate stays where they are, so nobody is left
-- half joined and an opening is counted as filled exactly once.
CREATE OR REPLACE FUNCTION public.admin_recruitment_join_and_convert(
  p_candidate_id uuid,
  p_joining_date date,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.admin_recruitment_candidates%rowtype;
  v_r public.admin_recruitment_requisitions%rowtype;
  v_p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_link bigint := nullif(v_p ->> 'linkEmployeeId', '')::bigint;
  v_out jsonb;
BEGIN
  PERFORM public.admin_recruitment_require('conversion');

  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;

  -- Already joined or already an employee: only the conversion is left, or nothing at all.
  IF v_c.outcome IS NULL AND v_c.stage IN ('joined', 'employee_created') THEN
    v_out := public.admin_recruitment_convert_to_employee(
      p_candidate_id, v_p ->> 'employeeCode', v_link, v_p ->> 'employmentType'
    );
    RETURN v_out || jsonb_build_object(
      'candidateVersion', (SELECT version FROM public.admin_recruitment_candidates WHERE id = p_candidate_id)
    );
  END IF;

  PERFORM public.admin_recruitment_assert_live(v_c);
  IF v_c.stage = 'offer' THEN
    RAISE EXCEPTION 'Record the candidate''s response to the offer first, or withdraw the offer.';
  END IF;
  IF v_c.stage NOT IN ('selected', 'offer_accepted', 'appointment', 'documents', 'ready_to_join') THEN
    RAISE EXCEPTION 'The candidate must be selected before joining (current stage: %).', replace(v_c.stage, '_', ' ');
  END IF;
  PERFORM public.admin_recruitment_require('joining');
  PERFORM public.admin_recruitment_check_version(p_expected_version, v_c.version);
  IF p_joining_date IS NULL THEN
    RAISE EXCEPTION 'Enter the date of joining.';
  END IF;

  IF v_c.stage = 'selected' THEN
    PERFORM public.admin_recruitment_require('offers');
    PERFORM public.admin_recruitment_skip_offer(
      p_candidate_id, (v_p - 'employmentType') || jsonb_build_object('joiningDate', p_joining_date),
      'joining and conversion next', 'converting to Employee Master'
    );
  END IF;

  IF v_c.expected_joining_date IS DISTINCT FROM p_joining_date THEN
    UPDATE public.admin_recruitment_candidates SET
      expected_joining_date = p_joining_date,
      joining_reminder_for = NULL,
      version = version + 1
    WHERE id = p_candidate_id;
    PERFORM public.admin_recruitment_log(
      p_candidate_id, v_c.requisition_id, 'joining', p_candidate_id, 'joining_planned', NULL, NULL,
      'Date of joining set to ' || to_char(p_joining_date, 'DD Mon YYYY'),
      jsonb_build_object('previous', v_c.expected_joining_date, 'expected', p_joining_date)
    );
  END IF;

  -- Everything in this block happens together with the conversion or not at all.
  BEGIN
    UPDATE public.admin_recruitment_candidates SET
      actual_joining_date = p_joining_date,
      version = version + 1
    WHERE id = p_candidate_id;
    PERFORM public.admin_recruitment_set_stage(
      p_candidate_id, 'joined',
      CASE WHEN p_joining_date > public.admin_recruitment_today() THEN 'Joining on ' ELSE 'Joined on ' END
        || to_char(p_joining_date, 'DD Mon YYYY'),
      jsonb_build_object('actualJoiningDate', p_joining_date)
    );
    v_out := public.admin_recruitment_convert_to_employee(
      p_candidate_id, v_p ->> 'employeeCode', v_link, v_p ->> 'employmentType'
    );
    IF v_out ->> 'status' IS DISTINCT FROM 'converted' THEN
      RAISE EXCEPTION 'not converted' USING ERRCODE = 'RC001';
    END IF;
    IF v_c.requisition_id IS NOT NULL THEN
      UPDATE public.admin_recruitment_requisitions
      SET filled_count = filled_count + 1, version = version + 1
      WHERE id = v_c.requisition_id
      RETURNING * INTO v_r;
      IF v_r.status = 'open' AND v_r.filled_count >= v_r.openings THEN
        UPDATE public.admin_recruitment_requisitions
        SET status = 'filled', closed_at = now(), version = version + 1
        WHERE id = v_r.id;
        PERFORM public.admin_recruitment_log(
          NULL, v_r.id, 'requisition', v_r.id, 'filled', 'open', 'filled',
          'All ' || v_r.openings || ' opening(s) filled', '{}'::jsonb
        );
        PERFORM public.admin_recruitment_sync_intake(v_r.id, NULL);
      END IF;
    END IF;
  EXCEPTION WHEN SQLSTATE 'RC001' THEN
    NULL; -- v_out says what is still needed
  END;

  RETURN v_out || jsonb_build_object(
    'candidateVersion', (SELECT version FROM public.admin_recruitment_candidates WHERE id = p_candidate_id)
  );
END;
$$;

COMMENT ON FUNCTION public.admin_recruitment_join_and_convert(uuid, date, jsonb, integer) IS
  'Saves the date of joining and converts the candidate to an Employee Master record in one step. Safe to repeat.';

-- ---------------------------------------------------------------------------
-- Appointment letter, before or after conversion
-- ---------------------------------------------------------------------------
-- After conversion the letter uses the employee's own position and joining date, and the stage does not move back.
CREATE OR REPLACE FUNCTION public.admin_recruitment_appointment_generate(
  p_candidate_id uuid,
  p_payload jsonb,
  p_request_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev jsonb;
  v_c public.admin_recruitment_candidates%rowtype;
  v_e public.admin_ifsp_employee_master%rowtype;
  v_o public.admin_recruitment_offers%rowtype;
  v_a public.admin_recruitment_appointments%rowtype;
  v_requested_join date := public.admin_recruitment_date(p_payload ->> 'joiningDate');
  v_join date;
  v_skipped boolean := false;
  v_employee boolean;
BEGIN
  PERFORM public.admin_recruitment_require('offers');

  v_prev := public.admin_recruitment_request_begin(p_request_key, 'appointment_generate');
  IF v_prev IS NOT NULL THEN
    RETURN v_prev;
  END IF;

  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Candidate not found.';
  END IF;
  PERFORM public.admin_recruitment_assert_letter_open(v_c);
  v_employee := v_c.stage = 'employee_created';

  IF v_c.stage = 'offer_accepted' OR v_employee THEN
    SELECT * INTO v_o FROM public.admin_recruitment_offers
    WHERE candidate_id = p_candidate_id AND status = 'accepted'
    ORDER BY responded_at DESC LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No accepted offer found for this candidate.';
    END IF;
    IF v_employee THEN
      SELECT * INTO v_e FROM public.admin_ifsp_employee_master WHERE id = v_c.employee_master_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'The employee record linked to this candidate was not found.';
      END IF;
      v_join := coalesce(v_e.date_of_joining, v_c.actual_joining_date, v_requested_join);
    ELSE
      v_join := coalesce(v_requested_join, v_c.expected_joining_date, v_o.joining_date);
    END IF;
  ELSIF v_c.stage = 'selected' THEN
    v_o := public.admin_recruitment_skip_offer(
      p_candidate_id, p_payload, 'appointment letter issued directly', 'generating the appointment letter'
    );
    v_join := v_o.joining_date;
    v_skipped := true;
  ELSE
    RAISE EXCEPTION 'The appointment letter is issued after the offer is accepted (current stage: %).', replace(v_c.stage, '_', ' ');
  END IF;

  IF v_join IS NULL THEN
    RAISE EXCEPTION 'Enter the joining date.';
  END IF;

  BEGIN
    INSERT INTO public.admin_recruitment_appointments (
      candidate_id, offer_id, appointment_ref, status, designation, department, location, employment_type,
      monthly_gross, joining_date, reporting_to, terms, generated_by, generated_by_name
    ) VALUES (
      p_candidate_id, v_o.id, public.admin_recruitment_next_ref('APT'), 'generated',
      coalesce(public.admin_recruitment_clean(v_e.designation), v_o.designation),
      coalesce(public.admin_recruitment_clean(v_e.department), v_o.department),
      coalesce(public.admin_recruitment_clean(v_e.location), v_o.location),
      v_o.employment_type, v_o.monthly_gross, v_join,
      public.admin_recruitment_clean(p_payload ->> 'reportingTo'),
      coalesce(public.admin_recruitment_clean(p_payload ->> 'terms'), v_o.terms),
      auth.uid(), public.admin_recruitment_actor_name(auth.uid())
    )
    RETURNING * INTO v_a;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An appointment letter is already active for this candidate.';
  END;

  IF NOT v_employee THEN
    UPDATE public.admin_recruitment_candidates
    SET expected_joining_date = v_join,
        joining_reminder_for = CASE WHEN expected_joining_date IS DISTINCT FROM v_join THEN NULL ELSE joining_reminder_for END
    WHERE id = p_candidate_id;
  END IF;

  PERFORM public.admin_recruitment_log(
    p_candidate_id, v_c.requisition_id, 'appointment', v_a.id, 'appointment_generated', NULL, 'generated',
    'Appointment letter ' || v_a.appointment_ref || ' generated (joining ' || to_char(v_join, 'DD Mon YYYY') || ')'
      || CASE WHEN v_skipped THEN ' — offer letter skipped' ELSE '' END,
    jsonb_build_object('appointmentRef', v_a.appointment_ref, 'joiningDate', v_join, 'skipOfferLetter', v_skipped)
      || CASE WHEN v_employee THEN jsonb_build_object('employeeMasterId', v_e.id, 'employeeCode', v_e.employee_code) ELSE '{}'::jsonb END
  );
  IF NOT v_employee THEN
    PERFORM public.admin_recruitment_set_stage(p_candidate_id, 'appointment', 'Moved to Appointment', '{}'::jsonb);
  END IF;

  RETURN public.admin_recruitment_request_end(p_request_key, 'appointment_generate', to_jsonb(v_a));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_recruitment_apply_appointment_signed(
  p_appointment_id uuid,
  p_file jsonb,
  p_channel text,
  p_ip text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_a public.admin_recruitment_appointments%rowtype;
  v_c public.admin_recruitment_candidates%rowtype;
  v_kind text := CASE WHEN p_channel = 'candidate_link' THEN 'candidate' ELSE NULL END;
  v_actor text;
  v_prev text;
BEGIN
  SELECT * INTO v_a FROM public.admin_recruitment_appointments WHERE id = p_appointment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Appointment letter not found.';
  END IF;
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = v_a.candidate_id FOR UPDATE;
  v_actor := CASE WHEN p_channel = 'candidate_link' THEN v_c.full_name ELSE NULL END;

  IF v_a.status = 'signed' THEN
    RETURN to_jsonb(v_a);
  END IF;
  IF v_a.status NOT IN ('generated', 'sent', 'viewed') THEN
    RAISE EXCEPTION 'This appointment letter is %.', v_a.status;
  END IF;
  PERFORM public.admin_recruitment_assert_letter_open(v_c);
  IF public.admin_recruitment_clean(p_file ->> 'objectKey') IS NULL
     OR (p_file ->> 'objectKey') NOT LIKE 'admin-recruitment/' || v_c.id::text || '/%' THEN
    RAISE EXCEPTION 'Upload the signed appointment letter.';
  END IF;
  v_prev := v_a.status;

  UPDATE public.admin_recruitment_appointments SET
    status = 'signed',
    signed_doc = p_file || jsonb_build_object('uploadedAt', now(), 'channel', p_channel),
    signed_at = now(),
    signed_channel = p_channel,
    signed_recorded_by = CASE WHEN p_channel = 'recorded_by_staff' THEN auth.uid() END,
    signed_recorded_by_name = CASE WHEN p_channel = 'recorded_by_staff' THEN public.admin_recruitment_actor_name(auth.uid()) END,
    signed_ip = p_ip,
    version = version + 1
  WHERE id = p_appointment_id
  RETURNING * INTO v_a;

  PERFORM public.admin_recruitment_log(
    v_c.id, v_c.requisition_id, 'appointment', v_a.id, 'appointment_signed', v_prev, 'signed',
    'Signed appointment letter ' || v_a.appointment_ref || ' received'
      || CASE WHEN p_channel = 'candidate_link' THEN ' from the candidate' ELSE ' (uploaded by staff)' END,
    jsonb_build_object('fileName', p_file ->> 'fileName', 'channel', p_channel),
    v_kind, v_actor
  );

  IF v_c.stage = 'appointment' THEN
    PERFORM public.admin_recruitment_seed_documents(v_c.id);
    PERFORM public.admin_recruitment_set_stage(v_c.id, 'documents', 'Moved to Documents', '{}'::jsonb, v_kind, v_actor);
    PERFORM public.admin_recruitment_refresh_readiness(v_c.id, v_kind, v_actor);
  END IF;
  RETURN to_jsonb(v_a);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_recruitment_appointment_cancel(
  p_appointment_id uuid,
  p_reason text,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_a public.admin_recruitment_appointments%rowtype;
  v_c public.admin_recruitment_candidates%rowtype;
  v_reason text := public.admin_recruitment_clean(p_reason);
  v_prev text;
BEGIN
  PERFORM public.admin_recruitment_require('offers');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Enter a reason for cancelling the appointment letter.';
  END IF;
  SELECT * INTO v_a FROM public.admin_recruitment_appointments WHERE id = p_appointment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Appointment letter not found.';
  END IF;
  PERFORM public.admin_recruitment_check_version(p_expected_version, v_a.version);
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = v_a.candidate_id FOR UPDATE;
  PERFORM public.admin_recruitment_assert_letter_open(v_c);
  IF v_a.status NOT IN ('generated', 'sent', 'viewed') THEN
    RAISE EXCEPTION 'Only unsigned appointment letters can be cancelled.';
  END IF;
  v_prev := v_a.status;

  UPDATE public.admin_recruitment_appointments
  SET status = 'cancelled', closed_reason = v_reason, version = version + 1
  WHERE id = p_appointment_id
  RETURNING * INTO v_a;
  UPDATE public.admin_recruitment_portal_tokens
  SET revoked_at = now()
  WHERE candidate_id = v_c.id AND purpose = 'appointment' AND ref_id = p_appointment_id AND revoked_at IS NULL;

  PERFORM public.admin_recruitment_log(
    v_c.id, v_c.requisition_id, 'appointment', v_a.id, 'appointment_cancelled', v_prev, 'cancelled',
    'Appointment letter ' || v_a.appointment_ref || ' cancelled — ' || v_reason, jsonb_build_object('reason', v_reason)
  );
  IF v_c.stage = 'appointment' THEN
    PERFORM public.admin_recruitment_set_stage(v_c.id, 'offer_accepted', 'Back to Offer Accepted (letter cancelled)', '{}'::jsonb);
  END IF;
  RETURN to_jsonb(v_a);
END;
$$;

-- An employee has usually joined already, so their letter link gets the normal window as a minimum.
CREATE OR REPLACE FUNCTION public.admin_recruitment_portal_issue(
  p_candidate_id uuid,
  p_purpose text,
  p_ref_id uuid,
  p_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer;
  v_expires timestamptz;
  v_valid_until date;
  v_joining date;
BEGIN
  PERFORM public.admin_recruitment_require_service();
  IF p_purpose NOT IN ('offer', 'appointment', 'documents') THEN
    RAISE EXCEPTION 'Unknown link purpose.';
  END IF;
  IF p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid token.';
  END IF;

  SELECT portal_link_days INTO v_days FROM public.admin_recruitment_settings WHERE id;
  v_expires := now() + make_interval(days => coalesce(v_days, 14));

  IF p_purpose = 'offer' THEN
    SELECT valid_until INTO v_valid_until FROM public.admin_recruitment_offers WHERE id = p_ref_id;
    IF v_valid_until IS NULL THEN
      RAISE EXCEPTION 'Offer respond-by date is missing.';
    END IF;
    -- Valid through the whole Respond-by date (Asia/Kolkata).
    v_expires := ((v_valid_until + 1)::timestamp AT TIME ZONE 'Asia/Kolkata');
  ELSIF p_purpose = 'appointment' THEN
    SELECT joining_date INTO v_joining FROM public.admin_recruitment_appointments WHERE id = p_ref_id;
    IF v_joining IS NULL THEN
      RAISE EXCEPTION 'Appointment joining date is missing.';
    END IF;
    -- Valid through the whole joining date (Asia/Kolkata).
    v_expires := ((v_joining + 1)::timestamp AT TIME ZONE 'Asia/Kolkata');
    -- A past joining date would already be expired, so the letter could not be sent with a working link.
    IF v_expires <= now() OR (
      v_expires < now() + make_interval(days => coalesce(v_days, 14))
      AND EXISTS (SELECT 1 FROM public.admin_recruitment_candidates WHERE id = p_candidate_id AND stage = 'employee_created')
    ) THEN
      v_expires := now() + make_interval(days => coalesce(v_days, 14));
    END IF;
  END IF;

  UPDATE public.admin_recruitment_portal_tokens
  SET revoked_at = now()
  WHERE candidate_id = p_candidate_id AND purpose = p_purpose
    AND ref_id IS NOT DISTINCT FROM p_ref_id AND revoked_at IS NULL;

  INSERT INTO public.admin_recruitment_portal_tokens (candidate_id, purpose, ref_id, token_hash, expires_at)
  VALUES (p_candidate_id, p_purpose, p_ref_id, p_token_hash, v_expires);

  RETURN jsonb_build_object('expiresAt', v_expires);
END;
$$;

-- Once converted, documents are collected through Employee Master, so the letter link shows only the letter.
CREATE OR REPLACE FUNCTION public.admin_recruitment_portal_resolve(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t public.admin_recruitment_portal_tokens%rowtype;
  v_c public.admin_recruitment_candidates%rowtype;
  v_s public.admin_recruitment_settings%rowtype;
  v_o public.admin_recruitment_offers%rowtype;
  v_a public.admin_recruitment_appointments%rowtype;
  v_out jsonb;
  v_docs jsonb;
BEGIN
  PERFORM public.admin_recruitment_require_service();
  v_t := public.admin_recruitment_portal_token(p_token_hash);
  SELECT * INTO v_c FROM public.admin_recruitment_candidates WHERE id = v_t.candidate_id;
  SELECT * INTO v_s FROM public.admin_recruitment_settings WHERE id;

  v_out := jsonb_build_object(
    'purpose', v_t.purpose,
    'candidateId', v_c.id,
    'candidateName', v_c.full_name,
    'companyName', v_s.company_name,
    'closed', v_c.outcome IS NOT NULL,
    'expiresAt', v_t.expires_at
  );

  IF v_t.purpose = 'offer' THEN
    SELECT * INTO v_o FROM public.admin_recruitment_offers WHERE id = v_t.ref_id;
    v_out := v_out || jsonb_build_object('offer', jsonb_build_object(
      'id', v_o.id, 'ref', v_o.offer_ref, 'status', v_o.status, 'designation', v_o.designation,
      'department', v_o.department, 'location', v_o.location, 'employmentType', v_o.employment_type,
      'joiningDate', v_o.joining_date,
      'validUntil', v_o.valid_until, 'respondedAt', v_o.responded_at,
      'hasLetter', v_o.generated_doc IS NOT NULL, 'hasSignedCopy', v_o.signed_doc IS NOT NULL
    ));
  ELSIF v_t.purpose = 'appointment' THEN
    SELECT * INTO v_a FROM public.admin_recruitment_appointments WHERE id = v_t.ref_id;
    v_out := v_out || jsonb_build_object('appointment', jsonb_build_object(
      'id', v_a.id, 'ref', v_a.appointment_ref, 'status', v_a.status, 'designation', v_a.designation,
      'location', v_a.location, 'joiningDate', v_a.joining_date, 'signedAt', v_a.signed_at,
      'hasLetter', v_a.generated_doc IS NOT NULL
    ));
  END IF;

  IF v_t.purpose = 'documents' OR (v_t.purpose = 'appointment' AND v_c.stage <> 'employee_created') THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'key', d.document_key, 'label', d.label, 'required', d.required, 'status', d.status,
             'rejectionReason', d.rejection_reason, 'submittedAt', d.submitted_at,
             'description', t.description
           ) ORDER BY coalesce(t.sort_order, 999), d.label), '[]'::jsonb)
      INTO v_docs
    FROM public.admin_recruitment_candidate_documents d
    LEFT JOIN public.admin_recruitment_document_types t ON t.key = d.document_key
    WHERE d.candidate_id = v_c.id;
    v_out := v_out || jsonb_build_object(
      'documents', v_docs,
      'documentsOpen', v_c.outcome IS NULL AND v_c.stage IN ('documents', 'ready_to_join'),
      'documentsMoved', v_c.stage = 'employee_created'
    );
  END IF;

  RETURN v_out;
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_recruitment_assert_letter_open(public.admin_recruitment_candidates) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_recruitment_skip_offer(uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_recruitment_join_and_convert(uuid, date, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_recruitment_join_and_convert(uuid, date, jsonb, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.admin_recruitment_appointment_generate(uuid, jsonb, text) IS
  'Issues an appointment letter for a converted employee, after an accepted offer, or directly from Selected when the offer letter is skipped.';

NOTIFY pgrst, 'reload schema';
