# Finance → P&L — Concurrency / data-loss fix: deploy & rollback runbook

**Status:** document of record for Site Ledger concurrency (supersedes the 2026-11-27 UI-only
documents in this folder). Nothing in this runbook has been executed yet on any project.

**Scope:** permanent fix for silent overwrites in Site Ledger (figures, reimbursements/notes, budgets,
Site Setup, site delete) and the cross-site cost-head delete.
**Order is mandatory:** staging first → verify → production. Never enable a flag before its
database objects are verified on that same project.

## What ships

| Piece | File | Safe with the old frontend? |
|---|---|---|
| A. Atomic saves, OCC, history, snapshots, safe head removal, atomic Site Setup batch, revision-checked site delete | `supabase/migrations/20261130140000_finance_pl_concurrency_atomic.sql` | **Yes** (additive; legacy writes keep working and now bump revisions) |
| B. Retire legacy write paths | `supabase/manual/20261130141000_finance_pl_retire_legacy_writes.sql` | **No** — apply only after the new frontend (flags ON) is live |
| Frontend | build with `VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true` (explicit save follows it automatically) | — |
| Rollbacks | `supabase/rollbacks/20261130141000_…_down.sql`, `supabase/rollbacks/20261130140000_…_down.sql` | — |

**Why B is in `supabase/manual/`:** `supabase db push` / `migration up` apply every file in
`supabase/migrations/`. Keeping B outside it means it can never go out together with A by accident.
CI (`npm run check:pnl-migrations`, step "P&L migration order guard" in `deploy.yml`) fails if B is
moved into `supabase/migrations/` unless the build has `VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true`
**and** `PNL_ATOMIC_FRONTEND_LIVE=true`. CI itself never runs migrations.

**Flags:** explicit figure save is ON exactly when atomic concurrency is ON — it can no longer run
without OCC. CI also fails a build that sets the explicit flag without the atomic one. In GitHub,
the flags are **repository variables** (Settings → Secrets and variables → Actions → Variables):
`VITE_SITE_LEDGER_ATOMIC_CONCURRENCY`, optionally `VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE`
(same value), and `PNL_ATOMIC_FRONTEND_LIVE`. Unset = OFF = today's production behaviour.

Prerequisite: `20261123150000_finance_site_ledger_change_history_guard.sql` must already be applied
(migration A refuses to run otherwise).

## 0. Before anything (each environment)

1. Confirm the target project ref; it must **not** be production for the staging pass.
2. **Backup, verified:**
   - Supabase dashboard → Database → Backups: confirm a backup / PITR point newer than today.
   - Also take a logical export of the finance tables and keep it off-platform:
     ```bash
     pg_dump "$DB_URL" --schema=finance --data-only -Fc -f finance_pre_occ_$(date +%F).dump
     pg_restore --list finance_pre_occ_$(date +%F).dump | grep -c "TABLE DATA"   # must be > 0
     ```
   - Record row counts (compare after every step):
     ```sql
     SELECT 'period_entries' t, count(*) FROM finance.period_entries
     UNION ALL SELECT 'revenue_entry_lines', count(*) FROM finance.revenue_entry_lines
     UNION ALL SELECT 'expense_entry_lines', count(*) FROM finance.expense_entry_lines
     UNION ALL SELECT 'budget_versions', count(*) FROM finance.budget_versions
     UNION ALL SELECT 'budget_revenue_lines', count(*) FROM finance.budget_revenue_lines
     UNION ALL SELECT 'budget_expense_lines', count(*) FROM finance.budget_expense_lines
     UNION ALL SELECT 'site_expense_structure', count(*) FROM finance.site_expense_structure
     UNION ALL SELECT 'cost_allocations', count(*) FROM finance.cost_allocations
     UNION ALL SELECT 'sites', count(*) FROM finance.sites;
     SELECT sum(amount) FROM finance.revenue_entry_lines;   -- note the totals
     SELECT sum(amount) FROM finance.expense_entry_lines;
     SELECT sum(amount) FROM finance.budget_expense_lines;
     ```
3. Announce a short freeze on Site Ledger edits for the apply window (minutes).

## 1. Apply migration A, then verify

```sql
-- objects exist
SELECT to_regprocedure('finance.save_period_entry_atomic(uuid,text,text,text,bigint,text,jsonb,jsonb,boolean)') IS NOT NULL AS save_rpc,
       to_regprocedure('finance.apply_site_setup_batch(text,jsonb,uuid[],uuid[])') IS NOT NULL AS setup_rpc,
       to_regprocedure('finance.delete_site_atomic(uuid,bigint,text)') IS NOT NULL AS delete_rpc,
       to_regprocedure('finance.retire_expense_child_head(uuid,integer)') IS NOT NULL AS head_rpc,
       to_regprocedure('finance.retire_expense_parent_head(uuid,uuid)') IS NOT NULL AS group_rpc,
       to_regprocedure('finance.restore_period_entry_snapshot(bigint,bigint,text)') IS NOT NULL AS restore_rpc;
-- every existing month / site / budget got revision 1 and every month a baseline snapshot
SELECT count(*) FILTER (WHERE revision = 1) = count(*) AS all_rev_1 FROM finance.period_entries;
SELECT count(*) FILTER (WHERE revision = 1) = count(*) AS budgets_rev_1 FROM finance.budget_versions;
SELECT (SELECT count(*) FROM finance.period_entry_snapshots WHERE source = 'baseline')
     = (SELECT count(*) FROM finance.period_entries) AS baseline_complete;
-- triggers
SELECT tgrelid::regclass, tgname FROM pg_trigger
 WHERE tgname IN ('trg_period_entries_revision','trg_revenue_entry_lines_revision','trg_expense_entry_lines_revision',
                  'trg_sites_setup_revision','trg_budget_versions_revision','figure_change_history') ORDER BY 1, 2;
-- install marker written; cascade-history triggers present
SELECT installed_at IS NOT NULL AND rolled_back_at IS NULL AS marker_ok FROM finance.pl_occ_state WHERE id = 1;
SELECT count(*) = 2 AS remember_triggers FROM pg_trigger
 WHERE tgname IN ('trg_period_entries_remember','trg_budget_versions_remember');
-- grants: RPCs callable by authenticated, helpers not
SELECT has_function_privilege('authenticated', 'finance.save_period_entry_atomic(uuid,text,text,text,bigint,text,jsonb,jsonb,boolean)', 'EXECUTE') AS rpc_ok,
       NOT has_function_privilege('authenticated', 'finance._apply_site_setup_change(jsonb,uuid)', 'EXECUTE') AS internal_locked,
       NOT has_function_privilege('authenticated', 'finance.purge_period_save_requests(interval)', 'EXECUTE') AS helper_locked;
```
Re-run the row counts / sums from step 0: they must be **identical**.

The old frontend keeps working at this point.

## 2. Deploy the frontend with the atomic flag ON

Set the repository variable `VITE_SITE_LEDGER_ATOMIC_CONCURRENCY=true` (and, if you set it at all,
`VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE=true`), then deploy. A value of `true` is locked: a
browser's localStorage cannot switch it off. Leave `PNL_ATOMIC_FRONTEND_LIVE` unset for now.

## 3. Staging UAT — record every result in the evidence table

Use two different users **and** two browsers/tabs of one user, same site, same month, on a real
Supabase staging project (multi-connection Postgres).

| # | Scenario | Expected |
|---|---|---|
| 1 | A and B open March; A changes Rent, saves; B changes Salaries, saves | B sees **Revision conflict**; database still has A's Rent. B clicks **Apply my changes on latest** → both changes saved |
| 2 | Same as 1 with two tabs of one user | Same as 1; the other tab also shows "unsaved changes in another tab" while both are dirty |
| 3 | B clicks **Load latest from database** on the conflict | B's screen shows A's figures; nothing written |
| 4 | A saves reimbursements; stale tab B saves figures | B gets a conflict; reimbursements are not removed |
| 5 | Leave Enter Figures open in tab B while A saves | B shows **Updated elsewhere** within ~30 s / on focus (same browser: immediately) |
| 6 | Type figures in B (unsaved), then A saves Site Setup so B's ledger reloads; B saves | B gets a conflict (B's edits are not written over A's newer month) |
| 7 | DevTools → Network offline → Save → online → Save | First: "network interrupted", draft kept. Second: saved once (same request id; no duplicate revision) |
| 8 | Type figures, close the tab without saving, reopen; meanwhile A saves the same month | Browser warns before leaving; on reopen the draft offers **Compare with latest** (not Resume) and opens the conflict panel |
| 9 | Two users edit Site Setup of the same site | Second save shows **Site Setup changed in the database**; nothing partially saved. **Keep my changes** → Save writes only B's changes |
| 10 | Two users edit different budget versions of the same site | Both save without a conflict |
| 11 | Save Site Setup for two sites where the second conflicts | Neither site is changed |
| 12 | Create a new site with a component that fails validation | No empty site is left behind |
| 13 | Close the tab with unsaved Site Setup, reopen | **Unsaved Site Setup changes found** → Restore (or "cannot be restored safely" if someone changed it since) |
| 14 | Remove a component from a site in Site Setup | Component gone from the site; its past figures still in reports |
| 15 | Remove a library cost head used by figures | Head is deactivated; figures on every site unchanged |
| 16 | Delete a site from a stale tab after someone edited its setup | Delete refused; reload, then delete works and is in `figure_change_history` |
| 17 | Fire-only / Safety-only users; site managers | Same sites and permissions as before |
| 18 | Reports / P&L totals for sampled sites & months | Match the pre-deploy numbers |
| 19 | Resume (or Discard) a draft, then switch to another month / site and Save there | The other month's own figures are shown and saved; nothing from the first month appears in it |
| 20 | Type text (e.g. "12a") into an amount and Save | Save refused, the field is named; nothing saved as 0 |
| 21 | Change reimbursement lines and Save | The Reimbursement revenue line equals the sum of the lines (also when emptied) |
| 22 | A month marked approved: a site manager edits and saves it | Saved, still approved; lowering its status needs a Finance admin |
| 23 | Click Save, keep typing in another amount before "Saved" appears | The first value is saved; the newer one is still marked unsaved (leave warning shows) until saved |
| 24 | Remove all revenue (or all reimbursements) of a month and Save | A "Clear figures for this month?" confirmation appears; Cancel saves nothing; Confirm clears |
| 25 | In Site Setup remove a cost line from its last site and from the library, Save | Both happen together; if the save is rejected, neither happens |

**Evidence (fill in; attach to the production change request):**

| # | Tester | Date / time | Browsers | Result (PASS/FAIL) | Notes / screenshot link |
|---|---|---|---|---|---|
| 1 | | | | | |
| 2 | | | | | |
| 3 | | | | | |
| 4 | | | | | |
| 5 | | | | | |
| 6 | | | | | |
| 7 | | | | | |
| 8 | | | | | |
| 9 | | | | | |
| 10 | | | | | |
| 11 | | | | | |
| 12 | | | | | |
| 13 | | | | | |
| 14 | | | | | |
| 15 | | | | | |
| 16 | | | | | |
| 17 | | | | | |
| 18 | | | | | |
| 19 | | | | | |
| 20 | | | | | |
| 21 | | | | | |
| 22 | | | | | |
| 23 | | | | | |
| 24 | | | | | |
| 25 | | | | | |

Audit check after UAT:
```sql
SELECT changed_at, table_name, operation, period_key, head_id, old_amount, new_amount, actor_email, request_id
FROM finance.figure_change_history ORDER BY changed_at DESC LIMIT 50;
```

## 4. Apply migration B (retire legacy writes), then verify

Only after step 2's frontend is live for everyone (hard-refresh announcement; old tabs get a
"page is out of date — reload" error and can no longer overwrite). Apply the file from
`supabase/manual/` with the SQL editor or `psql` (it is not picked up by `db push`).

```sql
SELECT NOT has_function_privilege('authenticated', 'finance.replace_period_entry_lines(uuid,jsonb,jsonb)', 'EXECUTE') AS legacy_rpc_retired,
       NOT has_table_privilege('authenticated', 'finance.expense_entry_lines', 'DELETE') AS lines_locked,
       NOT has_table_privilege('authenticated', 'finance.sites', 'UPDATE') AS site_update_locked,
       NOT has_table_privilege('authenticated', 'finance.sites', 'DELETE') AS site_delete_locked,
       NOT has_table_privilege('authenticated', 'finance.expense_child_heads', 'DELETE') AS head_delete_locked,
       has_table_privilege('authenticated', 'finance.expense_entry_lines', 'SELECT') AS reads_ok;
```
Repeat UAT rows 1, 7, 9, 12, 16, 18. Then set `PNL_ATOMIC_FRONTEND_LIVE=true` (records that this
environment runs the atomic frontend; only then may B ever be moved into `supabase/migrations/`).

## 5. Production

Repeat steps 0 → 4 on production, same order, with the staging evidence table attached to the
change request. Keep the freeze window short; steps 1 and 4 each take seconds.

## Recovery (no rollback needed)

- Who changed what: `finance.figure_change_history` (figures + budget lines, every writer, including
  site-delete cascades) and `finance.ledger_change_history` (setup tables).
- Restore one month to an earlier state (Finance admin; creates a new revision, nothing is lost):
  ```sql
  SELECT id, revision, source, created_at, actor_email FROM finance.period_entry_snapshots
   WHERE site_id = '<site uuid>' AND period_key = '2026-03' ORDER BY revision DESC;
  SELECT finance.restore_period_entry_snapshot(<snapshot id>, <current revision>, gen_random_uuid()::text);
  ```
  There is no restore screen in the app yet; restores are an ops action.
- Housekeeping (service role, monthly): `SELECT finance.purge_period_save_requests(interval '30 days');`

## Rollback

Data written after the migration is kept in every rollback.

1. **Frontend:** set `VITE_SITE_LEDGER_ATOMIC_CONCURRENCY` (and the explicit flag) to unset/false and
   redeploy, or redeploy the previous build.
2. **If migration B was applied:** run `supabase/rollbacks/20261130141000_finance_pl_retire_legacy_writes_down.sql`
   (restores the old grants) — required before the flags-OFF frontend can save again.
3. **Only if migration A itself must go:** run `supabase/rollbacks/20261130140000_finance_pl_concurrency_atomic_down.sql`.
   It refuses to run while migration B is still in force (that would leave no working save path).
   It drops the new RPCs/triggers and **keeps** history, snapshots and revision columns.
4. Re-run the row counts / sums from step 0.
5. Last resort for data: PITR / the logical dump from step 0.

**Re-applying A after rolling it back:** while A is rolled back, writes do not bump revisions, so a
revision a browser read in that window could otherwise look current. Migration A detects a re-apply
(its snapshot table already exists) and advances every revision counter once (months, sites, budget
versions) and snapshots every month again. Only the counters (and `updated_at` of those rows) change;
no amount, note or setup value does. Tell users to reload after the re-apply.

## Behaviour notes (database rules)

- **Amounts** must be real numbers. A missing / NULL / text / "NaN" / "Infinity" / out-of-range amount is refused (`INVALID_DATA`); it is never stored as 0. A blank cost line on screen is still saved as 0 (that is "no cost", not an invalid amount).
- **Status:** the app sends no status, so a save keeps the month's current status. An unknown status is refused. Lowering an approved month needs a Finance admin.
- **Retries:** a request id is bound to its site, month and figures (Site Setup: to the exact changes). Reusing it for anything else is refused, not replayed.
- **Empty saves:** a save must send both line lists. Emptying all revenue, all costs or all reimbursements of a month is refused (`CONFIRM_CLEAR`) unless the user confirmed it in the app.
- **Library removals** (cost lines / groups removed in Site Setup) are applied in the same transaction as the Site Setup save. A line still used anywhere is kept and reported, never deleted with its figures.
- **Error messages** shown to users are plain language; the technical detail is written to the browser console (`[Site Ledger] …`) for support.
- **Re-apply marker:** `finance.pl_occ_state` (written by migration A and by its rollback) decides whether a re-apply advances revisions. Running A twice without a rollback changes nothing.

## Known limits

- Automated concurrency tests run on PGlite (real migrations, serialized interleavings), not on a
  live multi-connection Postgres; staging UAT rows 1–13 are the live check and must be recorded above.
- Cost-head **rename / create** in the shared library are still last-write-wins on the head row
  (admin-only; no figures involved). Removal is safe (`retire_expense_child_head`).
- Users with `view` site access can still edit figures (unchanged from today's RLS); tighten
  separately if required.
- Retired helpers in `src/services/financeApi.js` (`savePeriodEntry`, `upsertBudgetVersion`,
  `saveSiteStructure`, cost-allocation writers) throw; their pages are not routed.
