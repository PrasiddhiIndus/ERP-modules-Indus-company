/**
 * Commercial PO/WO Line helpers for Manpower / Training / Fire Tender / Fire Tender with Crew.
 * Fire Tender with Crew reuses manpower_details + rate_per_category. Row totals are Qty × Rate.
 */

export const COMMERCIAL_PO_LINES = ['Manpower', 'Training', 'Fire Tender', 'Fire Tender with Crew'];
export const FIRE_TENDER_WITH_CREW_LINE = 'Fire Tender with Crew';
export const CREW_ITEM_MANPOWER = 'manpower';
export const CREW_ITEM_TENDER = 'tender';

export function isFireTenderWithCrewLine(value) {
  const s = String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return s === 'fire tender with crew' || s === 'firetenderwithcrew' || s === 'ft with crew';
}

export function commercialPoLineFromOcSegment(seg) {
  const x = String(seg || '').trim();
  if (!x) return '';
  if (x === 'MANP' || x === 'BILL' || x === 'Manpower') return 'Manpower';
  if (x === 'TRNG' || x === 'Training') return 'Training';
  if (isFireTenderWithCrewLine(x) || x === 'FT with Crew') return FIRE_TENDER_WITH_CREW_LINE;
  if (x === 'FT' || x === 'Fire Tender' || x === 'FireTender') return 'Fire Tender';
  return '';
}

export function commercialPoDepartmentLabel(po) {
  const vRaw = String(po?.vertical || '').trim();
  if (vRaw === 'MANP' || vRaw === 'BILL') return 'Manpower';
  if (COMMERCIAL_PO_LINES.includes(vRaw)) return vRaw;
  if (isFireTenderWithCrewLine(vRaw)) return FIRE_TENDER_WITH_CREW_LINE;
  const oc = String(po?.ocNumber || po?.oc_number || '').trim();
  if (oc.startsWith('IFSPL-')) {
    const seg = oc.split('-')[1];
    const fromOc = commercialPoLineFromOcSegment(seg);
    if (fromOc) return fromOc;
  }
  return vRaw;
}

export function crewItemType(row) {
  const raw = String(row?.itemType || row?.item_type || '').trim().toLowerCase();
  return raw === CREW_ITEM_TENDER ? CREW_ITEM_TENDER : CREW_ITEM_MANPOWER;
}

export function crewItemTypeLabel(row) {
  return crewItemType(row) === CREW_ITEM_TENDER ? 'Fire Tender' : 'Manpower';
}

function moneyNumber(raw) {
  if (raw === '' || raw == null) return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export function crewRowTotal(qty, rate) {
  const total = moneyNumber(qty) * moneyNumber(rate);
  return Math.round(total * 100) / 100;
}

export function crewSectionTotals(manpowerDetails, ratePerCategory) {
  const rows = Array.isArray(manpowerDetails) ? manpowerDetails : [];
  const rates = Array.isArray(ratePerCategory) ? ratePerCategory : [];
  const lineTotals = rows.map((row, idx) => {
    const qty = row?.noOfManpower ?? row?.no_of_manpower ?? rates[idx]?.qty ?? 0;
    const rate = rates[idx]?.rate;
    return crewRowTotal(qty, rate);
  });
  const overall = lineTotals.reduce((sum, n) => sum + n, 0);
  return { lineTotals, overall: Math.round(overall * 100) / 100 };
}

export function persistManpowerDetailRows(rows, { crewLine = false } = {}) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const next = {
        designation: String(row?.designation || '').trim(),
        noOfManpower: String(row?.noOfManpower || '').replace(/\D/g, '').trim(),
        dutyPattern: crewLine && crewItemType(row) === CREW_ITEM_TENDER
          ? ''
          : String(row?.dutyPattern || '').trim(),
        customDutyPattern:
          !(crewLine && crewItemType(row) === CREW_ITEM_TENDER) && row?.dutyPattern === 'Custom'
            ? String(row?.customDutyPattern || '').trim()
            : '',
      };
      if (crewLine) next.itemType = crewItemType(row);
      return next;
    })
    .filter((row) => row.designation || row.noOfManpower || row.dutyPattern || row.customDutyPattern);
}

/**
 * Copy Description and Qty into Rate per Category from Manpower details
 * or Manpower/Tender details. Rate, SAC/HSN, escalations and penalty stay as entered.
 * Extra rate rows added by the user are kept.
 */
export function fetchRateRowsFromDetailRows(ratePerCategory, detailRows, emptyRateRow) {
  const details = Array.isArray(detailRows) ? detailRows : [];
  const rates = Array.isArray(ratePerCategory) ? ratePerCategory.map((row) => ({ ...(row || {}) })) : [];
  const blank = () => (typeof emptyRateRow === 'function' ? emptyRateRow() : { description: '', qty: '', rate: '' });
  details.forEach((row, idx) => {
    const base = rates[idx] && typeof rates[idx] === 'object' ? rates[idx] : blank();
    rates[idx] = {
      ...base,
      description: String(row?.designation ?? ''),
      qty: String(row?.noOfManpower ?? row?.no_of_manpower ?? '').replace(/\D/g, ''),
    };
  });
  return rates.length ? rates : [blank()];
}

export function loadManpowerDetailRow(row = {}) {
  const itemType = crewItemType(row);
  return {
    designation: row.designation || '',
    noOfManpower: row.noOfManpower ?? row.no_of_manpower ?? '',
    dutyPattern: itemType === CREW_ITEM_TENDER ? '' : (row.dutyPattern || row.duty_pattern || ''),
    customDutyPattern: itemType === CREW_ITEM_TENDER ? '' : (row.customDutyPattern || row.custom_duty_pattern || ''),
    itemType,
  };
}

function manpowerRowHasContent(row) {
  return Boolean(
    String(row?.designation || '').trim() ||
      String(row?.noOfManpower ?? row?.no_of_manpower ?? '').trim() ||
      String(row?.dutyPattern || row?.duty_pattern || '').trim() ||
      String(row?.customDutyPattern || row?.custom_duty_pattern || '').trim()
  );
}

function rateRowHasSavedContent(row) {
  const description = String(row?.description || row?.designation || '').trim();
  const qty = String(row?.qty ?? row?.quantity ?? row?.poQty ?? row?.po_qty ?? '').trim();
  const rate = String(row?.rate ?? '').trim();
  const hsn = String(row?.hsnSac ?? row?.hsn_sac ?? row?.sacHsn ?? row?.sac_hsn ?? '').trim();
  const material = String(row?.materialCode ?? row?.material_code ?? '').trim();
  if (description && description.toLowerCase() !== 'other') return true;
  if (qty && qty !== '0') return true;
  if (rate && rate !== '0') return true;
  return Boolean(hsn || material);
}

/**
 * Edit PO/WO: keep saved rate lines intact. Older POs often have rate categories
 * and an empty manpower_details array — do not sync blank manpower over those rates.
 * When manpower rows are missing, rebuild them from the saved rate description and qty.
 */
export function restorePoLineItemsForEdit({
  manpowerDetails,
  ratePerCategory,
  mapRateRow,
  emptyManpowerRow,
  emptyRateRow,
} = {}) {
  const loadedManpower = (Array.isArray(manpowerDetails) ? manpowerDetails : [])
    .map((row) => loadManpowerDetailRow(row))
    .filter(manpowerRowHasContent);
  const savedRates = (Array.isArray(ratePerCategory) ? ratePerCategory : []).map((row) =>
    typeof mapRateRow === 'function' ? mapRateRow(row) : { ...(row || {}) }
  );
  const ratesWithContent = savedRates.filter(rateRowHasSavedContent);
  const blankManpower = typeof emptyManpowerRow === 'function' ? emptyManpowerRow : () => ({
    designation: '',
    noOfManpower: '',
    dutyPattern: '',
    customDutyPattern: '',
    itemType: CREW_ITEM_MANPOWER,
  });
  const blankRate = typeof emptyRateRow === 'function' ? emptyRateRow : () => ({
    description: '',
    qty: '',
    rate: '',
  });

  if (loadedManpower.length) {
    return {
      manpowerDetails: loadedManpower,
      ratePerCategory: fetchRateRowsFromDetailRows(
        savedRates.length ? savedRates : [blankRate()],
        loadedManpower,
        blankRate
      ),
    };
  }

  if (ratesWithContent.length) {
    return {
      manpowerDetails: ratesWithContent.map((row) => ({
        ...blankManpower(),
        designation: String(row.description || row.designation || '').trim(),
        noOfManpower: String(row.qty ?? row.quantity ?? '').trim(),
      })),
      ratePerCategory: savedRates.length ? savedRates : ratesWithContent,
    };
  }

  return {
    manpowerDetails: [blankManpower()],
    ratePerCategory: savedRates.length ? savedRates : [blankRate()],
  };
}
