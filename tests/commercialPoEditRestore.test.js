import { describe, expect, it } from 'vitest';
import {
  restorePoLineItemsForEdit,
} from '../src/utils/poManpowerTenderDetails.js';
import {
  applyPoEntryFieldAclOnSave,
  getPoEntryAllowedClientKeys,
  getPoEntryAllowedDbColumns,
} from '../src/utils/poEntryFieldPermissions.js';

const emptyManpower = () => ({
  designation: '',
  noOfManpower: '',
  dutyPattern: '',
  customDutyPattern: '',
  itemType: 'manpower',
});
const emptyRate = () => ({
  description: '',
  hsnSac: '',
  materialCode: '',
  qty: '',
  rate: '',
  penalty: '',
});

describe('Commercial PO Edit restore', () => {
  it('keeps saved manpower lines, duty patterns and matching rate amounts', () => {
    const restored = restorePoLineItemsForEdit({
      manpowerDetails: [
        { designation: 'Safety Supervisor', noOfManpower: '300', dutyPattern: '12 hr- 30/31 (G-Shift)' },
        { designation: 'Scaffolding Expert', noOfManpower: '50', dutyPattern: '12 hr - 26/27 (G-Shift)' },
      ],
      ratePerCategory: [
        { description: 'Safety Supervisor', qty: 300, rate: 2900, hsnSac: '998513' },
        { description: 'Scaffolding Expert', qty: 50, rate: 3850, hsnSac: '998719' },
      ],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    expect(restored.manpowerDetails).toHaveLength(2);
    expect(restored.manpowerDetails[0]).toMatchObject({
      designation: 'Safety Supervisor',
      noOfManpower: '300',
      dutyPattern: '12 hr- 30/31 (G-Shift)',
    });
    expect(restored.ratePerCategory[0]).toMatchObject({
      description: 'Safety Supervisor',
      qty: '300',
      rate: 2900,
      hsnSac: '998513',
    });
    expect(restored.ratePerCategory[1]).toMatchObject({
      description: 'Scaffolding Expert',
      qty: '50',
      rate: 3850,
      hsnSac: '998719',
    });
  });

  it('rebuilds manpower lines from saved rates when manpower_details is empty, without wiping HSN or rate', () => {
    const restored = restorePoLineItemsForEdit({
      manpowerDetails: [],
      ratePerCategory: [
        { description: 'Fireman', qty: 1248, rate: 1251, hsn_sac: '998519' },
        { description: 'DCPO', qty: 18, rate: 31500, hsnSac: '998519' },
      ],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
      mapRateRow: (r) => ({
        description: r.description || '',
        hsnSac: r.hsnSac ?? r.hsn_sac ?? '',
        materialCode: '',
        qty: r.qty ?? '',
        rate: r.rate ?? '',
        penalty: 0,
      }),
    });
    expect(restored.manpowerDetails).toEqual([
      expect.objectContaining({ designation: 'Fireman', noOfManpower: '1248' }),
      expect.objectContaining({ designation: 'DCPO', noOfManpower: '18' }),
    ]);
    expect(restored.ratePerCategory[0]).toMatchObject({
      description: 'Fireman',
      qty: 1248,
      rate: 1251,
      hsnSac: '998519',
    });
    expect(restored.ratePerCategory[1]).toMatchObject({
      description: 'DCPO',
      qty: 18,
      rate: 31500,
      hsnSac: '998519',
    });
  });

  it('does not treat a blank Other/0 rate row as saved line items', () => {
    const restored = restorePoLineItemsForEdit({
      manpowerDetails: [],
      ratePerCategory: [{ description: 'Other', qty: 0, rate: 0, hsnSac: '' }],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    expect(restored.manpowerDetails).toEqual([emptyManpower()]);
    expect(restored.ratePerCategory[0]).toMatchObject({ description: 'Other', qty: 0, rate: 0 });
  });

  it('lets Commercial users keep reimbursement selections on create and edit', () => {
    const commercial = { role: 'executive', team: 'Commercial' };
    expect(getPoEntryAllowedClientKeys(commercial).has('reimbursementType')).toBe(true);
    expect(getPoEntryAllowedDbColumns(commercial).has('reimbursement_type')).toBe(true);

    const created = applyPoEntryFieldAclOnSave({
      userProfile: commercial,
      prevPo: null,
      nextPo: {
        legalName: 'Client',
        reimbursementType: 'gratuity,bonus',
        reimbursementOther: '',
      },
    });
    expect(created.reimbursementType).toBe('gratuity,bonus');

    const edited = applyPoEntryFieldAclOnSave({
      userProfile: commercial,
      prevPo: { reimbursementType: 'nh_ph', reimbursementOther: '' },
      nextPo: { reimbursementType: 'gratuity,other', reimbursementOther: 'Uniform' },
    });
    expect(edited.reimbursementType).toBe('gratuity,other');
    expect(edited.reimbursementOther).toBe('Uniform');
  });
});
