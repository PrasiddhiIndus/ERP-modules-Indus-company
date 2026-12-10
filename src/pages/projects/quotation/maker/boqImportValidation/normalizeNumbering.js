/**
 * Serial number parser, format classifier, and sequence/duplicate validator.
 * Supports: 1/2/3, a/b/c, 2.a/2.b, 2.1/2.2, multi-level (1.a.1, A.1.a), Roman, blanks.
 */

import { normalizeCellText } from '../boqImportParse';
import { APPROVAL_STATUS, SEVERITY, confidenceLevel, createIssue } from './validationUtils';

const ROMAN_VALUES = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

export function parseRomanNumeral(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || !/^[ivxlcdm]+$/.test(s) || s.length > 6) return null;
  let total = 0;
  for (let idx = 0; idx < s.length; idx += 1) {
    const cur = ROMAN_VALUES[s[idx]];
    const next = ROMAN_VALUES[s[idx + 1]] || 0;
    if (!cur) return null;
    total += cur < next ? -cur : cur;
  }
  return total > 0 && total <= 399 ? total : null;
}

function stripWrappers(raw) {
  let s = normalizeCellText(raw);
  // Strip outer parentheses like "(a)" or "(1)" and trailing ")" or "." except numeric decimals
  if (/^\([a-z0-9ivx]+\)$/i.test(s)) {
    s = s.slice(1, -1).trim();
  } else if (/^[a-z0-9ivx]+\)$/i.test(s)) {
    s = s.slice(0, -1).trim();
  }
  if (/^([a-z]|[a-z0-9]+\.[a-z0-9.]+)\.$/i.test(s)) {
    s = s.slice(0, -1);
  }
  return s;
}

/**
 * Parse a raw BOQ serial token into structured hierarchy and style metadata.
 */
export function parseSerialToken(sr) {
  const original = normalizeCellText(sr);
  if (!original) {
    return {
      kind: 'empty',
      style: 'empty',
      raw: '',
      normalized: '',
      segments: [],
      depth: 0,
      parentToken: null,
      orderValue: null,
    };
  }

  const s = stripWrappers(original);

  // "5.0" / "10.00" -> whole integer item number
  if (/^\d+\.0+$/.test(s)) {
    const n = Number(s);
    return {
      kind: 'int',
      style: 'int',
      raw: original,
      normalized: String(n),
      n,
      segments: [n],
      depth: 1,
      parentToken: null,
      orderValue: n,
    };
  }

  // Pure integer: 1, 2, 3
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return {
      kind: 'int',
      style: 'int',
      raw: original,
      normalized: String(n),
      n,
      segments: [n],
      depth: 1,
      parentToken: null,
      orderValue: n,
    };
  }

  // Compound numeric decimal: 2.1, 2.2, 1.1.1
  if (/^\d+(\.\d+)+$/.test(s)) {
    const parts = s.split('.').map(Number);
    return {
      kind: 'decimal',
      style: parts.length === 2 ? 'int_decimal' : 'multi_decimal',
      raw: original,
      normalized: parts.join('.'),
      parts,
      segments: parts,
      depth: parts.length,
      parentToken: parts.slice(0, -1).join('.'),
      orderValue: parts[parts.length - 1],
    };
  }

  // Compound integer + letter (+ optional deeper segments): 2.a, 2.b, 2.a.1, 1.2.a
  if (/^[a-z0-9]+(\.[a-z0-9]+)+$/i.test(s)) {
    const rawSegs = s.split('.');
    const segments = rawSegs.map((seg) => (/^\d+$/.test(seg) ? Number(seg) : seg));
    const first = segments[0];
    const last = segments[segments.length - 1];
    const isSectionChild = typeof first === 'string' && /^[A-Z]+$/.test(first);
    const isIntLetter =
      segments.length === 2 && typeof first === 'number' && typeof last === 'string' && /^[a-z]$/i.test(last);

    const lastOrder =
      typeof last === 'number'
        ? last
        : /^[a-z]$/i.test(last)
          ? last.toLowerCase().charCodeAt(0) - 96
          : parseRomanNumeral(last);

    const style = isSectionChild
      ? 'section_child'
      : isIntLetter
        ? 'int_letter'
        : 'multi_mixed';

    return {
      kind: isSectionChild ? 'section_child' : 'compound',
      style,
      raw: original,
      normalized: rawSegs.join('.'),
      segments,
      depth: segments.length,
      parentToken: rawSegs.slice(0, -1).join('.'),
      orderValue: lastOrder,
      isLetterLeaf: typeof last === 'string' && /^[a-z]$/i.test(last),
    };
  }

  // Single uppercase section letter: A, B, C
  if (/^[A-Z]$/.test(s)) {
    return {
      kind: 'section',
      style: 'upper_alpha',
      raw: original,
      normalized: s,
      segments: [s],
      depth: 1,
      parentToken: null,
      orderValue: s.charCodeAt(0) - 64,
    };
  }

  // Explicit multi-char Roman numerals (ii, iii, iv, vi) or single-char wrapped/uppercase roman context handled later
  if (/^(ii|iii|iv|vi|vii|viii|ix|xi|xii|xiii|xiv|xv)$/i.test(s)) {
    const val = parseRomanNumeral(s);
    return {
      kind: 'roman',
      style: 'roman',
      raw: original,
      normalized: s.toLowerCase(),
      segments: [s.toLowerCase()],
      depth: 1,
      parentToken: null,
      orderValue: val,
    };
  }

  // Single lowercase letter: a, b, c
  if (/^[a-z]$/.test(s)) {
    return {
      kind: 'letter',
      style: 'lower_alpha',
      raw: original,
      normalized: s,
      segments: [s],
      depth: 1,
      parentToken: null,
      orderValue: s.charCodeAt(0) - 96,
    };
  }

  // Section-prefixed headers like "Part A", "Sec-1"
  const secMatch = s.match(/^(?:part|sec(?:tion)?)\s*[-.:]?\s*([a-z0-9]+)$/i);
  if (secMatch) {
    const code = secMatch[1].toUpperCase();
    return {
      kind: 'section',
      style: 'section_word',
      raw: original,
      normalized: code,
      segments: [code],
      depth: 1,
      parentToken: null,
      orderValue: /^\d+$/.test(code) ? Number(code) : code.charCodeAt(0) - 64,
    };
  }

  return {
    kind: 'other',
    style: 'other',
    raw: original,
    normalized: original,
    segments: [original],
    depth: 1,
    parentToken: null,
    orderValue: null,
  };
}

/**
 * Format a child serial based on parent serial and child index (1-based) + style.
 */
export function formatChildSerial(parentSr, oneBasedIndex, preferredStyle = 'int_letter') {
  const idx = Math.max(1, Number(oneBasedIndex) || 1);
  const base = normalizeCellText(parentSr);
  const letter = String.fromCharCode(96 + ((idx - 1) % 26) + 1);
  if (!base) {
    return preferredStyle === 'lower_alpha' ? letter : String(idx);
  }
  if (preferredStyle === 'int_decimal' || preferredStyle === 'multi_decimal') {
    return `${base}.${idx}`;
  }
  if (preferredStyle === 'lower_alpha') {
    return letter;
  }
  return `${base}.${letter}`;
}

/**
 * Validate serial numbering across classified rows (missing, duplicates, gaps, out-of-order, mixed styles).
 * Mutates nothing; returns issues keyed by row.key.
 */
export function validateRowNumbering(rows) {
  /** @type {Map<string, object[]>} */
  const issuesByKey = new Map();
  const addIssue = (key, issue) => {
    if (!key) return;
    const list = issuesByKey.get(key) || [];
    list.push(issue);
    issuesByKey.set(key, list);
  };

  /** @type {Map<string, object[]>} */
  const groups = new Map();
  const rowByKey = new Map((rows || []).map((r) => [r.key, r]));

  (rows || []).forEach((r) => {
    if (r.excluded || ['blank', 'total', 'note'].includes(r.rowType)) return;
    const scopeKey = `${r.parentKey || '__root__'}::${r.rowType === 'heading' ? 'heading' : 'node'}`;
    const list = groups.get(scopeKey) || [];
    list.push(r);
    groups.set(scopeKey, list);
  });

  groups.forEach((siblings, scopeKey) => {
    const seen = new Map();
    const styles = new Set();
    let lastOrder = null;
    let lastStyle = null;
    const parentId = scopeKey.split('::')[0];
    const parentRow = parentId !== '__root__' ? rowByKey.get(parentId) : null;
    const parentToken = parentRow ? parseSerialToken(parentRow.suggestedSr || parentRow.sourceSr).normalized : null;

    siblings.forEach((r, idx) => {
      const srRaw = normalizeCellText(
        ['approved', 'edited'].includes(r.approvalStatus)
          ? r.approvedSr || r.suggestedSr || r.sourceSr
          : r.sourceSr
      );
      const token = parseSerialToken(srRaw);

      if (token.kind === 'empty') {
        // Missing serial on active item (headings without serial are common in BOQs, flag lightly; items with qty/rate flag clearly)
        if (r.rowType === 'item' || r.rowType === 'part') {
          const suggested =
            r.suggestedSr ||
            (parentToken
              ? formatChildSerial(parentToken, idx + 1, lastStyle || 'int_letter')
              : String(lastOrder != null ? lastOrder + 1 : idx + 1));
          addIssue(
            r.key,
            createIssue({
              code: 'MISSING_SERIAL',
              severity: SEVERITY.WARNING,
              field: 'sr',
              message: `Missing serial number on active ${r.rowType}`,
              detail: { suggestedSr: suggested },
            })
          );
        }
        return;
      }

      if (token.kind === 'other') {
        addIssue(
          r.key,
          createIssue({
            code: 'UNRECOGNIZED_SERIAL',
            severity: SEVERITY.WARNING,
            field: 'sr',
            message: `Unrecognized serial format "${srRaw}"`,
          })
        );
        return;
      }

      const normKey = token.normalized.toLowerCase();
      if (seen.has(normKey)) {
        const firstRow = seen.get(normKey);
        addIssue(
          r.key,
          createIssue({
            code: 'DUPLICATE_SERIAL',
            severity: SEVERITY.ERROR,
            field: 'sr',
            message: `Duplicate serial number "${srRaw}" (first seen at row ${firstRow.sourceRow})`,
            detail: { duplicateOfRow: firstRow.sourceRow, duplicateOfKey: firstRow.key },
          })
        );
      } else {
        seen.set(normKey, r);
      }

      // Check parent prefix consistency (e.g. child 3.a placed under parent 2)
      if (parentToken && token.parentToken && token.parentToken.toLowerCase() !== parentToken.toLowerCase()) {
        // Only mismatch if parent is numeric/alpha prefix style and child explicitly carries a different numeric/alpha prefix
        if (!['lower_alpha', 'roman'].includes(token.style)) {
          addIssue(
            r.key,
            createIssue({
              code: 'PARENT_PREFIX_MISMATCH',
              severity: SEVERITY.WARNING,
              field: 'sr',
              message: `Serial "${srRaw}" does not match parent serial "${parentToken}"`,
              detail: { expectedParent: parentToken, actualPrefix: token.parentToken },
            })
          );
        }
      }

      styles.add(token.style);
      if (lastStyle && lastStyle !== token.style && !['section_word', 'upper_alpha'].includes(token.style)) {
        addIssue(
          r.key,
          createIssue({
            code: 'INCONSISTENT_NUMBERING',
            severity: SEVERITY.WARNING,
            field: 'sr',
            message: `Inconsistent numbering style "${srRaw}" (${token.style} mixed with ${lastStyle})`,
            detail: { expectedStyle: lastStyle, actualStyle: token.style },
          })
        );
      }
      lastStyle = token.style;

      if (token.orderValue != null) {
        if (lastOrder != null) {
          if (token.orderValue <= lastOrder && !seen.has(normKey + '__repeat')) {
            if (token.orderValue < lastOrder) {
              addIssue(
                r.key,
                createIssue({
                  code: 'NUMBERING_OUT_OF_ORDER',
                  severity: SEVERITY.WARNING,
                  field: 'sr',
                  message: `Out-of-order serial "${srRaw}" after previous order ${lastOrder}`,
                })
              );
            }
          } else if (token.orderValue > lastOrder + 1) {
            addIssue(
              r.key,
              createIssue({
                code: 'NUMBERING_GAP',
                severity: SEVERITY.WARNING,
                field: 'sr',
                message: `Numbering gap before "${srRaw}" (expected step ${lastOrder + 1})`,
                detail: { expectedOrder: lastOrder + 1, actualOrder: token.orderValue },
              })
            );
          }
        }
        lastOrder = Math.max(lastOrder ?? 0, token.orderValue);
      }
    });
  });

  return issuesByKey;
}

const NUMBERING_ISSUE_CODES = new Set([
  'MISSING_SERIAL',
  'DUPLICATE_SERIAL',
  'NUMBERING_GAP',
  'NUMBERING_OUT_OF_ORDER',
  'INCONSISTENT_NUMBERING',
  'PARENT_PREFIX_MISMATCH',
  'UNRECOGNIZED_SERIAL',
]);

function toRomanLower(num) {
  const n = Math.max(1, Math.min(399, Number(num) || 1));
  const table = [
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let rem = n;
  let out = '';
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

function toAlphaSeq(index, uppercase = false) {
  let n = Math.max(1, Number(index) || 1);
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode((uppercase ? 65 : 97) + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function dominantStyle(tokens, fallbackStyle) {
  const counts = new Map();
  tokens.forEach((t) => {
    if (!t || t.kind === 'empty' || t.kind === 'other') return;
    counts.set(t.style, (counts.get(t.style) || 0) + 1);
  });
  let best = fallbackStyle;
  let bestCount = 0;
  counts.forEach((cnt, style) => {
    if (cnt > bestCount) {
      best = style;
      bestCount = cnt;
    }
  });
  return best;
}

function orderRowsByHierarchy(rows) {
  const list = rows || [];
  const keySet = new Set(list.map((r) => r.key));
  const childrenByParent = new Map();
  const topLevel = [];

  list.forEach((r) => {
    if (r.parentKey && r.parentKey !== r.key && keySet.has(r.parentKey)) {
      const arr = childrenByParent.get(r.parentKey) || [];
      arr.push(r);
      childrenByParent.set(r.parentKey, arr);
    } else {
      topLevel.push(r);
    }
  });

  const ordered = [];
  const visited = new Set();
  const visit = (row) => {
    if (!row || visited.has(row.key)) return;
    visited.add(row.key);
    ordered.push(row);
    const kids = childrenByParent.get(row.key) || [];
    kids.forEach(visit);
  };

  topLevel.forEach(visit);
  // Safety pass in case a cycle disconnected any rows
  list.forEach((r) => {
    if (!visited.has(r.key)) ordered.push(r);
  });
  return ordered;
}

/**
 * Compute sequential serial numbers for every active heading, item, and part group
 * by counting rows in order within each parent, closing any gaps, duplicates, or
 * parent-prefix mismatches. Pure helper used by both Organize & Renumber and AI Assist.
 */
export function computeSequentialBoqSerials(rows) {
  const ordered = orderRowsByHierarchy(rows);
  const effectiveSrByKey = new Map();
  const desiredSrByKey = new Map();

  const rowEffectiveSr = (r) =>
    normalizeCellText(
      ['approved', 'edited'].includes(r.approvalStatus)
        ? r.approvedSr || r.suggestedSr || r.sourceSr
        : r.approvedSr || r.sourceSr
    );

  // 1. Headings
  const activeHeadings = ordered.filter((r) => !r.excluded && r.rowType === 'heading');
  const headingTokens = activeHeadings.map((h) => parseSerialToken(rowEffectiveSr(h)));
  const headingStyle = dominantStyle(headingTokens, 'empty');
  const hasCodedHeadings = headingTokens.some((t) => t.kind !== 'empty' && t.kind !== 'other');
  activeHeadings.forEach((h, idx) => {
    let nextSr = '';
    if (hasCodedHeadings) {
      if (headingStyle === 'int') nextSr = String(idx + 1);
      else nextSr = toAlphaSeq(idx + 1, true);
    }
    desiredSrByKey.set(h.key, nextSr);
    effectiveSrByKey.set(h.key, nextSr);
  });

  // 2. Group active items & parts by parentKey
  const groups = new Map();
  ordered.forEach((r) => {
    if (r.excluded || !['item', 'part'].includes(r.rowType)) return;
    const pKey = r.parentKey || '__root__';
    const arr = groups.get(pKey) || [];
    arr.push(r);
    groups.set(pKey, arr);
  });

  const rowByKey = new Map(ordered.map((r) => [r.key, r]));

  // Iterate in ordered (top-down parent-before-child) sequence so parent serials are ready first
  const visitedGroups = new Set();
  ordered.forEach((r) => {
    if (r.excluded || !['item', 'part'].includes(r.rowType)) return;
    const pKey = r.parentKey || '__root__';
    if (visitedGroups.has(pKey)) return;
    visitedGroups.add(pKey);

    const siblings = groups.get(pKey) || [];
    const parentRow = pKey !== '__root__' ? rowByKey.get(pKey) : null;
    const parentSr = parentRow
      ? effectiveSrByKey.get(parentRow.key) ?? rowEffectiveSr(parentRow)
      : '';
    const tokens = siblings.map((s) => parseSerialToken(rowEffectiveSr(s)));

    let targetStyle = 'int';
    if (!parentRow || parentRow.rowType === 'heading') {
      const dom = dominantStyle(tokens, 'int');
      targetStyle = dom === 'section_child' && parentSr ? 'section_child' : 'int';
    } else {
      // Child part (or sub-part under part)
      const fallback = parentRow.parentKey && rowByKey.get(parentRow.parentKey)?.rowType === 'item'
        ? 'multi_decimal'
        : 'lower_alpha';
      targetStyle = dominantStyle(tokens, fallback);
    }

    siblings.forEach((s, idx) => {
      const oneBased = idx + 1;
      let nextSr = String(oneBased);
      if (!parentRow || parentRow.rowType === 'heading') {
        nextSr = targetStyle === 'section_child' && parentSr ? `${parentSr}.${oneBased}` : String(oneBased);
      } else if (targetStyle === 'lower_alpha') {
        nextSr = toAlphaSeq(oneBased, false);
      } else if (targetStyle === 'roman') {
        nextSr = toRomanLower(oneBased);
      } else if (targetStyle === 'int_decimal' || targetStyle === 'multi_decimal') {
        nextSr = parentSr ? `${parentSr}.${oneBased}` : String(oneBased);
      } else if (targetStyle === 'int_letter' || targetStyle === 'multi_mixed') {
        if (parentSr) {
          const parentIsPart = parentRow.rowType === 'part';
          nextSr = parentIsPart ? `${parentSr}.${oneBased}` : `${parentSr}.${toAlphaSeq(oneBased, false)}`;
        } else {
          nextSr = toAlphaSeq(oneBased, false);
        }
      } else {
        nextSr = toAlphaSeq(oneBased, false);
      }
      desiredSrByKey.set(s.key, nextSr);
      effectiveSrByKey.set(s.key, nextSr);
    });
  });

  return { ordered, desiredSrByKey };
}

/**
 * Automatically organize row hierarchy order and renumber all active groups sequentially
 * by counting items, closing gaps, duplicates, missing serials, and prefix mismatches.
 * Preserves commercial values and original Excel snapshots.
 */
export function organizeBoqRows(rows) {
  const { ordered, desiredSrByKey } = computeSequentialBoqSerials(rows);
  let updatedCount = 0;
  const reordered = ordered.some((r, idx) => r.key !== (rows || [])[idx]?.key);

  const nextRows = ordered.map((r) => {
    if (!desiredSrByKey.has(r.key)) return r;
    const nextSr = desiredSrByKey.get(r.key);
    const currentSr = normalizeCellText(
      ['approved', 'edited'].includes(r.approvalStatus)
        ? r.approvedSr || r.suggestedSr || r.sourceSr
        : r.approvedSr || r.sourceSr
    );
    const hasNumberingIssue = (r.issues || []).some((iss) => NUMBERING_ISSUE_CODES.has(iss.code));
    if (nextSr === currentSr && !hasNumberingIssue) {
      return r;
    }
    updatedCount += 1;
    return {
      ...r,
      suggestedSr: nextSr,
      approvedSr: nextSr,
      approvalStatus: APPROVAL_STATUS.APPROVED,
      confidenceScore: 0.96,
      confidence: confidenceLevel(0.96),
      reason:
        currentSr && currentSr !== nextSr
          ? `Organized sequence: renumbered "${currentSr}" → "${nextSr}"`
          : !currentSr && nextSr
            ? `Organized sequence: assigned serial "${nextSr}"`
            : `Verified sequential serial "${nextSr}"`,
    };
  });

  return { rows: nextRows, updatedCount, reordered };
}
