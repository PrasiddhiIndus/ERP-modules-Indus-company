# P&L module — multi-user concurrency, data-integrity and destructive-operation audit

Date: 13 Dec 2026 · Scope: `finance.pnl_*` (migrations `20261214100000`–`170000`), the API layer, actions, forms and all 11 screens.
Method: read every write RPC, trigger, constraint and RLS policy; reproduced each suspected defect as a failing PGlite test (real migrations, separate signed-in users) **before** changing code; fixed; re-ran.
Nothing was written to production. Nothing is committed. Migration `20261214180000` was applied to production **by you**; verified read-only on 13 Dec 2026 (§0).

## 0. Production verification after `20261214180000` (read-only, 13 Dec 2026)

Evidence: `docs/profit-loss/production-verification-2026-12-13/after-180000/`. Only `select` queries were run; no write RPC, migration or rollback was executed.

| Check | Result |
|---|---|
| `supabase/manual/finance_pnl_verification.sql`, all 11 checks (tables, RLS, writes, anon read, internal functions, policies, audit, library, settings, Site Ledger, access key) | **all `ok`** |
| Function bodies: production vs. PGlite with all 9 migrations | 64 = 64; none missing or extra; **no body differs** — both updated functions (`pnl_add_contract_component`, `pnl_set_contract_component_status`) match the migration |
| Catalog inventory (tables, columns, constraints, indexes, triggers, policies, grants, library, settings) | match. Two known, harmless differences: source checksums differ only by CRLF line endings (W7), and Postgres 17 adds `MAINTAIN` for `service_role` only. Library rows (43) and settings (1) are equal; only the sort order differs (collation) |
| Site Ledger catalog (tables, views, functions, triggers, policies, grants, default ACL, catalog md5) vs. the snapshot taken before any P&L migration | **identical** |
| P&L row counts | sites, contracts, components, budgets, monthly figures, spreads, site access, access grants, request log: **0**. Audit log: 43 (the library and settings seed). No business data was created or changed |
| Rollback integrity (local PGlite only — never run in production) | rolling back `20261214180000` restores both functions to exactly the `20261214170000` state (body, security definer, `search_path`, grants); re-applying, and applying twice, gives the fixed functions again |

## 1. Verdict

**Not production-ready for writes. Writes stay OFF** (`VITE_PNL_WRITES_ENABLED` unset). Every defect found is fixed and covered by tests, the production schema matches the reviewed migrations, and Site Ledger is unchanged — but write behaviour has only been proven in PGlite (one connection, simulated users). Production readiness for writes needs:

1. The real-Supabase write validation in §6 on a non-production project (none exists yet). Production must not be used for it.
2. Your explicit approval to turn writes on, and the P&L access keys given to users by you.

Read-only use in production is ready: verified in §0 and §8.

## 2. Risk register

| ID | Severity | Risk | Status |
|---|---|---|---|
| R1 | **Critical** | Monthly Figures "Keep my entries" overwrote another user's saved values in fields this user never touched, and deleted their item lines | **Fixed** (client) |
| R2 | **Critical** | Budget editor saved / published / discarded over a draft changed by someone else after it was opened | **Fixed** (client) |
| R4 | **High** | Retire a parent → its children retired; restore the parent → children stayed retired: the parent came back empty | **Fixed** (migration applied, verified) |
| R5 | **High** | Re-adding a retired child under another parent moved it — and all its past figures, estimates and spreads — to that parent | **Fixed** (migration applied, verified) |
| R7 | Medium | After a save whose response was lost on every retry, clicking Save again created a duplicate (spreads: double amortized cost) | **Fixed** (client) |
| R6 | Medium | Saving a budget draft deleted draft lines of retired items that the editor does not show | **Fixed** (client) |
| R8 | Medium | Closing or reloading the tab with unsaved entries lost them without warning | **Fixed** (client) |
| R3 | Low | Margins card saved with the latest version, not the one it was edited from (administrators only) | **Fixed** (client) |
| L1 | Medium | Leaving the P&L page through the ERP sidebar (or any link) with unsaved entries did not warn | **Fixed** (P&L module only): links are intercepted and the user is asked first. Browser Back is not intercepted; entries survive it (L2 fix) |
| L2 | Medium | Session expiry: if signing in again reloaded the page, unsaved entries were lost | **Fixed**: monthly-figure and budget entries are kept in the browser tab for the signed-in user and shown again (never saved automatically) |
| L3 | Low | Component add / retire / reorder use the **contract** version: two users changing different items of one contract get a (safe) conflict | Accepted (safe) |
| L4 | Low | `pnl_set_site_access` / `pnl_set_access_grant` have no version: last administrator wins (each call sets a full value, nothing is merged or deleted besides the named grant) | Accepted |
| L5 | Low | Renaming a library component renames it in every site's history (by design; the audit log keeps the old name) | Accepted |
| L6 | Low | Amortization installments are rebuilt by delete + insert and not audited row by row (derived rows; the schedule change is audited; closed months block the rebuild) | Accepted |
| L7 | Low | The request log replays by id without comparing arguments (the client now reuses an id only for identical arguments) | Accepted |
| L8 | Low | Draft-creation conflict says "published or discarded by someone else" when someone else created the draft | Open (wording) |
| L9 | Low | Margins edits do not mark the page as having unsaved entries | **Fixed** (lint and build only; no automated test — static render tests do not run effects) |

## 3. Defects: evidence, cause, fix

All evidence is reproducible: `npx vitest run tests/financePnlAudit.test.jsx`. "Before" results are from the first run against the unchanged code (with `forms.js` holding an exact copy of the screens' logic at the time).

### R1 — Critical — "Keep my entries" overwrote other users' figures
- **Reproduction** (`R1 ·` test): B saves guards 41,000, adds supervisors 9,000 and a note; A (opened earlier) changes only sale revenue → conflict → "Keep my entries" → save. **Before:** the form A saved still held guards 40,000, no supervisors line and the old note, at the latest revision, so the save replaced B's guards value, **deleted B's supervisors line** (blank → 0 → delete) and reverted B's note. The banner claimed "Your entries are shown on top of their latest figures", which was not true.
- **Root cause:** `views/EnterFiguresView.jsx` sent the **whole form** (every item, revenue line, reimbursement list and notes) and, after "keep mine", sent it with the **latest** revision — turning the version check off for fields the user never touched. RPC `pnl_save_monthly_figures` behaves correctly: it only changes keys it is sent.
- **Fix:** `forms.js` — `monthChanges` (what the user changed), `monthSavePayload` + `actions.saveMonth → onlyChanged` (send only those fields), `rebaseMonthDraft` ("keep mine" = latest saved month + this user's changes; the screen shows the merged values before the user saves again). The view keeps `base` (form as loaded) beside `form`; a save with no changes does nothing.
- **After:** B's 41,000, 9,000 and note are kept; A's revenue is saved; only that month's row and revenue lines changed (snapshot diff).

### R2 — Critical — budget editor overwrote a newer draft
- **Reproduction** (`R2 ·`): A opens the editor; B saves the draft (uniforms 2,500); A's data reloads (any save, Refresh, or "Load latest" after a conflict); A saves. **Before:** saved without conflict — B's 2,500 replaced. The common path: A saves → conflict → "Load latest" → the editor keeps A's old fields → Save again → overwrite.
- **Root cause:** `SiteSetupView.jsx` `BudgetEditor` filled its fields once but `actions.saveBudgetDraft`, `publishBudgetDraft` and `discardBudgetDraft` used `rec.budgetDraft.rowVersion` from the **currently loaded** data at click time.
- **Fix:** `forms.budgetFormOf` records `baseDraftId` / `baseVersion`; save, publish and discard use the form's version; the editor follows the latest draft only while it has no unsaved changes, and re-reads it after "Load latest".
- **After:** A gets a conflict; nothing changes in the database (snapshot diff empty); publishing the unseen draft is also refused.

### R4 — High — restoring a parent left its children retired
- **Reproduction** (`R4 ·`): retire parent "Overheads" (its child "Uniforms" is retired with it), restore the parent. **Before:** "Uniforms" stayed `retired`; with no figures it is hidden, so the parent reappeared empty.
- **Root cause:** RPC `finance.pnl_set_contract_component_status` retires `id = cc.id or parent_id = cc.id` but restores only `id = cc.id`. Table `pnl_contract_components`, trigger `pnl__contract_components_check` (correctly refuses restoring a child under a retired parent).
- **Fix:** migration `20261214180000`: restoring a parent also restores children retired **in the same retirement** (`retired_at` equal to the parent's); children retired on their own earlier stay retired.

### R5 — High — re-adding moved a component's history to another parent
- **Reproduction** (`R5 ·`): "Supervisors" (under Manpower, with March figures) is retired, then re-added under Overheads. **Before:** accepted; `parent_id` changed, so its March figures, estimates and spreads now roll up under Overheads in every report.
- **Root cause:** RPC `finance.pnl_add_contract_component` re-activated the existing row with `parent_id = v_parent.id`.
- **Fix:** migration `20261214180000`: re-adding restores the component under its original parent only; another parent is refused with a message naming the original parent.

### R6 — Medium — budget save deleted hidden lines
- **Reproduction** (`R6 ·`, proven by mutation: with the old line restored the test fails, `undefined` instead of `2.00`): a draft has a line for "Supervisors", which is then retired (it has figures, so it is not hidden from history); the editor lists active items only; saving sent "Supervisors" = 0 → line deleted.
- **Root cause:** `actions.saveBudgetDraft` built the payload for every non-hidden child (`formChildIds`), not for the items the form shows.
- **Fix:** send only items present in the form.

### R7 — Medium — duplicate on manual retry
- **Reproduction** (`R7 ·`, proven by mutation: 2 spreads without the fix): the spread save reaches the database but the response is lost on all 3 automatic attempts; the user clicks Save again.
- **Root cause:** each click used a new request id; `pnl_save_amortization_schedule` has no version or unique key on create.
- **Fix:** `api/client.js` remembers the request id of a write that failed with a network error, per Supabase client, keyed by function + arguments; an identical click reuses it (the database replays). Any other outcome forgets it; different arguments get a new id.

### R8 — Medium — tab close lost unsaved entries
- **Fix:** `PlRedesignApp.jsx` registers a `beforeunload` warning while the page has unsaved entries (`warnBeforeUnload`, unit-tested). In-app tab changes were already guarded (`guardLeave`).

### R3 — Low — margins stale version
- **Fix:** the card keeps the version it started editing from (`forms.marginsFormOf`); reproduction `R3 ·` shows the stale form is refused and the other administrator's values remain.

## 4. Verified safe (tests pass against the original backend)

| Scenario | Result |
|---|---|
| Two editors save the same month at the same revision | Second refused (conflict); nothing of it written |
| Administrator closes the month while an editor is entering it | Editor's save refused ("closed"); month unchanged |
| Component retired while another user enters figures for it | Whole save refused (validation); no partial write |
| Publish while another user edits the same draft | Stale edit refused; published lines intact |
| Two editors add the same library component | One wins; the other gets conflict, then "already part of the contract" |
| Viewer / outsider / Fire-only user writing to a Fire site they may not edit | forbidden / not_found / not_found; nothing written; Fire-only user does not see it |
| Retired component with history | Figures, totals and its screen row remain |
| Hiding a library component used by a site | Only the library row changes; site component and figures remain |
| Partial save (one field) | Only that month row + one revenue line change |
| Contract renewal | Old contract's components, budgets and figures byte-identical; old contract marked completed |
| Discard draft | Audited (discard event + one delete entry per line) |
| Lost response on a month save | Retry replays; one save; version +1 |
| Existing suites | Idempotency, injected failures, rollback, closed months, exact decimals (`financePnlActions`, `financePnlApi`, `financePnlDb`) |

Database review (no defect): every business-data RPC except access grants checks an exact `row_version` (NULL is refused); month saves take an advisory lock then `FOR UPDATE`; contract-level operations lock the contract row; one draft per contract and one version per effective month are unique indexes; omitted keys are never deleted except where the RPC documents a full list (month reimbursements — now sent only when the user changed them); hard deletes are limited to zero lines, a draft (audited), access rows and derived installments; published budget versions cannot be deleted (trigger); the audit log is immutable; lock order has no cycle (save month: advisory → month row; close month: contract → advisory → month row).

## 5. Residual risks (not fixed)

How L1 and L2 were fixed, and what remains:
- **Leaving through a link** (ERP sidebar, breadcrumbs, "Open Site Ledger"): a click listener on the P&L page stops the link while there are unsaved entries and asks "Stay / Discard and leave". New-tab clicks, downloads, other sites and links to the same page are left alone. The shared router was not changed.
- **Kept entries** (`unsavedStore.js`): monthly figures and budget editor forms are copied to `sessionStorage` while unsaved, keyed by the signed-in user's id. They are shown again after a reload, Back, or signing in again in the same tab — laid over the latest saved month (another user's save is kept), or, for budgets, refused with a conflict on save if the draft changed meanwhile. They are not restored into a closed month, a month outside the contract, a site the user can no longer edit or see, or for a different user (whose entries are deleted on sign-in). They expire after 12 hours and are removed on save or discard.
- **Remaining:** browser Back and programmatic navigation do not ask first (the entries are kept, so nothing is lost in the same tab). Entries are lost if the tab is closed after confirming the browser's own prompt, or if the browser blocks `sessionStorage`. Entries are kept in the browser in plain text for up to 12 hours — on a shared computer another person using the same tab before sign-out could see them; signing in as a different user deletes them.
- L3–L8 as in the register.

## 6. Needs a real (non-production) Supabase project

PGlite runs a single connection: "simultaneous" users were tested interleaved (both load the same version, both save). Still to prove with real connections:
1. Two sessions saving the same month / draft / contract in parallel (advisory locks, `FOR UPDATE`, unique indexes under real concurrency; no deadlocks).
2. Lost responses and retries through PostgREST and the browser's network stack.
3. RLS and RPC grants for `authenticated` with real JWTs, including Fire/Safety and per-site users.
4. The `tests/financePnlAudit.test.jsx` scenarios by hand (component retire/restore and re-add after `20261214180000`, budget drafts, month saves, keep-mine, retries, Fire/Safety and per-site access).
5. Session expiry with real Supabase sign-in: entries come back after signing in again and are saved once.

## 7. Changes made

| File | Change |
|---|---|
| `src/pages/finance/pl-redesign/forms.js` (new) | Form state and save rules (R1, R2, R3) |
| `src/pages/finance/pl-redesign/actions.js` | Month saves send changed fields; budget save / publish / discard use the form's version; budget save sends shown items only (R6) |
| `src/pages/finance/pl-redesign/api/client.js` | Request-id reuse for identical writes after a network failure (R7) |
| `src/pages/finance/pl-redesign/views/EnterFiguresView.jsx` | Base + form draft; rebase after "Keep my entries"; corrected banner |
| `src/pages/finance/pl-redesign/views/SiteSetupView.jsx` | Budget editor keeps its version; follows the latest draft only when unchanged |
| `src/pages/finance/pl-redesign/views/SettingsView.jsx` | Margins keep their version |
| `src/pages/finance/pl-redesign/PlRedesignApp.jsx` | Tab-close warning (R8); link guard (L1); restores and keeps monthly-figure entries (L2) |
| `src/pages/finance/pl-redesign/unsavedStore.js` (new) | Per-user, per-tab store of unsaved entries (L2) |
| `src/pages/finance/pl-redesign/forms.js` | `restoredMonthDraft`: when kept entries may be shown again |
| `src/pages/finance/pl-redesign/views/SiteSetupView.jsx` | Budget editor keeps and restores its entries, with a notice (L2) |
| `src/pages/finance/pl-redesign/views/SettingsView.jsx` | Edited margins mark the page as unsaved (L9) |
| `supabase/migrations/20261214180000_finance_pnl_component_lifecycle.sql` (new, **applied by you**) | R4, R5: replaces `pnl_set_contract_component_status`, `pnl_add_contract_component` (same signatures; no table, data or policy change) |
| `supabase/rollbacks/20261214180000_finance_pnl_component_lifecycle_down.sql` (new) | Restores both functions exactly as in `20261214140000` |
| `tests/financePnlAudit.test.jsx` (new) | 29 tests: reproductions R1–R7, 15 safety scenarios (incl. session expiry, closed month, stale budget), 4 unit rules, 3 store/link-guard tests |
| `tests/financePnlMigrations.test.js` | Rollback of `20261214180000` restores the exact previous functions; re-apply is clean |
| `tests/helpers/financePnlDb.js` | `pnlUpTo` option (default unchanged) |
| `tests/financePnl*.test.js(x)` | 60 s timeout per group (PGlite tests timed out under full-suite load) |

Site Ledger and other ERP modules: not changed.

## 8. Test results

| Run | Result |
|---|---|
| Audit tests, first run on the unchanged code | 11 failed / 8 passed — the R1, R2, R4, R5 reproductions failed as defects; the rest were my own test mistakes or knock-on failures, corrected (`R3`, `R6` and `R7` were re-proven by reverting each fix) |
| Audit tests after the fixes | **23 / 23 pass** |
| Mutation check (each fix reverted temporarily) | R6 and R7 fail without their fix; restored afterwards |
| All P&L tests (`tests/financePnl*`, gate) | **132 / 132 pass**, including the migration suite applying and rolling back `20261214180000` |
| Full suite (`npx vitest run`) | 1,952 pass · 69 fail · 9 skipped — **0 P&L failures**; every failure is one already attributed in `PHASE3_IMPLEMENTATION_AND_VERIFICATION.md` §6a (failing on clean `HEAD`, local `.env` flag, uncommitted-files check, or a load-dependent payroll timeout) |
| Production build | passes |
| Lint (`src/pages/finance/pl-redesign`) | clean |
| Browser, production, read only | all 10 tabs render, 0 enabled write controls, no console errors (production has no P&L rows, so editors show empty states; writes-on rendering with data is covered by `financePnlScreensWrite`) |

### Final stabilization pass (13 Dec 2026, after `20261214180000` was applied)

| Run | Result |
|---|---|
| All P&L tests + page gate (9 files) | **139 / 139 pass** |
| Migration suite | 7 / 7 pass, incl. the new lifecycle rollback / re-apply test |
| Full suite (`npx vitest run`) | 1,958 pass · 70 fail · 9 skipped. 69 are the failures already attributed (§6a of `PHASE3_IMPLEMENTATION_AND_VERIFICATION.md`). The 70th was a P&L test (`financePnlScreens` "loading every screen…") that hit the 5 s default timeout under full-suite load; the P&L groups now have 60 s limits and the P&L run above passes. A full-suite run after that change was not repeated |
| Production build | passes |
| Lint (`src/pages/finance/pl-redesign`, audit tests) | clean |
| Browser, production, read only (local dev server) | all 10 tabs render, 0 enabled write controls, no error screen, only read RPCs called, no kept entries in read-only mode. The sidebar Site Ledger link was stopped by a capture-phase listener in the page and followed normally without one (the P&L link guard itself only runs with unsaved entries, which read-only mode cannot have; its rule is unit-tested) |

## 9. Why the page shows "Read-only · Testing", and go-live steps (13 Dec 2026)

**Cause (by design, not a defect):** `src/pages/finance/pl-redesign/config.js` turns writes on only when `VITE_PNL_WRITES_ENABLED === "true"` at build time. The variable is not set in `.env` or the deployed build, so `PlRedesignApp` runs with `readOnly = true`: no write API is created, every write control is disabled, and the header shows "Read-only · Testing" plus the testing banner. With the flag on, both are replaced by the "Editing on" banner (covered by `financePnlScreensWrite`, 12/12 pass).

**Other gates, checked in order:**
1. Route `/app/accounts-finance/pl-redesign` (`App.jsx`) → page gate `canSeePnlPage`: Super Admin / Super Admin Pro, or a `pnl`, `pnl.fire` or `pnl.safety` key (`pnlPageGate`, 14/14 pass).
2. Database (unchanged, never bypassed): `pnl_has_module_access`, `pnl_is_administrator`, `pnl_can_create_sites`, `pnl_site_type_scope`, per-site `pnl_site_access`, RLS and the version and lock checks in every write RPC.

**Production state (read-only query):** 10 Super Admin / Super Admin Pro profiles; **0** profiles with a P&L key; **0** P&L sites. Migrations `20261214100000`–`180000` are applied and match the app (§0).

**Remaining blockers to real use:**
1. Real-Supabase write validation on a non-production project (§6). This cannot be done here: no such project exists.
2. Your approval to turn writes on.
3. Access keys given to the people who should use the P&L (none have one yet).
4. Sites, contracts and budgets entered by an administrator (the P&L is empty; nothing is copied from Site Ledger).

**Go-live steps (each needs your approval):**
1. Create a non-production Supabase project, apply `supabase/migrations/20261214100000`–`20261214180000` in order, run `supabase/manual/finance_pnl_verification.sql` (all `ok`), and run the §6 checks with two real users in parallel.
2. In the production deployment's environment set `VITE_PNL_WRITES_ENABLED=true`, then rebuild and deploy (`npx vite build`). To switch writes off again: unset the variable and redeploy. No data changes either way.
3. In User Management, give the `pnl` key (or `pnl.fire` / `pnl.safety` for one site type) to the named users; use per-site access in P&L Settings where needed.
4. A Super Admin creates the first site, contract and budget, saves one month, and checks the audit log. Keep Site Ledger in use until the figures are reconciled.
