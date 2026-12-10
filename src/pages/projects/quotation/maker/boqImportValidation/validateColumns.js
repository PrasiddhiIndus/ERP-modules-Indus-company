/**
 * Column-level validation: required fields, misplaced columns, swapped Rate/Amount or Qty/Unit,
 * and unmapped columns containing data.
 */

import { normalizeCellText, parseBoqNumber } from '../boqImportParse';
import { SEVERITY, UNIT_LIKE_RE, createIssue } from './validationUtils';

/**
 * Inspect grid data rows against mapped columnMap and header labels.
 * @returns {{ issues: object[], warnings: string[], errors: string[], swappedQtyUnitDetected: boolean }}
 */
export function validateColumns({ grid, headerRowIndex, columnMap, headerLabels = [] }) {
  const issues = [];
  if (headerRowIndex < 0 || !grid?.length) {
    issues.push(
      createIssue({
        code: 'NO_HEADER_ROW',
        severity: SEVERITY.ERROR,
        message: 'Could not detect a BOQ column header row (need Description / Qty / Rate).',
      })
    );
    return finalizeColumnResult(issues, false);
  }

  const mappedEntries = Object.entries(columnMap || {});
  const fields = mappedEntries.map(([, f]) => f);

  if (!fields.includes('description')) {
    issues.push(
      createIssue({
        code: 'MISSING_DESCRIPTION_COLUMN',
        severity: SEVERITY.ERROR,
        field: 'description',
        message: 'No Description column is mapped.',
      })
    );
  }
  if (!fields.includes('qty')) {
    issues.push(
      createIssue({
        code: 'MISSING_QTY_COLUMN',
        severity: SEVERITY.WARNING,
        field: 'qty',
        message: 'No Quantity (Qty) column detected — verify column mapping.',
      })
    );
  }
  const hasAnyRate =
    fields.includes('supply_rate') ||
    fields.includes('install_rate') ||
    fields.includes('service_rate') ||
    fields.includes('rate');
  if (!hasAnyRate) {
    issues.push(
      createIssue({
        code: 'MISSING_RATE_COLUMN',
        severity: SEVERITY.WARNING,
        field: 'rate',
        message: 'No Rate column detected — verify rate column mapping.',
      })
    );
  }

  // Check duplicate field mappings (excluding ignore and remarks)
  const fieldCols = new Map();
  mappedEntries.forEach(([colKey, field]) => {
    if (!field || field === 'ignore' || field === 'remarks') return;
    const list = fieldCols.get(field) || [];
    list.push(Number(colKey));
    fieldCols.set(field, list);
  });
  fieldCols.forEach((cols, field) => {
    if (cols.length > 1) {
      issues.push(
        createIssue({
          code: 'DUPLICATE_COLUMN_MAPPING',
          severity: SEVERITY.WARNING,
          field,
          message: `Multiple columns mapped to "${field}" (Cols ${cols.map((c) => c + 1).join(', ')}).`,
        })
      );
    }
  });

  // Check if Qty/Unit header names vs mapped fields indicate an auto-swap happened
  let swappedQtyUnitDetected = false;
  const qtyCol = fieldCols.get('qty')?.[0];
  const unitCol = fieldCols.get('unit')?.[0];
  if (qtyCol != null && unitCol != null) {
    const qtyHdr = normalizeCellText(headerLabels[qtyCol]).toLowerCase();
    const unitHdr = normalizeCellText(headerLabels[unitCol]).toLowerCase();
    if (/unit|uom/.test(qtyHdr) && /qty|qnty|quantity|quanity/.test(unitHdr)) {
      swappedQtyUnitDetected = true;
      issues.push(
        createIssue({
          code: 'SWAPPED_QTY_UNIT_HEADERS',
          severity: SEVERITY.INFO,
          field: 'qty',
          message: `Source Excel headers for Col ${unitCol + 1} and Col ${qtyCol + 1} appeared swapped (Unit/Qty); auto-aligned to cell data.`,
        })
      );
    }
  }

  // Sample data rows to detect misplaced columns
  const sampleEnd = Math.min(grid.length, headerRowIndex + 60);
  const statsByCol = new Map();
  const maxCols = Math.max(
    (grid[headerRowIndex] || []).length,
    ...mappedEntries.map(([c]) => Number(c) + 1)
  );

  for (let c = 0; c < maxCols; c += 1) {
    statsByCol.set(c, {
      nonEmpty: 0,
      numeric: 0,
      unitLike: 0,
      longText: 0,
      shortText: 0,
    });
  }

  let dataRowCount = 0;
  const inversionCounts = {
    supply: 0,
    install: 0,
    service: 0,
    ambiguous: 0,
  };

  for (let r = headerRowIndex + 1; r < sampleEnd; r += 1) {
    const row = grid[r] || [];
    if (row.every((cell) => !normalizeCellText(cell))) continue;
    dataRowCount += 1;

    for (let c = 0; c < maxCols; c += 1) {
      const txt = normalizeCellText(row[c]);
      if (!txt) continue;
      const st = statsByCol.get(c);
      st.nonEmpty += 1;
      const num = parseBoqNumber(txt);
      if (num != null) st.numeric += 1;
      else if (UNIT_LIKE_RE.test(txt)) st.unitLike += 1;
      else if (txt.length >= 25 || txt.split(/\s+/).length >= 4) st.longText += 1;
      else st.shortText += 1;
    }

    // Check Rate vs Amount column inversion when Qty > 1
    if (qtyCol != null) {
      const qty = parseBoqNumber(row[qtyCol]);
      if (qty != null && qty > 1) {
        const pairs = [
          ['supply', fieldCols.get('supply_rate')?.[0], fieldCols.get('supply_amount')?.[0]],
          ['install', fieldCols.get('install_rate')?.[0], fieldCols.get('install_amount')?.[0]],
          ['service', fieldCols.get('service_rate')?.[0], fieldCols.get('service_amount')?.[0]],
          ['ambiguous', fieldCols.get('rate')?.[0], fieldCols.get('amount')?.[0]],
        ];
        pairs.forEach(([key, rCol, aCol]) => {
          if (rCol == null || aCol == null) return;
          const rv = parseBoqNumber(row[rCol]);
          const av = parseBoqNumber(row[aCol]);
          if (rv != null && av != null && rv > 0 && av > 0 && rv > av) {
            if (Math.abs(rv - qty * av) <= Math.max(1, 0.05 * rv)) {
              inversionCounts[key] += 1;
            }
          }
        });
      }
    }
  }

  // Inspect each mapped role for misplaced data
  const srCol = fieldCols.get('sr')?.[0];
  if (srCol != null) {
    const st = statsByCol.get(srCol);
    if (st && st.nonEmpty >= 2 && (st.unitLike >= 2 || st.longText >= 2)) {
      issues.push(
        createIssue({
          code: 'MISPLACED_SR_COLUMN',
          severity: SEVERITY.WARNING,
          field: 'sr',
          message: `Col ${srCol + 1} (mapped to Sr) contains ${st.unitLike >= 2 ? 'unit values' : 'long descriptions'} — check column alignment.`,
          detail: { col: srCol },
        })
      );
    }
  }

  if (unitCol != null) {
    const st = statsByCol.get(unitCol);
    if (st && st.nonEmpty >= 2 && st.numeric >= 2) {
      issues.push(
        createIssue({
          code: 'MISPLACED_UNIT_COLUMN',
          severity: SEVERITY.WARNING,
          field: 'unit',
          message:
            st.unitLike === 0
              ? `Col ${unitCol + 1} (mapped to Unit) mostly contains numbers — Unit and Qty columns may be misplaced.`
              : `Col ${unitCol + 1} (mapped to Unit) contains numeric values in ${st.numeric} row(s) — check for misplaced or shifted cells.`,
          detail: { col: unitCol },
        })
      );
    }
  }

  if (qtyCol != null) {
    const st = statsByCol.get(qtyCol);
    if (st && st.nonEmpty >= 2 && st.unitLike >= 2 && st.numeric <= st.unitLike) {
      issues.push(
        createIssue({
          code: 'MISPLACED_QTY_COLUMN',
          severity: SEVERITY.WARNING,
          field: 'qty',
          message: `Col ${qtyCol + 1} (mapped to Qty) contains unit labels instead of quantities — check column alignment.`,
          detail: { col: qtyCol },
        })
      );
    }
  }

  const descCol = fieldCols.get('description')?.[0];
  if (descCol != null) {
    const st = statsByCol.get(descCol);
    if (st && st.nonEmpty >= 3 && st.numeric >= st.nonEmpty - 1 && st.longText === 0) {
      issues.push(
        createIssue({
          code: 'MISPLACED_DESCRIPTION_COLUMN',
          severity: SEVERITY.WARNING,
          field: 'description',
          message: `Col ${descCol + 1} (mapped to Description) mostly contains numbers — Description column may be misplaced.`,
          detail: { col: descCol },
        })
      );
    }
  }

  ['supply_rate', 'install_rate', 'service_rate', 'rate', 'supply_amount', 'install_amount', 'service_amount', 'amount'].forEach(
    (numField) => {
      const col = fieldCols.get(numField)?.[0];
      if (col == null) return;
      const st = statsByCol.get(col);
      if (st && st.nonEmpty >= 3 && st.longText >= 2 && st.numeric < st.longText) {
        issues.push(
          createIssue({
            code: 'MISPLACED_NUMERIC_COLUMN',
            severity: SEVERITY.WARNING,
            field: numField,
            message: `Col ${col + 1} (mapped to ${numField}) contains mostly text instead of numbers.`,
            detail: { col, field: numField },
          })
        );
      }
    }
  );

  Object.entries(inversionCounts).forEach(([grp, count]) => {
    if (count >= 2) {
      issues.push(
        createIssue({
          code: 'SWAPPED_RATE_AMOUNT_COLUMNS',
          severity: SEVERITY.WARNING,
          field: `${grp}_rate`,
          message: `${grp.toUpperCase()} Rate and Amount columns appear inverted on ${count} rows (Rate ≈ Qty × Amount).`,
        })
      );
    }
  });

  // Unmapped columns with substantial content
  if (dataRowCount >= 2) {
    for (let c = 0; c < maxCols; c += 1) {
      if (columnMap[c] && columnMap[c] !== 'ignore') continue;
      const st = statsByCol.get(c);
      if (!st || st.nonEmpty < Math.max(2, Math.ceil(dataRowCount * 0.35))) continue;
      const hdr = normalizeCellText(headerLabels[c]);
      const hint = st.longText >= 2 ? 'looks like text/descriptions' : st.numeric >= 2 ? 'contains numbers' : 'contains values';
      issues.push(
        createIssue({
          code: 'UNMAPPED_DATA_COLUMN',
          severity: SEVERITY.INFO,
          message: `Unmapped Col ${c + 1}${hdr ? ` ("${hdr}")` : ''} has data in ${st.nonEmpty} row(s) (${hint}).`,
          detail: { col: c, header: hdr, nonEmpty: st.nonEmpty },
        })
      );
    }
  }

  return finalizeColumnResult(issues, swappedQtyUnitDetected);
}

function finalizeColumnResult(issues, swappedQtyUnitDetected) {
  return {
    issues,
    errors: issues.filter((i) => i.severity === SEVERITY.ERROR).map((i) => i.message),
    warnings: issues.filter((i) => i.severity !== SEVERITY.ERROR).map((i) => i.message),
    swappedQtyUnitDetected,
  };
}
