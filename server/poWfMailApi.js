/**
 * Commercial → PO/WO Management approval emails (workflow in migration 20261214200000).
 *
 * One email thread per PO/WO for its whole approval lifecycle: submit / resubmit, Commercial Manager,
 * Commercial HOD, Finance, returns and completion are all replies in the same conversation.
 * Reuses the PO At Glance mail infrastructure (Mail Outreach):
 *   - thread row:   public.oc_mail_thread, department 'commercial_po_wo', oc_id = billing.po_wo.id
 *   - idempotency:  public.oc_signoff_notify_log, one key per workflow log row (never emailed twice)
 *   - sender:       a Verified mailbox from CRM Outreach → Sender Mailboxes (resolveOutreachSender)
 *   - transport:    sendThreadedMail (Graph replyAll), sendOutboundMail only as a last resort
 *
 * Security: the request carries only the PO/WO id. The event, its wording and the recipients come from
 * the database (cm_po_wf_mail_event, migration 20261214210000), and only the person who performed the
 * latest workflow action may send its email.
 *
 * Recipients: the PO Creator and the approvers assigned in Sign-off Assignment (Commercial Manager,
 * Commercial HOD, Finance). Nobody is added because of their role — a Super Admin receives these emails
 * only when assigned as one of those approvers (or as the creator).
 */
import { isMailDispatchConfigured, sendOutboundMail, sendThreadedMail, MAIL_NOT_CONFIGURED_MESSAGE } from './mail/index.js';
import { isValidEmployeeEmail, normalizeEmployeeEmail } from '../shared/crmInHouseMail.mjs';
import { claimOcNotify, completeOcNotify, failOcNotify } from './ocNotifyIdempotency.js';
import { loadMailThread, resolveAssigneeEmail, resolveOutreachSender, saveMailThread } from './ocSignoffNotifyApi.js';

export const PO_WF_MAIL_DEPARTMENT = 'commercial_po_wo';
export const PO_WF_MAIL_ACTIONS = ['submitted', 'resubmitted', 'approved', 'returned', 'completed'];
export const PO_WF_MAIL_SLOTS = ['COMMERCIAL_MANAGER', 'COMMERCIAL_HOD', 'FINANCE'];

const STAGE_LABELS = {
  CREATOR: 'PO Creator',
  COMMERCIAL_MANAGER: 'Commercial Manager',
  COMMERCIAL_HOD: 'Commercial HOD',
  FINANCE: 'Finance',
};
const NEXT_STAGE = { CREATOR: 'COMMERCIAL_MANAGER', COMMERCIAL_MANAGER: 'COMMERCIAL_HOD', COMMERCIAL_HOD: 'FINANCE' };

const stageLabel = (slot) => STAGE_LABELS[String(slot || '').toUpperCase()] || String(slot || '');

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const clean = (v) => String(v ?? '').trim();

/** Subject of the PO/WO's thread. Stored with the first message and reused for every later reply. */
export function poWfThreadSubject(po) {
  const client = clean(po?.legal_name) || 'Commercial PO/WO';
  const poNo = clean(po?.po_wo_number);
  return poNo ? `Commercial PO/WO Approval — ${client} · ${poNo}` : `Commercial PO/WO Approval — ${client}`;
}

/** Body of one message in the thread, from the database event only. */
export function buildPoWfMailHtml({ po, workflow, event }) {
  const action = clean(event?.action);
  const actor = clean(event?.actor_name) || '—';
  const remarks = clean(event?.remarks);
  const stage = clean(event?.stage).toUpperCase();
  let update = '';
  let reviewPath = 'Commercial → PO/WO Management';

  if (action === 'submitted') {
    update = `<p><strong>PO/WO submitted for approval</strong> by ${escapeHtml(actor)}.</p>
<p>Next: ${escapeHtml(stageLabel('COMMERCIAL_MANAGER'))} signature.</p>
<p>Every later approval, return and the final OC details will continue in this email.</p>`;
  } else if (action === 'resubmitted') {
    update = `<p><strong>PO/WO resubmitted after correction</strong> (round ${escapeHtml(event?.round)}) by ${escapeHtml(actor)}.</p>
<p>Approval starts again from ${escapeHtml(stageLabel('COMMERCIAL_MANAGER'))}.</p>`;
  } else if (action === 'approved') {
    const next = NEXT_STAGE[stage];
    update = `<p><strong>${escapeHtml(stageLabel(stage))} approved and signed</strong> — ${escapeHtml(actor)}.</p>
${next ? `<p>Next: ${escapeHtml(stageLabel(next))}${next === 'FINANCE' ? ' (OC No., OC No. Date and Cost Center in Tally)' : ' signature'}.</p>` : ''}`;
    if (next === 'FINANCE') reviewPath = 'Finance → Master PO At Glance (Finance) / Commercial → PO/WO Management';
  } else if (action === 'returned') {
    update = `<p><strong>PO/WO returned</strong> by ${escapeHtml(stageLabel(stage))} (${escapeHtml(actor)}) to ${escapeHtml(stageLabel(event?.return_to))}.</p>`;
  } else if (action === 'completed') {
    const ocDate = clean(workflow?.oc_date);
    update = `<p><strong>Approval complete.</strong> Finance (${escapeHtml(actor)}) entered the OC details and signed.</p>
<ul>
<li><strong>OC No.</strong> ${escapeHtml(clean(po?.oc_number) || '—')}</li>
<li><strong>OC No. Date</strong> ${escapeHtml(ocDate || '—')}</li>
<li><strong>Cost Center in Tally</strong> ${escapeHtml(clean(workflow?.cost_center_tally) || '—')}</li>
</ul>`;
  }

  const facts = `<ul>
<li><strong>PO / WO No.</strong> ${escapeHtml(clean(po?.po_wo_number) || '—')}</li>
<li><strong>Client</strong> ${escapeHtml(clean(po?.legal_name) || '—')}</li>
${clean(po?.location_name) ? `<li><strong>Site</strong> ${escapeHtml(clean(po.location_name))}</li>` : ''}
</ul>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111">
${update}
${remarks ? `<p>Remarks: ${escapeHtml(remarks)}</p>` : ''}
${facts}
<p>Please review it in ${escapeHtml(reviewPath)}.</p>
<p>Regards,<br/>Indus ERP</p>
</div>`;
}

/** Email of a login (the PO Creator): profile, then Employee Master, then the auth account. */
export async function resolveUserEmail(db, userId) {
  if (!userId) return '';
  const { data: profile } = await db.from('profiles').select('email, employee_code').eq('id', userId).maybeSingle();
  const fromProfile = normalizeEmployeeEmail(profile?.email);
  if (isValidEmployeeEmail(fromProfile)) return fromProfile;
  if (profile?.employee_code) {
    const byCode = await resolveAssigneeEmail(db, profile.employee_code);
    if (byCode) return byCode;
  }
  const { data: emp } = await db
    .from('admin_ifsp_employee_master')
    .select('email_id')
    .eq('user_id', userId)
    .limit(1);
  const fromMaster = normalizeEmployeeEmail(emp?.[0]?.email_id);
  if (isValidEmployeeEmail(fromMaster)) return fromMaster;
  try {
    const { data: auth } = await db.auth.admin.getUserById(userId);
    const authEmail = normalizeEmployeeEmail(auth?.user?.email);
    if (isValidEmployeeEmail(authEmail)) return authEmail;
  } catch {
    /* ignore */
  }
  return '';
}

/**
 * Creator + assigned Commercial Manager / Commercial HOD / Finance, one entry per email address.
 * Only participants from the database payload are used.
 */
export async function collectPoWfRecipients(db, participants, resolvers = {}) {
  const byUser = resolvers.resolveUserEmail || resolveUserEmail;
  const byCode = resolvers.resolveAssigneeEmail || resolveAssigneeEmail;
  const recipients = [];
  const skipped = [];
  const seen = new Set();
  const add = (email, name, role) => {
    const key = email.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    recipients.push({ email, name, role });
  };

  const creatorId = participants?.creator_user_id || null;
  if (creatorId) {
    const email = await byUser(db, creatorId);
    if (email) add(email, '', 'CREATOR');
    else skipped.push({ role: 'CREATOR', reason: 'No email linked' });
  }
  for (const a of Array.isArray(participants?.assignees) ? participants.assignees : []) {
    const slot = clean(a?.slot).toUpperCase();
    if (!PO_WF_MAIL_SLOTS.includes(slot)) continue;
    const email = await byCode(db, a.employee_code);
    if (email) add(email, clean(a.employee_name), slot);
    else skipped.push({ role: slot, code: a.employee_code, name: a.employee_name, reason: 'No email linked' });
  }
  return { recipients, skipped };
}

async function loadMailEvent(db, poId) {
  const { data, error } = await db.rpc('cm_po_wf_mail_event', { p_po_id: poId });
  if (error) {
    const code = String(error.code || '');
    if (code === 'PGRST202' || code === '42883') {
      throw httpError(503, 'PO/WO approval emails are not set up on the server yet.');
    }
    throw httpError(500, 'Could not load the PO/WO approval event.');
  }
  return data || null;
}

/**
 * Email the latest approval action of a PO/WO into its thread.
 * @param {{ db: object, poId: string, caller: { userId: string, emails?: string[] }, senderMailboxId?: string }} p
 */
export async function notifyPoWfMail({ db, poId, caller, senderMailboxId, deps = {} }) {
  const send = deps.sendThreadedMail || sendThreadedMail;
  const sendDirect = deps.sendOutboundMail || sendOutboundMail;
  const mailConfigured = deps.isMailDispatchConfigured || isMailDispatchConfigured;
  const resolveSender = deps.resolveOutreachSender || resolveOutreachSender;

  if (!caller?.userId) throw httpError(401, 'Sign in again to send the email.');
  const id = clean(poId);
  if (!id) throw httpError(400, 'PO/WO id is missing.');

  const payload = await loadMailEvent(db, id);
  const event = payload?.event;
  if (!payload || !event || !PO_WF_MAIL_ACTIONS.includes(event.action)) {
    throw httpError(404, 'This PO/WO has no approval action to email.');
  }
  // Only the person who performed the action sends its email (the request cannot pick the event).
  if (!event.actor_id || event.actor_id !== caller.userId) {
    throw httpError(403, 'Only the person who performed the latest approval action can send its email.');
  }

  const { recipients, skipped } = await collectPoWfRecipients(db, payload.participants, deps);
  if (!recipients.length) {
    throw httpError(400, 'Nobody in this PO/WO approval has an email. Add emails in Employee Master / User Management.');
  }
  if (!mailConfigured()) throw httpError(503, MAIL_NOT_CONFIGURED_MESSAGE);
  const sender = await resolveSender(db, senderMailboxId, caller.emails || []);

  const key = `${PO_WF_MAIL_DEPARTMENT}:${id}:log:${event.id}`;
  const claim = await claimOcNotify(db, {
    key, department: PO_WF_MAIL_DEPARTMENT, ocId: id, event: event.action, userId: caller.userId,
  });
  if (claim.state === 'duplicate') return { ...(claim.result || { ok: true, sent: [] }), duplicate: true };
  if (claim.state === 'in_progress') throw httpError(409, 'This email is already being sent.');
  const idempotent = claim.state === 'claimed';

  try {
    const thread = await loadMailThread(db, PO_WF_MAIL_DEPARTMENT, id);
    const subject = thread?.subject || poWfThreadSubject(payload.po);
    const html = buildPoWfMailHtml(payload);
    const toList = recipients.map((r) => ({ email: r.email, name: r.name }));
    const sent = [];
    const failed = [];
    let threaded = false;
    try {
      const posted = await send({
        from: sender?.mail || undefined,
        fromName: sender?.display_name || undefined,
        toList,
        subject,
        html,
        replyToMessageId: thread?.latest_message_id || null,
        conversationId: thread?.conversation_id || null,
        mailboxHint: thread?.mailbox || null,
      });
      if (posted?.messageId) {
        await saveMailThread(db, PO_WF_MAIL_DEPARTMENT, {
          oc_id: id,
          mailbox: posted.mailbox || thread?.mailbox || sender?.mail || 'unknown',
          latest_message_id: posted.messageId,
          conversation_id: posted.conversationId || thread?.conversation_id || null,
          subject,
          recipients: toList,
        });
      } else if (!posted?.fallback) {
        throw httpError(502, 'Mail was accepted but the conversation id was not returned.');
      }
      threaded = Boolean(posted?.threaded);
      sent.push(...toList.map((r) => r.email));
    } catch (err) {
      // Last resort (same as PO At Glance): same subject and content, so people are still told.
      console.warn('[commercial/po-wo/notify] thread send failed — direct send', err?.message || err);
      for (const r of toList) {
        try {
          await sendDirect({ from: sender?.mail || undefined, fromName: sender?.display_name || undefined, to: r.email, subject, html });
          sent.push(r.email);
        } catch (sendErr) {
          failed.push({ email: r.email, error: sendErr?.message || 'Send failed' });
        }
      }
    }
    if (!sent.length) throw httpError(502, failed[0]?.error || 'Could not send the email.');
    const result = { ok: true, event: event.action, threaded, from: sender?.mail || null, sent, skipped, failed };
    if (idempotent) await completeOcNotify(db, key, result);
    return result;
  } catch (err) {
    if (idempotent) await failOcNotify(db, key, err?.message);
    throw err;
  }
}
