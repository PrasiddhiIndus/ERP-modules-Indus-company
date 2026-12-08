import { describe, expect, it } from 'vitest';
import {
  displayEnquiryLifecycleStatus,
  enquiryStatusFromQuotationStatus,
  formQuotationStatus,
  isQuotationBlockedFromPo,
  normalizeQuotationStatus,
} from '../src/pages/marketing/lib/quotationEnquiryStatus';

describe('quotationEnquiryStatus', () => {
  it('normalises reject/cancel aliases', () => {
    expect(normalizeQuotationStatus('Rejected')).toBe('Reject');
    expect(normalizeQuotationStatus('Cancelled')).toBe('Cancel');
    expect(formQuotationStatus('Draft')).toBe('Sent');
  });

  it('maps quotation status to enquiry status', () => {
    expect(enquiryStatusFromQuotationStatus('Reject')).toBe('Lost');
    expect(enquiryStatusFromQuotationStatus('Cancel')).toBe('Postpone');
    expect(enquiryStatusFromQuotationStatus('Sent')).toBe('Open');
  });

  it('blocks purchase-order conversion for reject and cancel', () => {
    expect(isQuotationBlockedFromPo('Reject')).toBe(true);
    expect(isQuotationBlockedFromPo('Cancel')).toBe(true);
    expect(isQuotationBlockedFromPo('Sent')).toBe(false);
  });

  it('prefers Closed when a purchase order exists', () => {
    expect(displayEnquiryLifecycleStatus({ enquiryPoStatus: 'Closed', status: 'Lost' })).toBe('Closed');
    expect(displayEnquiryLifecycleStatus({ enquiryPoStatus: 'Open', status: 'Lost' })).toBe('Lost');
    expect(displayEnquiryLifecycleStatus({ enquiryPoStatus: 'Open', status: 'Postpone' })).toBe('Postpone');
  });
});
