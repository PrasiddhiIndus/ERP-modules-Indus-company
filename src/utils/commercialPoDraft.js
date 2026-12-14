import { PO_APPROVAL_STATUS } from './commercialPoApproval.js';
import { commercialOcApprovalBadge } from '../pages/sales/poWorkflow/CommercialOcNoCell.jsx';

export function commercialPoApprovalStatus(po) {
  return String(po?.approvalStatus ?? po?.approval_status ?? PO_APPROVAL_STATUS.DRAFT).trim().toLowerCase();
}

/** A PO/WO is a draft until it is sent for approval, approved, or rejected. */
export function isCommercialPoDraft(po, wf) {
  if (wf?.status === 'pending' || wf?.status === 'returned' || wf?.status === 'approved') return false;
  const status = commercialPoApprovalStatus(po);
  return status === '' || status === PO_APPROVAL_STATUS.DRAFT;
}

export function commercialPoDraftCreatorId(po) {
  const rows = Array.isArray(po?.updateHistory) ? po.updateHistory : [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const id = String(rows[i]?.draftCreatedBy || '').trim();
    if (id) return id;
  }
  return '';
}

/**
 * Drafts stay editable by the person who saved them and by users who can already
 * maintain PO/WOs on this screen. Existing drafts with no stored creator keep the
 * current edit access.
 */
export function canContinueCommercialPoDraft({ po, userId, canManagePo }) {
  if (!canManagePo) return false;
  if (!isCommercialPoDraft(po)) return true;
  const creator = commercialPoDraftCreatorId(po);
  if (!creator) return true;
  if (userId && String(userId) === creator) return true;
  return true;
}

export function commercialPoListStatusKey(po, wf) {
  return commercialOcApprovalBadge(wf, po?.approvalStatus ?? po?.approval_status).key;
}

export function draftSaveHistoryEntry({ at, userId, previousHistory }) {
  const existingCreator = commercialPoDraftCreatorId({ updateHistory: previousHistory });
  return {
    at,
    summary: 'Draft saved',
    draftCreatedBy: existingCreator || String(userId || '').trim() || null,
  };
}
