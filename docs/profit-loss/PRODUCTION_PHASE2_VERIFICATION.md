# P&L module: production verification, Phase 2 completion gate

| | |
|---|---|
| Verification date | 13 Dec 2026, about 13:28–14:10 IST; final re-verification after `20261214170000` the same day (§10) |
| Environment | **Production**, Supabase project `wbyzhknaqcjqqtwopupl`, PostgreSQL 17.4 |
| Connection | Supabase CLI linked project, `supabase db query --linked` (Management API, role `postgres`). No credentials are stored in this report or its files. |
| P&L objects created in production | 13 Dec 2026 07:56:17 UTC (13:26 IST), the first `pnl_audit_log` row |
| What was changed | **Nothing.** All checks were read-only catalog and data queries, apart from the authorization tests in §5. Those ran in a single block that always ends by raising an exception, so Postgres rolls everything back. See §5.1 for the one lasting trace. |
| Evidence | Exact SQL is in [`production-verification-2026-12-13/sql/`](production-verification-2026-12-13/sql/). Raw results are in [`…/results/`](production-verification-2026-12-13/results/). The results contain no user ids, names or emails. |

## Final status: **PHASE 2 COMPLETE: PASS WITH WARNINGS** (final gate, §10)

- **Database layer: PASS.** Every critical security, RLS, RPC, data-integrity and Site Ledger isolation check passed with production evidence, re-run after the corrective migration `20261214170000`.
- **W1 and W2: resolved in production** (§10.2). P&L access uses the separate keys `pnl`, `pnl.fire` and `pnl.safety`. The Finance module and every `finance.*` key grant no P&L access.
- **Still open; none is critical** (§7):
  - **W3:** you need to confirm that Admin/HOD are P&L administrators.
  - **W4:** the migration history is still unrecorded.
  - **W5:** Fire/Safety and per-site limits for key holders are tested only locally. Repeat them in production with an approved pilot account before giving those keys to employees.
- **Site Ledger browser regression (§6.2): passed.**
- **Phase 3 (frontend integration): started** in `pl-redesign`.

---

## 1. Verification SQL (`supabase/manual/finance_pnl_verification.sql`)

All 10 checks were run one at a time against production. Check 11 (access key) was added with `20261214170000`; for the final run of all 11 checks, see §10.1.

| # | Check | Result |
|---|---|---|
| 1 | All 18 `finance.pnl_*` tables exist | `ok` |
| 2 | RLS enabled on every `pnl_` table | `ok` |
| 3 | No INSERT / UPDATE / DELETE privileges for `anon`, `authenticated` or `PUBLIC` | `ok` |
| 4 | `anon` cannot read `pnl_` tables | `ok` |
| 5 | Internal helpers `pnl__*` cannot be executed by `authenticated` or `anon` | `ok` |
| 6 | Only SELECT policies on `pnl_` tables | `ok` |
| 7 | Audit log protected by its two immutability triggers | `ok` |
| 8 | Default component library seeded (6 parents, 37 children) | `ok` |
| 9 | Settings row present | `ok` |
| 10 | Site Ledger tables still present (spot check) | `ok` |

The first run gave false errors. My runner sent each multi-line query on the Windows command line, which cut it at the first line; for example, check 7 ran without its `FROM` clause. I re-ran every query from a file, which produced the results above. The database was not at fault.

## 2. Database objects

### 2.1 Production compared with the migration files

I built a reference from the 7 migration files in PGlite and pulled the same catalog inventory from production ([sql/02](production-verification-2026-12-13/sql/02_catalog_inventory.sql), [result](production-verification-2026-12-13/results/02_inventory_vs_migrations.txt)).

| Object type | Expected (files) | Production | Result |
|---|---|---|---|
| Relations (18 tables, 3 views, 2 sequences) | 23 | 23 | identical |
| Columns (types, nullability, defaults) | 225 | 225 | identical |
| Indexes (full definitions) | 51 | 51 | identical |
| Constraints (PK, FK, unique, check) | 108 | 108 | identical |
| Triggers (incl. audit and immutability) | 34 | 34 | identical |
| Functions (signature, `SECURITY DEFINER`, volatility, config, result) | 64 | 64 | identical |
| Function bodies | 64 | 64 | identical once line endings are normalised (see below) |
| Function EXECUTE privileges | 98 | 98 | identical |
| Table and view privileges | 174 | 195 | identical, plus `MAINTAIN` for `service_role` (see below) |
| RLS policies (command, roles, expression) | 18 | 18 | identical |
| View definitions | 3 | 3 | identical |
| Component library rows and settings | 43 + 1 | 43 + 1 | identical as sets (sort order differs only by collation) |

Notes:
- **Function bodies:** production stores all 64 bodies with Windows line endings (`\r\n`), so the SQL was pasted into the SQL editor from Windows. With `\r` removed, every body matches the migration files exactly ([sql/03](production-verification-2026-12-13/sql/03_function_bodies_normalised.sql)). This has no effect on behaviour.
- **`MAINTAIN`:** Postgres 17 adds this privilege; the PGlite build has no such privilege. Production gives it only to `service_role`, which already has ALL. No other privilege differs.

### 2.2 Naming and leftovers ([sql/04](production-verification-2026-12-13/sql/04_function_security.sql))

| Check | Result |
|---|---|
| `profit_loss` schema exists | **no** |
| `profit_loss` text in any function or view in the database | **0 / 0** |
| Objects in `finance` containing "pnl" without the `pnl_` prefix | **none** |
| `pnl_` tables or functions outside `finance` | **none** |
| Every new table, view, function, index, constraint, trigger and policy uses `pnl_` | **yes** (from the inventory) |

### 2.3 Object counts in production

| | Count |
|---|---|
| `finance.pnl_*` tables | 18 |
| views | 3 (`pnl_month_summary`, `pnl_component_month`, `pnl_amortization_effective`) |
| functions | 64 (46 `SECURITY DEFINER`); 33 callable `pnl_*`, 31 internal `pnl__*` |
| indexes / constraints / triggers / policies | 51 / 108 / 34 / 18 |
| P&L data rows | `pnl_component_library` 43, `pnl_settings` 1, `pnl_audit_log` 43 (the library seeding); every other P&L table 0 |

## 3. Security and RLS

### 3.1 Grants (production catalog)

- `authenticated` has **only SELECT** on every `pnl_` table and view. It has no INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER. The schema's default privileges would grant ALL, and that was correctly overridden.
- `anon` has **no** privilege on any `pnl_` table or view, and **no** EXECUTE on any `pnl_` function.
- `PUBLIC` has no EXECUTE on any `pnl_` function.
- `authenticated` can execute the 33 `pnl_*` functions and **none** of the 31 `pnl__*` helpers.
- `authenticated` and `anon` **cannot create** objects in `public` or in `finance`. So no one can plant an object that a `SECURITY DEFINER` function would pick up through its search path.

### 3.2 Function security

| Check | Result |
|---|---|
| `SECURITY DEFINER` functions | 46, all owned by `postgres` |
| …without a pinned `search_path` | **none** |
| `search_path` values used | `public, pg_temp` (some also `row_security=off`) |
| Schema-qualified references to any non-`pnl_` `finance` object | **none** |
| Unqualified references (`from / join / into / update / table`) to any `finance` object | **none** |
| P&L policies referencing a non-`pnl_` `finance` object | **none** |

### 3.3 Behaviour as real production accounts (rolled back; see §5)

One real account of each kind was picked inside the database by role or permission; no ids were printed. No production user holds the `finance.pnl` key yet. Account population: 252 profiles; 9 Super Admin; 1 Super Admin Pro; 3 Admin/HOD; 2 non-admin users with the Finance module; 1 non-admin user with a `finance.pl*` key; 0 with `finance.pnl*`.

| Requirement | Account / setup | Result |
|---|---|---|
| Super Admin has administrative access | Super Admin | sees both test sites, the contract, 26 components, the published budget, 12 summary months and 40 audit rows; can close and reopen months ✅ |
| Super Admin Pro has administrative access | Super Admin Pro | same results as Super Admin ✅ |
| Admin / HOD | Admin role | same results as Super Admin ✅ (by design, decision D4; see W3) |
| No `finance.pnl` key means no module access | user with `finance.pl` only | 0 sites / contracts / summary / library / audit rows; `pnl_has_module_access()` = false; create site PL403; save figures PL404 ✅ |
| Missing profile gets nothing | random user id with no profile | same as the row above, all 0 and refused ✅ |
| Finance module alone doesn't grant P&L | Finance-module user, no key | 0 sites / contracts / summary / audit rows; create site PL403; save figures PL404 ✅. **But** `pnl_has_module_access()` = **true**, and the user can read the **component library (43 rows) and settings** ⚠️ **W2** |
| Site-level VIEW without edit | `all_sites_view` grant | sees sites and 12 summary months; `pnl_can_edit_site` = false; save figures **PL403** ✅ |
| Site access row without the page key | site edit row only | 0 sites; `pnl_can_view_site` = false ✅ |
| Site-level EDIT | `all_sites_edit` grant | save succeeds; month close **PL403** (administrators only) ✅ |
| Fire / Safety scope enforced in the database | needs a user with the `finance.pnl.fire` / `.safety` key | **not testable in production: no such user exists** ⚠️ **W5** |
| Per-site restriction for key holders (sees granted site only) | needs a user with the `finance.pnl` key | **not testable in production** ⚠️ **W5** |
| Direct INSERT / UPDATE on `pnl_` tables | Super Admin as `authenticated` | `42501` permission denied ✅ |
| Direct DELETE on the audit log | Super Admin as `authenticated` | `42501` ✅ |
| Audit log UPDATE even by the database owner | `postgres` | `PL403` from the immutability trigger ✅ |
| Internal helpers callable | `pnl__money`, `pnl__apply_privileges` as `authenticated` | `42501` ✅ |
| Anonymous access | `anon` SELECT / RPC | `42501` / `42501` ✅ |

## 4. Site Ledger isolation

No baseline of Site Ledger's database objects or data was captured before Phase 2. Isolation was therefore established from four independent kinds of production evidence, plus a code check; nothing here relies only on naming or on PGlite.

### 4.1 Structure ([sql/06](production-verification-2026-12-13/sql/06_isolation_links_and_keys.sql))

| Check | Result |
|---|---|
| Production P&L objects identical to the migration files (§2.1); those files contain no DDL, grant or reference on any non-`pnl_` object (static test) | ✅ |
| Foreign keys from `pnl_` tables to any other table | none |
| Foreign keys from any other table to `pnl_` tables | none |
| Any non-`pnl_` object depending on a `pnl_` object (`pg_depend`) | none |
| Non-`pnl_` triggers calling `pnl_` functions | none |
| Non-`pnl_` functions whose body mentions `pnl_` | none (all schemas) |
| Non-`pnl_` policies mentioning `pnl` | none |
| P&L functions referencing Site Ledger tables | none (§3.2) |

### 4.2 Data and activity ([sql/07](production-verification-2026-12-13/sql/07_site_ledger_data_snapshot.sql), [sql/08](production-verification-2026-12-13/sql/08_site_ledger_activity.sql))

| Check | Result |
|---|---|
| Site Ledger rows with `updated_at` on or after the P&L apply time (`budget_versions`, `cost_allocations`, `expense_*_heads`, `period_entries`, `revenue_heads`, `settings`, `sites`) | **0 in every table**; latest change in any of them is 30 Nov 2026 |
| Latest `ledger_change_history.changed_at` | 28 Nov 2026 |
| Latest `period_entry_snapshots.created_at` | 30 Nov 2026 |
| Site Ledger OCC state (`pl_occ_state`) | installed 30 Nov 2026, not rolled back; unchanged |
| Site Ledger saved figures | 148 periods, 192 revenue lines, 2,649 expense lines, 30 sites; checksums recorded as the **new baseline** |

**New baseline, recorded now for future comparisons:**
- Site Ledger in `finance`: 22 tables, 2 views, 31 functions, 29 policies, 33 triggers.
- Catalog checksum `41fa52434c00baf3d3ac573497239dd1`. It covers columns, function bodies, function config, policies and table ACLs.
- Per-table row counts and content MD5s are in [results/07](production-verification-2026-12-13/results/07_site_ledger_snapshot.json).
- Grants to `authenticated` on Site Ledger tables are unchanged by P&L: Phase 2 has no statement on them, and the P&L migrations make no schema-wide grant.

### 4.3 Access keys: `finance.pl` and `finance.pnl`

| Layer | Independent? | Evidence |
|---|---|---|
| P&L database (`pnl_has_module_access`) | ✅ yes | matches `finance.pnl` exactly or `finance.pnl.%`. A `finance.pl`-only user got `false` (§3.3) |
| Frontend page gate (`canSeeSubModule`, `src/config/roles.js`) | ✅ yes | exact key match (`granted.includes(key)`); `finance.pnl` never opens the `finance.pl` page |
| **Site Ledger database (`finance.current_user_has_finance_admin`)** | ❌ **no** | It calls the shared `public.current_user_can_access_module('finance')`, which grants Finance on **any** `allowed_sub_modules` entry whose first segment is `finance` (`split_part(key, '.', 1)`). A user given `finance.pnl` would therefore be a Site Ledger finance admin in the database, able to read and write every Site Ledger site through the API, even though the Site Ledger page stays hidden. **W1** |

W1 is existing shared behaviour (today `finance.pl.fire` also grants all Site Ledger sites in the database). The P&L migrations did not cause it, and nothing was changed. It matters only once someone receives the new key, and no one has it today.

## 5. Production smoke tests

### 5.1 Method

- [sql/05](production-verification-2026-12-13/sql/05_smoke_tests_forced_rollback.sql) is one `DO` block. It sets up test data through the real P&L functions as a real Super Admin, then acts as each account type through `request.jwt.claims` and `SET LOCAL ROLE authenticated / anon`. It **always ends with `RAISE EXCEPTION`**, which carries the results out in the error message.
- Postgres therefore rolls back the entire block, so it **cannot commit**.
- **Confirmed afterwards:**
  - `pnl_sites`, `pnl_contracts`, `pnl_monthly_figures`, `pnl_access_grants`, `pnl_site_access` and `pnl_request_log` all have 0 rows;
  - `pnl_audit_log` still has 43 rows.
- **The only lasting trace:** sequences don't roll back, so the `pnl_audit_log` id counter moved from 43 to 187. The next real audit row will have id 188. The block ran 3 times (two runs had parsing problems on my side), and every run was rolled back.

### 5.2 Results ([results/05](production-verification-2026-12-13/results/05_smoke_tests.json))

| Area | Test | Result |
|---|---|---|
| Site listing / site access | Administrators see the test sites; users without access see none; site row without key sees none | ✅ (§3.3) |
| Contract retrieval | contract visible to administrators and to the `all_sites_view` user | ✅ |
| Component retrieval | default structure created: 6 parents + 20 children = 26 | ✅ |
| Budget retrieval | published version 1 visible; months use version 1 | ✅ |
| Monthly P&L summary (Apr 2026) | sale 100,000 + reimbursement 3,000 − credit note 2,000 = **revenue 101,000**; direct 55,000.50 → **profit 45,999.50**, **margin 45.5441 %** | ✅ matches the Site Ledger rules |
| Summary coverage | 12 months for an Apr 2026 – Mar 2027 contract | ✅ |
| Budget vs actual | estimated revenue 104,000 (100,000 + 5,000 − 1,000); estimated expenses 50,000; expense variance **+5,000.50** | ✅ |
| Expense breakdown (`pnl_component_month`) | Gross Salary Apr: estimate 50,000, actual 55,000.50; Uniform / PPE Jun: amortized 333.33 under "Uniform/PPE's" | ✅ |
| Amortization | 1,000 over 3 months gives **333.33 / 333.33 / 333.34**, summing exactly; August summary shows 333.34 | ✅ |
| Retry protection | same request id twice: second call `replayed = true`, same version, one row | ✅ |
| Concurrency | save with an old version: **PL409**, nothing written | ✅ |
| Validation | 3-decimal amount: **PL400** | ✅ |
| Month close: non-admin | `all_sites_edit` user: **PL403** | ✅ |
| Month close: administrator | Super Admin closes: `closed` | ✅ |
| Closed month | save into it: **PL423** | ✅ |
| Reopen | without a reason **PL400**; with a reason `open` | ✅ |

## 6. ERP regression

### 6.1 Database
- Site Ledger structure, data and activity are unchanged (§4).
- No new permission paths exist: P&L objects grant nothing on Site Ledger objects, and no Site Ledger object depends on P&L.
- Repository: `git diff` shows no changes to Site Ledger code (`src/pages/finance/SiteLedgerApp.jsx`, `site-ledger/`, `api/`, `lib/`, `constants/`) or to `supabase/config.toml`.

### 6.2 Site Ledger in the browser: **PASS**

Checked on 13 Dec 2026 (about 14:15 IST) in the local app (`localhost:5173`, connected to production) by a signed-in Super Admin. Viewing only: Save was never clicked.

| Check | Result |
|---|---|
| Site Ledger opens (`/app/accounts-finance/reports/site-ledger`) | Portfolio Overview loads with **30 active sites** and the original sections (Overview, All Sites, Site Setup, Enter Figures, Reports, Settings) ✅ |
| Portfolio figures vs production data, **Sep 2026** | UI: **17 reporting**, total revenue **₹2.76 Cr**, expenses ₹25.86 L. DB: 17 period entries, signed revenue lines **27,562,345.80**, direct expense lines 25.68 L; the rest of the expenses is Site Ledger's own spread allocation ✅ |
| Portfolio figures, **Nov 2026** | UI: 1 reporting, ₹0. DB: 1 entry, revenue 0, expenses 0 ✅ |
| Site Setup | opens read-only for Chennai Port Trust with "Edit structure", the cost-line library (102 unused) and the parent heads ✅ |
| Enter Figures, Chennai Port Trust, Sep 2026 | UI: revenue **₹25,97,553**, expense ₹0, margin 100%, **saved version 2**. DB: revenue 2,597,553.00, expenses 0.00, **revision 2** ✅ |
| Supabase requests during the session | all **200**; none failed; **none** to `pnl_` objects ✅ |
| Console errors | only a 401 and a 400 from the page load **before sign-in** (login screen); none after sign-in ✅ |
| Nothing written by the check | afterwards: `period_entries` still 148 rows, latest `updated_at` 30 Nov 2026; latest history 28 Nov; P&L tables unchanged ✅ |

The full Enter Figures save workflow was **not** run: it would write to production data. The OCC save path is covered by Site Ledger's existing tests, and the code is unchanged.

## 7. Unresolved issues, risks and recommended actions

None of these was fixed. Each needs your decision, and any database change would be a **separate, new P&L-only migration**.

| # | Severity | Finding | Recommended action |
|---|---|---|---|
| **W1** | **Closed:** `20261214170000` applied and verified (§10.2) | The shared helper `public.current_user_can_access_module('finance')` treats `finance.pnl` (any `finance.*` key) as the Finance module. Through it, Site Ledger's `current_user_has_finance_admin()` would give a `finance.pnl` user database-level access to all Site Ledger sites. Existing behaviour, not caused by Phase 2. | Choose one: **(a)** use a page key outside the `finance.` prefix for the new module (P&L-only change: `pnl_has_module_access`, `pnl_site_type_scope`, `pnl_list_access`, and the frontend gate in Phase 3); **(b)** tighten the shared helper or the Site Ledger function. This changes Site Ledger permissions and needs explicit approval. **(c)** Accept it, if every `finance.pnl` user is also meant to have Site Ledger access. |
| **W2** | **Closed:** `20261214170000` applied and verified (§10.2) | Users with the **Finance module** (`allowed_modules` contains `finance`) pass `pnl_has_module_access()`. They see no sites, figures or audit and cannot write, but can read the component library and settings. This conflicts with "Finance module access alone does not grant P&L access". | New migration redefining `finance.pnl_has_module_access()` without the `allowed_modules` clause, so access comes only from the key, an administrator role or a P&L grant. |
| W3 | Low (confirm). **Still open** | Admin/HOD role users are P&L administrators, alongside Super Admin and Super Admin Pro (approved D4 wording "administrators"). | Confirm, or restrict administrators to Super Admin / Super Admin Pro plus explicit `administer` grants. |
| W4 | Medium (operations). **Still open** (re-checked §10.3) | The 8 migrations (100000–170000) are **not recorded** in `supabase_migrations.schema_migrations` (applied through the SQL editor). A later `supabase db push` would try to run them again. They are idempotent, but `150000` drops and recreates the two views. | Record them without running them: `supabase migration repair --status applied 20261214100000 20261214110000 20261214120000 20261214130000 20261214140000 20261214150000 20261214160000 20261214170000` (you run it). |
| W5 | Medium (test gap). **Still open** (§10.3) | Fire/Safety scope (`pnl.fire` / `pnl.safety`) and per-site limits for key holders are **not tested in production**: no account holds a `pnl` key, and making a temporary one would mean writing production sign-in and permission data (§10.3). They are covered by the PGlite tests, which run the **identical** function bodies (§10.1). | With your approval, give a pilot account (or a dedicated test account you create) `pnl` + `pnl.fire`, then repeat the rolled-back scope and per-site tests. Do this before giving these keys to employees. |
| W6 | Info | `pnl_audit_log` ids 44–235 are unused (rolled-back tests). | None; ids are not business numbers. |
| W7 | Info | Function bodies stored with `\r\n` line endings. | None needed. Applying through the CLI in future keeps them identical to the files. |
| W8 | Closed | Site Ledger browser regression (§6.2) | Passed on 13 Dec 2026. |

## 8. Phase 3 readiness

| Gate | Status |
|---|---|
| All 10 verification checks `ok` | ✅ |
| Production objects identical to reviewed migrations | ✅ |
| Direct writes impossible; RPC-only writes; RLS on; internal helpers locked | ✅ |
| `SECURITY DEFINER` hygiene | ✅ |
| Administrator / no-access / no-profile / view-only / edit behaviour | ✅ |
| Financial calculations, amortization, OCC, idempotency, month close in production | ✅ |
| Site Ledger structure, data and activity unaffected | ✅ |
| Key independence at database level | ✅ W1 closed (§10.2) |
| Finance-module users excluded | ✅ W2 closed (§10.2) |
| Fire/Safety and per-site limits for key holders in production | ⚠️ W5: local tests only |
| Site Ledger browser regression | ✅ (§6.2) |

**Status: PHASE 2 COMPLETE (PASS WITH WARNINGS).**
- Phase 3 frontend work has started.
- Do not give `pnl`, `pnl.fire` or `pnl.safety` to employees until W5 is verified with an approved pilot account and W3 is confirmed.

## 9. Follow-up: W1 and W2 resolution (13 Dec 2026)

**Decision (you, 13 Dec 2026):** use a non-finance key.

**Change:** new P&L-only migration [`20261214170000_finance_pnl_access_key.sql`](../../supabase/migrations/20261214170000_finance_pnl_access_key.sql), with its rollback in `supabase/rollbacks/`. It redefines only `finance.pnl_has_module_access()`, `finance.pnl_site_type_scope()` and `finance.pnl_list_access()`. Signatures and privileges are unchanged, and no table, data, Site Ledger object or shared helper is touched.

| | Before (`finance.pnl`) | After (`pnl`) |
|---|---|---|
| P&L page key | `finance.pnl` / `finance.pnl.*` | `pnl` / `pnl.*` in `allowed_sub_modules`, or module `pnl` in `allowed_modules` |
| Fire / Safety scope keys | `finance.pnl.fire` / `.safety` | `pnl.fire` / `pnl.safety` |
| Finance module (`allowed_modules: finance`) | P&L module access (W2) | **no** P&L access |
| Site Ledger finance admin as a side effect (W1) | **yes**, through the shared `finance` prefix rule | **no** |

**Evidence (local; nothing applied to production):**
- `tests/financePnlDb.test.js` loads the Site Ledger and shared access functions **exactly as production defines them** (captured read-only into `tests/fixtures/siteLedgerProductionAccess.sql`). With those rules:
  - a `finance.pnl` user **is** a Site Ledger finance admin, which reproduces W1;
  - `pnl`, `pnl.fire` and module-`pnl` users **are not**.
- Finance-module and old-key users now get `pnl_has_module_access() = false` and see no library or settings rows.
- The `pnl` key is unused in production (0 profiles, 0 access-config rows, no function or policy refers to it). No current user loses or gains access.
- The migration rolls back on its own to the exact previous definitions (tested).
- Verification SQL gained **check 11** (access key). Run read-only on production now, it reports `OLD finance.pnl ACCESS KEY STILL ACTIVE: apply 20261214170000`, as expected before the apply.

**To finish:**
1. Apply `20261214170000` (SQL editor or CLI).
2. Run the verification SQL; all 11 checks must return `ok`.
3. Record the history (W4): `supabase migration repair --status applied 20261214100000 … 20261214170000`.

W1 and W2 close once check 11 returns `ok` in production. In Phase 3, the frontend page gate and User Management will use `pnl`, `pnl.fire` and `pnl.safety`.

## 10. Final Phase 2 gate: re-verification after `20261214170000` (13 Dec 2026)

Same method as before: read-only queries, plus one smoke block that always raises, so Postgres rolls everything back. Nothing was applied, rolled back or changed. Evidence is in `results/09`–`12` and `sql/11`.

### 10.1 Corrective migration applied; all 11 checks `ok`

| Check | Result |
|---|---|
| Verification SQL checks 1–11 | **all `ok`**. Check 11 (`access_key`) is `ok`, so the `pnl` definitions are live. |
| Catalog vs migration files 100000–170000 ([results/09](production-verification-2026-12-13/results/09_inventory_after_170000.txt)) | relations 23, columns 225, indexes 51, constraints 108, triggers 34, function EXECUTE privileges 98, policies 18, views 3: **identical**. Table privileges differ only by Postgres 17's `MAINTAIN` for `service_role`, as before. |
| Function bodies, line endings normalised ([results/10](production-verification-2026-12-13/results/10_function_bodies_after_170000.json)) | **64 / 64 identical**, including the three rewritten by 170000. Raw md5 values differ only because of CRLF (W7). |

### 10.2 W1 and W2: resolved in production

| Check | Result |
|---|---|
| Production's shared prefix rule `normalize_erp_module_key(split_part(key,'.',1))` | `pnl`, `pnl.fire`, `pnl.safety` → **`pnl`**; `finance.pnl` and `finance.pl` → `finance`. So `current_user_can_access_module('finance')`, and with it Site Ledger's `current_user_has_finance_admin()`, can never be true because of a `pnl*` key. |
| Other paths in `current_user_has_finance_admin()` | They read only role, team, `allowed_modules @> "finance"` and the no-profile fallbacks, never `allowed_sub_modules`. None depends on a `pnl` key. |
| Other database code that reads `pnl` keys | none outside `finance.pnl_*` |
| Shared functions unchanged | `current_user_can_access_module` and `current_user_has_finance_admin` are byte-identical to the §4 baseline |
| Finance-module user (real account, `allowed_modules: finance`) | `pnl_has_module_access` **false**; library **0**, settings **0**, sites, contracts, summary and audit **0**; create PL403, save PL404. Before 170000 this user had access and saw 43 library rows. |
| `finance.pl`-only user and no-profile user | false; all 0; PL403 / PL404 |
| **Whole population**: `pnl_has_module_access()` for each of the 252 production profiles | **13 true**: all 9 Super Admin, 1 Super Admin Pro and 3 Admin/HOD. **0 non-administrators.** No profile holds a `pnl` key, so no employee has P&L access. |

### 10.3 W3–W8

| # | Status | Production evidence |
|---|---|---|
| W3 | **Open (decision)** | The 3 Admin/HOD accounts are P&L administrators (population check above). Confirm or restrict. |
| W4 | **Open (you act)** | `supabase_migrations.schema_migrations` has **no** `20261214*` rows. Run the repair command in §7. Until then, avoid `supabase db push` against production. |
| W5 | **Open (needs approval)** | A temporary test profile was not used. `public.profiles.id` must reference a real `auth.users` row, and 9 triggers on `profiles` copy changes into app users, the employee master, sign-in bans, site leads and leave managers. That means writing production sign-in and permission data, which this gate does not allow, even inside a rolled-back block. **Fire/Safety and per-site limits for key holders are therefore verified only locally** (PGlite, identical function bodies). What was verified in production: a site-access row without the key gives nothing (`can_view_site` false); an all-sites-view grant reads but cannot save (PL403). |
| W6 | Info | Audit id counter now at 235 (ids 44–235 unused). Live rows still 43. |
| W7 | Info | CRLF only; bodies identical once normalised. |
| W8 | Closed | §6.2 |

### 10.4 Security, RLS, RPC, integrity and isolation re-run ([results/11](production-verification-2026-12-13/results/11_smoke_tests_after_170000.json), [results/12](production-verification-2026-12-13/results/12_security_isolation_after_170000.json))

| Area | Result |
|---|---|
| Function security | 46 `SECURITY DEFINER`, all with `search_path=public, pg_temp`, owner postgres; no references to non-pnl finance objects; no CREATE for authenticated/anon on `public` or `finance`; no `profit_loss` leftovers. **Unchanged.** |
| Administrators | SA, SAP and HOD see everything. April: revenue 101000, expenses 55000.50, profit 45999.50, margin 45.5441; estimated revenue 104000, estimated expenses 50000, variance 5000.50; 12 months; amortization 333.33 / 333.33 / 333.34. **Same as §5.** |
| RPC rules | all-sites view: reads, save PL403. All-sites edit: save ok, replay returns the same version, stale save PL409, 3 decimals PL400, non-admin close PL403, Super Admin close ok, save into closed month PL423, reopen without reason PL400, reopen with reason ok. |
| Direct access | insert, update and delete 42501; owner update of the audit log PL403; internal helpers and `pnl__apply_privileges` 42501; anon select and RPC 42501 |
| Rollback contained | afterwards P&L rows: sites 0, contracts 0, grants 0, site access 0, figures 0, request log 0, audit 43, library 43 |
| Isolation | no foreign keys, dependencies, triggers, functions or policies linking pnl and non-pnl objects; event triggers unchanged |
| Site Ledger structure | catalog md5 `41fa52434c00baf3d3ac573497239dd1`; 22 tables, 2 views, 31 functions, 29 policies, 33 triggers; grants and default ACL: **identical to the baseline** |
| Site Ledger data | all 22 tables: **identical row counts and md5 checksums to the §4.2 baseline**. period_entries 148, revenue lines 192, expense lines 2649, sites 30; latest change still 30 Nov 2026 |

### 10.5 Gate decision

All critical checks pass in production, so **Phase 2 is complete** and Phase 3 has started. Open items before **employee rollout**, not before frontend work:
- **W5:** repeat the production scope and per-site tests with an approved pilot account.
- **W3:** confirm Admin/HOD as P&L administrators.
- **W4:** run the migration-history repair.
