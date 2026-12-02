# Phase 3.1 — Staging Execution Ready (awaiting migration authorization)

**RC:** `PNL-RC-2026-11-27`  
**Date:** 2026-11-27  
**Feature flags:** both **OFF**  
**Production:** not touched  
**Phase 3 migration apply:** **NOT EXECUTED** — waiting for explicit authorization

---

## 1. Identity validation (executed)

Credentials source: local `.env.server.staging` only (gitignored).

| Check | Result |
|-------|--------|
| Secrets file loaded | Yes |
| `STAGING_ENV_CLASS` | `nonprod` |
| `STAGING_PROJECT_REF` | `qpxytpicoledzeekpfjj` |
| `PHASE31_CONFIRM_REF` | `qpxytpicoledzeekpfjj` (match) |
| URL host ref | `qpxytpicoledzeekpfjj` (match) |
| Is production `wbyzhknaqcjqqtwopupl` | **No** |
| Is retired `xjzhlbpgnpcmbdlufhwo` | **No** |
| Validator message | **Identity OK** |
| Service role present | Yes (redacted; not logged) |
| `finance.sites` probe | **FAIL** — `Invalid schema: finance` |

**Command:**

```bash
node scripts/finance-pl/phase31-staging-validate.mjs
```

**Exit:** `1` (identity passed; finance schema absent — expected for empty project)

---

## 2. Pre-migration prerequisites (must complete before Phase 3 SQL)

Phase 3 concurrency migration assumes an existing `finance` schema. On this project it is missing.

**Full read-only audit + ordered package:**  
[`PNL_STAGING_FINANCE_SCHEMA_BOOTSTRAP_PLAN.md`](./PNL_STAGING_FINANCE_SCHEMA_BOOTSTRAP_PLAN.md)  

**Execution-review package (Steps 1–9, file list, destructive scan, approval gate):**  
[`PNL_STAGING_FINANCE_SCHEMA_BOOTSTRAP_EXECUTION_REVIEW.md`](./PNL_STAGING_FINANCE_SCHEMA_BOOTSTRAP_EXECUTION_REVIEW.md) — **not authorized to run until you approve**

Summary:

1. Auth/profiles + module helpers (`staging_bootstrap` + public access migrations).  
2. Finance core migrations **1→7** ending at `20261123150000_…` (**exclude** Phase 3).  
3. Expose `finance` in API settings.  
4. Prefer migration RLS over permissive `staging_schema_grants.sql`.  
5. Anonymized seed + baseline recon.  
6. Pre–Phase-3 checklist (§E in bootstrap plan) all PASS.  
7. Then request **separate** authorization for `20261127140000_…`.

---

## 3. Migration execution pack (ready — do not run until authorized)

| Step | Action | Artifact |
|------|--------|----------|
| M1 | Confirm identity again | `phase31-staging-validate.mjs` |
| M2 | Backup / snapshot staging (Dashboard or `pg_dump`) | Operator |
| M3 | **Authorize**, then apply in staging SQL editor / psql | `supabase/migrations/20261127140000_finance_period_concurrency_atomic.sql` |
| M4 | Re-run validator (RPC + revision columns + recon) | same script |
| M5 | Keep app flags **OFF** | — |

PostgREST cannot apply DDL. Do **not** set production URLs.

---

## 4. Actual PostgreSQL integration tests (prepared)

| Suite | How |
|-------|-----|
| Object presence | Validator after M3 |
| OCC / atomic / idempotency / rollback-on-line-failure | `supabase/finance_pl_phase31_staging_tests.sql` (+ optional `STAGING_DB_URL`) |
| Concurrent users / stale revision / drafts | `docs/finance-pl/PNL_STAGING_TEST_SCENARIOS.md` (S2–S7, S9, S11) |
| Local PGlite baseline (not a substitute) | 203 tests already green on RC |

---

## 5. RLS verification (prepared)

| Check | Method |
|-------|--------|
| `period_save_requests` policies | Migration SQL + authenticated user probes |
| `save_period_entry_atomic` / `apply_site_structure_diff` deny without `user_site_access` | Scenario S10 + SQL pack |
| Fire/Safety filtering | App-level (`financePlSiteAccess` unit tests); confirm on staging UI |
| No anon access to finance write paths | Staging SQL / API with anon key |

---

## 6. Financial reconciliation (prepared)

| When | What |
|------|------|
| Before Phase 3 apply | Counts + `sum(amount)` on revenue/expense lines |
| After Phase 3 apply | Same — must match (additive migration) |
| After write scenarios | Disposable `2099-*` rows only, or cleanup then match baseline |
| After rollback SQL | Amounts intact; new RPCs/table gone |

Validator supports before/after count + sample checksum when `finance` is readable.

---

## 7. Rollback validation (prepared)

| Step | Artifact |
|------|----------|
| R1 | `…20261127140000_finance_period_concurrency_atomic.rollback.sql` |
| R2 | Confirm amounts unchanged |
| R3 | App with flags OFF still uses legacy path |
| R4 | Optional re-apply of Phase 3 on staging only |

---

## 8. Explicit stop

- **No** Phase 3 migration applied in this session.  
- **No** production access.  
- **No** feature flag enablement.  
- Resume apply only after: (a) finance schema ready, (b) **your explicit authorization** to run the staging migration.
