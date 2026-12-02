# Finance → P&L — Browser UAT Checklist (RC)

**RC:** `PNL-RC-2026-11-27`  
**Environment:** Approved staging (or staging-pointed preview) only  
**Flags during baseline UAT:** both **OFF** unless a separate scenario says otherwise  
**Devices:** Desktop (≥1280px) and Tablet (768–1024px landscape/portrait)

Mark each item Pass / Fail / N/A. Record browser + OS.

---

## A. Access & routing

| # | Check | Desktop | Tablet |
|---|--------|---------|--------|
| A1 | Open `/app/accounts-finance/reports/site-ledger` | | |
| A2 | Nav: Overview, All Sites, Site Setup, Enter Figures, Reports | | |
| A3 | Deep link with `slView` / `slSite` / `slMonth` restores state | | |
| A4 | Settings link from Site Ledger still works | | |
| A5 | Fire-scoped user sees only Fire (and allowed) sites | | |
| A6 | Safety-scoped user sees only Safety sites | | |
| A7 | Unrestricted finance user sees all P&L sites | | |

---

## B. Portfolio Overview

| # | Check | Desktop | Tablet |
|---|--------|---------|--------|
| B1 | KPIs render (revenue, expense, profit, margin, risks) | | |
| B2 | Month/year range filters update figures | | |
| B3 | Site search / status / contract filters work | | |
| B4 | Charts readable; no layout overflow | | |
| B5 | Click through to site / enter figures | | |

---

## C. Sites & Workspace

| # | Check | Desktop | Tablet |
|---|--------|---------|--------|
| C1 | Sites table search, filter, pagination | | |
| C2 | View site → Workspace tabs (Dashboard/Setup/Figures/Budget/History) | | |
| C3 | Budget view read-only path works | | |
| C4 | Activate / deactivate / delete still gated by confirm | | |

---

## D. Figures (flags OFF = legacy path)

| # | Check | Desktop | Tablet |
|---|--------|---------|--------|
| D1 | Select site + period; amounts editable | | |
| D2 | Sticky totals: revenue, expense, profit, margin | | |
| D3 | Enter key moves between amount fields | | |
| D4 | Save figures; reload page; values persist | | |
| D5 | Reimbursements save path works | | |
| D6 | Spreads still amortize into recognised expense | | |
| D7 | Report for same site/period matches entry totals | | |

---

## E. Site Setup

| # | Check | Desktop | Tablet |
|---|--------|---------|--------|
| E1 | Default read-only; Edit structure unlocks edits | | |
| E2 | Add / move / remove component; Save shows change summary | | |
| E3 | Remove with history → dependency warning; figures remain after save | | |
| E4 | Discard reloads baseline | | |
| E5 | Leave Setup with dirty → confirm | | |

---

## F. Reports & export

| # | Check | Desktop | Tablet |
|---|--------|---------|--------|
| F1 | Each preset report runs without error | | |
| F2 | Excel export downloads | | |
| F3 | PDF export downloads | | |
| F4 | Sampled numbers match Overview / Site P&L | | |

---

## G. Regression smoke (permissions)

| # | Check | Result |
|---|--------|--------|
| G1 | User without site access cannot edit that site’s figures | |
| G2 | No schema/API jargon in user-visible errors | |

---

## Sign-off

| Role | Name | Date | Pass? |
|------|------|------|-------|
| Finance UAT | | | |
| Tech lead | | | |

**Acceptance:** all critical A–F items Pass on desktop **and** tablet; G Pass; no production impact; flags still OFF unless separately authorized scenarios documented.
