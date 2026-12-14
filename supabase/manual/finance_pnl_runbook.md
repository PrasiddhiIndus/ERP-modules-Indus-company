# P&L module (finance.pnl_*) — database runbook

The new P&L module lives in the existing **`finance`** schema. Every object it owns starts with **`pnl_`**:
- callable functions are `finance.pnl_*`;
- internal helpers are `finance.pnl__*`, which users cannot call.

It does not read, change or depend on any Site Ledger object. **No new schema has to be exposed.** `finance` is already in `supabase/config.toml` and in the dashboard's exposed schemas.

Apply on **staging first**, never straight to production.

## Files (apply in this order)

| # | Migration | Rollback (`supabase/rollbacks/`) |
|---|---|---|
| 1 | `20261214100000_finance_pnl_foundation.sql`: settings, grants, access helpers, audit log, request log, client errors, `pnl__apply_privileges()` | `…100000_finance_pnl_foundation_down.sql` |
| 2 | `20261214110000_finance_pnl_sites_contracts_components.sql` | `…110000_…_down.sql` |
| 3 | `20261214120000_finance_pnl_budgets_amortization.sql` | `…120000_…_down.sql` |
| 4 | `20261214130000_finance_pnl_monthly_figures.sql` | `…130000_…_down.sql` |
| 5 | `20261214140000_finance_pnl_write_rpcs.sql`: write functions and the default component library | `…140000_…_down.sql` |
| 6 | `20261214150000_finance_pnl_reporting.sql`: `pnl_month_summary` and `pnl_component_month` views, `pnl_list_access()` | `…150000_…_down.sql` |
| 7 | `20261214160000_finance_pnl_rls.sql`: SELECT policies | `…160000_…_down.sql` |
| 8 | `20261214170000_finance_pnl_access_key.sql`: P&L access uses the separate `pnl` key; the Finance module and `finance.*` keys no longer grant P&L | `…170000_…_down.sql` |

All files are idempotent, so re-running one is harmless and keeps data.

## Why the privilege step matters

The Site Ledger migration `20260609120000_finance_schema.sql` set default privileges in `finance`. They give `authenticated` **ALL** on every new table. Each P&L file therefore ends with `select finance.pnl__apply_privileges();`. For objects named `pnl_%` only, that function:
- revokes table writes from `public`, `anon` and `authenticated`;
- grants `select` under RLS;
- enables RLS;
- grants `EXECUTE` on `pnl_*` functions to `authenticated` and withholds it on `pnl__*`.

Until migration 7 runs, users see no P&L rows at all (RLS is on with no policies), so there is never an open window.

## Before applying (staging)

1. Confirm the target is staging, not production project `wbyzhknaqcjqqtwopupl`.
2. Confirm nothing named `pnl_` exists yet:
   `select relname from pg_class where relnamespace = 'finance'::regnamespace and relname like 'pnl\_%';` should return no rows.
3. Take a schema backup of `finance`. P&L adds objects only, but a backup is cheap.

## Apply

Run the files in order in the SQL editor, or with `supabase db push`. Then run `supabase/manual/finance_pnl_verification.sql`. Every check (11) should return `ok`.

If files were run in the SQL editor, record them in the migration history without running them again. For example, for files 1–7 already applied on 13 Dec 2026:
`supabase migration repair --status applied 20261214100000 20261214110000 20261214120000 20261214130000 20261214140000 20261214150000 20261214160000`
(then also `20261214170000` once it is applied).

## Access setup (after applying)

Page access uses the separate P&L key **`pnl`**, deliberately **outside `finance.`**:
- **`pnl`**, or any `pnl.*` page key, in `allowed_sub_modules`, or the module **`pnl`** in `allowed_modules`, gives P&L access.
- Optional scope keys **`pnl.fire`** / **`pnl.safety`** limit a user to that site type, and the database enforces this.
- The Finance module and `finance.*` keys (including Site Ledger's `finance.pl`) do **not** grant P&L access.

Why not `finance.pnl`: the shared `public.current_user_can_access_module('finance')` treats every `finance.*` key as the whole Finance module. Through it, Site Ledger's `finance.current_user_has_finance_admin()` would make a P&L user a Site Ledger finance admin with access to every Site Ledger site. A `pnl` key never reaches Site Ledger. `tests/financePnlDb.test.js` proves this using production's own access functions.

| Who | Sees / edits |
|---|---|
| Super Admin, Super Admin Pro, Admin (HOD) | Everything, including settings, access, and month close / reopen |
| `pnl_set_access_grant(…, 'administer')` | Same as above, inside P&L only |
| `… 'all_sites_edit'` / `'all_sites_view'` | All sites (within any fire/safety scope) |
| `pnl_set_site_access(…, site, 'edit' / 'view')` | Only those sites |
| `pnl` key, but no grant or site row | Nothing (needs a site or all-sites grant) |
| No `pnl` key or grant, Finance module only, or no profile | Nothing |

## Rollback

> Dropping P&L tables deletes P&L data. Export first: `copy (select * from finance.pnl_…) to stdout csv header` for each table, or use a dashboard backup.

Run the down files **from 170000 back to 100000**. They drop only `finance.pnl_*` objects; Site Ledger is untouched. The PGlite test `tests/financePnlMigrations.test.js` proves that after a full rollback, every Site Ledger table, column, function, policy, trigger, grant and row is identical to before.

## Tests (local, no database needed)

```
npx vitest run tests/financePnlDb.test.js tests/financePnlMigrations.test.js
```
