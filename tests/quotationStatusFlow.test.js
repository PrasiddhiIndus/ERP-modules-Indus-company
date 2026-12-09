import { describe, expect, it } from 'vitest';
import {
  canConvertQuotationToPurchaseOrder,
  enquiryStatusFromQuotation,
  normalizeQuotationStatus,
  quotationConvertLabel,
  resolveEnquiryMasterStatus,
} from '../src/pages/marketing/utils/quotationStatusFlow';

describe('quotationStatusFlow', () => {
  it('maps Reject to Lost and Cancel to Postpone', () => {
    expect(enquiryStatusFromQuotation('Reject')).toBe('Lost');
    expect(enquiryStatusFromQuotation('Cancel')).toBe('Postpone');
    expect(enquiryStatusFromQuotation('Sent')).toBeNull();
  });

  it('blocks convert after Reject or Cancel', () => {
    expect(canConvertQuotationToPurchaseOrder('Sent')).toBe(true);
    expect(canConvertQuotationToPurchaseOrder('Reject')).toBe(false);
    expect(canConvertQuotationToPurchaseOrder('Cancel')).toBe(false);
  });

  it('labels convert column for Reject / Cancel', () => {
    expect(quotationConvertLabel({ converted: false, status: 'Reject' })).toBe('Rejected');
    expect(quotationConvertLabel({ converted: false, status: 'Cancel' })).toBe('Cancelled');
    expect(quotationConvertLabel({ converted: true, status: 'Reject' })).toBe('Converted');
  });

  it('resolves enquiry master status from Lost / Postpone / Closed', () => {
    expect(resolveEnquiryMasterStatus({ status: 'Lost' })).toBe('Lost');
    expect(resolveEnquiryMasterStatus({ status: 'Postpone' })).toBe('Postpone');
    expect(resolveEnquiryMasterStatus({ status: 'Converted', enquiryPoStatus: 'Closed' })).toBe('Closed');
    expect(resolveEnquiryMasterStatus({ status: 'Converted', enquiryPoStatus: 'Open' })).toBe('Open');
  });

  it('normalizes reject/cancel variants', () => {
    expect(normalizeQuotationStatus('rejected')).toBe('Reject');
    expect(normalizeQuotationStatus('Cancelled')).toBe('Cancel');
  });
});
