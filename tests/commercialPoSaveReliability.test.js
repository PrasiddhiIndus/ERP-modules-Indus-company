/**
 * Commercial Add PO/WO save path (saveCommercialPOs): ordering and partial-failure handling.
 * Supabase is replaced by a recording fake; R2 upload and the session check are mocked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const calls = [];
let failOn = null; // (call) => error | null
let existingPoWo = null;

function builder(schema, tableName) {
  const call = { schema, table: tableName, op: 'select', filters: [], payload: null, opts: null };
  const b = {
    select() { return b; },
    insert(p) { call.op = 'insert'; call.payload = p; return b; },
    upsert(p, o) { call.op = 'upsert'; call.payload = p; call.opts = o; return b; },
    update(p) { call.op = 'update'; call.payload = p; return b; },
    delete() { call.op = 'delete'; return b; },
    eq(c, v) { call.filters.push(['eq', c, v]); return b; },
    or(v) { call.filters.push(['or', v]); return b; },
    not(c, o, v) { call.filters.push(['not', c, o, v]); return b; },
    limit() { return b; },
    order() { return b; },
    in() { return b; },
    maybeSingle() { return b; },
    then(resolve, reject) {
      calls.push(call);
      const error = failOn ? failOn(call) : null;
      let data = null;
      if (!error) {
        if (call.op === 'upsert' && tableName === 'po_wo') data = { id: call.payload.id };
        else if (call.op === 'insert') data = (call.payload || []).map((_, i) => ({ id: `00000000-0000-4000-8000-0000000000${10 + i}` }));
        else if (call.op === 'select') data = tableName === 'po_wo' && call.filters.some((f) => f[1] === 'id') ? existingPoWo : [];
      }
      return Promise.resolve({ data, error }).then(resolve, reject);
    },
  };
  return b;
}

vi.mock('../src/lib/supabase', () => ({
  supabase: { schema: (s) => ({ from: (t) => builder(s, t) }), from: (t) => builder('public', t) },
}));
vi.mock('../src/lib/stagingProject', () => ({ isStagingSupabaseProject: () => false }));
const uploadMock = vi.fn();
vi.mock('../src/lib/commercialPoR2', () => ({ uploadCommercialPoFileToR2: (...a) => uploadMock(...a) }));
const sessionCheck = vi.fn(async () => ({ access_token: 'x' }));
vi.mock('../src/lib/authSessionUtils', () => ({ requireFreshSessionForWrite: (...a) => sessionCheck(...a) }));

vi.stubGlobal('window', {});
class FakeFile { constructor(name) { this.name = name; this.size = 3; this.type = 'application/pdf'; } }
vi.stubGlobal('File', FakeFile);

const { saveCommercialPOs, PoSaveIncompleteError } = await import('../src/services/billingApi.js');

const PO_ID = '11111111-1111-4111-8111-111111111111';
const basePo = (extra = {}) => ({
  id: PO_ID,
  moduleType: 'manpower-training',
  vertical: 'Fire Tender with Crew',
  siteId: 'SITE-1',
  legalName: 'Client',
  poWoNumber: 'PO-1',
  ratePerCategory: [{ description: 'Driver', qty: 1, rate: 100 }, { description: 'Crew', qty: 2, rate: 50 }],
  contactHistoryLog: [{ name: 'Asha', number: '99', from: '', to: '2026-12-01' }],
  poCopyFiles: [],
  scopeOfWorkFiles: [],
  penaltyClauseFiles: [],
  ...extra,
});

const opsOn = (t) => calls.filter((c) => c.table === t).map((c) => c.op);

beforeEach(() => {
  calls.length = 0;
  failOn = null;
  existingPoWo = null;
  uploadMock.mockReset();
  sessionCheck.mockClear();
});

describe('saveCommercialPOs', () => {
  it('checks the session before any write and writes nothing when it has expired', async () => {
    sessionCheck.mockRejectedValueOnce(Object.assign(new Error('Your sign-in session has expired. Nothing was saved.'), { code: 'AUTH_SESSION_EXPIRED' }));
    await expect(saveCommercialPOs([basePo()])).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
    expect(calls).toHaveLength(0);
  });

  it('upserts rate categories before pruning stale ones, and keeps the same PO id', async () => {
    await saveCommercialPOs([basePo()]);
    expect(opsOn('po_rate_category')).toEqual(['upsert', 'delete']);
    const prune = calls.find((c) => c.table === 'po_rate_category' && c.op === 'delete');
    expect(prune.filters).toContainEqual(['or', 'sort_order.is.null,sort_order.gte.2']);
    const poUpsert = calls.find((c) => c.table === 'po_wo' && c.op === 'upsert');
    expect(poUpsert.payload.id).toBe(PO_ID);
    expect(poUpsert.payload.vertical).toBe('Fire Tender with Crew');
  });

  it('keeps the existing rate categories when the rate write is rejected', async () => {
    failOn = (c) => (c.table === 'po_rate_category' && c.op === 'upsert'
      ? { code: '42501', message: 'new row violates row-level security policy for table "po_rate_category"' }
      : null);
    const err = await saveCommercialPOs([basePo()]).catch((e) => e);
    expect(err.code).toBe('PO_SAVE_INCOMPLETE');
    expect(err.message).toMatch(/row-level security/);
    expect(opsOn('po_rate_category')).toEqual(['upsert']); // no delete, no payload-mutation retries
  });

  it('writes the new contact log before removing the old rows, with valid dates', async () => {
    await saveCommercialPOs([basePo()]);
    expect(opsOn('po_contact_log')).toEqual(['insert', 'delete']);
    const ins = calls.find((c) => c.table === 'po_contact_log' && c.op === 'insert');
    expect(ins.payload[0]).toMatchObject({ contact_name: 'Asha', from_date: null, to_date: '2026-12-01' });
    const del = calls.find((c) => c.table === 'po_contact_log' && c.op === 'delete');
    expect(del.filters.some((f) => f[0] === 'not' && f[1] === 'id')).toBe(true);
  });

  it('a failed contact insert keeps the old contact log', async () => {
    failOn = (c) => (c.table === 'po_contact_log' && c.op === 'insert' ? { code: '23502', message: 'null value' } : null);
    await expect(saveCommercialPOs([basePo()])).rejects.toMatchObject({ code: 'PO_SAVE_INCOMPLETE' });
    expect(opsOn('po_contact_log')).toEqual(['insert']);
  });

  it('never stores a path-less attachment and reports failed uploads', async () => {
    uploadMock.mockImplementation(async ({ file }) => {
      if (file.name === 'bad.pdf') throw Object.assign(new Error('Invalid or expired session.'), { status: 401 });
      return `commercial-po/${PO_ID}/po-copy/1-${file.name}`;
    });
    const po = basePo({
      poCopyFiles: [
        { name: 'old.pdf', path: 'commercial-po/x/po-copy/0-old.pdf', storage: 'r2' },
        { name: 'good.pdf', file: new FakeFile('good.pdf') },
        { name: 'bad.pdf', file: new FakeFile('bad.pdf') },
      ],
    });
    const err = await saveCommercialPOs([po]).catch((e) => e);
    expect(err).toBeInstanceOf(PoSaveIncompleteError);
    expect(err.code).toBe('PO_SAVE_INCOMPLETE');
    expect(err.message).toMatch(/bad\.pdf/);
    expect(err.message).toMatch(/sign in again/i);

    const poUpsert = calls.find((c) => c.table === 'po_wo' && c.op === 'upsert');
    expect(poUpsert.payload.po_copy_files.map((f) => f.name)).toEqual(['old.pdf']); // pending files not in the row
    const docUpdate = calls.find((c) => c.table === 'po_wo' && c.op === 'update');
    expect(docUpdate.payload.po_copy_files.map((f) => f.name)).toEqual(['old.pdf', 'good.pdf']);
    expect(docUpdate.payload.po_copy_files.every((f) => f.path)).toBe(true);
    // Rate categories and contact log were still saved.
    expect(opsOn('po_rate_category')).toEqual(['upsert', 'delete']);
  });

  it('keeps a stored attachment path when a later save sends the file name without a path', async () => {
    existingPoWo = {
      id: PO_ID,
      po_copy_files: [{
        name: 'old.pdf',
        path: 'commercial-po/x/po-copy/0-old.pdf',
        size: 3,
        type: 'application/pdf',
        storage: 'r2',
      }],
      scope_of_work_files: [],
      penalty_clause_files: [],
    };
    await saveCommercialPOs([basePo({
      poCopyFiles: [{ name: 'old.pdf', path: null, size: 3, type: 'application/pdf', storage: null }],
    })]);
    const poUpsert = calls.find((c) => c.table === 'po_wo' && c.op === 'upsert');
    expect(poUpsert.payload.po_copy_files).toEqual([
      expect.objectContaining({ name: 'old.pdf', path: 'commercial-po/x/po-copy/0-old.pdf', storage: 'r2' }),
    ]);
    const docUpdate = calls.find((c) => c.table === 'po_wo' && c.op === 'update');
    expect(docUpdate.payload.po_copy_files[0].path).toBe('commercial-po/x/po-copy/0-old.pdf');
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('does not restore an attachment the user removed', async () => {
    existingPoWo = {
      id: PO_ID,
      po_copy_files: [{
        name: 'old.pdf',
        path: 'commercial-po/x/po-copy/0-old.pdf',
        size: 3,
        type: 'application/pdf',
        storage: 'r2',
      }],
      scope_of_work_files: [],
      penalty_clause_files: [],
    };
    await saveCommercialPOs([basePo({ poCopyFiles: [] })]);
    const poUpsert = calls.find((c) => c.table === 'po_wo' && c.op === 'upsert');
    expect(poUpsert.payload.po_copy_files).toEqual([]);
    const docUpdate = calls.find((c) => c.table === 'po_wo' && c.op === 'update');
    expect(docUpdate.payload.po_copy_files).toEqual([]);
  });

  it('does not strip manpower details / documents on a non-column error that names them', async () => {
    failOn = (c) => (c.table === 'po_wo' && c.op === 'upsert'
      ? { code: '23514', message: 'new row for relation "po_wo" violates check constraint "billing_po_wo_po_type_check"' }
      : null);
    await expect(saveCommercialPOs([basePo()])).rejects.toThrow(/rejected by the database \(23514\)/);
    expect(calls.filter((c) => c.table === 'po_wo' && c.op === 'upsert')).toHaveLength(1);
  });
});
