/**
 * Confirmed review rows → Quotation Maker createEmptyRow tree.
 * Preserves approved parent-child hierarchy, retained numbering, and commercial fields
 * while ensuring parent/group rows never contribute directly to financial totals.
 */

import { createEmptyRow, normalizeType, QUOTATION_TYPES } from './quotationMakerModel';

/**
 * Put BOQ rates into the column(s) the current quotation type prices on,
 * e.g. a supply-only BOQ imported into a Service quotation fills the service price.
 */
function fitRatesToQuotationType(row, quotationType) {
  if (!quotationType) return;
  const t = QUOTATION_TYPES[normalizeType(quotationType)];
  const rates = { supply_rate: row.supply_rate, install_rate: row.install_rate, rate: row.rate };
  if (t.pricing === 2) {
    if (!row.supply_rate && !row.install_rate && row.rate) {
      row.supply_rate = row.rate;
      row.rate = 0;
    }
    return;
  }
  if (rates[t.rateField]) return;
  const fallback =
    t.rateField === 'rate'
      ? row.supply_rate + row.install_rate
      : rates.rate || (t.rateField === 'supply_rate' ? row.install_rate : row.supply_rate);
  if (fallback) row[t.rateField] = fallback;
}

/**
 * Collect active continuation note text that should append to a parent item description.
 * @param {Array<object>} reviewRows
 */
function notesByParent(reviewRows) {
  const map = new Map();
  (reviewRows || []).forEach((r) => {
    if (r.excluded) return;
    if (r.rowType !== 'note') return;
    const targetParent = r.parentKey || r.originalParentKey;
    if (!targetParent || !r.description) return;
    const list = map.get(targetParent) || [];
    list.push(String(r.description).trim());
    map.set(targetParent, list);
  });
  return map;
}

function resolveEffectiveParentKey(r, importableKeys) {
  if (r.parentKey && importableKeys.has(r.parentKey)) return r.parentKey;
  if (r.originalParentKey && importableKeys.has(r.originalParentKey)) return r.originalParentKey;
  return null;
}

/**
 * @param {Array<object>} reviewRows - editable review rows from classify / validation / modal
 * @param {{ mode?: 'replace'|'append', existingRows?: object[], quotationType?: string }} [options]
 * @returns {{ rows: object[], showMake: boolean, showRemarks: boolean, importedCount: number }}
 */
export function reviewRowsToMakerRows(reviewRows, options = {}) {
  const mode = options.mode === 'append' ? 'append' : 'replace';
  const existing = mode === 'append' ? [...(options.existingRows || [])] : [];

  const notes = notesByParent(reviewRows);
  const importable = (reviewRows || []).filter((r) => {
    if (r.excluded) return false;
    // Never import an inferred parent heading unless user approved or manually edited it
    if (r.isInferred && !['approved', 'edited'].includes(r.approvalStatus)) return false;
    return ['heading', 'item', 'part'].includes(r.rowType);
  });

  const importableKeys = new Set(importable.map((r) => r.key));
  const groupParentKeys = new Set();
  importable.forEach((r) => {
    const pKey = resolveEffectiveParentKey(r, importableKeys);
    if (pKey) groupParentKeys.add(pKey);
  });

  /** @type {Map<string, string>} review key → maker id */
  const idByKey = new Map();
  const built = [];
  let showMake = false;
  let showRemarks = false;

  importable.forEach((r) => {
    const isHeading = r.rowType === 'heading';
    const effParentKey = resolveEffectiveParentKey(r, importableKeys);
    const parentId = effParentKey && idByKey.has(effParentKey) ? idByKey.get(effParentKey) : null;

    const row = createEmptyRow(isHeading ? 'heading' : 'item', parentId);
    idByKey.set(r.key, row.id);

    let description = String(r.description || '').trim();
    const extra = notes.get(r.key);
    if (extra?.length) {
      description = [description, ...extra].filter(Boolean).join('\n');
    }
    row.description = description;

    const retainedSr = String(
      ['approved', 'edited'].includes(r.approvalStatus)
        ? r.approvedSr || r.suggestedSr || r.sourceSr || ''
        : r.approvedSr || r.sourceSr || ''
    ).trim();

    row.source_sr = String(r.originalSr ?? r.sourceSr ?? '').trim();
    row.approved_sr = retainedSr;
    row.boq_source_meta = {
      sheetName: r.sheetName || 'Sheet',
      sourceRow: r.sourceRow ?? null,
      sourceSr: row.source_sr,
      approvedSr: retainedSr,
      originalDescription: r.originalDescription ?? r.original?.description ?? '',
      supply_amount: r.supply_amount ?? null,
      install_amount: r.install_amount ?? null,
      service_amount: r.service_amount ?? null,
      isInferred: Boolean(r.isInferred),
    };

    const isGroupParent = isHeading || groupParentKeys.has(r.key);
    if (isGroupParent) {
      // Parent rows never contribute directly to financial totals
      row.unit = '';
      row.qty = 0;
      row.rate = 0;
      row.supply_rate = 0;
      row.install_rate = 0;
      row.make = String(r.make || '').trim();
      row.remarks = String(r.remarks || '').trim();
    } else {
      row.unit = String(r.unit || '').trim();
      const qty = r.qty == null || r.qty === '' ? 0 : Number(r.qty);
      row.qty = Number.isFinite(qty) ? qty : 0;
      row.supply_rate = Number(r.supply_rate) || 0;
      row.install_rate = Number(r.install_rate) || 0;
      row.rate = Number(r.service_rate) || 0;
      fitRatesToQuotationType(row, options.quotationType);
      row.make = String(r.make || '').trim();
      row.remarks = String(r.remarks || '').trim();
    }

    if (row.make) showMake = true;
    if (row.remarks) showRemarks = true;

    built.push(row);
  });

  return {
    rows: mode === 'append' ? [...existing, ...built] : built,
    showMake,
    showRemarks,
    importedCount: built.length,
  };
}

/** True when maker already has any real content rows. */
export function makerHasLineItems(rows) {
  return (rows || []).some((r) => {
    if (!r) return false;
    if (r.row_type === 'heading' && String(r.description || '').trim()) return true;
    if (r.row_type === 'item') return true;
    return false;
  });
}
