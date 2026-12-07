/**
 * Maintenance module — Supabase `maintenance` schema.
 *
 * Every Maintenance table, view and RPC lives in the `maintenance` schema; reach them through
 * these helpers instead of supabase.from(...) on `public`. Shared ERP data (profiles, billing,
 * marketing_products, …) stays in its own schema and is never copied here.
 *
 * Setup per Supabase project: Dashboard → Settings → API → Exposed schemas → add `maintenance`.
 *
 * Objects (migrations, in order — runbook: supabase/manual/maintenance_schema_runbook.md):
 *   20261207115000  schema, grants, can_access() / is_manager() / stamp_audit_columns()
 *   20261207120000  Enquiry Master (enquiry_register_* tables + deletion / assignee RPCs)
 *   20261207130000  po_wo — live view over billing.po_wo (M&M rows only); used by M&M PO Entry
 *   20261207140000  clients, enquiries, enquiry_documents, quotations, quotation_items,
 *                   quotation_revisions, costing_sheets, follow_ups, contracts, notifications,
 *                   mail_templates, gst_documents, expo_seminars, expo_visitors, site_visits
 *   20261207150000  realtime (quotation_revisions, site_visits) + maintenance-documents storage policies
 *   20261207160000  Enquiry Master rename (access keys) + Assigned Person employee_code remap
 *   20261207170000  Assigned Person RPC includes M&M + Maintenance* (fixes near-empty list)
 *
 * Embedded selects keep their historical aliases, e.g. `maintenance_clients:client_id (…)`: the alias
 * is only the key in the returned row; the relation is resolved through the client_id foreign key.
 */

import { supabase } from '../lib/supabase';

export const MAINTENANCE_SCHEMA = 'maintenance';

export function maintenanceTable(name) {
  return supabase.schema(MAINTENANCE_SCHEMA).from(name);
}

export function maintenanceRpc(name, args) {
  return supabase.schema(MAINTENANCE_SCHEMA).rpc(name, args);
}

/**
 * True when a Maintenance object cannot be reached because the schema is not exposed to the API
 * or the migration that creates the object has not been applied (nothing was read or written).
 */
export function isMaintenanceObjectMissing(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || error || '');
  if (code === 'PGRST106' || code === 'PGRST205' || code === '42P01' || code === '3F000') return true;
  return (
    /schema must be one of|invalid schema/i.test(msg) ||
    (/maintenance/i.test(msg) && /does not exist|could not find the table|schema cache/i.test(msg))
  );
}

/** Clear message for Maintenance schema setup problems. */
export function maintenanceErrorMsg(error, context = 'Load') {
  if (isMaintenanceObjectMissing(error)) {
    return `${context} failed: the Maintenance database schema is not available yet. Ask your administrator to apply the Maintenance migrations and add "maintenance" under Exposed schemas in API settings.`;
  }
  return error?.message || `${context} failed.`;
}
