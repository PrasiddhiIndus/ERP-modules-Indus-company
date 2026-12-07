-- Rollback for 20261207150000_maintenance_realtime_and_storage.sql
--
-- Removes the two tables from supabase_realtime and the four maintenance-documents policies.
-- The bucket and every file in it are kept (storage objects are never deleted here).

do $$
declare
  t text;
begin
  foreach t in array array['maintenance.quotation_revisions', 'maintenance.site_visits'] loop
    if exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = split_part(t, '.', 1)
        and tablename = split_part(t, '.', 2)
    ) then
      execute format('alter publication supabase_realtime drop table %s', t);
    end if;
  end loop;
end $$;

drop policy if exists "maintenance_documents_select" on storage.objects;
drop policy if exists "maintenance_documents_insert" on storage.objects;
drop policy if exists "maintenance_documents_update" on storage.objects;
drop policy if exists "maintenance_documents_delete" on storage.objects;
