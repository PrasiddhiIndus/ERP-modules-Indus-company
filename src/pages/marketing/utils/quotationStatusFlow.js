/** Quotation Tracker pipeline statuses shown in the status dropdown. */
export const QUOTATION_PIPELINE_STATUSES = ['Sent', 'Reject', 'Cancel'];

export function normalizeQuotationStatus(status) {
  const raw = String(status || '').trim();
  if (!raw) return 'Sent';
  if (/^reject/i.test(raw)) return 'Reject';
  if (/^cancel/i.test(raw)) return 'Cancel';
  if (/^sent$/i.test(raw)) return 'Sent';
  return raw;
}

/** Enquiry Master status when a quotation status is chosen. */
export function enquiryStatusFromQuotation(status) {
  const normalized = normalizeQuotationStatus(status);
  if (normalized === 'Reject') return 'Lost';
  if (normalized === 'Cancel') return 'Postpone';
  return null;
}

/** Reject / Cancel must not continue to Purchase Order. */
export function canConvertQuotationToPurchaseOrder(status) {
  const normalized = normalizeQuotationStatus(status);
  return normalized !== 'Reject' && normalized !== 'Cancel';
}

export function quotationConvertLabel({ converted, status }) {
  if (converted) return 'Converted';
  const normalized = normalizeQuotationStatus(status);
  if (normalized === 'Reject') return 'Rejected';
  if (normalized === 'Cancel') return 'Cancelled';
  return 'Convert';
}

export function resolveEnquiryMasterStatus(enquiry) {
  const status = String(enquiry?.status || '').trim();
  if (/^lost$/i.test(status)) return 'Lost';
  if (/^postpone$/i.test(status)) return 'Postpone';
  if (enquiry?.enquiryPoStatus === 'Closed') return 'Closed';
  return 'Open';
}
