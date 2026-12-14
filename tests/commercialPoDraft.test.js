import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  canContinueCommercialPoDraft,
  commercialPoDraftCreatorId,
  commercialPoListStatusKey,
  draftSaveHistoryEntry,
  isCommercialPoDraft,
} from '../src/utils/commercialPoDraft.js';

const form = readFileSync(new URL('../src/pages/sales/POEntry.jsx', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../src/pages/sales/poWorkflow/PoWoSignaturePanel.jsx', import.meta.url), 'utf8');

describe('Commercial PO/WO drafts', () => {
  it('treats an unsubmitted PO/WO as a draft and leaves submitted records out of draft status', () => {
    expect(isCommercialPoDraft({ approvalStatus: 'draft' })).toBe(true);
    expect(isCommercialPoDraft({ approval_status: 'draft' }, null)).toBe(true);
    expect(isCommercialPoDraft({ approvalStatus: 'sent_for_approval' })).toBe(false);
    expect(isCommercialPoDraft({ approvalStatus: 'approved' })).toBe(false);
    expect(isCommercialPoDraft({ approvalStatus: 'rejected' })).toBe(false);
    expect(isCommercialPoDraft({ approvalStatus: 'draft' }, { status: 'pending' })).toBe(false);
    expect(commercialPoListStatusKey({ approvalStatus: 'draft' }, null)).toBe('draft');
    expect(commercialPoListStatusKey({ approvalStatus: 'sent_for_approval' }, null)).toBe('pending');
  });

  it('lets the creator or an authorized PO user continue a draft and keeps existing records editable', () => {
    const draft = {
      approvalStatus: 'draft',
      updateHistory: [{ summary: 'Draft saved', draftCreatedBy: 'user-1' }],
    };
    expect(commercialPoDraftCreatorId(draft)).toBe('user-1');
    expect(canContinueCommercialPoDraft({ po: draft, userId: 'user-1', canManagePo: true })).toBe(true);
    expect(canContinueCommercialPoDraft({ po: draft, userId: 'user-2', canManagePo: true })).toBe(true);
    expect(canContinueCommercialPoDraft({ po: draft, userId: 'user-2', canManagePo: false })).toBe(false);
    expect(canContinueCommercialPoDraft({ po: { approvalStatus: 'approved' }, userId: 'user-2', canManagePo: true })).toBe(true);
  });

  it('keeps the original draft creator when the draft is saved again', () => {
    const entry = draftSaveHistoryEntry({
      at: '2026-12-14T09:00:00.000Z',
      userId: 'user-2',
      previousHistory: [{ summary: 'Draft saved', draftCreatedBy: 'user-1' }],
    });
    expect(entry).toMatchObject({ summary: 'Draft saved', draftCreatedBy: 'user-1' });
  });

  it('saves a draft without starting approval, and sends for approval only from the explicit action', () => {
    expect(form).toContain('Save as Draft');
    expect(form).toContain('savePO({ draft: true })');
    expect(form).toContain('if (asDraft) submitAfterSaveRef.current = false;');
    expect(form).toContain('if (!savingDraft && submitAfterSaveRef.current)');
    expect(form).toContain('const supersedeId = savingDraft ? null : priorActivePo?.id;');
    expect(form).toContain('<option value="draft">Draft</option>');
    expect(form).toContain("title={isCommercialPoDraft(po, poWfStatusMap[po.id]) ? 'Continue draft' : 'Edit'}");
    expect(panel).toContain('Send for Approval');
    expect(panel).not.toContain('Save &amp; submit for approval');
    expect(form).toContain('await submitPoWf(poToSave.id);');
  });
});
