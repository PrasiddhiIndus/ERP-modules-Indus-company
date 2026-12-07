import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const calls = [];
let maintenanceError = null;

function builder(schema, table) {
  const result = () =>
    schema === 'maintenance' && maintenanceError
      ? { data: null, error: maintenanceError }
      : { data: [], error: null };
  const b = {
    select: () => b,
    order: () => b,
    range: () => Promise.resolve(result()),
    eq: () => b,
    in: () => Promise.resolve(result()),
    limit: () => Promise.resolve(result()),
    maybeSingle: () => Promise.resolve(result()),
    delete: () => b,
  };
  calls.push(`${schema}.${table}`);
  return b;
}

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    schema: (schema) => ({ from: (table) => builder(schema, table), rpc: vi.fn() }),
    from: (table) => builder('public', table),
  },
}));
vi.mock('../src/lib/stagingProject', () => ({ isStagingSupabaseProject: () => false }));

const { fetchCommercialPOs, deleteCommercialPOs, PO_SOURCE_MAINTENANCE } = await import('../src/services/billingApi.js');
const { isMaintenanceObjectMissing } = await import('../src/services/maintenanceApi.js');

beforeEach(() => {
  calls.length = 0;
});

describe('PO/WO source routing', () => {
  it('other modules keep reading billing.po_wo', async () => {
    await fetchCommercialPOs({ includeChildren: false });
    expect(calls).toEqual(['billing.po_wo']);
  });

  it('Maintenance reads maintenance.po_wo', async () => {
    await fetchCommercialPOs({ includeChildren: false, poSource: PO_SOURCE_MAINTENANCE });
    expect(calls).toEqual(['maintenance.po_wo']);
  });

  it('Maintenance deletes only the PO header through the view; billing children stay on billing', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    await deleteCommercialPOs([id], { poSource: PO_SOURCE_MAINTENANCE });
    expect(calls.at(-1)).toBe('maintenance.po_wo');
    expect(calls.slice(0, -1).every((c) => c.startsWith('billing.'))).toBe(true);
  });

  it('falls back to billing.po_wo when the view is not deployed', async () => {
    maintenanceError = { code: 'PGRST106', message: 'The schema must be one of the following: public, billing' };
    await fetchCommercialPOs({ includeChildren: false, poSource: PO_SOURCE_MAINTENANCE });
    expect(calls).toEqual(['maintenance.po_wo', 'billing.po_wo']);
    calls.length = 0;
    await fetchCommercialPOs({ includeChildren: false, poSource: PO_SOURCE_MAINTENANCE });
    expect(calls).toEqual(['billing.po_wo']);
    maintenanceError = null;
  });
});

describe('isMaintenanceObjectMissing', () => {
  it('treats only setup errors as missing', () => {
    expect(isMaintenanceObjectMissing({ code: 'PGRST205', message: 'Could not find the table maintenance.po_wo' })).toBe(true);
    expect(isMaintenanceObjectMissing({ code: '42501', message: 'new row violates row-level security policy' })).toBe(false);
    expect(isMaintenanceObjectMissing({ code: '44000', message: 'new row violates check option for view "po_wo"' })).toBe(false);
  });
});

describe('maintenance.po_wo migration', () => {
  const read = (p) => readFileSync(resolve(__dirname, p), 'utf8');
  const sql = read('../supabase/migrations/20261207130000_maintenance_po_wo_view.sql').replace(/^\s*--.*$/gm, '');
  const down = read('../supabase/rollbacks/20261207130000_maintenance_po_wo_view_down.sql').replace(/^\s*--.*$/gm, '');

  it('is a live view with caller security and an M&M check option', () => {
    expect(sql).toMatch(/create or replace view maintenance\.po_wo/i);
    expect(sql).toMatch(/security_invoker = on/i);
    expect(sql).toMatch(/with cascaded check option/i);
  });

  it('never writes to or alters billing objects', () => {
    for (const s of [sql, down]) {
      expect(s).not.toMatch(/\b(insert into|update|delete from|truncate|alter table|drop table|create index)\b[^;]*billing\./i);
    }
  });

  it('grants nothing to anon', () => {
    expect(sql).not.toMatch(/grant[^;]*\banon\b/i);
  });
});
