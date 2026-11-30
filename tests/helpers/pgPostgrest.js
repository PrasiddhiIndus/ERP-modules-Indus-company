/**
 * Tiny supabase-js look-alike over PGlite — just enough of the PostgREST query builder for
 * src/pages/finance/api/siteLedgerStore.js. Every request runs in its own transaction as the
 * `authenticated` role with auth.uid() = the given user, so grants, RLS, triggers and RPCs are
 * the real ones from the migrations.
 */
import { lit } from './financePlDb.js';

const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

function valueSql(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object') return lit(JSON.stringify(v));
  return lit(v);
}

function rpcArgSql(name, v) {
  if (Array.isArray(v) && /_remove$|_ids$|_heads$/.test(name)) {
    const items = v.map((x) => `"${String(x).replace(/"/g, '\\"')}"`).join(',');
    return `${lit(`{${items}}`)}`;
  }
  if (v !== null && typeof v === 'object') return `${lit(JSON.stringify(v))}::jsonb`;
  return valueSql(v);
}

export function createPgSupabase(db, uid, { email = null, onRequest = null } = {}) {
  let queue = Promise.resolve();
  /** Test switches: the next RPC fails BEFORE reaching the database, or commits and then "loses" its response. */
  const faults = { failNextRpc: false, loseNextRpcResponse: false };
  async function run(sql) {
    const job = queue.then(async () => {
      onRequest?.(sql);
      await db.exec(`BEGIN;
        SELECT set_config('test.uid', ${lit(uid)}, true);
        SELECT set_config('test.email', ${lit(email || `${String(uid).slice(-4)}@test.local`)}, true);
        SET LOCAL ROLE authenticated;`);
      try {
        const res = await db.query(sql);
        await db.exec('COMMIT;');
        return { res, error: null };
      } catch (err) {
        await db.exec('ROLLBACK;');
        return { res: null, error: { message: err.message, code: err.code || null } };
      }
    });
    queue = job.catch(() => {});
    return job;
  }

  class Query {
    constructor(schema, table) {
      this.schema = schema;
      this.table = table;
      this.op = 'select';
      this.cols = '*';
      this.where = [];
      this.orders = [];
      this.mode = 'many';
      this.countHead = false;
      this.returning = false;
      this.limit = null;
      this.offset = null;
      this.headers = new Headers();
    }
    get fq() { return `${ident(this.schema)}.${ident(this.table)}`; }
    select(cols = '*', opts = {}) {
      if (this.op === 'select') {
        this.cols = cols || '*';
        if (opts?.head) this.countHead = true;
      } else {
        this.returning = cols || '*';
      }
      return this;
    }
    eq(c, v) { this.where.push(`${ident(c)} = ${valueSql(v)}`); return this; }
    in(c, vals) {
      this.where.push(vals.length ? `${ident(c)}::text IN (${vals.map((v) => lit(String(v))).join(',')})` : 'false');
      return this;
    }
    order(c, opts = {}) { this.orders.push(`${ident(c)} ${opts.ascending === false ? 'DESC' : 'ASC'}`); return this; }
    range(from, to) { this.offset = from; this.limit = to - from + 1; return this; }
    single() { this.mode = 'single'; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }
    insert(rows) { this.op = 'insert'; this.rows = Array.isArray(rows) ? rows : [rows]; return this; }
    upsert(rows, opts = {}) {
      this.op = 'upsert';
      this.rows = Array.isArray(rows) ? rows : [rows];
      this.conflict = (opts.onConflict || 'id').split(',').map((s) => s.trim());
      return this;
    }
    update(patch) { this.op = 'update'; this.patch = patch; return this; }
    delete() { this.op = 'delete'; return this; }
    setHeader(k, v) { this.headers.set(k, v); return this; }
    whereSql() { return this.where.length ? ` WHERE ${this.where.join(' AND ')}` : ''; }
    sql() {
      const ret = this.returning ? ` RETURNING ${this.returning}` : '';
      if (this.op === 'select') {
        if (this.countHead) return `SELECT count(*)::int AS n FROM ${this.fq}${this.whereSql()}`;
        const order = this.orders.length ? ` ORDER BY ${this.orders.join(', ')}` : '';
        const lim = this.limit != null ? ` LIMIT ${this.limit} OFFSET ${this.offset || 0}` : '';
        return `SELECT ${this.cols} FROM ${this.fq}${this.whereSql()}${order}${lim}`;
      }
      if (this.op === 'insert' || this.op === 'upsert') {
        const cols = [...new Set(this.rows.flatMap((r) => Object.keys(r)))];
        const values = this.rows.map((r) => `(${cols.map((c) => (c in r ? valueSql(r[c]) : 'DEFAULT')).join(', ')})`).join(', ');
        let sql = `INSERT INTO ${this.fq} (${cols.map(ident).join(', ')}) VALUES ${values}`;
        if (this.op === 'upsert') {
          const set = cols.filter((c) => !this.conflict.includes(c)).map((c) => `${ident(c)} = EXCLUDED.${ident(c)}`);
          sql += ` ON CONFLICT (${this.conflict.map(ident).join(', ')}) DO ${set.length ? `UPDATE SET ${set.join(', ')}` : 'NOTHING'}`;
        }
        return sql + ret;
      }
      if (this.op === 'update') {
        const set = Object.entries(this.patch).map(([c, v]) => `${ident(c)} = ${valueSql(v)}`).join(', ');
        return `UPDATE ${this.fq} SET ${set}${this.whereSql()}${ret}`;
      }
      return `DELETE FROM ${this.fq}${this.whereSql()}${ret}`;
    }
    async exec() {
      const { res, error } = await run(this.sql());
      if (error) return { data: null, error, count: null };
      if (this.countHead) return { data: null, error: null, count: res.rows[0].n };
      let data = this.op === 'select' || this.returning ? res.rows : null;
      if (this.mode === 'single') {
        if (!data || data.length !== 1) return { data: null, error: { message: `expected 1 row, got ${data?.length ?? 0}`, code: 'PGRST116' } };
        data = data[0];
      } else if (this.mode === 'maybe') {
        data = data?.[0] ?? null;
      }
      return { data, error: null, count: Array.isArray(data) ? data.length : null };
    }
    then(resolve, reject) { return this.exec().then(resolve, reject); }
  }

  class Rpc {
    constructor(schema, fn, args) { this.schema = schema; this.fn = fn; this.args = args || {}; this.headers = new Headers(); }
    setHeader(k, v) { this.headers.set(k, v); return this; }
    async exec() {
      if (faults.failNextRpc) {
        faults.failNextRpc = false;
        return { data: null, error: { message: "Failed to fetch", code: null } };
      }
      const params = Object.entries(this.args).map(([k, v]) => `${ident(k)} => ${rpcArgSql(k, v)}`).join(', ');
      const { res, error } = await run(`SELECT ${ident(this.schema)}.${ident(this.fn)}(${params}) AS r`);
      if (error) return { data: null, error };
      if (faults.loseNextRpcResponse) {
        faults.loseNextRpcResponse = false;
        return { data: null, error: { message: "Failed to fetch", code: null } };
      }
      return { data: res.rows[0].r, error: null };
    }
    then(resolve, reject) { return this.exec().then(resolve, reject); }
  }

  return {
    faults,
    schema: (schema) => ({
      from: (table) => new Query(schema, table),
      rpc: (fn, args) => new Rpc(schema, fn, args),
    }),
    from: (table) => new Query('public', table),
    rpc: (fn, args) => new Rpc('public', fn, args),
  };
}
