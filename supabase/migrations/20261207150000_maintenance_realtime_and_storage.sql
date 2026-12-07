-- Maintenance — realtime publication + storage policies for the maintenance-documents bucket
--
-- Realtime: the Maintenance Dashboard listens to INSERTs on maintenance.quotation_revisions and
-- all changes on maintenance.site_visits. Both are added to supabase_realtime (if not already).
-- RLS still applies to realtime: only users who can select the row receive the event.
--
-- Storage: Enquiry Master documents, quotation PDFs and Purchase-Order files live in the bucket
-- `maintenance-documents` (paths unchanged). The bucket is created (private) only if it does not
-- exist; an existing bucket is left exactly as it is. Policies are added for that bucket only,
-- scoped to Maintenance module access. Policies of every other bucket are not touched.
-- `quotation-signatures` is shared with Marketing and is deliberately NOT changed here.
--
-- Requires: 20261207115000 and 20261207140000.
-- Idempotent. Rollback: supabase/rollbacks/20261207150000_maintenance_realtime_and_storage_down.sql

do $$
begin
  if to_regclass('maintenance.quotation_revisions') is null or to_regclass('maintenance.site_visits') is null then
    raise exception 'Run 20261207140000_maintenance_core_tables.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'Publication supabase_realtime not found; realtime step skipped.';
    return;
  end if;
  foreach t in array array['maintenance.quotation_revisions', 'maintenance.site_visits'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = split_part(t, '.', 1)
        and tablename = split_part(t, '.', 2)
    ) then
      execute format('alter publication supabase_realtime add table %s', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Storage: maintenance-documents
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('maintenance-documents', 'maintenance-documents', false)
on conflict (id) do nothing;

drop policy if exists "maintenance_documents_select" on storage.objects;
create policy "maintenance_documents_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'maintenance-documents' and (select maintenance.can_access()));

drop policy if exists "maintenance_documents_insert" on storage.objects;
create policy "maintenance_documents_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'maintenance-documents' and (select maintenance.can_access()));

-- upsert: true uploads (quotation PDFs) need UPDATE as well.
drop policy if exists "maintenance_documents_update" on storage.objects;
create policy "maintenance_documents_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'maintenance-documents' and (select maintenance.can_access()))
  with check (bucket_id = 'maintenance-documents' and (select maintenance.can_access()));

drop policy if exists "maintenance_documents_delete" on storage.objects;
create policy "maintenance_documents_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'maintenance-documents' and (select maintenance.can_access()));
