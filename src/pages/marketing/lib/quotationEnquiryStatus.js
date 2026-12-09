/** Quotation status ↔ Enquiry Master status rules. */

export const QUOTATION_STATUS_OPTIONS = [
  { value: 'Sent', label: 'Sent' },
  { value: 'Reject', label: 'Reject' },
  { value: 'Cancel', label: 'Cancel' },
];

export function normalizeQuotationStatus(status) {
  const raw = String(status || '').trim();
  const lower = raw.toLowerCase();
  if (lower === 'reject' || lower === 'rejected') return 'Reject';
  if (lower === 'cancel' || lower === 'cancelled' || lower === 'canceled') return 'Cancel';
  if (lower === 'sent') return 'Sent';
  return raw || 'Sent';
}

/** Enquiry Master "Enquiry Status" value driven by quotation status. */
export function enquiryStatusFromQuotationStatus(quotationStatus) {
  const status = normalizeQuotationStatus(quotationStatus);
  if (status === 'Reject') return 'Lost';
  if (status === 'Cancel') return 'Postpone';
  if (status === 'Sent') return 'Open';
  return null;
}

/** Reject / Cancel cannot convert to purchase order. */
export function isQuotationBlockedFromPo(quotationStatus) {
  const status = normalizeQuotationStatus(quotationStatus);
  return status === 'Reject' || status === 'Cancel';
}

export function quotationStatusBadgeClass(quotationStatus) {
  const status = normalizeQuotationStatus(quotationStatus);
  if (status === 'Sent') return 'bg-green-100 text-green-700 border border-green-200';
  if (status === 'Reject') return 'bg-red-100 text-red-800 border border-red-200';
  if (status === 'Cancel') return 'bg-amber-100 text-amber-900 border border-amber-200';
  return 'bg-gray-100 text-gray-700 border border-gray-200';
}

export function displayEnquiryLifecycleStatus(enquiry) {
  if (enquiry?.enquiryPoStatus === 'Closed') return 'Closed';
  const status = String(enquiry?.status || '').trim();
  if (status === 'Lost' || status === 'Postpone' || status === 'Open') return status;
  return 'Open';
}

export function enquiryLifecycleBadgeClass(label) {
  if (label === 'Closed') return 'bg-gray-200 text-gray-700 border-gray-300';
  if (label === 'Lost') return 'bg-red-50 text-red-800 border-red-200';
  if (label === 'Postpone') return 'bg-amber-50 text-amber-900 border-amber-200';
  return 'bg-emerald-50 text-emerald-800 border-emerald-200';
}

/** Status values allowed in the Quotation form dropdown. */
export function formQuotationStatus(status) {
  const normalized = normalizeQuotationStatus(status);
  if (normalized === 'Reject' || normalized === 'Cancel' || normalized === 'Sent') return normalized;
  return 'Sent';
}

/**
 * Persist Enquiry Master status from the linked quotation status.
 * Reject → Lost, Cancel → Postpone, Sent → Open.
 */
export async function syncEnquiryStatusFromQuotation(supabase, {
  enquiryId,
  quotationId = null,
  quotationStatus,
  userId = null,
  markConverted = false,
}) {
  if (!enquiryId) return { ok: false, reason: 'missing_enquiry' };
  const enquiryStatus = enquiryStatusFromQuotationStatus(quotationStatus);
  const patch = {
    updated_at: new Date().toISOString(),
  };
  if (userId) patch.updated_by = userId;
  if (markConverted) {
    patch.is_converted_to_quotation = true;
    if (quotationId) patch.converted_quotation_id = quotationId;
  }
  if (enquiryStatus) patch.status = enquiryStatus;

  const { error } = await supabase.from('marketing_enquiries').update(patch).eq('id', enquiryId);
  if (error) {
    console.error('Could not sync enquiry status from quotation:', error);
    return { ok: false, error };
  }
  return { ok: true, enquiryStatus };
}
