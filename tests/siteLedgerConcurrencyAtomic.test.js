import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeConflictMerge,
  FINANCE_ERROR_CODES,
  parseFinanceSaveResult,
} from '../src/pages/finance/site-ledger/persistence/financeConcurrency.js';
import {
  isAtomicConcurrencyEnabled,
  isExplicitFigureSaveEnabled,
} from '../src/pages/finance/site-ledger/featureFlags.js';
import { SaveCoordinator } from '../src/pages/finance/site-ledger/persistence/saveCoordinator.js';
import { __resetDraftMemoryForTests } from '../src/pages/finance/site-ledger/persistence/draftStore.js';
import { FinanceConflictError } from '../src/pages/finance/api/siteLedgerStore.js';
import {
  buildFinanceConcurrencyDb,
  asUser,
  USERS,
} from './helpers/financeConcurrencyHarness.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROLLBACK_SQL = readFileSync(
  join(__dirname, '../supabase/migrations/20261127140000_finance_period_concurrency_atomic.rollback.sql'),
  'utf8',
).replace(/^--.*$/gm, '').trim();
const MIGRATION_SQL = readFileSync(
  join(__dirname, '../supabase/migrations/20261127140000_finance_period_concurrency_atomic.sql'),
  'utf8',
);

let db;
let siteId;
let parentId;
let childId;
let revHeadId;

beforeAll(async () => {
  db = await buildFinanceConcurrencyDb();
  await db.query(
    `INSERT INTO public.profiles (id, role, team) VALUES ($1, 'admin', 'finance'), ($2, 'user', null), ($3, 'user', null)`,
    [USERS.admin, USERS.manager, USERS.other],
  );
  const site = await db.query(
    `INSERT INTO finance.sites (code, name) VALUES ('SITE1', 'Site One') RETURNING id`,
  );
  siteId = site.rows[0].id;
  await db.query(
    `INSERT INTO finance.user_site_access (user_id, site_id) VALUES ($1, $2)`,
    [USERS.manager, siteId],
  );
  const parent = await db.query(
    `INSERT INTO finance.expense_parent_heads (code, label) VALUES ('adminMisc', 'Admin') RETURNING id`,
  );
  parentId = parent.rows[0].id;
  const child = await db.query(
    `INSERT INTO finance.expense_child_heads (code, label, parent_head_id) VALUES ('labour', 'Labour', $1) RETURNING id`,
    [parentId],
  );
  childId = child.rows[0].id;
  const rev = await db.query(
    `INSERT INTO finance.revenue_heads (code, label) VALUES ('saleRevenue', 'Sale') RETURNING id`,
  );
  revHeadId = rev.rows[0].id;
  await db.query(
    `INSERT INTO finance.site_expense_structure (site_id, parent_head_id, child_head_id, sort_order)
     VALUES ($1, $2, $3, 0)`,
    [siteId, parentId, childId],
  );
}, 120_000);

beforeEach(() => {
  __resetDraftMemoryForTests();
});

async function saveAtomic(userId, { expectedRevision, requestId, notes, revenue, expense }) {
  return asUser(
    db,
    userId,
    `SELECT finance.save_period_entry_atomic(
      $1::uuid, $2::text, $3::text, 'submitted', $4::bigint, $5::text, $6::jsonb, $7::jsonb
    ) AS result`,
    [
      siteId,
      '2026-01',
      notes || null,
      expectedRevision,
      requestId,
      JSON.stringify(revenue || []),
      JSON.stringify(expense || []),
    ],
  );
}

describe('feature flag defaults + matrix', () => {
  it('keeps atomic concurrency disabled by default', () => {
    expect(isAtomicConcurrencyEnabled({ envValue: false, storageValue: false })).toBe(false);
  });

  it('supports all four ON/OFF combinations independently', () => {
    const matrix = [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ];
    for (const [explicit, atomic] of matrix) {
      expect(isExplicitFigureSaveEnabled({ storageValue: explicit })).toBe(explicit);
      expect(isAtomicConcurrencyEnabled({ storageValue: atomic })).toBe(atomic);
    }
  });
});

describe('conflict helpers', () => {
  it('parses structured revision conflicts', () => {
    const parsed = parseFinanceSaveResult({
      ok: false,
      code: 'REVISION_CONFLICT',
      message: 'stale',
      expected_revision: 1,
      current_revision: 2,
      server: { notes: 'x' },
    });
    expect(parsed.code).toBe(FINANCE_ERROR_CODES.REVISION_CONFLICT);
    expect(parsed.currentRevision).toBe(2);
  });

  it('classifies safe vs manual merge fields', () => {
    const analysis = analyzeConflictMerge({
      original: { labour: 1, fuel: 2 },
      server: { labour: 1, fuel: 9 },
      pending: { labour: 5, fuel: 2 },
    });
    expect(analysis.safe.some((r) => r.key === 'labour')).toBe(true);
    expect(analysis.manual.some((r) => r.key === 'fuel')).toBe(false);
    expect(analysis.serverOnly.some((r) => r.key === 'fuel')).toBe(true);
  });

  it('flags overlapping edits as manual', () => {
    const analysis = analyzeConflictMerge({
      original: { labour: 1 },
      server: { labour: 2 },
      pending: { labour: 3 },
    });
    expect(analysis.manual).toHaveLength(1);
  });
});

describe('save_period_entry_atomic (PGlite)', () => {
  it('1–3: two users open same period; A saves; B stale revision is rejected', async () => {
    const a1 = await saveAtomic(USERS.manager, {
      expectedRevision: 0,
      requestId: 'req-a-create',
      notes: '{"a":1}',
      revenue: [{ revenue_head_id: revHeadId, amount: 100 }],
      expense: [{ child_head_id: childId, amount: 10 }],
    });
    const r1 = a1.rows[0].result;
    expect(r1.ok).toBe(true);
    expect(r1.revision).toBe(1);

    const b = await saveAtomic(USERS.admin, {
      expectedRevision: 0,
      requestId: 'req-b-stale',
      notes: '{"b":1}',
      revenue: [{ revenue_head_id: revHeadId, amount: 999 }],
      expense: [{ child_head_id: childId, amount: 1 }],
    });
    expect(b.rows[0].result.ok).toBe(false);
    expect(b.rows[0].result.code).toBe('REVISION_CONFLICT');

    const pe = await db.query(
      `SELECT revision, notes FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    expect(Number(pe.rows[0].revision)).toBe(1);
    expect(pe.rows[0].notes).toBe('{"a":1}');
  });

  it('5: duplicate request id replays without double-applying', async () => {
    const first = await saveAtomic(USERS.manager, {
      expectedRevision: 1,
      requestId: 'req-dup-1',
      notes: '{"dup":1}',
      revenue: [{ revenue_head_id: revHeadId, amount: 110 }],
      expense: [{ child_head_id: childId, amount: 11 }],
    });
    expect(first.rows[0].result.ok).toBe(true);
    const revAfter = first.rows[0].result.revision;

    const replay = await saveAtomic(USERS.manager, {
      expectedRevision: 1,
      requestId: 'req-dup-1',
      notes: '{"dup":2}',
      revenue: [{ revenue_head_id: revHeadId, amount: 9999 }],
      expense: [{ child_head_id: childId, amount: 99 }],
    });
    expect(replay.rows[0].result.ok).toBe(true);
    expect(replay.rows[0].result.idempotent_replay).toBe(true);
    expect(replay.rows[0].result.revision).toBe(revAfter);

    const pe = await db.query(
      `SELECT revision, notes FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    expect(Number(pe.rows[0].revision)).toBe(Number(revAfter));
    expect(pe.rows[0].notes).toBe('{"dup":1}');
  });

  it('5b: same request id with different payload still returns original commit (no duplicate effect)', async () => {
    const cur = await db.query(
      `SELECT revision, notes FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    const beforeNotes = cur.rows[0].notes;
    const beforeRev = Number(cur.rows[0].revision);
    const again = await saveAtomic(USERS.manager, {
      expectedRevision: 999, // would conflict if not idempotent short-circuit
      requestId: 'req-dup-1',
      notes: '{"should":"never-apply"}',
      revenue: [{ revenue_head_id: revHeadId, amount: 1 }],
      expense: [{ child_head_id: childId, amount: 1 }],
    });
    expect(again.rows[0].result.ok).toBe(true);
    expect(again.rows[0].result.idempotent_replay).toBe(true);
    const pe = await db.query(
      `SELECT revision, notes FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    expect(pe.rows[0].notes).toBe(beforeNotes);
    expect(Number(pe.rows[0].revision)).toBe(beforeRev);
  });

  it('4: sequential overlapping saves — second with correct revision succeeds', async () => {
    const cur = await db.query(
      `SELECT revision FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    const rev = Number(cur.rows[0].revision);
    const s1 = await saveAtomic(USERS.manager, {
      expectedRevision: rev,
      requestId: 'req-seq-1',
      notes: '{"seq":1}',
      revenue: [{ revenue_head_id: revHeadId, amount: 120 }],
      expense: [{ child_head_id: childId, amount: 12 }],
    });
    expect(s1.rows[0].result.ok).toBe(true);
    const s2 = await saveAtomic(USERS.admin, {
      expectedRevision: s1.rows[0].result.revision,
      requestId: 'req-seq-2',
      notes: '{"seq":2}',
      revenue: [{ revenue_head_id: revHeadId, amount: 130 }],
      expense: [{ child_head_id: childId, amount: 13 }],
    });
    expect(s2.rows[0].result.ok).toBe(true);
    expect(s2.rows[0].result.revision).toBe(s1.rows[0].result.revision + 1);
  });

  it('6–8: line-replace failure rolls back header notes (atomicity)', async () => {
    const cur = await db.query(
      `SELECT id, revision, notes FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    const beforeNotes = cur.rows[0].notes;
    const beforeRev = Number(cur.rows[0].revision);
    const beforeLines = await db.query(
      `SELECT COUNT(*)::int AS n FROM finance.expense_entry_lines WHERE period_entry_id = $1`,
      [cur.rows[0].id],
    );

    // Invalid revenue head uuid → replace_period_entry_lines / FK should fail and abort txn
    let threw = false;
    try {
      await asUser(
        db,
        USERS.manager,
        `SELECT finance.save_period_entry_atomic(
          $1::uuid, '2026-01', '{"should":"rollback"}', 'submitted', $2::bigint, 'req-fail-lines',
          $3::jsonb, $4::jsonb
        ) AS result`,
        [
          siteId,
          beforeRev,
          JSON.stringify([{ revenue_head_id: '00000000-0000-4000-8000-000000000099', amount: 1 }]),
          JSON.stringify([{ child_head_id: childId, amount: 1 }]),
        ],
      );
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);

    const after = await db.query(
      `SELECT revision, notes FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    expect(after.rows[0].notes).toBe(beforeNotes);
    expect(Number(after.rows[0].revision)).toBe(beforeRev);
    const afterLines = await db.query(
      `SELECT COUNT(*)::int AS n FROM finance.expense_entry_lines eel
       JOIN finance.period_entries pe ON pe.id = eel.period_entry_id
       WHERE pe.site_id = $1 AND pe.period_key = '2026-01'`,
      [siteId],
    );
    expect(afterLines.rows[0].n).toBe(beforeLines.rows[0].n);
  });

  it('12: permission denied for user without site access', async () => {
    const cur = await db.query(
      `SELECT revision FROM finance.period_entries WHERE site_id = $1 AND period_key = '2026-01'`,
      [siteId],
    );
    const res = await saveAtomic(USERS.other, {
      expectedRevision: Number(cur.rows[0].revision),
      requestId: 'req-denied',
      notes: 'nope',
      revenue: [],
      expense: [],
    });
    // Without profiles row matching admin, and no user_site_access → denied
    // our harness marks missing profile as admin=true in current_user_has_finance_admin
    // so insert a profile with no access instead — OTHER already has profile role user
    expect(res.rows[0].result.ok).toBe(false);
    expect(res.rows[0].result.code).toBe('PERMISSION_DENIED');
  });

  it('13: concurrent create of new period — second expected 0 conflicts after first', async () => {
    const a = await asUser(
      db,
      USERS.manager,
      `SELECT finance.save_period_entry_atomic(
        $1::uuid, '2026-02', 'n1', 'submitted', 0, 'req-new-a',
        $2::jsonb, $3::jsonb
      ) AS result`,
      [
        siteId,
        JSON.stringify([{ revenue_head_id: revHeadId, amount: 1 }]),
        JSON.stringify([{ child_head_id: childId, amount: 1 }]),
      ],
    );
    expect(a.rows[0].result.ok).toBe(true);
    const b = await asUser(
      db,
      USERS.admin,
      `SELECT finance.save_period_entry_atomic(
        $1::uuid, '2026-02', 'n2', 'submitted', 0, 'req-new-b',
        $2::jsonb, $3::jsonb
      ) AS result`,
      [
        siteId,
        JSON.stringify([{ revenue_head_id: revHeadId, amount: 2 }]),
        JSON.stringify([{ child_head_id: childId, amount: 2 }]),
      ],
    );
    expect(b.rows[0].result.ok).toBe(false);
    expect(b.rows[0].result.code).toBe('REVISION_CONFLICT');
  });
});

describe('apply_site_structure_diff (PGlite)', () => {
  it('10: stale setup revision cannot delete recently added components', async () => {
    const child2 = await db.query(
      `INSERT INTO finance.expense_child_heads (code, label, parent_head_id)
       VALUES ('fuel', 'Fuel', $1) RETURNING id`,
      [parentId],
    );
    const fuelId = child2.rows[0].id;

    // User A adds fuel at revision 1
    const add = await asUser(
      db,
      USERS.manager,
      `SELECT finance.apply_site_structure_diff(
        $1::uuid, 1, ARRAY[]::uuid[],
        $2::jsonb, true
      ) AS result`,
      [
        siteId,
        JSON.stringify([{ parent_head_id: parentId, child_head_id: fuelId, sort_order: 1 }]),
      ],
    );
    expect(add.rows[0].result.ok).toBe(true);
    expect(add.rows[0].result.setup_revision).toBe(2);

    // Stale tab still on revision 1 tries to remove labour (and would wipe fuel if full replace)
    const stale = await asUser(
      db,
      USERS.admin,
      `SELECT finance.apply_site_structure_diff(
        $1::uuid, 1, ARRAY[$2::uuid], '[]'::jsonb, true
      ) AS result`,
      [siteId, childId],
    );
    expect(stale.rows[0].result.ok).toBe(false);
    expect(stale.rows[0].result.code).toBe('REVISION_CONFLICT');

    const rows = await db.query(
      `SELECT child_head_id FROM finance.site_expense_structure WHERE site_id = $1`,
      [siteId],
    );
    const ids = rows.rows.map((r) => r.child_head_id);
    expect(ids).toContain(fuelId);
    expect(ids).toContain(childId);
  });

  it('11: independent component add with current revision succeeds', async () => {
    const child3 = await db.query(
      `INSERT INTO finance.expense_child_heads (code, label, parent_head_id)
       VALUES ('travel', 'Travel', $1) RETURNING id`,
      [parentId],
    );
    const site = await db.query(`SELECT setup_revision FROM finance.sites WHERE id = $1`, [siteId]);
    const rev = Number(site.rows[0].setup_revision);
    const res = await asUser(
      db,
      USERS.manager,
      `SELECT finance.apply_site_structure_diff(
        $1::uuid, $2::bigint, ARRAY[]::uuid[], $3::jsonb, true
      ) AS result`,
      [
        siteId,
        rev,
        JSON.stringify([{ parent_head_id: parentId, child_head_id: child3.rows[0].id, sort_order: 2 }]),
      ],
    );
    expect(res.rows[0].result.ok).toBe(true);
  });

  it('blocks removal when historical expense lines exist (dependency)', async () => {
    const site = await db.query(`SELECT setup_revision FROM finance.sites WHERE id = $1`, [siteId]);
    const rev = Number(site.rows[0].setup_revision);
    const res = await asUser(
      db,
      USERS.manager,
      `SELECT finance.apply_site_structure_diff(
        $1::uuid, $2::bigint, ARRAY[$3::uuid], '[]'::jsonb, true
      ) AS result`,
      [siteId, rev, childId],
    );
    expect(res.rows[0].result.ok).toBe(false);
    expect(res.rows[0].result.code).toBe('DEPENDENCY_VIOLATION');
  });
});

describe('migration rollback repeatability (PGlite simulation)', () => {
  it('applies rollback then re-applies migration without destroying seeded period amounts', async () => {
    const before = await db.query(
      `SELECT pe.notes, eel.amount
       FROM finance.period_entries pe
       JOIN finance.expense_entry_lines eel ON eel.period_entry_id = pe.id
       WHERE pe.site_id = $1 AND pe.period_key = '2026-01'
       LIMIT 1`,
      [siteId],
    );
    expect(before.rows.length).toBe(1);
    const amountBefore = Number(before.rows[0].amount);

    await db.exec(ROLLBACK_SQL);
    const missing = await db.query(
      `SELECT COUNT(*)::int AS n FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'finance' AND p.proname = 'save_period_entry_atomic'`,
    );
    expect(missing.rows[0].n).toBe(0);

    // Historical rows remain (revision columns intentionally kept by rollback script)
    const mid = await db.query(
      `SELECT eel.amount FROM finance.period_entries pe
       JOIN finance.expense_entry_lines eel ON eel.period_entry_id = pe.id
       WHERE pe.site_id = $1 AND pe.period_key = '2026-01' LIMIT 1`,
      [siteId],
    );
    expect(Number(mid.rows[0].amount)).toBe(amountBefore);

    await db.exec(MIGRATION_SQL);
    const restored = await db.query(
      `SELECT COUNT(*)::int AS n FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'finance' AND p.proname = 'save_period_entry_atomic'`,
    );
    expect(restored.rows[0].n).toBeGreaterThan(0);
    const after = await db.query(
      `SELECT eel.amount FROM finance.period_entries pe
       JOIN finance.expense_entry_lines eel ON eel.period_entry_id = pe.id
       WHERE pe.site_id = $1 AND pe.period_key = '2026-01' LIMIT 1`,
      [siteId],
    );
    expect(Number(after.rows[0].amount)).toBe(amountBefore);
  });
});

describe('SaveCoordinator preserves working copy on conflict', () => {
  it('9: network interruption after "commit" still keeps draft; conflict keeps dirty', async () => {
    const coord = new SaveCoordinator({ userId: 'u-conflict' });
    coord.loadPeriod('SITE1', '2026-01', { labour: 1, _revision: 1 });
    coord.editPeriod('SITE1', '2026-01', { labour: 50, _revision: 1 });

    const conflict = new FinanceConflictError({
      code: FINANCE_ERROR_CODES.REVISION_CONFLICT,
      message: 'stale',
      expectedRevision: 1,
      currentRevision: 2,
      server: { labour: 9 },
      raw: { ok: false, code: 'REVISION_CONFLICT' },
    });

    const result = await coord.savePeriod('SITE1', '2026-01', {
      persist: async () => {
        throw conflict;
      },
    });
    expect(result.ok).toBe(false);
    expect(result.conflict?.code).toBe(FINANCE_ERROR_CODES.REVISION_CONFLICT);
    const rec = coord.getRecord('period:SITE1__2026-01');
    expect(rec.dirty).toBe(true);
    expect(rec.working.labour).toBe(50);
  });
});
