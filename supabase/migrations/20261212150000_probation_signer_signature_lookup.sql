-- =============================================================================
-- Ensure authorized probation viewers can resolve any participant's persisted
-- signature (Indus One employee_signatures) by employee code, including padded
-- variants. Used by edge function get-probation-review-signature.
--
-- Rollback: supabase/rollbacks/20261212150000_probation_signer_signature_lookup_down.sql
-- =============================================================================

do $$
begin
  if to_regclass('indus_one.employee_signatures') is null then
    raise exception 'indus_one.employee_signatures is required.';
  end if;
  if to_regclass('indus_one.probation_reviews') is null then
    raise exception 'indus_one.probation_reviews is required.';
  end if;
end;
$$;

create or replace function indus_one.lookup_employee_signature(p_employee_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = indus_one, public
set row_security = off
as $$
declare
  v_code text := nullif(btrim(p_employee_code), '');
  v_row indus_one.employee_signatures%rowtype;
begin
  if v_code is null then
    return null;
  end if;

  select * into v_row
  from indus_one.employee_signatures s
  where public.emp_codes_match(s.employee_code, v_code)
  order by s.updated_at desc nulls last
  limit 1;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'employee_code', v_row.employee_code,
    'object_key', v_row.object_key,
    'content_type', v_row.content_type,
    'size_bytes', v_row.size_bytes,
    'file_name', v_row.file_name,
    'updated_at', v_row.updated_at
  );
end;
$$;

comment on function indus_one.lookup_employee_signature(text) is
  'Resolve an employee signature row by emp code (padded/unpadded). Used by get-probation-review-signature.';

-- Harden fetch auth: null-safe role/signer matches; any viewer of the review may
-- fetch signatures of that review's L1/L2/HR/MD participants (not arbitrary employees).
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

grant execute on function indus_one.lookup_employee_signature(text) to authenticated, service_role;
grant execute on function indus_one.probation_can_fetch_signature(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';
