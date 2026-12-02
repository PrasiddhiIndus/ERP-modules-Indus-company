# Staging Finance Schema Bootstrap — Execution Review Package

**Source of truth:** [`PNL_STAGING_FINANCE_SCHEMA_BOOTSTRAP_PLAN.md`](./PNL_STAGING_FINANCE_SCHEMA_BOOTSTRAP_PLAN.md)  
**Target:** `qpxytpicoledzeekpfjj` (`indus-erp-staging`) only  
**RC:** `PNL-RC-2026-11-27` (frozen — untouched)  
**Date:** 2026-11-27  
**Mode:** Review only — **no SQL, migrations, seeds, or DB changes executed**

| Gate | Status |
|------|--------|
| Production (`wbyzhknaqcjqqtwopupl`) | Not used |
| Retired staging (`xjzhlbpgnpcmbdlufhwo`) | Not used |
| Phase 3 (`20261127140000_…`) | **Excluded** |
| Feature flags | Remain **OFF** |
| App / RC code changes | None |
| This package authorizes execution | **No — awaiting approval** |

---

## 1. Exact nine execution steps (in order)

Pre-gate (already done once; re-run before Step 1):

| Pre | Action | Expected |
|-----|--------|----------|
| 0 | `node scripts/finance-pl/phase31-staging-validate.mjs` | Identity OK; ref = confirm = URL host = `qpxytpicoledzeekpfjj`; `finance.sites` may still FAIL until Step 3–5 |

| Step | Action | Exact artifacts |
|-----:|--------|-----------------|
| **1** | Auth + profiles baseline | `supabase/staging_bootstrap.sql` *(header still names retired project — content is reused; run only against `qpxytpicoledzeekpfjj`)* |
| **2** | Module / sub-module access helpers + hard deps | See §2 Step 2 file list (ordered) |
| **3** | Finance core chain 1→7 | Seven migrations in §2 Step 3 |
| **4** | Expose schemas in Dashboard API settings | At least `public`, `finance` |
| **5** | Reload PostgREST schema cache | `NOTIFY pgrst, 'reload schema';` (or Dashboard reload) |
| **6** | Verify objects | Finance/core rows of `supabase/staging_verify_all_modules.sql` + RPC presence queries (§7) |
| **7** | Create staging test users | Auth Dashboard + `profiles`; optional adapted `staging_super_admin.sql` (change email; **do not** target retired project) |
| **8** | Seed anonymized finance data | Synthetic FK-ordered inserts per plan §D (not Phase 3 seed packs) |
| **9** | Pre–Phase-3 checklist | Plan §E (E1–E12) all PASS; then **stop** |

**After Step 9:** Stop. Do **not** apply Phase 3. Await separate authorization.

**Explicitly not in these nine steps:** `staging_schema_grants.sql`, Phase 3 migration/rollback, Phase 3.1 write packs, feature-flag enablement, production contact.

---

## 2. Every SQL file / migration that will be executed

### Step 1

| # | Path |
|---|------|
| 1 | `supabase/staging_bootstrap.sql` |

### Step 2 (dependency-safe order)

| # | Path | Notes |
|---|------|-------|
| 2a | **Stub DDL** — `CREATE TABLE IF NOT EXISTS public.admin_ifsp_employee_master (…)` | Required before 2b. Minimal definition from early block of `supabase/all_migrations.sql` (lines ~94–136). Not a numbered Site Ledger migration; without it, P2 fails. |
| 2b | `supabase/migrations/20260525104000_module_scoped_admin_employee_access.sql` | Creates `current_user_can_access_module`; policies on employee master |
| 2c | `supabase/migrations/20260610180000_fix_norm_emp_code.sql` | Required so P3 sync function can run safely at runtime |
| 2d | `supabase/migrations/20260609200000_fix_profiles_employee_code_sync.sql` | Profiles ↔ auth/employee sync helpers + triggers |
| 2e | `supabase/migrations/20260729140000_profiles_allowed_sub_modules.sql` | `profiles.allowed_sub_modules` |
| 2f | `supabase/migrations/20260831150000_role_based_admin_hr_access_align.sql` | Production-aligned `normalize_erp_role` / module helpers |

### Step 3 (finance core — timestamp order)

| # | Path |
|---|------|
| 3.1 | `supabase/migrations/20260609120000_finance_schema.sql` |
| 3.2 | `supabase/migrations/20260609130000_finance_siteledger_columns.sql` |
| 3.3 | `supabase/migrations/20260807140000_finance_atomic_replace_lines.sql` |
| 3.4 | `supabase/migrations/20260917100000_finance_rls_allowed_sub_modules.sql` |
| 3.5 | `supabase/migrations/20260921160000_finance_super_admin_rls_access.sql` |
| 3.6 | `supabase/migrations/20261114170000_finance_site_ledger_load_indexes.sql` |
| 3.7 | `supabase/migrations/20261123150000_finance_site_ledger_change_history_guard.sql` |

### Step 5 (SQL notify only)

| # | Statement |
|---|-----------|
| 5 | `NOTIFY pgrst, 'reload schema';` |

### Step 6 (read-only verify)

| # | Path |
|---|------|
| 6 | `supabase/staging_verify_all_modules.sql` — interpret **finance + core** rows only; other modules **MISSING** is expected on finance-minimal bootstrap |

### Step 7 (optional profile elevate)

| # | Path |
|---|------|
| 7 | Adapted `supabase/staging_super_admin.sql` (replace email; confirm project is `qpxytpicoledzeekpfjj`) |

### Step 8

Synthetic seed SQL (operator-authored or future approved seed file). **Not** executed in this review. Template patterns: plan §D + `supabase/finance_pl_phase31_staging_anonymize.sql` (patterns only; anonymize file itself is deferred for Phase 3.1).

### Steps 4, 9

Dashboard / checklist — no migration files.

### Total countable SQL artifacts if approved

**13 migration/script files** (1 + 2a stub + 5 public migrations + 7 finance) **+** NOTIFY **+** verify query **+** optional super_admin update **+** seed.

---

## 3. Destructive SQL, DROP/TRUNCATE, policy & permission changes

### 3.1 TRUNCATE / DROP TABLE

| Operation | In bootstrap package? |
|-----------|------------------------|
| `TRUNCATE` | **None** in Steps 1–9 artifacts |
| `DROP TABLE` | **None** in Steps 1–9 artifacts |

(Phase 3 rollback contains `DROP TABLE IF EXISTS finance.period_save_requests` — **not in this package**.)

### 3.2 Idempotent DROP (safe re-run patterns)

| Artifact | What drops |
|----------|------------|
| `staging_bootstrap.sql` | `DROP POLICY IF EXISTS` on `profiles` / app access; `DROP TRIGGER IF EXISTS`; `DROP INDEX IF EXISTS` |
| Finance core #1, #5, #6 | `DROP POLICY IF EXISTS finance_%_admin` then recreate |
| Finance core #7 | `DROP TRIGGER IF EXISTS ledger_change_history` on listed tables; `DROP POLICY IF EXISTS ledger_change_history_read` |
| P2 / P3 | `DROP POLICY IF EXISTS` on employee master; `DROP TRIGGER IF EXISTS` / `DROP FUNCTION IF EXISTS` for old sync names |

These are **not** data wipes; they replace policies/triggers/functions.

### 3.3 Runtime DELETE inside RPC bodies (migration defines; does not execute deletes)

| Migration | DELETE at runtime when RPC called |
|-----------|-----------------------------------|
| `20260807140000_…` | `replace_site_structure` / `replace_budget_lines` / `replace_period_entry_lines` delete then re-insert lines |
| After `20261123150000_…` | `replace_site_structure` **refuses** deletes of missing structure rows (upsert-only) |

Applying the migration does **not** delete existing business rows by itself.

### 3.4 Policy changes (RLS)

| Step | Change |
|------|--------|
| 1 | Enables RLS on `profiles`, `erp_app_access_config`; creates own/admin read-write policies |
| 2b | Enables RLS + module-scoped policies on `admin_ifsp_employee_master` |
| 3.1 | Enables RLS on all finance tables; admin + manager site-scoped policies |
| 3.5 / 3.6 | Recreates finance admin policies (InitPlan-safe in #6) |
| 3.7 | RLS on `ledger_change_history` — SELECT for authenticated; revoke broader access |

### 3.5 Permission / GRANT changes

| Step | Grants |
|------|--------|
| 1 | `USAGE` on `public`; table/sequence/function grants to `anon` / `authenticated` / `service_role` as in bootstrap |
| 3.1 | `USAGE` on `finance`; `ALL` on finance tables/sequences to `authenticated`, `service_role` |
| 3.3 | `GRANT EXECUTE` on three `replace_*` RPCs |
| 3.5 | Reasserts schema/table/sequence grants + `EXECUTE` on finance RLS helpers |
| 3.7 | `REVOKE ALL` on history capture fn from public/anon/authenticated; `REVOKE ALL` on history table from anon/authenticated; `GRANT SELECT` history to authenticated |

### 3.6 Explicitly excluded (would be destructive / invalid for RLS fidelity)

| File | Why excluded |
|------|--------------|
| `supabase/staging_schema_grants.sql` | Opens RLS with `USING (true)` / `WITH CHECK (true)`; labeled for retired project — **do not run** for production-like Phase 3.1 |
| `20261127140000_finance_period_concurrency_atomic.sql` | Phase 3 |
| `…atomic.rollback.sql` | Phase 3 rollback |

### 3.7 Data-dependent / header caution

| Risk | Mitigation |
|------|------------|
| `staging_bootstrap.sql` / `staging_super_admin.sql` / verify scripts still **comment-header** retired ref | Operator must confirm target URL/ref = `qpxytpicoledzeekpfjj` before paste |
| P2 without employee master table | Fail hard → Step 2a stub first |
| Full `staging_verify_all_modules.sql` | Many non-finance `MISSING` expected; do not treat as bootstrap failure |

---

## 4. Dependency and migration ordering verification

```
auth.users (platform)
    → Step 1: public.profiles, is_current_user_admin, erp_app_access_config
        → Step 2a: admin_ifsp_employee_master stub
            → Step 2b: current_user_can_access_module (+ employee RLS)
                → Step 2c: norm_emp_code
                    → Step 2d: profile employee_code sync (needs profiles + optional master)
                        → Step 2e: allowed_sub_modules column
                            → Step 2f: normalize_erp_role / production-aligned module helpers
                                → Step 3.1 finance schema (needs profiles + auth.uid for RLS helpers)
                                    → 3.2 columns
                                        → 3.3 replace_* RPCs
                                            → 3.4 admin helper uses allowed_sub_modules + can_access_module
                                                → 3.5 super_admin path + GRANTs + policy recreate
                                                    → 3.6 indexes + InitPlan policies
                                                        → 3.7 change history + upsert-only structure
                                                            → Step 4 expose finance
                                                                → Step 5 reload
                                                                    → Steps 6–9
```

| Check | Result |
|-------|--------|
| Finance timestamps 1→7 ascending | **PASS** |
| Public helpers before finance #4/#5 | **PASS** (Step 2 before Step 3) |
| Phase 3 after #7 chronologically but **excluded** | **PASS** (intentionally omitted) |
| Optional `20260626130000_database_performance_indexes.sql` | **Not in nine steps** (skip; #6 indexes suffice) |
| Adjacent finance\* PO/bank migrations | **Not in nine steps** |

---

## 5. Phase 3 exclusion confirmation

| Artifact | Included in Steps 1–9? |
|----------|------------------------|
| `20261127140000_finance_period_concurrency_atomic.sql` | **No** |
| `20261127140000_finance_period_concurrency_atomic.rollback.sql` | **No** |
| `supabase/finance_pl_phase31_staging_tests.sql` | **No** |
| Objects: `period_entries.revision`, `sites.setup_revision`, `period_save_requests`, `save_period_entry_atomic`, `apply_site_structure_diff` | Must remain **absent** after Step 9 |

---

## 6. Production credentials / endpoints confirmation

| Guard | Confirmation |
|-------|--------------|
| Target project | `qpxytpicoledzeekpfjj` only |
| Secrets file when executing later | `.env.server.staging` only (`STAGING_*` keys) |
| Validator | Refuses `wbyzhknaqcjqqtwopupl`, refuses `xjzhlbpgnpcmbdlufhwo`, refuses `SUPABASE_URL` / `VITE_SUPABASE_URL` / `.env` fallback |
| Production service_role | **Not used** |
| Production Dashboard / DB URL | **Not used** |
| This review session | **No connection / no SQL executed** |

---

## 7. Expected validation results after each step

| After | Expected result |
|------:|-----------------|
| **0** | Identity OK; exit may still be non-zero while `finance` missing |
| **1** | `to_regclass('public.profiles')` OK; `is_current_user_admin()` exists; no finance yet |
| **2** | `current_user_can_access_module`, `normalize_erp_role`, `profiles.allowed_sub_modules` exist; `admin_ifsp_employee_master` exists (stub OK) |
| **3.1** | Schema `finance` exists; core tables present; settings seed row(s); RLS enabled |
| **3.2** | Contract / `is_custom` / `external_id` columns present |
| **3.3** | `replace_site_structure`, `replace_budget_lines`, `replace_period_entry_lines` exist |
| **3.4–3.5** | Admin helper resolves with module/sub-module + super_admin path; EXECUTE grants present |
| **3.6** | Load indexes exist; admin policies use `(SELECT finance.current_user_has_finance_admin())` |
| **3.7** | `ledger_change_history` + triggers; `replace_site_structure` upsert-only semantics |
| **4** | Dashboard Exposed schemas includes `finance` |
| **5** | PostgREST accepts `finance.*` (no `Invalid schema: finance`) |
| **6** | Finance + core verify rows **OK**; other modules may be **MISSING** |
| **7** | At least one admin and one restricted test user in Auth + profiles |
| **8** | FK-valid synthetic sites/periods/lines; baseline counts + `sum(amount)` recorded |
| **9** | Plan §E E1–E12 PASS; validator: `finance.sites` probe **PASS**; `save_period_entry_atomic` **missing** → exit **3** (expected until Phase 3) |

---

## 8. Approval gate

**Ready for operator approval to execute Steps 1–9 on `qpxytpicoledzeekpfjj` only.**

Not approved by this document:

- Any SQL execution  
- Phase 3 apply  
- Feature flags  
- Production access  
- `staging_schema_grants.sql`

**Stop — present for approval.**
