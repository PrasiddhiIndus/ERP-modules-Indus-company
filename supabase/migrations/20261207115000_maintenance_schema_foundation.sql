-- Maintenance — schema foundation (run FIRST of the Maintenance migrations)
--
-- Creates the dedicated `maintenance` schema and the module-level helpers every Maintenance
-- table uses. Owns no data. Shared ERP objects stay where they are and are only referenced:
--   public.profiles, public.current_user_can_access_module(text), public.normalize_erp_role(text),
--   public.set_updated_at(), public.admin_ifsp_employee_master, public.marketing_products, auth.users.
--
-- Order (see supabase/manual/maintenance_schema_runbook.md):
--   20261207115000  this file
--   20261207120000  Enquiry Register            (maintenance.enquiry_register*)
--   20261207130000  maintenance.po_wo view      (live view over billing.po_wo, M&M rows)
--   20261207140000  core Maintenance tables     (clients, enquiries, quotations, …)
--   20261207150000  realtime + storage policies
--
-- Idempotent: every statement can run again safely.
-- Rollback: supabase/rollbacks/20261207115000_maintenance_schema_foundation_down.sql

create schema if not exists maintenance;

comment on schema maintenance is
  'Maintenance module database objects. Shared ERP data stays in public / billing and is referenced, never copied.';

-- Only signed-in users and the service role can reach the schema. anon never can.
revoke all on schema maintenance from public, anon;
grant usage on schema maintenance to authenticated, service_role;

-- Future objects created in the schema are never readable by anon by default.
alter default privileges in schema maintenance revoke all on tables from public, anon;
alter default privileges in schema maintenance revoke all on functions from public, anon;
alter default privileges in schema maintenance revoke all on sequences from public, anon;

-- ---------------------------------------------------------------------------
-- Access helpers (module level)
-- ---------------------------------------------------------------------------

-- Signed-in user with Maintenance module access (same rule as every other ERP module).
create or replace function maintenance.can_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null and public.current_user_can_access_module('maintenance')
$$;

comment on function maintenance.can_access() is
  'True when the caller is signed in and has Maintenance module access (public.current_user_can_access_module).';

-- Manager / Admin / Super Admin with Maintenance access.
create or replace function maintenance.is_manager()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and public.normalize_erp_role(p.role) in ('manager', 'admin', 'super_admin', 'super_admin_pro')
    )
    and public.current_user_can_access_module('maintenance')
$$;

-- Username, else e-mail, of the caller (for history / request rows).
create or replace function maintenance.current_user_display_name()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select coalesce(nullif(btrim(p.username), ''), p.email::text)
  from public.profiles p where p.id = auth.uid()
$$;

-- Audit columns are set by the database, never trusted from the client.
-- Works for any table: only the columns the table actually has are touched.
--   INSERT: created_by / updated_by / uploaded_by = caller (kept from the row when no JWT, e.g. service role)
--   UPDATE: created_by, created_at, uploaded_by, uploaded_at keep their values; updated_by = caller; updated_at = now()
create or replace function maintenance.stamp_audit_columns()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_row   jsonb := to_jsonb(new);
  v_old   jsonb;
  v_uid   text  := auth.uid()::text;
  v_patch jsonb := '{}'::jsonb;
begin
  if tg_op = 'INSERT' then
    if v_row ? 'created_by' then
      v_patch := v_patch || jsonb_build_object('created_by', coalesce(v_uid, v_row->>'created_by'));
    end if;
    if v_row ? 'updated_by' then
      v_patch := v_patch || jsonb_build_object('updated_by', coalesce(v_uid, v_row->>'updated_by', v_row->>'created_by'));
    end if;
    if v_row ? 'uploaded_by' then
      v_patch := v_patch || jsonb_build_object('uploaded_by', coalesce(v_uid, v_row->>'uploaded_by'));
    end if;
    if v_row ? 'created_at' and v_row->>'created_at' is null then
      v_patch := v_patch || jsonb_build_object('created_at', now());
    end if;
    if v_row ? 'updated_at' then
      v_patch := v_patch || jsonb_build_object('updated_at', now());
    end if;
  else
    v_old := to_jsonb(old);
    if v_row ? 'created_by' then v_patch := v_patch || jsonb_build_object('created_by', v_old->'created_by'); end if;
    if v_row ? 'created_at' then v_patch := v_patch || jsonb_build_object('created_at', v_old->'created_at'); end if;
    if v_row ? 'uploaded_by' then v_patch := v_patch || jsonb_build_object('uploaded_by', v_old->'uploaded_by'); end if;
    if v_row ? 'uploaded_at' then v_patch := v_patch || jsonb_build_object('uploaded_at', v_old->'uploaded_at'); end if;
    if v_row ? 'updated_by' then
      v_patch := v_patch || jsonb_build_object('updated_by', coalesce(v_uid, v_row->>'updated_by'));
    end if;
    if v_row ? 'updated_at' then
      v_patch := v_patch || jsonb_build_object('updated_at', now());
    end if;
  end if;
  new := jsonb_populate_record(new, v_patch);
  return new;
end;
$$;

comment on function maintenance.stamp_audit_columns() is
  'BEFORE INSERT/UPDATE trigger: sets created_by/updated_by/uploaded_by from auth.uid() and keeps creation stamps immutable.';

revoke all on function maintenance.can_access() from public, anon;
revoke all on function maintenance.is_manager() from public, anon;
revoke all on function maintenance.current_user_display_name() from public, anon;
revoke all on function maintenance.stamp_audit_columns() from public, anon;
grant execute on function maintenance.can_access() to authenticated, service_role;
grant execute on function maintenance.is_manager() to authenticated, service_role;
grant execute on function maintenance.current_user_display_name() to authenticated, service_role;

notify pgrst, 'reload schema';
