# P&L module — Phase 3 implementation and verification report

Date: 13 Dec 2026 · Scope: `src/pages/finance/pl-redesign/`, `tests/financePnl*`, `docs/profit-loss/`.
Nothing is committed, deployed or applied to any database. Production stays read-only.

## 1. Status at a glance

| Area | Status |
|---|---|
| 11 screens on the real `finance.pnl_*` backend | **Done** — reads live; every write workflow built |
| Write workflows (create / edit / save / publish / close / reopen / access) | **Done in code, switched OFF** (`VITE_PNL_WRITES_ENABLED` unset) |
| Mock data and `localStorage` business logic | **Removed** (`mockData.js` deleted; no storage use left) |
| Write workflows verified | **PGlite only** (real migrations, isolated test users) |
| Page gate / User Management `pnl` keys | **Applied 13 Dec 2026 on your approval** (code only; no permission granted to anyone) |
| Real Supabase end-to-end of writes | **Blocked** — no non-production Supabase project (see §7) |
| Site Ledger | **Untouched** (no Site Ledger file, table, function, policy or key changed) |

## 2. Architecture

```
PlRedesignApp ── ctx { S (frozen data + S.ui), readOnly, perform, … }
   │  read:  api/readApi.js  (read functions only, frozen; no error-log insert)
   │         └─ loadPnlSnapshot → liveModel.toViewModel → deepFreeze
   │  write: actions.js → api/pnlApi.js → finance.pnl_* RPCs   (only when writes are ON)
   └─ views/*  (11 screens) + modals.jsx (forms) + validation.js (client checks)
```

- **Two modes** (`config.js`): read-only by default; writes only when the build sets `VITE_PNL_WRITES_ENABLED=true`. In read-only mode the page never creates the write API, so no screen can reach a write RPC (three layers: no write API object, frozen data, disabled controls).
- **One write path**: every change is one action in `actions.js` → one RPC with a request id. `ctx.perform` runs it, prevents double submission, shows success, reloads the data, and maps failures:
  - `conflict` → "Changed by someone else" dialog (Load latest, or Keep my entries on top of the latest revision — monthly figures);
  - `closed` / `forbidden` / `not_found` → message and reload;
  - `validation` → message, and field errors next to the fields;
  - `network` → "not saved … a retry cannot save twice"; `session_expired` → sign in again.
- **Data stays frozen** while editing: unsaved monthly figures live in `S.ui.efDraft` (strings as typed) and every total on the page is computed from them; budget drafts live in the editor's state. Leaving with unsaved entries asks first.
- **Edit rights per site** come from the database: administrators and all-sites-edit users edit every visible site; others are checked with `pnl_can_edit_site` only for sites where they hold an "edit" row. A test proves the result equals `pnl_can_edit_site` for every user and site.

## 3. Completed features (writes ON)

| Screen | Writes |
|---|---|
| Dashboard, Budget vs Actual, Expense Allocation, Reports | Read and export only (by design) |
| Sites | Add site (with first contract); activate / deactivate; add a contract to a site without one |
| Site Workspace | Read; links to Setup and Monthly Figures |
| Site Setup | Edit site; edit contract; renew (latest contract only); components: add parent / item (library or new name), rename (administrators — shared library), drag or Alt+↑/↓ reorder, retire, restore; **budget estimate editor** (new version pre-filled from the version in force, per-month amounts per item, revenue lines, effective month, notes; Save draft / Publish / Discard); spreads: add, edit, pause, resume, cancel |
| Contracts & Budgets | Opens the budget editor; version history |
| Components | Library: new component, rename / hide / offer (administrators); by site: retire, restore, add parent |
| Monthly Figures | Sale, reimbursements (type, description — required for Other), credit note, each item's actual and remark, notes; Save / Discard; Close / Reopen (administrators, reason required to reopen); closed months, months outside the contract and view-only access take no entries, with the reason shown |
| Settings | Margins (administrators, version-checked); P&L access: module-wide grants and per-site View / Edit (administrators) |

UI states covered on every form: loading, empty, validation (field-level), saving (busy, double-click blocked), success toast, error toast (8 s, `role="alert"`), conflict dialog, closed-month and no-permission explanations.

## 4. Security and permissions

- Database is authoritative: every RPC re-checks permission (`pnl_can_edit_site`, `pnl_is_administrator`, Fire/Safety scope), RLS limits every read. The UI only hides or disables what the database would refuse.
- Verified in PGlite as separate users (`tests/financePnlActions.test.js`, `tests/financePnlScreensWrite.test.jsx`):
  - viewer cannot save figures or edit contracts (`forbidden`);
  - Fire-only user sees only fire sites and cannot edit without an edit grant;
  - outsider: contract `not_found`, cannot grant themselves access, reads nothing;
  - site editor cannot grant site access, cannot close months, cannot change margins, cannot rename library entries;
  - all-sites-edit grant may create sites; removing it removes that right.
- `pnl` page key: **applied** (your approval, 13 Dec 2026); the same change is kept as `docs/profit-loss/page-gate/pnl-page-gate.patch` (reverse with `git apply -R`) (roles.js, Layout.jsx, sidebarNavPages.js, accessModel.js, commandDestinations.js) with its test `pnlPageGate.test.js.pending` (11 tests, passed while applied; the existing access-tree, Finance P&L and sidebar tests also passed — 69 in all). It was reversed afterwards; the shared files are byte-identical to `HEAD`. What it does:
  - `pnl`, `pnl.fire`, `pnl.safety` open the P&L page only (not Site Ledger or other Finance pages) and show the Finance section;
  - Super Admin / Super Admin Pro keep the page;
  - in User Management, "P&L (new module)" is an opt-in page under Finance with Fire / Safety scopes; granting Finance or "all pages" never ticks it;
  - Site Ledger's `finance.pl` keys are unchanged.

## 5. Database integration and calculations

- Every workflow goes through the existing RPCs (no new migration, no new dependency).
- Verified (PGlite, real migrations): idempotency (same request id → one save, replayed result, one audit entry), lost response retried safely, optimistic concurrency on site / contract / draft / spread / month / settings, whole-request rollback (a bad line rejects the whole save; nothing stored), closed-month refusal, audit log rows for close/reopen with the reason.
- Exact decimals: amounts are validated to ≤ 2 decimals on the client and stored as `numeric(18,2)`; totals come from the database. Test: 0.1 + 0.2 actuals give `direct = 0.3` exactly; revenue 100,010.20, expenses 333.64 (incl. a 333.34 last spread installment), profit 99,676.56 — all exact.
- Screen figures equal `pnl_month_summary` / `pnl_component_month` for every contract-month (existing test, still passing).

## 6. Test results (final run after the last change)

| Suite | Result |
|---|---|
| P&L suite (`tests/financePnl*`, 7 files) | **95 / 95 pass** |
| — `financePnlActions.test.js` (new) | 14 pass: every write workflow, conflicts, duplicates, lost response, injected failure, rollback, permissions, settings, access, exact decimals |
| — `financePnlScreensWrite.test.jsx` (new) | 12 pass: controls offered exactly where the database allows; edit rights equal `pnl_can_edit_site` |
| — `financePnlScreensRender.test.jsx` | 11 pass: read-only mode, every write control disabled (now also decimal and month inputs) |
| Page gate (applied) | `tests/pnlPageGate.test.js` 14 pass; nav, sidebar, access-tree, master-access, Site Ledger access tests pass (92) |
| Full regression (`npx vitest run`, after the gate) | 1,930 pass · 68 fail · 9 skipped — **0 P&L / gate failures**, none caused by this work (§6a) |
| Production build (`vite build`) | **passes** (only the existing chunk-size warning) |
| Lint (`eslint src/pages/finance/pl-redesign`) | clean |
| Browser, production, writes OFF | 10 tabs render, 0 enabled write controls, only `pnl_*` reads + 4 access RPCs, no console errors on the current code |

### 6a. Full regression and build

**After applying the page gate:** 168 files, 2,007 tests: 1,930 pass, 68 fail, 9 skipped; no failure that was not already failing before the gate; build passes. The first run after applying it found one real gap, fixed: `canSeeNavPath` (navigation lists) did not show the page to Super Admin while the sidebar did — both now use one helper, `canSeePnlPage` in `roles.js`, with 3 new tests. Browser (production, signed in, read only): sidebar shows "P&L (new module)" beside Site Ledger's "P&L"; Site Ledger, User Management and the P&L page open with no console errors.

**Before the gate (earlier run):**

Final run after the last change: **167 files, 1,993 tests: 1,915 pass, 69 fail, 9 skipped. No P&L test fails.**

How the 69 failures were attributed (not fixed: they are outside this work):
- **Fail identically on a clean checkout of `HEAD` (d3d85bb6)**, run in a temporary worktree with none of this work: 66 failures across 21 files (payroll/CTC, appointment letter, salary lock/reprocess, QA manual, maintenance, PO At Glance, compliance / IT access, Site Ledger save tests).
- **`siteLedgerConcurrencyClientFixes` › "explicit flag alone is ignored"**: the local `.env` sets `VITE_SITE_LEDGER_ATOMIC_CONCURRENCY`; with it overridden to false for the test process the file passes 19/19. `.env` and Site Ledger were not changed.
- **`payrollMisOps` › "No side effects"**: fails while any file under `src/`, `server/` or `supabase/` is uncommitted (this work, and the earlier uncommitted `src/lib/adminWfhRequests.js`). Passes on a clean checkout.
- **`salaryLoanMonthFetch`**: "No test suite found" — file unchanged from `HEAD`.
- **`payrollMisMockData` › seeding**: 5 s timeout under full-suite load; passes when run alone.

Fixed during this run (my own issues): three slow PGlite tests in `financePnlScreens*.test.*` timed out at 5 s under full-suite load → given 60 s limits; the parked gate test under `docs/` was being collected by vitest → renamed to `pnlPageGate.test.js.pending`.

Site Ledger: no Site Ledger source, migration, test or permission file is changed (`git status` on `src/pages/finance/site-ledger`, `src/pages/finance/api`, `src/services/financeApi.js` is clean). Site Ledger tests behave exactly as on `HEAD` apart from the `.env` flag case above.

## 7. Deferred — needs a real (non-production) Supabase project

These cannot be proven in PGlite and must be run end-to-end before writes are switched on in production:

1. Every write workflow through PostgREST with real JWTs (request ids, `PL4xx` error mapping through PostgREST, numeric/date JSON shapes on writes).
2. RLS and RPC grants for the `authenticated` role as applied in Supabase (PGlite emulates `auth.uid()`).
3. Two browsers saving the same month at the same time (real concurrency, not serialized test calls).
4. Network loss mid-save in a browser (retry with the same request id).
5. Month close/reopen and budget publish against real data volumes; snapshot load time with realistic row counts.
6. Fire / Safety and per-site limits with real accounts (open item W5 from Phase 2).
7. The page-gate patch in the running ERP (sidebar, route, User Management editor) once approved.

## 8. Outstanding risks and open items

- **Writes not proven on Supabase** (§7). Do not set `VITE_PNL_WRITES_ENABLED=true` for production until §7 passes.
- **Whole-portfolio load**: the screens read every row the user may see (paged). Fine at today's volume (production has 0 P&L rows); a summary RPC or per-FY loading will be needed at scale.
- **Backend gaps** (unchanged, reported in the plan §13): no server-side drafts for monthly figures (unsaved entries are per browser tab), no change-history screen for `pnl_audit_log`, user display name not in the P&L API.
- **Phase 2 open items**: W3 confirm Admin/HOD as P&L administrators; W4 `supabase migration repair --status applied 20261214100000 … 20261214170000` not run; W5 pilot account for Fire/Safety limits.
- `mockData.js` (tracked in git from the prototype) was deleted; restore from git if ever needed.

## 9. Approvals needed from you

1. ~~Apply the page-gate patch~~ — done 13 Dec 2026.
2. Provide a non-production Supabase project for §7, or explicitly approve a production pilot.
3. After §7: set `VITE_PNL_WRITES_ENABLED=true` for the build that should allow writes; grant `pnl` keys to pilot users in User Management.
4. Commit.
