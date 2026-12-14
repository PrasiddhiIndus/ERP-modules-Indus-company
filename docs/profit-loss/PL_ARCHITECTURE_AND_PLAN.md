# P&L module — Phase 1: analysis, architecture and migration plan

Status: **approved 2026-12-12 (D1–D8 as recommended)**. Phase 2 (database layer) written and tested locally; nothing applied to any database.

> **Change 2026-12-13 — schema placement.** On your instruction the module no longer uses its own `profit_loss` schema. Every object now lives in the existing **`finance`** schema with the prefix **`pnl_`**:
> - tables, views and callable functions are `finance.pnl_*`;
> - internal helpers are `finance.pnl__*`, which users cannot call.
>
> Consequences:
> - No new schema has to be exposed.
> - The page key was first `finance.pnl`. Since migration `20261214170000` it is the separate key `pnl`, chosen after the production verification found that any `finance.*` key also grants Site Ledger admin.
> - Site Ledger objects are still never read, altered, granted or referenced. Tests compare every Site Ledger table, column, function, policy, trigger, grant and row before and after applying, and after rolling back.
>
> Table names in §4 are written without the prefix: `sites` means `finance.pnl_sites`.
Date: 2026-12-12 · Scope: the new P&L module (today's `pl-redesign` front end) and its own database schema.

---

## 1. Ground rules this plan is built on

| Rule | How the plan meets it |
|---|---|
| Site Ledger (production P&L) stays untouched | No file under `src/pages/finance/SiteLedgerApp.jsx`, `site-ledger/`, `api/siteLedgerStore.js`, `lib/` is edited. No Site Ledger object in `finance` is created, altered, granted, read by an RPC or referenced by a foreign key. A test (§9) fails if a migration or rollback names any `finance.` object that is not `finance.pnl_*`, or makes a schema-wide grant. |
| Separate, permanent naming | All objects in `finance` with the **`pnl_`** prefix. No object name contains *redesign, demo, prototype, temporary, v2*. |
| No old data reused or migrated | The new module starts empty. (An optional one-way import from Site Ledger can be planned later as its own approved step — not part of this work.) |
| Real backend only | Every figure on screen comes from `finance.pnl_*` tables or views. Mock data, `localStorage` persistence and simulated saves/conflicts are removed in Phase 3. |
| Shared ERP behaviour unchanged | Only *existing* shared helpers are called (read-only): `public.profiles`, `public.is_current_user_admin()`, `public.normalize_erp_role()`, `public.current_user_can_access_module()`, `public.jsonb_text_array()`. None is redefined. |

---

## 2. What exists today

### 2.1 `pl-redesign` (front end only, mock data)

Route `/app/accounts-finance/pl-redesign`, gated by the same `finance.pl` check as Site Ledger. Data lives in React state mirrored to `localStorage` (`erp_pl_redesign_prototype_v1`); there are no network calls.

| Screen | Features to keep (and back with real data) |
|---|---|
| Dashboard | Month picker, revenue / expenses / profit / margin strip, site table with totals, "Enter figures" shortcut, drafts banner |
| Sites | Search + status filter, add site, activate / deactivate, open workspace, edit setup |
| Site workspace | Contract summary strip, FY month-by-month history with Enter / Edit per month |
| Site Setup | Edit site, renew contract (new contract), contract & budget strip (editable estimated revenue), budget versions (publish, history), component hierarchy table (drag-and-drop order, Alt+↑/↓, add parent / child, rename, remove, reuse from library, estimate + remarks inline), spreads (add, pause / resume, delete) |
| Contracts & Budgets | Contract list, progress, estimate breakdown, expense to date vs budget, publish version |
| Components | Library usage across sites, retire / restore per site, add from library |
| Enter Figures | Site / FY / month, revenue · reimbursements (typed lines) · credit notes & deductions · expenses (monthly or contract-to-date), amortized costs, contract summary, save / discard, unsaved status, drafts, conflict screen |
| Budget vs Actual | Range filter, site variance table, component drill-down, CSV |
| Expense Allocation | Direct vs amortized by site and parent, spread schedule by month, CSV |
| Reports | 8 report presets with site / FY / month filters, CSV |
| Settings | Margin target / warning, demo permissions view, reset demo |

Demo-only items that will be **removed**: mock seed data, "Reset demo data", the demo user/role, "Show save-conflict screen (demo)", the simulated 550 ms save.

### 2.2 Database landscape (inspected in `supabase/migrations`, 504 files)

- Existing schemas: `public, admin_salary, billing, finance, indus_one, lms, maintenance, projects, qa, rm`.
- Site Ledger owns 22 tables in **`finance`** (`sites, user_site_access, revenue_heads, expense_parent_heads, expense_child_heads, site_expense_structure, budget_versions, budget_revenue_lines, budget_expense_lines, period_entries, revenue_entry_lines, expense_entry_lines, cost_allocations, period_entry_snapshots, period_save_requests, pl_occ_state, figure_change_history, ledger_change_history, settings, import_export_logs, bank_format_*`) and its RPCs (`apply_site_setup_batch`, `replace_period_entry_lines`, …). **All are off-limits.**
- Naming conflicts checked: no `pnl_` objects exist in any schema. A `pl_` prefix was rejected because "PL" already means *privilege leave* in this ERP (`pl_entitlement`, `admin_attendance_mark_pl_cl_sl_type`).
- `supabase/config.toml` already exposes `finance` to the API, so no configuration change is needed.
- `finance` has default privileges that give `authenticated` ALL on new tables (`20260609120000_finance_schema.sql`). Each P&L migration therefore ends with `finance.pnl__apply_privileges()`, which acts on objects named `pnl_%` only and does three things: revokes writes, enables RLS, and grants SELECT / EXECUTE as intended.
- The `maintenance` schema (2026-12-07) is the house pattern for a new module schema: revoke from `anon`, default privileges, module helper functions, idempotent files, matching rollback files, a runbook in `supabase/manual/`. This plan follows it.

### 2.3 Permissions as they work today

- Page access: `finance.pl` in `profiles.allowed_sub_modules`, plus optional scope keys `finance.pl.fire` / `finance.pl.safety` that limit P&L to those site types (enforced **only in the browser** today, using a site type stored inside a `remarks` string).
- Database: `finance.current_user_has_finance_admin()` returns true for Super Admin / Super Admin Pro, anyone with Finance module or any `finance.*` sub-module, Admin, Finance team — **and for users with no profile row**. Anyone passing it sees every site; `finance.user_site_access` only matters for users who fail it.
- Lessons kept from `docs/finance-pl/PNL_DATA_LOSS_RISK_REPORT.md`: overlapping saves, stale-tab overwrites, line-replacement deleting other users' rows, and failed saves shown as "saved". The new design closes each of these by construction (§6).

### 2.4 Test infrastructure available

`vitest`, `@electric-sql/pglite` (in-memory Postgres that runs the real migrations — already used by `tests/helpers/financePlDb.js` to test RLS via `request.jwt.claim.sub`), and a static RLS checker (`scripts/security/check-rls-policies.mjs`). No Playwright; end-to-end checks will use the in-app browser against a staging project. No `zod` / `react-query`: the plan adds **no new dependencies**.

---

## 3. Business rules (from Site Ledger's code) and where the demo differs

Source: `site-ledger/calculations/ledgerMath.js`, `siteLedgerCalcs.js`, `domain/siteLifecycle.js`, `api/siteLedgerStore.js`.

| # | Rule in Site Ledger (kept) |
|---|---|
| R1 | **Revenue** = Sale revenue + Σ reimbursement lines − Credit notes / deductions. Reimbursement types: PF, ESIC, Impact of M.W. hike on salary, NH/PH, Gratuity, Bonus, Arrears, Other (with free-text label). |
| R2 | **Expenses** for a month = Σ direct amounts entered on child components + amortized spread amounts falling in that month. Parent totals = Σ children (data is entered only on children). |
| R3 | **Amortization**: a spread of *total* over *n* months starting at month *s* contributes total ÷ n to its child component in each month *s … s+n−1*. Modes: `fixed` (n given) or `remaining` (n = months left until contract end). |
| R4 | **Profit** = Revenue − Expenses. **Margin %** = Profit ÷ Revenue × 100, and **0 when revenue ≤ 0**. |
| R5 | **Estimates are monthly amounts** per revenue line and per child component; an estimate over a period = monthly estimate × months in the period. |
| R6 | One estimate is in force for the whole contract (the version effective at contract start, else the earliest). |
| R7 | A **renewal** creates a new contract period for the same site and copies the component structure; the old one is kept read-only for history. |
| R8 | A month is **pending** when it is inside the contract window and has no saved figures. |
| R9 | Margin status: ≥ target → On target; ≥ warning → Warning; else Below warning (defaults 12 % / 8 %). |

**Differences in the demo that must not be carried over silently** (decisions D1–D3 in §10):
- The demo treats component estimates as **contract totals** divided by contract months (R5 says monthly amounts).
- The demo lets a new budget version take effect from a chosen month (R6 says one estimate for the whole contract).
- Neither system rounds amortization; the demo and Site Ledger both carry fractions of a paisa.

---

## 4. Database design — `finance.pnl_*`

All money columns are `numeric(18,2)`; percentages `numeric(6,3)`; months are `date` values constrained to the 1st of the month (`check (extract(day from x) = 1)`). Every mutable table has `created_at/by`, `updated_at/by` and `row_version integer` (optimistic concurrency).

### 4.1 Entity overview

```
settings (1 row)
component_library ─┐
                   │ (reused across sites)
sites ──< contracts ──< contract_components (parent ⟶ children, ordered)
  │           │                 │
  │           ├──< budget_versions ──< budget_revenue_lines
  │           │                    └──< budget_expense_lines ──> contract_components (child)
  │           ├──< amortization_schedules ──< amortization_installments
  │           └──< monthly_figures ──< revenue_lines
  │                               └──< expense_lines ──> contract_components (child)
  └──< site_access (user → site, view | edit)          + access_grants (user → all sites)
audit_log (append-only) · request_log (idempotency) · client_errors (failed saves)
```

### 4.2 Tables

| Table | Purpose | Key columns and constraints |
|---|---|---|
| `settings` | Margin thresholds, rounding policy | single row (`id = 1`), `target_margin_pct > warning_margin_pct >= 0` |
| `sites` | A customer site (stable across contracts) | `code` unique (case-insensitive), `name`, `client_name`, `site_type` ∈ fire, safety, shutdown, regular, `location`, `status` ∈ active, on_hold, closed; `is_active`; never hard-deleted |
| `site_access` | Which users may see / edit which sites | `(user_id, site_id)` unique, `access_level` ∈ view, edit; `granted_by/at` |
| `access_grants` | Module-wide grants that aren't per site | `user_id` unique, `scope` ∈ all_sites_view, all_sites_edit, administer |
| `component_library` | Reusable components shared by all sites | `kind` ∈ parent, child; `name` unique per kind (case-insensitive); `default_parent_id` (child → parent); `is_active` |
| `contracts` | A contract period of a site (renewal = new row) | `site_id`, `contract_no` unique per site, `start_month ≤ end_month`, `contract_value ≥ 0`, `status` ∈ draft, active, completed, terminated; `renewed_from_id`; **no two active contracts of one site may overlap** (trigger) |
| `contract_components` | The site's hierarchy for that contract | `library_component_id`, `parent_id` (null for parents), `sort_order`, `status` ∈ active, retired (+ `retired_at/by`); unique `(contract_id, library_component_id)`; a child's parent must be an active parent of the same contract (trigger) |
| `budget_versions` | Estimate versions per contract | `version_no` unique per contract, `status` ∈ draft, published, superseded, `effective_from_month` (see D2), `notes`, `published_at/by`; at most one draft per contract |
| `budget_revenue_lines` | Monthly revenue estimate | `line_type` ∈ sale, reimbursement, deduction; `monthly_amount ≥ 0`; unique per version + type |
| `budget_expense_lines` | Monthly cost estimate per child | `contract_component_id` (must be a child of the same contract), `monthly_amount ≥ 0`, `remarks` |
| `amortization_schedules` | Spreads | child `contract_component_id`, `description`, `total_amount > 0`, `start_month`, `months` 1–120, `mode` ∈ fixed, remaining, `status` ∈ active, paused, cancelled |
| `amortization_installments` | The schedule's month-by-month amounts, written by the RPC | `(schedule_id, period_month)` unique; amounts sum **exactly** to `total_amount` (see §5) |
| `monthly_figures` | One row per contract-month | **unique `(contract_id, period_month)`** — no duplicate months; month must be inside the contract window; `status` ∈ open, closed (D6); `row_version`; `saved_at/by` |
| `revenue_lines` | Actual revenue for the month | `line_type` ∈ sale, reimbursement, credit_note, deduction, other_adjustment; `reimbursement_type` (required when type = reimbursement); `label` (required for Other); `amount ≥ 0` (sign comes from type) |
| `expense_lines` | Actual direct cost per child | unique `(monthly_figure_id, contract_component_id)`; `amount ≥ 0`; component must be a child of the same contract |
| `audit_log` | Immutable history | `bigint` id, `occurred_at`, `actor_id`, `actor_name`, `action`, `entity`, `entity_id`, `site_id`, `contract_id`, `period_month`, `before jsonb`, `after jsonb`, `request_id`. Written only by triggers / RPCs. No UPDATE or DELETE for anyone (not even admins through the API). |
| `request_log` | Idempotency for retryable writes | `request_id uuid` PK, `user_id`, `operation`, `result jsonb`, `created_at` (kept 30 days) |
| `client_errors` | Failed saves and unexpected calculation errors reported by the browser | insert-only through `log_client_error()`; no personal data beyond user id; readable by administrators |

Indexes: every foreign key; `monthly_figures(contract_id, period_month)`, `(period_month)`; `amortization_installments(period_month)`; `audit_log(site_id, occurred_at desc)`, `(entity, entity_id)`; `site_access(user_id)`.

### 4.3 Read side (reports)

Views created `with (security_invoker = true)` so RLS still applies:

- `v_month_summary` — per contract-month: revenue (by line type), direct, amortized, expenses, profit, margin, estimate (from the version in force), variance.
- `v_component_month` — per contract-month-child component: estimate, direct, amortized, total.
- Report RPCs (`report_site_pnl`, `report_contract_pnl`, `report_budget_vs_actual`, `report_monthly_trend`, `report_expense_breakdown`) take a date range and optional site / contract filters, return paged rows (`limit/offset` + total count). Exports (CSV / Excel / PDF) run in the browser from these results, reusing the existing pure helper `src/pages/finance/lib/reportExport.js` (imported only, not changed).

### 4.4 Write side — every change goes through an RPC

Tables are **read-only** for `authenticated` (SELECT under RLS). All writes go through `security definer` RPCs that check permissions, validate, lock, write, audit and return the new state in **one transaction**:

| Area | RPCs |
|---|---|
| Sites & access | `create_site`, `update_site`, `set_site_active`, `grant_site_access`, `revoke_site_access` |
| Library & structure | `create_library_component`, `rename_library_component`, `add_contract_component`, `reorder_contract_components`, `retire_contract_component`, `restore_contract_component` |
| Contracts & budgets | `create_contract`, `update_contract`, `renew_contract` (copies structure + draft budget), `save_budget_draft`, `publish_budget_version` |
| Spreads | `save_amortization_schedule`, `set_amortization_status` |
| Monthly figures | `save_monthly_figures` (revenue + reimbursements + deductions + expenses in one call), `close_period`, `reopen_period` |
| Settings / ops | `update_settings`, `log_client_error` |

Every RPC takes `p_request_id uuid` (idempotency) and, for updates, `p_expected_version integer` (concurrency).

---

## 5. Financial accuracy rules (to confirm — D1–D3)

1. **Input**: amounts are entered in rupees with at most 2 decimals; more decimals are rejected (not rounded) in the form and in the RPC.
2. **Storage**: `numeric(18,2)`; never `float`.
3. **Amortization**: installment = `round(total ÷ months, 2)` half-up for each month except the last, which takes `total − Σ previous`, so the schedule sums exactly to the total. Stored in `amortization_installments`.
4. **Estimates**: monthly amounts (R5). Period estimate = Σ monthly estimate of the version in force for each month.
5. **Margin**: computed in full precision, shown to 1 decimal; 0 when revenue ≤ 0 (R4).
6. **Totals** are always sums of stored 2-decimal amounts, so screen totals, report totals and exports agree to the paisa.

---

## 6. Integrity, concurrency and reliability

| Risk | Protection |
|---|---|
| Two people edit the same month | `save_monthly_figures` locks the month row (`select … for update`), compares `p_expected_version` with `row_version`; on mismatch it changes nothing and returns `PL_CONFLICT` with who saved and when. The UI then shows both versions and lets the user reload or re-apply. **Never overwrites silently.** |
| Double click / network retry | `request_log`: a repeated `p_request_id` returns the first result without writing again. |
| Partial saves | One RPC = one transaction. Lines not sent are **not** deleted unless the payload marks the month as a full replacement *and* the version matches. |
| Duplicate months | Unique `(contract_id, period_month)`; RPC upserts the header under lock. |
| Removing a component that has history | Components are **retired**, never deleted; FKs from figures / budgets keep history intact; retired components still appear in months that have figures. |
| Editing closed months | `closed` months reject writes; reopening needs an administrator and a reason (audited). (D6) |
| Stale structure | Structure edits also carry `p_expected_version` on the contract. |
| Lost work on navigation / expiry | Unsaved changes prompt (already built); drafts kept in `sessionStorage` per user + site + month as **local working copies only** (never shown as saved); on session expiry the save is held and retried after re-login. |
| Observability | Failed saves and unexpected calculation errors are recorded in `client_errors` with an error code, operation and request id (no amounts, no tokens); messages shown to users say what to do next ("Someone saved this month at 14:02 — reload to see their changes"). |

---

## 7. Security model (RLS) — decision D4

Helper functions `finance.pnl_*` (all `stable security definer`, `search_path` pinned, `EXECUTE` to `authenticated` only):

- `is_administrator()` — Super Admin, Super Admin Pro (via `public.is_current_user_admin()`), Admin role, or an `administer` grant. Sees and edits everything, manages settings, library, access, period close / reopen.
- `has_module_access()` — the user holds the P&L page key (D5) or is an administrator. **No "missing profile = allowed" fallback** (Site Ledger's fallback is not copied).
- `can_view_site(site_id)` / `can_edit_site(site_id)` — administrator, or an `all_sites_*` grant, or a `site_access` row; **and** the Fire / Safety scope keys, now enforced in the database against `sites.site_type`.

Policies: SELECT on every table is `can_view_site(<row's site>)` (or `has_module_access()` for the library and settings). No INSERT / UPDATE / DELETE policies at all — writes are only possible through the RPCs, which call `can_edit_site` / `is_administrator` themselves. `audit_log`, `request_log` and `client_errors` have no write path except the RPCs. `anon` has no access to the schema. The existing static RLS check (`scripts/security/check-rls-policies.mjs`) must pass on the new files.

---

## 8. Front-end architecture (inside `src/pages/finance/pl-redesign/`)

```
pl-redesign/
  domain/      calculations.js  rounding.js  periods.js  validation.js  types.js (JSDoc typedefs)
  api/         client.js (supabase.schema('finance') on pnl_ objects, error mapping, retry, request ids)
               sites.js  contracts.js  components.js  budgets.js  figures.js  reports.js  access.js
  state/       cache.js (per-key cache with explicit invalidation after each write)
               useResource.js (loading / error / retry / refresh)
  views/       existing screens, rewired to the api layer
  ui.jsx, modals.jsx, plRedesign.css   (kept; mock-only bits removed)
```

- **One calculation layer**: `domain/calculations.js` holds R1–R9 for live (unsaved) form totals. Persisted totals come from the SQL views. A parity test runs the same fixtures through both and requires identical results, so the two cannot drift.
- Screens never call Supabase directly; they use `api/*`, which returns typed results or a typed error (`validation`, `conflict`, `forbidden`, `not_found`, `network`, `session_expired`, `unexpected`).
- Loading skeletons, empty states ("No sites yet — Add site"), inline validation (already built), retry buttons on failures, and the save status indicator driven by real responses.
- Large tables (reports, audit history) are paginated server-side.

---

## 9. Testing plan

| Layer | Tests |
|---|---|
| Domain (vitest) | Revenue / expense / profit / margin rules R1–R9, rounding and amortization remainder, monthly vs period estimates, parent = Σ children, budget version in force per month |
| Database (vitest + PGlite running the new migrations) | Constraints (negative amounts, bad months, duplicate months, overlapping contracts, child under wrong parent), RLS per role (administrator, all-sites user, site user, Fire-only user, outsider, no-profile user), `save_monthly_figures` atomicity, version conflict, idempotent retry, closed periods, retire / restore keeps history, audit rows written and not editable, installments sum to total |
| Isolation | Static test: migrations and rollbacks only create / alter / drop `finance.pnl_*`, with no schema-wide grants. Catalog snapshot test: Site Ledger is identical after applying and after a full rollback. Site Ledger test suite still shows only its 12 pre-existing failures |
| API layer | Error mapping, retry with the same request id, session-expiry handling, cache invalidation |
| Parity | JS domain vs SQL views on shared fixtures |
| End-to-end (in-app browser, staging project) | Create site → contract → components → budget → publish → enter figures → conflict from a second session → reports → export; permission checks with two test users |

---

## 10. Decisions needed before Phase 2

Recommended option first.

| # | Question | Recommendation | Alternative |
|---|---|---|---|
| D1 | Are estimates monthly amounts or contract totals? | **Monthly** — same as Site Ledger (R5) | Contract totals ÷ months (demo) |
| D2 | Can a budget version take effect part-way through a contract? | **Yes**: each month uses the latest published version effective on or before it (needed for real "multiple budget versions"); a contract with one version behaves exactly like Site Ledger | Keep R6: one estimate for the whole contract, versions are history only |
| D3 | Round amortization to the paisa with the remainder in the last month? | **Yes** (§5.3) — totals then reconcile exactly | Keep unrounded total ÷ months |
| D4 | Who sees which sites? | **Administrators see all; others see only sites granted to them** (per site, or "all sites" grant); Fire / Safety scope enforced in the database | Copy Site Ledger: anyone with Finance access sees every site |
| D5 | Page key and address | **Separate key `pnl`** (scope keys `pnl.fire` / `pnl.safety`), outside `finance.` so it never grants Site Ledger access (changed 2026-12-13, migration 20261214170000; first used `finance.pnl`), route `/app/accounts-finance/profit-loss`, sidebar "P&L (New)" — lets you pilot with chosen users; Site Ledger's `finance.pl` is untouched | Keep `finance.pl` and the current `/pl-redesign` address |
| D6 | Approval workflow? | **No multi-step approval** (Site Ledger has none in use); add **month close / reopen** by administrators, with reason, audited | Draft → Submitted → Approved per month |
| D7 | Attachments | **Defer** (not used by today's process); schema leaves room | Add now (private storage bucket + table) |
| D8 | Data | **Start empty** | Plan a one-way import from Site Ledger as a later, separate step |

---

## 11. Migration plan (Phase 2)

New, idempotent files; each has a matching `supabase/rollbacks/<name>_down.sql` that drops only `finance.pnl_*` objects. **Applied by you** on staging first, then production (same practice as the Maintenance schema).

| Order | File (proposed) | Creates |
|---|---|---|
| 1 | `20261214100000_finance_pnl_foundation.sql` | privilege helper, access helpers, `settings`, `audit_log`, `request_log`, `client_errors`, audit trigger function |
| 2 | `20261214110000_finance_pnl_sites_contracts_components.sql` | `sites`, `site_access`, `access_grants`, `component_library`, `contracts`, `contract_components`, integrity triggers |
| 3 | `20261214120000_finance_pnl_budgets_amortization.sql` | `budget_versions`, budget lines, `amortization_schedules`, `amortization_installments` |
| 4 | `20261214130000_finance_pnl_monthly_figures.sql` | `monthly_figures`, `revenue_lines`, `expense_lines` |
| 5 | `20261214140000_finance_pnl_write_rpcs.sql` | all write RPCs (§4.4) + default component library |
| 6 | `20261214150000_finance_pnl_reporting.sql` | `pnl_month_summary`, `pnl_component_month` views (paged via PostgREST), `pnl_list_access()` |
| 7 | `20261214160000_finance_pnl_rls.sql` | RLS enable + SELECT policies, grants, `notify pgrst, 'reload schema'` |

Plus `supabase/manual/finance_pnl_runbook.md` (order, staging-first checklist, access setup, rollback) and `supabase/manual/finance_pnl_verification.sql` (10 read-only checks).

Before each file is written, an isolation check confirms every `create / alter / grant / drop` targets `finance.pnl_*` only.

---

## 12. Phase plan and sign-off points

| Phase | Output | Sign-off |
|---|---|---|
| 1 (this document) | Analysis, design, decisions | **You approve D1–D8** |
| 2 | Migrations + rollbacks + runbook + PGlite tests, run locally only | You apply on **staging** |
| 3 | Front end on real data; mock data and `localStorage` removed; new route / key | Review on staging |
| 4 | Full test run, end-to-end on staging, isolation re-check, Site Ledger regression | You approve production |
| 5 | Schema, calculations, permissions, API and deployment docs; test results | — |

Nothing is applied to any database by me; nothing is committed without your go-ahead.

---

## 13. Phase 3 progress (started 13 Dec 2026)

Phase 2 was closed by the production gate (`PRODUCTION_PHASE2_VERIFICATION.md` §10).

**Done: API layer** (`src/pages/finance/pl-redesign/api/`).
- `client.js`:
  - every write is an RPC with a request id; a retry reuses the same id, so a lost response replays instead of writing twice;
  - only network failures are retried;
  - errors are typed: `validation` (with its field), `forbidden`, `not_found`, `conflict`, `closed`, `session_expired`, `network`, `unexpected`;
  - raw database messages are never shown to users;
  - unexpected errors are reported to `pnl_client_errors` (switched off in the read-only API: that report is an insert);
  - only `finance.pnl_*` relations can be read.
- `pnlApi.js`: access, settings, sites, library, contracts, components, budgets, amortization, figures and reports, one function per backend operation.
- Tests (`tests/financePnlApi.test.js`, 11 tests): the API runs against the real migrations in PGlite through a supabase-js-shaped adapter, as signed-in test users with RLS on. They cover:
  - the full flow from site to reports;
  - error kinds;
  - a lost response saving exactly once;
  - retry limits;
  - closed months;
  - per-site access and the Fire scope.

**Numbers:** PostgREST returns `numeric` as JSON numbers (PGlite as text). Screens always convert with `Number()`, and totals shown come from the views.

**Done: all 11 screens wired, read-only (testing phase)**

There is no staging project. The screens read production through the read-only API, and every write is switched off.

- **Read-only API** (`api/readApi.js`, `createPnlReadApi`):
  - exposes only the read functions;
  - it is frozen;
  - it may call only `pnl_has_module_access`, `pnl_is_administrator`, `pnl_can_create_sites`, `pnl_site_type_scope`, `pnl_can_edit_site` and `pnl_month_totals`, plus selects on `finance.pnl_*`;
  - client error logging is off.
- **Snapshot loader** (`loadPnlSnapshot`):
  - reads everything the user may see in one pass;
  - all lists are paged (`selectAll`, `.range()`, 1000 rows a page), so PostgREST `max-rows` cannot cut results short;
  - users without access read nothing but `access.me()`.
- **Screen model** (`liveModel.js`, `toViewModel`). Backend rows become the screen state:
  - one contract = one screen record (renewals = versions of a site);
  - estimates per month come from the budget version in force, using `pnl_month_summary.budget_version_id`;
  - amortization comes from `pnl_amortization_effective`;
  - a retired component stays visible while it still carries amounts;
  - no value is invented.
- **Frozen data:** the loaded data is frozen (`deepFreeze`). The app shell lets screens change only screen state (view, filters, selection). An attempt to change data is refused with a read-only notice.
- **`calc.js`** now uses the backend's per-month values when present:
  - `monthEstimates`, `compMonthEstimate`, `spreadAmountFor`;
  - the effective spread budget.
- **Corrected calculations:** Budget vs Actual, Contracts and the Reports BvA preset use each month's estimate, not the contract average. The Reports BvA preset also now counts amortized cost and only months with figures.
- **UI:**
  - "Read-only · Testing" tag in the header and a striped banner on every page;
  - every create, edit, save, delete, close, reopen, pause, retire and publish control is disabled, with a tooltip;
  - amounts show as values, not inputs;
  - monthly drafts, the simulated conflict, the simulated save and the demo reset are gone from the screens;
  - "Enter Figures" is now "Monthly Figures";
  - its header shows the month's stored status (Open/Closed, saved at/by, revision);
  - Settings shows the stored margins and the user's real P&L access;
  - only the budget version history modal (view-only) opens.
- **Page gate and User Management:** not changed (approval needed). Users with page access but no `pnl` key see "You do not have P&L access".

**Tests** (PGlite, real migrations, signed-in test users; 69 P&L tests in total):
- `tests/financePnlScreens.test.js` (8 tests):
  - the read-only API has no write function;
  - loading calls only read functions;
  - a failed read is not logged to the database;
  - **every contract-month's screen figures equal `pnl_month_summary` and `pnl_component_month`** (revenue, direct, amortized, profit, monthly estimates, contract-to-date);
  - versions, spreads (rounding, pause), retired components, closed months and renewals all reach the screens;
  - paging with 3 rows a page gives identical screens;
  - Fire scope, per-site access and no-access users;
  - the model is frozen.
- `tests/financePnlScreensRender.test.jsx` (11 tests):
  - renders all 11 screens (every Reports preset) with backend data;
  - asserts every write control is disabled and no amount, checkbox or type field is editable.
- Write workflows are written only inside PGlite, through the full API: the fixture in `tests/helpers/pnlScreenFixture.js`, plus `tests/financePnlApi.test.js`.
- **Test-helper fix:** PGlite calls made in parallel used to interleave their transactions; `asUser` now runs them one after another. The test adapter also returns dates as strings, as PostgREST does.

**Missing backend capabilities (reported, not worked around):**
1. **No server-side drafts for monthly figures.** The demo kept local drafts; the backend saves a month directly. Decide whether drafts are needed before writes are switched on.
2. **No single "estimated revenue" per contract.** The backend stores monthly revenue estimates (sale, reimbursement, credit note) per budget version. The screen shows the sum and cannot edit it in place as the demo did.
3. **No "Draft" status for a site.** Only contracts have draft; the screen shows a draft contract as "Draft".
4. **Component remarks belong to a budget version's expense line, not the component.** The screen shows the latest published version's remarks.
5. **No aggregated portfolio endpoint.** The screens read every row the user can see and calculate in the browser. This is fine at today's volume (production has 0 P&L rows); a summary RPC or per-FY loading will be needed at scale.
6. **The user's display name is not available from the P&L API.** The header shows role and scope instead.
7. **No change-history read API for screens.** `pnl_audit_log` is not shown anywhere yet.

**Done (13 Dec 2026, later the same day): write workflows on every screen, switched off.**
- `config.js` reads `VITE_PNL_WRITES_ENABLED` (default off). Off: the page is exactly the read-only page above. On: `actions.js` (one action per workflow, through `createPnlApi`) and `ctx.perform` (busy/duplicate guard, success toast, reload, conflict dialog, field errors).
- Forms in `modals.jsx`, client checks in `validation.js` (amounts ≤ 2 decimals, codes, months, margins); the database checks everything again.
- `mockData.js` deleted; month labels and statuses now live in `calc.js` / `liveModel.js`; no `localStorage` left.
- Edit rights: administrators and all-sites-edit users without per-site calls; others only for sites with an edit row (test proves equality with `pnl_can_edit_site`).
- Page gate for the `pnl` keys: applied on approval (13 Dec 2026); kept as a patch in `docs/profit-loss/page-gate/`.
- Full report, tests and deferred real-Supabase checks: **`PHASE3_IMPLEMENTATION_AND_VERIFICATION.md`**.

**Concurrency / data-integrity audit (13 Dec 2026):** `PNL_CONCURRENCY_AUDIT.md`. Critical/High defects fixed in code; migration `20261214180000_finance_pnl_component_lifecycle.sql` (component restore / re-add) written, **not applied**.

**Next (each needs approval):**
1. Apply `20261214180000` (you), then run the deferred end-to-end checks (report §7) on a non-production Supabase project.
2. Then set `VITE_PNL_WRITES_ENABLED=true` for the build that should write, and grant `pnl` keys to pilot users.
