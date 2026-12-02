# P&L / Site Ledger — Implementation Plan (Phases 1–10)

**Audit date:** 2026-11-27  
**Gate:** No Phase 1+ coding until product owner approves this plan and the risk report.  
**Constraint:** Preserve `loadLedgerStore` / `saveSiteSetupChanges` / `savePeriodRecord` contracts; additive DB only; no destructive schema renames.

---

## Guiding principles

1. Financial integrity > UX convenience > visual polish.
2. Strengthen existing persistence boundary; do **not** add a parallel `financeApi` for figures.
3. Feature-flag or route-level rollout; keep current Site Ledger operational.
4. After each phase: tests, file list, compatibility notes, residual risks.
5. Stop and escalate before any migration that rewrites historical rows.

---

## Phase 0 — Repository audit *(this delivery)*

**Deliverables:**  
`PNL_CURRENT_ARCHITECTURE.md`, `PNL_DATA_FLOW_MAP.md`, `PNL_DATA_LOSS_RISK_REPORT.md`, `PNL_IMPLEMENTATION_PLAN.md`, `PNL_BACKWARD_COMPATIBILITY_MATRIX.md`

**Exit:** Stakeholder approval of remediation priority.

---

## Phase 1 — Working-copy engine + Save Coordinator

**Goal:** Separate ORIGINAL / WORKING / COMMITTED; all writes go through a coordinator.

| Work | Detail |
|------|--------|
| State layer | Immutable snapshots + mutable working copies for setup + period keys; dirty tracking |
| Save Coordinator | Lock per `(site, period)` / site-setup; no overlapping writes; stale-response ignore; never clear dirty until DB confirm |
| Wire figures | Stop treating debounce as production commit; coordinator calls **existing** `savePeriodRecord` / flush APIs (or thin wrappers that keep signatures) |
| Wire setup | Keep `saveSiteSetupChanges`; coordinator owns baseline refresh **after** success only |
| UI contract | Explicit Save for figures (flag-gated); remove false optimistic “committed” |

**Addresses:** R3, parts of R1/R4  
**Tests:** Unit tests for coordinator (lock, stale response, dirty retention on failure)  
**Compat:** Callers of store exports unchanged; behaviour of autosave may change behind flag

---

## Phase 2 — Draft persistence & recovery

**Goal:** Survive refresh / crash without writing production tables until explicit Save.

| Work | Detail |
|------|--------|
| Storage | Prefer IndexedDB (user + site + period + revision + timestamp); evaluate optional server draft table later |
| UX | Explicit Resume / Discard; never silent restore over newer server |
| Security | Isolate by user id / session; warn on shared devices |
| Remove | Dangerous automatic leave-page **production** flush as primary safety net |

**Addresses:** R4, draft aspects of R3  
**Compat:** No change to finance table shapes

---

## Phase 3 — Concurrency & conflict management

**Goal:** Server-enforced optimistic concurrency.

| Work | Detail |
|------|--------|
| Schema (additive) | e.g. `revision` / `updated_at` on `period_entries` and setup-relevant rows **or** RPC compare-and-swap |
| Atomic write | Prefer **single** RPC: upsert entry + replace lines + revision check in one function |
| Conflicts | Surface both sides; no silent last-write-wins for same record |
| Stale setup | Reject save if server structure revision ≠ baseline revision |

**Addresses:** R1, R2, R6, R7  
**Compat:** Additive columns + new/extended RPCs; keep old RPCs callable until cutover  
**Risk gate:** Migration design review before apply

---

## Phase 4 — Site Setup redesign

**Goal:** Explicit edit mode, change summary, dependency-aware delete.

| Work | Detail |
|------|--------|
| UX | View vs Edit; preview diff; confirm |
| Safety | Block delete of components with historical lines unless archive workflow |
| Persist | Existing diff save only; never full replace for existing sites |
| Refresh | Reload baseline after success / conflict |

**Addresses:** R6, R10  
**Compat:** `saveSiteSetupChanges` retained

---

## Phase 5 — Figures redesign

**Goal:** Spreadsheet UX + validation + explicit commit; preserve calculations.

| Work | Detail |
|------|--------|
| Remove production autosave | Replace with working copy + draft + Save |
| Validation | Revenue / expense / reimbursements / spreads / period |
| Persist | Still `savePeriodRecord` → (eventually) atomic RPC |
| Nav guard | `beforeunload` / router block on dirty figures |

**Addresses:** R4, R5, R9  
**Compat:** Formula unchanged; RPC payload shape preserved

---

## Phase 6 — Audit & version history

**Goal:** Additive history for period lines + admin restore (new revision).

| Work | Detail |
|------|--------|
| Reuse | Extend patterns from `ledger_change_history` / activity tags |
| UI | History tab: compare, who/when, restore selected values |
| RLS | Admin-only restore |

**Addresses:** R8  
**Compat:** Append-only history; no erase

---

## Phase 7 — Calculation isolation & reconciliation

**Goal:** Single calculation module; UI imports it; tests lock current behaviour.

| Work | Detail |
|------|--------|
| Extract | SiteLedgerApp `calcSite` / recognized expenses → `calculations/` |
| Tests | Golden fixtures: spreads in, signs, margins |
| Docs | Explicit: SQL views ≠ UI P&L until views updated (out of scope unless approved) |

**Addresses:** R11  
**Compat:** Numeric results must match pre-extract fixtures

---

## Phase 8 — Full UI/UX redesign

**Goal:** Overview / Sites / Site workspace / Config / Figures / Reports per product brief.

| Work | Detail |
|------|--------|
| Split | Break `SiteLedgerApp.jsx` into `site-ledger/` modules |
| Patterns | Prefer AdminUi / existing Finance design language |
| Feature flag | Old shell vs new shell until parity |

**Depends on:** Phases 1–5 stability

---

## Phase 9 — Regression & performance

**Goal:** Expand automated suite; perf for large grids.

| Suites | Concurrent tabs, network fail, stale response, component delete with history, calc reconciliation, permissions |
| Perf | Avoid full portfolio recalc per keystroke; virtualize large tables |

---

## Phase 10 — Staging & controlled rollout

1. Staging migration + backup verify  
2. Flag ON for finance admins  
3. Monitor activity / error rates  
4. Full rollout  
5. Rollback: flag OFF; keep additive columns; do not drop history  

---

## Prioritized remediation order (if approval is partial)

| Priority | Item | Phase |
|----------|------|-------|
| P0 | Explicit figure Save + dirty nav guard + stop silent flush-as-commit | 1–2, 5 |
| P0 | Atomic period write RPC + revision | 3 |
| P1 | Setup revision / reject stale baseline deletes | 3–4 |
| P1 | Draft recovery (IndexedDB+) | 2 |
| P2 | Period audit / restore UI | 6 |
| P2 | Calc extraction + tests | 7 |
| P3 | Full UX redesign | 8 |
| P3 | View/SQL spread alignment (product decision) | 7 optional |

---

## Rollback strategy (high level)

| Layer | Rollback |
|-------|----------|
| UI flag | Revert to current SiteLedgerApp shell |
| Client | Redeploy previous frontend; store API names unchanged |
| DB | New RPCs unused; columns nullable unused; **do not** DROP in emergency |
| Data | History tables enable selective restore |

---

## Out of scope until approved

- Changing profit/margin formulas  
- Making SQL views include spreads without explicit product sign-off  
- Weakening RLS or converting Fire/Safety keys into RLS site-type rules  
- Parallel persistence stack bypassing `siteLedgerStore`

---

## Implementation status (checkpoint 2026-11-27 — local redesign)

| Phase | Repo status | Remote / prod |
|-------|-------------|---------------|
| 0 — Audit | **Done** | n/a |
| 1 — Save Coordinator | **Done** (flags default OFF) | n/a |
| 2 — Draft recovery | **Done** (explicit-save flag OFF) | n/a |
| 3 — Concurrency + atomic RPCs | **Done** in repo | **0** production/staging applies |
| 3.1 — Staging validation | Prep package ready | **BLOCKED** — no approved non-prod project |
| 4 — Site Setup redesign | **Local complete** (deps UX, conflict panel, view/edit) | Not validated remotely |
| 5 — Figures redesign | **Local complete** (dense entry; flags OFF → legacy default) | — |
| 6 — Audit history | Client event builder only | Server recovery TBD |
| 7 — Calc extraction | **Done** (`ledgerMath` + `siteLedgerCalcs` + recon tests) | — |
| 8 — Full UI redesign | **Local complete** — modular pages + erpUi | UAT pending |
| 9–10 — Regression / rollout | Local suite expanded; staging pending | **NOT READY** |

**Automated tests (local only):** **203 passed** / 0 failed (`tests/siteLedger*.test.js` + `financePlSiteAccess.test.js`). **No** remote staging counts.

**RC:** `PNL-RC-2026-11-27` — architecture **frozen**; see `PNL_RELEASE_CANDIDATE.md`, staging package, UAT checklist, scenario pack, audit gap draft.  
**Report:** `PNL_LOCAL_REDESIGN_IMPLEMENTATION_REPORT.md`  
**Production:** **NOT READY** — `PNL_FINAL_PRODUCTION_READINESS.md`.

**Flags (unchanged):** `explicitFigureSave` OFF, `atomicConcurrency` OFF.
