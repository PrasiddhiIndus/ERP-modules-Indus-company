-- Maintenance — core tables in the `maintenance` schema (clean names, no maintenance_ prefix)
--
-- Replaces the legacy public.maintenance_* tables used by the Maintenance pages (Enquiry Master,
-- Quotation Tracker, Follow-up Planner, Client Master, Purchase Orders, Costing Sheets, Internal
-- Quotations, Expo & Seminar, Site Visits, GST Documents, Mail Templates, Dashboard, Reports).
--
--   public.maintenance_clients              -> maintenance.clients
--   public.maintenance_enquiries            -> maintenance.enquiries
--   public.maintenance_enquiry_documents    -> maintenance.enquiry_documents
--   public.maintenance_quotations           -> maintenance.quotations
--   public.maintenance_quotation_items      -> maintenance.quotation_items
--   public.maintenance_quotation_revisions  -> maintenance.quotation_revisions
--   public.maintenance_costing_sheets       -> maintenance.costing_sheets
--   public.maintenance_follow_ups           -> maintenance.follow_ups
--   public.maintenance_contracts            -> maintenance.contracts
--   public.maintenance_notifications        -> maintenance.notifications
--   public.maintenance_mail_templates       -> maintenance.mail_templates
--   public.maintenance_gst_documents        -> maintenance.gst_documents
--   public.maintenance_expo_seminars        -> maintenance.expo_seminars
--   public.maintenance_expo_visitors        -> maintenance.expo_visitors
--   public.maintenance_site_visits          -> maintenance.site_visits
--   public.maintenance_products             -> NOT created (no page uses it; the catalog is the
--                                              shared public.marketing_products, left unchanged)
--
-- Why "create" and not "move": no migration in this repository ever created the legacy tables
-- (src/lib/supabase.js lists them as not deployed), so their live structure cannot be verified.
-- The definitions below are derived from every read and write the Maintenance pages make.
-- ASSUMPTION (verify with supabase/manual/maintenance_schema_verification.sql, section A):
-- the legacy public.maintenance_* tables are absent or empty. The guard below enforces it:
--   * a legacy table that holds rows        -> the migration stops; nothing is created or changed
--   * a legacy table that exists but empty  -> left exactly as it is (never dropped or altered);
--                                              optional cleanup is a separate, manual decision
--
-- Security: RLS on every table — signed-in users with Maintenance module access
-- (maintenance.can_access()) may read and write, as the pages allow today. anon gets nothing.
-- Audit columns (created_by / updated_by / uploaded_by, created_at / updated_at) are stamped by
-- maintenance.stamp_audit_columns(), never trusted from the client.
--
-- Requires: 20261207115000_maintenance_schema_foundation.sql
-- Idempotent: create … if not exists, guarded constraints, drop-if-exists + create for
-- triggers and policies.  Rollback: supabase/rollbacks/20261207140000_maintenance_core_tables_down.sql

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  n bigint;
  v_with_rows text := '';
  v_empty text := '';
begin
  if to_regprocedure('maintenance.can_access()') is null
     or to_regprocedure('maintenance.stamp_audit_columns()') is null then
    raise exception 'Run 20261207115000_maintenance_schema_foundation.sql first.';
  end if;

  foreach t in array array[
    'maintenance_clients', 'maintenance_enquiries', 'maintenance_enquiry_documents',
    'maintenance_quotations', 'maintenance_quotation_items', 'maintenance_quotation_revisions',
    'maintenance_costing_sheets', 'maintenance_follow_ups', 'maintenance_contracts',
    'maintenance_notifications', 'maintenance_mail_templates', 'maintenance_gst_documents',
    'maintenance_expo_seminars', 'maintenance_expo_visitors', 'maintenance_site_visits',
    'maintenance_products'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('select count(*) from public.%I', t) into n;
      if n > 0 then
        v_with_rows := v_with_rows || format('public.%s (%s rows) ', t, n);
      else
        v_empty := v_empty || 'public.' || t || ' ';
      end if;
    end if;
  end loop;

  if v_with_rows <> '' then
    raise exception 'Stopped: legacy Maintenance tables contain data: %. Nothing was created or changed. These rows must be migrated deliberately; see supabase/manual/maintenance_schema_runbook.md.', v_with_rows;
  end if;
  if v_empty <> '' then
    raise notice 'Empty legacy tables left untouched (not used by the app after this release): %', v_empty;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Clients
-- ---------------------------------------------------------------------------
create table if not exists maintenance.clients (
  id                     uuid primary key default gen_random_uuid(),
  client_name            text not null,
  industry               text,
  street_address         text,
  city                   text,
  state                  text,
  country                text default 'India',
  zip_code               text,
  primary_contact_person text,
  contact_number         text,                 -- first number (kept for older readers)
  contact_email          text,                 -- first e-mail (kept for older readers)
  contact_numbers        text,                 -- JSON array text, written by ClientMaster
  contact_emails         text,                 -- JSON array text, written by ClientMaster
  created_by             uuid references auth.users (id) on delete set null,
  updated_by             uuid references auth.users (id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index if not exists clients_client_name_idx on maintenance.clients (client_name);
create index if not exists clients_created_at_idx on maintenance.clients (created_at desc);
comment on table maintenance.clients is 'Maintenance Client Master.';

-- ---------------------------------------------------------------------------
-- Enquiries (legacy Enquiry Master — separate from maintenance.enquiry_register)
-- ---------------------------------------------------------------------------
create table if not exists maintenance.enquiries (
  id                        uuid primary key default gen_random_uuid(),
  enquiry_number            text not null,
  enquiry_date              date default current_date,
  source                    text default 'Email',
  client_id                 uuid references maintenance.clients (id) on delete set null,
  contact_person            text,
  contact_number            text,
  contact_email             text,
  contact_emails            text,              -- JSON array text of secondary e-mails
  site_location             text,
  description               text,
  estimated_value           numeric(15, 2),
  expected_closing_date     date,
  status                    text not null default 'New',
  assigned_to               uuid references auth.users (id) on delete set null,
  assigned_to_name          text,
  assigned_to_ids           text[],
  assigned_to_custom_names  text[],
  is_converted_to_quotation boolean not null default false,
  converted_quotation_id    uuid,              -- FK added after maintenance.quotations
  created_by                uuid references auth.users (id) on delete set null,
  updated_by                uuid references auth.users (id) on delete set null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  constraint enquiries_enquiry_number_key unique (enquiry_number)
);
create index if not exists enquiries_client_id_idx on maintenance.enquiries (client_id);
create index if not exists enquiries_enquiry_date_idx on maintenance.enquiries (enquiry_date desc);
create index if not exists enquiries_created_at_idx on maintenance.enquiries (created_at desc);
create index if not exists enquiries_status_idx on maintenance.enquiries (status);
comment on table maintenance.enquiries is
  'Maintenance Enquiry Master (legacy page). The configurable Enquiry Register is maintenance.enquiry_register.';

-- ---------------------------------------------------------------------------
-- Quotations
-- ---------------------------------------------------------------------------
create table if not exists maintenance.quotations (
  id                   uuid primary key default gen_random_uuid(),
  quotation_number     text not null,
  enquiry_id           uuid references maintenance.enquiries (id) on delete set null,
  client_id            uuid references maintenance.clients (id) on delete set null,
  quotation_date       date default current_date,
  valid_until          date,
  revision_number      integer not null default 1,
  gst_type             text default 'IGST',
  gst_percentage       numeric(5, 2) default 18,
  total_amount         numeric(15, 2) default 0,
  gst_amount           numeric(15, 2) default 0,
  final_amount         numeric(15, 2) default 0,
  payment_terms        text,
  terms_and_conditions text,
  status               text not null default 'Draft',
  assigned_to          uuid references auth.users (id) on delete set null,
  subject_title        text,
  subject              text,
  annexure_description text,
  signed_by            text,
  signature_path       text,                   -- storage: quotation-signatures
  pdf_path             text,                   -- storage: maintenance-documents
  follow_up_date       date,
  created_by           uuid references auth.users (id) on delete set null,
  updated_by           uuid references auth.users (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint quotations_quotation_number_key unique (quotation_number)
);
create index if not exists quotations_enquiry_id_idx on maintenance.quotations (enquiry_id);
create index if not exists quotations_client_id_idx on maintenance.quotations (client_id);
create index if not exists quotations_status_idx on maintenance.quotations (status);
create index if not exists quotations_created_at_idx on maintenance.quotations (created_at desc);
create index if not exists quotations_follow_up_date_idx on maintenance.quotations (follow_up_date);
comment on table maintenance.quotations is 'Maintenance quotations (Quotation Tracker, Costing Sheets, Internal Quotations).';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'enquiries_converted_quotation_id_fkey'
      and conrelid = 'maintenance.enquiries'::regclass
  ) then
    alter table maintenance.enquiries
      add constraint enquiries_converted_quotation_id_fkey
      foreign key (converted_quotation_id) references maintenance.quotations (id) on delete set null;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Enquiry documents (files in storage bucket maintenance-documents)
-- ---------------------------------------------------------------------------
create table if not exists maintenance.enquiry_documents (
  id          uuid primary key default gen_random_uuid(),
  enquiry_id  uuid not null references maintenance.enquiries (id) on delete cascade,
  file_name   text not null,
  file_path   text not null,
  file_type   text,
  file_size   bigint,
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists enquiry_documents_enquiry_id_idx on maintenance.enquiry_documents (enquiry_id);

-- ---------------------------------------------------------------------------
-- Quotation items, revisions, costing sheets
-- ---------------------------------------------------------------------------
create table if not exists maintenance.quotation_items (
  id               uuid primary key default gen_random_uuid(),
  quotation_id     uuid not null references maintenance.quotations (id) on delete cascade,
  item_description text,
  quantity         numeric(15, 3) default 1,
  unit_price       numeric(15, 2) default 0,
  total_amount     numeric(15, 2) default 0,
  item_order       integer not null default 0,
  created_by       uuid references auth.users (id) on delete set null,
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists quotation_items_quotation_idx on maintenance.quotation_items (quotation_id, item_order);

create table if not exists maintenance.quotation_revisions (
  id              uuid primary key default gen_random_uuid(),
  quotation_id    uuid references maintenance.quotations (id) on delete cascade,
  revision_number integer not null,
  revision_date   date not null default current_date,
  remarks         text,
  changes_summary text,
  status          text default 'Pending',
  created_by      uuid references auth.users (id) on delete set null,
  updated_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists quotation_revisions_quotation_idx on maintenance.quotation_revisions (quotation_id, revision_number);
create index if not exists quotation_revisions_date_idx on maintenance.quotation_revisions (revision_date);

create table if not exists maintenance.costing_sheets (
  id           uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references maintenance.quotations (id) on delete cascade,
  item_name    text,
  description  text,
  quantity     numeric(15, 3) default 0,
  unit_price   numeric(15, 2) default 0,
  total_price  numeric(15, 2) default 0,
  item_order   integer not null default 0,
  costing_data jsonb,
  created_by   uuid references auth.users (id) on delete set null,
  updated_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists costing_sheets_quotation_idx on maintenance.costing_sheets (quotation_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- Follow-ups, contracts (Purchase Orders page), notifications
-- ---------------------------------------------------------------------------
create table if not exists maintenance.follow_ups (
  id             uuid primary key default gen_random_uuid(),
  enquiry_id     uuid references maintenance.enquiries (id) on delete cascade,
  quotation_id   uuid references maintenance.quotations (id) on delete cascade,
  follow_up_date date not null default current_date,
  due_date       date,
  remarks        text,
  status         text not null default 'Pending',
  created_by     uuid references auth.users (id) on delete set null,
  updated_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists follow_ups_enquiry_idx on maintenance.follow_ups (enquiry_id);
create index if not exists follow_ups_quotation_idx on maintenance.follow_ups (quotation_id);
create index if not exists follow_ups_date_idx on maintenance.follow_ups (follow_up_date);

create table if not exists maintenance.contracts (
  id                     uuid primary key default gen_random_uuid(),
  contract_number        text not null,
  quotation_id           uuid references maintenance.quotations (id) on delete set null,
  enquiry_id             uuid references maintenance.enquiries (id) on delete set null,
  client_id              uuid references maintenance.clients (id) on delete set null,
  po_number              text,
  po_date                date,
  po_value               numeric(15, 2),
  delivery_address       text,
  expected_delivery_date date,
  payment_terms          text,
  status                 text not null default 'Awarded',
  awarded_date           date,
  remarks                text,
  client_mail_path       text,                 -- storage: maintenance-documents
  po_document_path       text,                 -- storage: maintenance-documents
  created_by             uuid references auth.users (id) on delete set null,
  updated_by             uuid references auth.users (id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint contracts_contract_number_key unique (contract_number)
);
create index if not exists contracts_quotation_idx on maintenance.contracts (quotation_id);
create index if not exists contracts_enquiry_idx on maintenance.contracts (enquiry_id);
create index if not exists contracts_client_idx on maintenance.contracts (client_id);
create index if not exists contracts_created_at_idx on maintenance.contracts (created_at desc);
comment on table maintenance.contracts is
  'Maintenance customer POs / contracts (Purchase Orders page). Not the M&M Commercial PO (billing.po_wo / maintenance.po_wo).';

create table if not exists maintenance.notifications (
  id           uuid primary key default gen_random_uuid(),
  type         text not null,
  title        text not null,
  message      text,
  quotation_id uuid references maintenance.quotations (id) on delete cascade,
  enquiry_id   uuid references maintenance.enquiries (id) on delete cascade,
  follow_up_id uuid references maintenance.follow_ups (id) on delete cascade,
  is_read      boolean not null default false,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists notifications_created_at_idx on maintenance.notifications (created_at desc);

-- ---------------------------------------------------------------------------
-- Mail templates, GST documents
-- ---------------------------------------------------------------------------
create table if not exists maintenance.mail_templates (
  id                   uuid primary key default gen_random_uuid(),
  name                 text not null,
  template_type        text not null default 'Subject',
  subject_title        text,
  subject_content      text,
  terms_and_conditions text,
  created_by           uuid references auth.users (id) on delete set null,
  updated_by           uuid references auth.users (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists mail_templates_created_at_idx on maintenance.mail_templates (created_at desc);

create table if not exists maintenance.gst_documents (
  id            uuid primary key default gen_random_uuid(),
  document_name text not null,
  document_type text,
  gst_number    text,
  description   text,
  is_active     boolean not null default true,
  file_path     text,
  file_size     bigint default 0,
  gst_data      jsonb,
  uploaded_by   uuid references auth.users (id) on delete set null,
  uploaded_at   timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists gst_documents_active_idx on maintenance.gst_documents (is_active, uploaded_at desc);

-- ---------------------------------------------------------------------------
-- Expo & Seminar, visitors, site visits
-- ---------------------------------------------------------------------------
create table if not exists maintenance.expo_seminars (
  id                 uuid primary key default gen_random_uuid(),
  event_name         text not null,
  event_type         text default 'Exhibition',
  booth_stall_number text,
  start_date         date,
  end_date           date,
  city               text,
  location           text,
  country            text default 'India',
  venue_address      text,
  description        text,
  organizer_name     text,
  organizer_contact  text,
  notes              text,
  cost_sheet_data    jsonb,
  created_by         uuid references auth.users (id) on delete set null,
  updated_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists expo_seminars_start_date_idx on maintenance.expo_seminars (start_date desc);

create table if not exists maintenance.expo_visitors (
  id             uuid primary key default gen_random_uuid(),
  expo_id        uuid references maintenance.expo_seminars (id) on delete cascade,
  visitor_name   text,
  company_name   text,
  contact_number text,
  email          text,
  designation    text,
  visit_date     date,
  visit_type     text,
  remarks        text,
  created_by     uuid references auth.users (id) on delete set null,
  updated_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists expo_visitors_expo_idx on maintenance.expo_visitors (expo_id);
create index if not exists expo_visitors_visit_date_idx on maintenance.expo_visitors (visit_date desc);

create table if not exists maintenance.site_visits (
  id                uuid primary key default gen_random_uuid(),
  executive_names   text,
  visitor_name      text,
  company_name      text,
  client_name       text,
  designation       text,
  site_location     text,
  mobile_number     text,
  email_id          text,
  product_interest  text,
  discussion_note   text,
  visit_date        date,
  purpose_of_visit  text,
  travel_expenses   numeric(12, 2) default 0,
  food_expenses     numeric(12, 2) default 0,
  accommodation     numeric(12, 2) default 0,
  other_expenses    numeric(12, 2) default 0,
  total_expense     numeric(12, 2) default 0,
  approved_amount   numeric(12, 2),
  status            text default 'Pending Paid',
  remarks           text,
  created_by        uuid references auth.users (id) on delete set null,
  updated_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists site_visits_visit_date_idx on maintenance.site_visits (visit_date desc);

-- ---------------------------------------------------------------------------
-- Audit stamping, RLS, grants (same for every core table)
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'clients', 'enquiries', 'enquiry_documents', 'quotations', 'quotation_items',
    'quotation_revisions', 'costing_sheets', 'follow_ups', 'contracts', 'notifications',
    'mail_templates', 'gst_documents', 'expo_seminars', 'expo_visitors', 'site_visits'
  ] loop
    execute format('drop trigger if exists %I on maintenance.%I', t || '_stamp_audit', t);
    execute format(
      'create trigger %I before insert or update on maintenance.%I for each row execute function maintenance.stamp_audit_columns()',
      t || '_stamp_audit', t);

    execute format('alter table maintenance.%I enable row level security', t);

    execute format('drop policy if exists %I on maintenance.%I', t || '_select', t);
    execute format('drop policy if exists %I on maintenance.%I', t || '_insert', t);
    execute format('drop policy if exists %I on maintenance.%I', t || '_update', t);
    execute format('drop policy if exists %I on maintenance.%I', t || '_delete', t);
    execute format(
      'create policy %I on maintenance.%I for select to authenticated using ((select maintenance.can_access()))',
      t || '_select', t);
    execute format(
      'create policy %I on maintenance.%I for insert to authenticated with check ((select maintenance.can_access()))',
      t || '_insert', t);
    execute format(
      'create policy %I on maintenance.%I for update to authenticated using ((select maintenance.can_access())) with check ((select maintenance.can_access()))',
      t || '_update', t);
    execute format(
      'create policy %I on maintenance.%I for delete to authenticated using ((select maintenance.can_access()))',
      t || '_delete', t);

    execute format('revoke all on table maintenance.%I from public, anon', t);
    execute format('grant select, insert, update, delete on table maintenance.%I to authenticated', t);
    execute format('grant all on table maintenance.%I to service_role', t);
  end loop;
end $$;

notify pgrst, 'reload schema';
