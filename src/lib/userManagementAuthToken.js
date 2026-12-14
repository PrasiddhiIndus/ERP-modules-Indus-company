import {
  ensureFreshCachedSession,
  hydrateSupabaseAuthFromCache,
  isCachedAccessTokenExpired,
  readCachedAccessToken,
} from './authSessionUtils';

/**
 * Access token for Node API routes (e-invoice, admin APIs, R2 uploads).
 * Refreshes via the shared single-flight GoTrue refresh when the cached JWT is expired or
 * stale. Parallel callers (e.g. three PO document uploads) share one refresh instead of each
 * posting the same single-use refresh token.
 *
 * forceRefresh: the server rejected `rejectedToken`; refresh unless the stored token has
 * already changed since then (another caller refreshed it).
 */
export async function getAdminApiAccessToken(supabase, options = {}) {
  const { forceRefresh = false, rejectedToken = null } = options;

  const cachedBefore = readCachedAccessToken();
  if (forceRefresh && rejectedToken && cachedBefore && cachedBefore !== rejectedToken && !isCachedAccessTokenExpired(0)) {
    return cachedBefore;
  }
  if (!forceRefresh && cachedBefore && !isCachedAccessTokenExpired()) {
    return cachedBefore;
  }

  const fresh = await ensureFreshCachedSession({ forceRefresh, refreshIfWithinSeconds: 120 });
  if (fresh?.access_token && !isCachedAccessTokenExpired(0)) {
    return fresh.access_token;
  }

  // Keep a still-valid JWT. supabase.auth.refreshSession() can revoke the live
  // session when its in-memory refresh token is stale (403 session_id → logout).
  const stillValid = readCachedAccessToken();
  if (stillValid && !isCachedAccessTokenExpired(0)) {
    return stillValid;
  }

  try {
    const cached = readCachedAccessToken();
    if (cached) {
      await hydrateSupabaseAuthFromCache(supabase);
    }
    const { data: sess } = await supabase.auth.getSession();
    if (sess?.session?.access_token) {
      return sess.session.access_token;
    }
  } catch {
    /* fall through */
  }

  const cached = readCachedAccessToken();
  if (cached && !isCachedAccessTokenExpired()) {
    return cached;
  }

  return null;
}
