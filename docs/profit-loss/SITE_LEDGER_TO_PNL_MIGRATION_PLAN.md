# Site Ledger → new P&L: data migration plan and dry-run result

Date: 13 Dec 2026. Source data was read from production with SELECT queries only, as aggregate counts and totals. Nothing has been written; Site Ledger has not been changed. The new P&L holds no business data (0 sites).

## 1. Source → target mapping

| Site Ledger (`finance.*`) | Rows | New P&L (`finance.pnl_*`) | Rule |
|---|---|---|---|
| `sites` | 30 | `pnl_sites` | `code`, `name` kept. `site_type` from `remarks` `@@siteMeta.siteType` (fire 26, shutdown 4). `service_type` is empty on all rows; not used |
| `sites` contract fields | 30 | `pnl_contracts` (1 per site) | start/end from `contract_start_period` / `contract_end_period`; for 6 sites with none, from `siteMeta.estContractStart/End` (**D2**). `contract_no` = `work_order_no` (23) else `siteMeta.ocNumber` else site code. Status active |
| `expense_parent_heads` | 6 | `pnl_component_library` (parent) | matched by name to the 6 seeded parents, else added |
| `expense_child_heads` | 123 | `pnl_component_library` (child) | matched by name to the 37 seeded children, else added. 15 labels repeat (13 under the same parent) → **D3** |
| `site_expense_structure` | 539 | `pnl_contract_components` | parent → child, `sort_order` kept. 3 rows put a child under a different parent from its default: the site's own parent is kept |
| expense lines on heads missing from the site's structure | 13 lines, ₹3,62,632 | `pnl_contract_components` | the component is added to that contract so no amount is lost |
| `budget_versions` (all `active`, 1 per site) | 17 | `pnl_budget_versions` v1, published | `effective_from` (all `YYYY-MM`) kept |
| `budget_revenue_lines` / `budget_expense_lines` | 18 / 156 | `pnl_budget_revenue_lines` / `pnl_budget_expense_lines` | monthly amounts. 2 negative lines (total −₹3) → **D4** |
| `cost_allocations` | 13 (fixed 11, remaining 2) | `pnl_amortization_schedules` | total, start, months, mode kept; installments add up exactly to the total. 9 start outside the contract dates → **D5** |
| `period_entries` (all `submitted`) | 148 (2026-04 → 2026-11) | `pnl_monthly_figures` | one per site-month (no duplicates). Status open (**D6**). 4 fall outside the contract dates → **D5** |
| `revenue_entry_lines` `saleRevenue` | 143 | `pnl_revenue_lines` sale | |
| `revenue_entry_lines` `esicBill` ("Reimbursement") | 22 | `pnl_revenue_lines` reimbursement | type ESIC or Other → **D7** |
| `revenue_entry_lines` `creditNote` (sign −1) | 27 | `pnl_revenue_lines` credit_note | stored positive; the type subtracts it |
| `expense_entry_lines` | 2,649 | `pnl_expense_lines` | 1,991 lines are 0 and are not kept (the new rule; totals unchanged). 5 negative lines (−₹1,77,739) → **D4** |
| `settings.margin_targets` | 1 | `pnl_settings` | margin target and warning % |
| `user_site_access`, history tables, snapshots, request logs, bank formats | — | not migrated | access is given in the new P&L separately; Site Ledger keeps its own history |

Source totals (corrected; the first preview added up revenue wrongly): sale revenue ₹21,14,13,351.00 · reimbursements ₹25,43,254.00 · credit notes ₹12,84,589.20 · expenses ₹9,56,08,316.00 (including −₹1,77,739 of negative lines) · spreads ₹8,81,446.00. All amounts have at most 2 decimals, which fits `numeric(18,2)`.

## 2. Decisions needed

- **D1 — How it runs (recommended: A).**
  - **A:** One SQL script that calls the existing `pnl_*` functions as one named Super Admin, so every rule, version check and audit entry applies. Request ids are derived from the Site Ledger row ids, so a re-run replays instead of duplicating, and `pnl_request_log` records which source row became which new row.
  - **B:** Direct inserts. Faster, but they skip the functions' checks. Not recommended.
- **D2 — Contract dates for 6 sites (37 months of figures):** use the site's estimated dates (`estContractStart/End`), or leave these sites out until someone enters dates?
- **D3 — Repeated child-head labels:** merge heads with the same name under the same parent into one component (their figures are added together), or keep them apart as "Label (2)"?
- **D4 — Negative amounts** (5 expense lines, 2 budget lines): the new P&L only stores amounts ≥ 0. Options:
  - store them as positive amounts on a credit/adjustment line — **changes how totals add up; needs your rule**;
  - or leave them out and list them in the report. Expense totals would then differ by ₹1,77,739.
- **D5 — Months and spreads outside the contract** (4 months, 9 spreads): widen the contract to cover them (recommended; no figures change), or leave them out?
- **D7 — `esicBill` revenue:** treat as an ESIC reimbursement, or as Other with the label "Reimbursement"?
- **D6 — Month status:** open (recommended; months can be closed afterwards in the new P&L) or closed.

## 3. Safety

- Site Ledger is only read (SELECT), never written or altered.
- No schema change, permission change or new access is needed.
- The script refuses to run if the new P&L already holds sites other than its own earlier run.
- The whole run is one transaction: any failed check rolls everything back.
- **Dry run first, off production:** Site Ledger's rows are exported with SELECT, then loaded into PGlite alongside the real migrations. The script runs there, and source totals are reconciled against target totals (per site, per financial year, per month). Production is touched only after you approve that reconciliation.
- Undo after a production run is possible because the new P&L is empty today: remove every `pnl_*` row the run created, found by its request ids. That is a delete in production, so it needs separate approval.
- Writes in the new P&L stay switched off throughout.

## 4. Expected counts (before your decisions)

sites 30 · contracts 30 · library parents 6 · children ≤ 123 (fewer after D3 and name matching) · contract components 539 + up to 13 · budget versions 17 (lines 18 / ≤ 156) · spreads 13 · months 148 (144 if D5 = leave out) · revenue lines 192 · expense lines 658 (2,649 − 1,991 zero lines; 653 if D4 = leave out).

## 5. Dry run (13 Dec 2026) — approved choices: recommended

> Superseded in part by §7: the review found that no estimated dates exist (D2), and that the reimbursement breakdown is stored in the month notes (D7). The production runner is on hold until §7 is approved.

Decisions applied: D1 through the P&L functions · D2 estimated dates (6 sites) · D3 repeated names kept apart ("Name (2)") · D4 negative amounts left out and listed · D5 contracts widened (6 sites) · D6 months open · D7 `esicBill` → ESIC reimbursement.

How it ran: `scripts/pnl-migration/export.sql` (SELECT only) exported Site Ledger from production. `tests/pnlSiteLedgerMigration.test.js` loaded the nine P&L migrations into PGlite and ran `scripts/pnl-migration/siteLedgerToPnl.mjs` as a Super Admin. It then ran it **a second time** and reconciled every site-month. Production was not written.

| | Source (Site Ledger) | Target (new P&L) | Difference |
|---|---|---|---|
| Sites / contracts | 30 | 30 / 30 | — |
| Months | 148 | 148 | — |
| Sale revenue | ₹21,14,13,351.00 | ₹21,14,13,351.00 | 0 |
| Reimbursements | ₹25,43,254.00 | ₹25,43,254.00 | 0 |
| Credit notes | ₹12,84,589.20 | ₹12,84,589.20 | 0 |
| Expenses | ₹9,56,08,316.00 | ₹9,57,86,055.00 | +₹1,77,739 = the 5 negative lines left out (D4) |
| Spreads | ₹8,81,446.00 (13) | ₹8,81,446.00 (13 schedules, 150 installments) | 0 |
| Revenue lines / expense lines | 192 / 2,649 | 192 / 653 | 1,991 zero lines not kept; 5 negative lines left out |
| Budgets | 17 (18 revenue, 156 expense lines) | 17 published + 13 empty drafts (sites with no budget) · 18 / 154 lines | 2 negative budget lines (−₹3) left out |
| Library / contract components | 6 parents, 123 children (93 used) | 109 library entries · 728 contract components (parents + children) | 30 unused child heads not migrated |
| Per site-month check (sale, credit, reimbursement, expense) | | | **0 unexplained differences** |
| Re-run | | identical row counts and ids | no duplicates |

Listed, not silently changed: 2 site codes over 40 characters and 3 contract numbers over 60 characters were shortened, with the full value kept in the site remarks / contract notes. 6 sites took their contract dates from the estimated dates and 6 contracts were widened to cover saved months or spreads. Margin targets would become 12 % / 6 %, as in Site Ledger.

**Before the expense figures are relied on:** the 5 negative expense lines (−₹1,77,739) are refunds or adjustments that the new P&L cannot store. Until you decide how to enter them (for example as a credit note), the new P&L shows those months' expenses ₹1,77,739 higher in total than Site Ledger does.

## 6. Production run — not done; needs your approval

Not built yet: a small runner that calls the same `migrate()` through supabase-js, signed in as the P&L administrator who will own the records (you sign in; no credentials are handled by Claude). Then:
1. Re-export with `scripts/pnl-migration/export.sql`, so the run uses current Site Ledger data, and repeat the dry run.
2. Run the runner against production. It writes only through the P&L functions. If it stops partway, re-running resumes, because finished steps replay by request id.
3. Reconcile in production with the same per site-month comparison (SELECT only).
4. Undo, only if needed and approved: delete the `pnl_*` rows created by this run, identified through `pnl_request_log` by the run's request ids. The new P&L was empty before the run.

Writes in the new P&L UI stay off throughout (`VITE_PNL_WRITES_ENABLED` unset).

## 7. Exception review and proposed resolutions (read-only, 13 Dec 2026)

Evidence: SELECT queries on production; details in the scratchpad file `exceptions.json` (not in the repo, because it holds the source notes). No code, schema or data was changed.

### E1 — 5 negative expense lines (−₹1,77,739)

| Site | Month | Head (parent: Salary Cost) | Amount |
|---|---|---|---|
| nmdc-steel-ltd | 2026-04 / 05 / 06 | HRA & TPT deducted (mess per duty) | −32,670 / −43,140 / −39,710 |
| yara-fertilizers-india-pvt-ltd-shutdown | 2026-04 | Deduction from sal mess | −56,280 |
| nayara-energy-ltd-shutdown | 2026-05 | Overtime Payment | −5,939 |

**What they are:** four are recoveries from employees' salaries (mess, HRA and transport deducted), and one reverses overtime. Each **reduces the salary cost** of that site-month. None is a revenue item, so a credit note (which reduces revenue) would be wrong: profit would stay the same, but revenue, expenses and margin % would all be misstated. Netting them into another head or month would change that head's history.

**Proposed resolution (needs a separate, additive migration — approval required):** let an expense line carry a **negative amount only when it has a remark**, marking a recovery or reversal. Two checks change:
- the `amount >= 0` check on `pnl_expense_lines`;
- the money check in `pnl_save_monthly_figures`.

The rest of the schema and every other line stay as they are, and Site Ledger is unaffected. The 5 lines are then migrated exactly, with the remark "Recovery / reversal (Site Ledger)".
**Impact:** expenses reconcile to the paisa (₹9,56,08,316.00), and so do profit and margin per site-month.
**If not approved:** the 5 lines cannot be migrated faithfully. The migration must not go ahead for these 3 sites (8 site-months), or the sites go ahead with expenses overstated by ₹1,77,739, which is not recommended.

### E2 — 2 negative budget lines (−₹1 and −₹2 per month)

| Site | Head | Monthly estimate |
|---|---|---|
| yara-fertilizers-india-pvt-ltd-shutdown | Staff welfare / Incentive | −1 |
| nmdc-steel-ltd | HRA & TPT deducted (mess per duty) | −2 |

These sit on the same kind of recovery heads as E1. The amounts look like placeholder entries, but that cannot be proven from the data.
**Proposed resolution:** apply the same rule as E1 to `pnl_budget_expense_lines` (negative only with a remark), so both migrate exactly. Separately, ask Finance whether they are entry errors; if so, they can be corrected in the new P&L after migration and the change is audited.
**Impact:** budget totals reconcile exactly (−₹3 per month).

### E3 — 30 unused expense heads

None of them is used by any site structure, month, budget or spread: no history attaches to them, and no zero lines refer to them either. 21 are custom heads, 9 standard, and all are active. Examples: National / Public Holiday Payment, Canteen recovery from salary, Insurance / Mediclaim, Gratuity.
**Proposed resolution:** migrate all 30 to the component library under their parent, so the catalogue is complete and they can be chosen later. Repeated names get "(2)", the same as for used heads.
**Impact:** library 109 → 139 entries; no totals change.

### E4 — Contract dates (correction to D2)

**Correction:** `estContractStart` / `estContractEnd` are **empty for every site**. The dry run did not use estimated dates. For sites with no end date it used the last saved month (§5 wrongly said "estimated dates"). 15 sites need a decision:

| Case | Sites | Proposed new dates | Effect |
|---|---|---|---|
| No end date in Site Ledger | arcelor-mittal-…-hazira-f-a, gfcl-ev-products-limited-manpower, grasim-industries-limited, gujarat-fluorochemicals-ltd-dahej, hindalco-industries-limited-belgavi-f, nuclear-fuel-complex | end = last saved month (2026-08 … 2026-10) | no pending months after the last save; Finance should give the real end date, which can be set afterwards with `pnl_update_contract` (audited) |
| Saved months after the contract end | deepak-phenolics-ltd, hindalco-industries-ltd-birla-copper, navin-fluorine-advanced-sciences-limited | end 2026-08 → 2026-09 | the 2026-09 figures stay inside the contract |
| Saved months before the contract start | chennai-port-trust | start 2026-07 → 2026-04 | the 2026-04…06 figures stay inside the contract |
| Spreads that start before the contract | bpcl-bina (5 spreads from 2025-05), tata-chemicals-ltd (4 spreads from 2025-06) | start 2026-04 → 2025-05 / 2025-06 | spreads stay exact. But 11 / 10 months before 2026-04 become contract months with no saved figures: they show as **pending**, and FY 2025-26 shows spread costs with no revenue for these 2 sites |

The other 15 sites keep their Site Ledger dates unchanged.
**Validation, re-run with the final script:** every saved month and spread lies inside its contract; no two contracts of a site overlap; the per-month totals of the 2 sites with pre-contract spreads match Site Ledger for every saved month (the dry run already shows this: 0 differences).
**Decision needed:**
- accept the widened starts for bpcl-bina and tata-chemicals-ltd (recommended, to keep the spreads exact), or have Finance supply the true contract starts;
- confirm the 6 end dates or supply them.

### E5 — Margin thresholds 12 % / 6 %

| | Site Ledger (`marginStatus`) | New P&L (`marginStatus`) |
|---|---|---|
| Settings | `margin_targets`: target 12, warn 6 | `target_margin_pct`, `warning_margin_pct` (default 8) |
| Rule | loss → Loss; margin < warn → Thin; margin < target → Watch; else On target | margin ≥ target → On target; ≥ warning → Warning; else Below warning |

The thresholds mean the same in both: the warning boundary sits on the same side of the line, and the target likewise. The mapping is target 12 → `target_margin_pct` 12 and warn 6 → `warning_margin_pct` 6, which passes the new check (`target > warning ≥ 0`). **Confirmed.** Impact: sites with a margin of 6–8 % show "Warning" rather than "Below warning", as they already do in Site Ledger ("Watch").

### E6 — Traceability and identifiers

Proposed (the script changes after approval):
- **Sites:** remarks = "Site Ledger site id <uuid>", plus "full code <code>" when shortened (2 sites). The P&L site code is the first 40 characters; the first-40 values are confirmed unique.
- **Contracts:** notes = source site id + the full work order / OC number when shortened (3 contracts), + why the dates were set (E4).
- **Months:** notes = "Site Ledger period id <uuid>", plus any credit-note remark (2 months), plus "Last updated in Site Ledger by <name> at <time>" from the source audit JSON. That JSON is currently in the notes of 135 months, and the dry run copied it raw; it is now parsed instead.
- **Library components, budget lines, spreads:** these have no notes field. Every target row is created with a request id derived from its source row (`rid(<table>:<source id>)`), so `pnl_request_log` links each one back to its source. The runner will also write a mapping file (source table, source id → target id) to `docs/profit-loss/` as the migration record.

### E7 — Reimbursement breakdown (correction to D7, found in this review)

Site Ledger stores the breakdown of the single "Reimbursement" (`esicBill`) revenue line in the month notes as JSON `{"reimbursements":[{type,label,amount}]}`. It has 31 items: other 13, M.W. hike 7, ESIC 6, bonus 2, NH/PH 2, gratuity 1. In 21 of the 22 months, the breakdown adds up exactly to the line.
**Proposed resolution (replaces D7):**
- migrate each breakdown item as its own reimbursement line with its own type and label, instead of one "ESIC" line;
- the 1 line with no breakdown (2026-08, ₹20,789) becomes type Other, labelled "Reimbursement (no breakdown in Site Ledger)";
- 2 breakdown items have type Other with no label: labelled "Other (no label in Site Ledger)";
- 2 breakdowns in 2026-10 add up to ₹0 and have no revenue line, so nothing is migrated for them (listed).

**Impact:** the reimbursement total is unchanged (₹25,43,254.00), and the per-type amounts now match what users entered.

### Final plan for approval

| Item | Resolution | Needs |
|---|---|---|
| E1, E2 | Signed amounts with a remark, for expense and budget-expense lines | **A new additive migration, with your approval** (schema change; separate from the data migration) |
| E3 | Migrate all 30 unused heads to the library | approval |
| E4 | Dates as in the table; widened starts for bpcl-bina and tata-chemicals-ltd | approval; Finance input optional |
| E5 | 12 % / 6 % | confirmed |
| E6 | Source ids and full values in remarks/notes; request-log links; mapping file | approval |
| E7 | Reimbursement breakdown from notes | approval |
| D3, D6 | Repeated names kept apart; months open | unchanged |

Expected counts after these resolutions: sites 30 · contracts 30 · library 139 · months 148 · reimbursement lines = number of breakdown items + 1 (instead of 22) · expense lines 658 (653 + 5 negative) · budget expense lines 156 · spreads 13.
Expected totals: every source total matches **exactly**, including expenses ₹9,56,08,316.00.

Order after approval:
1. Write and test the E1/E2 migration (PGlite, with rollback). You apply it.
2. Update the script (E3, E4, E6, E7).
3. Re-export and repeat the dry run; this time it must reconcile with 0 differences and 0 exclusions.
4. Only then build the production runner.

## 8. Approved plan implemented and dry run repeated (13 Dec 2026)

Approved by you: "Approve plan". Production was only read, and the production runner has **not** been built.

**New migration — for you to apply:** `supabase/migrations/20261214190000_finance_pnl_signed_recoveries.sql`, with rollback `supabase/rollbacks/20261214190000_finance_pnl_signed_recoveries_down.sql`.
- An expense line or budget expense line may be negative **only when it has a remark**. The table checks enforce this as well as the two save functions.
- Every other rule, table, policy and grant is unchanged, and the function bodies are otherwise identical to `20261214140000`.
- The rollback restores the original checks and functions exactly, and refuses to run while negative lines exist.
- Tests (`financePnlMigrations`, 8/8): a negative amount without a remark is refused, with a remark it is accepted and lowers the month's expenses, the table itself refuses a negative amount without a remark, rollback is exact, and re-applying is clean.

**Script changes** (`scripts/pnl-migration/siteLedgerToPnl.mjs`):
- E1/E2: recoveries are kept, with the remark "Recovery / reversal (Site Ledger)".
- E3: all 123 expense heads are migrated.
- E4: the reason for each date change is written into the contract notes.
- E6: source ids and full values go into site remarks and contract and month notes; a source → target mapping is returned.
- E7: the reimbursement breakdown is migrated line by line.
- A regression I introduced in this pass, the `esicBill` budget estimate being left out, was caught and fixed. Budget totals are now part of the reconciliation, so it cannot recur.

**Dry run on a fresh read-only export** (PGlite, all 10 P&L migrations, run twice):

| | Source | Target | Difference |
|---|---|---|---|
| Sites / contracts / months | 30 / – / 148 | 30 / 30 / 148 | 0 |
| Sale revenue | ₹21,14,13,351.00 | ₹21,14,13,351.00 | 0 |
| Reimbursements | ₹25,43,254.00 | ₹25,43,254.00 (26 lines, by type) | 0 |
| Credit notes | ₹12,84,589.20 | ₹12,84,589.20 | 0 |
| Expenses | ₹9,56,08,316.00 | ₹9,56,08,316.00 (658 lines, 5 recoveries) | **0** |
| Spreads | ₹8,81,446.00 | ₹8,81,446.00 (13 schedules) | 0 |
| Budget revenue / expense (monthly) | ₹3,13,94,222.57 / ₹2,90,18,028.68 | same (18 / 156 lines) | 0 |
| Per site-month (sale, credit, reimbursement, expense) | | | **0 unexplained differences** |
| Re-run | | identical counts, ids and mapping | no duplicates |
| Mapping | every site, month, head, spread and budget has exactly one target | | |

The library ends at **130 entries**, not 139 as estimated: some Site Ledger heads match seeded library components by name and reuse them. All 123 heads are mapped.

Listed (nothing lost):
- 2 empty reimbursement breakdowns (₹0, no revenue line);
- 2 site codes and 3 contract numbers shortened, with the full values kept;
- 6 sites whose end date is their last saved month;
- 6 contracts widened, each with its reason in the notes;
- 1,991 zero expense lines not kept (₹0).

Month notes now hold the Site Ledger period id, the user's text, the credit-note remark, and "Last updated in Site Ledger by <name> at <time>". The raw JSON is no longer copied.

**Remaining before the production run:**
1. You apply `20261214190000` to production, and I verify it read-only (function bodies and checks).
2. Finance input (optional): the real end dates for the 6 sites, and true contract starts for bpcl-bina and tata-chemicals-ltd. Otherwise the plan's dates apply.
3. Your approval to build the production runner. You run it signed in; it re-exports, repeats this dry run, writes through the P&L functions, reconciles in production and saves the mapping to `docs/profit-loss/`.

UI note: writes stay off. How the read-only screens display a negative recovery line has **not been checked** (production has no such rows yet). The entry forms cannot enter a negative amount; both need checking before writes are enabled.

## 9. `20261214190000` applied by you — production verification and UI review (13 Dec 2026, read-only)

| Check | Result |
|---|---|
| Constraints | `pnl_expense_lines_amount_signed_check` and `pnl_budget_expense_lines_monthly_amount_signed_check` = `amount >= 0 OR remark not blank`; the old `>= 0` checks are gone; the remarks length checks are unchanged |
| Functions | `pnl_save_monthly_figures` and `pnl_save_budget_draft` bodies are **identical** to the migration (md5, CRLF ignored); still security definer, `search_path=public, pg_temp`, executable by `authenticated` only (not `anon`) |
| Only with a remark | the database enforces it in the table checks and in both functions. Behaviour is proven on PGlite with the identical bodies (`financePnlMigrations`: refused without a remark, accepted with one, the table refuses a direct update). It was not exercised in production: no writes |
| New P&L data | unchanged: 0 sites, contracts, months, budgets, request-log rows; library 43, audit log 43; 0 negative lines |
| Site Ledger | catalog (tables, views, functions, triggers, policies, grants, default ACL, md5) identical to the snapshot taken before any P&L migration. Data equals the dry-run export: 30 sites, 148 months, 2,649 expense lines totalling ₹9,56,08,316, revenue lines totalling ₹21,52,41,194.20, 17 budgets, 13 spreads |

**UI review — 2 defects found and fixed (P&L module only):**
1. **Recovery lines could not be saved from the forms (blocker for writes after migration).** The month and budget forms validate every expense line and refused any amount starting with "-". So a migrated month or budget containing a recovery could not be saved at all, even when the user changed something else. Fix: `validation.js` `expenseAmountError` allows a negative amount **only on expense / estimate lines and only with a remark**, mirroring the database. Revenue, credit notes, reimbursements and every other amount still must be 0 or more; the 2-decimal and size checks are unchanged.
2. **Single expense and estimate lines hid the minus sign.** `inr()` shows the absolute value, so −₹43,140 displayed as ₹43,140. Fix: those cells now use the existing `inrSigned()`: per-component actuals and totals in Reports, budget and actual per component in Budget vs Actual, estimates in Contracts & Budgets, and estimates in Monthly Figures. Positive amounts look exactly as before.

Totals, profit, margin, variance and reports already sum signed amounts and show signs (`inrSigned`). A recovery lowers expenses and raises profit, as in Site Ledger.

Tests: 2 new regression tests (`financePnlAudit`). The affected P&L suites pass 68/68 and the production build passes. Lint is clean.

**Entry workflow (point 4):** no separate recovery workflow is needed. Typing a negative amount with a remark on the expense line is the controlled workflow, and both the form and the database refuse it without a remark. Optional later improvement: a hint under the remark field when the amount is negative.

**Remaining before the production migration run:**
- Your approval to build the production runner.
- Optional Finance input on the 6 end dates and 2 contract starts (§7 E4).
- Not verifiable without writes: how a migrated recovery line looks on screen with real data. Check that after the migration, in read-only mode.

Writes stay off.

## 10. Production runner — built, not run (13 Dec 2026)

Files (`scripts/pnl-migration/`):
- `export.mjs`: read-only export. Runs `export.sql` through the linked CLI and writes the output unchanged.
- `siteLedgerToPnl.mjs`: the migration.
- `reconcile.mjs`: the source-vs-target comparison, shared by the dry run and the runner.
- `run.mjs`: the runner.

**Safety built into `run.mjs`:**
- Default is **check only**; writing needs `--execute` and the typed phrase `MIGRATE 30 SITES`.
- You sign in in your own terminal. The password is not shown or stored, and the session is signed out at the end.
- It refuses to run unless:
  - the dry-run report is for **this exact export file** (sha256) and has no problems;
  - you are a P&L administrator (`pnl_is_administrator`);
  - live Site Ledger counts and totals still equal the export;
  - the new P&L holds no sites other than this migration's.
- It can call only the 9 migration RPCs (an allow-list) and reads Site Ledger only.
- A lost response is retried with the same request id, so the server replays it rather than repeating it. If the run stops, running the same command again **with the same account** resumes without duplicates (the request log is per user).
- Afterwards it reconciles production against the export and writes `reconciliation.json` and `mapping.json` (source id → target id) to `docs/profit-loss/migration-run-<time>/`. It exits with an error if anything differs.

**Tests:** `tests/pnlMigrationRunner.test.js` (5) runs the runner against PGlite through a stand-in Supabase client: same RPCs, named parameters and permission checks. It covers:
- check mode writes nothing;
- a wrong confirmation writes nothing;
- a non-administrator, a dry run of another export, a dry run with problems and a changed Site Ledger are each refused;
- an executed run reconciles, and a re-run gives identical mapping and counts;
- a network failure is retried with the same request id;
- an RPC outside the allow-list is refused;
- the freshness check detects a changed amount.

`tests/pnlSiteLedgerMigration.test.js` (2) passes on the sample and on a fresh production export (raw CLI format), with 0 problems. Lint is clean.

**Not verified:** the runner has **not** been run against production, not even in check mode, because that needs your sign-in. The stand-in client does not exercise real PostgREST behaviour (JWT, RLS, the 1,000-row page limit), so the check mode in step 3 below is the first real test of those.

### Steps for you (PowerShell, repository folder)

Keep the export outside the repository: it contains people's names from the Site Ledger notes.

1. Export (read-only):
   `node scripts/pnl-migration/export.mjs "$env:TEMP\pnl-migration-export.json"`
2. Dry run on that exact file. It must pass and writes the report the runner requires:
   `$env:PNL_SL_EXPORT="$env:TEMP\pnl-migration-export.json"; $env:PNL_SL_RECON="$env:TEMP\pnl-migration-dryrun.json"; npx vitest run tests/pnlSiteLedgerMigration.test.js`
3. Check only (signs in; writes nothing):
   `node scripts/pnl-migration/run.mjs --export "$env:TEMP\pnl-migration-export.json" --dry-run "$env:TEMP\pnl-migration-dryrun.json"`
4. Migrate (asks for the confirmation phrase):
   `node scripts/pnl-migration/run.mjs --export "$env:TEMP\pnl-migration-export.json" --dry-run "$env:TEMP\pnl-migration-dryrun.json" --execute`
5. Send me the `docs/profit-loss/migration-run-<time>/` folder name, and I will verify production read-only. Then check in the P&L (still read-only) that the migrated sites, the recoveries and the reimbursement breakdown display correctly.

If Site Ledger changes between steps 1 and 4, step 3 or 4 stops; repeat from step 1. Writes in the P&L UI stay off throughout.
