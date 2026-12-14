/**
 * P&L module: thin client over the finance.pnl_* backend (Phase 3).
 *
 * - Every write goes through a finance.pnl_* RPC with a request id. A request id is created once per
 *   user action and reused on retry, so a retry after a lost response replays the stored result
 *   instead of writing twice (server-side idempotency, finance.pnl_request_log).
 * - Only network failures are retried. Validation, permission, conflict and closed-month errors never are.
 * - Errors come back as a PnlError with a `kind` the screens can act on.
 *
 * Only finance.pnl_* objects are touched here; Site Ledger objects are never read or written.
 */

export const PNL_SCHEMA = "finance";

/** What a screen should do about an error. */
export const ERROR_KINDS = Object.freeze({
  validation: "validation", // PL400: fix the input (detail.field names it when known)
  forbidden: "forbidden", // PL403 / 42501: no permission
  not_found: "not_found", // PL404: gone, or not visible to this user
  conflict: "conflict", // PL409: someone else saved first; reload
  closed: "closed", // PL423: month is closed
  session_expired: "session_expired", // sign in again
  network: "network", // no response; safe to retry with the same request id
  unexpected: "unexpected",
});

const SQLSTATE_KIND = {
  PL400: ERROR_KINDS.validation,
  PL403: ERROR_KINDS.forbidden,
  PL404: ERROR_KINDS.not_found,
  PL409: ERROR_KINDS.conflict,
  PL423: ERROR_KINDS.closed,
  "42501": ERROR_KINDS.forbidden,
  "22P02": ERROR_KINDS.validation, // invalid text representation (e.g. bad uuid)
  "23505": ERROR_KINDS.conflict,
  "23514": ERROR_KINDS.validation,
};

const FRIENDLY = {
  forbidden: "You do not have permission to do this.",
  session_expired: "Your session has expired. Please sign in again.",
  network: "Could not reach the server. Check your connection and try again.",
  unexpected: "Something went wrong. Please try again.",
};

export class PnlError extends Error {
  constructor({ kind, code = null, message, detail = null, operation = null, requestId = null, cause = null }) {
    super(message);
    this.name = "PnlError";
    this.kind = kind;
    this.code = code;
    this.detail = detail;
    this.field = detail && typeof detail === "object" ? detail.field || null : null;
    this.operation = operation;
    this.requestId = requestId;
    this.cause = cause;
  }
}

function parseDetail(details) {
  if (!details) return null;
  if (typeof details === "object") return details;
  try {
    return JSON.parse(details);
  } catch {
    return { text: String(details) };
  }
}

function isNetworkError(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  return (
    err.name === "TypeError" ||
    err.name === "AbortError" ||
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("load failed") ||
    msg.includes("fetch failed")
  );
}

function isSessionError(err) {
  const code = String(err?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return code === "PGRST301" || code === "PGRST302" || msg.includes("jwt expired") || msg.includes("invalid jwt") || err?.status === 401;
}

/** Turn a Supabase / PostgREST / fetch error into a PnlError. */
export function toPnlError(err, { operation = null, requestId = null } = {}) {
  if (err instanceof PnlError) return err;
  const code = err?.code ? String(err.code) : null;
  let kind = (code && SQLSTATE_KIND[code]) || null;
  if (!kind && isSessionError(err)) kind = ERROR_KINDS.session_expired;
  if (!kind && !code && isNetworkError(err)) kind = ERROR_KINDS.network;
  if (!kind) kind = ERROR_KINDS.unexpected;
  // Messages raised by the P&L functions are written for users; other messages are not shown as-is.
  const ownMessage = code && code.startsWith("PL") && err?.message;
  const message = ownMessage || (kind === ERROR_KINDS.validation && err?.message) || FRIENDLY[kind] || FRIENDLY.unexpected;
  return new PnlError({ kind, code, message, detail: parseDetail(err?.details), operation, requestId, cause: err });
}

export function newRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // RFC 4122 v4 fallback
  const b = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} supabase  a supabase-js client (or anything with .schema(name).rpc / .from)
 * @param {object} [opts]
 * @param {number} [opts.retries=2]       extra attempts after a network failure (writes reuse the request id)
 * @param {number} [opts.retryDelayMs=400]
 * @param {boolean} [opts.reportErrors=true]  send unexpected errors to finance.pnl_client_errors (best effort)
 */
/**
 * Writes whose every attempt failed with a network error, per Supabase client: identical call
 * (function + arguments) → its request id. When the user clicks Save again with the same entries,
 * the same id is sent, so a save that did reach the database replays instead of running twice
 * (a duplicate spread, for example). Any other outcome forgets the id.
 */
const unsettledWrites = new WeakMap();
const UNSETTLED_MAX = 50;
const stableJson = (v) => (v && typeof v === "object"
  ? (Array.isArray(v) ? `[${v.map(stableJson).join(",")}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`)
  : JSON.stringify(v ?? null));

export function createPnlClient(supabase, { retries = 2, retryDelayMs = 400, reportErrors = true } = {}) {
  if (!supabase) throw new Error("createPnlClient: a Supabase client is required");
  const db = () => supabase.schema(PNL_SCHEMA);
  if (!unsettledWrites.has(supabase)) unsettledWrites.set(supabase, new Map());
  const unsettled = unsettledWrites.get(supabase);

  async function report(error, context) {
    if (!reportErrors) return;
    if (![ERROR_KINDS.unexpected].includes(error.kind)) return;
    try {
      await db().rpc("pnl_log_client_error", {
        p_operation: String(error.operation || "unknown").slice(0, 100),
        p_error_code: error.code,
        p_message: String(error.cause?.message || error.message).slice(0, 2000),
        p_request_id: error.requestId,
        p_context: context || {},
      });
    } catch {
      /* never let error reporting break the screen */
    }
  }

  async function withRetry(operation, requestId, run) {
    let attempt = 0;
    for (;;) {
      let res;
      try {
        res = await run();
      } catch (thrown) {
        res = { data: null, error: thrown };
      }
      if (!res.error) return res.data;
      const error = toPnlError(res.error, { operation, requestId });
      if (error.kind === ERROR_KINDS.network && attempt < retries) {
        attempt += 1;
        await sleep(retryDelayMs * attempt);
        continue;
      }
      await report(error, { attempt });
      throw error;
    }
  }

  return {
    /** Read-only function (no request id). */
    async call(fn, args = {}) {
      return withRetry(fn, null, () => db().rpc(fn, args));
    },

    /**
     * Write function. `args` must not include p_request_id; it is added here.
     * Pass `requestId` to tie several attempts of the same user action together.
     */
    async write(fn, args = {}, { requestId } = {}) {
      const key = `${fn}:${stableJson(args)}`;
      const id = requestId || unsettled.get(key) || newRequestId();
      try {
        const data = await withRetry(fn, id, () => db().rpc(fn, { p_request_id: id, ...args }));
        unsettled.delete(key);
        return data;
      } catch (e) {
        if (e?.kind === ERROR_KINDS.network) {
          unsettled.delete(key);
          unsettled.set(key, id);
          if (unsettled.size > UNSETTLED_MAX) unsettled.delete(unsettled.keys().next().value);
        } else {
          unsettled.delete(key);
        }
        throw e;
      }
    },

    /**
     * Read rows from a finance.pnl_* table or view. RLS decides what the user sees.
     * build(query) may add filters / order (supabase-js query builder).
     */
    async select(relation, columns = "*", build = (q) => q) {
      if (!/^pnl_[a-z_]+$/.test(relation)) throw new Error(`Not a P&L relation: ${relation}`);
      return withRetry(`select:${relation}`, null, () => build(db().from(relation).select(columns)));
    },

    /**
     * Every row of a finance.pnl_* table or view, fetched in pages with .range() so the server's
     * row limit (PostgREST max-rows) can never cut a result short. build(query) MUST give a total
     * order (end with a unique column) or pages could overlap. Stops at the first empty page.
     */
    async selectAll(relation, columns = "*", build = (q) => q, { pageSize = 1000 } = {}) {
      if (!/^pnl_[a-z_]+$/.test(relation)) throw new Error(`Not a P&L relation: ${relation}`);
      const out = [];
      for (let from = 0; ; ) {
        const page = await withRetry(`select:${relation}`, null, () =>
          build(db().from(relation).select(columns)).range(from, from + pageSize - 1));
        if (!page || !page.length) return out;
        out.push(...page);
        from += page.length;
      }
    },
  };
}
