-- Maintenance — Enquiry Register  (schema: maintenance)
--
-- A Projects-style enquiry register (configurable fields + dropdowns, serial numbers, change
-- history, deletion requests, per-user drafts) for the Maintenance module. Everything lives in the
-- dedicated `maintenance` schema: no Projects enquiry table, function or policy is read, reused or
-- changed, and the legacy Maintenance Enquiry Master (maintenance.enquiries, migration
-- 20261207140000) is a separate table.
--
-- Objects
--   tables     maintenance.enquiry_register, enquiry_register_field_definitions,
--              enquiry_register_dropdown_kinds, enquiry_register_dropdown_options,
--              enquiry_register_change_history, enquiry_register_deletion_requests,
--              enquiry_register_drafts
--   RPCs       maintenance.request_enquiry_register_deletion(uuid, text)
--              maintenance.decide_enquiry_register_deletion(bigint, boolean, text)
--              maintenance.enquiry_assignee_names()
--   helpers    maintenance.enquiry_register_view_only(), maintenance.enquiry_register_can_write()
--              (+ maintenance.can_access / is_manager / current_user_display_name from 20261207115000)
--
-- Access
--   * Every table requires Maintenance module access (maintenance.can_access()).
--   * View only (allowed_sub_modules has maintenance.enquiry-register.view without .edit):
--     read only — no create / edit / delete / dropdown changes / deletion requests / drafts.
--   * Edit (or neither key): add enquiries; after the first save only Target Date,
--     Completed Date, Current Status and Remarks change (other filled values are kept by trigger).
--   * Delete: Manager / Admin / Super Admin directly; everyone else raises a deletion request
--     that a manager approves (enquiry deleted) or rejects.
--   No L1 edit / date approval chain (unlike Projects).
--
-- Requires: 20261207115000_maintenance_schema_foundation.sql
-- App: src/pages/maintenance/enquiryRegister/ (maintenanceEnquiryApi.js)
-- Rollback: supabase/rollbacks/20261207120000_maintenance_enquiry_register_down.sql
-- Idempotent: create … if not exists / create or replace / on conflict do nothing.

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('maintenance.can_access()') is null then
    raise exception 'Run 20261207115000_maintenance_schema_foundation.sql first (maintenance.can_access() is missing).';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Adopt an earlier draft (public.maintenance_enq_*) if it was applied
-- ---------------------------------------------------------------------------
-- An earlier draft of this migration created the register in public. Its tables are MOVED here
-- (ALTER TABLE … SET SCHEMA + RENAME): every row, identity sequence, index, constraint and
-- foreign key is kept. Nothing is copied, truncated or deleted.
-- Only the draft's policies, triggers and public.maintenance_enq_* functions are dropped: they are
-- recreated below as maintenance.* objects (they would otherwise point at the moved tables).
-- On a database without the draft this block does nothing. If a table exists in BOTH places the
-- migration stops and nothing is changed.
do $$
declare
  v_map text[] := array[
    'maintenance_enq_records',            'enquiry_register',
    'maintenance_enq_field_definitions',  'enquiry_register_field_definitions',
    'maintenance_enq_dropdown_kinds',     'enquiry_register_dropdown_kinds',
    'maintenance_enq_dropdown_options',   'enquiry_register_dropdown_options',
    'maintenance_enq_change_history',     'enquiry_register_change_history',
    'maintenance_enq_deletion_requests',  'enquiry_register_deletion_requests',
    'maintenance_enq_drafts',             'enquiry_register_drafts'
  ];
  v_old text;
  v_new text;
  i int;
  r record;
  v_moved int := 0;
begin
  for i in 1 .. array_length(v_map, 1) / 2 loop
    v_old := v_map[2 * i - 1];
    v_new := v_map[2 * i];
    continue when to_regclass('public.' || v_old) is null;
    if to_regclass('maintenance.' || v_new) is not null then
      raise exception 'Both public.% and maintenance.% exist. Nothing was changed; resolve this manually.', v_old, v_new;
    end if;

    for r in select policyname from pg_policies where schemaname = 'public' and tablename = v_old loop
      execute format('drop policy %I on public.%I', r.policyname, v_old);
    end loop;
    for r in
      select tgname from pg_trigger
      where tgrelid = format('public.%I', v_old)::regclass and not tgisinternal
    loop
      execute format('drop trigger %I on public.%I', r.tgname, v_old);
    end loop;

    execute format('alter table public.%I set schema maintenance', v_old);
    execute format('alter table maintenance.%I rename to %I', v_old, v_new);
    v_moved := v_moved + 1;
  end loop;

  if v_moved = 0 then
    return;
  end if;

  -- Same object names as a fresh install: maintenance_enq_records_* -> enquiry_register_*,
  -- maintenance_enq_* -> enquiry_register_* (constraints first; that also renames their indexes).
  for r in
    select conname, conrelid::regclass as tbl from pg_constraint
    where connamespace = 'maintenance'::regnamespace and conname like 'maintenance\_enq\_%'
  loop
    execute format('alter table %s rename constraint %I to %I', r.tbl, r.conname,
      regexp_replace(regexp_replace(r.conname, '^maintenance_enq_records', 'enquiry_register'), '^maintenance_enq_', 'enquiry_register_'));
  end loop;
  for r in
    select c.relname, c.relkind from pg_class c
    where c.relnamespace = 'maintenance'::regnamespace and c.relkind in ('i', 'S')
      and c.relname like 'maintenance\_enq\_%'
  loop
    execute format('alter %s maintenance.%I rename to %I',
      case r.relkind when 'i' then 'index' else 'sequence' end, r.relname,
      regexp_replace(regexp_replace(r.relname, '^maintenance_enq_records', 'enquiry_register'), '^maintenance_enq_', 'enquiry_register_'));
  end loop;

  -- The draft's helper / trigger / RPC functions (no data). Recreated in maintenance below.
  for r in
    select p.oid::regprocedure as fn from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'maintenance\_enq\_%'
  loop
    execute format('drop function %s', r.fn);
  end loop;

  raise notice 'Adopted % Enquiry Register table(s) from public.maintenance_enq_* (all rows kept).', v_moved;
end $$;

-- ---------------------------------------------------------------------------
-- Access helpers (Enquiry Register specific; module helpers are in the foundation migration)
-- ---------------------------------------------------------------------------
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

create or replace function maintenance.enquiry_register_can_write()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select maintenance.can_access() and not maintenance.enquiry_register_view_only()
$$;

revoke all on function maintenance.enquiry_register_view_only() from public, anon;
revoke all on function maintenance.enquiry_register_can_write() from public, anon;
grant execute on function maintenance.enquiry_register_view_only() to authenticated, service_role;
grant execute on function maintenance.enquiry_register_can_write() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Dropdown kinds & options, field definitions
-- ---------------------------------------------------------------------------
create table if not exists maintenance.enquiry_register_dropdown_kinds (
  id uuid primary key default gen_random_uuid(),
  kind_key text not null unique,
  label text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists maintenance.enquiry_register_dropdown_options (
  id uuid primary key default gen_random_uuid(),
  kind_id uuid not null references maintenance.enquiry_register_dropdown_kinds (id) on delete cascade,
  value text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint enquiry_register_dropdown_options_kind_value_unique unique (kind_id, value)
);

create index if not exists enquiry_register_dropdown_options_kind_idx
  on maintenance.enquiry_register_dropdown_options (kind_id, sort_order, value);

create table if not exists maintenance.enquiry_register_field_definitions (
  id uuid primary key default gen_random_uuid(),
  field_key text not null unique,
  label text not null,
  field_type text not null,
  section text,
  show_in_entry boolean not null default true,
  show_in_database boolean not null default true,
  read_only boolean not null default false,
  required boolean not null default false,
  sort_order integer not null default 0,
  entry_hint text,
  default_value text,
  dropdown_kind_id uuid references maintenance.enquiry_register_dropdown_kinds (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint enquiry_register_field_definitions_type_check check (
    field_type in ('text', 'textarea', 'date', 'number', 'dropdown')
  )
);

create index if not exists enquiry_register_field_definitions_sort_idx
  on maintenance.enquiry_register_field_definitions (sort_order, label);

-- ---------------------------------------------------------------------------
-- Enquiry records
-- ---------------------------------------------------------------------------
create table if not exists maintenance.enquiry_register (
  id uuid primary key default gen_random_uuid(),
  serial_number bigint generated by default as identity,
  data jsonb not null default '{}'::jsonb,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint enquiry_register_data_is_object check (jsonb_typeof(data) = 'object')
);

create index if not exists enquiry_register_serial_idx
  on maintenance.enquiry_register (serial_number desc);
create index if not exists enquiry_register_data_gin_idx
  on maintenance.enquiry_register using gin (data);

comment on table maintenance.enquiry_register is
  'Maintenance Enquiry Register records (values in data jsonb, keyed by maintenance.enquiry_register_field_definitions.field_key). Separate from projects.enquiries and maintenance.enquiries (legacy Enquiry Master).';

-- Renumbering is not an edit: keep updated_at unchanged when only the serial moves.
drop trigger if exists enquiry_register_updated_at on maintenance.enquiry_register;
create trigger enquiry_register_updated_at
  before update on maintenance.enquiry_register
  for each row
  when (old.serial_number is not distinct from new.serial_number)
  execute function public.set_updated_at();

-- created_by is set by the database, never by the client; it never changes afterwards.
create or replace function maintenance.enquiry_register_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists enquiry_register_stamp on maintenance.enquiry_register;
create trigger enquiry_register_stamp
  before insert or update on maintenance.enquiry_register
  for each row execute function maintenance.enquiry_register_stamp();

-- After the first save only these keys may change; any other value that was filled is kept.
-- (Same effect as the Projects receipt-date / assigned-on locks, applied to every saved field.)
create or replace function maintenance.enquiry_register_keep_saved_values()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_key text;
begin
  if old.data is not distinct from new.data then
    return new;
  end if;
  for v_key in select jsonb_object_keys(coalesce(old.data, '{}'::jsonb)) loop
    if v_key in ('target_date', 'completed_on', 'current_status', 'remarks') then
      continue;
    end if;
    if coalesce(btrim(old.data->>v_key), '') <> ''
       and (new.data->v_key) is distinct from (old.data->v_key) then
      new.data := jsonb_set(coalesce(new.data, '{}'::jsonb), array[v_key], old.data->v_key, true);
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists enquiry_register_keep_saved_values on maintenance.enquiry_register;
create trigger enquiry_register_keep_saved_values
  before update on maintenance.enquiry_register
  for each row execute function maintenance.enquiry_register_keep_saved_values();

-- Serial numbers form one continuous series 1..N; deleting an enquiry closes the gap.
create or replace function maintenance.enquiry_register_renumber_serials()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_max bigint;
begin
  perform pg_advisory_xact_lock(hashtext('maintenance.enquiry_register.serial_number'));

  with ordered as (
    select id, row_number() over (order by serial_number nulls last, created_at, id) as rn
    from maintenance.enquiry_register
  )
  update maintenance.enquiry_register r
     set serial_number = o.rn
    from ordered o
   where o.id = r.id
     and r.serial_number is distinct from o.rn;

  select coalesce(max(serial_number), 0) into v_max from maintenance.enquiry_register;
  if v_max = 0 then
    perform setval(pg_get_serial_sequence('maintenance.enquiry_register', 'serial_number'), 1, false);
  else
    perform setval(pg_get_serial_sequence('maintenance.enquiry_register', 'serial_number'), v_max, true);
  end if;
end;
$$;

revoke all on function maintenance.enquiry_register_renumber_serials() from public, anon;

create or replace function maintenance.enquiry_register_after_delete_renumber()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform maintenance.enquiry_register_renumber_serials();
  return null;
end;
$$;

revoke all on function maintenance.enquiry_register_after_delete_renumber() from public, anon;

drop trigger if exists enquiry_register_renumber_after_delete on maintenance.enquiry_register;
create trigger enquiry_register_renumber_after_delete
  after delete on maintenance.enquiry_register
  for each statement
  execute function maintenance.enquiry_register_after_delete_renumber();

-- ---------------------------------------------------------------------------
-- Field change history (written by trigger whenever record data changes)
-- ---------------------------------------------------------------------------
create table if not exists maintenance.enquiry_register_change_history (
  id bigint generated always as identity primary key,
  enquiry_id uuid not null references maintenance.enquiry_register (id) on delete cascade,
  field_key text not null,
  field_label text,
  old_value text,
  new_value text,
  changed_by uuid,
  changed_by_name text,
  changed_at timestamptz not null default now(),
  source text not null default 'direct',
  constraint enquiry_register_change_history_source_check check (source in ('direct'))
);

create index if not exists enquiry_register_change_history_enquiry_idx
  on maintenance.enquiry_register_change_history (enquiry_id, changed_at desc);

create or replace function maintenance.enquiry_register_log_changes()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  v_key text;
  v_old text;
  v_new text;
  v_label text;
  v_name text;
begin
  if old.data is not distinct from new.data then
    return new;
  end if;
  v_name := maintenance.current_user_display_name();

  for v_key in
    select distinct k
    from (
      select jsonb_object_keys(coalesce(old.data, '{}'::jsonb)) as k
      union
      select jsonb_object_keys(coalesce(new.data, '{}'::jsonb)) as k
    ) keys
  loop
    v_old := nullif(btrim(coalesce(old.data->>v_key, '')), '');
    v_new := nullif(btrim(coalesce(new.data->>v_key, '')), '');
    if v_old is not distinct from v_new then
      continue;
    end if;
    select label into v_label from maintenance.enquiry_register_field_definitions where field_key = v_key;
    insert into maintenance.enquiry_register_change_history (
      enquiry_id, field_key, field_label, old_value, new_value, changed_by, changed_by_name
    ) values (
      new.id, v_key, coalesce(v_label, v_key), v_old, v_new, auth.uid(), v_name
    );
  end loop;
  return new;
end;
$$;

revoke all on function maintenance.enquiry_register_log_changes() from public, anon;

drop trigger if exists enquiry_register_log_changes on maintenance.enquiry_register;
create trigger enquiry_register_log_changes
  after update on maintenance.enquiry_register
  for each row execute function maintenance.enquiry_register_log_changes();

-- ---------------------------------------------------------------------------
-- Deletion requests (non-managers ask; a manager approves or rejects)
-- ---------------------------------------------------------------------------
create table if not exists maintenance.enquiry_register_deletion_requests (
  id bigint generated always as identity primary key,
  enquiry_id uuid references maintenance.enquiry_register (id) on delete set null,
  enquiry_serial bigint,
  enquiry_client text,
  reason text,
  status text not null default 'pending',
  requested_by uuid not null,
  requested_by_name text,
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_by_name text,
  decided_at timestamptz,
  decision_note text,
  constraint enquiry_register_deletion_requests_status_check check (status in ('pending', 'approved', 'rejected'))
);

create unique index if not exists enquiry_register_deletion_requests_one_pending
  on maintenance.enquiry_register_deletion_requests (enquiry_id) where status = 'pending';
create index if not exists enquiry_register_deletion_requests_status_idx
  on maintenance.enquiry_register_deletion_requests (status, requested_at desc);

create or replace function maintenance.request_enquiry_register_deletion(p_enquiry_id uuid, p_reason text default null)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  v_enquiry maintenance.enquiry_register%rowtype;
  v_id bigint;
begin
  if not maintenance.can_access() then
    raise exception 'You do not have access to the Maintenance module.' using errcode = '42501';
  end if;
  if maintenance.enquiry_register_view_only() then
    raise exception 'You have view-only access to the Enquiry Register. Ask your administrator for Edit access.'
      using errcode = '42501';
  end if;

  select * into v_enquiry from maintenance.enquiry_register where id = p_enquiry_id;
  if not found then
    raise exception 'This enquiry no longer exists.';
  end if;

  select id into v_id from maintenance.enquiry_register_deletion_requests
   where enquiry_id = p_enquiry_id and status = 'pending';
  if found then
    return v_id;
  end if;

  insert into maintenance.enquiry_register_deletion_requests
    (enquiry_id, enquiry_serial, enquiry_client, reason, requested_by, requested_by_name)
  values (
    p_enquiry_id,
    v_enquiry.serial_number,
    nullif(btrim(v_enquiry.data->>'client_name'), ''),
    nullif(btrim(p_reason), ''),
    auth.uid(),
    maintenance.current_user_display_name()
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function maintenance.request_enquiry_register_deletion(uuid, text) from public, anon;
grant execute on function maintenance.request_enquiry_register_deletion(uuid, text) to authenticated, service_role;

create or replace function maintenance.decide_enquiry_register_deletion(p_request_id bigint, p_approve boolean, p_note text default null)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  v_req maintenance.enquiry_register_deletion_requests%rowtype;
begin
  if not maintenance.is_manager() then
    raise exception 'Only a manager can approve or reject enquiry deletions.' using errcode = '42501';
  end if;

  select * into v_req from maintenance.enquiry_register_deletion_requests where id = p_request_id for update;
  if not found then
    raise exception 'This deletion request no longer exists.';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This deletion request was already %.', v_req.status;
  end if;

  update maintenance.enquiry_register_deletion_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(),
         decided_by_name = maintenance.current_user_display_name(),
         decided_at = now(),
         decision_note = nullif(btrim(p_note), '')
   where id = p_request_id;

  if p_approve and v_req.enquiry_id is not null then
    delete from maintenance.enquiry_register where id = v_req.enquiry_id;
  end if;

  return case when p_approve then 'approved' else 'rejected' end;
end;
$$;

revoke all on function maintenance.decide_enquiry_register_deletion(bigint, boolean, text) from public, anon;
grant execute on function maintenance.decide_enquiry_register_deletion(bigint, boolean, text) to authenticated, service_role;

-- A manager deleting an enquiry directly also settles any pending request for it.
create or replace function maintenance.enquiry_register_settle_deletion_requests()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  update maintenance.enquiry_register_deletion_requests
     set status = 'approved',
         decided_by = auth.uid(),
         decided_by_name = maintenance.current_user_display_name(),
         decided_at = now()
   where enquiry_id = old.id and status = 'pending';
  return old;
end;
$$;

revoke all on function maintenance.enquiry_register_settle_deletion_requests() from public, anon;

drop trigger if exists enquiry_register_settle_deletion_requests on maintenance.enquiry_register;
create trigger enquiry_register_settle_deletion_requests
  before delete on maintenance.enquiry_register
  for each row execute function maintenance.enquiry_register_settle_deletion_requests();

-- ---------------------------------------------------------------------------
-- Add Enquiry drafts (one per user)
-- ---------------------------------------------------------------------------
create table if not exists maintenance.enquiry_register_drafts (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  form       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint enquiry_register_drafts_form_is_object check (jsonb_typeof(form) = 'object'),
  constraint enquiry_register_drafts_form_size check (pg_column_size(form) <= 65536)
);

create or replace function maintenance.enquiry_register_drafts_touch()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists enquiry_register_drafts_touch on maintenance.enquiry_register_drafts;
create trigger enquiry_register_drafts_touch
  before insert or update on maintenance.enquiry_register_drafts
  for each row execute function maintenance.enquiry_register_drafts_touch();

-- ---------------------------------------------------------------------------
-- Employee Master: Assigned To Person candidates (active Maintenance-department employees)
-- ---------------------------------------------------------------------------
create or replace function maintenance.enquiry_assignee_names()
returns table (full_name text, employee_code text)
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select distinct on (lower(btrim(em.full_name)))
    btrim(em.full_name)::text,
    nullif(btrim(em.employee_code::text), '')::text
  from public.admin_ifsp_employee_master em
  where maintenance.can_access()
    and lower(btrim(coalesce(em.department, ''))) ~ 'maint'
    and lower(btrim(coalesce(em.status, 'active'))) = 'active'
    and coalesce(btrim(em.full_name), '') <> ''
  order by lower(btrim(em.full_name)), em.employee_code
$$;

comment on function maintenance.enquiry_assignee_names() is
  'Active Maintenance-department employees (name, code) for the Maintenance Enquiry Register Assigned To Person list.';

revoke all on function maintenance.enquiry_assignee_names() from public, anon;
grant execute on function maintenance.enquiry_assignee_names() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table maintenance.enquiry_register_dropdown_kinds enable row level security;
alter table maintenance.enquiry_register_dropdown_options enable row level security;
alter table maintenance.enquiry_register_field_definitions enable row level security;
alter table maintenance.enquiry_register enable row level security;
alter table maintenance.enquiry_register_change_history enable row level security;
alter table maintenance.enquiry_register_deletion_requests enable row level security;
alter table maintenance.enquiry_register_drafts enable row level security;

-- Configuration tables: read with Maintenance access; change with Edit access.
do $$
declare
  t text;
begin
  foreach t in array array[
    'enquiry_register_dropdown_kinds',
    'enquiry_register_dropdown_options',
    'enquiry_register_field_definitions'
  ] loop
    execute format('drop policy if exists %I on maintenance.%I', t || '_select', t);
    execute format('drop policy if exists %I on maintenance.%I', t || '_insert', t);
    execute format('drop policy if exists %I on maintenance.%I', t || '_update', t);
    execute format('drop policy if exists %I on maintenance.%I', t || '_delete', t);
    execute format(
      'create policy %I on maintenance.%I for select to authenticated using ((select maintenance.can_access()))',
      t || '_select', t);
    execute format(
      'create policy %I on maintenance.%I for insert to authenticated with check ((select maintenance.enquiry_register_can_write()))',
      t || '_insert', t);
    execute format(
      'create policy %I on maintenance.%I for update to authenticated using ((select maintenance.enquiry_register_can_write())) with check ((select maintenance.enquiry_register_can_write()))',
      t || '_update', t);
    execute format(
      'create policy %I on maintenance.%I for delete to authenticated using ((select maintenance.enquiry_register_can_write()))',
      t || '_delete', t);
  end loop;
end $$;

drop policy if exists enquiry_register_select on maintenance.enquiry_register;
drop policy if exists enquiry_register_insert on maintenance.enquiry_register;
drop policy if exists enquiry_register_update on maintenance.enquiry_register;
drop policy if exists enquiry_register_delete on maintenance.enquiry_register;
create policy enquiry_register_select on maintenance.enquiry_register
  for select to authenticated using ((select maintenance.can_access()));
create policy enquiry_register_insert on maintenance.enquiry_register
  for insert to authenticated with check ((select maintenance.enquiry_register_can_write()));
create policy enquiry_register_update on maintenance.enquiry_register
  for update to authenticated
  using ((select maintenance.enquiry_register_can_write()))
  with check ((select maintenance.enquiry_register_can_write()));
-- Direct delete: managers with Edit access. Approved requests are deleted by the decide function.
create policy enquiry_register_delete on maintenance.enquiry_register
  for delete to authenticated
  using ((select maintenance.is_manager()) and (select maintenance.enquiry_register_can_write()));

drop policy if exists enquiry_register_change_history_select on maintenance.enquiry_register_change_history;
create policy enquiry_register_change_history_select on maintenance.enquiry_register_change_history
  for select to authenticated using ((select maintenance.can_access()));

drop policy if exists enquiry_register_deletion_requests_select on maintenance.enquiry_register_deletion_requests;
create policy enquiry_register_deletion_requests_select on maintenance.enquiry_register_deletion_requests
  for select to authenticated
  using (
    (select maintenance.can_access())
    and (requested_by = auth.uid() or (select maintenance.is_manager()))
  );

drop policy if exists enquiry_register_drafts_own_select on maintenance.enquiry_register_drafts;
drop policy if exists enquiry_register_drafts_own_insert on maintenance.enquiry_register_drafts;
drop policy if exists enquiry_register_drafts_own_update on maintenance.enquiry_register_drafts;
drop policy if exists enquiry_register_drafts_own_delete on maintenance.enquiry_register_drafts;
create policy enquiry_register_drafts_own_select on maintenance.enquiry_register_drafts
  for select to authenticated using (user_id = auth.uid());
create policy enquiry_register_drafts_own_insert on maintenance.enquiry_register_drafts
  for insert to authenticated
  with check (user_id = auth.uid() and (select maintenance.enquiry_register_can_write()));
create policy enquiry_register_drafts_own_update on maintenance.enquiry_register_drafts
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and (select maintenance.enquiry_register_can_write()));
create policy enquiry_register_drafts_own_delete on maintenance.enquiry_register_drafts
  for delete to authenticated using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on table
  maintenance.enquiry_register_dropdown_kinds,
  maintenance.enquiry_register_dropdown_options,
  maintenance.enquiry_register_field_definitions,
  maintenance.enquiry_register,
  maintenance.enquiry_register_change_history,
  maintenance.enquiry_register_deletion_requests,
  maintenance.enquiry_register_drafts
  from anon;

grant select, insert, update, delete on table
  maintenance.enquiry_register_dropdown_kinds,
  maintenance.enquiry_register_dropdown_options,
  maintenance.enquiry_register_field_definitions,
  maintenance.enquiry_register,
  maintenance.enquiry_register_drafts
  to authenticated;

-- History and deletion requests are written only by triggers / SECURITY DEFINER functions.
revoke all on table maintenance.enquiry_register_change_history, maintenance.enquiry_register_deletion_requests from authenticated;
grant select on table maintenance.enquiry_register_change_history, maintenance.enquiry_register_deletion_requests to authenticated;

grant all on table
  maintenance.enquiry_register_dropdown_kinds,
  maintenance.enquiry_register_dropdown_options,
  maintenance.enquiry_register_field_definitions,
  maintenance.enquiry_register,
  maintenance.enquiry_register_change_history,
  maintenance.enquiry_register_deletion_requests,
  maintenance.enquiry_register_drafts
  to service_role;

-- ---------------------------------------------------------------------------
-- Seed: Maintenance dropdowns and fields (editable later from the Enquiry Dropdown tab)
-- ---------------------------------------------------------------------------
insert into maintenance.enquiry_register_dropdown_kinds (kind_key, label, sort_order) values
  ('enquiry_from', 'Enquiry From', 1),
  ('service_type', 'Service Type', 2),
  ('assigned_to_person', 'Assigned to Person', 3),
  ('current_status', 'Current Status', 4),
  ('priority', 'Priority', 5)
on conflict (kind_key) do nothing;

insert into maintenance.enquiry_register_dropdown_options (kind_id, value, sort_order)
select k.id, v.value, v.sort_order
from maintenance.enquiry_register_dropdown_kinds k
join (
  values
    ('enquiry_from', 'Direct E mail by client', 1),
    ('enquiry_from', 'Phone call', 2),
    ('enquiry_from', 'Website', 3),
    ('enquiry_from', 'Existing AMC client', 4),
    ('enquiry_from', 'Referral', 5),
    ('enquiry_from', 'Expo / Seminar', 6),
    ('enquiry_from', 'Marketing Department', 7),
    ('enquiry_from', 'Tender', 8),
    ('enquiry_from', 'Others', 9),
    ('service_type', 'AMC', 1),
    ('service_type', 'Comprehensive Maintenance', 2),
    ('service_type', 'Preventive Maintenance', 3),
    ('service_type', 'Breakdown / Repair', 4),
    ('service_type', 'Refilling / Servicing', 5),
    ('service_type', 'Hydro Testing', 6),
    ('service_type', 'Inspection / Audit', 7),
    ('service_type', 'Spares Supply', 8),
    ('service_type', 'Others', 9),
    ('current_status', 'Not Started', 1),
    ('current_status', 'Work in Progress', 2),
    ('current_status', 'Completed', 3),
    ('current_status', 'Regret', 4),
    ('current_status', 'Order Lost', 5),
    ('priority', 'High (>80%)', 1),
    ('priority', 'Medium (>50%)', 2),
    ('priority', 'Low (<50%)', 3)
) as v(kind_key, value, sort_order) on v.kind_key = k.kind_key
on conflict (kind_id, value) do nothing;

insert into maintenance.enquiry_register_field_definitions (
  field_key, label, field_type, section, show_in_entry, show_in_database,
  read_only, required, sort_order, entry_hint, default_value, dropdown_kind_id
)
select
  f.field_key, f.label, f.field_type, f.section, f.show_in_entry, f.show_in_database,
  f.read_only, f.required, f.sort_order, f.entry_hint, f.default_value, dk.id
from (
  values
    ('serial_number', 'Serial Number', 'number', null::text, false, true, true, false, 0, null::text, null::text, null::text),
    ('enquiry_receipt_date', 'Enquiry Receipt Date', 'date', 'main', true, true, false, true, 10, 'Locked once saved', null::text, null::text),
    ('enquiry_from', 'Enquiry From', 'dropdown', 'main', true, true, false, false, 20, 'Drop down', null::text, 'enquiry_from'),
    ('client_name', 'Client Name', 'text', 'main', true, true, false, true, 30, 'Fill manually', null::text, null::text),
    ('location', 'Site Location', 'text', 'main', true, true, false, false, 40, 'Fill manually', null::text, null::text),
    ('service_type', 'Service Type', 'dropdown', 'main', true, true, false, true, 45, 'Drop down', null::text, 'service_type'),
    ('equipment_details', 'Equipment / System', 'text', 'main', true, true, false, false, 47, 'e.g. Fire hydrant system, extinguishers', null::text, null::text),
    ('scope_of_work', 'Scope of Work', 'textarea', 'main', true, true, false, false, 50, 'Fill manually', null::text, null::text),
    ('estimated_value', 'Estimated Value (₹)', 'number', 'main', true, true, false, false, 55, 'Approximate order value', null::text, null::text),
    ('contact_person', 'Contact Person', 'text', 'contact', true, true, false, false, 60, 'Fill manually', null::text, null::text),
    ('phone_number', 'Phone Number', 'text', 'contact', true, true, false, false, 70, 'Fill manually', null::text, null::text),
    ('email_address', 'Email Address', 'text', 'contact', true, true, false, false, 80, 'Fill manually', null::text, null::text),
    ('target_date', 'Target Date', 'date', 'assignment', true, true, false, false, 90, null::text, null::text, null::text),
    ('assigned_to_person', 'Assigned To Person', 'dropdown', 'assignment', true, true, false, false, 100, 'Drop down', null::text, 'assigned_to_person'),
    ('assigned_on_date', 'Assigned on Date', 'date', 'assignment', true, true, false, false, 110, 'Locked once saved', null::text, null::text),
    ('priority', 'Priority', 'dropdown', 'assignment', true, true, false, false, 120, 'Drop down', null::text, 'priority'),
    ('completed_on', 'Completed Date', 'date', 'assignment', true, true, false, false, 125, 'Date the enquiry was completed', null::text, null::text),
    ('current_status', 'Current Status', 'dropdown', null::text, false, true, false, false, 130, null::text, 'Not Started', 'current_status'),
    ('remarks', 'Remarks', 'textarea', null::text, false, true, false, false, 140, null::text, null::text, null::text)
) as f(field_key, label, field_type, section, show_in_entry, show_in_database, read_only, required, sort_order, entry_hint, default_value, kind_key)
left join maintenance.enquiry_register_dropdown_kinds dk on dk.kind_key = f.kind_key
on conflict (field_key) do nothing;

notify pgrst, 'reload schema';
