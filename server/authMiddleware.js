import { createClient } from '@supabase/supabase-js';

const ADMIN_ROLES = new Set(['super_admin', 'super_admin_pro', 'admin', 'hod']);
const HR_MODULES = new Set(['hr', 'payroll', 'admin']);
const HR_TEAMS = new Set(['hr', 'admin']);
const BILLING_MODULES = new Set(['billing', 'commercialmt', 'commercialrm', 'commercial']);
const BILLING_TEAMS = new Set(['billing', 'commercial', 'commercialmt', 'commercialrm']);
const BILLING_ROLES = new Set(['admin', 'hod', 'billing']);
const BILLING_SUB_MODULE_PREFIXES = ['billing.', 'commercialmt.', 'commercialrm.', 'commercial.'];
const CRM_OUTREACH_MODULES = new Set(['marketing', 'crmoutreach']);
const CRM_OUTREACH_TEAMS = new Set(['marketing']);

/** Match SQL normalize_erp_role / src/config/roles.js (HOD → admin). */
function normalizeErpRole(raw) {
  const r = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
  if (r === 'hod' || r === 'admin') return 'admin';
  if (r === 'superadmin' || r === 'super_admin') return 'super_admin';
  if (r === 'superadmin_pro' || r === 'super_admin_pro') return 'super_admin_pro';
  return r;
}

/** Match SQL normalize_erp_module_key — Employee Master team labels → module keys. */
function normalizeErpModuleKey(raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (t === 'dahej-hr' || t === 'hr') return 'hr';
  if (t === 'administration' || t === 'management' || t === 'admin') return 'admin';
  if (t === 'payroll') return 'payroll';
  // IT/IS — Software Subscriptions / Reminders (align with UI roles.js + RLS)
  if (
    t === 'itis' ||
    t === 'it_is' ||
    t === 'it/is' ||
    t === 'it-is' ||
    t === 'information system' ||
    t === 'information systems' ||
    t === 'softwaresubscriptions' ||
    t === 'software_subscriptions' ||
    t === 'software-subscriptions'
  ) {
    return 'itis';
  }
  return t;
}

function parseModules(raw) {
  let value = raw;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      value = JSON.parse(trimmed);
    } catch {
      return trimmed
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
    }
  }
  if (Array.isArray(value)) {
    return value.map((m) => String(m || '').trim()).filter(Boolean);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .filter((k) => value[k])
      .map((k) => String(k || '').trim())
      .filter(Boolean);
  }
  return [];
}

function moduleListLower(raw) {
  return parseModules(raw).map((m) => normalizeErpModuleKey(m)).filter(Boolean);
}

function hasModule(modules, allowed) {
  return modules.some((m) => allowed.has(normalizeErpModuleKey(m)));
}

function hasSubModuleFor(ctx, moduleKey) {
  const key = normalizeErpModuleKey(moduleKey);
  if (!key) return false;
  return parseModules(ctx.profile?.allowed_sub_modules).some((s) => {
    const top = normalizeErpModuleKey(String(s || '').split('.')[0]);
    return top === key;
  });
}

/** Matches SQL `current_user_can_access_module(module_key)`. */
function canAccessModule(ctx, moduleKey) {
  const key = normalizeErpModuleKey(moduleKey);
  if (!key) return false;
  const role = normalizeErpRole(ctx.profile?.role);
  if (role === 'super_admin' || role === 'super_admin_pro') return true;
  if (role === 'admin' && key !== 'usermanagement' && key !== 'softwaresubscriptions') return true;
  if (normalizeErpModuleKey(ctx.profile?.team) === key) return true;
  if (moduleListLower(ctx.profile?.allowed_modules).includes(key)) return true;
  return hasSubModuleFor(ctx, key);
}

function isSuperAdminRole(ctx) {
  const role = normalizeErpRole(ctx.profile?.role);
  return role === 'super_admin' || role === 'super_admin_pro';
}

/** Assigned team / modules / sub-modules only — not “any login” and not role=admin by itself. */
function hasAssignedModuleOrSub(ctx, moduleKey) {
  const key = normalizeErpModuleKey(moduleKey);
  if (!key) return false;
  if (isSuperAdminRole(ctx)) return true;
  if (normalizeErpModuleKey(ctx.profile?.team) === key) return true;
  if (moduleListLower(ctx.profile?.allowed_modules).includes(key)) return true;
  return hasSubModuleFor(ctx, key);
}

function subModulesLower(ctx) {
  return parseModules(ctx.profile?.allowed_sub_modules).map((s) => String(s || '').toLowerCase());
}

/** Software subscription invoices: Super Admin or IT/IS (same as the UI / RLS). */
export function hasSoftwareSubscriptionsR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  if (hasAssignedModuleOrSub(ctx, 'itIs')) return true;
  // Explicit legacy / alternate keys after normalize
  if (hasAssignedModuleOrSub(ctx, 'softwareSubscriptions')) return true;
  return subModulesLower(ctx).some(
    (s) =>
      s === 'itis.subscriptions' ||
      s === 'softwaresubscriptions' ||
      s.startsWith('itis.') ||
      s.startsWith('softwaresubscriptions.')
  );
}

/** IT Support ticket attachments: any active signed-in user (raise is company-wide). */
export function hasItSupportR2Access(ctx) {
  if (!ctx?.profile) return false;
  if (ctx.profile.is_active === false) return false;
  return true;
}

/** Fleet / vehicle papers: Operations or Fleet — shared board, not uploader-only. */
export function hasFleetR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  if (hasAssignedModuleOrSub(ctx, 'operations') || hasAssignedModuleOrSub(ctx, 'fleet')) return true;
  return subModulesLower(ctx).some(
    (s) => s === 'operations.fleet' || s.startsWith('operations.fleet.') || s === 'fleet' || s.startsWith('fleet.')
  );
}

/** Expo & Seminar PDFs: Marketing or Maintenance module. */
export function hasMarketingExpoR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  if (hasAssignedModuleOrSub(ctx, 'marketing') || hasAssignedModuleOrSub(ctx, 'maintenance')) return true;
  return subModulesLower(ctx).some(
    (s) => s === 'marketing' || s.startsWith('marketing.') || s === 'maintenance' || s.startsWith('maintenance.')
  );
}

/** HR Calling CVs: HR module, full Admin module, or recruitment sub-module. */
export function hasHrCallingR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  if (hasAssignedModuleOrSub(ctx, 'hr')) return true;
  if (normalizeErpModuleKey(ctx.profile?.team) === 'admin') return true;
  if (moduleListLower(ctx.profile?.allowed_modules).includes('admin')) return true;
  return subModulesLower(ctx).some(
    (s) =>
      s === 'hr.calling-master' ||
      s.startsWith('hr.calling-master.') ||
      s.startsWith('hr.recruitment.') ||
      s === 'admin.recruitment' ||
      s.startsWith('admin.recruitment.') ||
      s === 'admin.employee'
  );
}

/** Admin policies / terms files: Admin module (same as the Policies page). */
export function hasAdminPoliciesR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  return canAccessModule(ctx, 'admin');
}

/** Indus LMS admin (courses, bank, exams, assignments, templates). */
export function hasIndusLmsAdminAccess(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  if (ADMIN_ROLES.has(normalizeErpRole(ctx.profile?.role))) return true;
  if (hasAssignedModuleOrSub(ctx, 'indusLms')) return true;
  return subModulesLower(ctx).some(
    (s) =>
      s === 'induslms' ||
      s === 'induslms.trainings' ||
      s === 'induslms.admin' ||
      s.startsWith('induslms.')
  );
}

/** Indus LMS learner APIs: any active signed-in user (assignment ownership checked per route). */
export function hasIndusLmsLearnerAccess(ctx) {
  if (!ctx?.profile) return false;
  if (ctx.profile.is_active === false) return false;
  return true;
}

/** Commercial / Billing PO documents (Manpower PO entry). */
export function hasCommercialPoR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  if (hasAssignedModuleOrSub(ctx, 'billing') || hasAssignedModuleOrSub(ctx, 'commercial')) return true;
  if (hasAssignedModuleOrSub(ctx, 'commercialmt') || hasAssignedModuleOrSub(ctx, 'commercialrm')) return true;
  return subModulesLower(ctx).some((s) =>
    BILLING_SUB_MODULE_PREFIXES.some((prefix) => s.startsWith(prefix))
  );
}

/** IEV / Fire Tender costing documents (New Tender uploads). */
export function hasFireTenderR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  if (hasAssignedModuleOrSub(ctx, 'fireTender') || hasAssignedModuleOrSub(ctx, 'firetender')) return true;
  return subModulesLower(ctx).some(
    (s) =>
      s === 'firetender' ||
      s.startsWith('firetender.') ||
      s === 'iev-config.selected' ||
      s.startsWith('iev-config.')
  );
}

/**
 * Admin → Petty Cash receipt uploads (Cloudflare R2).
 * Explicit-only: Super Admin, or any admin.petty-cash / admin.petty-cash.* grant.
 * Full Admin module alone does not grant Petty Cash R2 (matches UI / RLS).
 */
export function hasPettyCashR2Access(ctx) {
  if (isSuperAdminRole(ctx)) return true;
  return subModulesLower(ctx).some(
    (s) => s === 'admin.petty-cash' || s.startsWith('admin.petty-cash.')
  );
}

function projectRefFromUrl(url) {
  const m = String(url || '').match(/https?:\/\/([^.]+)\.supabase\.co/i);
  return m ? m[1] : '';
}

function decodeJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad) b64 += '='.repeat(4 - pad);
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function projectRefFromJwt(token) {
  try {
    const payload = decodeJwtPayload(token);
    if (!payload) return '';
    const fromRef = String(payload?.ref || '').trim();
    if (fromRef) return fromRef;
    // Access tokens often omit `ref`; iss is https://<project>.supabase.co/auth/v1
    const iss = String(payload?.iss || '').trim();
    const fromIss = iss.match(/https?:\/\/([^.]+)\.supabase\.co/i);
    return fromIss ? fromIss[1] : '';
  } catch {
    return '';
  }
}

/** @returns {'valid'|'expired'|'invalid'} */
function jwtAccessState(token) {
  const payload = decodeJwtPayload(token);
  if (!payload?.sub) return 'invalid';
  const exp = Number(payload.exp);
  if (!Number.isFinite(exp)) return 'valid';
  const now = Math.floor(Date.now() / 1000);
  // 30s clock skew tolerance
  if (exp < now - 30) return 'expired';
  return 'valid';
}

/**
 * Validate user JWT via GoTrue REST (same as auth.getUser under the hood).
 * Avoids supabase-js edge cases when service_role is missing on the API host.
 */
async function verifyUserJwtWithAuthApi(url, apiKey, jwt) {
  const base = String(url || '').replace(/\/+$/, '');
  if (!base || !apiKey || !jwt) {
    return { user: null, error: 'missing_url_or_key' };
  }
  try {
    const res = await fetch(`${base}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${jwt}`,
      },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg =
        body.msg ||
        body.error_description ||
        body.message ||
        body.error ||
        `auth_user_http_${res.status}`;
      return { user: null, error: String(msg) };
    }
    if (!body?.id) return { user: null, error: 'no_user' };
    return { user: body, error: null };
  } catch (err) {
    return { user: null, error: err?.message || 'auth_user_fetch_failed' };
  }
}

export function createAuthMiddleware({ getSupabaseUrl, getServiceRoleKey, getAnonKey, HttpError }) {
  function extractBearer(req) {
    const authHeader = req.headers.authorization || '';
    return authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  }

  /** User-scoped client (anon + JWT) for RLS. Prefer anon — same key the browser uses. */
  function createUserClient(jwt) {
    const url = getSupabaseUrl();
    const anon = getAnonKey();
    const svc = getServiceRoleKey();
    const key = anon || svc;
    if (!url || !key) {
      throw new HttpError(500, 'Server missing Supabase URL or API key.');
    }
    return createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: jwt ? { headers: { Authorization: `Bearer ${jwt}` } } : undefined,
    });
  }

  async function loadAuthContext(req) {
    const jwt = extractBearer(req);
    if (!jwt) throw new HttpError(401, 'Missing Authorization Bearer token.');

    const url = getSupabaseUrl();
    const svc = getServiceRoleKey();
    const anon = getAnonKey();
    if (!url || (!svc && !anon)) {
      throw new HttpError(500, 'Server missing Supabase URL or API key.');
    }

    const serverRef = projectRefFromUrl(url);
    const sessionRef = projectRefFromJwt(jwt);
    if (serverRef && sessionRef && serverRef !== sessionRef) {
      // eslint-disable-next-line no-console
      console.warn(
        `[auth] JWT project "${sessionRef}" does not match server SUPABASE_URL project "${serverRef}". Fix .env.server on the API host.`
      );
      throw new HttpError(
        401,
        `API server is linked to a different Supabase project than this login. Update SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.server (must match the website), then restart the API.`
      );
    }

    const accessState = jwtAccessState(jwt);
    if (accessState === 'invalid') {
      throw new HttpError(401, 'Session token is invalid. Sign out and sign in again, then retry.');
    }
    if (accessState === 'expired') {
      throw new HttpError(401, 'Session expired. Sign out and sign in again, then retry Sync eTimeOffice.');
    }

    // Try anon first (same key the browser uses), then service_role.
    // A wrong/stale anon key must not block Sync when service_role is valid.
    const validateKeys = [...new Set([anon, svc].filter(Boolean))];
    let userData = null;
    let verifyError = null;

    for (const validateKey of validateKeys) {
      const rest = await verifyUserJwtWithAuthApi(url, validateKey, jwt);
      if (rest.user) {
        userData = { user: rest.user };
        verifyError = null;
        break;
      }
      verifyError = rest.error || verifyError;

      const validateClient = createClient(url, validateKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await validateClient.auth.getUser(jwt);
      if (data?.user) {
        userData = data;
        verifyError = null;
        break;
      }
      verifyError = error?.message || verifyError || 'getUser failed';
    }

    // GoTrue GET /auth/v1/user returns 403 when session_id is gone from auth.sessions
    // even if the access JWT is still signed and unexpired. PostgREST accepts that JWT;
    // rejecting it here logged users out on every authenticated button click.
    if (!userData?.user && accessState === 'valid') {
      const hint = String(verifyError || '').toLowerCase();
      const sessionGone =
        hint.includes('session_id claim') ||
        hint.includes('session from session_id') ||
        hint.includes('session_not_found') ||
        hint.includes('auth_user_http_403');
      if (sessionGone) {
        const payload = decodeJwtPayload(jwt);
        if (payload?.sub) {
          userData = {
            user: {
              id: payload.sub,
              aud: payload.aud || 'authenticated',
              role: payload.role || 'authenticated',
              email: payload.email || payload.user_metadata?.email || null,
              phone: payload.phone || '',
              app_metadata: payload.app_metadata || {},
              user_metadata: payload.user_metadata || {},
            },
          };
          verifyError = null;
        }
      }
    }

    if (!userData?.user) {
      const hint = String(verifyError || '').toLowerCase();
      // eslint-disable-next-line no-console
      console.warn('[auth] user JWT verify failed:', verifyError || 'no user', {
        hasAnon: Boolean(anon),
        hasServiceRole: Boolean(svc),
        keysTried: validateKeys.length,
        serverRef: serverRef || null,
        sessionRef: sessionRef || null,
        accessState,
      });
      let message = 'Invalid or expired session. Sign out and sign in again.';
      if (hint.includes('fetch') || hint.includes('network') || hint.includes('econnrefused')) {
        message =
          'Could not verify session with Supabase. Check server network and SUPABASE_URL, then restart the API.';
      } else if (!svc && anon) {
        message =
          'Could not verify your login with the attendance API. Sign out and sign in again. If it still fails, production API is missing SUPABASE_SERVICE_ROLE_KEY — add the production service_role key to .env.server and restart PM2.';
      } else if (!svc && !anon) {
        message =
          'Attendance API is missing Supabase keys. Fix production .env.server (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + anon key) and restart the API.';
      } else if (hint.includes('missing sub') || hint.includes('bad_jwt')) {
        message = 'Session token is invalid. Sign out and sign in again, then retry Sync eTimeOffice.';
      }
      throw new HttpError(401, message);
    }

    const profileSelectWithSubs =
      'id, role, team, allowed_modules, allowed_sub_modules, employee_code, email, is_active';
    const profileSelectBasic = 'id, role, team, allowed_modules, employee_code, email, is_active';
    const profileSelectLegacy = 'id, role, team, allowed_modules, employee_code, email';

    async function loadProfile(db) {
      const withSubs = await db
        .from('profiles')
        .select(profileSelectWithSubs)
        .eq('id', userData.user.id)
        .maybeSingle();
      if (withSubs.data) return withSubs.data;
      if (withSubs.error) {
        const msg = String(withSubs.error.message || '').toLowerCase();
        if (msg.includes('is_active') && msg.includes('does not exist')) {
          const legacy = await db
            .from('profiles')
            .select(profileSelectLegacy)
            .eq('id', userData.user.id)
            .maybeSingle();
          if (legacy.data) return { ...legacy.data, is_active: true };
        }
        const basic = await db
          .from('profiles')
          .select(profileSelectBasic)
          .eq('id', userData.user.id)
          .maybeSingle();
        return basic.data || null;
      }
      return null;
    }

    let profile = null;
    if (url && svc) {
      const adminClient = createClient(url, svc, { auth: { persistSession: false } });
      profile = await loadProfile(adminClient);
    }

    // Fallback: read own profile via user JWT + RLS (works when service_role is missing).
    if (!profile) {
      profile = await loadProfile(createUserClient(jwt));
    }

    // Last resort: never elevate from JWT metadata. User Management owns role/modules.
    if (!profile && userData.user) {
      profile = {
        id: userData.user.id,
        email: userData.user.email || null,
        role: 'executive',
        team: null,
        allowed_modules: [],
        allowed_sub_modules: [],
        module_access_pending: true,
        employee_code: null,
        is_active: true,
      };
    }

    if (profile && profile.is_active === false) {
      throw new HttpError(403, 'Your account is inactive. Contact your administrator.');
    }

    return { jwt, user: userData.user, profile };
  }

  function middleware(checkFn) {
    return async (req, res, next) => {
      try {
        const ctx = await loadAuthContext(req);
        req.auth = ctx;
        req.user = ctx.user;
        req.profile = ctx.profile;
        if (checkFn && !checkFn(ctx)) {
          const message = !ctx.profile
            ? 'Could not load your profile on the API server. Add a valid SUPABASE_SERVICE_ROLE_KEY matching SUPABASE_URL to .env.server (or ensure profiles RLS allows reading your own row), then restart the API.'
            : 'You do not have access to this API.';
          return res.status(403).json({ error: 'Forbidden.', message });
        }
        return next();
      } catch (err) {
        const status = Number(err?.status) || 401;
        return res.status(status).json({
          error: err?.message || 'Unauthorized.',
          message: err?.message || 'Unauthorized.',
        });
      }
    };
  }

  function isAdmin(ctx) {
    return ADMIN_ROLES.has(normalizeErpRole(ctx.profile?.role));
  }

  function hasHrAccess(ctx) {
    if (isAdmin(ctx)) return true;
    if (HR_TEAMS.has(normalizeErpModuleKey(ctx.profile?.team))) return true;
    if (hasModule(moduleListLower(ctx.profile?.allowed_modules), HR_MODULES)) return true;
    return hasSubModuleFor(ctx, 'hr') || hasSubModuleFor(ctx, 'admin') || hasSubModuleFor(ctx, 'payroll');
  }

  /** Matches SQL `current_user_has_attendance_admin_access()` for raw attendance / eTime sync. */
  function hasAttendanceAdminAccess(ctx) {
    if (isAdmin(ctx)) return true;
    if (HR_TEAMS.has(normalizeErpModuleKey(ctx.profile?.team))) return true;
    return (
      canAccessModule(ctx, 'admin') ||
      canAccessModule(ctx, 'hr') ||
      canAccessModule(ctx, 'payroll')
    );
  }

  function hasBillingAccess(ctx) {
    if (isAdmin(ctx)) return true;
    const role = normalizeErpRole(ctx.profile?.role);
    if (BILLING_ROLES.has(role)) return true;
    // Employee Master stores "Commercial"; RLS/UI map that to commercialMt — match case-insensitively.
    const team = String(ctx.profile?.team || '').trim().toLowerCase();
    if (BILLING_TEAMS.has(team) || BILLING_TEAMS.has(normalizeErpModuleKey(team))) return true;
    const modules = parseModules(ctx.profile?.allowed_modules).map((m) => m.toLowerCase());
    if (hasModule(modules, BILLING_MODULES)) return true;
    const subModules = parseModules(ctx.profile?.allowed_sub_modules).map((m) => m.toLowerCase());
    return subModules.some((s) => BILLING_SUB_MODULE_PREFIXES.some((prefix) => s.startsWith(prefix)));
  }

  /** audience: 'client' | 'inhouse'. Full module / team / Admin → both; else matching sub-module. */
  function hasCrmOutreachAccess(ctx, audience = 'client') {
    if (isAdmin(ctx)) return true;
    const team = String(ctx.profile?.team || '').trim().toLowerCase();
    if (CRM_OUTREACH_TEAMS.has(team)) return true;
    const modules = parseModules(ctx.profile?.allowed_modules).map((m) => m.toLowerCase());
    if (hasModule(modules, CRM_OUTREACH_MODULES)) return true;
    const subs = subModulesLower(ctx);
    return subs.includes('crmoutreach.home') || subs.includes(`crmoutreach.${audience}`);
  }

  return {
    requireAuth: middleware(null),
    requireAdmin: middleware((ctx) => isAdmin(ctx)),
    requireHrOrAdmin: middleware((ctx) => hasHrAccess(ctx)),
    requireAttendanceAdmin: middleware((ctx) => hasAttendanceAdminAccess(ctx)),
    requireBillingAccess: middleware((ctx) => hasBillingAccess(ctx)),
    requireCrmOutreachAccess: middleware((ctx) => hasCrmOutreachAccess(ctx, 'client')),
    requireCrmInHouseMailAccess: middleware((ctx) => hasCrmOutreachAccess(ctx, 'inhouse')),
    requireSoftwareSubscriptionsR2: middleware((ctx) => hasSoftwareSubscriptionsR2Access(ctx)),
    requireItSupportR2: middleware((ctx) => hasItSupportR2Access(ctx)),
    requireFleetR2: middleware((ctx) => hasFleetR2Access(ctx)),
    requireHrCallingR2: middleware((ctx) => hasHrCallingR2Access(ctx)),
    requireAdminPoliciesR2: middleware((ctx) => hasAdminPoliciesR2Access(ctx)),
    requireCommercialPoR2: middleware((ctx) => hasCommercialPoR2Access(ctx) || hasBillingAccess(ctx)),
    requireMarketingExpoR2: middleware((ctx) => hasMarketingExpoR2Access(ctx)),
    requireFireTenderR2: middleware((ctx) => hasFireTenderR2Access(ctx)),
    requirePettyCashR2: middleware((ctx) => hasPettyCashR2Access(ctx)),
    requireIndusLmsAdmin: middleware((ctx) => hasIndusLmsAdminAccess(ctx)),
    requireIndusLmsLearner: middleware((ctx) => hasIndusLmsLearnerAccess(ctx)),
  };
}
