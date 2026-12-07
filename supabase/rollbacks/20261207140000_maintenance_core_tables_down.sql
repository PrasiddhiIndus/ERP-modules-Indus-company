-- Rollback for 20261207140000_maintenance_core_tables.sql
--
-- Run after 20261207150000's rollback (realtime + storage policies).
-- Drops the 15 core maintenance.* tables. Never touches public.maintenance_* legacy tables,
-- billing.*, mm_oc_*, the Enquiry Register or maintenance.po_wo.
--
-- Data guard: refuses to run while any of these tables holds rows. To roll back anyway
-- (data is lost), run in the same session first:
--   set maintenance.rollback_allow_data_loss = 'on';

do $$
declare
  t text;
  n bigint;
  v_rows text := '';
begin
  if coalesce(current_setting('maintenance.rollback_allow_data_loss', true), 'off') = 'on' then
    return;
  end if;
  foreach t in array array[
    'clients', 'enquiries', 'enquiry_documents', 'quotations', 'quotation_items',
    'quotation_revisions', 'costing_sheets', 'follow_ups', 'contracts', 'notifications',
    'mail_templates', 'gst_documents', 'expo_seminars', 'expo_visitors', 'site_visits'
  ] loop
    if to_regclass('maintenance.' || t) is not null then
      execute format('select count(*) from maintenance.%I', t) into n;
      if n > 0 then
        v_rows := v_rows || format('%s=%s ', t, n);
      end if;
    end if;
  end loop;
  if v_rows <> '' then
    raise exception 'Rollback stopped: Maintenance tables contain data (%). Nothing was dropped.', v_rows;
  end if;
end $$;

drop table if exists maintenance.notifications;
drop table if exists maintenance.expo_visitors;
drop table if exists maintenance.expo_seminars;
drop table if exists maintenance.site_visits;
drop table if exists maintenance.gst_documents;
drop table if exists maintenance.mail_templates;
drop table if exists maintenance.contracts;
drop table if exists maintenance.follow_ups;
drop table if exists maintenance.costing_sheets;
drop table if exists maintenance.quotation_revisions;
drop table if exists maintenance.quotation_items;
drop table if exists maintenance.enquiry_documents;
alter table if exists maintenance.enquiries drop constraint if exists enquiries_converted_quotation_id_fkey;
drop table if exists maintenance.quotations;
drop table if exists maintenance.enquiries;
drop table if exists maintenance.clients;

notify pgrst, 'reload schema';
