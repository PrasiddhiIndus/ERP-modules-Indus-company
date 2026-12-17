import { describe, expect, it } from 'vitest';
import {
  commercialPoRateSaveFields,
  fetchRateRowsFromDetailRows,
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

  it('keeps SAC/HSN in its field and keeps the saved numeric qty when manpower qty is blank', () => {
    const restored = restorePoLineItemsForEdit({
      manpowerDetails: [{ designation: 'Fireman', noOfManpower: '', dutyPattern: '8 hr-26/27' }],
      ratePerCategory: [{ description: 'Fireman', qty: 4, rate: 1500, hsnSac: '998519' }],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    expect(restored.ratePerCategory[0]).toMatchObject({
      description: 'Fireman',
      qty: '4',
      rate: 1500,
      hsnSac: '998519',
    });
    expect(restored.manpowerDetails[0].noOfManpower).toBe('');
  });

  it('fills a blank saved rate qty from manpower qty without moving SAC/HSN into Qty', () => {
    const restored = restorePoLineItemsForEdit({
      manpowerDetails: [{ designation: 'Firemen A', noOfManpower: '19', dutyPattern: '8 hr-26/27' }],
      ratePerCategory: [{ description: 'Firemen A', qty: 0, rate: 1327, hsnSac: '998519' }],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    expect(restored.ratePerCategory[0]).toMatchObject({
      description: 'Firemen A',
      qty: '19',
      rate: 1327,
      hsnSac: '998519',
    });
  });

  it('restores Fire Tender with Crew rates without copying SAC/HSN into Qty', () => {
    const restored = restorePoLineItemsForEdit({
      manpowerDetails: [
        { designation: 'MULTI-PURPOSE FIRE TENDER ON HIRE', noOfManpower: '1', itemType: 'tender' },
        { designation: 'DCPO', noOfManpower: '2', dutyPattern: '12 hr -30/31', itemType: 'manpower' },
      ],
      ratePerCategory: [
        { description: 'MULTI-PURPOSE FIRE TENDER ON HIRE', qty: 1, rate: 140000, hsnSac: '998599' },
        { description: 'DCPO', qty: 2, rate: 45000, hsnSac: '998599' },
      ],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    expect(restored.ratePerCategory[0]).toMatchObject({ qty: '1', hsnSac: '998599', rate: 140000 });
    expect(restored.ratePerCategory[1]).toMatchObject({ qty: '2', hsnSac: '998599', rate: 45000 });
    expect(restored.manpowerDetails[0]).toMatchObject({ itemType: 'tender', noOfManpower: '1' });
  });

  it('does not copy SAC/HSN digits from manpower Qty over a saved rate Qty', () => {
    const synced = fetchRateRowsFromDetailRows(
      [{ description: 'Fireman', hsnSac: '998519', qty: '2', rate: '25000' }],
      [{ designation: 'Fireman', noOfManpower: '998519' }]
    );
    expect(synced[0]).toMatchObject({ hsnSac: '998519', qty: '2' });
  });

  it('does not save SAC/HSN into Qty when rate Qty is still blank', () => {
    const synced = fetchRateRowsFromDetailRows(
      [{ description: 'Fireman', hsnSac: '998519', qty: '', rate: '25000' }],
      [{ designation: 'Fireman', noOfManpower: '998519' }]
    );
    expect(synced[0]).toMatchObject({ hsnSac: '998519', qty: '' });
    expect(commercialPoRateSaveFields(synced[0])).toMatchObject({ hsnSac: '998519', qty: 0 });
  });

  it('restores manpower Qty from the saved rate Qty when manpower Qty holds the SAC/HSN', () => {
    const restored = restorePoLineItemsForEdit({
      manpowerDetails: [
        { designation: 'Fireman', noOfManpower: '998519', dutyPattern: '8 hr-26/27' },
        { designation: 'Foam tender', noOfManpower: '998599', itemType: 'tender' },
      ],
      ratePerCategory: [
        { description: 'Fireman', qty: 2, rate: 25000, hsnSac: '998519' },
        { description: 'Foam tender', qty: 1, rate: 10000, hsnSac: '998599' },
      ],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    expect(restored.manpowerDetails[0].noOfManpower).toBe('2');
    expect(restored.manpowerDetails[1].noOfManpower).toBe('1');
    expect(restored.ratePerCategory[0]).toMatchObject({ qty: '2', hsnSac: '998519' });
    expect(restored.ratePerCategory[1]).toMatchObject({ qty: '1', hsnSac: '998599' });
  });

  it('keeps SAC/HSN and Qty separate across a second Edit restore and save payload', () => {
    const first = restorePoLineItemsForEdit({
      manpowerDetails: [{ designation: 'DCPO', noOfManpower: '2', dutyPattern: '12 hr -30/31', itemType: 'manpower' }],
      ratePerCategory: [{ description: 'DCPO', qty: 2, rate: 45000, hsnSac: '998599' }],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    const saved = commercialPoRateSaveFields(first.ratePerCategory[0]);
    const second = restorePoLineItemsForEdit({
      manpowerDetails: first.manpowerDetails,
      ratePerCategory: [{ ...first.ratePerCategory[0], ...saved }],
      emptyManpowerRow: emptyManpower,
      emptyRateRow: emptyRate,
    });
    expect(saved).toMatchObject({ hsnSac: '998599', qty: 2 });
    expect(second.ratePerCategory[0]).toMatchObject({ hsnSac: '998599', qty: '2' });
    expect(second.manpowerDetails[0].noOfManpower).toBe('2');
  });

  it('saves SAC/HSN and Qty as separate fields after a blank manpower sync', () => {
    const synced = fetchRateRowsFromDetailRows(
      [{ description: 'Fireman', hsnSac: '998519', qty: '4', rate: '1500' }],
      [{ designation: 'Fireman', noOfManpower: '' }]
    );
    expect(commercialPoRateSaveFields(synced[0])).toEqual({
      description: 'Fireman',
      hsnSac: '998519',
      materialCode: '',
      qty: 4,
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
