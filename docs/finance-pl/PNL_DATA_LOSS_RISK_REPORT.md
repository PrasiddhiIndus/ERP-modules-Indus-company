# P&L / Site Ledger — Data Loss Risk Report

**Audit date:** 2026-11-27  
**Method:** Static code + migration inspection only. No live DB probe.  
**Severity:** Critical / High / Medium / Low

---

## Executive summary

The November 2026 component-wipe incident drove strong **Site Setup** mitigations (explicit Save, row diffs, non-destructive structure RPC, setup change history). **Monthly figures** still use **optimistic UI + dual 450ms debounced autosave + fire-and-forget leave flush**, with **no server revision** and a **two-step upsert + full line replace** that is **not one DB transaction**. Those are the primary remaining integrity hazards.

---

## Investigation answers (requested 1–10)

### 1. Can autosave requests overlap?

| Severity | **Medium** (same tab) / **Critical** (cross-tab semantics) |
|----------|-----------------------------------------------------------|
| Files | `siteLedgerStore.js` — `runSerialized`, `schedulePeriodFlush`, `flushPeriodRecordNow`, `pendingPeriodRecords` |
| Path | Edits → `savePeriodRecord` → pending map → 450ms timer → `enqueuePeriodSave` → `syncOnePeriodRecord` |

**Same tab:** Writes are chained on `saveChain`. A new edit during an in-flight save updates `pendingPeriodRecords[key]` and may schedule another flush; the next serialized job sends the **latest** pending payload. Overlap of *HTTP* requests for the same key is avoided by the queue, but **two keys** still serialize globally (latency, not corruption).

**Cross tab:** Each tab has its own queue and pending map → overlapping writes to the same `period_entries` row **are possible**.

**Also:** `SiteLedgerApp` `persistForm` debounces **again** at `ENTRY_AUTOSAVE_MS` (450) before calling `savePeriodRecord`, which schedules another 450ms flush → up to ~900ms delay and dual timers (`visibilitychange` handlers exist in both App and store patterns).

---

### 2. Can an older save overwrite a newer save?

| Severity | **Critical** |
|----------|--------------|
| Files | `siteLedgerStore.js` — `syncOnePeriodRecord`, `lastSyncedPeriodFingerprint`; no `updated_at` / revision compare before upsert |
| Path | Tab A loads fingerprint F0, edits → write W1; Tab B loads F0, edits → write W2 after W1 → W2 wins regardless of intent |

**Same tab stale response:** Queue ordering reduces classic “response 1 after response 2” DB writes. Fingerprint skip can skip a no-op. **However:** optimistic `setRecords` in `EntryForm.persistForm` can show “saved” shape while a later failed/older completion path still updates fingerprints / error UI inconsistently (see §3).

**Cross tab / user:** **Last writer wins.** No optimistic concurrency on `period_entries` or line tables.

---

### 3. Can failed RPCs leave the frontend in an incorrect “saved” state?

| Severity | **Critical** |
|----------|--------------|
| Files | `SiteLedgerApp.jsx` — `EntryForm` / `persistForm` (optimistic `onSave` **before** await completes); `siteLedgerStore.js` — `schedulePeriodFlush(...).catch(() => {})`; generation / error handling in flush |

**Evidence pattern:**

1. UI merges cleaned figures into `records` immediately when scheduling save.
2. Flush errors are swallowed at schedule boundary (`.catch(() => {})`), so callers may not surface failure.
3. If upsert succeeds and `replace_period_entry_lines` fails, notes/header may persist while lines are empty or previous delete already applied **inside** the RPC — see §8. Client may still hold optimistic full figures.

**Fingerprint:** On failure, `lastSyncedPeriodFingerprint` should not advance (verify per-branch); user can retry. Optimistic records can still diverge from DB until reload.

---

### 4. Can line-replacement remove unrelated records?

| Severity | **High** (same period) / **Low** (other periods) |
|----------|--------------------------------------------------|
| Files | `replace_period_entry_lines` in `20260807140000_finance_atomic_replace_lines.sql`; `preparePeriodRecordForSave` in `siteLedgerStore.js` |

**Unrelated sites/months:** RPC filters by `p_entry_id` only → **does not** delete other periods’ lines.

**Same period:** Full delete+insert of **all** revenue/expense lines for that entry. Client must send the **complete** intended set. If `preparePeriodRecordForSave` zeros every assigned head not present in the incoming form, a **partial form** (navigation race, incomplete merge) can **zero legitimate amounts** for that month — data loss for that period, not “other” periods.

**Site structure:** Figure save path does **not** call structure replace (covered by `siteLedgerSetupSave` tests). Severity for “unrelated structure wipe via figures” is **Low / mitigated** for current code.

---

### 5. Can stale site configurations overwrite another user’s changes?

| Severity | **High** (residual) / was **Critical** pre-mitigation |
|----------|------------------------------------------------------|
| Files | `SiteLedgerApp.jsx` — `baselineRef`, `commitSiteSetup`; `saveSiteSetupChangesInner`; `computeSiteSetupDiff` |

**Current design:** Explicit Save; diff vs tab-local baseline; row-level structure DML for existing sites; destructive empty replace blocked server-side.

**Remaining risk:** Tab A baseline lacks components Tab B added and saved. Tab A’s diff still lists those rows as **deletes** if A never refreshed. Saving A **removes** B’s components. No server revision / etag on setup commit. Setup is multi-round-trip → partial apply possible mid-failure.

---

### 6. Can page navigation interrupt or partially execute saves?

| Severity | **Critical** |
|----------|--------------|
| Files | `SiteLedgerApp.jsx` — `visibilitychange` / `pagehide` / `beforeunload`; `flushAllPendingPeriodRecords` |

- Leave flush is **not awaited**; browser may kill the tab mid-upsert or mid-RPC.
- `beforeunload` prompts only when **`setupDirty`**; **unsaved figure drafts do not block navigation**.
- Partial execution → see §8 (header vs lines).
- In-app route changes may flush pending maps but still race with React unmount / optimistic state.

---

### 7. Does the diff implementation have race conditions?

| Severity | **High** |
|----------|----------|
| Files | `siteSetupDiff.js` — `computeSiteSetupDiff`; `saveSiteSetupChangesInner`; tests in `siteLedgerSetupSave.test.js` |

**Documented / tested:** Concurrent stale-tab scenarios for setup; incremental path avoids full replace.

**Races still present:**

- Baseline is client memory only; no compare-and-swap against DB.
- Between `computeSiteSetupDiff` and last DML, another session can change structure → diff is stale.
- Multi-site loop: site 1 committed, site 2 fails → inconsistent portfolio vs UI “save failed” messaging depending on error handling.
- Figure path: `mergePeriodEntry` + fingerprint vs concurrent remote writes — local fingerprint cannot detect remote changes.

---

### 8. Are current database operations atomic?

| Severity | **Critical** (figures end-to-end) / **High** (setup end-to-end) |
|----------|------------------------------------------------------------------|

| Operation | Atomic? | Notes |
|-----------|---------|-------|
| `replace_period_entry_lines` **body** | Yes (single function) | DELETE+INSERT inside one function call |
| `period_entries` upsert **then** RPC | **No** spanning transaction from client | Two round-trips; failure after upsert can leave notes without matching lines (or lines replaced while client thought failure) |
| `replace_budget_lines` / `replace_site_structure` | Atomic **per RPC** | |
| Full Site Setup save | **No** | Many statements / RPCs per site |
| `runSerialized` | Client queue only | Does not provide DB atomicity |

**Not verified in this audit:** Whether PostgREST wraps each RPC in a single transaction (typical for one `SELECT rpc` call — **assumed** for single RPC; **not** assumed across upsert+rpc).

---

### 9. Can historical financial entries become orphaned?

| Severity | **Medium** |
|----------|------------|
| Files | Structure delete in setup save; FK definitions in finance migrations |

**If FKs** from `expense_entry_lines.child_head_id` → `expense_child_heads` are `ON DELETE RESTRICT` / not cascade: deleting a structure membership row does **not** delete historical lines (lines reference heads, not structure rows). Removing a child from **structure** can hide the head in UI while lines remain → “orphan” from UX (amount still in DB, missing from entry grid if assignment-driven).

**If cascade** from head delete: deleting a **master** child head could wipe history — Site Setup normally removes **structure** rows, not master heads. **Exact FK ON DELETE behaviour should be re-confirmed in live `\d` if deploying deletion UX changes** — migrations show references; audit did not run live DB.

Spreads (`cost_allocations`) keyed by `external_id` — structure edits do not automatically clean allocations (**Medium** consistency risk).

---

### 10. Can the current audit mechanism recover accidentally modified data?

| Severity | **High** (gap) |
|----------|-----------------|
| Files | `ledger_change_history` (setup); activity `x-erp-activity`; recovery folder `supabase/recovery/finance_pl_2026-11-23/` |

| Data class | In-app recoverable from history? |
|------------|----------------------------------|
| Site Setup structure / budgets (post-guard migration) | **Partial** — `ledger_change_history` before/after; admin SQL / tooling, not full guided UI restore in SiteLedgerApp |
| Period revenue/expense **lines** | **No** dedicated version table found |
| Failed figure attempts | Activity tags only; not full previous line payloads |
| Pre-incident wipes | Offline recovery SQL, not product feature |

**Conclusion:** Audit can support **investigation** of setup damage; it is **not** a reliable product restore path for monthly figures.

---

## Prioritized finding register

| ID | Severity | Finding | Primary locus |
|----|----------|---------|---------------|
| R1 | **Critical** | Cross-tab / multi-user last-write-wins on period figures; no revision | `syncOnePeriodRecord` |
| R2 | **Critical** | Upsert + line RPC not one client transaction; leave flush can truncate mid-flight | `syncOnePeriodRecord`, leave handlers |
| R3 | **Critical** | Optimistic UI + swallowed flush errors → false “saved” / silent loss | `persistForm`, `schedulePeriodFlush` |
| R4 | **Critical** | Navigation does not guard dirty figures; fire-and-forget flush | `beforeunload` / `flushAllPendingPeriodRecords` |
| R5 | **High** | Full period line replace + zero-fill assigned heads → partial form can wipe month | `preparePeriodRecordForSave` |
| R6 | **High** | Stale Site Setup baseline can still delete another user’s components | `commitSiteSetup` + diff |
| R7 | **High** | Setup save not multi-statement atomic | `saveSiteSetupChangesInner` |
| R8 | **High** | No period-line version history / restore | schema gap |
| R9 | **Medium** | Dual debounce + duplicate visibility flush paths | App + store |
| R10 | **Medium** | Structure removal vs historical lines / spreads UX orphans | setup delete + entry grid |
| R11 | **Medium** | SQL summary views omit spreads vs UI | views vs `calcSite` |
| R12 | **Low** | `replace_site_structure` on new sites only for setup path | mitigated for edit |

---

## What was **not** inventable / not verified live

- Production row counts, live RLS evaluation, exact PostgREST transaction wrapping across two REST calls.
- Whether any unpublished migration exists only on remote (repo migrations were inspected).
- Runtime behaviour of every React Strict Mode double-effect on flush (static risk only).
