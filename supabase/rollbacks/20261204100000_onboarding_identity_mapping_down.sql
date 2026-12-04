-- Rollback for 20261204100000_onboarding_identity_mapping.sql
-- Links made and documents copied by the migration are correct data and stay.
-- After this file, run 20261203160000_recruitment_onboarding_employee_draft.sql again: it restores the
-- previous versions of the shared functions and is safe to repeat.

DROP TRIGGER IF EXISTS trg_employee_master_recruitment_match ON public.admin_ifsp_employee_master;
DROP FUNCTION IF EXISTS public.admin_employee_master_recruitment_match();
DROP FUNCTION IF EXISTS public.admin_onboarding_not_same_person(uuid, bigint);

NOTIFY pgrst, 'reload schema';
