# P&L Phase 3 — Concurrency Protection & Atomic Period Writes

**Status:** Implemented in repo; **not applied to production**. Feature flags default **OFF**.  
**Date:** 2026-11-27  
**Scope:** Additive SQL + client wiring. No historical amount rewrites. No Phase 4.

---

## Schema changes (additive)

| Object | Change |
|--------|--------|
| `finance.period_entries.revision` | `bigint NOT NULL DEFAULT 1` |
| `finance.sites.setup_revision` | `bigint NOT NULL DEFAULT 1` |
| `finance.period_save_requests` | Idempotency ledger `(user_id, request_id)` UNIQUE |

Migration: `supabase/migrations/20261127140000_finance_period_concurrency_atomic.sql`  
Rollback notes: `…20261127140000_finance_period_concurrency_atomic.rollback.sql`

### Locking / performance

- Period save: `SELECT … FOR UPDATE` on `period_entries` (site_id, period_key).
- Structure save: `SELECT … FOR UPDATE` on `sites`.
- Index: `(site_id, period_key, revision)` on period entries.
- Contention is per site/period (figures) or per site (setup), not global.

---

## New RPCs

### `finance.save_period_entry_atomic(...)`

Single transaction:

1. Auth via `finance.current_user_can_access_site` (does not trust client).
2. Idempotent replay if `(user_id, request_id)` exists.
3. Lock period row; compare `p_expected_revision`.
4. Insert or update header + bump revision.
5. Call existing `finance.replace_period_entry_lines` (unchanged).
6. Store idempotency result.

Returns jsonb `{ ok, code, revision, … }`.  
Business conflicts return `ok:false` **without writing**.  
Line-replace failures **raise** so the whole transaction rolls back (no partial notes/lines).

### `finance.apply_site_structure_diff(...)`

Single transaction row-level structure apply:

1. Lock site; compare `setup_revision`.
2. Optional dependency block if removing children with historical expense lines.
3. Delete / upsert structure rows (never full replace).
4. Bump `setup_revision`.

Preserved: `replace_period_entry_lines`, `replace_site_structure` (new-site path).

---

## Error codes

| Code | Meaning |
|------|---------|
| `REVISION_CONFLICT` | Stale expected revision |
| `PERMISSION_DENIED` | No site access |
| `MISSING_SITE` / `MISSING_PERIOD` | Not found |
| `INVALID_DATA` | Bad payload/status |
| `DEPENDENCY_VIOLATION` | Unsafe component removal |
| `DATABASE_FAILURE` | Unexpected DB error (via raised exception) |
| `OK` | Success / idempotent replay |

---

## Client wiring

- Flag: `VITE_SITE_LEDGER_ATOMIC_CONCURRENCY` / `indus.finance.pl.atomicConcurrency` (**default OFF**).
- When ON: `syncOnePeriodRecord` uses atomic RPC; Site Setup structure uses `apply_site_structure_diff`.
- When OFF: legacy upsert + `replace_period_entry_lines` / direct structure DML (rollback path).
- Explicit figure save remains separately flag-gated (also default OFF).
- **Revision handling:** after a successful atomic save, the client **prefers the server-returned `revision`** from the RPC / `SaveCoordinator` persist result (`revision`, `_revision`, or `currentRevision`) — it does not advance revision by local `+1` guessing. Figure save in `SiteLedgerApp` and `saveCoordinator.js` follow the same rule.
- `FinanceConflictError` + `ConflictResolutionPanel` preserve working copy / draft.
- Contracts preserved: `loadLedgerStore`, `savePeriodRecord`, `saveSiteSetupChanges`.

---

## RLS / security

- Existing site RLS policies unchanged.
- New RPCs are `SECURITY INVOKER` and call `current_user_can_access_site` / admin helpers.
- `period_save_requests`: admin all; users select/insert own rows for accessible sites.
- Client-supplied permissions are not trusted.

---

## Migration safety (staging only)

1. Backup staging DB.
2. Apply `20261127140000_finance_period_concurrency_atomic.sql` on staging.
3. Smoke: load Site Ledger, confirm `revision` / `setup_revision` load.
4. Enable atomic flag for finance QA only.
5. Run automated suite + manual two-tab conflict test.
6. **Do not apply to production until approved.**

Rollback: drop new functions + `period_save_requests` (see rollback SQL). Revision columns may remain (harmless defaults).

---

## Tests

PGlite + unit suite: `tests/siteLedgerConcurrencyAtomic.test.js`  
Harness: `tests/helpers/financeConcurrencyHarness.mjs`

Covered scenarios: two-user OCC, duplicate request id, atomic rollback on bad lines, permission denied, concurrent create, stale structure delete blocked, dependency violation, coordinator keeps draft on conflict.

---

## Outstanding risks

1. Flags remain OFF until staging validation and product approval.
2. Spreads/budgets outside `apply_site_structure_diff` are still multi-round-trip (structure OCC covers the wipe vector).
3. Idempotency is per `(user_id, request_id)` — different users can still race with different keys (OCC revision handles that).
4. Production migration not run in this phase.
5. Network loss after DB commit before client ACK: retry with same `request_id` replays safely when atomic path is enabled.
