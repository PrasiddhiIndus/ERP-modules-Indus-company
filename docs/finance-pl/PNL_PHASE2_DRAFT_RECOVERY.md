# P&L Phase 2 — Draft Persistence & Recovery

**Status:** Implemented (explicit-save feature flag still **default OFF**)  
**Date:** 2026-11-27  
**Scope:** Client-only. No database migrations. No RPC / calculation / store-contract changes.

---

## Draft lifecycle

```
Edit working copy
    → sanitize payload (no tokens / _audit)
    → putDraft (IndexedDB, else memory)
    → status: pending | save_failed
    → UI: “Draft modified” / storage warning if quota

Reopen site+period (flag ON)
    → evaluatePeriodDraft(serverSnapshot)
    → if differs: show Resume / Discard / Review
    → NEVER auto-apply over server data
    → conflict when serverFingerprint or sourceRevision drifted

Resume → working copy only (still uncommitted)
Discard → delete draft + restore form from server snapshot
Save changes → savePeriodRecord (existing API)
    → success + no newer pending edits → deleteDraftIfUnchanged
    → failure → draft retained (status save_failed)
    → newer tab draft → delete skipped (fingerprint / updatedAt guard)
```

### Metadata retained per draft

| Field | Purpose |
|-------|---------|
| `userId`, `kind`, `siteCode`, `periodKey`, `recordKey` | Isolation |
| `createdAt`, `updatedAt` | Lifecycle timestamps |
| `sourceRevision`, `serverFingerprint`, `payloadFingerprint` | Stale / conflict detection |
| `status` | `pending` / `save_failed` / … |
| `tabId` | Multi-tab attribution |
| `lastError` | Last failed save message (no secrets) |

---

## Multi-tab & logout

- **Conditional delete** after commit: another tab’s newer draft is kept.
- **BroadcastChannel** notifies `draft:put` / `draft:delete` (best-effort).
- **Account switch / logout:** IndexedDB (and memory fallback) drafts are **not** wiped. Coordinator clears only in-memory working copies and rebinds `userId`. Previous user’s drafts remain recoverable after re-login.

---

## Security

- Drafts store figure/setup payloads only.
- `sanitizeDraftPayload` strips `password`, `token`, `access_token`, `refresh_token`, `authorization`, `secret`, `apiKey`, `_audit`, etc.
- No auth session material is written to IndexedDB by this module.

---

## Feature flag / rollback

Unchanged from Phase 1:

- Default **OFF** (legacy autosave path).
- Enable: `VITE_SITE_LEDGER_EXPLICIT_FIGURE_SAVE=true` or `localStorage indus.finance.pl.explicitFigureSave=1`.
- Rollback: disable flag and reload — no DB change.

Draft APIs are inert for production UX while the flag is off (EntryForm recovery panel is flag-gated).

---

## Browser-close recovery — honesty note

Automated tests cover:

- Simulated refresh (new `SaveCoordinator` + `getDraft` / `evaluatePeriodDraft`)
- IndexedDB failure / quota fallback to memory
- Multi-tab conditional delete
- Failed save retention

They do **not** claim a guarantee under abrupt OS-level browser kill, crash, or full disk beyond what IndexedDB provides. Memory-only fallback **does not** survive process exit. Production enablement should include manual QA of refresh + tab close on target browsers.

---

## Remaining risks

1. Cross-tab last-write-wins on **database** commits remains until Phase 3.
2. Memory fallback drafts are session-volatile if IndexedDB is unavailable.
3. Shared kiosk: drafts keyed by `userId` — ensure users sign out; do not rely on wiping drafts at logout.
4. Feature flag remains OFF until UAT of draft + explicit Save UX.
