# P&L / Site Ledger — Backward Compatibility Matrix

**Audit date:** 2026-11-27  
**Rule:** Prefer additive change. Breaking changes require explicit approval and dual-run period.

---

## Legend

| Status | Meaning |
|--------|---------|
| **Keep** | Must remain for production continuity |
| **Strengthen** | Same contract; safer internals |
| **Additive** | New optional surface; old path still works |
| **Behaviour change** | Same API name; observable UX/write semantics change (flag) |
| **Replace later** | Deprecate only after dual support |

---

## Routes & navigation

| Surface | Status | Notes |
|---------|--------|-------|
| `/app/accounts-finance/reports/site-ledger` | **Keep** | Primary entry |
| Legacy `/sites`, `/revenue-heads`, … | **Keep** | Still resolve to Site Ledger |
| Query params `slView`, `slSite`, `slMonth`, … | **Keep** | Extend only with new optional params |
| Sibling Finance routes (bank, master PO) | **Keep** | Out of redesign scope |

---

## Client persistence API

| Export | Status | Compat notes |
|--------|--------|--------------|
| `loadLedgerStore` | **Keep** / **Strengthen** | May return revision fields later (additive) |
| `saveSiteSetupChanges` | **Keep** / **Strengthen** | Diff semantics retained; may reject stale revision |
| `computeSiteSetupDiff` | **Keep** | |
| `savePeriodRecord` | **Keep** / **Behaviour change** | May become “enqueue for coordinator” under flag; signature retained |
| `flushPeriodRecordNow` / `flushAllPendingPeriodRecords` | **Strengthen** / **Behaviour change** | Must not remain sole safety for unload commit |
| `deleteLedgerSites` | **Keep** | |
| `mergePeriodEntry` / `preparePeriodRecordForSave` | **Keep** / **Strengthen** | Zero-fill rules must stay financially equivalent unless approved |

**Do not introduce** a second figure-save module that bypasses these exports.

---

## Database tables

| Object | Status | Notes |
|--------|--------|-------|
| `finance.sites` and head/structure/budget/period/allocation tables | **Keep** | No drop/rename/PK change |
| `finance.user_site_access` | **Keep** | |
| `finance.ledger_change_history` | **Keep** / **Additive** rows | May add period-line history table separately |
| `vw_site_period_summary` / `vw_portfolio_summary` | **Keep** | Still omit spreads unless product changes views |
| New `revision` columns / draft / audit tables | **Additive** | Nullable or defaulted; old clients ignore |

---

## RPCs

| RPC | Status | Notes |
|-----|--------|-------|
| `replace_site_structure` | **Keep** | New-site + server guards; not for incremental edit |
| `replace_budget_lines` | **Keep** | |
| `replace_period_entry_lines` | **Keep** / **Replace later** | Prefer new atomic `save_period_entry_with_lines` (name TBD) that calls same line semantics + revision; keep old RPC for rollback |
| `current_user_has_finance_admin` | **Keep** | |

---

## Permissions & RLS

| Behaviour | Status | Notes |
|-----------|--------|-------|
| Keys `finance`, `finance.pl`, `.fire`, `.safety` | **Keep** | |
| Fire/Safety as **UI** site-type filter | **Keep** | Do **not** redefine as RLS site-type without separate project |
| Admin vs `user_site_access` RLS | **Keep** | Do not weaken |
| Draft isolation by user | **Additive** | New constraint |

---

## Financial meaning

| Rule | Status |
|------|--------|
| Signed revenue; expenses = direct + amortized spreads; profit; margin | **Keep** |
| UI includes spreads; SQL views may not | **Keep** until explicit view change |
| `@@siteMeta::` in remarks | **Keep** |
| Site `code` as browser id | **Keep** |
| Period key `site__YYYY-MM` | **Keep** |

---

## UX behaviour (intentional changes under flag)

| Behaviour today | Proposed | Compat impact |
|-----------------|----------|---------------|
| Figures debounced autosave to DB | Explicit Save + drafts | **Behaviour change** — train users; flag |
| Leave-page flush figures | Prompt / draft only | **Behaviour change** |
| Optimistic records before confirm | Update committed view after confirm | **Behaviour change** |
| Site Setup explicit Save + diff | Retain; add revision reject | **Strengthen** |
| Overview/Reports layout | Redesign Phase 8 | Visual only if calcs identical |

---

## Tests

| Suite | Status |
|-------|--------|
| `siteLedgerSetupSave.test.js` | **Keep** / expand |
| `siteLedgerPeriodSave.test.js` | **Keep** / expand |
| New concurrency / draft / calc golden tests | **Additive** |

---

## Reporting & export

| Surface | Status |
|---------|--------|
| In-app reports / CSV (or equivalent) from Site Ledger | **Keep** outputs; improve UX |
| Any external consumer of finance views | **Keep** view columns; additive columns only |

---

## Incident / recovery artefacts

| Artefact | Status |
|----------|--------|
| `docs/INCIDENT-FINANCE-PL-COMPONENT-LOSS-2026-11-23.md` | **Keep** |
| `supabase/recovery/finance_pl_2026-11-23/` | **Keep** |
| Phase 0 docs under `docs/finance-pl/` | **Additive** |

---

## Compatibility checklist before each production deploy

- [ ] Existing RPCs still present  
- [ ] No dropped finance tables/columns  
- [ ] `saveSiteSetupChanges` / `savePeriodRecord` still imported by production UI path  
- [ ] Fire/Safety filter still UI-only unless approved otherwise  
- [ ] Calc golden tests pass vs baseline fixtures  
- [ ] Feature flag default preserves prior figure-autosave behaviour **until** Phase 5 sign-off (recommended)
