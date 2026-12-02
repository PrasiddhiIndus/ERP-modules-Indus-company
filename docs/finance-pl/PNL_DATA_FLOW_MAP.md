# P&L / Site Ledger — Data Flow Map

**Audit date:** 2026-11-27  
**Sources:** `siteLedgerStore.js`, `SiteLedgerApp.jsx`, `siteSetupDiff.js`, finance migrations

---

## 1. Load path

```
SiteLedgerApp.bootstrap
  → loadLedgerStore()
      → finance.rpc("current_user_has_finance_admin")  [optional]
      → parallel selects: sites, revenue_heads, expense_*, structure,
         budget_versions (+ lines), period_entries (+ lines),
         cost_allocations, settings
      → buildLibrary / buildParents / buildSites / buildRecords
  → setSites / setRecords / setLibrary / setParents
  → baselineRef.current = deepClone(sites)   // Site Setup baseline
```

Period keys: `${siteCode}__${YYYY-MM}` from `period_entries.period_key` (or derived).

---

## 2. Site Setup write path

```
User edits config UI
  → mutate sites state (dirty; setupDirty)
User clicks Save
  → commitSiteSetup()
      → computeSiteSetupDiff(baselineRef, sites)
      → confirm dialog (summary)
      → saveSiteSetupChanges({ baselineSites, nextSites, actor })
          → enqueueSave → saveSiteSetupChangesInner
              → per site: insert or update finance.sites
              → NEW site only: replace_site_structure RPC
              → EXISTING: row-level insert/update/delete site_expense_structure
              → budget_versions upsert + replace_budget_lines RPC
              → log ledger_change_history (setup tables)
          → reload via loadLedgerStore OR patch baseline
      → baselineRef = deepClone(saved sites); clear setupDirty
```

**Atomicity:** Multiple PostgREST round-trips inside one `runSerialized` slot. **Not** one DB transaction across sites/structure/budget. `replace_budget_lines` / `replace_site_structure` are each `SECURITY DEFINER` functions with internal `DELETE`+`INSERT` (atomic **within that RPC**).

---

## 3. Figures write path

```
EntryForm onChange
  → local form state
  → persistForm(next) [debounced ENTRY_AUTOSAVE_MS = 450]
      → optimistic setRecords(onSave merge)
      → savePeriodRecord(site, month, entryFiguresClean(next), ctx)
          → mergePeriodEntry(existing, incoming)
          → preparePeriodRecordForSave (zeros assigned heads; fingerprint)
          → if fingerprint unchanged → skip
          → pendingPeriodRecords[key] = prepared
          → schedulePeriodFlush(key)  [PERIOD_FLUSH_MS = 450]
              → setTimeout → flushPeriodRecordNow(key)
                  → enqueuePeriodSave → syncOnePeriodRecord
                      → upsert finance.period_entries (notes, reimbursements, …)
                      → finance.replace_period_entry_lines(p_entry_id, revenue[], expense[])
                      → lastSyncedPeriodFingerprint[key] = fingerprint
```

Leave / hide:

```
visibilitychange / pagehide / beforeunload (SiteLedgerApp)
  → flushAllPendingPeriodRecords()   // fire-and-forget (no await on unload)
  → beforeunload returnValue ONLY if setupDirty (figures dirty does NOT block)
```

---

## 4. Line-replacement RPC semantics

`finance.replace_period_entry_lines(p_entry_id, p_revenue_lines, p_expense_lines)`  
(`20260807140000_finance_atomic_replace_lines.sql`):

1. `DELETE FROM revenue_entry_lines WHERE entry_id = p_entry_id`
2. `INSERT` supplied revenue rows
3. `DELETE FROM expense_entry_lines WHERE entry_id = p_entry_id`
4. `INSERT` supplied expense rows

Scope: **only lines for that `period_entries.id`**. Does **not** touch other sites/months/structure.

Client builds full line arrays from assigned heads + form values (`preparePeriodRecordForSave`). Any assigned head missing or coerced to 0 is written as 0 / omitted per coerce rules — **full replace of that period’s lines**, not a sparse patch.

---

## 5. Structure replace RPC semantics

`finance.replace_site_structure` (post `20261123150000`):

- For **existing** sites with non-empty payload: **additive / non-destructive** (documented in incident mitigation).
- Empty payload blocked for existing sites.
- Site Setup **incremental** path uses row-level DML, not this RPC.
- **New site** creation still calls `replace_site_structure`.

---

## 6. Concurrent browsers / tabs

| Concern | Behaviour |
|---------|-----------|
| Same tab overlapping figure saves | Serialized via `saveChain`; pending map keeps **latest** queued payload per key before flush |
| Two tabs same period | Independent heaps; **last successful write wins**; no `updated_at` / revision gate on period save |
| Two users Site Setup | Diff vs each tab’s `baselineRef`; stale baseline can delete rows the other user added if still in “delete” set |
| Cross-tab pending drafts | Not shared (module maps only) |

---

## 7. Read vs write calculation consistency

| Consumer | Spreads in expense? |
|----------|---------------------|
| SiteLedgerApp Entry / Overview / Reports (local calc) | Yes |
| `vw_site_period_summary` / portfolio SQL views | **No** (direct lines only) |
| Exports from SiteLedgerApp | Follow UI stack |

---

## 8. Audit / recovery data flow

| Mechanism | What it records |
|-----------|-----------------|
| `finance.ledger_change_history` | Site Setup table mutations (before/after JSON) |
| Activity log via `x-erp-activity` | `site_setup_save`, `figure_save`, flush tags |
| Period line history | **Not** in `ledger_change_history` |
| Point-in-time restore of figures | Relies on DB backups / recovery SQL folders — **not** in-app version restore for period lines |
