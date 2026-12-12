-- =============================================================================
-- Probation Reviews: edit → reapproval from affected stage + signature auth
-- hardening. Append-only history. Does not delete prior audit rows or reviews.
--
-- Rollback: supabase/rollbacks/20261212140000_probation_edit_reapproval_and_signatures_down.sql
-- =============================================================================

do $$
begin
  if to_regclass('indus_one.probation_reviews') is null then
    raise exception 'indus_one.probation_reviews is required.';
  end if;
  if to_regprocedure('indus_one.probation_caller_has_view_all()') is null then
    raise exception 'Run 20261212120000_probation_view_all_access_audit.sql first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Signature fetch auth: null-safe; View All already covered via can_view
-- ---------------------------------------------------------------------------
create or replace function indus_one.probation_can_fetch_signature(
  p_review_id uuid,
  p_signer_code text
)
returns boolean
language plpgsql
stable
security definer
set search_path = indus_one, public
set row_security = off
as $$
declare
  r indus_one.probation_reviews%rowtype;
  v_signer text := nullif(btrim(p_signer_code), '');
begin
  if auth.uid() is null or v_signer is null then
    return false;
  end if;
  select * into r from indus_one.probation_reviews where id = p_review_id;
  if not found then
    return false;
  end if;
  if not indus_one.probation_caller_can_view(r) then
    return false;
  end if;

  return
    (r.l1_code is not null and public.emp_codes_match(r.l1_code, v_signer))
    or (r.l1_signer_code is not null and public.emp_codes_match(r.l1_signer_code, v_signer))
    or (r.l2_code is not null and public.emp_codes_match(r.l2_code, v_signer))
    or (r.l2_signer_code is not null and public.emp_codes_match(r.l2_signer_code, v_signer))
    or (r.hr_code is not null and public.emp_codes_match(r.hr_code, v_signer))
    or (r.hr_signer_code is not null and public.emp_codes_match(r.hr_signer_code, v_signer))
    or (r.md_code is not null and public.emp_codes_match(r.md_code, v_signer))
    or (r.md_signer_code is not null and public.emp_codes_match(r.md_signer_code, v_signer));
end;
$$;

grant execute on function indus_one.probation_can_fetch_signature(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Edit with reapproval: restart from affected stage, clear later signatures,
--    bump document_version, append full audit snapshot (no deletes).
-- ---------------------------------------------------------------------------
create or replace function indus_one.save_probation_review_edit(
  p_id uuid,
  p_scores jsonb default null,
  p_recommendation text default null,
  p_l1_remarks text default null,
  p_l2_remarks text default null,
  p_hr_remarks text default null,
  p_employee_name text default null,
  p_employee_code text default null,
  p_designation text default null,
  p_department text default null,
  p_date_of_joining date default null,
  p_probation_completion_date date default null,
  p_deadline_date date default null,
  p_changes jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = indus_one, public
set row_security = off
as $$
declare
  r indus_one.probation_reviews%rowtype;
  v_code text := indus_one.probation_caller_code();
  v_view_all boolean := indus_one.probation_caller_has_view_all();
  v_from text;
  v_next text;
  v_restart text := null; -- 'l1' | 'l2' | 'hr' | null (draft-only, no restart)
  v_is_l1 boolean;
  v_is_l2 boolean;
  v_is_hr boolean;
  v_changes jsonb := coalesce(p_changes, '[]'::jsonb);
  v_touch_l1 boolean := false;
  v_touch_l2 boolean := false;
  v_touch_hr boolean := false;
  v_touch_header boolean := false;
  v_prior jsonb;
  v_field text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if v_code is null then raise exception 'Employee code required'; end if;

  select * into r from indus_one.probation_reviews where id = p_id for update;
  if not found then raise exception 'Probation review not found'; end if;
  if r.status = 'cancelled' then raise exception 'Cancelled reviews cannot be edited'; end if;

  v_is_l1 := public.emp_codes_match(r.l1_code, v_code);
  v_is_l2 := r.l2_code is not null and public.emp_codes_match(r.l2_code, v_code);
  v_is_hr := public.emp_codes_match(r.hr_code, v_code) or v_view_all;

  if not (v_view_all or v_is_l1 or v_is_l2 or public.emp_codes_match(r.hr_code, v_code)) then
    raise exception 'Not authorized to edit this review';
  end if;

  -- L1 draft stage without elevated access: use save_probation_review_draft
  if not v_view_all and not public.emp_codes_match(r.hr_code, v_code) and v_is_l1
     and not v_is_l2
     and r.status in ('awaiting_l1', 'in_progress_l1', 'correction_required') then
    raise exception 'Use save draft for L1 edits in this status';
  end if;

  v_from := r.status;

  -- Classify changed fields (from client diff and/or non-null patch args)
  if jsonb_typeof(v_changes) = 'array' then
    for v_field in
      select coalesce(nullif(btrim(c->>'field'), ''), '')
      from jsonb_array_elements(v_changes) c
    loop
      if v_field in ('l1_remarks') or v_field like 'score_%' or v_field = 'recommendation' then
        v_touch_l1 := true;
      elsif v_field = 'l2_remarks' then
        v_touch_l2 := true;
      elsif v_field = 'hr_remarks' then
        v_touch_hr := true;
      elsif v_field in (
        'employee_name', 'employee_code', 'designation', 'department',
        'date_of_joining', 'probation_completion_date', 'deadline_date'
      ) then
        v_touch_header := true;
      end if;
    end loop;
  end if;

  if p_scores is not null or p_recommendation is not null or p_l1_remarks is not null then
    v_touch_l1 := true;
  end if;
  if p_l2_remarks is not null then v_touch_l2 := true; end if;
  if p_hr_remarks is not null then v_touch_hr := true; end if;
  if p_employee_name is not null or p_employee_code is not null or p_designation is not null
     or p_department is not null or p_date_of_joining is not null
     or p_probation_completion_date is not null or p_deadline_date is not null then
    v_touch_header := true;
  end if;

  if v_touch_header then
    v_touch_l1 := true;
  end if;

  -- Already past L1 submit (or finalized): edits restart the chain from the earliest touched stage.
  if r.l1_submitted_at is not null
     or r.status in ('awaiting_l2', 'awaiting_hr', 'awaiting_md', 'finalized') then
    if v_touch_l1 then
      v_restart := 'l1';
    elsif v_touch_l2 then
      v_restart := 'l2';
    elsif v_touch_hr then
      v_restart := 'hr';
    else
      -- Unknown change set on a submitted review — restart from L1 to be safe.
      v_restart := 'l1';
    end if;
  end if;

  v_prior := jsonb_build_object(
    'status', r.status,
    'document_version', r.document_version,
    'l1_submitted_at', r.l1_submitted_at,
    'l1_signer_code', r.l1_signer_code,
    'l2_signed_at', r.l2_signed_at,
    'l2_signer_code', r.l2_signer_code,
    'hr_signed_at', r.hr_signed_at,
    'hr_signer_code', r.hr_signer_code,
    'finalized_at', r.finalized_at,
    'l1_remarks', r.l1_remarks,
    'l2_remarks', r.l2_remarks,
    'hr_remarks', r.hr_remarks,
    'recommendation', r.recommendation,
    'scores', r.scores
  );

  update indus_one.probation_reviews
  set
    scores = case when p_scores is null then scores else p_scores end,
    draft_scores = case when p_scores is null then draft_scores else p_scores end,
    recommendation = case
      when p_recommendation is null then recommendation
      else nullif(btrim(p_recommendation), '')
    end,
    draft_recommendation = case
      when p_recommendation is null then draft_recommendation
      else nullif(btrim(p_recommendation), '')
    end,
    l1_remarks = case when p_l1_remarks is null then l1_remarks else nullif(btrim(p_l1_remarks), '') end,
    l2_remarks = case when p_l2_remarks is null then l2_remarks else nullif(btrim(p_l2_remarks), '') end,
    hr_remarks = case when p_hr_remarks is null then hr_remarks else nullif(btrim(p_hr_remarks), '') end,
    employee_name = case when p_employee_name is null then employee_name else nullif(btrim(p_employee_name), '') end,
    employee_code = case when p_employee_code is null then employee_code else nullif(btrim(p_employee_code), '') end,
    designation = case when p_designation is null then designation else nullif(btrim(p_designation), '') end,
    department = case when p_department is null then department else nullif(btrim(p_department), '') end,
    date_of_joining = coalesce(p_date_of_joining, date_of_joining),
    probation_completion_date = coalesce(p_probation_completion_date, probation_completion_date),
    deadline_date = coalesce(p_deadline_date, deadline_date),
    updated_at = now()
  where id = p_id
  returning * into r;

  if v_restart = 'l1' then
    v_next := 'in_progress_l1';
    update indus_one.probation_reviews
    set
      status = v_next,
      document_version = document_version + 1,
      l1_submitted_at = null,
      l1_signer_code = null,
      l1_signature_updated_at = null,
      l2_signed_at = null,
      l2_signer_code = null,
      l2_signature_updated_at = null,
      hr_signed_at = null,
      hr_signer_code = null,
      hr_signature_updated_at = null,
      md_signed_at = null,
      md_signer_code = null,
      md_signature_updated_at = null,
      finalized_at = null,
      -- Keep draft_* in sync so L1 can re-submit the edited values
      draft_scores = coalesce(scores, draft_scores),
      draft_recommendation = coalesce(recommendation, draft_recommendation),
      updated_at = now()
    where id = p_id
    returning * into r;

  elsif v_restart = 'l2' then
    v_next := 'awaiting_l2';
    update indus_one.probation_reviews
    set
      status = v_next,
      document_version = document_version + 1,
      l2_signed_at = null,
      l2_signer_code = null,
      l2_signature_updated_at = null,
      hr_signed_at = null,
      hr_signer_code = null,
      hr_signature_updated_at = null,
      md_signed_at = null,
      md_signer_code = null,
      md_signature_updated_at = null,
      finalized_at = null,
      updated_at = now()
    where id = p_id
    returning * into r;

  elsif v_restart = 'hr' then
    v_next := 'awaiting_hr';
    update indus_one.probation_reviews
    set
      status = v_next,
      document_version = document_version + 1,
      hr_signed_at = null,
      hr_signer_code = null,
      hr_signature_updated_at = null,
      md_signed_at = null,
      md_signer_code = null,
      md_signature_updated_at = null,
      finalized_at = null,
      updated_at = now()
    where id = p_id
    returning * into r;
  else
    v_next := r.status;
  end if;

  perform indus_one.probation_review_history_log(
    p_id,
    case when v_restart is not null then 'edit_reapproval' else 'fields_edited' end,
    v_code,
    v_from,
    v_next,
    r.document_version,
    jsonb_build_object(
      'changes', v_changes,
      'restart_from', v_restart,
      'prior', v_prior,
      'editor_is_l1', v_is_l1,
      'editor_is_l2', v_is_l2,
      'editor_is_hr', v_is_hr,
      'l1_remarks', r.l1_remarks,
      'l2_remarks', r.l2_remarks,
      'hr_remarks', r.hr_remarks
    )
  );

  if v_restart = 'l1' then
    perform indus_one.probation_notify_assignee(p_id, 'correction_required', r.l1_code, r.employee_name);
  elsif v_restart = 'l2' and r.l2_code is not null then
    perform indus_one.probation_notify_assignee(p_id, 'awaiting_l2', r.l2_code, r.employee_name);
  elsif v_restart = 'hr' then
    perform indus_one.probation_notify_assignee(p_id, 'awaiting_hr', r.hr_code, r.employee_name);
  end if;

  return indus_one.probation_row_json(r);
end;
$$;

comment on function indus_one.save_probation_review_edit is
  'Persist edits; if the review was already submitted/approved, restart approvals from the affected stage, clear later signatures, bump document_version, and append audit history.';

grant execute on function indus_one.save_probation_review_edit(
  uuid, jsonb, text, text, text, text, text, text, text, text, date, date, date, jsonb
) to authenticated;

notify pgrst, 'reload schema';
