import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/lib/stagingProject', () => ({ isStagingSupabaseProject: () => false }));

// src/lib/supabase.js captures fetch at import time, so the stub must exist before the import.
const seen = [];
let forceColumnMiss = false;
let forceReadFail = false;
let forceWriteMissing = false;
vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
  const h = new Headers(init.headers || {});
  const profile = h.get('Accept-Profile') || h.get('Content-Profile') || 'public';
  seen.push(`${profile}:${String(url).split('/rest/v1/')[1]?.split('?')[0]}`);
  if (forceColumnMiss && profile === 'billing') {
    forceColumnMiss = false;
    return new Response(
      JSON.stringify({
        code: 'PGRST204',
        message: "Could not find the 'po_effective_date' column of 'po_wo' in the schema cache",
      }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }
  if (forceWriteMissing && profile === 'billing') {
    forceWriteMissing = false;
    return new Response(
      JSON.stringify({ code: 'PGRST205', message: "Could not find the table 'billing.po_wo' in the schema cache" }),
      { status: 404, headers: { 'Content-Type': 'application/json' } },
    );
  }
  if (forceReadFail && profile === 'billing') {
    forceReadFail = false;
    return new Response(JSON.stringify({ message: 'upstream unavailable' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (profile === 'maintenance') {
    return new Response(
      JSON.stringify({ code: 'PGRST205', message: "Could not find the table 'maintenance.po_wo' in the schema cache" }),
      { status: 404, headers: { 'Content-Type': 'application/json' } },
    );
  }
  return new Response(JSON.stringify([{ id: 'a', vertical: 'M&M' }]), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
  });
}));

const {
  supabase,
  restRelationKey,
  restRequestSchema,
  isRestRelationMissing,
  markRestRelationMissing,
  clearRestRelationMissing,
} = await import('../src/lib/supabase.js');

describe('missing-relation cache is keyed by schema.table', () => {
  it('builds keys from the request profile headers', () => {
    expect(restRelationKey('po_wo')).toBe('public.po_wo');
    expect(restRelationKey('po_wo', 'billing')).toBe('billing.po_wo');
    expect(restRelationKey('maintenance.po_wo', 'billing')).toBe('maintenance.po_wo');
    expect(restRequestSchema({ 'Accept-Profile': 'maintenance' }, 'GET')).toBe('maintenance');
    expect(restRequestSchema(new Headers({ 'Content-Profile': 'billing' }), 'PATCH')).toBe('billing');
    expect(restRequestSchema({}, 'GET')).toBe('public');
    expect(restRequestSchema(undefined, 'POST')).toBe('public');
  });

  it('a miss on maintenance.po_wo never hides billing.po_wo', () => {
    markRestRelationMissing('po_wo', 'maintenance');
    expect(isRestRelationMissing('po_wo', 'maintenance')).toBe(true);
    expect(isRestRelationMissing('po_wo', 'billing')).toBe(false);
    expect(isRestRelationMissing('po_wo')).toBe(false);
    clearRestRelationMissing('po_wo', 'maintenance');
    expect(isRestRelationMissing('po_wo', 'maintenance')).toBe(false);
  });

  it('pre-seeds nothing: maintenance.* tables are probed normally', () => {
    expect(isRestRelationMissing('enquiries', 'maintenance')).toBe(false);
    expect(isRestRelationMissing('maintenance_enquiries')).toBe(false);
  });
});

describe('real client: maintenance.po_wo 404, then billing.po_wo', () => {
  it('billing rows still load after the view was reported missing (the Issue 1 bug)', async () => {
    const miss = await supabase.schema('maintenance').from('po_wo').select('*');
    expect(miss.data ?? []).toEqual([]);
    expect(isRestRelationMissing('po_wo', 'maintenance')).toBe(true);

    const hit = await supabase.schema('billing').from('po_wo').select('*');
    expect(hit.error).toBeNull();
    expect(hit.data).toEqual([{ id: 'a', vertical: 'M&M' }]);
    expect(seen).toEqual(['maintenance:po_wo', 'billing:po_wo']);

    // Second Maintenance read short-circuits locally; billing keeps hitting the network.
    await supabase.schema('maintenance').from('po_wo').select('*');
    await supabase.schema('billing').from('po_wo').select('*');
    expect(seen).toEqual(['maintenance:po_wo', 'billing:po_wo', 'billing:po_wo']);
  });
});

describe('missing column is not a missing table', () => {
  it('a PGRST204 schema-cache column error does not hide later billing.po_wo reads', async () => {
    forceColumnMiss = true;
    const first = await supabase.schema('billing').from('po_wo').upsert({ id: 'saved' });
    expect(first.error).toBeTruthy();
    expect(isRestRelationMissing('po_wo', 'billing')).toBe(false);

    const before = seen.length;
    const hit = await supabase.schema('billing').from('po_wo').select('*');
    expect(hit.error).toBeNull();
    expect(hit.data).toEqual([{ id: 'a', vertical: 'M&M' }]);
    expect(seen.length).toBe(before + 1);
  });

  it('a failed PO save response does not hide later billing.po_wo reads', async () => {
    forceWriteMissing = true;
    const failedSave = await supabase.schema('billing').from('po_wo').upsert({ id: 'saved' });
    expect(failedSave.error).toBeTruthy();
    expect(isRestRelationMissing('po_wo', 'billing')).toBe(false);

    const hit = await supabase.schema('billing').from('po_wo').select('*');
    expect(hit.error).toBeNull();
    expect(hit.data).toEqual([{ id: 'a', vertical: 'M&M' }]);
  });

  it('a failed read does not make the next billing.po_wo read return empty', async () => {
    forceReadFail = true;
    const failed = await supabase.schema('billing').from('po_wo').select('*');
    expect(failed.error).toBeTruthy();
    expect(isRestRelationMissing('po_wo', 'billing')).toBe(false);

    const hit = await supabase.schema('billing').from('po_wo').select('*');
    expect(hit.error).toBeNull();
    expect(hit.data).toEqual([{ id: 'a', vertical: 'M&M' }]);
  });
});
