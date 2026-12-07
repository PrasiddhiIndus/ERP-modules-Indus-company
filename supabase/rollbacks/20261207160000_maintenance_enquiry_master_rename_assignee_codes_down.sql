-- Rollback for 20261207160000_maintenance_enquiry_master_rename_assignee_codes.sql
--
-- Restores User Management / RLS keys to maintenance.enquiry-register*.
-- Does NOT reverse employee_code remaps in dropdown options or enquiry_register.data
-- (name→code is lossy once names collide; restore from backup if required).

do $$
declare
  r record;
  next_subs jsonb;
  v text;
  seen text[];
begin
  for r in
    select id, allowed_sub_modules
    from public.profiles
    where jsonb_typeof(allowed_sub_modules) = 'array'
      and (
        allowed_sub_modules ? 'maintenance.enquiry-master.view'
        or allowed_sub_modules ? 'maintenance.enquiry-master.edit'
      )
  loop
    next_subs := '[]'::jsonb;
    seen := array[]::text[];
    for v in
      select jsonb_array_elements_text(r.allowed_sub_modules)
    loop
      v := case v
        when 'maintenance.enquiry-master.view' then 'maintenance.enquiry-register.view'
        when 'maintenance.enquiry-master.edit' then 'maintenance.enquiry-register.edit'
        else v
      end;
      if not (v = any (seen)) then
        seen := array_append(seen, v);
        next_subs := next_subs || jsonb_build_array(v);
      end if;
    end loop;
    update public.profiles
    set allowed_sub_modules = next_subs
    where id = r.id
      and allowed_sub_modules is distinct from next_subs;
  end loop;
end $$;

create or replace function maintenance.enquiry_register_view_only()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and public.normalize_erp_role(p.role) not in ('super_admin', 'super_admin_pro')
        and jsonb_typeof(p.allowed_sub_modules) = 'array'
        and p.allowed_sub_modules ? 'maintenance.enquiry-register.view'
        and not (p.allowed_sub_modules ? 'maintenance.enquiry-register.edit')
    )
$$;

comment on function maintenance.enquiry_register_view_only() is
  'True when the caller has View-only Maintenance Enquiry Register access. Mirrors isMaintenanceEnquiryViewOnly in src/config/roles.js.';

notify pgrst, 'reload schema';
