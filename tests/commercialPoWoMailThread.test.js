/**
 * Commercial → PO/WO Management approval emails (server/poWfMailApi.js, /api/commercial/po-wo/notify).
 * Runs notifyPoWfMail against an in-memory fake Supabase client (mail sending mocked):
 *   - one email thread per PO/WO for the whole lifecycle (Manager, HOD, Finance, return, completion)
 *   - recipients: creator + assigned approvers only (no Super Admin unless assigned)
 *   - each workflow action emailed once; only the acting user can send it
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const mail = vi.hoisted(() => ({
  sendOutboundMail: vi.fn(async () => ({ ok: true })),
  sendThreadedMail: vi.fn(),
}));

vi.mock('../server/mail/index.js', () => ({
  isMailDispatchConfigured: () => true,
  sendOutboundMail: mail.sendOutboundMail,
  sendThreadedMail: mail.sendThreadedMail,
  MAIL_NOT_CONFIGURED_MESSAGE: 'Mail not configured',
}));
vi.mock('../server/mail/mailConfig.js', () => ({
  getMicrosoftGraphMailConfig: () => ({ notificationEmail: 'erp@co.example', salaryOutboundEmail: '', allowedSenders: ['erp@co.example'] }),
}));

const { notifyPoWfMail, poWfThreadSubject, buildPoWfMailHtml, PO_WF_MAIL_DEPARTMENT } = await import('../server/poWfMailApi.js');

function createFakeDb(seed, rpcHandlers) {
  const tables = structuredClone(seed);
  let nextId = 1000;
  const unique = { oc_signoff_notify_log: 'idempotency_key' };
  function query(table) {
    const state = { filters: [], op: 'select', payload: null, order: null, limit: null, returning: false, onConflict: null };
    const rows = () => (tables[table] ||= []);
    const match = (r) => state.filters.every((f) => f(r));
    const run = () => {
      if (state.op === 'insert') {
        const list = Array.isArray(state.payload) ? state.payload : [state.payload];
        const key = unique[table];
        for (const item of list) {
          if (key && rows().some((r) => r[key] === item[key])) return { data: null, error: { code: '23505', message: 'duplicate key' } };
        }
        const inserted = list.map((item) => ({ id: nextId++, ...item }));
        rows().push(...inserted);
        return { data: inserted, error: null };
      }
      if (state.op === 'update') {
        const hit = rows().filter(match);
        hit.forEach((r) => Object.assign(r, state.payload));
        return { data: state.returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (state.op === 'upsert') {
        const keys = String(state.onConflict || 'oc_id').split(',');
        const existing = rows().find((r) => keys.every((k) => r[k] === state.payload[k]));
        if (existing) Object.assign(existing, state.payload);
        else rows().push({ ...state.payload });
        return { data: null, error: null };
      }
      let out = rows().filter(match).map((r) => ({ ...r }));
      if (state.order) {
        const { col, asc } = state.order;
        out.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
      }
      if (state.limit != null) out = out.slice(0, state.limit);
      return { data: out, error: null };
    };
    const q = {
      select() { if (state.op !== 'select') state.returning = true; return q; },
      insert(p) { state.op = 'insert'; state.payload = p; return q; },
      update(p) { state.op = 'update'; state.payload = p; return q; },
      upsert(p, opts = {}) { state.op = 'upsert'; state.payload = p; state.onConflict = opts.onConflict || null; return q; },
      eq(c, v) { state.filters.push((r) => r[c] === v); return q; },
      neq(c, v) { state.filters.push((r) => r[c] !== v); return q; },
      ilike(c, v) {
        const want = String(v).replace(/\\(.)/g, '$1').toLowerCase();
        state.filters.push((r) => String(r[c] ?? '').toLowerCase() === want);
        return q;
      },
      order(col, opts = {}) { state.order = { col, asc: opts.ascending !== false }; return q; },
      limit(n) { state.limit = n; return q; },
      async maybeSingle() { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return q;
  }
  return {
    from: query,
    tables,
    rpc: async (name, args) => (rpcHandlers[name] ? { data: rpcHandlers[name](args), error: null } : { data: null, error: { code: 'PGRST202' } }),
    auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
  };
}

const PO = 'b0000000-0000-4000-8000-0000000000f1';
const PO2 = 'b0000000-0000-4000-8000-0000000000f2';
const CREATOR = 'u-creator', MANAGER = 'u-manager', HOD = 'u-hod', FINANCE = 'u-finance', SUPER = 'u-super';

const seed = () => ({
  profiles: [
    { id: CREATOR, email: 'creator@co.example', employee_code: 'E1' },
    { id: SUPER, email: 'super@co.example', employee_code: 'E9', role: 'super_admin' },
  ],
  admin_ifsp_employee_master: [
    { id: 2, employee_code: 'E2', email_id: 'manager@co.example', user_id: MANAGER, status: 'active' },
    { id: 3, employee_code: 'E3', email_id: 'hod@co.example', user_id: HOD, status: 'active' },
    { id: 4, employee_code: 'E4', email_id: 'finance@co.example', user_id: FINANCE, status: 'active' },
    { id: 9, employee_code: 'E9', email_id: 'super@co.example', user_id: SUPER, status: 'active' },
  ],
  sender_mailboxes: [
    { id: 'mb-erp', mail: 'erp@co.example', display_name: 'ERP', used_for: 'notifications', status: 'Verified', created_at: '2026-01-02' },
  ],
  oc_signoff_notify_log: [],
  oc_mail_thread: [],
});

const ASSIGNEES = [
  { slot: 'COMMERCIAL_HOD', employee_code: 'E3', employee_name: 'HOD Person' },
  { slot: 'COMMERCIAL_MANAGER', employee_code: 'E2', employee_name: 'Manager Person' },
  { slot: 'FINANCE', employee_code: 'E4', employee_name: 'Finance Person' },
];

/** Mutable database state per PO/WO: the latest workflow event (cm_po_wf_mail_event). */
function workflowDb({ assignees = ASSIGNEES } = {}) {
  const events = {};
  let logId = 0;
  const pos = {
    [PO]: { id: PO, po_wo_number: 'PO-77', legal_name: 'Acme Ltd', location_name: 'Mumbai', oc_number: null },
    [PO2]: { id: PO2, po_wo_number: 'PO-88', legal_name: 'Beta Ltd', location_name: 'Pune', oc_number: null },
  };
  const db = createFakeDb(seed(), {
    cm_po_wf_mail_event: ({ p_po_id }) => {
      const e = events[p_po_id];
      if (!e) return null;
      return {
        po: pos[p_po_id],
        workflow: e.workflow || { status: 'pending', round: e.round || 1, submitted_by: CREATOR },
        event: e.event,
        participants: { creator_user_id: CREATOR, assignees },
      };
    },
  });
  const act = (po, action, stage, actor, extra = {}) => {
    events[po] = { event: { id: ++logId, action, stage, actor_id: actor, actor_name: `${actor}-name`, round: 1, ...extra } };
  };
  return { db, act, pos, events };
}

const caller = (userId) => ({ userId, emails: [] });
let msg = 0;

beforeEach(() => {
  msg = 0;
  mail.sendOutboundMail.mockClear();
  mail.sendThreadedMail.mockReset();
  mail.sendThreadedMail.mockImplementation(async ({ replyToMessageId, conversationId }) => {
    msg += 1;
    return { messageId: `m-${msg}`, conversationId: conversationId || `conv-${msg}`, mailbox: 'erp@co.example', threaded: true, replyTo: replyToMessageId };
  });
});

describe('one continuous email thread per PO/WO', () => {
  it('submit → Manager → HOD → Finance completion all reply in the same conversation with the same subject', async () => {
    const { db, act, pos, events } = workflowDb();
    act(PO, 'submitted', 'CREATOR', CREATOR);
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    act(PO, 'approved', 'COMMERCIAL_MANAGER', MANAGER);
    await notifyPoWfMail({ db, poId: PO, caller: caller(MANAGER) });
    act(PO, 'approved', 'COMMERCIAL_HOD', HOD);
    await notifyPoWfMail({ db, poId: PO, caller: caller(HOD) });
    pos[PO].oc_number = 'IFSPL-MANP-OC-26/27-00077';
    act(PO, 'completed', 'FINANCE', FINANCE);
    events[PO].workflow = { status: 'approved', oc_date: '2026-12-14', cost_center_tally: 'CC-MUM' };
    const last = await notifyPoWfMail({ db, poId: PO, caller: caller(FINANCE) });

    const calls = mail.sendThreadedMail.mock.calls.map((c) => c[0]);
    expect(calls).toHaveLength(4);
    // First message starts the thread; every later one replies to the previous message of the same conversation.
    expect(calls[0].replyToMessageId).toBeNull();
    expect(calls[0].conversationId).toBeNull();
    expect(calls.slice(1).map((c) => c.replyToMessageId)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(new Set(calls.slice(1).map((c) => c.conversationId))).toEqual(new Set(['conv-1']));
    expect(new Set(calls.map((c) => c.subject))).toEqual(new Set(['Commercial PO/WO Approval — Acme Ltd · PO-77']));
    expect(calls.every((c) => c.from === 'erp@co.example')).toBe(true); // Mail Outreach verified sender

    // One thread row for this PO/WO, under its own department key.
    expect(db.tables.oc_mail_thread).toHaveLength(1);
    expect(db.tables.oc_mail_thread[0]).toMatchObject({
      department: PO_WF_MAIL_DEPARTMENT, oc_id: PO, latest_message_id: 'm-4', conversation_id: 'conv-1',
    });
    expect(calls[3].html).toContain('IFSPL-MANP-OC-26/27-00077');
    expect(calls[3].html).toContain('CC-MUM');
    expect(last).toMatchObject({ ok: true, event: 'completed', threaded: true });
  });

  it('a return and the resubmission stay in the same thread', async () => {
    const { db, act } = workflowDb();
    act(PO, 'submitted', 'CREATOR', CREATOR);
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    act(PO, 'returned', 'COMMERCIAL_HOD', HOD, { return_to: 'CREATOR', remarks: 'Fix the rate' });
    await notifyPoWfMail({ db, poId: PO, caller: caller(HOD) });
    act(PO, 'resubmitted', 'CREATOR', CREATOR, { round: 2 });
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    const calls = mail.sendThreadedMail.mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.replyToMessageId)).toEqual([null, 'm-1', 'm-2']);
    expect(new Set(calls.map((c) => c.subject)).size).toBe(1);
    expect(calls[1].html).toContain('returned');
    expect(calls[1].html).toContain('Fix the rate');
    expect(calls[2].html).toContain('resubmitted');
  });

  it('keeps the first subject even if the PO/WO number is edited later', async () => {
    const { db, act, pos } = workflowDb();
    act(PO, 'submitted', 'CREATOR', CREATOR);
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    pos[PO].po_wo_number = 'PO-77-REV';
    act(PO, 'approved', 'COMMERCIAL_MANAGER', MANAGER);
    await notifyPoWfMail({ db, poId: PO, caller: caller(MANAGER) });
    const [a, b] = mail.sendThreadedMail.mock.calls.map((c) => c[0].subject);
    expect(b).toBe(a);
  });

  it('two PO/WOs never share a thread', async () => {
    const { db, act } = workflowDb();
    act(PO, 'submitted', 'CREATOR', CREATOR);
    act(PO2, 'submitted', 'CREATOR', CREATOR);
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    await notifyPoWfMail({ db, poId: PO2, caller: caller(CREATOR) });
    const calls = mail.sendThreadedMail.mock.calls.map((c) => c[0]);
    expect(calls[1].replyToMessageId).toBeNull();
    expect(calls[0].subject).not.toBe(calls[1].subject);
    expect(db.tables.oc_mail_thread.map((t) => t.oc_id).sort()).toEqual([PO, PO2].sort());
  });
});

describe('recipients', () => {
  it('creator and assigned Manager / HOD / Finance only — no unassigned Super Admin', async () => {
    const { db, act } = workflowDb();
    act(PO, 'submitted', 'CREATOR', CREATOR);
    const result = await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    const to = mail.sendThreadedMail.mock.calls[0][0].toList.map((r) => r.email).sort();
    expect(to).toEqual(['creator@co.example', 'finance@co.example', 'hod@co.example', 'manager@co.example']);
    expect(to).not.toContain('super@co.example');
    expect(result.sent).not.toContain('super@co.example');
  });

  it('a Super Admin assigned as an approver is included, once', async () => {
    const assignees = ASSIGNEES.map((a) => (a.slot === 'COMMERCIAL_HOD' ? { ...a, employee_code: 'E9', employee_name: 'Super Admin' } : a));
    const { db, act } = workflowDb({ assignees });
    act(PO, 'submitted', 'CREATOR', CREATOR);
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    const to = mail.sendThreadedMail.mock.calls[0][0].toList.map((r) => r.email);
    expect(to.filter((e) => e === 'super@co.example')).toHaveLength(1);
    expect(to).not.toContain('hod@co.example');
  });

  it('one person in two roles gets one copy', async () => {
    const assignees = ASSIGNEES.map((a) => (a.slot === 'COMMERCIAL_HOD' ? { ...a, employee_code: 'E2' } : a));
    const { db, act } = workflowDb({ assignees });
    act(PO, 'submitted', 'CREATOR', CREATOR);
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    const to = mail.sendThreadedMail.mock.calls[0][0].toList.map((r) => r.email);
    expect(to.filter((e) => e === 'manager@co.example')).toHaveLength(1);
  });
});

describe('no duplicates, no forged events', () => {
  it('the same action is emailed once, even if the app asks twice', async () => {
    const { db, act } = workflowDb();
    act(PO, 'approved', 'COMMERCIAL_MANAGER', MANAGER);
    await notifyPoWfMail({ db, poId: PO, caller: caller(MANAGER) });
    const again = await notifyPoWfMail({ db, poId: PO, caller: caller(MANAGER) });
    expect(again.duplicate).toBe(true);
    expect(mail.sendThreadedMail).toHaveBeenCalledTimes(1);
    expect(mail.sendOutboundMail).not.toHaveBeenCalled();
  });

  it('only the person who performed the latest action can send its email', async () => {
    const { db, act } = workflowDb();
    act(PO, 'approved', 'COMMERCIAL_MANAGER', MANAGER);
    await expect(notifyPoWfMail({ db, poId: PO, caller: caller(SUPER) })).rejects.toMatchObject({ status: 403 });
    await expect(notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) })).rejects.toMatchObject({ status: 403 });
    expect(mail.sendThreadedMail).not.toHaveBeenCalled();
  });

  it('a PO/WO outside the workflow has nothing to email', async () => {
    const { db } = workflowDb();
    await expect(notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) })).rejects.toMatchObject({ status: 404 });
  });

  it('a failed send can be retried and then continues the thread', async () => {
    const { db, act } = workflowDb();
    act(PO, 'submitted', 'CREATOR', CREATOR);
    await notifyPoWfMail({ db, poId: PO, caller: caller(CREATOR) });
    act(PO, 'approved', 'COMMERCIAL_MANAGER', MANAGER);
    mail.sendThreadedMail.mockRejectedValueOnce(new Error('Graph down'));
    mail.sendOutboundMail.mockRejectedValue(new Error('down too'));
    await expect(notifyPoWfMail({ db, poId: PO, caller: caller(MANAGER) })).rejects.toBeTruthy();
    mail.sendOutboundMail.mockResolvedValue({ ok: true });
    await notifyPoWfMail({ db, poId: PO, caller: caller(MANAGER) });
    const last = mail.sendThreadedMail.mock.calls.at(-1)[0];
    expect(last.replyToMessageId).toBe('m-1');
    expect(db.tables.oc_signoff_notify_log.filter((r) => r.status === 'sent')).toHaveLength(2);
  });
});

describe('email content', () => {
  it('subject and body come from the database values and are escaped', () => {
    expect(poWfThreadSubject({ legal_name: 'Acme', po_wo_number: 'PO-1' })).toBe('Commercial PO/WO Approval — Acme · PO-1');
    const html = buildPoWfMailHtml({
      po: { po_wo_number: '<b>PO</b>', legal_name: 'A&B' },
      workflow: {},
      event: { action: 'approved', stage: 'COMMERCIAL_HOD', actor_name: 'HOD <script>' },
    });
    expect(html).toContain('&lt;b&gt;PO&lt;/b&gt;');
    expect(html).toContain('A&amp;B');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Next: Finance');
  });
});

describe('app wiring', () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

  it('every workflow action triggers the thread email after the RPC succeeds (and never blocks it)', () => {
    const api = read('src/pages/sales/poWorkflow/poWfApi.js');
    for (const rpc of ['cm_po_wf_submit', 'cm_po_wf_approve', 'cm_po_wf_return', 'cm_po_wf_finance_approve']) {
      const at = api.indexOf(`"${rpc}"`);
      const body = api.slice(at, api.indexOf('return data;', at));
      expect(body, rpc).toMatch(/if \(error\) throw error;\s+void sendPoWfMail\(poId\);/);
    }
    expect(api).toContain('"/api/commercial/po-wo/notify"');
    expect(api).toContain('JSON.stringify({ poId })'); // only the id; the server decides the event
  });

  it('the server route is registered behind auth', () => {
    const server = read('server/index.js');
    expect(server).toMatch(/app\.post\('\/api\/commercial\/po-wo\/notify', einvoiceRateLimit, requireAuth,/);
  });
});
