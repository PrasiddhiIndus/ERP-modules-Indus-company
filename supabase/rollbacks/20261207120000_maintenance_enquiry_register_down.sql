-- Rollback for 20261207120000_maintenance_enquiry_register.sql  (schema: maintenance)
--
-- Drops the Maintenance Enquiry Register tables and functions. Does not touch projects.*, the
-- legacy maintenance.enquiries table, maintenance.po_wo or the schema itself.
--
-- Data guard: refuses to run while any register table holds rows, so a rollback can never
-- silently delete enquiries. To roll back anyway (data is lost), run in the same session first:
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
    'enquiry_register', 'enquiry_register_change_history', 'enquiry_register_deletion_requests',
    'enquiry_register_drafts'
  ] loop
    if to_regclass('maintenance.' || t) is not null then
      execute format('select count(*) from maintenance.%I', t) into n;
      if n > 0 then
        v_rows := v_rows || format('%s=%s ', t, n);
      end if;
    end if;
  end loop;
  if v_rows <> '' then
    raise exception 'Rollback stopped: Enquiry Register tables contain data (%). Nothing was dropped.', v_rows;
  end if;
end $$;

drop table if exists maintenance.enquiry_register_drafts cascade;
drop table if exists maintenance.enquiry_register_deletion_requests cascade;
drop table if exists maintenance.enquiry_register_change_history cascade;
drop table if exists maintenance.enquiry_register cascade;
drop table if exists maintenance.enquiry_register_field_definitions cascade;
drop table if exists maintenance.enquiry_register_dropdown_options cascade;
drop table if exists maintenance.enquiry_register_dropdown_kinds cascade;

drop function if exists maintenance.enquiry_assignee_names();
drop function if exists maintenance.enquiry_register_drafts_touch();
drop function if exists maintenance.enquiry_register_settle_deletion_requests();
drop function if exists maintenance.decide_enquiry_register_deletion(bigint, boolean, text);
drop function if exists maintenance.request_enquiry_register_deletion(uuid, text);
drop function if exists maintenance.enquiry_register_log_changes();
drop function if exists maintenance.enquiry_register_after_delete_renumber();
drop function if exists maintenance.enquiry_register_renumber_serials();
drop function if exists maintenance.enquiry_register_keep_saved_values();
drop function if exists maintenance.enquiry_register_stamp();
drop function if exists maintenance.enquiry_register_can_write();
drop function if exists maintenance.enquiry_register_view_only();

notify pgrst, 'reload schema';
