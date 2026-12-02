# P&L Phase 3.1 — Staging Environment Preparation

**Status:** **BLOCKED – AWAITING APPROVED STAGING ENVIRONMENT**  
**Retired project (not approved):** `xjzhlbpgnpcmbdlufhwo`  
**Production (forbidden):** `wbyzhknaqcjqqtwopupl`  
**Phase 4:** Not started  

Prep artifacts are frozen and ready. No further application development until staging identity/credentials are verified and Phase 3.1 remote validation is re-authorized.

---

## Objective

Stand up a **dedicated non-production** Supabase project for Phase 3.1 validation of finance concurrency / atomic saves. Production credentials and the retired staging project must not be used.

---

## 1. Project approval checklist

Before any migration or write test, record and verify:

| Check | Required value |
|-------|----------------|
| Project reference | New approved ref ≠ production ≠ retired |
| Supabase URL | `https://<ref>.supabase.co` matching that ref |
| Environment class | `nonprod` / `staging` / `qa` |
| App config | Not wired into production deploys or `indus-erp.in` |
| Independence | Separate project; no shared DB with production |
| Finance data | Representative copy or seed (see §3) |
| Explicit confirm | `PHASE31_CONFIRM_REF` equals `STAGING_PROJECT_REF` |

Network reachability alone does **not** approve a project.

---

## 2. Credential handling

1. Create local file `.env.server.staging` from `.env.server.staging.example` (gitignored).
2. Place **staging-only** `service_role` there (or in the shell env for one session).
3. Do **not** put service_role in `VITE_*`, source, docs, CI logs, or chat.
4. Do **not** copy production `.env` / `.env.server` into staging validation.
5. Validator **refuses** fallback to `SUPABASE_URL` / `VITE_SUPABASE_URL`.

Required keys:

```text
STAGING_ENV_CLASS=nonprod
STAGING_PROJECT_REF=<approved-ref>
PHASE31_CONFIRM_REF=<approved-ref>
STAGING_SUPABASE_URL=https://<approved-ref>.supabase.co
STAGING_SUPABASE_SERVICE_ROLE_KEY=<staging-only>
```

---

## 3. Database preparation (after project approval)

### 3.1 Schema

On the **approved** project only, apply schema in order (same spirit as historical staging runbook, but **new** project ref):

1. Core auth / profiles bootstrap (`supabase/staging_bootstrap.sql` patterns as needed).
2. Full migration history through current tip (includes finance schema).
3. Expose schemas in Dashboard API settings: `public`, `finance` (and others the app needs).
4. Grants / RLS verify scripts under `supabase/staging_*.sql` as applicable.
5. **Do not** apply Phase 3 concurrency migration until identity is confirmed and a baseline recon snapshot is taken.

### 3.2 Representative finance data

Include enough rows to exercise real paths:

- Sites (active + Fire/Safety variants if used in filters)
- Site expense structures
- Budget versions + budget revenue/expense lines
- Period entries across multiple months
- Revenue and expense entry lines
- Cost allocations / spreads
- `user_site_access` for at least two non-admin test users

Prefer an **approved** anonymized export/import over live production reads from this workstation.

### 3.3 Anonymization (where personal data appears)

On staging only, after load:

- Replace real emails / phone numbers on staging auth users and `profiles`
- Null or tokenize employee names tied to finance managers if present
- Keep **financial amounts and period keys** intact for recon (amounts are the validation substrate)
- Do not copy production Auth JWTs or production service_role

Template notes: `supabase/finance_pl_phase31_staging_anonymize.sql`

### 3.4 Independence proof

| Proof | How |
|-------|-----|
| Distinct project ref | Dashboard + `STAGING_PROJECT_REF` |
| Distinct URL | Host prefix ≠ production |
| No prod writes | Validator exit if prod ref; production migration count stays 0 |
| App flags | Production `explicitFigureSave` / `atomicConcurrency` remain OFF |

---

## 4. Migration validation sequence (staging only)

1. **Baseline recon** — row counts + amount checksums (script with `PHASE31_SKIP_WRITE=1` after identity works, even pre-migration for counts).
2. **Identity gate** — `node scripts/finance-pl/phase31-staging-validate.mjs` must print `Identity OK`.
3. **Apply** `20261127140000_finance_period_concurrency_atomic.sql` in staging SQL editor / psql only.
4. **Re-run validator** — RPC + column presence + recon drift check.
5. **Write suite** — `supabase/finance_pl_phase31_staging_tests.sql` (two users, OCC, idempotency, rollback failure, structure deps, RLS).
6. **App flag matrix** against staging API (both OFF → atomic only → explicit only → both ON). Keep defaults OFF in committed config.
7. **Rollback SQL** on staging → confirm legacy path + financial integrity → re-apply migration.
8. Update `PNL_PHASE3_1_STAGING_VALIDATION.md` with actual counts.

---

## 5. Mandatory safeguards

- Production migration count = **0**
- Production feature flags = **OFF**
- No production DB writes
- No automatic credential fallback to production
- Abort if environment cannot be positively identified
- Retired ref `xjzhlbpgnpcmbdlufhwo` rejected by validator

---

## 6. What this repo provides now

| Artifact | Purpose |
|----------|---------|
| `.env.server.staging.example` | Secret shape without values |
| `scripts/finance-pl/phase31-staging-validate.mjs` | Identity + recon + object presence |
| `supabase/finance_pl_phase31_staging_tests.sql` | Real-DB write scenarios |
| `supabase/finance_pl_phase31_staging_anonymize.sql` | Anonymization template |
| `docs/finance-pl/PNL_PHASE3_1_STAGING_PREP.md` | This checklist |

---

## 7. Stop conditions

- Stop after staging validation report is updated with real results.
- Do **not** begin Phase 4.
- Do **not** enable production flags or apply production migrations without separate approval.
