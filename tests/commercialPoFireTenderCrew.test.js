import { describe, expect, it } from 'vitest';
import {
  COMMERCIAL_PO_LINES,
  FIRE_TENDER_WITH_CREW_LINE,
  commercialPoDepartmentLabel,
  commercialPoLineFromOcSegment,
  crewItemType,
  crewRowTotal,
  crewSectionTotals,
  isFireTenderWithCrewLine,
  fetchRateRowsFromDetailRows,
  loadManpowerDetailRow,
  persistManpowerDetailRows,
} from '../src/utils/poManpowerTenderDetails.js';
import { resolveBillingVerticalKey } from '../src/utils/billingPoListFilters.js';
import { PO_ENTRY_FIELD, canEditPoEntryField } from '../src/utils/poEntryFieldPermissions.js';

describe('Commercial PO Line options', () => {
  it('keeps the existing lines and adds Fire Tender with Crew', () => {
    expect(COMMERCIAL_PO_LINES).toEqual(['Manpower', 'Training', 'Fire Tender', 'Fire Tender with Crew']);
  });

  it('recognises Fire Tender with Crew without treating plain Fire Tender as the new line', () => {
    expect(isFireTenderWithCrewLine('Fire Tender with Crew')).toBe(true);
    expect(isFireTenderWithCrewLine('Fire Tender')).toBe(false);
    expect(commercialPoLineFromOcSegment('Fire Tender with Crew')).toBe(FIRE_TENDER_WITH_CREW_LINE);
    expect(commercialPoLineFromOcSegment('Fire Tender')).toBe('Fire Tender');
    expect(commercialPoLineFromOcSegment('FT')).toBe('Fire Tender');
    expect(commercialPoLineFromOcSegment('Manpower')).toBe('Manpower');
  });

  it('labels saved PO lines for the Commercial list and view', () => {
    expect(commercialPoDepartmentLabel({ vertical: 'MANP' })).toBe('Manpower');
    expect(commercialPoDepartmentLabel({ vertical: 'Training' })).toBe('Training');
    expect(commercialPoDepartmentLabel({ vertical: 'Fire Tender' })).toBe('Fire Tender');
    expect(commercialPoDepartmentLabel({ vertical: 'Fire Tender with Crew' })).toBe('Fire Tender with Crew');
    expect(commercialPoDepartmentLabel({ ocNumber: 'IFSPL-Fire Tender with Crew-OC-26/27-00012' })).toBe('Fire Tender with Crew');
  });

  it('keeps Fire Tender with Crew POs visible under the existing Fire Tender billing line', () => {
    expect(resolveBillingVerticalKey({ vertical: 'Fire Tender with Crew' })).toBe('fire_tender');
    expect(resolveBillingVerticalKey({ vertical: 'Fire Tender' })).toBe('fire_tender');
    expect(resolveBillingVerticalKey({ vertical: 'Manpower' })).toBe('manpower');
  });

  it('keeps rate entry in Rate per Category and off the Manpower/Tender details table', async () => {
    expect(canEditPoEntryField({ role: 'executive', team: 'HR' }, PO_ENTRY_FIELD.MANPOWER_DETAILS)).toBe(true);
    expect(canEditPoEntryField({ role: 'executive', team: 'HR' }, PO_ENTRY_FIELD.PO_FINANCIALS)).toBe(false);
    expect(canEditPoEntryField({ role: 'executive', team: 'Commercial' }, PO_ENTRY_FIELD.PO_FINANCIALS)).toBe(true);
    expect(canEditPoEntryField({ role: 'executive', team: 'Billing' }, PO_ENTRY_FIELD.PO_FINANCIALS)).toBe(true);

    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/pages/sales/POEntry.jsx', import.meta.url), 'utf8');
    const formStart = source.indexOf("key={`mp-tender-detail-${idx}`}");
    const formTableStart = source.lastIndexOf('<table', formStart);
    const formEnd = source.indexOf('</table>', formStart);
    const formTable = source.slice(formTableStart, formEnd);
    expect(formTable).toContain('Duty pattern');
    expect(formTable).not.toContain('Rate (₹)');
    expect(formTable).not.toContain('Total (₹)');
    expect(formTable).not.toContain('Overall total');

    const viewStart = source.indexOf('title="Manpower/Tender details"');
    const viewEnd = source.indexOf('</PoViewSection>', viewStart);
    const viewTable = source.slice(viewStart, viewEnd);
    expect(viewTable).toContain('Duty pattern');
    expect(viewTable).not.toContain('Rate (₹)');
    expect(viewTable).not.toContain('Total (₹)');
    expect(viewTable).not.toContain('Overall total');
    const rateStart = source.indexOf('>Rate per Category</label>');
    const rateTableStart = source.indexOf('<table', rateStart);
    const rateTableEnd = source.indexOf('</table>', rateTableStart);
    const rateTable = source.slice(rateTableStart, rateTableEnd);
    expect(rateTable).toContain('Rate (₹)');
    expect(rateTable).toContain('Total (₹)');
    expect(rateTable).toContain('crewRowTotal(r.qty, r.rate)');

    const viewRatesStart = source.indexOf('title="Rates"');
    const viewRatesEnd = source.indexOf('</PoViewSection>', viewRatesStart);
    const viewRates = source.slice(viewRatesStart, viewRatesEnd);
    expect(viewRates).toContain('Total (₹)');
    expect(viewRates).toContain('crewRowTotal(row.qty ?? row.quantity, row.rate)');
  });
});

describe('Manpower/Tender details totals', () => {
  const details = [
    { designation: 'Fireman', noOfManpower: '4', dutyPattern: '8 hr -30/31', itemType: 'manpower' },
    { designation: 'Foam tender', noOfManpower: '2', itemType: 'tender' },
  ];
  const rates = [
    { qty: 4, rate: 1500 },
    { qty: 2, rate: 25000 },
  ];

  it('calculates row totals and the overall total from qty and rate', () => {
    expect(crewRowTotal(4, 1500)).toBe(6000);
    expect(crewRowTotal('', 1500)).toBe(0);
    expect(crewSectionTotals(details, rates)).toEqual({
      lineTotals: [6000, 50000],
      overall: 56000,
    });
  });

  it('persists item type only for the crew line and keeps existing manpower rows unchanged', () => {
    const existing = persistManpowerDetailRows([
      { designation: 'Supervisor', noOfManpower: '1', dutyPattern: 'Custom', customDutyPattern: 'Night' },
    ]);
    expect(existing).toEqual([
      { designation: 'Supervisor', noOfManpower: '1', dutyPattern: 'Custom', customDutyPattern: 'Night' },
    ]);

    const crew = persistManpowerDetailRows(details, { crewLine: true });
    expect(crew[0]).toMatchObject({ designation: 'Fireman', noOfManpower: '4', itemType: 'manpower' });
    expect(crew[1]).toMatchObject({ designation: 'Foam tender', noOfManpower: '2', dutyPattern: '', itemType: 'tender' });

    const corrected = persistManpowerDetailRows(
      [{ designation: 'Fireman', noOfManpower: '998519', dutyPattern: '8 hr -30/31', itemType: 'manpower' }],
      { crewLine: true, rateRows: [{ hsnSac: '998519', qty: 4 }] }
    );
    expect(corrected[0]).toMatchObject({ noOfManpower: '4', itemType: 'manpower' });
  });

  it('fetches Rate per Category items from manpower and tender rows and keeps rate editable', () => {
    const fetched = fetchRateRowsFromDetailRows(
      [
        { description: 'Old', qty: '1', rate: '1500', hsnSac: '9985' },
        { description: '', qty: '', rate: '25000', materialCode: 'FT-1' },
        { description: 'Extra editable row', qty: '9', rate: '10' },
      ],
      details
    );
    expect(fetched).toHaveLength(3);
    expect(fetched[0]).toMatchObject({ description: 'Fireman', qty: '4', rate: '1500', hsnSac: '9985' });
    expect(fetched[1]).toMatchObject({ description: 'Foam tender', qty: '2', rate: '25000', materialCode: 'FT-1' });
    expect(fetched[2]).toMatchObject({ description: 'Extra editable row', qty: '9', rate: '10' });

    const manpowerOnly = fetchRateRowsFromDetailRows(
      [{ description: '', qty: '', rate: '800' }],
      [{ designation: 'Supervisor', noOfManpower: '3' }]
    );
    expect(manpowerOnly[0]).toMatchObject({ description: 'Supervisor', qty: '3', rate: '800' });

    const kept = fetchRateRowsFromDetailRows(
      [{ description: 'Fireman', qty: '4', rate: '1500', hsnSac: '998519' }],
      [{ designation: 'Fireman', noOfManpower: '' }]
    );
    expect(kept[0]).toMatchObject({ description: 'Fireman', qty: '4', rate: '1500', hsnSac: '998519' });
  });

  it('loads legacy manpower rows as manpower and restores tender rows', () => {
    expect(crewItemType({ designation: 'Helper' })).toBe('manpower');
    expect(loadManpowerDetailRow({ designation: 'Helper', no_of_manpower: '3', duty_pattern: '12 hr -30/31' })).toMatchObject({
      designation: 'Helper',
      noOfManpower: '3',
      dutyPattern: '12 hr -30/31',
      itemType: 'manpower',
    });
    expect(loadManpowerDetailRow({ designation: 'Water tender', noOfManpower: '1', item_type: 'tender', dutyPattern: 'ignored' })).toMatchObject({
      itemType: 'tender',
      dutyPattern: '',
    });
  });
});
