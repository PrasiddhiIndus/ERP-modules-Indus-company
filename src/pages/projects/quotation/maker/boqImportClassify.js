/**
 * Classify BOQ data rows and infer heading / item / part hierarchy.
 * Delegates core validation, numbering, hierarchy inference, and commercial checks
 * to the modular `boqImportValidation/` engine while preserving backward-compatible APIs.
 */

import {
  extractRowFieldsWithRaw,
  resolveRatesForValidation,
  revalidateReviewRows,
  summarizeReviewRows,
  validateBoqSheet,
} from './boqImportValidation';

/** @typedef {'heading'|'item'|'part'|'note'|'total'|'blank'|'unknown'} BoqRowType */

/**
 * Extract mapped cell values from a single worksheet row.
 * @param {Record<number, string>} columnMap
 * @param {string[]} row
 */
export function extractMappedValues(columnMap, row) {
  return extractRowFieldsWithRaw(columnMap, row).vals;
}

/**
 * Resolve rates into supply / install / service using ambiguousRateTarget when needed.
 * @param {object} vals
 * @param {'service'|'supply'|'installation'|null} ambiguousRateTarget
 */
export function resolveRates(vals, ambiguousRateTarget = null) {
  return resolveRatesForValidation(vals, ambiguousRateTarget);
}

/**
 * Classify and validate BOQ rows for a worksheet.
 * @param {object} opts
 * @param {string[][]} opts.grid
 * @param {number} opts.headerRowIndex
 * @param {Record<number, string>} opts.columnMap
 * @param {string} opts.sheetName
 * @param {string[]} [opts.headerLabels]
 * @param {'service'|'supply'|'installation'|null} [opts.ambiguousRateTarget]
 */
export function classifyBoqRows({
  grid,
  headerRowIndex,
  columnMap,
  sheetName = 'Sheet',
  headerLabels = [],
  ambiguousRateTarget = null,
}) {
  return validateBoqSheet({
    grid,
    headerRowIndex,
    columnMap,
    headerLabels,
    sheetName,
    ambiguousRateTarget,
  });
}

export function summarize(rows, totalReconciliation = []) {
  return summarizeReviewRows(rows, totalReconciliation);
}

/** Re-run rate resolution after user picks ambiguous target. */
export function reapplyAmbiguousRates(rows, ambiguousRateTarget, originalValsByKey) {
  const updated = (rows || []).map((row) => {
    const vals = originalValsByKey?.get(row.key) || row.original;
    if (!vals) return row;
    const rates = resolveRatesForValidation(vals, ambiguousRateTarget);
    return {
      ...row,
      supply_rate: rates.supply_rate || 0,
      install_rate: rates.install_rate || 0,
      service_rate: rates.service_rate || 0,
    };
  });
  return revalidateReviewRows(updated).rows;
}
