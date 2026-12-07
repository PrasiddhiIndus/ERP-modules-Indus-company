-- Rollback for 20261207115000_maintenance_schema_foundation.sql
--
-- Run LAST, after the rollbacks of 20261207150000, 140000, 130000 and 120000.
-- Drops the module helpers and the schema only when the schema is empty (no `cascade`):
-- if anything is still inside, the statement fails and nothing is dropped.

drop function if exists maintenance.stamp_audit_columns();
drop function if exists maintenance.current_user_display_name();
drop function if exists maintenance.is_manager();
drop function if exists maintenance.can_access();

drop schema if exists maintenance;   -- fails (safely) while any object remains

notify pgrst, 'reload schema';
