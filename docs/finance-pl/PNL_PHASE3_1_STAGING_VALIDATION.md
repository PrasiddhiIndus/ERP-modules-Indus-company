# P&L Phase 3.1 — Staging Migration & Integration Validation Report

**Date:** 2026-11-27  
**Status:** **IDENTITY PASSED – AWAITING SCHEMA + EXPLICIT MIGRATION AUTHORIZATION**  
**RC:** `PNL-RC-2026-11-27` rollback baseline — see `PNL_RELEASE_CANDIDATE.md`.  
**Approved staging ref:** `qpxytpicoledzeekpfjj` (`indus-erp-staging`) — **not** production, **not** retired staging.  
**Identity (re-run):** `Identity OK`; `PHASE31_CONFIRM_REF` matches URL/ref; not prod/retired.  
**Blocker:** `finance` schema missing (`Invalid schema: finance`). Phase 3 migration **not** applied.  
**Execution pack:** `PNL_PHASE3_1_STAGING_EXECUTION_READY.md` (migration/tests/RLS/recon/rollback prepared).  
**Production:** untouched. Flags OFF.  
**Next:** finance schema bootstrap → your explicit authorize → Phase 3 apply on staging only.  
**Phase 4:** In progress locally (not staging-validated) — see `PNL_PHASE4_SITE_SETUP.md`  
**Production migrations this phase:** **0**  
**Production feature flags:** **OFF** (unchanged)

---

## Hold instruction (remote)

Next action for **Phase 3.1 remote validation** is **external environment provisioning** — an approved non-prod Supabase project.

Do not: apply any production migration; enable either production feature flag; bypass the staging identity validator; use production credentials as a fallback.

Resume Phase 3.1 **remote** execution **only** after staging credentials and project identity are verified and further authorization is given. Prepared scripts, migration files, and documentation remain ready for that execution.

### Local work (parallel, allowed)

Verification and implementation continue on the developer workstation while staging remains blocked:

- `PNL_PHASE0_3_VERIFICATION.md` — D1–D3 fixes (staging probe args, server revision propagation, setup SaveCoordinator).
- Phase 4 Site Setup UX (view/edit, `describeSetupChanges`, conflict toast).
- `ledgerMath` extraction + unit tests (**80 passed** on `tests/siteLedger*.test.js` this session vs **72** prior).

This local progress **does not** satisfy Phase 3.1 remote sign-off and **does not** change production readiness (**NOT READY**).

---

## Executive verdict

Phase 3.1 remote validation is **blocked**. Production remains untouched. The retired project `xjzhlbpgnpcmbdlufhwo` is **not approved** as the staging target.

A dedicated non-production project must be created/approved separately. Credentials are arranged outside this chat; the repo contains hardened gates, prep checklist, anonymization template, and a staging SQL test pack — frozen for later use.

| Target | Project ref | Action |
|--------|-------------|--------|
| Production | `wbyzhknaqcjqqtwopupl` | **REFUSED** — zero migrations, zero writes |
| Retired staging | `xjzhlbpgnpcmbdlufhwo` | **NOT APPROVED** — validator rejects |
| New dedicated non-prod | *(pending approval)* | Prep package ready; apply/tests pending |
| PGlite simulation | n/a | Phase 1–3 baseline **72 passed**; current `tests/siteLedger*.test.js` **80 passed** (local, this session) |

Prep guide: [`PNL_PHASE3_1_STAGING_PREP.md`](./PNL_PHASE3_1_STAGING_PREP.md)

---

## 1. Migration validation (static)

**Files**

- `supabase/migrations/20261127140000_finance_period_concurrency_atomic.sql`
- `supabase/migrations/20261127140000_finance_period_concurrency_atomic.rollback.sql`

| Object | Additive? | Existing-data impact |
|--------|-----------|----------------------|
| `period_entries.revision` | `ADD COLUMN IF NOT EXISTS … DEFAULT 1` | Existing rows get revision=1; amounts untouched |
| `sites.setup_revision` | Same | Existing sites get setup_revision=1 |
| `period_save_requests` | `CREATE TABLE IF NOT EXISTS` | Empty new table |
| `save_period_entry_atomic` | `CREATE OR REPLACE` | New RPC only |
| `apply_site_structure_diff` | `CREATE OR REPLACE` | New RPC only |
| `replace_period_entry_lines` | Unchanged | Preserved |
| `replace_site_structure` | Unchanged | Preserved |

**Repeatability:** `IF NOT EXISTS` / `CREATE OR REPLACE`. PGlite rollback → re-apply succeeded previously.  
**Rollback script:** drops new RPCs + `period_save_requests`; keeps revision columns by default (non-destructive).

**Remote staging apply:** **not executed** (no approved project identity yet).

---

## 2. Staging environment preparation (this update)

### Completed in repo

| Artifact | Role |
|----------|------|
| `.env.server.staging.example` | Secret shape; gitignored real file |
| `scripts/finance-pl/phase31-staging-validate.mjs` | Hard identity gate + recon probes |
| `docs/finance-pl/PNL_PHASE3_1_STAGING_PREP.md` | Approval + data-copy checklist |
| `supabase/finance_pl_phase31_staging_tests.sql` | Real-DB scenario pack |
| `supabase/finance_pl_phase31_staging_anonymize.sql` | PII tokenization template |

### Validator safeguards (verified by design + local dry run)

- Refuses production ref `wbyzhknaqcjqqtwopupl`
- Refuses retired ref `xjzhlbpgnpcmbdlufhwo`
- **No** fallback to `SUPABASE_URL` / `VITE_SUPABASE_URL` / `.env` / `.env.server`
- Requires `STAGING_PROJECT_REF` + matching URL + `PHASE31_CONFIRM_REF` + `STAGING_ENV_CLASS`
- Never prints service_role values (length-redacted presence only)
- Loads secrets only from process env or `.env.server.staging`

### Pending operator steps (outside agent)

1. Create or designate an **approved** non-prod Supabase project.  
2. Place staging-only credentials in local `.env.server.staging` (not in git).  
3. Load representative finance schema + anonymized data.  
4. Confirm identity via validator (`Identity OK`).  
5. Apply Phase 3 migration on that project only.  
6. Execute SQL test pack + flag matrix + rollback/re-apply.  
7. Re-update this report with actual remote counts.

---

## 3. Real database integration testing

### Remote staging: **0 executed**

Blocked on missing approved project identity/credentials (by design).

### Automated simulation (PGlite) — previously executed

`tests/siteLedgerConcurrencyAtomic.test.js` and related site-ledger suite:

| Category | Count | Notes |
|----------|-------|-------|
| Full site-ledger automated (prior baseline) | **72 passed / 0 failed** | Phase 1–3 checkpoint |
| `tests/siteLedger*.test.js` (this session) | **80 passed / 0 failed** | Includes math/diff tests; not remote |
| Real staging Supabase integration | **0** | Pending approved non-prod |
| Production applies | **0** | Hard refused |

Covered in PGlite (not remote): two-user OCC, stale revision, idempotent replay, different payload same request id, line-replace rollback, structure deps, RLS denial, concurrent new period, migration rollback/re-apply, flag matrix independence.

---

## 4. Existing-data compatibility / reconciliation

| Check | Remote staging | Automated |
|-------|----------------|-----------|
| Periods / structures / budgets readable | Pending | PGlite pass |
| Historical amounts preserved | Pending | PGlite rollback pass |
| Reports / spreads / Fire-Safety / routes | Pending app pass on staging | Flags OFF; prod schema unchanged |
| Before/after financial recon | **Not available remotely** | Script ready (counts + amount sample) |

---

## 5. Idempotency & recovery

| Case | Remote | PGlite |
|------|--------|--------|
| Commit + retry same `request_id` | Pending | Pass |
| Same `request_id`, different payload | Pending | Pass — original retained |
| Client conflict after failed confirm | Pending | Pass — dirty WC retained |

---

## 6. Feature-flag matrix

| Explicit Save | Atomic | Path |
|---------------|--------|------|
| OFF | OFF | Legacy (**default**) |
| ON | OFF | Explicit Save + legacy DB write |
| OFF | ON | Autosave UX + atomic RPC when store path used |
| ON | ON | Intended end state |

Defaults remain **both OFF**. Recommended enable order after remote sign-off: migrate → Atomic ON (QA) → Explicit Save ON → both ON.  
**Do not enable on production in this phase.**

---

## 7. Rollback verification

| Environment | Result |
|-------------|--------|
| PGlite | Pass — RPCs/table dropped; amounts intact; re-apply OK |
| Approved remote staging | **Not run** |

Rollback is not assumed production-safe from SQL success alone.

---

## 8. Remaining risks

1. No approved non-prod project wired yet — Phase 3.1 remote incomplete.  
2. Atomic ON without Explicit Save ON leaves autosave leave-flush UX.  
3. Spreads/budgets still multi-round-trip outside structure OCC RPC.  
4. Historical staging runbooks still mention retired ref — do not follow those refs for Phase 3.1.  
5. Production must not receive this migration until remote staging sign-off.

---

## 9. Production deployment recommendations

**Do not deploy or migrate production.**  
**Do not begin Phase 4.**

Readiness for production migration: **NOT READY** until:

1. Approved non-prod identity confirmed by validator.  
2. Migration applied and write suite recorded on that project.  
3. Before/after recon clean (or explained disposable `2099-*` deltas only).  
4. Idempotency + RLS + rollback/re-apply verified on staging.  
5. Explicit human approval for production.

---

## Distinction: simulation vs real DB

| Category | Count |
|----------|-------|
| Automated PGlite / unit | **80 passed** (`tests/siteLedger*.test.js`, this session); baseline **72** prior |
| Real approved-staging integration | **0** |
| Production applies | **0** |

**Stop (remote):** **BLOCKED – AWAITING APPROVED STAGING ENVIRONMENT.** Zero remote integration runs recorded. Local verification + Phase 4 prep continue; production remains **NOT READY**.
