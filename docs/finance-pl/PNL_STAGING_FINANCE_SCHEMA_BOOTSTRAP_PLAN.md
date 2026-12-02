# Staging Finance Schema Bootstrap Plan (Pre–Phase 3)

**Target staging project:** `qpxytpicoledzeekpfjj` (`indus-erp-staging`)  
**RC baseline:** `PNL-RC-2026-11-27` (frozen — not modified by this plan)  
**Date:** 2026-11-27  
**Mode:** READ-ONLY audit + execution plan only  
**This document does not authorize or execute any SQL.**

| Constraint | Status |
|------------|--------|
| Application code changes | None |
| Phase 3 migration (`20261127140000_…`) | **Excluded** until separate authorization |
| Feature flags | Remain **OFF** |
| Production (`wbyzhknaqcjqqtwopupl`) | Not used |
| Retired staging (`xjzhlbpgnpcmbdlufhwo`) | Not used |
| Secrets | Use local `.env.server.staging` only when executing later |

**Identity (already PASSED):** ref = confirm = URL host = `qpxytpicoledzeekpfjj`.

---

## A. Migration dependency inventory

### A.1 Site Ledger / P&L finance core (required)

Apply in timestamp order. Source of truth: `supabase/migrations/`.

| Order | Migration file | Purpose |
|------:|----------------|---------|
| 1 | `20260609120000_finance_schema.sql` | Creates `finance` schema; tables; helpers; views; RLS; grants |
| 2 | `20260609130000_finance_siteledger_columns.sql` | Contract period fields; `is_custom`; budget/allocation `external_id` |
| 3 | `20260807140000_finance_atomic_replace_lines.sql` | `replace_site_structure`, `replace_budget_lines`, `replace_period_entry_lines` |
| 4 | `20260917100000_finance_rls_allowed_sub_modules.sql` | Finance admin helper respects module / sub-module access |
| 5 | `20260921160000_finance_super_admin_rls_access.sql` | Super-admin + module helpers; reasserts admin policies; EXECUTE grants |
| 6 | `20261114170000_finance_site_ledger_load_indexes.sql` | Load/paging indexes; InitPlan-safe admin policies; `ANALYZE` |
| 7 | `20261123150000_finance_site_ledger_change_history_guard.sql` | `ledger_change_history` + triggers; structure replace becomes upsert-only |

### A.2 Explicitly excluded until authorized

| File | Reason |
|------|--------|
| `20261127140000_finance_period_concurrency_atomic.sql` | Phase 3 OCC/atomic — **do not apply** in this bootstrap |
| `…atomic.rollback.sql` | Paired rollback only after Phase 3 has been applied |

### A.3 Public / auth prerequisites (required for faithful RLS)

Finance helpers read `public.profiles` and (after core #4/#5) module-access helpers.

| Order | Migration / artifact | Purpose |
|------:|----------------------|---------|
| P0 | Supabase Auth (`auth.users`) | Built-in; required for `auth.uid()` |
| P1 | `supabase/staging_bootstrap.sql` | `public.profiles`, `is_current_user_admin`, login triggers, module catalogue |
| P2 | `20260525104000_module_scoped_admin_employee_access.sql` | Early `current_user_can_access_module` lineage |
| P3 | `20260609200000_fix_profiles_employee_code_sync.sql` | Profiles sync (as present in history) |
| P4 | `20260729140000_profiles_allowed_sub_modules.sql` | `profiles.allowed_sub_modules` |
| P5 | `20260831150000_role_based_admin_hr_access_align.sql` | `normalize_erp_role`, module helpers (production-aligned) |

> If a full ERP `all_migrations.sql` path is used instead, these are included automatically. For a **finance-minimal** bootstrap, apply P1 then P2–P5 (or equivalent latest definitions) **before** finance core #4–#5.

### A.4 Adjacent “finance*” migrations — NOT required for Site Ledger P&L

| Migration | Why optional for Phase 3.1 Site Ledger |
|-----------|----------------------------------------|
| `20261022120000_finance_bank_format.sql` | Payroll bank sheets |
| `20261012190000_iev_oc_finance_oc_no.sql` | PO At Glance / OC (public) |
| `20261102140000_finance_master_po_at_glance.sql` | Master PO At Glance |
| `20261102170000_finance_master_po_at_glance_access.sql` | Glance access |
| `20261105130000_finance_po_glance_preview.sql` | Glance preview/sign |
| `20261105150000_finance_po_field_audit.sql` | PO field audit (public) |
| `20261106120500_projects_po_finance_tally_and_revision.sql` | Projects PO |
| `20261118120000_finance_po_cost_center_maintenance.sql` | Cost center |
| `20261118160000_po_at_glance_cost_center_finance_only.sql` | Cost center guards |

### A.5 Optional performance

| Migration | Note |
|-----------|------|
| `20260626130000_database_performance_indexes.sql` | Extra indexes; also temporarily rewrote finance admin helper (later corrected by #4/#5). Prefer applying **after** #5 or skip if #6 indexes suffice. |

### A.6 Dependencies (schemas / objects)

| Dependency | Used by |
|------------|---------|
| `auth.uid()`, `auth.jwt()` | RLS, change-history actor |
| `public.profiles` (`id`, `role`, `team`, `allowed_modules`, `allowed_sub_modules`) | `current_user_has_finance_admin` |
| `public.is_current_user_admin()` | Super-admin path (#5) |
| `public.current_user_can_access_module('finance')` | Admin helper (#4/#5) |
| `public.normalize_erp_role` / module key helpers | Role normalization (#5 lineage) |

---

## B. Ordered bootstrap sequence (staging only)

**Do not run until explicitly authorized.** Target: `qpxytpicoledzeekpfjj` only.

| Step | Action | Artifact |
|-----:|--------|----------|
| 0 | Re-confirm identity | `node scripts/finance-pl/phase31-staging-validate.mjs` → Identity OK |
| 1 | Auth + profiles baseline | `supabase/staging_bootstrap.sql` |
| 2 | Module / sub-module access helpers | P2–P5 migrations in §A.3 (or full migration history up to before finance) |
| 3 | Finance core chain | §A.1 files **1→7** in order via SQL Editor / psql |
| 4 | Expose schemas | Dashboard → API → Exposed schemas: at least `public`, `finance` |
| 5 | Reload API | `NOTIFY pgrst, 'reload schema';` (or Dashboard reload) |
| 6 | Verify objects | `supabase/staging_verify_all_modules.sql` (finance section) + manual RPC list |
| 7 | Create staging test users | Auth Dashboard + profiles; optional `staging_super_admin.sql` adapted for **this** project (do not use retired-project scripts blindly) |
| 8 | Seed anonymized finance data | §D |
| 9 | Pre–Phase-3 validation checklist | §E — all PASS |
| 10 | **Stop** — await separate authorization for Phase 3 (`20261127140000`) |

### Caution: `staging_schema_grants.sql`

Historical file opens RLS with `USING (true)` and is labeled for retired project `xjzhlbpgnpcmbdlufhwo`.  
For **production-like** Phase 3.1 RLS tests, **prefer migration RLS** (§A.1) and **do not** apply permissive staging-open policies. If used for early smoke only, document that RLS tests are invalid until production-like policies are restored.

---

## C. Required SQL scripts (package list)

### C.1 Must run for Site Ledger baseline (when authorized)

1. `supabase/staging_bootstrap.sql`  
2. Public access helper migrations (§A.3 P2–P5)  
3. `supabase/migrations/20260609120000_finance_schema.sql`  
4. `supabase/migrations/20260609130000_finance_siteledger_columns.sql`  
5. `supabase/migrations/20260807140000_finance_atomic_replace_lines.sql`  
6. `supabase/migrations/20260917100000_finance_rls_allowed_sub_modules.sql`  
7. `supabase/migrations/20260921160000_finance_super_admin_rls_access.sql`  
8. `supabase/migrations/20261114170000_finance_site_ledger_load_indexes.sql`  
9. `supabase/migrations/20261123150000_finance_site_ledger_change_history_guard.sql`  
10. Verify: `supabase/staging_verify_all_modules.sql`

### C.2 Prepared but deferred

- Phase 3: `20261127140000_finance_period_concurrency_atomic.sql`  
- Rollback: `…atomic.rollback.sql`  
- Integration pack: `supabase/finance_pl_phase31_staging_tests.sql`  
- Anonymize template: `supabase/finance_pl_phase31_staging_anonymize.sql`

### C.3 Object inventory after §A.1 (summary)

**Tables:** `settings`, `sites`, `revenue_heads`, `expense_parent_heads`, `expense_child_heads`, `site_expense_structure`, `budget_versions`, `budget_revenue_lines`, `budget_expense_lines`, `period_entries`, `revenue_entry_lines`, `expense_entry_lines`, `cost_allocations`, `user_site_access`, `import_export_logs`, `ledger_change_history`

**Views:** `vw_site_period_summary`, `vw_portfolio_summary`

**RPCs / functions:** `set_updated_at`, `current_user_has_finance_admin`, `current_user_can_access_site`, `replace_site_structure`, `replace_budget_lines`, `replace_period_entry_lines`, `ledger_change_history_capture`

**Not yet present (Phase 3):** `period_entries.revision`, `sites.setup_revision`, `period_save_requests`, `save_period_entry_atomic`, `apply_site_structure_diff`

### C.4 Destructive / replay-safety notes

| Risk | Detail |
|------|--------|
| Idempotent policy/trigger drops | Core migrations use `DROP POLICY IF EXISTS` / `DROP TRIGGER IF EXISTS` — safe to re-run carefully |
| Runtime DELETE in replace_* RPCs | `20260807140000` — deletes lines only when RPC invoked; migration itself does not wipe data |
| Structure replace semantics | After `20261123150000`, `replace_site_structure` refuses deletes (stale-tab guard) |
| No TRUNCATE / amount rewrite | Site Ledger core chain does not rewrite historical amounts at migration time |
| Permissive staging grants | Unsafe for RLS validation if applied |

---

## D. Data anonymization and reconciliation procedure

### D.1 Preferred approach

1. **Do not** pull live production credentials into this workstation for dumps unless separately authorized.  
2. Prefer **synthetic seed** sized for QA (2–5 sites, 6–12 periods) matching app catalogs (`REVENUE_ITEMS` / parent–child templates).  
3. If a sanitized export from production is approved later: copy **structure + amounts**, tokenize PII (§D.3).

### D.2 Insert order (FK-safe)

1. `auth.users` → `public.profiles` (+ `allowed_modules` / `allowed_sub_modules` for Fire/Safety tests)  
2. `finance.settings` (usually seeded by migration)  
3. `revenue_heads` → `expense_parent_heads` → `expense_child_heads`  
4. `sites` (fake codes/names; optional `@@siteMeta::` for Fire/Safety)  
5. `user_site_access` (at least one non-admin + one denied user)  
6. `site_expense_structure`  
7. `budget_versions` → budget revenue/expense lines  
8. `period_entries` → revenue/expense entry lines  
9. `cost_allocations` (spreads)  
10. Do **not** hand-seed `ledger_change_history` (trigger-owned)

### D.3 Anonymize

Use patterns in `supabase/finance_pl_phase31_staging_anonymize.sql`:

- Replace emails, phones, real staff names on staging auth/profiles  
- Fake site names / WO numbers  
- **Preserve** numeric amounts, period keys, head codes relationships for recon  

### D.4 Reconciliation (baseline before Phase 3)

Record and store:

| Metric | SQL idea |
|--------|----------|
| Counts | sites, period_entries, revenue_entry_lines, expense_entry_lines, structure, budgets |
| Amounts | `sum(amount)` on revenue and expense entry lines |
| Spreads | count + sum(`total_amount`) on cost_allocations |

Re-run the same queries after any later Phase 3 apply — counts/amounts of **business tables** must match (additive only).

---

## E. Pre–Phase-3 validation checklist

Complete on `qpxytpicoledzeekpfjj` before requesting Phase 3 migration authorization.

| # | Check | Pass? |
|---|--------|-------|
| E1 | Identity validator: Identity OK; ref = `qpxytpicoledzeekpfjj` | |
| E2 | Not production / not retired | |
| E3 | Schema `finance` exists | |
| E4 | API Exposed schemas includes `finance` | |
| E5 | `finance.sites` readable with staging service role | |
| E6 | Core tables in §C.3 exist | |
| E7 | RPCs `replace_period_entry_lines` and `replace_site_structure` exist | |
| E8 | Phase 3 objects **absent** (`save_period_entry_atomic` missing is expected) | |
| E9 | RLS helpers resolve (admin user can read; denied user cannot write foreign site) | |
| E10 | Representative data loaded; baseline recon recorded | |
| E11 | App flags still OFF | |
| E12 | No production credentials used | |

Validator expectation after baseline (before Phase 3):

```bash
node scripts/finance-pl/phase31-staging-validate.mjs
# finance.sites probe PASS
# save_period_entry_atomic missing → exit 3 (expected until Phase 3 authorized)
```

---

## Stop / review gate

- Audit and plan only — **no SQL executed** in this step.  
- Frozen RC untouched.  
- Phase 3 not applied.  
- Production not contacted for writes.  

**Awaiting your authorization** to execute §B steps 1–9 on staging `qpxytpicoledzeekpfjj`, then a **separate** authorization for Phase 3.
