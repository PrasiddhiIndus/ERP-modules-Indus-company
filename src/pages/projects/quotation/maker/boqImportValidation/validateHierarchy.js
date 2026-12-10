/**
 * Hierarchical BOQ validation & missing parent heading inference.
 * Handles sections (A, B), items (1, 2), parts (a, b, 2.a, 2.1), multi-level (1.a.1),
 * continuation descriptions, and inferred missing parent headings (pending user approval).
 */

import { normalizeCellText } from '../boqImportParse';
import { formatChildSerial, parseSerialToken } from './normalizeNumbering';
import {
  APPROVAL_STATUS,
  HARMLESS_BLANK_NUMBER_RE,
  SEVERITY,
  confidenceLevel,
  createIssue,
} from './validationUtils';

const TRAILING_STOP_WORDS = new Set([
  'of',
  'with',
  'for',
  'in',
  'and',
  'or',
  'the',
  'a',
  'an',
  'to',
  'from',
  'by',
  'type',
  'size',
  'dia',
  'diameter',
  'nominal',
  '-',
  '–',
  '—',
  ':',
  '/',
  ',',
]);

const VARIANT_TOKEN_RE =
  /(\d+(\.\d+)?\s*(mm|cm|m|mtr|nb|kg|g|ltr|l|bar|hp|kw|kva|amp|a|v|inch|in|"|'|dia|dn)|dn\s*\d+|class\s*[a-z0-9]+)/i;

function isContinuationText(desc) {
  const s = normalizeCellText(desc);
  if (!s) return false;
  if (/^(\d+[\.)]|[•\-*]|\([a-z0-9]+\))\s+/i.test(s)) return true;
  if (/^[a-z]\)\s*\S/i.test(s)) return true;
  if (/^[a-z]/.test(s)) return true;
  if (/^(note|remarks?|make|brand|capacity|head|flow|power|motor|voltage|including|complete with|with|supply of|as per|confirming|conforming)\b/i.test(s)) {
    return true;
  }
  if (/^[A-Za-z0-9\s/().-]{2,35}\s*:\s*\S+/.test(s)) return true;
  return false;
}

function looksLikeUnnumberedHeading(desc, nextRowToken) {
  const s = normalizeCellText(desc);
  if (!s || isContinuationText(s)) return false;
  const words = s.split(/\s+/);
  if (words.length > 9 || s.length > 85) return false;
  if (/[.;]$/.test(s)) return false;
  const isAllCaps = s === s.toUpperCase() && /[A-Z]/.test(s);
  const restartsAtOne = nextRowToken && nextRowToken.kind === 'int' && nextRowToken.n === 1;
  return isAllCaps || restartsAtOne;
}

/**
 * Extract longest shared leading phrase across sibling descriptions when items represent
 * size/rating variants of the same product (e.g. "Isolation Valve 100mm dia" + "Isolation Valve 80mm dia").
 */
export function extractSharedParentStem(descriptions) {
  const list = (descriptions || []).map((d) => normalizeCellText(d)).filter(Boolean);
  if (list.length < 2) return null;

  const tokenized = list.map((d) =>
    d
      .replace(/([a-z])(\d)/gi, '$1 $2')
      .split(/\s+/)
      .filter(Boolean)
  );
  const origWordsFirst = list[0].split(/\s+/).filter(Boolean);
  const minLen = Math.min(...tokenized.map((t) => t.length));

  let prefixLen = 0;
  for (let i = 0; i < minLen; i += 1) {
    const w0 = tokenized[0][i].toLowerCase().replace(/[,:;-]+$/, '');
    if (!w0) break;
    const allMatch = tokenized.every(
      (t) => t[i].toLowerCase().replace(/[,:;-]+$/, '') === w0
    );
    if (!allMatch) break;
    prefixLen += 1;
  }

  // Trim trailing connector/stop words from common prefix
  while (prefixLen > 0) {
    const tail = tokenized[0][prefixLen - 1].toLowerCase().replace(/[,:;-]+$/, '');
    if (TRAILING_STOP_WORDS.has(tail) || /^\d+$/.test(tail)) {
      prefixLen -= 1;
    } else {
      break;
    }
  }

  if (prefixLen < 1) return null;

  // Map tokenized prefix back to clean slice of original first description
  const prefixWordsNorm = tokenized[0].slice(0, prefixLen);
  const stem = origWordsFirst.slice(0, Math.min(prefixLen, origWordsFirst.length)).join(' ').replace(/[,:\-–—/]+$/, '').trim();
  if (!stem) return null;

  // Require at least 2 words, OR 1 descriptive noun >= 4 chars when all rows have variant tokens
  const hasTwoWords = prefixWordsNorm.length >= 2;
  const hasStrongSingleWord = prefixWordsNorm.length === 1 && stem.replace(/[^a-z]/gi, '').length >= 4;
  if (!hasTwoWords && !hasStrongSingleWord) return null;

  const remainders = list.map((d) => d.slice(stem.length).trim());
  if (remainders.some((rem) => !rem)) return null;
  const uniqueRemainders = new Set(remainders.map((r) => r.toLowerCase()));
  if (uniqueRemainders.size < 2) return null;

  // For single-word stems, insist on explicit size/variant pattern on every item to avoid false positives
  if (!hasTwoWords && !remainders.every((rem) => VARIANT_TOKEN_RE.test(rem))) {
    return null;
  }
  // For multi-word stems, require at least one item to show variant/size/rating or clear distinction
  const anyVariant = remainders.some((rem) => VARIANT_TOKEN_RE.test(rem));
  if (!anyVariant && prefixWordsNorm.length < 2) return null;

  return stem;
}

/**
 * First-pass structural classification and parent-child resolution.
 * Input rows already contain raw/vals/rates/original snapshot and preliminary total/banner flags.
 */
export function classifyAndResolveHierarchy(rawItems) {
  let currentHeadingKey = null;
  let currentItemKey = null;
  let lastPricedKey = null;
  let headingIsSection = false;

  /** @type {Map<string, { parentKey: string|null, priced: boolean, token: object, row: object }>} */
  const itemInfo = new Map();
  /** Maps normalized serial (lowercase) -> row key within current section (and global section map). */
  let srMapInHeading = new Map();
  const sectionKeyByCode = new Map();
  const globalKeyBySr = new Map();

  const resolved = [];

  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i];
    const { key, vals, rates, isBanner, isTotal, isBlank } = item;
    const issues = [];

    if (isBlank) {
      resolved.push({
        ...item,
        rowType: 'blank',
        detectedRowType: 'blank',
        suggestedRowType: 'blank',
        parentKey: null,
        originalParentKey: null,
        suggestedParentKey: null,
        suggestedSr: '',
        excluded: true,
        confidenceScore: 1,
        confidence: confidenceLevel(1),
        reason: 'Blank row',
        approvalStatus: APPROVAL_STATUS.NONE,
        issues,
      });
      continue;
    }

    if (isBanner) {
      resolved.push({
        ...item,
        rowType: 'note',
        detectedRowType: 'note',
        suggestedRowType: 'note',
        parentKey: null,
        originalParentKey: null,
        suggestedParentKey: null,
        suggestedSr: '',
        excluded: true,
        confidenceScore: 0.95,
        confidence: confidenceLevel(0.95),
        reason: 'Type-of-job banner excluded by default',
        approvalStatus: APPROVAL_STATUS.NONE,
        issues: [
          createIssue({
            code: 'JOB_BANNER',
            severity: SEVERITY.INFO,
            message: 'Type-of-job banner — excluded by default',
          }),
        ],
      });
      continue;
    }

    if (isTotal) {
      currentItemKey = null;
      lastPricedKey = null;
      resolved.push({
        ...item,
        rowType: 'total',
        detectedRowType: 'total',
        suggestedRowType: 'total',
        parentKey: null,
        originalParentKey: null,
        suggestedParentKey: null,
        suggestedSr: '',
        excluded: true,
        confidenceScore: 0.95,
        confidence: confidenceLevel(0.95),
        reason: 'Section/grand total row — excluded from priced items',
        approvalStatus: APPROVAL_STATUS.NONE,
        issues: [
          createIssue({
            code: 'TOTAL_ROW',
            severity: SEVERITY.INFO,
            message: 'Section/grand total row — not imported as a priced item',
          }),
        ],
      });
      continue;
    }

    const token = parseSerialToken(vals.sr);
    const hasQty = vals.qty != null;
    const hasRate =
      (rates.supply_rate || 0) !== 0 ||
      (rates.install_rate || 0) !== 0 ||
      (rates.service_rate || 0) !== 0 ||
      vals.rate != null;
    const priced = hasQty || hasRate;

    // Peek next non-blank token for heading-reset heuristics
    let nextToken = null;
    for (let j = i + 1; j < rawItems.length; j += 1) {
      if (!rawItems[j].isBlank) {
        nextToken = parseSerialToken(rawItems[j].vals.sr);
        break;
      }
    }

    let rowType = 'unknown';
    let suggestedRowType = null;
    let parentKey = null;
    let suggestedParentKey = null;
    let suggestedSr = token.normalized || '';
    let confidenceScore = 0.9;
    let reason = '';
    let approvalStatus = APPROVAL_STATUS.NONE;

    if (token.kind === 'section' && priced) {
      const group = currentItemKey ? itemInfo.get(currentItemKey) : null;
      if (group && !group.priced) {
        rowType = 'part';
        parentKey = currentItemKey;
        reason = 'Lettered priced row under unpriced parent item';
      } else {
        rowType = 'item';
        parentKey = headingIsSection ? null : currentHeadingKey;
        currentItemKey = key;
        reason = 'Lettered priced item';
      }
      lastPricedKey = key;
    } else if (token.kind === 'section') {
      rowType = 'heading';
      currentHeadingKey = key;
      headingIsSection = true;
      currentItemKey = null;
      srMapInHeading = new Map();
      sectionKeyByCode.set(token.normalized.toLowerCase(), key);
      confidenceScore = 0.96;
      reason = `Section heading "${token.normalized}"`;
    } else if (token.kind === 'section_child') {
      const secKey = token.parentToken
        ? sectionKeyByCode.get(token.parentToken.toLowerCase()) || srMapInHeading.get(token.parentToken.toLowerCase())
        : null;
      if (token.depth <= 2) {
        rowType = 'item';
        parentKey = secKey || currentHeadingKey;
        currentItemKey = key;
        if (priced) lastPricedKey = key;
        reason = secKey ? `Item under section ${token.parentToken}` : 'Section-prefixed item';
        if (!secKey && token.parentToken && !currentHeadingKey) {
          issues.push(
            createIssue({
              code: 'MISSING_PARENT_HEADING',
              severity: SEVERITY.WARNING,
              field: 'parentKey',
              message: `Parent heading "${token.parentToken}" is missing above "${vals.sr}"`,
            })
          );
          confidenceScore = 0.72;
        }
      } else {
        rowType = 'part';
        const pKey =
          srMapInHeading.get(token.parentToken.toLowerCase()) ||
          globalKeyBySr.get(token.parentToken.toLowerCase()) ||
          currentItemKey;
        parentKey = pKey || currentHeadingKey;
        if (!pKey) {
          rowType = 'item';
          issues.push(
            createIssue({
              code: 'MISSING_PARENT_HEADING',
              severity: SEVERITY.WARNING,
              field: 'parentKey',
              message: `Sub-item "${vals.sr}" has no matching parent "${token.parentToken}"`,
            })
          );
          confidenceScore = 0.65;
        } else {
          reason = `Child item under ${token.parentToken}`;
        }
        if (priced) lastPricedKey = key;
      }
    } else if (
      token.kind === 'letter' ||
      token.kind === 'roman' ||
      (token.kind === 'decimal' && token.depth >= 2) ||
      token.kind === 'compound'
    ) {
      // Explicit compound prefix lookup (e.g. 2.a -> '2', 1.a.1 -> '1.a', 2.1 -> '2')
      const explicitParentKey = token.parentToken
        ? srMapInHeading.get(token.parentToken.toLowerCase()) ||
          globalKeyBySr.get(token.parentToken.toLowerCase())
        : null;

      const fallbackParent = currentItemKey || lastPricedKey;
      const chosenParentKey = explicitParentKey || (token.parentToken ? null : fallbackParent);
      const parentInfo = chosenParentKey ? itemInfo.get(chosenParentKey) : null;

      // Preserve compatibility for "2.0" priced followed by "2.1" priced as sibling items
      const parentRaw = parentInfo?.token?.raw || '';
      const isDecimalSiblingPair =
        token.kind === 'decimal' &&
        /^\d+\.0+$/.test(parentRaw) &&
        parentInfo?.priced &&
        priced;

      if (isDecimalSiblingPair) {
        rowType = 'item';
        parentKey = parentInfo.parentKey;
        currentItemKey = key;
        lastPricedKey = key;
        confidenceScore = 0.86;
        reason = `Decimal sibling after ${parentRaw}`;
      } else if (chosenParentKey && parentInfo) {
        rowType = 'part';
        parentKey = chosenParentKey;
        lastPricedKey = key;
        confidenceScore = explicitParentKey ? 0.95 : 0.85;
        reason = `Child (${vals.sr}) under parent ${parentInfo.row.sourceSr || parentInfo.row.description.slice(0, 28)}`;

        if (parentInfo.priced && priced) {
          issues.push(
            createIssue({
              code: 'INCORRECT_PARENT_CHILD',
              severity: SEVERITY.WARNING,
              field: 'parentKey',
              message: `Parent "${parentInfo.row.sourceSr || parentInfo.row.description}" also has qty/rate; parent rows should not contribute to totals`,
            })
          );
          confidenceScore = 0.7;
        }
      } else {
        // Orphan child (e.g., '2.a' or 'a' with no parent above it)
        rowType = 'item';
        parentKey = currentHeadingKey;
        currentItemKey = key;
        lastPricedKey = key;
        confidenceScore = 0.55;
        reason = `Child serial "${vals.sr}" has no parent row above it`;
        issues.push(
          createIssue({
            code: 'MISSING_PARENT_HEADING',
            severity: SEVERITY.WARNING,
            field: 'parentKey',
            message: `Child item "${vals.sr}" has no parent heading/item above it`,
          })
        );
      }
    } else if (token.kind === 'int' || (token.kind === 'decimal' && token.depth === 1)) {
      rowType = 'item';
      parentKey = currentHeadingKey;
      currentItemKey = key;
      if (priced) lastPricedKey = key;
      confidenceScore = 0.94;
      reason = priced ? 'Numbered item' : 'Unpriced group item / parent';
    } else if (token.kind === 'empty') {
      if (vals.description && !hasQty && !hasRate && !vals.unit) {
        if (looksLikeUnnumberedHeading(vals.description, nextToken)) {
          if (!lastPricedKey) {
            rowType = 'heading';
            currentHeadingKey = key;
            headingIsSection = false;
            currentItemKey = null;
            srMapInHeading = new Map();
            confidenceScore = 0.82;
            reason = 'Unnumbered section heading before first item';
          } else {
            rowType = 'note';
            parentKey = lastPricedKey;
            suggestedRowType = 'heading';
            suggestedParentKey = null;
            approvalStatus = APPROVAL_STATUS.PENDING;
            confidenceScore = 0.68;
            reason = 'Unnumbered short title before numbering reset — suggested as Section Heading';
            issues.push(
              createIssue({
                code: 'AMBIGUOUS_HEADING_OR_NOTE',
                severity: SEVERITY.INFO,
                field: 'rowType',
                message: 'Short unnumbered line before numbering restart; verify Heading vs Note',
              })
            );
          }
        } else if (lastPricedKey || currentItemKey) {
          rowType = 'note';
          parentKey = lastPricedKey || currentItemKey;
          confidenceScore = isContinuationText(vals.description) ? 0.92 : 0.65;
          reason = isContinuationText(vals.description)
            ? 'Continuation / specification line attached to previous item'
            : 'Unnumbered unpriced description treated as continuation note';
          if (confidenceScore < 0.75) {
            issues.push(
              createIssue({
                code: 'AMBIGUOUS_CONTINUATION',
                severity: SEVERITY.INFO,
                field: 'rowType',
                message: 'Unnumbered unpriced text — verify continuation note vs heading',
              })
            );
          }
        } else {
          rowType = 'heading';
          currentHeadingKey = key;
          headingIsSection = false;
          currentItemKey = null;
          srMapInHeading = new Map();
          confidenceScore = 0.7;
          reason = 'Unnumbered title above items treated as heading';
        }
      } else if (vals.description || hasQty || hasRate) {
        rowType = 'item';
        parentKey = currentHeadingKey;
        currentItemKey = key;
        if (priced) lastPricedKey = key;
        confidenceScore = 0.72;
        reason = 'Row has commercial data without serial number';
      } else {
        rowType = 'blank';
      }
    } else {
      // Other unrecognized serial format
      if (priced) {
        rowType = 'item';
        parentKey = currentHeadingKey;
        currentItemKey = key;
        lastPricedKey = key;
        confidenceScore = 0.6;
        reason = `Unrecognized serial "${vals.sr}" with commercial values`;
      } else if (vals.description) {
        rowType = 'heading';
        currentHeadingKey = key;
        currentItemKey = null;
        srMapInHeading = new Map();
        confidenceScore = 0.6;
        reason = `Unrecognized serial "${vals.sr}" without commercial values — treated as heading`;
      }
    }

    const rowObj = {
      ...item,
      rowType,
      detectedRowType: rowType,
      suggestedRowType: suggestedRowType || rowType,
      parentKey,
      originalParentKey: parentKey,
      suggestedParentKey: suggestedParentKey !== undefined ? suggestedParentKey : parentKey,
      suggestedSr,
      excluded: rowType === 'blank',
      isInferred: false,
      approvalStatus,
      confidenceScore,
      confidence: confidenceLevel(confidenceScore),
      reason,
      issues,
    };

    if (rowType === 'item' || rowType === 'part') {
      itemInfo.set(key, { parentKey, priced, token, row: rowObj });
      if (token.normalized) {
        srMapInHeading.set(token.normalized.toLowerCase(), key);
        globalKeyBySr.set(token.normalized.toLowerCase(), key);
      }
    }

    resolved.push(rowObj);
  }

  // Flag unpriced items that ended up with no child parts
  const parentKeysWithChildren = new Set(
    resolved.filter((r) => !r.excluded && r.parentKey).map((r) => r.parentKey)
  );
  resolved.forEach((r) => {
    if (r.rowType === 'item' && !r.excluded) {
      const hasUnit = Boolean(normalizeCellText(r.unit));
      const hasRawQtyPlaceholder = HARMLESS_BLANK_NUMBER_RE.test(
        normalizeCellText(r.original?.rawQty)
      );
      const hasQtyOrRate =
        r.qty != null ||
        hasUnit ||
        hasRawQtyPlaceholder ||
        (r.supply_rate || 0) > 0 ||
        (r.install_rate || 0) > 0 ||
        (r.service_rate || 0) > 0;
      if (!hasQtyOrRate && !parentKeysWithChildren.has(r.key)) {
        r.issues.push(
          createIssue({
            code: 'UNPRICED_ITEM_NO_CHILDREN',
            severity: SEVERITY.WARNING,
            field: 'rowType',
            message: 'Item has no qty/rate and no child items — verify if Heading or missing rates',
          })
        );
        if (r.suggestedRowType === 'item') {
          r.suggestedRowType = 'heading';
          r.approvalStatus = APPROVAL_STATUS.PENDING;
          r.confidenceScore = Math.min(r.confidenceScore, 0.68);
          r.confidence = confidenceLevel(r.confidenceScore);
          r.reason = 'No qty/rate and no children — consider converting to Heading';
        }
      }
    }
  });

  return injectInferredParentSuggestions(resolved, parentKeysWithChildren);
}

/**
 * Detect clusters requiring an inferred parent heading:
 * 1) Priced lead item (e.g. "2 | Isolation Valve 100mm dia") followed by blank-serial priced sibling(s)
 *    ("| Isolation Valve 80mm dia") sharing a clear common stem ("Isolation Valve").
 * 2) Orphan explicit children (e.g. "2.a | Isolation Valve 100mm dia", "2.b | Isolation Valve 80mm dia")
 *    missing parent "2" above them.
 */
function injectInferredParentSuggestions(rows, parentKeysWithChildren) {
  const out = [];
  const rowHasChildren = (k) => parentKeysWithChildren.has(k);
  const used = new Set();

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (used.has(r.key)) continue;

    // Pattern 1: Orphan compound children cluster (e.g. 2.a, 2.b with MISSING_PARENT_HEADING)
    const tok = parseSerialToken(r.sourceSr);
    const hasMissingParent = r.issues?.some((iss) => iss.code === 'MISSING_PARENT_HEADING');
    if (
      hasMissingParent &&
      tok.parentToken &&
      !r.excluded &&
      ['compound', 'decimal', 'section_child'].includes(tok.kind)
    ) {
      const cluster = [r];
      let j = i + 1;
      while (j < rows.length) {
        const nxt = rows[j];
        const nxtTok = parseSerialToken(nxt.sourceSr);
        if (
          !nxt.excluded &&
          nxt.issues?.some((iss) => iss.code === 'MISSING_PARENT_HEADING') &&
          nxtTok.parentToken === tok.parentToken
        ) {
          cluster.push(nxt);
          j += 1;
        } else {
          break;
        }
      }
      const stem = extractSharedParentStem(cluster.map((c) => c.description));
      const inferredLabel = stem || `Group ${tok.parentToken} (Missing Parent Heading)`;
      const inferredKey = `inferred_${tok.parentToken}_${r.key}`;
      const confScore = stem ? 0.86 : 0.65;

      const inferredRow = makeInferredParentRow({
        key: inferredKey,
        anchorRow: r,
        parentSr: tok.parentToken,
        headingText: inferredLabel,
        parentKey: r.parentKey,
        clusterLength: cluster.length,
        confidenceScore: confScore,
        reason: stem
          ? `Inferred missing parent "${inferredLabel}" (${tok.parentToken}) for orphan child items (${cluster.map((c) => c.sourceSr).join(', ')}). Requires approval.`
          : `Synthesized missing parent "${tok.parentToken}" for orphan child items. Requires approval and manual title check.`,
      });

      out.push(inferredRow);
      cluster.forEach((c) => {
        used.add(c.key);
        out.push({
          ...c,
          suggestedRowType: 'part',
          suggestedParentKey: inferredKey,
          suggestedSr: c.sourceSr,
          approvalStatus: APPROVAL_STATUS.PENDING,
          confidenceScore: confScore,
          confidence: confidenceLevel(confScore),
          reason: `Link ${c.sourceSr} under inferred parent "${inferredLabel}"`,
        });
      });
      continue;
    }

    // Pattern 2: Lead item (with or without serial) + consecutive blank-serial priced siblings sharing stem
    const leadHasNoExistingChildren = r.rowType === 'item' && !r.excluded && !rowHasChildren(r.key);
    const leadTok = parseSerialToken(r.sourceSr);
    const leadIsLeafParentCandidate =
      leadHasNoExistingChildren &&
      (leadTok.kind === 'int' || leadTok.kind === 'empty') &&
      Boolean(normalizeCellText(r.description));

    if (leadIsLeafParentCandidate) {
      const cluster = [r];
      let j = i + 1;
      while (j < rows.length) {
        const nxt = rows[j];
        const nxtTok = parseSerialToken(nxt.sourceSr);
        const nxtPriced =
          nxt.qty != null ||
          (nxt.supply_rate || 0) > 0 ||
          (nxt.install_rate || 0) > 0 ||
          (nxt.service_rate || 0) > 0;
        if (
          nxt.rowType === 'item' &&
          !nxt.excluded &&
          !rowHasChildren(nxt.key) &&
          nxt.parentKey === r.parentKey &&
          nxtTok.kind === 'empty' &&
          nxtPriced
        ) {
          cluster.push(nxt);
          j += 1;
        } else {
          break;
        }
      }

      if (cluster.length >= 2) {
        const stem = extractSharedParentStem(cluster.map((c) => c.description));
        if (stem) {
          const baseSr = leadTok.normalized || String(out.filter((x) => !x.excluded && x.rowType === 'item' && x.parentKey === r.parentKey).length + 1);
          const inferredKey = `inferred_${r.key}`;
          const confScore = 0.89;
          const inferredRow = makeInferredParentRow({
            key: inferredKey,
            anchorRow: r,
            parentSr: baseSr,
            headingText: stem,
            parentKey: r.parentKey,
            clusterLength: cluster.length,
            confidenceScore: confScore,
            reason: `Inferred parent heading "${stem}" from ${cluster.length} consecutive sibling items (rows ${cluster[0].sourceRow}–${cluster[cluster.length - 1].sourceRow}). Requires approval.`,
          });

          out.push(inferredRow);
          cluster.forEach((c, idx) => {
            used.add(c.key);
            const childSr = formatChildSerial(baseSr, idx + 1, 'int_letter');
            const extraIssues = [...(c.issues || [])];
            if (idx === 0) {
              extraIssues.push(
                createIssue({
                  code: 'MISSING_PARENT_HEADING',
                  severity: SEVERITY.WARNING,
                  field: 'parentKey',
                  message: `Missing parent heading "${stem}" — suggested grouping into ${baseSr} -> ${childSr}`,
                })
              );
            }
            out.push({
              ...c,
              suggestedRowType: 'part',
              suggestedParentKey: inferredKey,
              suggestedSr: childSr,
              approvalStatus: APPROVAL_STATUS.PENDING,
              confidenceScore: confScore,
              confidence: confidenceLevel(confScore),
              reason: `Suggested child ${childSr} under inferred parent "${stem}"`,
              issues: extraIssues,
            });
          });
          continue;
        }
      }
    }

    used.add(r.key);
    out.push(r);
  }

  return out;
}

function makeInferredParentRow({
  key,
  anchorRow,
  parentSr,
  headingText,
  parentKey,
  clusterLength,
  confidenceScore,
  reason,
}) {
  return {
    key,
    sourceRow: anchorRow.sourceRow,
    sheetName: anchorRow.sheetName,
    sourceSr: '',
    originalSr: '',
    suggestedSr: parentSr,
    rowType: 'item',
    detectedRowType: 'inferred_parent',
    suggestedRowType: 'item',
    description: headingText,
    originalDescription: '',
    unit: '',
    qty: null,
    supply_rate: 0,
    install_rate: 0,
    service_rate: 0,
    supply_amount: null,
    install_amount: null,
    service_amount: null,
    make: '',
    remarks: '',
    parentKey: parentKey || null,
    originalParentKey: parentKey || null,
    suggestedParentKey: parentKey || null,
    excluded: true,
    isInferred: true,
    approvalStatus: APPROVAL_STATUS.PENDING,
    confidenceScore,
    confidence: confidenceLevel(confidenceScore),
    reason,
    original: null,
    issues: [
      createIssue({
        code: 'INFERRED_PARENT_HEADING',
        severity: SEVERITY.INFO,
        field: 'description',
        message: `Suggested parent heading "${headingText}" (${parentSr}) for ${clusterLength} child item(s) — requires user approval.`,
      }),
    ],
  };
}
