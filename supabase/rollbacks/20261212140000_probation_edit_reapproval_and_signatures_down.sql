-- Rollback: 20261212140000_probation_edit_reapproval_and_signatures.sql
-- Restores save_probation_review_edit without reapproval restart (20261212120000 body).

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
  if auth.uid() is null or v_signer is null then return false; end if;
  select * into r from indus_one.probation_reviews where id = p_review_id;
  if not found then return false; end if;
  if not indus_one.probation_caller_can_view(r) then return false; end if;
  return public.emp_codes_match(r.l1_code, v_signer)
    or public.emp_codes_match(r.l1_signer_code, v_signer)
    or public.emp_codes_match(r.l2_code, v_signer)
    or public.emp_codes_match(r.l2_signer_code, v_signer)
    or public.emp_codes_match(r.hr_code, v_signer)
    or public.emp_codes_match(r.hr_signer_code, v_signer)
    or public.emp_codes_match(r.md_code, v_signer)
    or public.emp_codes_match(r.md_signer_code, v_signer);
end;
$$;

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
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if v_code is null then raise exception 'Employee code required'; end if;
  select * into r from indus_one.probation_reviews where id = p_id for update;
  if not found then raise exception 'Probation review not found'; end if;
  if r.status = 'cancelled' then raise exception 'Cancelled reviews cannot be edited'; end if;
  if not (
    v_view_all
    or public.emp_codes_match(r.hr_code, v_code)
    or public.emp_codes_match(r.l1_code, v_code)
    or (r.l2_code is not null and public.emp_codes_match(r.l2_code, v_code))
  ) then
    raise exception 'Not authorized to edit this review';
  end if;
  if not v_view_all and not public.emp_codes_match(r.hr_code, v_code) then
    if public.emp_codes_match(r.l1_code, v_code)
       and r.status in ('awaiting_l1', 'in_progress_l1', 'correction_required') then
      raise exception 'Use save draft for L1 edits in this status';
    end if;
  end if;
  v_from := r.status;
  update indus_one.probation_reviews
  set
    scores = case when p_scores is null then scores else p_scores end,
    draft_scores = case when p_scores is null then draft_scores else p_scores end,
    recommendation = case when p_recommendation is null then recommendation else nullif(btrim(p_recommendation), '') end,
    draft_recommendation = case when p_recommendation is null then draft_recommendation else nullif(btrim(p_recommendation), '') end,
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
  where id = p_id returning * into r;
  perform indus_one.probation_review_history_log(
    p_id, 'fields_edited', v_code, v_from, r.status, r.document_version,
    jsonb_build_object('changes', coalesce(p_changes, '[]'::jsonb), 'hr_remarks', r.hr_remarks, 'l1_remarks', r.l1_remarks, 'l2_remarks', r.l2_remarks)
  );
  return indus_one.probation_row_json(r);
end;
$$;

grant execute on function indus_one.probation_can_fetch_signature(uuid, text) to authenticated, service_role;
grant execute on function indus_one.save_probation_review_edit(
  uuid, jsonb, text, text, text, text, text, text, text, text, date, date, date, jsonb
) to authenticated;

notify pgrst, 'reload schema';
