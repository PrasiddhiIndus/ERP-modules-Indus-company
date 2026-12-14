/**
 * Minimal stand-in for the supabase-js client, backed by PGlite with the real P&L migrations.
 * Supports what src/pages/finance/pl-redesign/api uses: schema(name).rpc(fn, args) and
 * schema(name).from(rel).select(cols).eq/in/gte/lte/order/limit/range, awaited as { data, error }.
 * Like PostgREST, a select never returns more than `maxRows` rows (option, default 1000).
 * Every call runs as `uid` (role authenticated, RLS on), like a signed-in browser.
 *
 * Fault injection: adapter.failNext(fn, 'before' | 'after') makes the next call to fn throw a
 * network-style TypeError, either before it reaches the database or after it committed (lost response);
 * 'error' makes it return an unexpected database error instead. Selects are named `select:<relation>`.
 */
import { asUser } from './financePnlDb.js';

const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`bad identifier ${s}`);
  return s;
};

function toParam(v) {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return `{${v.map((x) => `"${String(x).replace(/"/g, '\\"')}"`).join(',')}}`;
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

/** PostgREST sends date / timestamp columns as strings; PGlite gives Date objects. Match PostgREST. */
const DATE_OID = 1082;
const pad = (x) => String(x).padStart(2, '0');
function asPostgrest(res) {
  const dateCols = (res.fields || []).filter((f) => f.dataTypeID === DATE_OID).map((f) => f.name);
  return res.rows.map((row) => {
    const out = { ...row };
    for (const [k, v] of Object.entries(out)) {
      if (!(v instanceof Date)) continue;
      out[k] = dateCols.includes(k)
        ? `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
        : v.toISOString();
    }
    return out;
  });
}

function toSupabaseError(err) {
  return { code: err.code || null, message: err.message, details: err.detail || null, hint: err.hint || null };
}

export function pgliteSupabase(db, uid, { maxRows = 1000 } = {}) {
  const faults = [];
  const calls = [];
  const takeFault = (name) => {
    const i = faults.findIndex((f) => f.name === name);
    return i >= 0 ? faults.splice(i, 1)[0] : null;
  };
  const network = () => Object.assign(new TypeError('Failed to fetch'), {});

  function rpc(schema, fn, args = {}) {
    return (async () => {
      calls.push({ fn, args });
      const fault = takeFault(fn);
      if (fault?.when === 'before') return { data: null, error: network() };
      if (fault?.when === 'error') return { data: null, error: { code: 'XX000', message: 'injected failure' } };
      const keys = Object.keys(args);
      const sql = `SELECT ${ident(schema)}.${ident(fn)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')}) AS r`;
      try {
        const res = await asUser(db, adapter.uid, sql, keys.map((k) => toParam(args[k])));
        if (fault?.when === 'after') return { data: null, error: network() };
        let data = res.rows[0]?.r ?? null;
        // set-returning functions come back as composite text; re-query as a table
        if (fn === 'pnl_list_access') {
          data = (await asUser(db, adapter.uid, `SELECT * FROM ${ident(schema)}.${ident(fn)}()`)).rows;
        }
        return { data, error: null };
      } catch (err) {
        return { data: null, error: toSupabaseError(err) };
      }
    })();
  }

  function from(schema, rel) {
    const where = [];
    const params = [];
    const order = [];
    let limit = null;
    let offset = 0;
    let cols = '*';
    const q = {
      select(c = '*') {
        cols = c === '*' ? '*' : c.split(',').map((x) => ident(x.trim())).join(', ');
        return q;
      },
      eq(col, v) {
        params.push(toParam(v));
        where.push(`${ident(col)} = $${params.length}`);
        return q;
      },
      gte(col, v) {
        params.push(toParam(v));
        where.push(`${ident(col)} >= $${params.length}`);
        return q;
      },
      lte(col, v) {
        params.push(toParam(v));
        where.push(`${ident(col)} <= $${params.length}`);
        return q;
      },
      in(col, vs) {
        if (!vs.length) {
          where.push('false');
          return q;
        }
        const ph = vs.map((v) => {
          params.push(toParam(v));
          return `$${params.length}`;
        });
        where.push(`${ident(col)} IN (${ph.join(', ')})`);
        return q;
      },
      order(col, { ascending = true } = {}) {
        order.push(`${ident(col)} ${ascending ? 'ASC' : 'DESC'}`);
        return q;
      },
      limit(n) {
        limit = Number(n);
        return q;
      },
      range(a, b) {
        offset = Number(a);
        limit = Number(b) - Number(a) + 1;
        return q;
      },
      then(resolve, reject) {
        const sql = `SELECT ${cols} FROM ${ident(schema)}.${ident(rel)}`
          + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
          + (order.length ? ` ORDER BY ${order.join(', ')}` : '')
          + ` LIMIT ${Math.min(limit ?? maxRows, maxRows)}`
          + (offset ? ` OFFSET ${offset}` : '');
        calls.push({ select: rel });
        const fault = takeFault(`select:${rel}`);
        if (fault?.when === 'error') return Promise.resolve({ data: null, error: { code: 'XX000', message: 'injected failure' } }).then(resolve, reject);
        if (fault) return Promise.resolve({ data: null, error: network() }).then(resolve, reject);
        return asUser(db, adapter.uid, sql, params)
          .then((res) => ({ data: asPostgrest(res), error: null }), (err) => ({ data: null, error: toSupabaseError(err) }))
          .then(resolve, reject);
      },
    };
    return q;
  }

  const adapter = {
    uid,
    calls,
    failNext(name, when = 'before') {
      faults.push({ name, when });
    },
    schema(schema) {
      return { rpc: (fn, args) => rpc(schema, fn, args), from: (rel) => from(schema, rel) };
    },
  };
  return adapter;
}
