/**
 * Shared validation constants, raw/original extraction, and issue/confidence helpers.
 */

import { normalizeCellText, parseBoqNumber } from '../boqImportParse';

export const SEVERITY = {
  ERROR: 'error',
  WARNING: 'warning',
  INFO: 'info',
};

export const CONFIDENCE = {
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
};

export const APPROVAL_STATUS = {
  NONE: 'none',
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  EDITED: 'edited',
};

export const UNIT_LIKE_RE =
  /^(nos?|no\.?|set|sets|rmt|rmtr|rft|mtr|mtrs|m|kg|kgs|lot|ls|l\.?s\.?|each|ea|unit|units|pkt|box|ltr|litre|litres|sqm|sq\.?\s*m|sqft|sq\.?\s*ft|cmt|cum|cu\.?\s*m|pair|pairs|roll|rolls|bag|bags|point|points|day|days|hr|hrs|month|months|job|jobs)$/i;

export const EXCEL_FORMULA_ERROR_RE = /^#(REF|DIV\/0|VALUE|NAME|N\/A|NUM|NULL)!?$/i;

export const HARMLESS_BLANK_NUMBER_RE =
  /^(nil|n\/?a|na|incl\.?|included|free|r\.?o\.?|rate\s*only|tbd|tba|as\s*reqd\.?|—|–|-)$/i;

export const RATE_ONLY_NUMBER_RE = /^(r\.?o\.?|rate\s*only)$/i;

/**
 * Create a structured validation issue object.
 */
export function createIssue({
  code,
  severity = SEVERITY.WARNING,
  message,
  field = null,
  detail = null,
}) {
  return {
    code,
    severity,
    message,
    field,
    detail,
  };
}

/**
 * Map numeric confidence [0..1] to confidence band.
 */
export function confidenceLevel(score) {
  const n = Number(score);
  if (!Number.isFinite(n)) return CONFIDENCE.LOW;
  if (n >= 0.85) return CONFIDENCE.HIGH;
  if (n >= 0.55) return CONFIDENCE.MEDIUM;
  return CONFIDENCE.LOW;
}

/**
 * Extract both parsed values and untouched raw text values from a grid row.
 */
export function extractRowFieldsWithRaw(columnMap, row) {
  const vals = {
    sr: '',
    description: '',
    unit: '',
    qty: null,
    supply_rate: null,
    supply_amount: null,
    install_rate: null,
    install_amount: null,
    service_rate: null,
    service_amount: null,
    rate: null,
    amount: null,
    make: '',
    remarks: '',
  };
  const raw = {
    sr: '',
    description: '',
    unit: '',
    qty: '',
    supply_rate: '',
    supply_amount: '',
    install_rate: '',
    install_amount: '',
    service_rate: '',
    service_amount: '',
    rate: '',
    amount: '',
    make: '',
    remarks: '',
  };

  Object.entries(columnMap || {}).forEach(([colKey, field]) => {
    if (!field || field === 'ignore') return;
    const col = Number(colKey);
    const cellText = normalizeCellText((row || [])[col]);
    if (!cellText) return;

    if (['sr', 'description', 'unit', 'make', 'remarks'].includes(field)) {
      vals[field] = vals[field] ? `${vals[field]} ${cellText}`.trim() : cellText;
      raw[field] = raw[field] ? `${raw[field]} ${cellText}`.trim() : cellText;
      return;
    }

    raw[field] = raw[field] ? `${raw[field]} ${cellText}`.trim() : cellText;
    const n = parseBoqNumber(cellText);
    if (n != null && vals[field] == null) {
      vals[field] = n;
    }
  });

  return { vals, raw };
}

/**
 * Capture an immutable snapshot of original Excel values for a row.
 */
export function createOriginalSnapshot({ vals, raw, row, sheetName, sourceRow }) {
  return {
    sheetName: sheetName || 'Sheet',
    sourceRow,
    sr: vals.sr || '',
    description: vals.description || '',
    unit: vals.unit || '',
    qty: vals.qty,
    rawQty: raw?.qty || '',
    supply_rate: vals.supply_rate,
    rawSupplyRate: raw?.supply_rate || '',
    supply_amount: vals.supply_amount,
    rawSupplyAmount: raw?.supply_amount || '',
    install_rate: vals.install_rate,
    rawInstallRate: raw?.install_rate || '',
    install_amount: vals.install_amount,
    rawInstallAmount: raw?.install_amount || '',
    service_rate: vals.service_rate,
    rawServiceRate: raw?.service_rate || '',
    service_amount: vals.service_amount,
    rawServiceAmount: raw?.service_amount || '',
    rate: vals.rate,
    rawRate: raw?.rate || '',
    amount: vals.amount,
    rawAmount: raw?.amount || '',
    make: vals.make || '',
    remarks: vals.remarks || '',
    rawRow: Array.isArray(row) ? [...row] : [],
  };
}

/**
 * True if a row looks like a section subtotal, grand total, or GST summary row.
 */
export function isTotalRowCandidate(line, vals) {
  if (vals?.qty != null) return false;
  const desc = normalizeCellText(vals?.description || '').toLowerCase();
  if (
    /^(grand\s+)?totals?\b/.test(desc) ||
    /^sub[\s-]?totals?\b/.test(desc) ||
    /^section\s+total\b/.test(desc) ||
    /^net\s+total\b/.test(desc) ||
    /^total\s+(amount|cost|price|value|of|for)\b/.test(desc)
  ) {
    return true;
  }
  return (line || []).some((cell) => {
    const t = normalizeCellText(cell).toLowerCase();
    if (!t) return false;
    return (
      /^(grand\s+)?totals?(\s*[:\-–—(].*)?$/.test(t) ||
      /^(grand\s+)?totals?\s+(section|part|[a-z0-9]+)$/i.test(t) ||
      /^sub[\s-]?totals?(\s*[:\-–—(].*)?$/.test(t) ||
      /^total\s+amount\b/.test(t) ||
      /^gst(\s*@|\s*\d|\s+extra|$)/.test(t)
    );
  });
}

export function isTypeOfJobBanner(desc) {
  return /^type of job\b/i.test(normalizeCellText(desc));
}

export function normalizeDescriptionForCompare(desc) {
  return normalizeCellText(desc)
    .toLowerCase()
    .replace(/(\d)\s+(mm|cm|m|kg|ltr|nb|bar|hp|kw|kva)\b/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
