import { normalizeAppRole, ROLES } from '../../../config/roles';
import { codeKey, nameKey } from './enquiryAssignee';

const APPROVER_ROLES = new Set([ROLES.MANAGER, ROLES.ADMIN, ROLES.SUPER_ADMIN, ROLES.SUPER_ADMIN_PRO]);

/** Manager / Admin / Super Admin: delete enquiries directly, decide deletion requests, see every overdue alert. */
export function isEnquiryApprover(profile) {
  return APPROVER_ROLES.has(normalizeAppRole(profile?.role));
}

/**
 * Managers / Admins may write any Target Date on create without L1.
 * Non-managers may only write the auto-calculated Target Date; overrides need L1.
 */
export function canWriteEnquiryDatesOnCreate(profile) {
  return isEnquiryApprover(profile);
}

/**
 * Assigned Person keys that refer to this user: own name, own employee code,
 * plus Employee Master name listed against their code.
 */
export function namesForUser(profile, assigneeOptions = []) {
  const names = new Set();
  const own = nameKey(profile?.username || profile?.full_name);
  if (own) names.add(own);
  const myCode = codeKey(profile?.employee_code);
  if (myCode) names.add(myCode);
  if (myCode) {
    for (const opt of assigneeOptions) {
      if (opt?.employee_code && codeKey(opt.employee_code) === myCode) {
        if (opt.value) names.add(nameKey(opt.value));
        if (opt.label) names.add(nameKey(opt.label));
        names.add(codeKey(opt.employee_code));
      }
      if (opt?.value && codeKey(opt.value) === myCode) {
        names.add(codeKey(opt.value));
        if (opt.label) names.add(nameKey(opt.label));
      }
    }
  }
  return names;
}

export function isAssignedToAny(assignedTo, names) {
  const raw = String(assignedTo || '').trim();
  if (!raw) return false;
  return names.has(nameKey(raw)) || names.has(codeKey(raw));
}
