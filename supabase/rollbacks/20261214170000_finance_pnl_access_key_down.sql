-- Rollback of 20261214170000_finance_pnl_access_key.sql
-- Restores the three P&L access functions exactly as defined by 20261214100000 and 20261214150000
-- (page key finance.pnl, Finance module grants access). Only finance.pnl_* functions are changed.

-- P&L page access: administrator, the finance.pnl page key (or a finance.pnl.* scope key),
-- the whole Finance module, or any module-wide grant. Site visibility is decided separately.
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
            where lower(btrim(s.v)) = 'finance.pnl' or lower(btrim(s.v)) like 'finance.pnl.%'
          )
          or exists (
            select 1
            from jsonb_array_elements_text(public.jsonb_text_array(to_jsonb(p) -> 'allowed_modules')) m(v)
            where public.normalize_erp_module_key(m.v) = 'finance'
          )
        )
    )
  )
$$;

-- Site types the caller is limited to (finance.pnl.fire / .safety keys), or NULL for no limit.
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
          when 'finance.pnl.fire' then 'fire'
          when 'finance.pnl.safety' then 'safety'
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
                 where lower(btrim(s.v)) = 'finance.pnl' or lower(btrim(s.v)) like 'finance.pnl.%'),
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
