# P&L Phase 5 — Figures Redesign

**Date:** 2026-11-27  
**Status:** **Local complete** (explicit-save + atomic paths flag-gated OFF)  
**APIs:** `savePeriodRecord` / `loadLedgerStore` preserved

---

## Shipped

| Item | Detail |
|------|--------|
| Page | `pages/FiguresEntryPage.jsx` |
| Layout | Sticky site/period/save header; dense revenue & expense tables; live totals |
| Keyboard | Enter / Shift+Enter between amount fields (`entryGridNav.js`) |
| Explicit save | Working copy + drafts + conflict panel (flag OFF by default) |
| Atomic path | Server revision preferred when atomic flag ON |
| Hooks | Spread-clear effect moved above early returns |

---

## Defaults

Both feature flags remain **OFF** → legacy autosave leave-flush preserved for rollback.

---

## Pending

Staging validation of atomic OCC + idempotency; UAT of spreadsheet UX.
