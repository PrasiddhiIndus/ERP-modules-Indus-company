# P&L Phase 4 — Site Setup Redesign

**Date:** 2026-11-27  
**Status:** **Local complete** (staging not validated)  
**Flags:** Atomic concurrency **OFF** by default  
**API:** `saveSiteSetupChanges` retained

---

## Shipped

| Item | Detail |
|------|--------|
| Read-only → edit | Default view; **Edit structure** unlocks mutations |
| Change summary | `describeSetupChanges` + removals on save confirm |
| Dependency UX | `setupDependencies.js` + `SetupDependencyPanel` before remove |
| Historical figures | Never deleted on structure remove; UI states they remain |
| Conflict panel | Keep draft vs reload baseline (`SetupConflictPanel`) |
| SaveCoordinator | Setup commits clear drafts only after confirmed save |
| Page module | `pages/SiteSetupPage.jsx` (+ ContractBudgetEditor, SpreadEditor) |

---

## Pending (external / optional)

- Staging QA of OCC structure path (`apply_site_structure_diff`)
- Formal “archive component” catalogue workflow beyond structure unassign
- Cross-tab setup draft resume banner parity with figures

---

## Compatibility

Diff-based saves only for existing sites; `replace_site_structure` retained for new-site path. Flags OFF → legacy DML.
