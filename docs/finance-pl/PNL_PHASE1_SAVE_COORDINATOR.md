# P&L Phase 1 — Working Copy & Save Coordinator

**Status:** Implemented (feature flag **default OFF**)  
**Date:** 2026-11-27  
**Scope:** Client-only. No database migrations. No RPC / formula changes.

---

## Architecture

```
UI (EntryForm / Site Setup)
    │
    ├─ Working copy (original / working / committed)  ← state/workingCopy.js
    │
    ├─ Draft store (IndexedDB + memory fallback)      ← persistence/draftStore.js
    │
    └─ SaveCoordinator                                 ← persistence/saveCoordinator.js
           │
           ├─ per-record exclusive save chain
           ├─ dirty + status tracking
           ├─ stale-response / generation checks
           └─ calls existing siteLedgerStore APIs only
                 • savePeriodRecord(...)
                 • saveSiteSetupChanges(...)
```

### Save Coordinator flow (figures, flag ON)

1. Load server snapshot → `original` + `working` + `committed`
2. Edits update `working` only; draft written to IndexedDB
3. User clicks **Save changes**
4. Coordinator locks `(site, period)`, validates, captures `localGen`
5. Calls `savePeriodRecord(..., { immediate: true, audit: figure_explicit_save })`
6. On success: update committed/original **only if** `localGen` unchanged; else keep dirty
7. On failure: keep working + dirty + draft; UI shows error (never “saved”)
8. Parent `records` state updates **only after** confirmed success (no optimistic commit)

### Navigation

- Flag ON: `beforeunload` blocks when setup **or** figures dirty; **no** production flush on `pagehide` / `visibilitychange`
- Flag OFF: legacy leave-flush + setup-only beforeunload (rollback behaviour)
- In-app nav: confirm when leaving Site Setup dirty; confirm when leaving Figures dirty (flag ON)

---

## Feature flag & rollback

| Mechanism | How |
|-----------|-----|
| Default | **OFF** — legacy autosave + leave flush unchanged |
| Enable (env) | `VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE=true` then rebuild/restart Vite |
| Enable (runtime) | `localStorage.setItem("indus.finance.pl.explicitFigureSave", "1")` then reload |
| Disable / rollback | Remove env var; `localStorage.setItem("indus.finance.pl.explicitFigureSave", "0")` or `removeItem(...)`; reload |

Rollback does not require a DB change. Existing `savePeriodRecord` / `saveSiteSetupChanges` signatures are unchanged.

---

## Files

**Created**

- `src/pages/finance/site-ledger/featureFlags.js`
- `src/pages/finance/site-ledger/state/workingCopy.js`
- `src/pages/finance/site-ledger/persistence/draftStore.js`
- `src/pages/finance/site-ledger/persistence/saveCoordinator.js`
- `src/pages/finance/site-ledger/hooks/navigationGuard.js`
- `src/pages/finance/site-ledger/index.js`
- `tests/siteLedgerSaveCoordinator.test.js`
- `docs/finance-pl/PNL_PHASE1_SAVE_COORDINATOR.md`

**Modified**

- `src/pages/finance/SiteLedgerApp.jsx` (flag-gated EntryForm + nav/unload guards; setup dirty mirrored into coordinator)

**Unchanged (intentionally)**

- `src/pages/finance/api/siteLedgerStore.js` public signatures
- Finance SQL / RPCs / calculations

---

## Remaining risks (Phase 1)

1. Cross-tab last-write-wins on figures remains until Phase 3 server revision.
2. `savePeriodRecord` upsert + line RPC still two round-trips (atomicity = Phase 3).
3. Drafts are browser-local (IndexedDB/memory); shared kiosk devices need user-aware logout hygiene.
4. Flag must stay OFF in production until UAT of explicit Save UX.
5. In-app guards cover primary ledger nav; some deep `setView(...)` call sites may still bypass `requestViewChange` (low risk; main tab nav is guarded).
