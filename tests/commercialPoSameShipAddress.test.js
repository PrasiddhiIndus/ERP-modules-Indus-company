import { describe, expect, it } from 'vitest';
import {
  PO_ENTRY_FIELD,
  applyPoEntryFieldAclOnSave,
  canEditPoEntryField,
} from '../src/utils/poEntryFieldPermissions.js';
import {
  deriveBillToShipToPinSameForPoEntry,
  deriveBillToShipToPinSameFromPo,
  shipToPincodeForPoSave,
} from '../src/utils/poPincodeFields.js';

const commercial = { role: 'executive', team: 'Commercial' };
const billing = { role: 'executive', team: 'Billing' };

describe('Commercial PO same ship address control', () => {
  it('lets Commercial edit the same-as-ship fields used by the checkbox', () => {
    expect(canEditPoEntryField(commercial, PO_ENTRY_FIELD.PINCODE_BILL_TO)).toBe(true);
    expect(canEditPoEntryField(commercial, PO_ENTRY_FIELD.SHIPPING_ADDRESS)).toBe(true);
    expect(canEditPoEntryField(commercial, PO_ENTRY_FIELD.PINCODE_SHIP_TO)).toBe(true);
  });

  it('does not change Billing field access', () => {
    expect(canEditPoEntryField(billing, PO_ENTRY_FIELD.PINCODE_BILL_TO)).toBe(true);
    expect(canEditPoEntryField(billing, PO_ENTRY_FIELD.PINCODE_SHIP_TO)).toBe(false);
  });

  it('keeps a Commercial save of a distinct ship-to pin and address', () => {
    const saved = applyPoEntryFieldAclOnSave({
      userProfile: commercial,
      prevPo: {
        billingAddress: 'Bill street',
        shippingAddress: '',
        pincode: '380001',
        shipToPincode: null,
      },
      nextPo: {
        billingAddress: 'Bill street',
        shippingAddress: 'Ship street',
        pincode: '380001',
        shipToPincode: '380015',
        billToShipToPinSame: false,
      },
    });
    expect(saved.shippingAddress).toBe('Ship street');
    expect(saved.shipToPincode).toBe('380015');
    expect(saved.billToShipToPinSame).toBe(false);
  });

  it('reopens a saved PO with a different ship-to address as unchecked', () => {
    expect(deriveBillToShipToPinSameFromPo({ pincode: '380001', shipToPincode: null })).toBe(true);
    expect(deriveBillToShipToPinSameForPoEntry({
      pincode: '380001',
      billingAddress: 'Bill street',
      shippingAddress: 'Ship street',
    })).toBe(false);
    expect(deriveBillToShipToPinSameForPoEntry({
      pincode: '380001',
      billingAddress: 'Bill street',
      shippingAddress: '',
    })).toBe(true);
    expect(shipToPincodeForPoSave({ billToShipToPinSame: true, shipToPincode: '380015' })).toBe(null);
    expect(shipToPincodeForPoSave({ billToShipToPinSame: false, shipToPincode: '380015' })).toBe('380015');
  });
});
