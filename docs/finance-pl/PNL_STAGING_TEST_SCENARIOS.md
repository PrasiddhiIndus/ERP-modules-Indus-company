# Finance → P&L — Staging Test Scenarios (RC)

**RC:** `PNL-RC-2026-11-27`  
**Run on:** approved staging only  
**Record:** scenario ID, result (Pass/Fail), evidence (screenshot / SQL output), operator

Flags: start **OFF**. Atomic/explicit scenarios require temporary staging-only enablement after migration.

---

## S1 — Failed save (network / RPC error)

**Setup:** Flags OFF. Open Figures for a writable site/period.  
**Steps:**  
1. Change an amount.  
2. Simulate failure (block network in DevTools, or break RPC temporarily).  
3. Trigger Save / autosave flush.  
**Expect:** Error visible; on-screen values retained; reload does **not** show the failed write as committed; retry succeeds when network restored.  
**Pass criteria:** No silent success; no partial blanking of the form.

---

## S2 — Concurrent users (same period)

**Setup:** Two browsers/users with access to the same site. Migration applied. Prefer Atomic ON for OCC.  
**Steps:**  
1. Both open same site/period.  
2. User A saves amount X.  
3. User B (stale) saves amount Y without refresh.  
**Expect (Atomic ON):** B gets revision conflict; B’s working copy/draft kept; A’s committed values remain until B resolves.  
**Expect (Atomic OFF / legacy):** Document actual behaviour (last-write-wins risk) — do not treat as OCC pass.  
**Pass criteria (Atomic):** No silent overwrite of A without conflict UX.

---

## S3 — Stale revision rejection

**Setup:** Atomic ON.  
**Steps:**  
1. Note `_revision` / server revision after load.  
2. Save once successfully (revision bumps).  
3. Force a second save with old expected revision (second tab or crafted retry).  
**Expect:** `REVISION_CONFLICT`; no amount change from stale payload; UI keeps local draft.  
**Pass criteria:** DB amounts match winner; loser does not clear draft.

---

## S4 — Draft recovery

**Setup:** Explicit Save ON (staging QA).  
**Steps:**  
1. Edit figures; do not save to DB.  
2. Confirm draft chip / IndexedDB write.  
3. Hard refresh.  
4. Resume draft; then Discard draft.  
**Expect:** Resume restores working values without claiming DB commit; Discard returns to server snapshot.  
**Pass criteria:** No auto-apply over newer server without review when conflict.

---

## S5 — Idempotent retry (commit then network loss)

**Setup:** Atomic ON; migration applied.  
**Steps:**  
1. Save with request id R; confirm DB commit (revision N).  
2. Simulate client not receiving response.  
3. Retry identical payload + same request id R.  
**Expect:** Idempotent replay; revision still N; line amounts not doubled.  
**Pass criteria:** Sum of revenue/expense lines unchanged vs post-first-commit.

---

## S6 — Same request id, different payload

**Setup:** Atomic ON.  
**Steps:** After successful save with request id R, retry R with different amounts.  
**Expect:** Original commit retained (no silent overwrite).  
**Pass criteria:** DB matches first payload.

---

## S7 — Transaction rollback on line failure

**Setup:** Staging SQL / harness capable of forcing line-replace failure inside atomic RPC (or use staging test pack).  
**Expect:** Header notes and lines roll back together; no notes-without-lines.  
**Pass criteria:** Pre/post checksums equal on failure path.

---

## S8 — Historical financial integrity (Site Setup remove)

**Setup:** Flags OFF or Atomic ON. Site with historical expense lines for child C.  
**Steps:**  
1. Edit structure; remove C from site.  
2. Observe dependency panel.  
3. Save.  
**Expect:** Structure no longer lists C; `expense_entry_lines` for past periods still present; reports still show historical expense for those periods as designed.  
**Pass criteria:** Amount sums for historical periods unchanged.

---

## S9 — Site structure concurrency

**Setup:** Atomic ON. Two users edit structure.  
**Expect:** Stale `setup_revision` rejected; winner’s structure kept; loser prompted to reload/keep draft.  
**Pass criteria:** No silent full structure clobber of unseen rows.

---

## S10 — RLS / user_site_access

**Setup:** User without `user_site_access` for site S.  
**Expect:** Cannot save figures/structure for S; permission error user-friendly.  
**Pass criteria:** No data written for S.

---

## S11 — New period under concurrency

**Setup:** Atomic ON. Two users create first entry for same new period.  
**Expect:** One success; other conflict or safe unique handling; no duplicated money.  
**Pass criteria:** Single period_entries row; coherent line set.

---

## S12 — Migration rollback integrity

**Setup:** Staging after successful Phase 3 tests.  
**Steps:** Run rollback SQL; verify amounts; optional re-apply.  
**Expect:** RPCs gone; financial amounts intact; app with flags OFF still usable on legacy path.  
**Pass criteria:** Before/after amount recon match (ignore disposable `2099-*` test rows if cleaned).

---

## Sign-off table

| ID | Result | Operator | Date | Notes |
|----|--------|----------|------|-------|
| S1 | | | | |
| S2 | | | | |
| … | | | | |
| S12 | | | | |
