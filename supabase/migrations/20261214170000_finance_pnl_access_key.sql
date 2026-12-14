-- =============================================================================
-- P&L module — 8 access key outside `finance.` (resolves verification warnings W1 and W2)
--
-- Replaces the P&L page key `finance.pnl` (+ finance.pnl.fire / .safety) with the separate key `pnl`
-- (+ pnl.fire / pnl.safety), and stops the Finance module from granting P&L access.
-- Redefines exactly three P&L functions; same signatures, same privileges:
--   finance.pnl_has_module_access(), finance.pnl_site_type_scope(), finance.pnl_list_access()
-- No table, data, Site Ledger object or shared helper is touched. No user holds a P&L key yet
-- (checked in production 2026-12-13), so nobody loses or gains access when this is applied.
--
-- Creates only finance.pnl_* objects; no Site Ledger object is changed. Requires 100000–160000.
-- Idempotent. Rollback: supabase/rollbacks/20261214170000_finance_pnl_access_key_down.sql
-- =============================================================================

-- P&L page access (key outside `finance.`, approved 2026-12-13):
--   * administrator (Super Admin, Super Admin Pro, Admin/HOD, or an `administer` grant), or
--   * a P&L module-wide grant (finance.pnl_access_grants), or
--   * the P&L module `pnl` in profiles.allowed_modules, or
--   * any P&L page / scope key in profiles.allowed_sub_modules: `pnl` or `pnl.*` (e.g. pnl.fire, pnl.safety).
-- The Finance module (allowed_modules 'finance') and finance.* keys no longer grant P&L access.
-- Why: the shared public.current_user_can_access_module('finance') treats every finance.* key as the
-- Finance module, which also makes that user a Site Ledger finance admin. A `pnl` key avoids that.
create or replace function finance.pnl_has_module_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select auth.uid() is not null and (
    finance.pnl_is_administrator()
    or exists (select 1 from finance.pnl_access_grants g where g.user_id = auth.uid())
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and (
          exists (
            select 1
            from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules')) s(v)
            where lower(btrim(s.v)) = 'pnl' or lower(btrim(s.v)) like 'pnl.%'
          )
          or exists (
            select 1
            from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_modules')) m(v)
            where lower(btrim(m.v)) = 'pnl'
          )
        )
    )
  )
$$;

-- Site types the caller is limited to (pnl.fire / pnl.safety keys), or NULL for no limit.
create or replace function finance.pnl_site_type_scope()
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select case
    when finance.pnl_is_administrator() then null
    else (
      select nullif(array_agg(distinct x.t order by x.t), '{}')
      from public.profiles p
      cross join lateral jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules')) s(v)
      cross join lateral (
        select case lower(btrim(s.v))
          when 'pnl.fire' then 'fire'
          when 'pnl.safety' then 'safety'
        end as t
      ) x
      where p.id = auth.uid() and x.t is not null
    )
  end
$$;

-- Administrators: who has which P&L access.
create or replace function finance.pnl_list_access()
returns table (
  user_id uuid, display_name text, email text, erp_role text,
  has_page_key boolean, grant_scope text, site_access jsonb
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  perform finance.pnl__require(finance.pnl_is_administrator(), 'Only administrators can view P&L access.');
  return query
  select p.id,
         coalesce(nullif(btrim(to_jsonb(p) ->> 'full_name'), ''), nullif(btrim(to_jsonb(p) ->> 'username'), ''), p.id::text),
         to_jsonb(p) ->> 'email',
         p.role,
         exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_sub_modules')) s(v)
                 where lower(btrim(s.v)) = 'pnl' or lower(btrim(s.v)) like 'pnl.%')
           or exists (select 1 from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_modules')) m(v)
                      where lower(btrim(m.v)) = 'pnl'),
         g.scope,
         coalesce((select jsonb_agg(jsonb_build_object('site_id', a.site_id, 'access_level', a.access_level) order by a.granted_at)
                   from finance.pnl_site_access a where a.user_id = p.id), '[]'::jsonb)
  from public.profiles p
  left join finance.pnl_access_grants g on g.user_id = p.id
  order by 2;
end;
$$;

select finance.pnl__apply_privileges();

notify pgrst, 'reload schema';
