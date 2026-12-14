-- P&L module (finance.pnl_*) — post-apply verification. Read-only: every query only reads catalogs.
-- Run after migrations 20261214100000–170000. Each row should say ok.

-- 1. All 18 tables exist
select case when count(*) = 18 then 'ok' else 'MISSING TABLES: ' || (18 - count(*)) end as tables
from pg_class where relnamespace = 'finance'::regnamespace and relkind = 'r' and relname like 'pnl\_%';

-- 2. RLS enabled on every pnl_ table
select case when count(*) = 0 then 'ok' else 'RLS OFF: ' || string_agg(relname, ', ') end as rls
from pg_class where relnamespace = 'finance'::regnamespace and relkind = 'r' and relname like 'pnl\_%' and not relrowsecurity;

-- 3. No write privileges for anon / authenticated on pnl_ tables
select case when count(*) = 0 then 'ok' else 'WRITE GRANTS: ' || string_agg(table_name || ':' || grantee || ':' || privilege_type, ', ') end as writes
from information_schema.role_table_grants
where table_schema = 'finance' and table_name like 'pnl\_%' and grantee in ('anon', 'authenticated', 'PUBLIC')
  and privilege_type <> 'SELECT';

-- 4. anon cannot read pnl_ tables
select case when count(*) = 0 then 'ok' else 'ANON READ: ' || string_agg(table_name, ', ') end as anon_read
from information_schema.role_table_grants
where table_schema = 'finance' and table_name like 'pnl\_%' and grantee = 'anon';

-- 5. Internal helpers (pnl__*) not executable by authenticated / anon
select case when count(*) = 0 then 'ok' else 'INTERNAL EXECUTABLE: ' || string_agg(proname, ', ') end as internal_fns
from pg_proc
where pronamespace = 'finance'::regnamespace and proname like 'pnl\_\_%'
  and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute'));

-- 6. Only SELECT policies on pnl_ tables
select case when count(*) = 0 then 'ok' else 'NON-SELECT POLICIES: ' || string_agg(tablename || '.' || policyname, ', ') end as policies
from pg_policies where schemaname = 'finance' and tablename like 'pnl\_%' and cmd <> 'SELECT';

-- 7. Audit log is protected by its immutability triggers
select case when count(*) = 2 then 'ok' else 'AUDIT TRIGGERS MISSING' end as audit
from pg_trigger where tgrelid = 'finance.pnl_audit_log'::regclass and tgname in ('pnl_audit_log_immutable', 'pnl_audit_log_no_truncate');

-- 8. Default component library seeded (6 parents, 37 children)
select case when count(*) filter (where kind = 'parent') = 6 and count(*) filter (where kind = 'child') = 37 then 'ok'
            else 'LIBRARY: ' || count(*) end as library
from finance.pnl_component_library;

-- 9. Settings row present
select case when count(*) = 1 then 'ok' else 'SETTINGS MISSING' end as settings from finance.pnl_settings;

-- 10. Site Ledger objects still present (spot check)
select case when to_regclass('finance.sites') is not null and to_regclass('finance.period_entries') is not null
             and to_regclass('finance.revenue_entry_lines') is not null and to_regclass('finance.expense_entry_lines') is not null
            then 'ok' else 'SITE LEDGER TABLE MISSING' end as site_ledger;

-- 11. P&L access uses the separate `pnl` key (20261214170000): no finance.* key and no Finance module grants P&L
select case when position('finance.pnl' in replace(pg_get_functiondef('finance.pnl_has_module_access()'::regprocedure), 'finance.pnl_', '')) = 0
             and pg_get_functiondef('finance.pnl_has_module_access()'::regprocedure) like '%''pnl.%%'
             and pg_get_functiondef('finance.pnl_has_module_access()'::regprocedure) not like '%''finance''%'
             and pg_get_functiondef('finance.pnl_site_type_scope()'::regprocedure) like '%''pnl.fire''%'
            then 'ok' else 'OLD finance.pnl ACCESS KEY STILL ACTIVE: apply 20261214170000' end as access_key;
