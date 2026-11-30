# Finance → P&L — Local Redesign Implementation Report

**Date:** 2026-11-27  
**Overall status:** **NOT READY**  
**RC:** `PNL-RC-2026-11-27` — architecture **frozen**; no further feature development this milestone  
**Staging:** **BLOCKED** — awaiting approved dedicated non-production project  
**Production migrations:** **0**  
**Production feature flags:** **OFF** (both `explicitFigureSave` and `atomicConcurrency`)

---

## Executive summary

Autonomous local redesign work for Finance → P&L (Site Ledger) is substantially complete for UI modularization, Site Setup safety UX, calculation centralization, and regression coverage.

Real Supabase staging validation has **not** run. Production is untouched. This report must not be read as production readiness.

| Gate | Result |
|------|--------|
| Local automated tests | **203 passed / 0 failed** (12 files) |
| Real staging integration | **0 executed** |
| Production apply / flags | **0 / OFF** |
| Final readiness verdict | **NOT READY** |

---

## What shipped locally

### 1. UI / UX redesign (AdminUi / erpUi where compatible)

| Surface | Module | Notes |
|---------|--------|-------|
| Portfolio Overview | `site-ledger/pages/PortfolioOverview.jsx` | KPI tiles, responsive filters, charts in `SectionCard`, DenseTable attention list |
| Sites management | `site-ledger/pages/SitesManagement.jsx` | DenseTable + pagination (25), search/filters, actions modal |
| Site Workspace | `site-ledger/pages/SiteWorkspace.jsx` | Tabs: Dashboard / Setup / Figures / Budget / History |
| Figures entry | `site-ledger/pages/FiguresEntryPage.jsx` | Spreadsheet-like dense grid, sticky totals, Enter navigation |
| Site Setup | `site-ledger/pages/SiteSetupPage.jsx` | Read-only → Edit structure; dependency panel |
| Reports | `site-ledger/pages/ReportsPage.jsx` | Preserved templates + Excel/PDF; SectionCard / FilterBar |

Shell orchestrator: `SiteLedgerApp.jsx` (~2.4k lines, down from ~7.0k).

Routes and URL params (`slView`, `slSite`, `slMonth`, …) preserved. Fire/Safety scoping still via `filterSitesByFinancePlAccess`.

### 2. Site Setup safety

- `validation/setupDependencies.js` — historical periods, budgets, spreads analysis
- `SetupDependencyPanel.jsx` — warn before structure remove; figures remain in DB
- Save-time dependency preview via `describeRemovalDependencies`
- `SetupConflictPanel` — keep draft vs reload baseline on OCC conflict
- Change summary via `describeSetupChanges` (existing)

### 3. Architecture split

```
site-ledger/
  domain/          constants, structure, lifecycle, formatMoney
  calculations/    ledgerMath, siteLedgerCalcs
  persistence/     saveCoordinator, drafts, concurrency
  validation/      setupDependencies
  audit/           financeAuditEvent (client builder)
  components/      shared UI, conflict, draft, dependency panels
  pages/           Overview, Sites, Workspace, Setup, Figures, Reports
  hooks/           navigationGuard
  state/           workingCopy
  featureFlags.js
```

Public APIs preserved: `loadLedgerStore`, `savePeriodRecord`, `saveSiteSetupChanges`.

### 4. Calculations

- UI path uses `siteLedgerCalcs` → `ledgerMath`
- Golden / reconciliation tests cover revenue (incl. reimbursements & credit notes), spreads, profit, margin, report rollups vs `calcSite`

### 5. Phase 3.1 staging prep (unchanged gate)

Scripts/docs remain ready; validator still refuses production and retired staging. **No remote apply.**

---

## Automated test results (actual)

Command:

```bash
npx vitest run tests/siteLedger*.test.js tests/financePlSiteAccess.test.js
```

| File | Tests |
|------|------:|
| siteLedgerCalcReconciliation.test.js | 35 |
| siteLedgerFeatureFlags.test.js | 37 |
| financePlSiteAccess.test.js | 21 |
| siteLedgerSaveCoordinator.test.js | 21 |
| siteLedgerSetupDependencies.test.js | 18 |
| siteLedgerConcurrencyAtomic.test.js | 17 |
| siteLedgerDraftRecovery.test.js | 15 |
| siteLedgerSetupSave.test.js | 14 |
| siteLedgerMath.test.js | 8 |
| siteLedgerPeriodSave.test.js | 7 |
| siteLedgerPages.smoke.test.js | 6 |
| siteLedgerDomain.test.js | 4 |
| **Total** | **203 passed** |

**Not included:** browser E2E, real Supabase RPC/RLS, production smoke.

---

## Outstanding dependencies

1. **Approved dedicated non-prod Supabase project** + local staging secrets (not retired `xjzhlbpgnpcmbdlufhwo`, not production `wbyzhknaqcjqqtwopupl`).
2. Phase 3.1 remote migration + RPC/OCC/idempotency/RLS/recon/rollback on that project.
3. UAT on redesigned UI (desktop + tablet).
4. Optional: server-side audit history tables / admin recovery UI (client event builder only today).
5. Optional: performance soak with very large site counts (unit suite covers logic; no load test).
6. Explicit product decision to enable flags after staging sign-off (sequence in `PNL_FINAL_PRODUCTION_READINESS.md`).

---

## Production-readiness status

**NOT READY**

Do not:

- Apply production migration
- Enable production feature flags
- Bypass staging validation
- Treat PGlite/unit success as remote validation

Resume remote Phase 3.1 only after staging identity, credentials, and authorization are confirmed.
