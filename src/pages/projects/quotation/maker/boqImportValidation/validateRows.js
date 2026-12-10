/**
 * Row validation orchestrator + live re-validation & approval/rejection workflow.
 */

import { parseBoqNumber, normalizeCellText } from '../boqImportParse';
import {
  APPROVAL_STATUS,
  SEVERITY,
  confidenceLevel,
  createIssue,
  createOriginalSnapshot,
  extractRowFieldsWithRaw,
  isTotalRowCandidate,
  isTypeOfJobBanner,
} from './validationUtils';
import { organizeBoqRows, parseSerialToken, validateRowNumbering } from './normalizeNumbering';
import { classifyAndResolveHierarchy } from './validateHierarchy';
import { validateCommercials } from './validateCommercials';

/**
 * Resolve ambiguous single "Rate" column into supply/install/service without modifying source vals.
 */
export function resolveRatesForValidation(vals, ambiguousRateTarget = null) {
  let supply = vals.supply_rate;
  let install = vals.install_rate;
  let service = vals.service_rate;
  if (vals.rate != null) {
    if (ambiguousRateTarget === 'supply' && supply == null) supply = vals.rate;
    else if (ambiguousRateTarget === 'installation' && install == null) install = vals.rate;
    else if (ambiguousRateTarget === 'service' && service == null) service = vals.rate;
    else if (supply == null && install == null && service == null) {
      service = vals.rate;
    }
  }
  return {
    supply_rate: supply ?? 0,
    install_rate: install ?? 0,
    service_rate: service ?? 0,
    supply_amount: vals.supply_amount,
    install_amount: vals.install_amount,
    service_amount: vals.service_amount ?? vals.amount,
  };
}

const DYNAMIC_ISSUE_CODES = new Set([
  'MISSING_DESCRIPTION',
  'MISSING_UNIT',
  'INVALID_UNIT',
  'MISSING_QTY',
  'MISSING_RATE',
  'NEGATIVE_VALUE',
  'INVALID_NUMBER',
  'EXCEL_FORMULA_ERROR',
  'AMOUNT_MISMATCH',
  'DUPLICATE_ITEM',
  'SECTION_TOTAL_MISMATCH',
  'GRAND_TOTAL_MISMATCH',
  'PRICED_PARENT_ROW',
  'MISSING_SERIAL',
  'DUPLICATE_SERIAL',
  'INCONSISTENT_NUMBERING',
  'NUMBERING_GAP',
  'NUMBERING_OUT_OF_ORDER',
  'PARENT_PREFIX_MISMATCH',
  'UNRECOGNIZED_SERIAL',
  'INCORRECT_PARENT_CHILD',
  'MISSING_PARENT_HEADING',
]);

function checkDynamicParentChildLinks(rows) {
  /** @type {Map<string, object[]>} */
  const issuesByKey = new Map();
  const byKey = new Map((rows || []).map((r) => [r.key, r]));
  const add = (key, issue) => {
    const list = issuesByKey.get(key) || [];
    list.push(issue);
    issuesByKey.set(key, list);
  };

  const childCounts = new Map();
  (rows || []).forEach((r) => {
    if (!r.excluded && r.parentKey && ['item', 'part'].includes(r.rowType)) {
      childCounts.set(r.parentKey, (childCounts.get(r.parentKey) || 0) + 1);
    }
  });

  (rows || []).forEach((r) => {
    if (r.excluded) return;
    const parent = r.parentKey ? byKey.get(r.parentKey) : null;
    if (r.parentKey && !parent) {
      add(
        r.key,
        createIssue({
          code: 'INCORRECT_PARENT_CHILD',
          severity: SEVERITY.ERROR,
          field: 'parentKey',
          message: 'References a missing parent row.',
        })
      );
      return;
    }
    if (r.rowType === 'heading' && parent && parent.rowType !== 'heading') {
      add(
        r.key,
        createIssue({
          code: 'INCORRECT_PARENT_CHILD',
          severity: SEVERITY.WARNING,
          field: 'parentKey',
          message: 'Section heading cannot be nested inside an item row.',
        })
      );
    }
    if (r.rowType === 'part' && !parent) {
      add(
        r.key,
        createIssue({
          code: 'MISSING_PARENT_HEADING',
          severity: SEVERITY.WARNING,
          field: 'parentKey',
          message: 'Child part has no parent item/heading assigned.',
        })
      );
    }
    if (r.rowType === 'part' && parent && parent.rowType === 'heading') {
      add(
        r.key,
        createIssue({
          code: 'INCORRECT_PARENT_CHILD',
          severity: SEVERITY.WARNING,
          field: 'parentKey',
          message: 'Part row is attached directly to a section heading without a parent item.',
        })
      );
    }
    if (parent && !parent.isInferred && parent.excluded) {
      add(
        r.key,
        createIssue({
          code: 'INCORRECT_PARENT_CHILD',
          severity: SEVERITY.WARNING,
          field: 'parentKey',
          message: 'Parent row is currently excluded — child will become top-level on import.',
        })
      );
    }
    if (parent && !parent.isInferred && r.rowType === 'part') {
      const parentPriced =
        (Number(parent.qty) || 0) > 0 ||
        (Number(parent.supply_rate) || 0) > 0 ||
        (Number(parent.install_rate) || 0) > 0 ||
        (Number(parent.service_rate) || 0) > 0;
      const childPriced =
        r.qty != null ||
        Number(r.supply_rate) !== 0 ||
        Number(r.install_rate) !== 0 ||
        Number(r.service_rate) !== 0 ||
        r.supply_amount != null ||
        r.install_amount != null ||
        r.service_amount != null;
      if (parentPriced && childPriced) {
        add(
          r.key,
          createIssue({
            code: 'INCORRECT_PARENT_CHILD',
            severity: SEVERITY.WARNING,
            field: 'parentKey',
            message: `Parent "${parent.sourceSr || parent.description}" also carries qty/rate.`,
          })
        );
      }
    }
    // Check orphan explicit serial when user hasn't linked/approved a parent
    const tok = parseSerialToken(r.approvedSr || r.sourceSr);
    if (
      r.approvalStatus !== APPROVAL_STATUS.APPROVED &&
      !r.parentKey &&
      ['compound', 'decimal'].includes(tok.kind) &&
      tok.depth >= 2
    ) {
      add(
        r.key,
        createIssue({
          code: 'MISSING_PARENT_HEADING',
          severity: SEVERITY.WARNING,
          field: 'parentKey',
          message: `Child serial "${r.sourceSr}" is missing parent heading "${tok.parentToken}".`,
        })
      );
    }
  });

  return issuesByKey;
}

function finalizeRowStatuses(rows, hierarchyIssues, numberingIssues, commercialIssues) {
  return (rows || []).map((r) => {
    const preservedStatic = (r.issues || []).filter((iss) => !DYNAMIC_ISSUE_CODES.has(iss.code));
    // Re-include INFERRED_PARENT_HEADING or AMBIGUOUS_* info issues, drop stale dynamic issues
    const merged = [
      ...preservedStatic,
      ...(hierarchyIssues.get(r.key) || []),
      ...(numberingIssues.get(r.key) || []),
      ...(commercialIssues.get(r.key) || []),
    ];

    // Deduplicate identical messages/codes
    const uniqueIssues = [];
    const seen = new Set();
    merged.forEach((iss) => {
      const sig = `${iss.code}::${iss.message}`;
      if (!seen.has(sig)) {
        seen.add(sig);
        uniqueIssues.push(iss);
      }
    });

    const errors = uniqueIssues
      .filter((iss) => iss.severity === SEVERITY.ERROR)
      .map((iss) => iss.message);
    const warnings = uniqueIssues
      .filter((iss) => iss.severity === SEVERITY.WARNING)
      .map((iss) => iss.message);
    const infos = uniqueIssues
      .filter((iss) => iss.severity === SEVERITY.INFO)
      .map((iss) => iss.message);

    let status = 'ok';
    if (r.excluded) status = 'excluded';
    else if (errors.length > 0) status = 'error';
    else if (warnings.length > 0) status = 'warn';

    return {
      ...r,
      issues: uniqueIssues,
      errors,
      warnings,
      infos,
      status,
    };
  });
}

/**
 * Re-run numbering, hierarchy, commercial, and total validation on current reviewRows.
 */
export function revalidateReviewRows(reviewRows) {
  const numberingIssues = validateRowNumbering(reviewRows);
  const hierarchyIssues = checkDynamicParentChildLinks(reviewRows);
  const { issuesByKey: commercialIssues, totalReconciliation } = validateCommercials(reviewRows);
  const rows = finalizeRowStatuses(reviewRows, hierarchyIssues, numberingIssues, commercialIssues);
  return {
    rows,
    totalReconciliation,
    summary: summarizeReviewRows(rows, totalReconciliation),
  };
}

/**
 * Run initial row extraction, hierarchy classification, and full deterministic validation.
 */
export function validateBoqRows({
  grid,
  headerRowIndex,
  columnMap,
  sheetName = 'Sheet',
  ambiguousRateTarget = null,
}) {
  if (headerRowIndex < 0 || !grid?.length) {
    return {
      rows: [],
      totalReconciliation: [],
      summary: summarizeReviewRows([], []),
    };
  }

  const rawItems = [];
  for (let r = headerRowIndex + 1; r < grid.length; r += 1) {
    const line = grid[r] || [];
    const { vals, raw } = extractRowFieldsWithRaw(columnMap, line);
    const hasAnyRawNumeric =
      Boolean(raw.qty) ||
      Boolean(raw.supply_rate) ||
      Boolean(raw.install_rate) ||
      Boolean(raw.service_rate) ||
      Boolean(raw.rate) ||
      Boolean(raw.supply_amount) ||
      Boolean(raw.install_amount) ||
      Boolean(raw.service_amount) ||
      Boolean(raw.amount);
    const isBlank =
      !vals.sr &&
      !vals.description &&
      vals.qty == null &&
      !vals.make &&
      !vals.remarks &&
      !vals.unit &&
      !hasAnyRawNumeric;
    if (isBlank) continue;

    const rates = resolveRatesForValidation(vals, ambiguousRateTarget);
    const original = createOriginalSnapshot({
      vals,
      raw,
      row: line,
      sheetName,
      sourceRow: r + 1,
    });

    rawItems.push({
      key: `r${r}`,
      sourceRow: r + 1,
      sheetName,
      sourceSr: vals.sr || '',
      originalSr: vals.sr || '',
      approvedSr: vals.sr || '',
      description: vals.description || '',
      originalDescription: vals.description || '',
      unit: vals.unit || '',
      qty: vals.qty,
      supply_rate: rates.supply_rate || 0,
      install_rate: rates.install_rate || 0,
      service_rate: rates.service_rate || 0,
      supply_amount: rates.supply_amount,
      install_amount: rates.install_amount,
      service_amount: rates.service_amount,
      make: vals.make || '',
      remarks: vals.remarks || '',
      original,
      vals,
      rates,
      isBlank: false,
      isBanner: isTypeOfJobBanner(vals.description),
      isTotal: isTotalRowCandidate(line, vals),
    });
  }

  const structured = classifyAndResolveHierarchy(rawItems).map((item) => {
    const { vals: _v, rates: _r, isBlank: _b, isBanner: _bn, isTotal: _t, ...clean } = item;
    return clean;
  });

  return revalidateReviewRows(structured);
}

/**
 * Approve or reject a row's structural/numbering suggestion without altering original Excel snapshots.
 * @param {object[]} rows
 * @param {string} key
 * @param {'approve'|'reject'} decision
 */
export function applySuggestionDecision(rows, key, decision) {
  const list = rows || [];
  const target = list.find((r) => r.key === key);
  if (!target) return revalidateReviewRows(list);

  let next = list.map((r) => ({ ...r }));
  const targetIdx = next.findIndex((r) => r.key === key);
  const t = next[targetIdx];

  if (decision === 'approve') {
    if (t.isInferred) {
      t.excluded = false;
      t.approvalStatus = APPROVAL_STATUS.APPROVED;
      t.rowType = t.suggestedRowType || 'item';
      t.approvedSr = t.suggestedSr || t.approvedSr;
      // Approve linked children that were not explicitly rejected
      next = next.map((r) => {
        if (r.suggestedParentKey === t.key && r.approvalStatus !== APPROVAL_STATUS.REJECTED) {
          return {
            ...r,
            excluded: false,
            approvalStatus: APPROVAL_STATUS.APPROVED,
            rowType: r.suggestedRowType || 'part',
            parentKey: t.key,
            approvedSr: r.suggestedSr || r.sourceSr,
          };
        }
        return r;
      });
    } else {
      // If row points to an inferred parent, activate that inferred parent too
      if (t.suggestedParentKey) {
        const pIdx = next.findIndex((x) => x.key === t.suggestedParentKey);
        if (pIdx >= 0 && next[pIdx].isInferred) {
          next[pIdx].excluded = false;
          next[pIdx].approvalStatus = APPROVAL_STATUS.APPROVED;
          next[pIdx].rowType = next[pIdx].suggestedRowType || 'item';
          next[pIdx].approvedSr = next[pIdx].suggestedSr || next[pIdx].approvedSr;
        }
      }
      t.approvalStatus = APPROVAL_STATUS.APPROVED;
      t.rowType = t.suggestedRowType || t.rowType;
      t.parentKey = t.suggestedParentKey !== undefined ? t.suggestedParentKey : t.parentKey;
      t.approvedSr = t.suggestedSr || t.sourceSr;
      if (t.rowType === 'heading' || t.rowType === 'item' || t.rowType === 'part') {
        t.excluded = false;
      }
    }
  } else if (decision === 'reject') {
    if (t.isInferred) {
      t.excluded = true;
      t.approvalStatus = APPROVAL_STATUS.REJECTED;
      next = next.map((r) => {
        if (r.suggestedParentKey === t.key) {
          return {
            ...r,
            approvalStatus: APPROVAL_STATUS.REJECTED,
            parentKey: r.originalParentKey ?? null,
            rowType: r.detectedRowType || r.rowType,
            approvedSr: r.sourceSr,
          };
        }
        return r;
      });
    } else {
      t.approvalStatus = APPROVAL_STATUS.REJECTED;
      t.rowType = t.detectedRowType || t.rowType;
      t.parentKey = t.originalParentKey ?? null;
      t.approvedSr = t.sourceSr;
    }
  }

  return revalidateReviewRows(next);
}

/**
 * Approve all pending suggestions with high confidence.
 */
export function approveHighConfidenceSuggestions(rows) {
  let current = rows || [];
  const targets = current.filter(
    (r) => r.approvalStatus === APPROVAL_STATUS.PENDING && r.confidence === 'high'
  );
  targets.forEach((t) => {
    current = applySuggestionDecision(current, t.key, 'approve').rows;
  });
  return revalidateReviewRows(current);
}

/**
 * Automatically organize hierarchy order and renumber items sequentially per group
 * to eliminate numbering gaps, duplicates, missing serials, and prefix mismatches.
 */
export function organizeBoqReviewRows(rows) {
  const { rows: organized, updatedCount, reordered } = organizeBoqRows(rows);
  return {
    updatedCount,
    reordered,
    ...revalidateReviewRows(organized),
  };
}

/**
 * Summarize validation counts for review banner and tests.
 */
export function summarizeReviewRows(rows, totalReconciliation = []) {
  const summary = {
    extracted: 0,
    valid: 0,
    warning: 0,
    error: 0,
    excluded: 0,
    pendingSuggestions: 0,
    approvedSuggestions: 0,
    totalMismatches: 0,
  };
  (rows || []).forEach((r) => {
    if (!r.isInferred) summary.extracted += 1;
    if (r.approvalStatus === APPROVAL_STATUS.PENDING) summary.pendingSuggestions += 1;
    if (r.approvalStatus === APPROVAL_STATUS.APPROVED) summary.approvedSuggestions += 1;
    if (r.excluded) summary.excluded += 1;
    else if (r.status === 'error') summary.error += 1;
    else if (r.status === 'warn') summary.warning += 1;
    else summary.valid += 1;
  });
  summary.totalMismatches = (totalReconciliation || []).filter((t) => t.hasMismatch).length;
  return summary;
}

/**
 * Check if a row has been manually modified relative to its original Excel snapshot.
 */
export function markRowManualEdit(row, patch) {
  const next = { ...row, ...patch };
  if (patch.approvedSr !== undefined) next.approvedSr = patch.approvedSr;
  if (
    patch.rowType !== undefined ||
    patch.parentKey !== undefined ||
    patch.description !== undefined ||
    patch.approvedSr !== undefined
  ) {
    if (next.approvalStatus === APPROVAL_STATUS.PENDING) {
      next.approvalStatus = APPROVAL_STATUS.EDITED;
    }
  }
  if (patch.qty !== undefined && patch.qty !== '' && patch.qty != null) {
    const n = parseBoqNumber(patch.qty);
    next.qty = n != null ? n : Number(patch.qty);
  }
  if (patch.description !== undefined) {
    next.description = String(patch.description);
  }
  if (patch.unit !== undefined) {
    next.unit = normalizeCellText(patch.unit);
  }
  if (next.confidenceScore == null) {
    next.confidenceScore = 1;
    next.confidence = confidenceLevel(1);
  }
  return next;
}
