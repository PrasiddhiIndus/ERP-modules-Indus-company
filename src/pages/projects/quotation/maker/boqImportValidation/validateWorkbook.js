/**
 * Workbook & worksheet validation entry point.
 * Orchestrates workbook diagnostics, column checks, numbering, hierarchy, and commercial checks.
 */

import { BOQ_IMPORT_MAX_COLS, BOQ_IMPORT_MAX_ROWS } from '../boqImportParse';
import { validateColumns } from './validateColumns';
import { validateBoqRows } from './validateRows';
import { SEVERITY, createIssue } from './validationUtils';

/**
 * Validate workbook-level constraints (empty workbook, skipped sheets, row/col truncation).
 */
export function validateWorkbookStructure(sheets) {
  const issues = [];
  const list = sheets || [];
  if (!list.length) {
    issues.push(
      createIssue({
        code: 'EMPTY_WORKBOOK',
        severity: SEVERITY.ERROR,
        message: 'Workbook contains no readable worksheets.',
      })
    );
    return issues;
  }

  list.forEach((s) => {
    const grid = s?.grid || [];
    if (grid.length >= BOQ_IMPORT_MAX_ROWS) {
      issues.push(
        createIssue({
          code: 'WORKSHEET_ROW_LIMIT',
          severity: SEVERITY.WARNING,
          message: `Worksheet "${s.name}" reached the ${BOQ_IMPORT_MAX_ROWS}-row parser cap; trailing rows may be truncated.`,
        })
      );
    }
    if (grid.some((row) => (row || []).length >= BOQ_IMPORT_MAX_COLS)) {
      issues.push(
        createIssue({
          code: 'WORKSHEET_COL_LIMIT',
          severity: SEVERITY.WARNING,
          message: `Worksheet "${s.name}" reached the ${BOQ_IMPORT_MAX_COLS}-column parser cap; extra rightmost columns may be truncated.`,
        })
      );
    }
  });

  return issues;
}

/**
 * Validate a single BOQ worksheet (columns + rows + hierarchy + commercials + totals).
 */
export function validateBoqSheet({
  grid,
  headerRowIndex,
  columnMap,
  headerLabels = [],
  sheetName = 'Sheet',
  ambiguousRateTarget = null,
}) {
  const columnResult = validateColumns({
    grid,
    headerRowIndex,
    columnMap,
    headerLabels,
  });
  const rowResult = validateBoqRows({
    grid,
    headerRowIndex,
    columnMap,
    sheetName,
    ambiguousRateTarget,
  });

  return {
    columnIssues: columnResult.issues,
    columnErrors: columnResult.errors,
    columnWarnings: columnResult.warnings,
    swappedQtyUnitDetected: columnResult.swappedQtyUnitDetected,
    rows: rowResult.rows,
    totalReconciliation: rowResult.totalReconciliation,
    summary: rowResult.summary,
  };
}

/**
 * Full workbook validation entry point.
 */
export function validateBoqWorkbook({
  sheets,
  selectedSheetIndex = 0,
  headerRowIndex,
  columnMap,
  headerLabels = [],
  ambiguousRateTarget = null,
}) {
  const workbookIssues = validateWorkbookStructure(sheets);
  const sheet = (sheets || [])[selectedSheetIndex];
  if (!sheet) {
    return {
      workbookIssues,
      columnIssues: [],
      columnErrors: [],
      columnWarnings: [],
      swappedQtyUnitDetected: false,
      rows: [],
      totalReconciliation: [],
      summary: {
        extracted: 0,
        valid: 0,
        warning: 0,
        error: 0,
        excluded: 0,
        pendingSuggestions: 0,
        approvedSuggestions: 0,
        totalMismatches: 0,
      },
    };
  }

  const sheetResult = validateBoqSheet({
    grid: sheet.grid,
    headerRowIndex,
    columnMap,
    headerLabels,
    sheetName: sheet.name || 'Sheet',
    ambiguousRateTarget,
  });

  return {
    workbookIssues,
    ...sheetResult,
  };
}
