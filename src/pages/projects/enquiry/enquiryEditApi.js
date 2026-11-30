import { supabase } from '../../../lib/supabase';
import { PROJECTS_SCHEMA, projectsTable } from '../../../services/projectsApi';
import { startOfToday, toLocalDate } from './enquiryDeadlines';

const rpc = (name, args) => supabase.schema(PROJECTS_SCHEMA).rpc(name, args);

/** After first save, only these fields stay editable on the enquiry. */
export const POST_SAVE_EDITABLE_KEYS = ['target_date', 'completed_on', 'current_status', 'remarks'];

/** Target Date / Completed Date always require L1 for non-managers (enter or change). */
export const DATE_APPROVAL_KEYS = ['target_date', 'completed_on'];

const POST_SAVE_EDITABLE = new Set(POST_SAVE_EDITABLE_KEYS);
const DATE_APPROVAL = new Set(DATE_APPROVAL_KEYS);

function hasDateApprovalValue(value) {
  if (value == null) return false;
  return String(value).trim() !== '';
}

/** True when proposed enquiry data includes a Target Date and/or Completed Date. */
export function hasDateApprovalValues(data = {}) {
  return DATE_APPROVAL_KEYS.some((key) => hasDateApprovalValue(data?.[key]));
}

/** Copy of data with Target Date / Completed Date cleared (held pending L1). */
export function stripDateApprovalKeys(data = {}) {
  const next = { ...(data || {}) };
  for (const key of DATE_APPROVAL_KEYS) next[key] = null;
  return next;
}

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
  const keys = new Set([
    ...Object.keys(before || {}),
    ...Object.keys(after || {}),
  ]);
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

export function editErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  const msg = String(err?.message || err || '');
  console.error('Enquiry edit', err);
  if (/enquiry_edit_requests|request_enquiry_edit|decide_enquiry_edit|apply_enquiry_completed|apply_enquiry_progress|enquiry_notifications|schema cache|does not exist/i.test(msg)) {
    return 'Edit approval is not set up yet. Ask your administrator to apply the latest update.';
  }
  if (/view-only access|only a manager|only this employee|reporting manager|no longer exists|already (approved|rejected)|do not have access|no field changes|managers can save|Regret must be sent|Only Completed status|Only Not Started|past completed date|Completed date is not|Target Date|Completed Date|must be sent for L1/i.test(msg)) {
    return msg;
  }
  if (/row-level security|42501/i.test(msg)) {
    return 'Saving this enquiry needs manager approval. Send your changes for approval instead.';
  }
  return fallback;
}

export async function listPendingEditRequests() {
  const { data, error } = await projectsTable('enquiry_edit_requests')
    .select(
      'id, enquiry_id, enquiry_serial, enquiry_client, changes, reason, requested_by, requested_by_name, requested_at'
    )
    .eq('status', 'pending')
    .order('requested_at', { ascending: true });
  if (error) {
    console.warn('Enquiry edit requests unavailable', error);
    return [];
  }
  return data || [];
}

export async function requestEnquiryEdit(enquiryId, proposedData, reason) {
  const { data, error } = await rpc('request_enquiry_edit', {
    p_enquiry_id: enquiryId,
    p_proposed_data: proposedData || {},
    p_reason: reason || null,
  });
  if (error) throw error;
  return data;
}

/** Non-manager path: apply Completed immediately (fires projects notification). Not for Regret. */
export async function applyEnquiryCompleted(enquiryId, proposedData) {
  const { data, error } = await rpc('apply_enquiry_completed', {
    p_enquiry_id: enquiryId,
    p_proposed_data: proposedData || {},
  });
  if (error) throw error;
  return data;
}

/** Non-manager path: apply Not Started / Work in Progress without L1. */
export async function applyEnquiryProgress(enquiryId, proposedData) {
  const { data, error } = await rpc('apply_enquiry_progress', {
    p_enquiry_id: enquiryId,
    p_proposed_data: proposedData || {},
  });
  if (error) throw error;
  return data;
}

function statusFromChanges(changes = []) {
  const row = (changes || []).find((c) => c.field_key === 'current_status');
  return String(row?.new_value || '').trim().toLowerCase();
}

function statusFromData(data = {}) {
  return String(data?.current_status || '').trim().toLowerCase();
}

/** Completed Date value is strictly before today (local). */
export function isPastCompletedOnValue(value) {
  const d = toLocalDate(value);
  return Boolean(d && d < startOfToday());
}

/** Entering a past Completed Date requires L1 approval. */
export function isPastCompletedDateChange(changes = []) {
  const row = (changes || []).find((c) => c.field_key === 'completed_on');
  if (!row) return false;
  return isPastCompletedOnValue(row.new_value);
}

/**
 * Completed Date is strictly earlier than Target Date (calendar days).
 * Same-day and missing either date are not earlier.
 */
export function isCompletedDateBeforeTargetDate(completedOn, targetDate) {
  const completed = toLocalDate(completedOn);
  const target = toLocalDate(targetDate);
  return Boolean(completed && target && completed < target);
}

/** Target Date or Completed Date was entered or changed — always L1 for non-managers. */
export function isDateApprovalChange(changes = []) {
  return (changes || []).some((c) => DATE_APPROVAL.has(c.field_key));
}

/** True when the only edits are Completed status and/or Completed Date. */
export function isCompletedOnlyChange(changes = []) {
  const keys = new Set((changes || []).map((c) => c.field_key));
  if (!keys.size) return false;
  for (const key of keys) {
    if (key !== 'current_status' && key !== 'completed_on') return false;
  }
  const statusChange = statusFromChanges(changes);
  if (statusChange) return statusChange === 'completed';
  return keys.has('completed_on');
}

/**
 * Status → Completed with Completed Date strictly before Target Date:
 * save directly (no L1). Target Date changes and other cases stay on L1.
 */
export function isEarlyCompletedDirectChange(changes = [], data = {}) {
  if (statusFromData(data) !== 'completed') return false;
  if (statusFromChanges(changes) !== 'completed') return false;

  const keys = new Set((changes || []).map((c) => c.field_key));
  if (!keys.size) return false;
  for (const key of keys) {
    if (!POST_SAVE_EDITABLE.has(key)) return false;
    if (key === 'target_date') return false;
  }

  return isCompletedDateBeforeTargetDate(data?.completed_on, data?.target_date);
}

/**
 * Progress status (Not Started / Work in Progress) with only post-save fields —
 * applies immediately without L1. Target Date / Completed Date are never direct.
 */
export function isProgressDirectChange(changes = [], data = {}) {
  const status = statusFromData(data);
  if (status !== 'not started' && status !== 'work in progress') return false;
  const keys = new Set((changes || []).map((c) => c.field_key));
  if (!keys.size) return false;
  for (const key of keys) {
    if (!POST_SAVE_EDITABLE.has(key)) return false;
    if (DATE_APPROVAL.has(key)) return false;
  }
  return true;
}

/** True when status is being set to Regret (needs L1 for non-managers). */
export function isRegretStatusChange(changes = []) {
  return statusFromChanges(changes) === 'regret';
}

/**
 * How a non-manager save should be treated:
 *   none | progress | completed | regret | l1
 */
export function enquiryEditSaveMode(changes = [], data = {}) {
  if (!changes?.length) return 'none';
  // Completed Date < Target Date while marking Completed: apply now (no L1).
  if (isEarlyCompletedDirectChange(changes, data)) return 'completed';
  if (isDateApprovalChange(changes)) return 'l1';
  if (isRegretStatusChange(changes) || statusFromData(data) === 'regret') return 'regret';
  if (isProgressDirectChange(changes, data)) return 'progress';
  if (
    isCompletedOnlyChange(changes) &&
    statusFromData(data) === 'completed' &&
    !isPastCompletedOnValue(data?.completed_on)
  ) {
    return 'completed';
  }
  return 'l1';
}

export async function decideEnquiryEdit(requestId, approve, note) {
  const { data, error } = await rpc('decide_enquiry_edit', {
    p_request_id: requestId,
    p_approve: approve,
    p_note: note || null,
  });
  if (error) throw error;
  return data;
}

export async function listEnquiryChangeHistory(enquiryId) {
  const { data, error } = await projectsTable('enquiry_field_change_history')
    .select(
      'id, enquiry_id, field_key, field_label, old_value, new_value, changed_by_name, changed_at, source'
    )
    .eq('enquiry_id', enquiryId)
    .order('changed_at', { ascending: false })
    .limit(200);
  if (error) {
    console.warn('Enquiry change history unavailable', error);
    return [];
  }
  return data || [];
}
