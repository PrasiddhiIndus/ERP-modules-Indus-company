-- Rollback: 20261212150000_probation_signer_signature_lookup.sql
-- Keeps probation_can_fetch_signature from 20261212140000; drops lookup if this
-- migration introduced it alone. Prefer re-apply 20261212140000 body for can_fetch.

drop function if exists indus_one.lookup_employee_signature(text);
