import {
  getSupabaseProjectRefFromUrl,
  getSupabaseProjectRefFromJwt,
  getSupabaseAnonKey,
  getSupabaseUrl,
  sessionMatchesConfiguredProject,
} from './supabaseConfig';

const REFRESH_SESSION_TIMEOUT_MS = 15000;

/** Supabase auth storage key — must match `storageKey` in supabase.js */
export const SUPABASE_AUTH_STORAGE_KEY = 'supabase.auth.token';

const DIRECT_SIGN_IN_TIMEOUT_MS = 20000;

/**
 * In-memory copy of the last known session. supabase-js _removeSession() can wipe
 * localStorage on GET /auth/v1/user 403 (session_id claim) even when the JWT is
 * still valid for REST — this backup lets us restore instead of logging the user out.
 */
let memoryAuthSession = null;

function rememberAuthSession(session) {
  if (session?.access_token || session?.refresh_token) {
    memoryAuthSession = session;
  }
  return session;
}

/** Save GoTrue token response to localStorage (format read by supabase-js + our cache helpers). */
export function persistAuthSession(tokenResponse) {
  if (!tokenResponse?.access_token || !tokenResponse?.user) return null;
  const expiresAt =
    tokenResponse.expires_at ??
    Math.floor(Date.now() / 1000) + Number(tokenResponse.expires_in || 3600);
  const session = {
    access_token: tokenResponse.access_token,
    refresh_token: tokenResponse.refresh_token ?? '',
    expires_in: tokenResponse.expires_in,
    expires_at: expiresAt,
    token_type: tokenResponse.token_type || 'bearer',
    user: tokenResponse.user,
  };
  rememberAuthSession(session);
  try {
    localStorage.setItem(
      SUPABASE_AUTH_STORAGE_KEY,
      JSON.stringify({ ...session, currentSession: session })
    );
  } catch {
    return session;
  }
  resetSupabaseSessionHydration();
  markSupabaseSessionHydrated();
  return session;
}

/**
 * Login via GoTrue REST API directly — bypasses supabase-js auth lock that hangs production login.
 */
export async function directSignInWithPassword(email, password) {
  const supabaseUrl = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!supabaseUrl || !anonKey) {
    return {
      data: { session: null, user: null },
      error: { message: 'Supabase is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.' },
    };
  }

  const base = supabaseUrl.replace(/\/+$/, '');
  const url = `${base}/auth/v1/token?grant_type=password`;
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), DIRECT_SIGN_IN_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: String(email || '').trim().toLowerCase(), password }),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg =
        body.error_description ||
        body.msg ||
        body.message ||
        body.error ||
        `Login failed (HTTP ${res.status})`;
      return { data: { session: null, user: null }, error: { message: msg } };
    }
    const session = persistAuthSession(body);
    if (!session) {
      return { data: { session: null, user: null }, error: { message: 'Login succeeded but session could not be saved.' } };
    }
    return { data: { session, user: session.user }, error: null };
  } catch (err) {
    const msg =
      err?.name === 'AbortError'
        ? 'Login timed out. Check internet/VPN or confirm Supabase production project is active.'
        : err?.message || String(err);
    return { data: { session: null, user: null }, error: { message: msg } };
  } finally {
    clearTimeout(tid);
  }
}

/** Web Locks name shared by every tab of this origin for refresh-token rotation. */
const AUTH_REFRESH_LOCK_NAME = 'erp-supabase-auth-refresh';

let refreshInFlight = null;

/**
 * Run fn while holding a lock shared by all tabs. Refresh tokens are single-use: when two
 * tabs (or two code paths) post the same refresh token, GoTrue answers the late one with
 * 400 "Invalid Refresh Token: Already Used" and may revoke the whole session.
 * fn must not throw.
 */
function withCrossTabRefreshLock(fn) {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(AUTH_REFRESH_LOCK_NAME, { mode: 'exclusive' }, fn);
  }
  return fn();
}

/** Last refresh failure, for diagnostics in save errors. */
let lastRefreshFailure = null;

export function getLastAuthRefreshFailure() {
  return lastRefreshFailure;
}

/**
 * Refresh access token via GoTrue REST (works when supabase-js session is not hydrated).
 * Single-flight in this tab and serialized across tabs; when another tab has already
 * rotated the token, its session is reused instead of posting a spent refresh token.
 * @returns {Promise<object|null>} Updated session or null
 */
export function refreshCachedAccessToken() {
  if (refreshInFlight) return refreshInFlight;
  const startingRefreshToken = readCachedRefreshToken();
  refreshInFlight = Promise.resolve()
    .then(() => withCrossTabRefreshLock(() => refreshCachedAccessTokenLocked(startingRefreshToken)))
    .catch(() => null)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

/** Session stored by someone else after we started, if it is usable. */
function rotatedSessionSince(refreshToken, minValiditySeconds = 0) {
  const latest = readCachedAuthSession();
  const latestToken = String(latest?.refresh_token || '').trim();
  if (!latestToken || latestToken === refreshToken) return null;
  if (!latest?.access_token || isCachedAccessTokenExpired(minValiditySeconds)) return null;
  return latest;
}

async function refreshCachedAccessTokenLocked(startingRefreshToken) {
  const session = readCachedAuthSession();
  const refreshToken = String(session?.refresh_token || '').trim();
  if (!refreshToken) return null;

  // Another tab refreshed while this one waited for the lock: reuse its tokens.
  if (startingRefreshToken && refreshToken !== startingRefreshToken) {
    const rotated = rotatedSessionSince(startingRefreshToken, 60);
    if (rotated) return rotated;
  }

  const supabaseUrl = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!supabaseUrl || !anonKey) return null;

  const base = supabaseUrl.replace(/\/+$/, '');
  const url = `${base}/auth/v1/token?grant_type=refresh_token`;
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), REFRESH_SESSION_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = body?.msg || body?.error_description || body?.error || `HTTP ${res.status}`;
      lastRefreshFailure = { status: res.status, message: String(errMsg), at: Date.now() };
      // Rotated by another tab or by supabase-js meanwhile: never wipe that newer session.
      const rotated = rotatedSessionSince(refreshToken, 0);
      if (rotated) return rotated;
      // Dead refresh token in localStorage — clear so supabase-js stops retrying.
      if (res.status === 400 && isInvalidRefreshTokenError(errMsg)) {
        console.warn(`[auth] Session refresh rejected (${res.status}): ${errMsg}. Signing out locally.`);
        clearSupabaseAuthStorage();
      }
      return null;
    }
    lastRefreshFailure = null;
    return persistAuthSession(body);
  } catch (err) {
    lastRefreshFailure = { status: 0, message: err?.name === 'AbortError' ? 'Session refresh timed out' : String(err?.message || err), at: Date.now() };
    return null;
  } finally {
    clearTimeout(tid);
  }
}

/** Refresh token from cached session (if any). */
export function readCachedRefreshToken() {
  try {
    const session = readCachedAuthSession();
    const token = String(session?.refresh_token || '').trim();
    return token || null;
  } catch {
    return null;
  }
}

export function hasCachedRefreshToken() {
  return Boolean(readCachedRefreshToken());
}

let ensureFreshInFlight = null;

/**
 * Keep the cached access JWT usable by refreshing when expired or near expiry.
 * Only clears local auth storage when refresh is impossible or fails while access is already expired.
 * @returns {Promise<object|null>} Fresh or existing session, or null if logged out
 */
export async function ensureFreshCachedSession(options = {}) {
  const { forceRefresh = false, refreshIfWithinSeconds = 120 } = options;
  if (typeof window === 'undefined') return null;
  if (clearSessionIfSupabaseProjectMismatch()) return null;

  const session = readCachedAuthSession();
  if (!session?.access_token && !session?.refresh_token) return null;

  if (
    !forceRefresh &&
    session?.access_token &&
    !isCachedAccessTokenExpired(refreshIfWithinSeconds)
  ) {
    return session;
  }

  if (!session?.refresh_token) {
    if (isCachedAccessTokenExpired(0)) {
      clearSupabaseAuthStorage();
      return null;
    }
    return session;
  }

  if (ensureFreshInFlight) return ensureFreshInFlight;

  ensureFreshInFlight = (async () => {
    try {
      const refreshed = await refreshCachedAccessToken();
      if (refreshed?.access_token) return refreshed;

      // Refresh failed — keep session only while access JWT is still valid.
      if (readCachedAccessToken() && !isCachedAccessTokenExpired(0)) {
        return readCachedAuthSession();
      }
      clearSupabaseAuthStorage();
      return null;
    } finally {
      ensureFreshInFlight = null;
    }
  })();

  return ensureFreshInFlight;
}

/** Thrown before a multi-step save starts when there is no usable sign-in session. */
export class AuthSessionExpiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthSessionExpiredError';
    this.code = 'AUTH_SESSION_EXPIRED';
  }
}

/**
 * Call before a save that writes several rows/files. Refreshes the JWT when it has less than
 * minValiditySeconds left so the whole save runs on one valid token, and throws (before any
 * write) when the session cannot be renewed — instead of sending the first writes as anon.
 */
export async function requireFreshSessionForWrite(minValiditySeconds = 600) {
  const session = await ensureFreshCachedSession({ refreshIfWithinSeconds: minValiditySeconds });
  if (session?.access_token && !isCachedAccessTokenExpired(60)) return session;
  const why = lastRefreshFailure?.message ? ` (${lastRefreshFailure.message})` : '';
  throw new AuthSessionExpiredError(
    `Your sign-in session has expired${why}. Nothing was saved. Sign in again, then save.`
  );
}

/** Read cached access token without a network round-trip. */
export function readCachedAccessToken() {
  try {
    const session = readCachedAuthSession();
    return session?.access_token ?? null;
  } catch {
    return null;
  }
}

/** Full cached session object from localStorage (no network). */
export function readCachedAuthSession() {
  try {
    const raw = localStorage.getItem(SUPABASE_AUTH_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const session = parsed?.currentSession ?? parsed?.session ?? null;
      if (session?.access_token || session?.refresh_token) {
        return rememberAuthSession(session);
      }
      if (parsed?.access_token || parsed?.refresh_token) {
        return rememberAuthSession(parsed);
      }
    }
  } catch {
    /* fall through to memory backup */
  }
  return memoryAuthSession;
}

/** True while AuthContext.signOut() is running — do not resurrect the session. */
let intentionalSignOut = false;

/** Re-write the in-memory session to localStorage after a spurious supabase-js sign-out. */
export function restoreAuthSessionToStorage() {
  if (intentionalSignOut) return null;
  const session = readCachedAuthSession();
  if (!session?.access_token && !session?.refresh_token) return null;
  try {
    localStorage.setItem(
      SUPABASE_AUTH_STORAGE_KEY,
      JSON.stringify({ ...session, currentSession: session })
    );
  } catch {
    /* ignore quota / private mode */
  }
  return session;
}

export function beginIntentionalSignOut() {
  intentionalSignOut = true;
  memoryAuthSession = null;
}

export function endIntentionalSignOut() {
  intentionalSignOut = false;
}

export function isIntentionalSignOut() {
  return intentionalSignOut;
}

const HYDRATE_SESSION_TIMEOUT_MS = 8000;

/**
 * Restore Supabase client JWT from localStorage (optional — REST uses applyCachedUserAuthHeader).
 * Never call this before signInWithPassword; it can block login via the auth lock.
 */
export async function hydrateSupabaseAuthFromCache(supabaseClient) {
  if (typeof window === 'undefined') return false;
  if (clearSessionIfSupabaseProjectMismatch()) return false;
  if (isCachedAccessTokenExpired()) {
    const refreshed = await ensureFreshCachedSession({ forceRefresh: true });
    if (!refreshed?.access_token) return false;
  }
  const session = readCachedAuthSession();
  if (!session?.access_token) return false;
  try {
    const setSessionPromise = supabaseClient.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token ?? '',
    });
    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Session hydrate timed out')), HYDRATE_SESSION_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([setSessionPromise, timeoutPromise]);
    if (error) {
      if (isInvalidRefreshTokenError(error.message)) {
        // Stale refresh token left in storage causes AuthApiError spam on every page load.
        // Clear and send the user through a clean sign-in.
        clearSupabaseAuthStorage();
        return false;
      }
      // GET /auth/v1/user 403 (session_id) must not drop a still-valid JWT.
      if (!isCachedAccessTokenExpired(0) && readCachedSessionUser()?.id) {
        restoreAuthSessionToStorage();
        return true;
      }
      return false;
    }
    return Boolean(data?.session?.access_token);
  } catch {
    return false;
  }
}

let sessionHydratePromise = null;

/** Clear after sign-out so the next login re-hydrates. */
export function resetSupabaseSessionHydration() {
  sessionHydratePromise = null;
}

/** Call after signInWithPassword/setSession so data fetches skip re-hydrate wait. */
export function markSupabaseSessionHydrated() {
  sessionHydratePromise = Promise.resolve(true);
}

/**
 * Background session sync — do NOT use in customFetch (blocks login).
 * Prefer readCachedAccessToken + Authorization header on REST calls.
 */
export function ensureSupabaseSessionHydrated(supabaseClient) {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (!readCachedAccessToken() && !hasCachedRefreshToken()) {
    return Promise.resolve(false);
  }
  if (!sessionHydratePromise) {
    sessionHydratePromise = (async () => {
      if (isCachedAccessTokenExpired()) {
        const fresh = await ensureFreshCachedSession({ forceRefresh: true });
        if (!fresh?.access_token) return false;
      }
      return hydrateSupabaseAuthFromCache(supabaseClient);
    })()
      .catch(() => false)
      .finally(() => {
        sessionHydratePromise = null;
      });
  }
  return sessionHydratePromise;
}

/**
 * Drop cached auth when switching staging ↔ production locally (prevents REST 401).
 * @returns {boolean} true if storage was cleared
 */
export function clearSessionIfSupabaseProjectMismatch() {
  const token = readCachedAccessToken();
  if (!token || sessionMatchesConfiguredProject(token)) return false;
  const configuredRef = getSupabaseProjectRefFromUrl();
  const sessionRef = getSupabaseProjectRefFromJwt(token);
  console.warn(
    `Clearing cached Supabase session: project "${sessionRef}" does not match configured "${configuredRef}".`
  );
  clearSupabaseAuthStorage();
  return true;
}

/**
 * True only for errors that mean the stored refresh token is gone or unusable.
 * Avoid broad matches like plain "JWT" or "refresh_token" in unrelated messages.
 */
export function isInvalidRefreshTokenError(message) {
  const msg = String(message || '').toLowerCase();
  return (
    msg.includes('invalid refresh token') ||
    msg.includes('refresh token not found') ||
    msg.includes('refresh_token_not_found') ||
    msg.includes('token_not_found') ||
    msg.includes('session from session_id claim') ||
    msg.includes('session_id claim in jwt does not exist') ||
    (msg.includes('refresh') &&
      msg.includes('token') &&
      (msg.includes('invalid') || msg.includes('not found') || msg.includes('revoked')))
  );
}

/** Network / timeout failures — session may still be valid locally. */
export function isTransientAuthError(message) {
  const msg = String(message || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network error') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('cannot reach supabase') ||
    msg.includes('aborterror') ||
    msg.includes('aborted')
  );
}

/** Profile/login-check failures that mean credentials are invalid, not a transient outage. */
export function isAuthCredentialError(message) {
  const msg = String(message || '').toLowerCase();
  return (
    isInvalidRefreshTokenError(message) ||
    msg === 'invalid token' ||
    msg.includes('invalid or expired session') ||
    msg.includes('missing authorization') ||
    msg === 'not signed in'
  );
}

/** Read cached session user from localStorage without a network round-trip. */
export function readCachedSessionUser() {
  try {
    const session = readCachedAuthSession();
    return session?.user ?? null;
  } catch {
    return null;
  }
}

/** Unix seconds when the cached access JWT expires, or null if unknown / missing. */
export function getCachedAccessTokenExpiresAt() {
  const token = readCachedAccessToken();
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad) b64 += '='.repeat(4 - pad);
    const payload = JSON.parse(atob(b64));
    const exp = Number(payload?.exp);
    return Number.isFinite(exp) ? exp : null;
  } catch {
    return null;
  }
}

/** True when cached access JWT is missing or past expiry (skip network refresh on boot). */
export function isCachedAccessTokenExpired(skewSeconds = 60) {
  const token = readCachedAccessToken();
  if (!token) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad) b64 += '='.repeat(4 - pad);
    const payload = JSON.parse(atob(b64));
    const exp = payload?.exp;
    if (!exp) return false;
    return Date.now() / 1000 >= exp - skewSeconds;
  } catch {
    return true;
  }
}

export function clearSupabaseAuthStorage() {
  try {
    memoryAuthSession = null;
    resetSupabaseSessionHydration();
    clearCachedProfileRow();
    Object.keys(localStorage).forEach((key) => {
      if (key.includes('supabase') || key.includes('sb-')) {
        localStorage.removeItem(key);
      }
    });
  } catch {
    /* ignore */
  }
}

const PROFILE_CACHE_KEY = 'erp.auth.profile';

/** Last known profiles row — instant correct sidebar on page refresh. */
export function readCachedProfileRow(userId) {
  if (!userId) return null;
  try {
    const raw = sessionStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.id !== userId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCachedModuleList(raw) {
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function isPendingEmptyCacheStub(profile) {
  const mods = parseCachedModuleList(profile?.allowed_modules);
  const subs = parseCachedModuleList(profile?.allowed_sub_modules);
  const team = String(profile?.team || "").trim();
  const role = String(profile?.role || "").trim().toLowerCase().replace(/\s+/g, "_");
  const isSuper = role === "super_admin" || role === "superadmin" || role === "super_admin_pro" || role === "superadmin_pro";
  return (
    profile?.module_access_pending === true &&
    !mods.length &&
    !subs.length &&
    !team &&
    !isSuper
  );
}

export function writeCachedProfileRow(profile) {
  if (!profile?.id) return;
  try {
    const existing = readCachedProfileRow(profile.id);
    if (existing && isPendingEmptyCacheStub(profile) && !isPendingEmptyCacheStub(existing)) {
      return;
    }
    sessionStorage.setItem(
      PROFILE_CACHE_KEY,
      JSON.stringify({
        id: profile.id,
        email: profile.email ?? null,
        username: profile.username ?? null,
        team: profile.team ?? null,
        role: profile.role ?? null,
        allowed_modules: parseCachedModuleList(profile.allowed_modules),
        allowed_sub_modules: parseCachedModuleList(profile.allowed_sub_modules),
        employee_code: profile.employee_code ?? null,
        module_access_pending: profile.module_access_pending === true,
        is_active: profile.is_active !== false,
      })
    );
  } catch {
    /* ignore */
  }
}

export function clearCachedProfileRow() {
  try {
    sessionStorage.removeItem(PROFILE_CACHE_KEY);
  } catch {
    /* ignore */
  }
}
