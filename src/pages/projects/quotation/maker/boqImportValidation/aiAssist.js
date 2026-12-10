/**
 * Optional AI-assisted classification & suggestion puller for genuinely ambiguous BOQ rows & hierarchy.
 *
 * Guardrails:
 * - Rule-based deterministic validation always runs first.
 * - Assist may ONLY propose structural suggestions (suggestedRowType, suggestedParentKey,
 *   suggestedSr, suggestedParentHeading, confidence, reason) marked as PENDING user approval.
 * - Commercial values (qty, unit, rates, amounts) and source descriptions are never altered.
 * - Importer remains 100% functional whether an external endpoint is configured or built-in
 *   contextual disambiguation is used.
 */

import { computeSequentialBoqSerials, parseSerialToken } from './normalizeNumbering';
import { APPROVAL_STATUS, SEVERITY, confidenceLevel, createIssue } from './validationUtils';
import { revalidateReviewRows } from './validateRows';

const ALLOWED_ROW_TYPES = new Set(['heading', 'item', 'part', 'note']);

const SECTION_CUE_RE =
  /\b(system|network|equipment|works?|part|piping|pipework|alarm|detection|pump|hydrant|sprinkler|extinguisher|panel|cabling|earthing|valves?|accessories|section|schedule|civil|mechanical|electrical|plumbing|fire\s+protection|suppression)\b/i;

const SPEC_OR_NOTE_RE =
  /^(\d+[\.)]|[•\-*]|\([a-z0-9]+\)|[a-z]\))\s+|^(note|remarks?|make|brand|capacity|head|flow|power|motor|voltage|including|complete\s+with|conforming|confirming|as\s+per|suitable\s+for|along\s+with|warranty|terms?|gst|tax(?:es)?|delivery|validity)\b|\b(is\s*:?\s*\d|nfpa|ul\s*listed|fm\s*approved|rpm|kwh?|hp\b|bar\b|lpm\b|gpm\b|moc\b|flanged?)\b/i;

const DELIVERABLE_RE =
  /\b(sitc|supply|installation|erection|testing|commissioning|providing|fixing|laying|fabricat(?:ing|ion)|valve|pump|pipe|piping|extinguisher|panel|detector|sprinkler|hydrant|hose|cable|coupling|flange|gauge|switch|alarm|motor|tank|riser|manifold)\b/i;

const VARIANT_CUE_RE =
  /\b(\d+(\.\d+)?\s*(mm|cm|m|mtr|nb|kg|ltr|bar|hp|kw|kva|amp|v|dn)|dn\s*\d+|class\s*[a-z0-9]+)\b/i;

/**
 * Identify only genuinely ambiguous rows that could benefit from structural disambiguation.
 */
export function findAmbiguousRows(rows) {
  return (rows || []).filter((r) => {
    if (r.excluded && !r.isInferred) return false;
    if (
      (r.approvalStatus === APPROVAL_STATUS.APPROVED || r.approvalStatus === APPROVAL_STATUS.EDITED) &&
      r.rowType !== 'unknown'
    ) {
      return false;
    }
    if (r.rowType === 'unknown') return true;
    if (
      r.issues?.some((i) =>
        [
          'AMBIGUOUS_HEADING_OR_NOTE',
          'AMBIGUOUS_CONTINUATION',
          'UNPRICED_ITEM_NO_CHILDREN',
          'MISSING_SERIAL',
          'DUPLICATE_SERIAL',
          'NUMBERING_GAP',
          'NUMBERING_OUT_OF_ORDER',
          'INCONSISTENT_NUMBERING',
          'PARENT_PREFIX_MISMATCH',
          'UNRECOGNIZED_SERIAL',
        ].includes(i.code)
      )
    ) {
      return true;
    }
    if (r.confidence === 'low' || (r.confidence === 'medium' && r.approvalStatus === APPROVAL_STATUS.PENDING)) {
      return true;
    }
    return false;
  });
}

/**
 * Strip disallowed fields from a suggestion item so commercial data and source text stay immutable.
 */
export function sanitizeAiSuggestion(rawItem, targetRow, allRows) {
  if (!rawItem || !targetRow) return null;
  const rowKeys = new Set((allRows || []).map((r) => r.key));
  const out = {};

  if (ALLOWED_ROW_TYPES.has(rawItem.suggestedRowType)) {
    out.suggestedRowType = rawItem.suggestedRowType;
  }
  if (
    rawItem.suggestedParentKey === null ||
    (typeof rawItem.suggestedParentKey === 'string' &&
      rowKeys.has(rawItem.suggestedParentKey) &&
      rawItem.suggestedParentKey !== targetRow.key)
  ) {
    out.suggestedParentKey = rawItem.suggestedParentKey;
  }
  if (typeof rawItem.suggestedSr === 'string' && rawItem.suggestedSr.trim().length <= 24) {
    out.suggestedSr = rawItem.suggestedSr.trim();
  }
  // Only inferred parent suggestions may propose a synthetic heading label; never overwrite source descriptions.
  if (targetRow.isInferred && typeof rawItem.suggestedParentHeading === 'string' && rawItem.suggestedParentHeading.trim()) {
    out.description = rawItem.suggestedParentHeading.trim();
  }

  const score = Number(rawItem.confidence);
  out.confidenceScore = Number.isFinite(score) ? Math.min(0.95, Math.max(0.1, score)) : 0.65;
  out.confidence = confidenceLevel(out.confidenceScore);
  out.reason =
    typeof rawItem.reason === 'string' && rawItem.reason.trim()
      ? `AI assist: ${rawItem.reason.trim()}`
      : 'AI assist suggestion — review and approve before applying';

  return out;
}

function isHeadingLikeText(desc) {
  const s = String(desc || '').trim();
  if (!s) return false;
  if (SPEC_OR_NOTE_RE.test(s)) return false;
  if (/^[A-Za-z0-9\s/().-]{2,35}\s*:\s*\S+/.test(s)) return false;
  if (/^[a-z]/.test(s) || /[.;]$/.test(s)) return false;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length > 10 || s.length > 90) return false;
  const letters = s.replace(/[^A-Za-z]/g, '');
  const isAllCaps = letters.length >= 2 && s === s.toUpperCase();
  return isAllCaps || SECTION_CUE_RE.test(s);
}

function isSpecOrNoteText(desc) {
  const s = String(desc || '').trim();
  if (!s) return false;
  if (SPEC_OR_NOTE_RE.test(s)) return true;
  if (/^[A-Za-z0-9\s/().-]{2,35}\s*:\s*\S+/.test(s)) return true;
  if (/^[a-z]/.test(s)) return true;
  const words = s.split(/\s+/).filter(Boolean);
  if (/[.;]$/.test(s) && words.length >= 4) return true;
  return false;
}

function cleanAmbiguousSerial(rawSr) {
  const tok = parseSerialToken(rawSr);
  if (tok?.normalized) return tok.normalized;
  return String(rawSr || '')
    .trim()
    .replace(/[)\].]+$/, '')
    .trim();
}

/**
 * Built-in contextual corrector & suggestion puller for ambiguous BOQ rows when no external
 * endpoint is configured. Inspects numbering resets, parent-child context, technical spec cues,
 * and section boundaries.
 */
export function classifyAmbiguousLocally(currentRows, ambiguousRows) {
  const rows = currentRows || [];
  const idxByKey = new Map(rows.map((r, idx) => [r.key, idx]));

  const nextActiveRow = (startIdx) => {
    for (let j = startIdx + 1; j < rows.length; j += 1) {
      if (rows[j].rowType !== 'blank' && rows[j].rowType !== 'total') return rows[j];
    }
    return null;
  };

  const prevActiveRow = (startIdx) => {
    for (let j = startIdx - 1; j >= 0; j -= 1) {
      if (rows[j].rowType !== 'blank') return rows[j];
    }
    return null;
  };

  const findPrecedingByType = (startIdx, types) => {
    const allowed = new Set(types);
    for (let j = startIdx - 1; j >= 0; j -= 1) {
      const r = rows[j];
      if (!r.excluded && allowed.has(r.rowType)) return r;
      if (r.rowType === 'total') break;
    }
    return null;
  };

  const lookaheadRows = (startIdx, limit = 4) => {
    const out = [];
    for (let j = startIdx + 1; j < rows.length && out.length < limit; j += 1) {
      if (rows[j].rowType === 'blank' || rows[j].rowType === 'total') break;
      out.push(rows[j]);
    }
    return out;
  };

  const { desiredSrByKey } = computeSequentialBoqSerials(rows);
  const suggestions = [];

  for (const row of ambiguousRows || []) {
    const idx = idxByKey.get(row.key);
    if (idx == null) continue;
    const desc = String(row.originalDescription || row.description || '').trim();
    const hasQty = row.qty != null && Number(row.qty) > 0;
    const hasRate =
      (row.supply_rate || 0) > 0 || (row.install_rate || 0) > 0 || (row.service_rate || 0) > 0;
    const priced = hasQty || hasRate;
    const nextRow = nextActiveRow(idx);
    const prevRow = prevActiveRow(idx);
    const nextTok = nextRow ? parseSerialToken(nextRow.sourceSr || nextRow.approvedSr) : null;
    const issueCodes = new Set((row.issues || []).map((i) => i.code));
    const prevItem = findPrecedingByType(idx, ['item', 'part']);
    const prevHeading = findPrecedingByType(idx, ['heading']);

    if (issueCodes.has('AMBIGUOUS_HEADING_OR_NOTE')) {
      const restartsSequence =
        nextTok &&
        ((nextTok.kind === 'int' && nextTok.n === 1) ||
          nextTok.kind === 'section_child' ||
          (nextTok.kind === 'letter' && nextTok.orderValue === 1));
      if (restartsSequence && isHeadingLikeText(desc) && !isSpecOrNoteText(desc)) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'heading',
          suggestedParentKey: null,
          confidence: 0.88,
          reason: 'Section-style title directly precedes numbering reset',
        });
        continue;
      }
      if (isSpecOrNoteText(desc) && prevItem) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'note',
          suggestedParentKey: prevItem.key,
          confidence: 0.85,
          reason: 'Descriptive specification or remark belongs under the preceding item',
        });
        continue;
      }
      if (isHeadingLikeText(desc) && (!prevRow || prevRow.rowType === 'total' || prevRow.rowType === 'heading')) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'heading',
          suggestedParentKey: null,
          confidence: 0.83,
          reason: 'Unnumbered title follows a section boundary or total row',
        });
        continue;
      }
      suggestions.push({
        key: row.key,
        suggestedRowType: prevItem ? 'note' : 'heading',
        suggestedParentKey: prevItem ? prevItem.key : null,
        confidence: 0.72,
        reason: prevItem
          ? 'Unnumbered unpriced text — review as note under previous item vs heading'
          : 'Unnumbered standalone text — review as section heading',
      });
      continue;
    }

    if (issueCodes.has('AMBIGUOUS_CONTINUATION')) {
      if (isSpecOrNoteText(desc) && prevItem) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'note',
          suggestedParentKey: prevItem.key,
          confidence: 0.87,
          reason: 'Matches specification/scope wording for the preceding line item',
        });
        continue;
      }
      if (isHeadingLikeText(desc) && nextTok && ['int', 'section_child'].includes(nextTok.kind)) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'heading',
          suggestedParentKey: null,
          confidence: 0.82,
          reason: 'Short heading-style phrase directly above numbered items',
        });
        continue;
      }
      if (prevItem) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'note',
          suggestedParentKey: prevItem.key,
          confidence: 0.74,
          reason: 'Unnumbered unpriced line following an item — treated as continuation note',
        });
        continue;
      }
    }

    if (
      issueCodes.has('NUMBERING_GAP') ||
      issueCodes.has('MISSING_SERIAL') ||
      issueCodes.has('DUPLICATE_SERIAL') ||
      issueCodes.has('NUMBERING_OUT_OF_ORDER') ||
      issueCodes.has('INCONSISTENT_NUMBERING') ||
      issueCodes.has('PARENT_PREFIX_MISMATCH') ||
      issueCodes.has('UNRECOGNIZED_SERIAL')
    ) {
      const nextSr = desiredSrByKey.get(row.key);
      if (nextSr != null) {
        const curSr = String(row.approvedSr || row.sourceSr || '').trim();
        suggestions.push({
          key: row.key,
          suggestedRowType: row.rowType,
          suggestedParentKey: row.parentKey ?? null,
          suggestedSr: nextSr,
          confidence: 0.92,
          reason: curSr && curSr !== nextSr
            ? `Counted item sequence — renumber "${curSr}" to "${nextSr}"`
            : `Counted item sequence — assign missing serial "${nextSr}"`,
        });
        continue;
      }
    }

    if (issueCodes.has('UNPRICED_ITEM_NO_CHILDREN')) {
      const ahead = lookaheadRows(idx, 4);
      const hasBlankOrLetterVariantChildren = ahead.some((cand) => {
        const cTok = parseSerialToken(cand.sourceSr);
        const cPriced =
          cand.qty != null ||
          (cand.supply_rate || 0) > 0 ||
          (cand.install_rate || 0) > 0 ||
          (cand.service_rate || 0) > 0;
        return (
          cPriced &&
          (cTok.kind === 'empty' || cTok.kind === 'letter' || cTok.kind === 'roman') &&
          VARIANT_CUE_RE.test(cand.description || '')
        );
      });

      if (hasBlankOrLetterVariantChildren) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'item',
          suggestedParentKey: row.parentKey ?? prevHeading?.key ?? null,
          confidence: 0.82,
          reason: 'Followed by variant/sub-part priced rows — keep as parent item and link children',
        });
        continue;
      }

      if (isHeadingLikeText(desc) && (!DELIVERABLE_RE.test(desc) || (nextTok && nextTok.kind === 'int' && nextTok.n === 1))) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'heading',
          suggestedParentKey: null,
          confidence: 0.85,
          reason: 'Unpriced section/category title with no child rows — convert to Heading',
        });
        continue;
      }

      if (DELIVERABLE_RE.test(desc)) {
        suggestions.push({
          key: row.key,
          suggestedRowType: 'item',
          suggestedParentKey: row.parentKey ?? prevHeading?.key ?? null,
          confidence: 0.76,
          reason: 'Deliverable item description without qty/rates — keep as Item and verify missing rates',
        });
        continue;
      }

      suggestions.push({
        key: row.key,
        suggestedRowType: 'heading',
        suggestedParentKey: null,
        confidence: 0.75,
        reason: 'No qty, rates, or child items — review as Heading',
      });
      continue;
    }

    if (row.isInferred) {
      suggestions.push({
        key: row.key,
        suggestedRowType: 'item',
        suggestedParentKey: row.parentKey ?? prevHeading?.key ?? null,
        confidence: row.confidenceScore || 0.78,
        reason: 'Inferred parent group for clustered child items — approve or rename heading',
      });
      continue;
    }

    const cleanedSr = cleanAmbiguousSerial(row.sourceSr);
    if (priced) {
      const tok = parseSerialToken(row.sourceSr);
      const looksLikeSub = ['letter', 'roman', 'compound'].includes(tok.kind) && Boolean(prevItem);
      suggestions.push({
        key: row.key,
        suggestedRowType: looksLikeSub ? 'part' : 'item',
        suggestedParentKey: looksLikeSub ? prevItem.key : row.parentKey ?? prevHeading?.key ?? null,
        ...(cleanedSr && cleanedSr !== row.sourceSr ? { suggestedSr: cleanedSr } : {}),
        confidence: 0.79,
        reason: looksLikeSub
          ? 'Priced sub-serial row linked to preceding parent item'
          : 'Priced row classified as line item under active section',
      });
    } else if (isHeadingLikeText(desc)) {
      suggestions.push({
        key: row.key,
        suggestedRowType: 'heading',
        suggestedParentKey: null,
        ...(cleanedSr && cleanedSr !== row.sourceSr ? { suggestedSr: cleanedSr } : {}),
        confidence: 0.78,
        reason: 'Unpriced title text classified as section heading',
      });
    } else if (prevItem && desc) {
      suggestions.push({
        key: row.key,
        suggestedRowType: 'note',
        suggestedParentKey: prevItem.key,
        confidence: 0.75,
        reason: 'Unpriced text attached as specification note to preceding item',
      });
    }
  }

  return { suggestions };
}

/**
 * Request structural disambiguation & pull pending suggestions for ambiguous BOQ rows.
 * Uses classifierFn or VITE_BOQ_AI_ENDPOINT when configured, otherwise runs the built-in
 * contextual corrector & suggestion puller. Never throws or alters commercial values.
 *
 * @param {{
 *   rows: object[],
 *   sheetName?: string,
 *   endpoint?: string,
 *   classifierFn?: (payload: object) => Promise<{ suggestions?: object[] }>,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} opts
 */
export async function requestAiBoqAssist({
  rows,
  sheetName = 'Sheet',
  endpoint = null,
  classifierFn = null,
  fetchImpl = null,
  timeoutMs = 8000,
}) {
  const currentRows = rows || [];
  const ambiguous = findAmbiguousRows(currentRows);
  if (!ambiguous.length) {
    return {
      available: true,
      analyzedCount: 0,
      suggestionsApplied: 0,
      message: 'No ambiguous rows found requiring AI disambiguation.',
      ...revalidateReviewRows(currentRows),
    };
  }

  const resolvedEndpoint =
    endpoint ||
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_BOQ_AI_ENDPOINT) ||
    '';

  // Only pass structural/descriptive context (no secrets, no commercial mutation capability)
  const payload = {
    sheetName,
    ambiguousKeys: ambiguous.map((r) => r.key),
    rows: currentRows.map((r) => ({
      key: r.key,
      sourceRow: r.sourceRow,
      sourceSr: r.sourceSr,
      description: r.originalDescription || r.description,
      unit: r.unit,
      hasQty: r.qty != null && Number(r.qty) > 0,
      hasRate: (r.supply_rate || 0) > 0 || (r.install_rate || 0) > 0 || (r.service_rate || 0) > 0,
      detectedRowType: r.detectedRowType,
      parentKey: r.parentKey,
      isInferred: Boolean(r.isInferred),
    })),
  };

  try {
    let responseData = null;
    if (typeof classifierFn === 'function') {
      responseData = await classifierFn(payload);
    } else if (resolvedEndpoint) {
      const fetcher = fetchImpl || globalThis.fetch;
      if (typeof fetcher !== 'function') {
        throw new Error('Fetch unavailable');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetcher(resolvedEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`AI endpoint returned ${res.status}`);
        responseData = await res.json();
      } finally {
        clearTimeout(timer);
      }
    } else {
      responseData = classifyAmbiguousLocally(currentRows, ambiguous);
    }

    const suggestions = Array.isArray(responseData?.suggestions) ? responseData.suggestions : [];
    const byKey = new Map(suggestions.map((s) => [s?.key, s]));
    let suggestionsApplied = 0;

    const updated = currentRows.map((row) => {
      const rawSug = byKey.get(row.key);
      if (!rawSug) return row;
      const clean = sanitizeAiSuggestion(rawSug, row, currentRows);
      if (!clean) return row;
      suggestionsApplied += 1;
      const existingIssues = (row.issues || []).filter((i) => i.code !== 'AI_SUGGESTION');
      existingIssues.push(
        createIssue({
          code: 'AI_SUGGESTION',
          severity: SEVERITY.INFO,
          field: 'rowType',
          message: clean.reason,
        })
      );
      return {
        ...row,
        ...clean,
        // Never auto-approve uncertain structural corrections
        approvalStatus: APPROVAL_STATUS.PENDING,
        aiSuggested: true,
        issues: existingIssues,
      };
    });

    return {
      available: true,
      analyzedCount: ambiguous.length,
      suggestionsApplied,
      message:
        suggestionsApplied > 0
          ? `Analyzed ${ambiguous.length} ambiguous row(s) and pulled ${suggestionsApplied} pending suggestion(s) for review.`
          : `Reviewed ${ambiguous.length} ambiguous row(s) with no additional structural changes.`,
      ...revalidateReviewRows(updated),
    };
  } catch (err) {
    return {
      available: false,
      analyzedCount: ambiguous.length,
      suggestionsApplied: 0,
      message: `AI assist unavailable (${err?.message || 'offline'}) — continuing with deterministic rule-based validation.`,
      ...revalidateReviewRows(currentRows),
    };
  }
}
