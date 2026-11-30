# P&L / Site Ledger — Current Architecture

**Audit date:** 2026-11-27  
**Scope:** Finance → P&L (`finance.pl`) / Site Ledger  
**Status:** Phase 0 — read-only repository audit (no application code changes)

---

## 1. Product surface

| Item | Value |
|------|--------|
| UM keys | `finance`, `finance.pl`, optional `finance.pl.fire` / `finance.pl.safety` |
| Primary route | `/app/accounts-finance/reports/site-ledger` |
| Lazy entry | `lazyPages.AccountsFinance` → `src/pages/finance/Finance.jsx` |
| Core UI | `src/pages/finance/SiteLedgerApp.jsx` (~6.4k lines) |
| Persistence | `src/pages/finance/api/siteLedgerStore.js` |
| Setup diffs | `src/pages/finance/api/siteSetupDiff.js` |
| DB schema | `finance` (PostgREST via `supabase.schema("finance")`) |
| Express API | **None** for Site Ledger core |

Legacy paths (`/sites`, `/revenue-heads`, …) resolve to the same Site Ledger via `navConfig.js` `LEGACY_PATHS`.

Sibling Finance apps (out of Site Ledger document): Bank formats, Master PO at a glance.

---

## 2. In-app modes (URL)

Query params: `slView`, `slSite`, `slMonth`, `slFrom`, `slTo`, `slHist`.

| `slView` | Responsibility |
|----------|----------------|
| `overview` | Portfolio KPIs / charts |
| `sites` | Site table, versions |
| `site` | Single-site P&L |
| `config` | Site Setup (explicit Save) |
| `entry` | Monthly figures (debounced autosave) |
| `reports` | Report builder + export |

---

## 3. Document model (browser)

Returned by `loadLedgerStore` → assembled in `fetchBundle` / `buildSites` / `buildRecords`:

```
{
  sites: Site[],      // id = finance.sites.code
  records: {          // key = `${siteCode}__${periodKey}`
    [key]: PeriodRecord
  },
  library: ChildHead[],
  parents: ParentHead[]
}
```

Site meta (`siteType`, versioning, exclusions, …) lives in `sites.remarks` after prefix `@@siteMeta::` (`SITE_META_PREFIX` in store + `financePlSiteAccess.js`).

---

## 4. Database entities (verified in migrations)

Primary: `supabase/migrations/20260609120000_finance_schema.sql`  
Extensions: `20260609130000_finance_siteledger_columns.sql`, RLS/submodule/super-admin/indexes,  
`20260807140000_finance_atomic_replace_lines.sql`,  
`20261123150000_finance_site_ledger_change_history_guard.sql`.

| Table | Role |
|-------|------|
| `finance.sites` | Site master; UNIQUE `code` |
| `finance.revenue_heads` | Revenue master (± `sign`) |
| `finance.expense_parent_heads` / `expense_child_heads` | Head hierarchy |
| `finance.site_expense_structure` | Site ↔ child membership + sort |
| `finance.budget_versions` + `budget_*_lines` | Estimates |
| `finance.period_entries` + `revenue_entry_lines` / `expense_entry_lines` | Monthly actuals |
| `finance.cost_allocations` | Spreads (`external_id`) |
| `finance.user_site_access` | Manager ACL |
| `finance.settings` | Margins, etc. |
| `finance.ledger_change_history` | Setup-table before/after (not period lines) |
| Views `vw_site_period_summary` / `vw_portfolio_summary` | Direct line sums (**no spreads**) |

---

## 5. Persistence public API (integration boundary)

| Export | Role |
|--------|------|
| `loadLedgerStore` | Full ledger load |
| `saveSiteSetupChanges` | Diff-based Site Setup commit |
| `computeSiteSetupDiff` | Baseline vs current |
| `savePeriodRecord` | Queue/debounce figure write |
| `flushPeriodRecordNow` / `flushAllPendingPeriodRecords` | Immediate / leave flush |
| `deleteLedgerSites` | Site delete |
| `mergePeriodEntry` / `preparePeriodRecordForSave` | Merge + coerce |

RPCs used:

| RPC | Caller path |
|-----|-------------|
| `finance.replace_site_structure` | **New site** `syncSite` / `syncSiteStructureBatch` only (not existing-site diff save) |
| `finance.replace_budget_lines` | Budget version sync |
| `finance.replace_period_entry_lines` | Figure line replace |

---

## 6. Write serialization

`siteLedgerStore.js`:

- Single `saveChain` Promise queue (`runSerialized`).
- Site Setup → `enqueueSave` → `site_setup_save` audit.
- Figures → `enqueuePeriodSave` → `figure_save` / autosave audit.
- Purpose: one write at a time + stable `x-erp-activity` header for activity log.

Module-level figure pending maps: `pendingPeriodRecords`, `pendingPeriodContexts`, `periodFlushBuckets`, `lastSyncedPeriodFingerprint` (per browser tab / JS heap — **not** shared across tabs).

---

## 7. Calculations (two stacks)

1. **SiteLedgerApp local** — code-keyed `calcSite` / `recognizedExpenses` (used by live Entry / Overview / Reports in that file).
2. **`lib/calculations.js`** — UUID-oriented helpers for FinanceContext / legacy pages.

Formula (both intend):  
`revenue (signed) − (direct expenses + amortized spreads) → profit / margin`.

Defaults: target 12%, warn 8% (`FinanceContext` / settings).

---

## 8. Access control

| Layer | Behaviour |
|-------|-----------|
| Nav / route | `finance.pl` or fire/safety keys |
| Site type filter | UI only (`filterSitesByFinancePlAccess`) |
| RLS admin | `finance.current_user_has_finance_admin()` incl. module/`finance.pl*` via `current_user_can_access_module('finance')` |
| RLS manager | `finance.user_site_access` |
| Site Ledger UI | Does **not** call `constants/permissions.js` `canEditSite` |

---

## 9. Prior incident (context)

`docs/INCIDENT-FINANCE-PL-COMPONENT-LOSS-2026-11-23.md` — stale-tab full replace + autosave wiped components. Mitigations: explicit setup Save, diffs, non-destructive `replace_site_structure`, `ledger_change_history`, activity audit tags.

Recovery SQL: `supabase/recovery/finance_pl_2026-11-23/`.

---

## 10. Tests (existing)

- `tests/siteLedgerSetupSave.test.js` — concurrent stale-tab diffs, no replace on incremental save, audit tags, figure path isolation.
- `tests/siteLedgerPeriodSave.test.js` — coerce/merge/error formatting.
- Helper: `tests/helpers/fakeFinanceDb.js`.
