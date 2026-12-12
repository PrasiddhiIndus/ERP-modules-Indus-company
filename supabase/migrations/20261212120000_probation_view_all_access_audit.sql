-- =============================================================================
-- Probation Reviews: "View All Probation Reviews" (User Management) + HR edit/
-- remarks + server audit for field edits. Enforced in indus_one RPCs.
--
-- Additive only for existing users:
--   * L1 / L2 / HR-code visibility and approval workflows are unchanged.
--   * Only employee code 10935 (designated HR Manager) receives the new
--     admin.probation-reviews.view-all key — no other profile is modified.
--
-- Rollback: supabase/rollbacks/20261212120000_probation_view_all_access_audit_down.sql
-- =============================================================================

do $$
begin
  if to_regclass('indus_one.probation_reviews') is null then
    raise exception 'indus_one.probation_reviews is required. Apply Indus One probation migrations first.';
  end if;
  if to_regprocedure('indus_one.probation_caller_code()') is null then
    raise exception 'indus_one.probation_caller_code() is required.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. HR remarks (parity with L1 / L2 remarks)
-- ---------------------------------------------------------------------------
alter table indus_one.probation_reviews
  add column if not exists hr_remarks text;

comment on column indus_one.probation_reviews.hr_remarks is
  'Remarks filled by HR (View All / designated HR signer) during review or approval.';

-- ---------------------------------------------------------------------------
-- 2. Permission helper — User Management key admin.probation-reviews.view-all
-- ---------------------------------------------------------------------------
create or replace function public.current_user_has_probation_view_all()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (
    select 1
    from public.profiles p,
      jsonb_array_elements_text(
        case when jsonb_typeof(p.allowed_sub_modules) = 'array' then p.allowed_sub_modules else '[]'::jsonb end
      ) s(v)
    where p.id = auth.uid()
      and coalesce(p.is_active, true)
      and lower(btrim(s.v)) = 'admin.probation-reviews.view-all'
  );
$$;

comment on function public.current_user_has_probation_view_all() is
  'True when the signed-in user has admin.probation-reviews.view-all in User Management.';

grant execute on function public.current_user_has_probation_view_all() to authenticated;

create or replace function indus_one.probation_caller_has_view_all()
returns boolean
language sql
stable
security definer
set search_path = indus_one, public, pg_temp
set row_security = off
as $$
  select public.current_user_has_probation_view_all();
$$;

grant execute on function indus_one.probation_caller_has_view_all() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Grant View All only to HR Manager (employee code 10935). No other profiles.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  v_key text := 'admin.probation-reviews.view-all';
  v_subs jsonb;
  v_n integer := 0;
begin
  for r in
    select p.id, p.allowed_sub_modules, p.employee_code
    from public.profiles p
    where nullif(btrim(coalesce(p.employee_code, '')), '') is not null
      and (
        public.emp_codes_match(p.employee_code, '10935')
        or btrim(p.employee_code) = '10935'
        or regexp_replace(btrim(p.employee_code), '^0+', '') = '10935'
      )
  loop
    v_subs := case
      when jsonb_typeof(coalesce(r.allowed_sub_modules, '[]'::jsonb)) = 'array'
        then r.allowed_sub_modules
      else '[]'::jsonb
    end;

    if exists (
      select 1
      from jsonb_array_elements_text(v_subs) s(v)
      where lower(btrim(s.v)) = v_key
    ) then
      continue;
    end if;

    update public.profiles
    set allowed_sub_modules = v_subs || jsonb_build_array(v_key)
    where id = r.id;
    v_n := v_n + 1;
  end loop;

  raise notice 'probation view-all: granted to % profile(s) with employee code 10935', v_n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Row JSON — include hr_remarks
-- ---------------------------------------------------------------------------
create or replace function indus_one.probation_row_json(r indus_one.probation_reviews)
returns jsonb
language sql
stable
security definer
set search_path = indus_one, public
set row_security = off
as $$
  select jsonb_build_object(
    'id', r.id,
    'employee_master_id', r.employee_master_id,
    'employee_code', r.employee_code,
    'employee_name', r.employee_name,
    'department', r.department,
    'designation', r.designation,
    'date_of_joining', r.date_of_joining,
    'probation_completion_date', r.probation_completion_date,
    'trigger_date', r.trigger_date,
    'deadline_date', r.deadline_date,
    'is_work_level_2', r.is_work_level_2,
    'status', r.status,
    'display_status', indus_one.probation_display_status(r),
    'l1_code', r.l1_code,
    'l1_name', r.l1_name,
    'l2_code', r.l2_code,
    'l2_name', r.l2_name,
    'hr_code', r.hr_code,
    'hr_name', indus_one.probation_employee_name(
      coalesce(nullif(btrim(r.hr_signer_code), ''), r.hr_code)
    ),
    'md_code', r.md_code,
    'scores', r.scores,
    'recommendation', r.recommendation,
    'draft_scores', r.draft_scores,
    'draft_recommendation', r.draft_recommendation,
    'l1_remarks', r.l1_remarks,
    'l2_remarks', r.l2_remarks,
    'hr_remarks', r.hr_remarks,
    'document_version', r.document_version,
    'l1_submitted_at', r.l1_submitted_at,
    'l1_signer_code', r.l1_signer_code,
    'l2_signed_at', r.l2_signed_at,
    'l2_signer_code', r.l2_signer_code,
    'hr_signed_at', r.hr_signed_at,
    'hr_signer_code', r.hr_signer_code,
    'md_signed_at', r.md_signed_at,
    'md_signer_code', r.md_signer_code,
    'correction_comments', r.correction_comments,
    'correction_by_code', r.correction_by_code,
    'correction_at', r.correction_at,
    'finalized_at', r.finalized_at,
    'pdf_object_key', r.pdf_object_key,
    'created_at', r.created_at,
    'updated_at', r.updated_at,
    'is_overdue', (
      r.status in ('awaiting_l1', 'in_progress_l1', 'awaiting_l2', 'awaiting_hr', 'awaiting_md', 'correction_required')
      and r.deadline_date < current_date
    )
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. Detail visibility — View All sees every review
-- ---------------------------------------------------------------------------
create or replace function indus_one.probation_caller_can_view(r indus_one.probation_reviews)
returns boolean
language plpgsql
stable
security definer
set search_path = indus_one, public
set row_security = off
as $$
declare
  v_code text := indus_one.probation_caller_code();
begin
  if auth.uid() is null then
    return false;
  end if;

  -- Explicit View All (User Management) — all reviews
  if indus_one.probation_caller_has_view_all() then
    return true;
  end if;

  if v_code is null then
    return false;
  end if;

  if public.emp_codes_match(r.employee_code, v_code) then
    return true;
  end if;

  if public.emp_codes_match(r.l1_code, v_code) then
    return true;
  end if;

  if r.l2_code is not null and public.emp_codes_match(r.l2_code, v_code) then
    return true;
  end if;

  if public.emp_codes_match(r.hr_code, v_code)
     and (
       r.status = 'awaiting_hr'
       or r.hr_signed_at is not null
       or r.status in ('awaiting_md', 'finalized')
     ) then
    return true;
  end if;

  if public.emp_codes_match(r.md_code, v_code)
     and (
       r.status = 'awaiting_md'
       or r.md_signed_at is not null
       or r.status = 'finalized'
     ) then
    return true;
  end if;

  if public.current_user_can_access_module('admin') then
    return true;
  end if;

  return false;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. List — View All returns every review; others unchanged
-- ---------------------------------------------------------------------------
create or replace function indus_one.list_my_probation_reviews(p_include_finalized boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = indus_one, public
set row_security = off
as $$
declare
  v_code text := indus_one.probation_caller_code();
  v_view_all boolean := indus_one.probation_caller_has_view_all();
  v_rows jsonb;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;

  if v_view_all then
    select coalesce(jsonb_agg(indus_one.probation_row_json(r) order by r.updated_at desc), '[]'::jsonb)
    into v_rows
    from indus_one.probation_reviews r
    where (p_include_finalized or r.status not in ('finalized', 'cancelled'));
    return coalesce(v_rows, '[]'::jsonb);
  end if;

  if v_code is null then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(indus_one.probation_row_json(r) order by r.updated_at desc), '[]'::jsonb)
  into v_rows
  from indus_one.probation_reviews r
  where (p_include_finalized or r.status not in ('finalized', 'cancelled'))
    and (
      (
        public.emp_codes_match(r.l1_code, v_code)
        or (r.l2_code is not null and public.emp_codes_match(r.l2_code, v_code))
      )
      and (
        indus_one.probation_review_employee_on_probation(r.employee_code)
        or r.l1_submitted_at is not null
        or r.status in (
          'awaiting_l2',
          'awaiting_hr',
          'awaiting_md',
          'finalized',
          'cancelled'
        )
      )
      or (
        public.emp_codes_match(r.hr_code, v_code)
        and (
          r.status = 'awaiting_hr'
          or r.hr_signed_at is not null
          or r.status in ('awaiting_md', 'finalized')
        )
      )
    );

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

grant execute on function indus_one.list_my_probation_reviews(boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. HR / View All may act at awaiting_hr; HR approve stores hr_remarks
-- ---------------------------------------------------------------------------
create or replace function indus_one.act_probation_review(
  p_id uuid,
  p_stage text,
  p_action text,
  p_comments text default null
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
  v_stage text := lower(btrim(coalesce(p_stage, '')));
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_from text;
  v_next text;
  v_sig_at timestamptz;
  v_comments text := nullif(btrim(p_comments), '');
  v_view_all boolean := indus_one.probation_caller_has_view_all();
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if v_stage not in ('l2', 'hr') then
    raise exception 'Invalid stage';
  end if;
  if v_action not in ('approve', 'return') then
    raise exception 'Invalid action';
  end if;

  select * into r from indus_one.probation_reviews where id = p_id for update;
  if not found then raise exception 'Probation review not found'; end if;
  v_from := r.status;

  if v_stage = 'l2' then
    if r.status <> 'awaiting_l2' then raise exception 'Review is not awaiting L2'; end if;
    if r.l2_code is null or not public.emp_codes_match(r.l2_code, v_code) then
      raise exception 'Not authorized for this approval stage';
    end if;
  else
    if r.status <> 'awaiting_hr' then raise exception 'Review is not awaiting HR'; end if;
    if not (
      public.emp_codes_match(r.hr_code, v_code)
      or v_view_all
    ) then
      raise exception 'Not authorized for this approval stage';
    end if;
  end if;

  if v_action = 'return' then
    if v_comments is null then
      raise exception 'Correction comments are required';
    end if;
    update indus_one.probation_reviews
    set
      status = 'correction_required',
      correction_comments = v_comments,
      correction_by_code = v_code,
      correction_at = now(),
      updated_at = now()
    where id = p_id
    returning * into r;

    perform indus_one.probation_review_history_log(
      p_id, v_stage || '_returned', v_code, v_from, 'correction_required', r.document_version,
      jsonb_build_object('comments', v_comments)
    );
    perform indus_one.probation_notify_assignee(p_id, 'correction_required', r.l1_code, r.employee_name);
    return indus_one.probation_row_json(r);
  end if;

  if not indus_one.probation_has_signature(v_code) then
    raise exception 'Save your signature under Profile → My signature before approving';
  end if;
  v_sig_at := indus_one.probation_signature_updated_at(v_code);

  if v_stage = 'l2' then
    v_next := 'awaiting_hr';
    update indus_one.probation_reviews
    set status = v_next,
        l2_signed_at = now(),
        l2_signer_code = v_code,
        l2_signature_updated_at = v_sig_at,
        l2_remarks = coalesce(v_comments, l2_remarks),
        updated_at = now()
    where id = p_id returning * into r;
    perform indus_one.probation_notify_assignee(p_id, 'awaiting_hr', r.hr_code, r.employee_name);
  else
    v_next := 'finalized';
    update indus_one.probation_reviews
    set status = v_next,
        hr_signed_at = now(),
        hr_signer_code = v_code,
        hr_signature_updated_at = v_sig_at,
        hr_remarks = coalesce(v_comments, hr_remarks),
        finalized_at = now(),
        updated_at = now()
    where id = p_id returning * into r;
  end if;

  perform indus_one.probation_review_history_log(
    p_id, v_stage || '_approved', v_code, v_from, v_next, r.document_version,
    jsonb_build_object(
      'signature_updated_at', v_sig_at,
      'remarks', v_comments
    )
  );

  return indus_one.probation_row_json(r);
end;
$$;

grant execute on function indus_one.act_probation_review(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Persist edits + audit (View All / HR code; L1 still uses draft RPC)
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

  -- L1-only draft stage without View All / HR: keep using save_probation_review_draft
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

  perform indus_one.probation_review_history_log(
    p_id, 'fields_edited', v_code, v_from, r.status, r.document_version,
    jsonb_build_object(
      'changes', coalesce(p_changes, '[]'::jsonb),
      'hr_remarks', r.hr_remarks,
      'l1_remarks', r.l1_remarks,
      'l2_remarks', r.l2_remarks
    )
  );

  return indus_one.probation_row_json(r);
end;
$$;

comment on function indus_one.save_probation_review_edit is
  'Persist probation form edits (View All / HR / participants). Writes probation_review_history.';

grant execute on function indus_one.save_probation_review_edit(
  uuid, jsonb, text, text, text, text, text, text, text, text, date, date, date, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. History for View All (audit trail modal) — newest first
-- ---------------------------------------------------------------------------
create or replace function indus_one.list_probation_review_history(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = indus_one, public
set row_security = off
as $$
declare
  r indus_one.probation_reviews%rowtype;
  v_hist jsonb;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if not indus_one.probation_caller_has_view_all() then
    raise exception 'View All Probation Reviews access is required.' using errcode = '42501';
  end if;

  select * into r from indus_one.probation_reviews where id = p_id;
  if not found then
    raise exception 'Probation review not found';
  end if;

  select coalesce(jsonb_agg(to_jsonb(h) order by h.created_at desc, h.id desc), '[]'::jsonb)
  into v_hist
  from indus_one.probation_review_history h
  where h.review_id = p_id;

  return coalesce(v_hist, '[]'::jsonb);
end;
$$;

grant execute on function indus_one.list_probation_review_history(uuid) to authenticated;

notify pgrst, 'reload schema';
