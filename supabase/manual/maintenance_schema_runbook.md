# Maintenance schema: Production runbook

This runbook moves the Maintenance module into its own PostgreSQL schema, `maintenance`.

- **Target:** Production. There is no staging project yet.
- **Method:** migrations only. You review and run each file yourself in the Supabase SQL editor. Nothing here has been run against any database.
- **Verification:** queries are in `supabase/manual/maintenance_schema_verification.sql`. Section A runs before the migrations, section B after, and section C is a rolled-back RLS test.

## What changes and what does not

| Changes | Stays exactly as it is |
|---|---|
| New schema `maintenance`, usable by `authenticated` and `service_role` only (`anon` is revoked) | `billing.*`, including `billing.po_wo`, which remains the single source of truth for PO/WO |
| 22 new, empty tables, 1 view (`po_wo`), helper and RPC functions | All `mm_oc_*` objects, M&M PO Entry, Finance, Projects |
| RLS on every new table, using Maintenance module access (`public.current_user_can_access_module('maintenance')`) | `public.marketing_products`, `public.profiles` and the shared access functions |
| `maintenance.quotation_revisions` and `maintenance.site_visits` added to `supabase_realtime` | Any legacy `public.maintenance_*` table: never moved, altered or dropped |
| Storage bucket `maintenance-documents`: created as private only if missing, plus 4 policies scoped to that bucket | Bucket `quotation-signatures` (shared with Marketing) and every other bucket's policies |

## Migration files (run in this order)

| # | File | Creates |
|---|---|---|
| 1 | `supabase/migrations/20261207115000_maintenance_schema_foundation.sql` | The schema and grants, default privileges with no `anon` access, `maintenance.can_access()`, `is_manager()`, `current_user_display_name()` and `stamp_audit_columns()` |
| 2 | `supabase/migrations/20261207120000_maintenance_enquiry_register.sql` | The Enquiry Register: `enquiry_register` plus 6 `enquiry_register_*` tables, triggers, seed dropdowns and fields, and the RPCs `request_enquiry_register_deletion`, `decide_enquiry_register_deletion` and `enquiry_assignee_names` |
| 3 | `supabase/migrations/20261207130000_maintenance_po_wo_view.sql` | `maintenance.po_wo`, a live view of the M&M rows of `billing.po_wo` with `security_invoker`, `security_barrier` and cascaded check option. No data is copied. |
| 4 | `supabase/migrations/20261207140000_maintenance_core_tables.sql` | 15 core tables: `clients`, `enquiries`, `enquiry_documents`, `quotations`, `quotation_items`, `quotation_revisions`, `costing_sheets`, `follow_ups`, `contracts`, `notifications`, `mail_templates`, `gst_documents`, `expo_seminars`, `expo_visitors` and `site_visits` |
| 5 | `supabase/migrations/20261207150000_maintenance_realtime_and_storage.sql` | Realtime publication entries and the `maintenance-documents` storage policies |

Every file is idempotent: running it a second time changes nothing. Each one checks that the files before it have been applied, and stops with a clear message if not.

## Assumptions that cannot be verified from the repository

Each assumption has a query that checks it. Run these in section A before starting.

| # | Assumption | Why it is an assumption | Check (verification file) | If it does not hold |
|---|---|---|---|---|
| 1 | Legacy `public.maintenance_*` tables are absent or empty | No migration ever created them, so their live state is unknown. `src/lib/supabase.js` treated them as "not deployed". | A2 | **Migration 4 stops by itself** and changes nothing. The rows need a deliberate data migration; do not continue. |
| 2 | The earlier draft of the Enquiry Register (`public.maintenance_enq_*`) was never applied | Your notes say it was not applied | A3 must return `null` | Migration 2 stops and changes nothing. See "Earlier draft applied" below. |
| 3 | The shared functions, tables and columns exist, including `profiles.allowed_sub_modules jsonb` and the Employee Master columns | They are defined by earlier migrations, but production may differ | A4, A4b: all true / 4 rows | Stop. A missing dependency means an earlier migration is missing in production. |
| 4 | Nothing named like the new objects already exists in `maintenance` | `po_wo` may already exist from an earlier step; anything else would be unexpected | A5 | `create … if not exists` would keep an unexpected older table. Review before continuing. |
| 5 | Core table columns match what the pages read and write | Derived from about 170 queries in 19 files | Automated by `tests/maintenanceSchemaMigrations.test.js`, which checks every selected, filtered, ordered, inserted and updated column | — |

## Execution steps

1. **Back up first.** Use Dashboard → Database → Backups, or take a manual `pg_dump` of the schemas `public`, `billing` and `storage`.
2. **Pre-checks.** Run section A of the verification file and save the output, especially A2 and A8.
   - A2 must show no rows, or only rows with `row_count` 0.
   - A3 must be `null`.
   - A4 must be all true.
   - If any of these fails, **stop**.
3. **Apply migrations 1 to 5, in order**, each as one SQL-editor run.
   - The SQL editor wraps each run in a transaction, so a failing file leaves nothing behind.
   - A `NOTICE` from migration 4 listing empty legacy tables is expected and harmless.
4. **Expose the schema to the API.** In Dashboard → Settings → API → Exposed schemas, add `maintenance` next to the existing ones (`public, graphql_public, billing, finance, indus_one, projects, qa`) and save.
   - The repository's `supabase/config.toml` already lists `maintenance` for local development.
5. **Reload the API schema cache.** The migrations already run `notify pgrst, 'reload schema'`. If step 4 was done afterwards, run `notify pgrst, 'reload schema';` once more.
6. **Post-checks.** Run section B and compare with the "expect" comments.
   - B10 (rerun A8) must match the saved snapshot: `billing.po_wo`, `po_rate_category` and `marketing_products` are untouched.
7. **RLS test.** Run section C with two real user ids:
   - one with Maintenance access
   - one without
   - `anon`

   Everything is rolled back.
8. **Deploy the frontend** from this branch. See "Application changes" below.
9. **Smoke test the app** as a Maintenance user:
   - Client Master: add, edit, delete
   - Enquiry Master: add, with a file upload
   - Quotation Tracker: create from an enquiry, then a revision
   - Follow-up Planner: check history
   - Purchase Orders: upload a PO document
   - Expo & Seminar and Site Visits
   - GST, Mail Templates
   - Dashboard counts and realtime
   - Reports: export
   - Enquiry Register: add, edit, deletion request, approve
   - M&M PO Entry: only M&M POs are listed. Add and edit a PO, then confirm it shows in Billing.

The frontend can be deployed before or after the database: nothing breaks in either order.
- Without the migrations, `maintenance.*` requests fail with "schema not available" and the pages show the setup message, as they effectively do today.
- M&M PO Entry falls back to `billing.po_wo` until `maintenance.po_wo` is reachable.

## Rollback

Run the rollbacks in reverse order: 150000, 140000, 130000, 120000, 115000.

- **150000:** removes the realtime entries and the 4 storage policies. The bucket and its files are kept.
- **140000 / 120000:** each refuses to run while its tables hold rows ("Rollback stopped …"). To drop them anyway, which loses that data, first run `set maintenance.rollback_allow_data_loss = 'on';` in the same session.
- **130000:** drops only the `maintenance.po_wo` view. `billing.po_wo` is unaffected.
- **115000:** drops the helpers, then the schema without `cascade`. It fails safely if anything is still inside.
- **API settings:** remove `maintenance` from Exposed schemas.
- **Frontend:** redeploy the previous build.

No rollback touches `billing.*`, `mm_oc_*`, legacy `public.maintenance_*` tables, or other modules.

## Earlier draft applied (A3 is not null)

If `public.maintenance_enq_records` exists, an earlier draft of migration 2 created the Enquiry Register in `public`. This is the case in Production (confirmed 2026-12-07).

Migration 2 now adopts it automatically:
- Each `public.maintenance_enq_*` table is **moved** with `alter table … set schema maintenance` and renamed to `enquiry_register*`. Every row, the serial-number sequence, indexes, constraints and foreign keys are kept.
- The draft's policies, triggers and `public.maintenance_enq_*` functions are dropped. They hold no data, and migration 2 recreates them as `maintenance.*` objects.
- If a table exists in both places, the migration stops and changes nothing.

Check after migration 2 (row counts must match the pre-check):

```sql
-- before:  select count(*) from public.maintenance_enq_records;
select count(*) from maintenance.enquiry_register;
select to_regclass('public.maintenance_enq_records');   -- expect null (moved)
```

## Legacy empty tables (optional, later)

Empty legacy `public.maintenance_*` tables, if A2 shows any, are left untouched and are no longer read by the app. Dropping them is a separate decision that needs its own approval. It is not part of these migrations.

## Application changes (shipped separately from the SQL)

- `src/services/maintenanceApi.js`: `maintenanceTable()`, `maintenanceRpc()`, `isMaintenanceObjectMissing()` and `maintenanceErrorMsg()`. Every Maintenance query now goes through these helpers.
- Pages: 19 Maintenance pages and components, plus `src/lib/maintenanceReports.js`. About 166 queries moved from `public.maintenance_*` to `maintenance.*`.
  - Embed aliases such as `maintenance_clients:client_id(…)` are kept. They are only keys in the returned row.
- Enquiry Register data layer (`src/pages/maintenance/enquiryRegister/*Api.js`, `enquiryDraftStore.js`): uses the `maintenance.enquiry_register*` tables and RPCs.
- `MaintenanceDashboard.jsx`: realtime subscriptions now use schema `maintenance`.
- `FollowUpPlanner.jsx`: history no longer embeds `created_by(email)`, which the API cannot resolve through `auth.users`. E-mails are read from `profiles`. It also no longer sends `eq.null` for a missing enquiry or quotation id.
- `src/lib/supabase.js`:
  - The "missing table" cache is keyed by `schema.table`. This was the cause of the empty M&M PO/WO list.
  - The dead pre-seeded `public.maintenance_*` entries are removed.
  - Audit labels are schema-aware.
- `src/lib/activityDescriptors.js`: objects in the `maintenance` schema are attributed to Maintenance, not to the Projects `quotation` prefix.
- M&M PO Entry (`MaintenanceMmPoEntry.jsx` → `BillingProvider poSource="maintenance"`): reads and writes PO headers through `maintenance.po_wo`. Invoices, approvals and every other module keep `billing.po_wo`.
