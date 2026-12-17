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

function rateHsnDigits(row) {
  return String(row?.hsnSac ?? row?.hsn_sac ?? row?.sacHsn ?? row?.sac_hsn ?? '').replace(/\D/g, '');
}

function savedRateQtyText(row) {
  const raw = row?.qty ?? row?.quantity ?? row?.poQty ?? row?.po_qty ?? '';
  if (raw === '' || raw == null) return '';
  return String(raw).trim();
}

function savedRateQtyIsBlank(row) {
  const qty = savedRateQtyText(row);
  return qty === '' || qty === '0';
}

/** A stored rate Qty that is the line SAC/HSN is not a real quantity. */
function realRateQtyText(row) {
  if (savedRateQtyIsBlank(row)) return '';
  const qty = savedRateQtyText(row);
  const hsn = rateHsnDigits(row);
  if (hsn && qty.replace(/\D/g, '') === hsn) return '';
  return qty;
}

function detailQtyDigits(row) {
  return String(row?.noOfManpower ?? row?.no_of_manpower ?? '').replace(/\D/g, '');
}

/**
 * Manpower Qty stays the manpower quantity. When that field holds the line
 * SAC/HSN and Rate per Category still has the real quantity, use that quantity.
 */
function manpowerQtyForLine(detailRow, rateRow) {
  const manpowerQty = detailQtyDigits(detailRow);
  const hsn = rateHsnDigits(rateRow);
  const rateQty = realRateQtyText(rateRow);
  if (hsn && manpowerQty && manpowerQty === hsn && rateQty && rateQty.replace(/\D/g, '') !== hsn) {
    return rateQty.replace(/\D/g, '');
  }
  return manpowerQty;
}

export function persistManpowerDetailRows(rows, { crewLine = false, rateRows = [] } = {}) {
  const rates = Array.isArray(rateRows) ? rateRows : [];
  return (Array.isArray(rows) ? rows : [])
    .map((row, idx) => {
      const next = {
        designation: String(row?.designation || '').trim(),
        noOfManpower: manpowerQtyForLine(row, rates[idx]),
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

function detailDescription(row) {
  return String(row?.designation ?? '').trim();
}

/**
 * Manpower Qty fills a blank rate Qty. It must never copy the line SAC/HSN
 * into Qty, including when the saved rate Qty is still blank.
 */
function syncedRateQty(base, nextQty) {
  const keptQty = savedRateQtyIsBlank(base) ? '' : savedRateQtyText(base);
  if (!nextQty) return keptQty;
  const hsnDigits = rateHsnDigits(base);
  if (hsnDigits && nextQty === hsnDigits) {
    return realRateQtyText(base) || keptQty;
  }
  return nextQty;
}

/**
 * Copy Description and Qty into Rate per Category from Manpower details
 * or Manpower/Tender details. Blank manpower values do not wipe a rate
 * description or qty that is already entered. Rate, SAC/HSN, escalations
 * and penalty stay as entered. Extra rate rows added by the user are kept.
 */
export function fetchRateRowsFromDetailRows(ratePerCategory, detailRows, emptyRateRow) {
  const details = Array.isArray(detailRows) ? detailRows : [];
  const rates = Array.isArray(ratePerCategory) ? ratePerCategory.map((row) => ({ ...(row || {}) })) : [];
  const blank = () => (typeof emptyRateRow === 'function' ? emptyRateRow() : { description: '', qty: '', rate: '' });
  details.forEach((row, idx) => {
    const base = rates[idx] && typeof rates[idx] === 'object' ? rates[idx] : blank();
    const nextDescription = detailDescription(row);
    const nextQty = detailQtyDigits(row);
    rates[idx] = {
      ...base,
      description: nextDescription || String(base.description ?? ''),
      qty: syncedRateQty(base, nextQty),
    };
  });
  return rates.length ? rates : [blank()];
}

/** Rate SAC/HSN and Qty stay on their own fields when a PO is saved. */
export function commercialPoRateSaveFields(row) {
  const qtyNumber = Number(row?.qty);
  return {
    description: String(row?.description || '').trim() || 'Other',
    hsnSac: String(row?.hsnSac ?? row?.hsn_sac ?? row?.sacHsn ?? row?.sac_hsn ?? '').trim(),
    materialCode: String(row?.materialCode ?? row?.material_code ?? '').trim(),
    qty: Number.isFinite(qtyNumber) ? qtyNumber : 0,
  };
}

export function commercialPoRatesAreBlankPlaceholder(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return true;
  return list.every((row) => !rateRowHasSavedContent(row));
}

export function commercialPoManpowerRowsHaveContent(rows) {
  return (Array.isArray(rows) ? rows : []).some((row) => manpowerRowHasContent(row));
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
 * Edit PO/WO: keep saved rate lines intact, including SAC/HSN and Qty.
 * Older POs often have rate categories and an empty manpower_details array —
 * do not sync blank manpower over those rates. When manpower rows are missing,
 * rebuild them from the saved rate description and qty. A saved rate qty is
 * kept when the matching manpower qty is blank.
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
    const manpowerDetails = loadedManpower.map((row, idx) => ({
      ...row,
      noOfManpower: manpowerQtyForLine(row, savedRates[idx]) || row.noOfManpower || '',
    }));
    return {
      manpowerDetails,
      ratePerCategory: fetchRateRowsFromDetailRows(
        savedRates.length ? savedRates : [blankRate()],
        manpowerDetails,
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
