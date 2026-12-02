# P&L Phases 0–3 — Local Verification Report

**Date:** 2026-11-27  
**Environment:** Developer workstation (no approved remote staging)  
**Production:** Untouched — **0** migrations, **0** flag changes  
**Feature flags:** `explicitFigureSave` and `atomicConcurrency` both **default OFF**

---

## Executive summary

| Area | Verdict |
|------|---------|
| Phase 0 audit docs | **PASS** — deliverables present under `docs/finance-pl/` |
| Phase 1 Save Coordinator | **PASS** — implemented; default path unchanged when flags OFF |
| Phase 2 draft recovery | **PASS** — IndexedDB draft lifecycle covered in unit/PGlite tests |
| Phase 3 concurrency + atomic RPCs | **PASS (local)** — migration + client wiring in repo; **not** applied remotely |
| Phase 3.1 staging validation | **FAIL (blocked)** — no approved non-prod project; **0** remote integration runs |
| Phase 4+ product work | **WARN** — local progress in flight; not a staging gate |

**Overall Phases 0–3 code readiness:** acceptable for continued **local** QA only.  
**Remote / production readiness:** **NOT READY** (see `PNL_FINAL_PRODUCTION_READINESS.md`).

---

## Automated tests (PGlite / unit only)

| Checkpoint | Scope | Result |
|------------|--------|--------|
| Prior session | Phase 1–3 site-ledger suite | **72 passed** / 0 failed |
| This session | `tests/siteLedger*.test.js` (adds `ledgerMath`, change summary, revision/setup coordinator coverage) | **82 passed** / 0 failed |

**Not counted here:** remote Supabase staging, production smoke, or E2E browser runs (**0** executed).

---

## Defects found during verification (D1–D3)

Fixed in this session unless noted.

| ID | Area | Finding | Fix status |
|----|------|---------|------------|
| **D1** | `scripts/finance-pl/phase31-staging-validate.mjs` | RPC reachability probe used arguments that did not match the deployed function signature (false negatives on otherwise valid staging). | **Fixed** — probe args aligned with `save_period_entry_atomic` / `apply_site_structure_diff` |
| **D2** | Client revision after atomic save | Working copy could advance revision by local `+1` instead of the value returned by the RPC / coordinator. | **Fixed** — SaveCoordinator and figure save path prefer `revision` / `_revision` from server response |
| **D3** | Site Setup save | Setup commit bypassed SaveCoordinator, so setup drafts could clear inconsistently vs figures. | **Fixed** — `commitSiteSetup` routes through `SaveCoordinator.saveSetup` when coordinator is loaded |

---

## Remaining issues (not D1–D3)

| ID | Severity | Item |
|----|----------|------|
| R-STG | **Blocker** | Phase 3.1 remote validation **BLOCKED** — awaiting approved non-prod project (not `xjzhlbpgnpcmbdlufhwo`; not production `wbyzhknaqcjqqtwopupl`) |
| R-UX | Medium | Figures still use legacy autosave UX when explicit-save flag OFF (by design until rollout) |
| R-SPREAD | Low | Spreads/budgets remain multi-round-trip outside structure OCC RPC |
| R-PH4 | Info | Phase 4 Site Setup UX partially shipped locally; archive workflow and full dependency UX still pending |

---

## API / contract verification

| Export | Status |
|--------|--------|
| `loadLedgerStore` | **Preserved** — loads `revision` / `setup_revision` when present |
| `savePeriodRecord` | **Preserved** — atomic path optional behind flag |
| `saveSiteSetupChanges` | **Preserved** — OCC path optional behind flag |

---

## Sign-off

- **Local Phases 0–3 implementation:** verified with automated PGlite/unit suite (**82 passed** this session).
- **Staging integration:** **not signed off** — zero remote runs on an approved project.
- **Production:** **refused** — no migration, no flags.