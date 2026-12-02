# P&L Staging Deployment Package (RC)

**RC:** `PNL-RC-2026-11-27`  
**Audience:** Staging operators  
**Forbidden targets:** production `wbyzhknaqcjqqtwopupl`; retired `xjzhlbpgnpcmbdlufhwo`

---

## Package contents (in repo)

| Item | Path |
|------|------|
| App (finance Site Ledger) | `src/pages/finance/SiteLedgerApp.jsx` + `site-ledger/**` |
| Persistence | `src/pages/finance/api/siteLedgerStore.js` |
| Phase 3 migration | `supabase/migrations/20261127140000_finance_period_concurrency_atomic.sql` |
| Phase 3 rollback | `…atomic.rollback.sql` |
| Staging validator | `scripts/finance-pl/phase31-staging-validate.mjs` |
| SQL test pack | `supabase/finance_pl_phase31_staging_tests.sql` |
| Anonymize template | `supabase/finance_pl_phase31_staging_anonymize.sql` |
| Env template | `.env.server.staging.example` → copy to `.env.server.staging` (gitignored) |
| Prep checklist | `docs/finance-pl/PNL_PHASE3_1_STAGING_PREP.md` |

---

## Pre-flight identity (abort if any fail)

1. Project ref ≠ production, ≠ retired staging  
2. `STAGING_SUPABASE_URL` host prefix matches `STAGING_PROJECT_REF`  
3. `PHASE31_CONFIRM_REF` equals `STAGING_PROJECT_REF`  
4. `STAGING_ENV_CLASS` ∈ `{nonprod,staging,qa}`  
5. Validator refuses `SUPABASE_URL` / `VITE_SUPABASE_URL` fallback  

```bash
# Secrets via .env.server.staging only — never print keys
node scripts/finance-pl/phase31-staging-validate.mjs
# Expect: Identity OK  (or exit 2 if not configured)
```

---

## Deploy sequence (staging only)

1. **Freeze tag / commit** the RC tree intended for staging.  
2. Configure staging-only env (API + Vite anon pointing at **staging** project if app is tested against it).  
3. Load schema + representative anonymized finance data (prep doc).  
4. Baseline recon: row counts + amount sums (`PHASE31_SKIP_WRITE=1` after identity works).  
5. **Authorize**, then apply `20261127140000_finance_period_concurrency_atomic.sql` in staging SQL editor / psql.  
6. Re-run validator (RPC + column presence + recon).  
7. Execute `finance_pl_phase31_staging_tests.sql` + `PNL_STAGING_TEST_SCENARIOS.md`.  
8. Deploy frontend build (`npx vite build` artifacts) to staging host.  
9. Keep flags **OFF** until separate QA authorization.  
10. Run `PNL_UAT_CHECKLIST.md`.

---

## Flag policy on staging

| Flag | Default on RC deploy | Enable only after |
|------|----------------------|-------------------|
| `VITE_SITE_LEDGER_ATOMIC_CONCURRENCY` / localStorage atomic | **OFF** | Migration applied + OCC scenarios pass |
| `VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE` / localStorage explicit | **OFF** | Atomic verified (recommended) or explicit QA plan |

Never enable on production in this package.

---

## Rollback (staging)

1. Confirm app flags OFF (legacy path).  
2. Run `…atomic.rollback.sql` on staging.  
3. Verify historical revenue/expense sums unchanged.  
4. Redeploy frontend if needed.  
5. Re-apply migration only if continuing QA.

---

## Stop conditions

- Any identity mismatch → **abort**  
- Accidental production URL/key → **abort**  
- Migration error → do not continue to flag enablement
