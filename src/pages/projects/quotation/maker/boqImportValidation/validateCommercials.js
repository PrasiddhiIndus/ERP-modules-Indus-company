/**
 * Deterministic commercial, item-duplicate, and total-reconciliation validation.
 */

import { normalizeCellText, parseBoqNumber } from '../boqImportParse';
import { round2 } from '../quotationMakerModel';
import {
  EXCEL_FORMULA_ERROR_RE,
  HARMLESS_BLANK_NUMBER_RE,
  RATE_ONLY_NUMBER_RE,
  SEVERITY,
  UNIT_LIKE_RE,
  createIssue,
  normalizeDescriptionForCompare,
} from './validationUtils';

function checkRawNumericField(rawVal, parsedVal, fieldLabel, fieldKey, issues) {
  const txt = normalizeCellText(rawVal);
  if (!txt) return;
  if (EXCEL_FORMULA_ERROR_RE.test(txt)) {
    issues.push(
      createIssue({
        code: 'EXCEL_FORMULA_ERROR',
        severity: SEVERITY.ERROR,
        field: fieldKey,
        message: `${fieldLabel} contains Excel error "${txt}"`,
      })
    );
    return;
  }
  if (parsedVal == null) {
    if (!HARMLESS_BLANK_NUMBER_RE.test(txt)) {
      issues.push(
        createIssue({
          code: 'INVALID_NUMBER',
          severity: SEVERITY.ERROR,
          field: fieldKey,
          message: `Invalid ${fieldLabel} value "${txt}"`,
        })
      );
    }
    return;
  }
  if (parsedVal < 0) {
    issues.push(
      createIssue({
        code: 'NEGATIVE_VALUE',
        severity: SEVERITY.ERROR,
        field: fieldKey,
        message: `Negative ${fieldLabel} (${parsedVal})`,
      })
    );
  }
}

export function computeAmountDiscrepancy(qty, rate, sourceAmount) {
  if (sourceAmount == null || rate == null || qty == null) return null;
  const calc = round2(Number(qty) * Number(rate));
  const src = round2(sourceAmount);
  const diff = round2(Math.abs(calc - src));
  if (diff <= 0.05) return null;
  return { calc, source: src, diff };
}

function getRowEffectiveAmounts(row) {
  const qty = Number(row.qty) || 0;
  const supply =
    row.supply_amount != null ? Number(row.supply_amount) || 0 : round2(qty * (Number(row.supply_rate) || 0));
  const install =
    row.install_amount != null ? Number(row.install_amount) || 0 : round2(qty * (Number(row.install_rate) || 0));
  const service =
    row.service_amount != null ? Number(row.service_amount) || 0 : round2(qty * (Number(row.service_rate) || 0));
  return {
    calcSupply: round2(qty * (Number(row.supply_rate) || 0)),
    calcInstall: round2(qty * (Number(row.install_rate) || 0)),
    calcService: round2(qty * (Number(row.service_rate) || 0)),
    sourceSupply: row.supply_amount,
    sourceInstall: row.install_amount,
    sourceService: row.service_amount,
    bestSupply: supply,
    bestInstall: install,
    bestService: service,
  };
}

/**
 * Validate line-level commercials, duplicates, and section/grand totals across rows.
 * @returns {{ issuesByKey: Map<string, object[]>, totalReconciliation: object[] }}
 */
export function validateCommercials(rows) {
  /** @type {Map<string, object[]>} */
  const issuesByKey = new Map();
  const addIssue = (key, issue) => {
    const list = issuesByKey.get(key) || [];
    list.push(issue);
    issuesByKey.set(key, list);
  };

  // Determine active group parents (rows that have non-excluded children)
  const activeParents = new Set(
    (rows || [])
      .filter((r) => !r.excluded && r.parentKey && ['item', 'part'].includes(r.rowType))
      .map((r) => r.parentKey)
  );

  // Duplicate item detection fingerprint -> first row
  const seenItems = new Map();

  // Section & grand total accumulators
  let sectionSupplyCalc = 0;
  let sectionInstallCalc = 0;
  let sectionServiceCalc = 0;
  let grandSupplyCalc = 0;
  let grandInstallCalc = 0;
  let grandServiceCalc = 0;
  let currentSectionTitle = 'BOQ';
  const totalReconciliation = [];

  (rows || []).forEach((r) => {
    if (r.rowType === 'blank' || r.isInferred) return;

    if (r.rowType === 'heading' && !r.excluded) {
      currentSectionTitle = normalizeCellText(r.description) || currentSectionTitle;
      sectionSupplyCalc = 0;
      sectionInstallCalc = 0;
      sectionServiceCalc = 0;
    }

    if (r.rowType === 'total') {
      const desc = normalizeCellText(r.description) || 'Total';
      const isGrand = /grand\s*total|overall\s*total|net\s*total|total\s+boq|total\s+amount/i.test(desc);

      const expectedSupply = round2(isGrand ? grandSupplyCalc : sectionSupplyCalc);
      const expectedInstall = round2(isGrand ? grandInstallCalc : sectionInstallCalc);
      const expectedService = round2(isGrand ? grandServiceCalc : sectionServiceCalc);
      const expectedCombined = round2(expectedSupply + expectedInstall + expectedService);

      const checks = [];
      if (r.supply_amount != null) {
        const diff = round2(r.supply_amount - expectedSupply);
        checks.push({ column: 'Supply', source: round2(r.supply_amount), calculated: expectedSupply, diff });
      }
      if (r.install_amount != null) {
        const diff = round2(r.install_amount - expectedInstall);
        checks.push({ column: 'Installation', source: round2(r.install_amount), calculated: expectedInstall, diff });
      }
      if (r.service_amount != null) {
        const targetCalc =
          expectedService > 0 ? expectedService : expectedCombined;
        const diff = round2(r.service_amount - targetCalc);
        checks.push({ column: 'Amount/Service', source: round2(r.service_amount), calculated: targetCalc, diff });
      }

      const mismatches = checks.filter((c) => Math.abs(c.diff) > 0.5);
      if (mismatches.length > 0) {
        const summaryMsg = mismatches
          .map((m) => `${m.column}: source ${m.source} vs calculated ${m.calculated} (diff ${m.diff})`)
          .join('; ');
        addIssue(
          r.key,
          createIssue({
            code: isGrand ? 'GRAND_TOTAL_MISMATCH' : 'SECTION_TOTAL_MISMATCH',
            severity: SEVERITY.WARNING,
            field: 'amount',
            message: `${isGrand ? 'Grand' : 'Section'} total mismatch — ${summaryMsg}`,
            detail: { sectionTitle: currentSectionTitle, isGrand, checks },
          })
        );
      }

      totalReconciliation.push({
        key: r.key,
        sourceRow: r.sourceRow,
        label: desc,
        sectionTitle: isGrand ? 'Grand Total' : currentSectionTitle,
        isGrand,
        checks,
        hasMismatch: mismatches.length > 0,
      });

      if (!isGrand) {
        sectionSupplyCalc = 0;
        sectionInstallCalc = 0;
        sectionServiceCalc = 0;
      }
      return;
    }

    if (r.excluded) return;

    // 1. Missing description
    if (!normalizeCellText(r.description)) {
      addIssue(
        r.key,
        createIssue({
          code: 'MISSING_DESCRIPTION',
          severity: SEVERITY.ERROR,
          field: 'description',
          message: 'Missing description',
        })
      );
    }

    if (r.rowType !== 'item' && r.rowType !== 'part') return;

    const isGroupParent = activeParents.has(r.key);
    const orig = r.original || {};

    // 2. Validate raw numeric cells (invalid qty / rates / amounts)
    checkRawNumericField(orig.rawQty, r.qty, 'Quantity', 'qty', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawSupplyRate, parseBoqNumber(orig.rawSupplyRate), 'Supply Rate', 'supply_rate', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawInstallRate, parseBoqNumber(orig.rawInstallRate), 'Install Rate', 'install_rate', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawServiceRate, parseBoqNumber(orig.rawServiceRate), 'Service Rate', 'service_rate', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawRate, parseBoqNumber(orig.rawRate), 'Rate', 'rate', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawSupplyAmount, parseBoqNumber(orig.rawSupplyAmount), 'Supply Amount', 'supply_amount', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawInstallAmount, parseBoqNumber(orig.rawInstallAmount), 'Install Amount', 'install_amount', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawServiceAmount, parseBoqNumber(orig.rawServiceAmount), 'Service Amount', 'service_amount', issuesByKeyFor(issuesByKey, r.key));
    checkRawNumericField(orig.rawAmount, parseBoqNumber(orig.rawAmount), 'Amount', 'amount', issuesByKeyFor(issuesByKey, r.key));

    // Negative checks on edited numbers too
    if (r.qty != null && Number(r.qty) < 0) {
      addIssue(
        r.key,
        createIssue({
          code: 'NEGATIVE_VALUE',
          severity: SEVERITY.ERROR,
          field: 'qty',
          message: `Negative quantity (${r.qty})`,
        })
      );
    }
    ['supply_rate', 'install_rate', 'service_rate'].forEach((rf) => {
      if (Number(r[rf]) < 0) {
        addIssue(
          r.key,
          createIssue({
            code: 'NEGATIVE_VALUE',
            severity: SEVERITY.ERROR,
            field: rf,
            message: `Negative ${rf.replace('_', ' ')} (${r[rf]})`,
          })
        );
      }
    });

    if (isGroupParent) {
      // Group parents should not hold commercial totals directly
      const hasCommercials =
        (Number(r.qty) || 0) > 0 ||
        (Number(r.supply_rate) || 0) > 0 ||
        (Number(r.install_rate) || 0) > 0 ||
        (Number(r.service_rate) || 0) > 0;
      if (hasCommercials) {
        addIssue(
          r.key,
          createIssue({
            code: 'PRICED_PARENT_ROW',
            severity: SEVERITY.WARNING,
            field: 'qty',
            message: 'Parent row has commercial qty/rate alongside child items; parent commercial values will be excluded from totals.',
          })
        );
      }
      return;
    }

    // Leaf item checks:
    const hasSupply = (Number(r.supply_rate) || 0) > 0;
    const hasInstall = (Number(r.install_rate) || 0) > 0;
    const hasService = (Number(r.service_rate) || 0) > 0;
    const hasAnyRate = hasSupply || hasInstall || hasService;
    const hasQty = r.qty != null && Number(r.qty) > 0;
    const unitTxt = normalizeCellText(r.unit);

    // 3. Missing / invalid unit on leaf item
    if (!unitTxt) {
      addIssue(
        r.key,
        createIssue({
          code: 'MISSING_UNIT',
          severity: SEVERITY.WARNING,
          field: 'unit',
          message: 'Missing unit on BOQ line item',
        })
      );
    } else if (parseBoqNumber(unitTxt) != null && !UNIT_LIKE_RE.test(unitTxt)) {
      addIssue(
        r.key,
        createIssue({
          code: 'INVALID_UNIT',
          severity: SEVERITY.WARNING,
          field: 'unit',
          message: `Unit "${unitTxt}" looks numeric instead of a unit of measure`,
        })
      );
    }

    // 4. Missing qty or rate mismatch (skip missing-qty warning on explicit Rate Only / RO rows)
    const isRateOnlyQty = RATE_ONLY_NUMBER_RE.test(normalizeCellText(orig.rawQty));
    if (
      r.qty == null &&
      !isRateOnlyQty &&
      (hasAnyRate || r.supply_amount != null || r.install_amount != null || r.service_amount != null)
    ) {
      addIssue(
        r.key,
        createIssue({
          code: 'MISSING_QTY',
          severity: SEVERITY.WARNING,
          field: 'qty',
          message: 'Missing quantity on priced BOQ item',
        })
      );
    }
    if (hasQty && !hasAnyRate) {
      addIssue(
        r.key,
        createIssue({
          code: 'MISSING_RATE',
          severity: SEVERITY.WARNING,
          field: 'rate',
          message: 'Quantity entered without any rate',
        })
      );
    }

    // 5. Amount calculation discrepancies
    const qtyVal = r.qty ?? 0;
    const amountPairs = [
      ['supply', r.supply_rate || null, r.supply_amount],
      ['install', r.install_rate || null, r.install_amount],
      ['service', r.service_rate || null, r.service_amount],
    ];
    amountPairs.forEach(([label, rateVal, srcAmt]) => {
      const disc = computeAmountDiscrepancy(qtyVal, rateVal, srcAmt);
      if (disc) {
        addIssue(
          r.key,
          createIssue({
            code: 'AMOUNT_MISMATCH',
            severity: SEVERITY.WARNING,
            field: `${label}_amount`,
            message: `Amount mismatch (${label}): source ${disc.source} vs qty×rate ${disc.calc}`,
            detail: { kind: label, ...disc },
          })
        );
      }
    });

    // 6. Duplicate BOQ item detection
    const normDesc = normalizeDescriptionForCompare(r.description);
    if (normDesc) {
      const fingerprint = `${normDesc}::${unitTxt.toLowerCase()}`;
      if (seenItems.has(fingerprint)) {
        const first = seenItems.get(fingerprint);
        addIssue(
          r.key,
          createIssue({
            code: 'DUPLICATE_ITEM',
            severity: SEVERITY.WARNING,
            field: 'description',
            message: `Possible duplicate BOQ item (matches row ${first.sourceRow}: "${first.description.slice(0, 48)}")`,
            detail: { duplicateOfRow: first.sourceRow, duplicateOfKey: first.key },
          })
        );
      } else {
        seenItems.set(fingerprint, r);
      }
    }

    // Accumulate calculated totals for section/grand total reconciliation
    const eff = getRowEffectiveAmounts(r);
    sectionSupplyCalc = round2(sectionSupplyCalc + eff.calcSupply);
    sectionInstallCalc = round2(sectionInstallCalc + eff.calcInstall);
    sectionServiceCalc = round2(sectionServiceCalc + eff.calcService);
    grandSupplyCalc = round2(grandSupplyCalc + eff.calcSupply);
    grandInstallCalc = round2(grandInstallCalc + eff.calcInstall);
    grandServiceCalc = round2(grandServiceCalc + eff.calcService);
  });

  return { issuesByKey, totalReconciliation };
}

function issuesByKeyFor(map, key) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  return list;
}
