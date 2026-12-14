/**
 * Session refresh: one refresh per rotation (tab + cross-tab lock), a refresh rejected because
 * another tab already rotated the token never signs the user out, and writes refuse to start
 * without a usable session.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../src/lib/supabaseConfig', () => ({
  getSupabaseUrl: () => 'https://proj.supabase.co',
  getSupabaseAnonKey: () => 'anon-key',
  getSupabaseProjectRefFromUrl: () => 'proj',
  getSupabaseProjectRefFromJwt: () => 'proj',
  sessionMatchesConfiguredProject: () => true,
}));

const KEY = 'supabase.auth.token';

function jwt(expInSeconds, tag = 'a') {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256' })}.${b64({ sub: 'u1', exp: Math.floor(Date.now() / 1000) + expInSeconds, tag })}.sig`;
}

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    _map: m,
  };
}

function storeSession(access, refresh) {
  const s = { access_token: access, refresh_token: refresh, expires_at: 0, user: { id: 'u1' } };
  localStorage.setItem(KEY, JSON.stringify({ ...s, currentSession: s }));
}

/** Minimal Web Locks: exclusive, FIFO. */
function fakeLocks() {
  let tail = Promise.resolve();
  return {
    request: (_name, _opts, fn) => {
      const run = tail.then(() => fn());
      tail = run.catch(() => {});
      return run;
    },
  };
}

let mod;
beforeEach(async () => {
  vi.resetModules();
  const ls = memoryStorage();
  // Object.keys(localStorage) is used by clearSupabaseAuthStorage.
  const lsProxy = new Proxy(ls, { ownKeys: () => [...ls._map.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
  vi.stubGlobal('localStorage', lsProxy);
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('window', {});
  vi.stubGlobal('navigator', { locks: fakeLocks() });
  mod = await import('../src/lib/authSessionUtils.js');
});

describe('refresh coordination', () => {
  it('parallel callers share one refresh request', async () => {
    storeSession(jwt(30), 'r1');
    const fetchMock = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ access_token: jwt(3600, 'b'), refresh_token: 'r2', expires_in: 3600, user: { id: 'u1' } }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { getAdminApiAccessToken } = await import('../src/lib/userManagementAuthToken.js');
    const results = await Promise.all([
      mod.refreshCachedAccessToken(),
      mod.ensureFreshCachedSession({ forceRefresh: true }),
      getAdminApiAccessToken({ auth: {} }, { forceRefresh: true }),
      getAdminApiAccessToken({ auth: {} }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).refresh_token).toBe('r1');
    expect(mod.readCachedRefreshToken()).toBe('r2');
    expect(results.every(Boolean)).toBe(true);
  });

  it('a rejected refresh does not sign out when another tab already rotated the token', async () => {
    storeSession(jwt(30), 'r1');
    const rotatedAccess = jwt(3600, 'other-tab');
    vi.stubGlobal('fetch', vi.fn(async () => {
      // Another tab won the race and stored r2 while this request was in flight.
      storeSession(rotatedAccess, 'r2');
      return new Response(JSON.stringify({ error_description: 'Invalid Refresh Token: Already Used' }), { status: 400 });
    }));
    const s = await mod.refreshCachedAccessToken();
    expect(s?.access_token).toBe(rotatedAccess);
    expect(mod.readCachedRefreshToken()).toBe('r2');
  });

  it('a caller that waited on the lock reuses the rotated session instead of posting the spent token', async () => {
    storeSession(jwt(30), 'r1');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    // Simulate: this tab read r1, then another tab rotated before our turn in the lock.
    const locks = { request: async (_n, _o, fn) => { storeSession(jwt(3600, 'other'), 'r2'); return fn(); } };
    vi.stubGlobal('navigator', { locks });
    const s = await mod.refreshCachedAccessToken();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(s?.refresh_token).toBe('r2');
  });

  it('a genuinely dead refresh token clears the local session', async () => {
    storeSession(jwt(-10), 'dead');
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error_description: 'Invalid Refresh Token: Refresh Token Not Found' }), { status: 400 })));
    expect(await mod.refreshCachedAccessToken()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(mod.getLastAuthRefreshFailure()?.status).toBe(400);
  });
});

describe('requireFreshSessionForWrite', () => {
  it('throws before any write when there is no session', async () => {
    vi.stubGlobal('fetch', vi.fn());
    await expect(mod.requireFreshSessionForWrite(600)).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
  });

  it('renews a token that would expire during the save', async () => {
    storeSession(jwt(120), 'r1');
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ access_token: jwt(3600, 'new'), refresh_token: 'r2', expires_in: 3600, user: { id: 'u1' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const s = await mod.requireFreshSessionForWrite(600);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(s.refresh_token).toBe('r2');
  });

  it('keeps a long-lived token without a network call', async () => {
    storeSession(jwt(3600), 'r1');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await mod.requireFreshSessionForWrite(600);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
