# Finance → P&L — Audit & Recovery Gap (RC)

**RC:** `PNL-RC-2026-11-27`  
**Status:** Gap documented; **not implemented** in applied migrations  
**Constraint:** Any future change must be **additive**; no rewrite/delete of historical financial amounts

---

## Current state

| Capability | Today |
|------------|--------|
| Client `_audit` on period records (`updatedBy` / `updatedAt`) | Present via `buildPeriodAuditMeta` |
| Activity enqueue on saves (`trigger` / `action` / batch) | Present in `siteLedgerStore` serialization |
| Structured client event builder | `site-ledger/audit/financeAuditEvent.js` (does not persist by itself) |
| Server version history of period lines / setup diffs | **Missing** |
| Admin-only restore that creates a **new** revision | **Missing** |
| Immutable previous/new value ledger | **Missing** |

Recovery requirement from the master plan: restore must create a **new** revision, never erase history.

---

## Minimum additive migration (DRAFT — do not apply yet)

**Do not place this in `supabase/migrations/` until product authorizes a follow-up phase.**  
Below is the **minimum** schema sketch for review. Names are proposals; adjust to existing audit conventions before coding.

```sql
-- DRAFT ONLY — NOT AUTHORIZED FOR APPLY
-- Additive audit ledger for finance P&L recoverability.
-- Does NOT modify period_entries amounts; does NOT drop tables.

CREATE TABLE IF NOT EXISTS finance.pl_change_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  site_id uuid REFERENCES finance.sites(id) ON DELETE SET NULL,
  period_key text,
  record_type text NOT NULL CHECK (record_type IN (
    'period_entry', 'period_lines', 'site_structure', 'site_meta', 'budget', 'spread'
  )),
  operation text NOT NULL CHECK (operation IN (
    'insert', 'update', 'delete', 'atomic_save', 'structure_diff', 'restore'
  )),
  revision bigint,
  setup_revision bigint,
  request_id text,
  transaction_id uuid,
  save_status text NOT NULL DEFAULT 'committed'
    CHECK (save_status IN ('committed', 'rejected', 'rolled_back', 'replayed')),
  previous_value jsonb,
  new_value jsonb,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_finance_pl_change_events_site_period
  ON finance.pl_change_events (site_id, period_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_finance_pl_change_events_actor
  ON finance.pl_change_events (actor_user_id, created_at DESC);

ALTER TABLE finance.pl_change_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON finance.pl_change_events FROM anon;
-- Admin/finance-admin SELECT; INSERT via SECURITY INVOKER RPCs or service_role only.
-- Exact policies must reuse finance.current_user_has_finance_admin() / site access helpers.
GRANT SELECT ON finance.pl_change_events TO authenticated;
GRANT ALL ON finance.pl_change_events TO service_role;

-- Optional later (separate approval): restore RPC that
-- 1) reads a prior event snapshot
-- 2) calls save_period_entry_atomic / apply_site_structure_diff with a NEW revision
-- 3) writes a new pl_change_events row with operation='restore'
-- Never UPDATE-in-place historical event rows; never DELETE financial fact rows for "undo".
```

### Why this is minimum

- One append-only event table covers period + structure + request id + revisions.  
- RLS can mirror existing finance admin / site patterns.  
- Restore is a **new write**, compatible with Phase 3 OCC.  
- No changes to existing amount columns or destructive drops.

### Out of scope for minimum

- Full UI history browser (can follow once table exists)  
- Cross-module ERP activity unification  
- Automatic PII scrubbing of `previous_value` / `new_value` (define retention policy first)

---

## Recommendation for this RC

1. Ship staging/UAT **without** this migration.  
2. Track as **post-UAT Phase 6 follow-up**.  
3. Authorize design review → add formal timestamped file under `supabase/migrations/` only after approval.  
4. Keep production flags OFF until Phase 3.1 + UAT + (optional) audit phase as product requires.
