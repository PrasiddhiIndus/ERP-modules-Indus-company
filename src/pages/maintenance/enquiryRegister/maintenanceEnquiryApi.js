/**
 * Maintenance — Enquiry Master data layer (UI name; tables remain enquiry_register_*).
 *
 * Same shape as the Projects Enquiry Master (field definitions + dropdown kinds drive the
 * form and the register; each record keeps its values in `data` jsonb), but stored in the
 * dedicated `maintenance` schema so Maintenance enquiries never mix with Projects enquiries:
 *
 *   maintenance.enquiry_register                     — enquiry records (serial_number + data jsonb)
 *   maintenance.enquiry_register_field_definitions   — form / register columns
 *   maintenance.enquiry_register_dropdown_kinds      — dropdown lists
 *   maintenance.enquiry_register_dropdown_options    — dropdown values
 *   maintenance.enquiry_register_change_history      — per-field change log (written by trigger)
 *   maintenance.enquiry_register_deletion_requests   — deletion requests decided by a manager
 *   maintenance.enquiry_register_drafts              — one Add Enquiry draft per user
 *
 * All requests go through src/services/maintenanceApi.js (maintenanceTable / maintenanceRpc).
 *
 * Migration: supabase/migrations/20261207120000_maintenance_enquiry_register.sql
 */

import { maintenanceTable, maintenanceRpc, isMaintenanceObjectMissing } from '../../../services/maintenanceApi';
import { normalizeToIsoDate } from '../../../utils/dateDisplay';

/** Logical table names (as used by the Projects module) → tables in the maintenance schema. */
const TABLES = {
  enquiries: 'enquiry_register',
  enquiry_field_definitions: 'enquiry_register_field_definitions',
  enquiry_dropdown_kinds: 'enquiry_register_dropdown_kinds',
  enquiry_dropdown_options: 'enquiry_register_dropdown_options',
  enquiry_field_change_history: 'enquiry_register_change_history',
  enquiry_deletion_requests: 'enquiry_register_deletion_requests',
  enquiry_drafts: 'enquiry_register_drafts',
};

/** RPC names → functions in the maintenance schema. */
const RPCS = {
  request_enquiry_deletion: 'request_enquiry_register_deletion',
  decide_enquiry_deletion: 'decide_enquiry_register_deletion',
  enquiry_assignee_names: 'enquiry_assignee_names',
};

export const MAINTENANCE_ENQUIRY_MIGRATION = '20261207120000_maintenance_enquiry_register.sql';

export function mtEnqTableName(name) {
  const table = TABLES[name];
  if (!table) throw new Error(`Unknown Maintenance enquiry table: ${name}`);
  return table;
}

export function mtEnqTable(name) {
  return maintenanceTable(mtEnqTableName(name));
}

export function mtEnqRpc(name, args) {
  const fn = RPCS[name];
  if (!fn) throw new Error(`Unknown Maintenance enquiry function: ${name}`);
  return maintenanceRpc(fn, args);
}

/** Field definitions select with the dropdown kind embedded under the Projects key name. */
export const FIELD_DEFINITIONS_SELECT = `
  *,
  enquiry_dropdown_kinds:enquiry_register_dropdown_kinds ( id, kind_key, label )
`;

/** Clear error for Enquiry Master when the migration or grants are missing. */
export function mtEnqErrorMsg(error, context = 'Load') {
  const msg = error?.message || String(error);
  const code = error?.code;
  if (/view-only access to (the )?Enquiry (Register|Master)/i.test(msg)) return msg;
  if (/do not have access to the Maintenance module/i.test(msg)) return msg;
  if (isMaintenanceObjectMissing(error) || code === '42P01' || /relation .* does not exist|could not find the table/i.test(msg)) {
    return `${context} failed: Enquiry Master tables are missing. Ask your administrator to apply migration ${MAINTENANCE_ENQUIRY_MIGRATION} (and 20261207160000 / 20261207170000) and expose the "maintenance" schema in API settings.`;
  }
  if (/permission denied for (schema|table)/i.test(msg) || /42501/.test(String(code)) || /row-level security/i.test(msg)) {
    return `${context} failed: You do not have permission for this Enquiry Master action.`;
  }
  return msg || `${context} failed.`;
}

/** Read a field value from an enquiry row (serial_number is top-level; rest in data jsonb). */
export function getEnquiryFieldValue(row, fieldKey) {
  if (!row) return '';
  if (fieldKey === 'serial_number') return row.serial_number ?? '';
  return row.data?.[fieldKey] ?? '';
}

/** Build empty form state from field definitions. */
export function buildEmptyFormFromFields(entryFields, { receiptDateDefault } = {}) {
  const form = {};
  for (const f of entryFields) {
    if (f.field_key === 'enquiry_receipt_date' && receiptDateDefault) {
      form[f.field_key] = receiptDateDefault;
    } else {
      form[f.field_key] = f.default_value ?? '';
    }
  }
  return form;
}

function normalizeEnquiryDateValue(value) {
  if (value == null || value === '') return null;
  const iso = normalizeToIsoDate(value);
  return iso || null;
}

/** Build jsonb payload for insert from form + entry field defs. */
export function buildEnquiryDataPayload(form, entryFields) {
  const data = {};
  for (const f of entryFields) {
    if (f.field_key === 'serial_number') continue;
    let v = form[f.field_key];
    if (typeof v === 'string') v = v.trim();
    if (f.field_type === 'date' && v) v = normalizeEnquiryDateValue(v);
    data[f.field_key] = v === '' ? null : v;
  }
  return data;
}

/** Apply register-only defaults (e.g. current_status) not shown on the entry form. */
export function applyEnquiryDefaults(data, allFields) {
  const out = { ...data };
  for (const f of allFields) {
    if (f.show_in_entry) continue;
    if ((out[f.field_key] == null || out[f.field_key] === '') && f.default_value) {
      out[f.field_key] = f.default_value;
    }
  }
  return out;
}

/** Flatten row for edit/search: { serial_number, ...data keys } */
export function flattenEnquiryRow(row) {
  if (!row) return {};
  return {
    id: row.id,
    serial_number: row.serial_number,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(row.data || {}),
  };
}

/** Merge flat edit draft back to { data } for update. */
export function packEnquiryUpdate(flat, databaseFields) {
  const data = {};
  for (const f of databaseFields) {
    if (f.field_key === 'serial_number') continue;
    let v = flat[f.field_key];
    if (typeof v === 'string') v = v.trim();
    if (f.field_type === 'date' && v) v = normalizeEnquiryDateValue(v);
    data[f.field_key] = v === '' ? null : v;
  }
  return { data };
}

export function resolveDropdownKindKey(field) {
  const embed = field?.enquiry_dropdown_kinds;
  const fromEmbed = Array.isArray(embed) ? embed[0]?.kind_key : embed?.kind_key;
  return fromEmbed ?? field?.dropdown_kind_key ?? null;
}
