import { mtEnqTable } from './maintenanceEnquiryApi';

/**
 * Maintenance Enquiry Register edits.
 *
 * Unlike the Projects Enquiry Master there is no L1 edit-approval chain: users with Edit access
 * save the post-save fields directly, and every applied change is written to
 * maintenance.enquiry_register_change_history by a database trigger. Deleting still needs a manager
 * (see enquiryDeletionApi.js).
 */

/** After first save, only these fields stay editable on the enquiry. */
export const POST_SAVE_EDITABLE_KEYS = ['target_date', 'completed_on', 'current_status', 'remarks'];

/** Normalize a stored / draft value for change comparison. */
export function normalizeEnquiryCompareValue(value) {
  if (value == null) return '';
  return String(value).trim();
}

/**
 * Pure field diffs between two data maps (or flat drafts).
 * Returns [{ field_key, label, old_value, new_value }].
 */
export function diffEnquiryFields(before, after, fields = []) {
  const labelByKey = new Map((fields || []).map((f) => [f.field_key, f.label]));
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const skip = new Set(['id', 'serial_number', 'created_at', 'updated_at']);
  const out = [];
  for (const key of keys) {
    if (skip.has(key)) continue;
    const oldValue = normalizeEnquiryCompareValue(before?.[key]);
    const newValue = normalizeEnquiryCompareValue(after?.[key]);
    if (oldValue === newValue) continue;
    out.push({
      field_key: key,
      label: labelByKey.get(key) || key,
      old_value: oldValue || null,
      new_value: newValue || null,
    });
  }
  return out;
}

/**
 * Edits after the first save may only touch POST_SAVE_EDITABLE_KEYS.
 * Returns the labels of any other changed fields (empty when the edit is allowed).
 */
export function lockedFieldChanges(changes = []) {
  const editable = new Set(POST_SAVE_EDITABLE_KEYS);
  return (changes || []).filter((c) => !editable.has(c.field_key)).map((c) => c.label || c.field_key);
}

export function editErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  const msg = String(err?.message || err || '');
  console.error('Maintenance enquiry edit', err);
  if (/view-only access|do not have access|no longer exists|can no longer be changed/i.test(msg)) return msg;
  return fallback;
}

export async function listEnquiryChangeHistory(enquiryId) {
  const { data, error } = await mtEnqTable('enquiry_field_change_history')
    .select('id, enquiry_id, field_key, field_label, old_value, new_value, changed_by_name, changed_at, source')
    .eq('enquiry_id', enquiryId)
    .order('changed_at', { ascending: false })
    .limit(200);
  if (error) {
    console.warn('Maintenance enquiry change history unavailable', error);
    return [];
  }
  return data || [];
}
