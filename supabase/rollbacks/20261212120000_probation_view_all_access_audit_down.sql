-- Rollback: 20261212120000_probation_view_all_access_audit.sql
-- Restores prior list / view / act behaviour. Removes View All key only from 10935
-- if it was added by the forward migration. Does not drop hr_remarks (data-preserving).

drop function if exists indus_one.list_probation_review_history(uuid);
drop function if exists indus_one.save_probation_review_edit(
  uuid, jsonb, text, text, text, text, text, text, text, text, date, date, date, jsonb
);
drop function if exists indus_one.probation_caller_has_view_all();
drop function if exists public.current_user_has_probation_view_all();

-- Remove the key only from HR Manager 10935 (the only profile the forward migration touched).
do $$
declare
  r record;
  v_key text := 'admin.probation-reviews.view-all';
  v_next jsonb;
begin
  for r in
    select p.id, p.allowed_sub_modules
    from public.profiles p
    where nullif(btrim(coalesce(p.employee_code, '')), '') is not null
      and (
        public.emp_codes_match(p.employee_code, '10935')
        or btrim(p.employee_code) = '10935'
        or regexp_replace(btrim(p.employee_code), '^0+', '') = '10935'
      )
  loop
    if jsonb_typeof(coalesce(r.allowed_sub_modules, '[]'::jsonb)) <> 'array' then
      continue;
    end if;
    select coalesce(jsonb_agg(to_jsonb(s.v)), '[]'::jsonb)
    into v_next
    from jsonb_array_elements_text(r.allowed_sub_modules) s(v)
    where lower(btrim(s.v)) <> v_key;

    update public.profiles
    set allowed_sub_modules = coalesce(v_next, '[]'::jsonb)
    where id = r.id;
  end loop;
end;
$$;

-- Restore prior act_probation_review (HR finalize, hr_code-only, no hr_remarks write)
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
  v_expected text;
  v_comments text := nullif(btrim(p_comments), '');
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if v_stage not in ('l2', 'hr') then raise exception 'Invalid stage'; end if;
  if v_action not in ('approve', 'return') then raise exception 'Invalid action'; end if;

  select * into r from indus_one.probation_reviews where id = p_id for update;
  if not found then raise exception 'Probation review not found'; end if;
  v_from := r.status;

  if v_stage = 'l2' then
    if r.status <> 'awaiting_l2' then raise exception 'Review is not awaiting L2'; end if;
    v_expected := r.l2_code;
  else
    if r.status <> 'awaiting_hr' then raise exception 'Review is not awaiting HR'; end if;
    v_expected := r.hr_code;
  end if;

  if v_expected is null or not public.emp_codes_match(v_expected, v_code) then
    raise exception 'Not authorized for this approval stage';
  end if;

  if v_action = 'return' then
    if v_comments is null then raise exception 'Correction comments are required'; end if;
    update indus_one.probation_reviews
    set status = 'correction_required',
        correction_comments = v_comments,
        correction_by_code = v_code,
        correction_at = now(),
        updated_at = now()
    where id = p_id returning * into r;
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
        finalized_at = now(),
        updated_at = now()
    where id = p_id returning * into r;
  end if;

  perform indus_one.probation_review_history_log(
    p_id, v_stage || '_approved', v_code, v_from, v_next, r.document_version,
    jsonb_build_object('signature_updated_at', v_sig_at)
  );
  return indus_one.probation_row_json(r);
end;
$$;

-- Restore list without View All branch (20261105100000)
create or replace function indus_one.list_my_probation_reviews(p_include_finalized boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = indus_one, public
set row_security = off
as $$
declare
  v_code text := indus_one.probation_caller_code();
  v_rows jsonb;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if v_code is null then return '[]'::jsonb; end if;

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
        or r.status in ('awaiting_l2', 'awaiting_hr', 'awaiting_md', 'finalized', 'cancelled')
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

-- Restore view helper without View All (20261023130000)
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
  if auth.uid() is null or v_code is null then return false; end if;
  if public.emp_codes_match(r.employee_code, v_code) then return true; end if;
  if public.emp_codes_match(r.l1_code, v_code) then return true; end if;
  if r.l2_code is not null and public.emp_codes_match(r.l2_code, v_code) then return true; end if;
  if public.emp_codes_match(r.hr_code, v_code)
     and (r.status = 'awaiting_hr' or r.hr_signed_at is not null or r.status in ('awaiting_md', 'finalized')) then
    return true;
  end if;
  if public.emp_codes_match(r.md_code, v_code)
     and (r.status = 'awaiting_md' or r.md_signed_at is not null or r.status = 'finalized') then
    return true;
  end if;
  if public.current_user_can_access_module('admin') then return true; end if;
  return false;
end;
$$;

grant execute on function indus_one.act_probation_review(uuid, text, text, text) to authenticated;
grant execute on function indus_one.list_my_probation_reviews(boolean) to authenticated;

notify pgrst, 'reload schema';
