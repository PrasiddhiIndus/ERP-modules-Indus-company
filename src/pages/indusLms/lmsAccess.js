import { ROLES, parseAllowedModulesList, parseAllowedSubModules } from '../../config/roles';

function asList(value) {
  if (Array.isArray(value)) return value.map(String);
  return parseAllowedModulesList(value);
}

function isSuperAdmin(userProfile) {
  const role = userProfile?.role;
  return role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO;
}

export function canOpenLmsAdmin(profile) {
  if (!profile || profile.is_active === false) return false;
  if (isSuperAdmin(profile)) return true;
  const role = String(profile.role || '')
    .toLowerCase()
    .replace(/\s+/g, '_');
  if (role === 'admin' || role === 'hod') return true;
  const modules = asList(profile.allowed_modules).map((m) => m.toLowerCase());
  if (modules.includes('induslms')) return true;
  const team = String(profile.team || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  if (team === 'induslms') return true;
  const subs = parseAllowedSubModules(profile.allowed_sub_modules).map((s) => String(s).toLowerCase());
  return subs.some((s) => s === 'induslms.trainings' || s === 'induslms.admin' || s.startsWith('induslms.'));
}

export function canOpenMyLearning(profile) {
  if (!profile) return false;
  if (profile.is_active === false) return false;
  return true;
}

export function resolveLmsAccess(profile) {
  const admin = canOpenLmsAdmin(profile);
  return {
    admin,
    learn: canOpenMyLearning(profile),
    pages: {
      courses: admin,
      templates: admin,
      myLearning: true,
    },
  };
}

export const LMS_BASE = '/app/indus-lms';
export const LMS_LEGACY = '/app/indus-lms-trainings';
export const MY_LEARNING = '/app/my-learning';
