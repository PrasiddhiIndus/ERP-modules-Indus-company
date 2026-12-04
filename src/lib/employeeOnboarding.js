/** Onboarding — people on their way from Recruitment into Employee Master. */
import { supabase } from './supabase';
import { isOnboardingStatus } from '../utils/employeeMasterReminders';

export const ONBOARDING_STATUS = 'Onboarding';

/** Mandatory before a draft can become an employee. Same list as admin_onboarding_missing_fields() in the database. */
export const ACTIVATION_FIELDS = [
  { key: 'employment_type', label: 'Employment type' },
  { key: 'date_of_joining', label: 'Date of joining' },
  { key: 'department', label: 'Department' },
  { key: 'designation', label: 'Designation' },
  { key: 'personal_no', label: 'Mobile' },
  { key: 'aadhar_no', label: 'Aadhaar' },
  { key: 'pan_card_no', label: 'PAN' },
  { key: 'bank_account_no', label: 'Bank account' },
  { key: 'ifsc_code', label: 'IFSC' },
  { key: 'l1_manager_code', label: 'Reporting manager' },
];

/** Older joining papers were filed under their own names; these are the same documents as on the checklist. */
const LEGACY_DOC_KEYS = { bank_proof: 'bank', experience: 'prev_employment' };
export const legacyDocChecklistKey = (kind) => LEGACY_DOC_KEYS[kind] || kind;

const isBlank = (value) => !String(value ?? '').trim();

export function missingActivationFields(employee) {
  return ACTIVATION_FIELDS.filter(
    ({ key }) =>
      isBlank(employee?.[key]) ||
      (key === 'designation' && String(employee.designation).trim().toLowerCase() === 'pending')
  );
}

export function isMissingOnboardingError(error) {
  const text = `${error?.code || ''} ${error?.message || ''} ${error?.details || ''}`;
  return /PGRST202|42883|schema cache|could not find the function/i.test(text);
}

/** What the required documents still need, from the statuses collected in Recruitment or Onboarding. */
export function summariseDocuments(types = [], statusByKey = new Map()) {
  const required = types.filter((t) => t.required);
  const status = (t) => statusByKey.get(t.key) || 'pending';
  const missing = required.filter((t) => status(t) === 'pending');
  const rejected = required.filter((t) => status(t) === 'rejected');
  const toReview = required.filter((t) => ['submitted', 'under_review'].includes(status(t)));
  const verified = required.filter((t) => status(t) === 'verified');
  return {
    total: required.length,
    verified: verified.length,
    missing,
    rejected,
    toReview,
    uploaded: statusByKey.size,
    complete: verified.length === required.length,
  };
}

/** The one thing to do next for a record that came from Recruitment and is not active yet. */
export function draftNextStep({ employee, documents }) {
  const fields = missingActivationFields(employee);
  if (fields.length) {
    const names = fields.slice(0, 2).map((f) => f.label).join(', ');
    return { stage: 'Details', label: `${names}${fields.length > 2 ? ` +${fields.length - 2}` : ''}` };
  }
  if (documents?.rejected.length) return { stage: 'Documents', label: `Replace ${documents.rejected[0].label}` };
  // Documents can still be collected after conversion, so they do not hold it up.
  return { stage: 'Convert', label: 'Convert to Employee Master in Recruitment' };
}

/** Returns null until the database update is applied, so the page keeps working as before. */
export async function fetchOnboardingOverview() {
  const { data, error } = await supabase.rpc('admin_onboarding_overview');
  if (error) {
    if (isMissingOnboardingError(error)) return null;
    throw error;
  }
  const candidates = data?.candidates || [];
  const documentsByEmployee = new Map();
  for (const doc of data?.documents || []) {
    const id = String(doc.employeeMasterId);
    if (!documentsByEmployee.has(id)) documentsByEmployee.set(id, new Map());
    documentsByEmployee.get(id).set(doc.key, doc.status);
  }
  return {
    candidates,
    candidateByEmployee: new Map(
      candidates.filter((c) => c.employeeMasterId != null).map((c) => [String(c.employeeMasterId), c])
    ),
    documentsByEmployee,
    documentTypes: data?.documentTypes || [],
    canSync: Boolean(data?.canSync),
    canLink: Boolean(data?.canLink),
  };
}

/** Creates the Employee Master draft, or brings an existing one up to date. Safe to repeat. */
export async function syncOnboardingCandidate(candidateId) {
  const { data, error } = await supabase.rpc('admin_onboarding_sync_candidate', { p_candidate_id: candidateId });
  if (error) throw new Error(error.message || 'Could not create the onboarding record.');
  return data;
}

export async function linkOnboardingEmployee(candidateId, employeeId) {
  const { data, error } = await supabase.rpc('admin_onboarding_link_employee', {
    p_candidate_id: candidateId,
    p_employee_id: employeeId,
  });
  if (error) throw new Error(error.message || 'Could not link the employee.');
  return data;
}

/** The suggested employee only shares a name: remember that and create this candidate's own record. */
export async function markNotSamePerson(candidateId, employeeId) {
  const { data, error } = await supabase.rpc('admin_onboarding_not_same_person', {
    p_candidate_id: candidateId,
    p_employee_id: employeeId,
  });
  if (error) throw new Error(error.message || 'Could not save the answer.');
  return data;
}

/** Document statuses of a candidate who has no Employee Master record yet. */
export const candidateDocumentStatuses = (candidate) =>
  new Map((candidate?.documents || []).map((doc) => [doc.key, doc.status]));

/** Format checks for the numbers HR types in. Returns the first problem, or ''. */
export function validateOnboardingDetails(values) {
  const aadhaar = String(values.aadhar_no || '').replace(/\s/g, '');
  if (aadhaar && !/^\d{12}$/.test(aadhaar)) return 'Aadhaar number must have 12 digits.';
  const pan = String(values.pan_card_no || '').trim();
  if (pan && !/^[A-Z]{5}\d{4}[A-Z]$/i.test(pan)) return 'PAN must look like ABCDE1234F.';
  const ifsc = String(values.ifsc_code || '').trim();
  if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(ifsc)) return 'IFSC must look like SBIN0001234.';
  const phone = String(values.personal_no || '').replace(/\D/g, '');
  if (!isBlank(values.personal_no) && phone.length < 10) return 'Enter a valid 10-digit mobile number.';
  return '';
}

/** Saves only the fields HR filled in. Recruitment is updated by the database in the same step. */
export async function saveOnboardingDetails(employee, values, updatedBy) {
  if (!isOnboardingStatus(employee?.status)) throw new Error('This record is no longer in onboarding. Refresh the page.');
  const patch = {};
  for (const [key, raw] of Object.entries(values)) {
    const value = String(raw ?? '').trim();
    if (value) patch[key] = value;
  }
  if (patch.aadhar_no) patch.aadhar_no = patch.aadhar_no.replace(/\s/g, '');
  if (patch.pan_card_no) patch.pan_card_no = patch.pan_card_no.toUpperCase();
  if (patch.ifsc_code) patch.ifsc_code = patch.ifsc_code.toUpperCase();
  const { data, error } = await supabase
    .from('admin_ifsp_employee_master')
    .update({ ...patch, updated_by: updatedBy || null, updated_at: new Date().toISOString() })
    .eq('id', employee.id)
    .eq('status', ONBOARDING_STATUS)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message || 'Could not save the details.');
  if (!data) throw new Error('This record is no longer in onboarding. Refresh the page.');
  return data;
}
