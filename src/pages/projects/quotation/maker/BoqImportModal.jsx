import React, { useCallback, useMemo, useState } from 'react';
import { Check, ListOrdered, Loader2, Sparkles, Upload, X } from 'lucide-react';
import { parseBoqWorkbookFile } from './boqImportParse';
import {
  BOQ_FIELD_OPTIONS,
  detectBoqColumns,
  rankBoqSheets,
} from './boqImportDetect';
import { classifyBoqRows, summarize } from './boqImportClassify';
import {
  APPROVAL_STATUS,
  applySuggestionDecision,
  approveHighConfidenceSuggestions,
  findAmbiguousRows,
  markRowManualEdit,
  organizeBoqReviewRows,
  requestAiBoqAssist,
  revalidateReviewRows,
  validateWorkbookStructure,
} from './boqImportValidation';
import { makerHasLineItems, reviewRowsToMakerRows } from './boqImportToMakerRows';
import { normalizeType } from './quotationMakerModel';
import './boqImport.css';

const STEPS = ['upload', 'sheet', 'review', 'conflict'];

const AMBIGUOUS_TARGET_BY_TYPE = {
  normal: 'service',
  supply: 'supply',
  installation: 'installation',
  supply_installation: 'supply',
};

const ROW_TYPE_OPTIONS = [
  { value: 'heading', label: 'Heading' },
  { value: 'item', label: 'Item' },
  { value: 'part', label: 'Part' },
  { value: 'note', label: 'Note' },
  { value: 'total', label: 'Total' },
  { value: 'unknown', label: 'Unknown' },
];

const FILTER_TABS = [
  { id: 'all', label: 'All rows' },
  { id: 'errors', label: 'Errors' },
  { id: 'warnings', label: 'Warnings' },
  { id: 'suggestions', label: 'Suggestions' },
  { id: 'totals', label: 'Totals & Notes' },
];

function formatNumberOrDash(val) {
  if (val == null || val === '') return '—';
  const n = Number(val);
  return Number.isFinite(n) ? n.toLocaleString('en-IN') : String(val);
}

/**
 * @param {{
 *   open: boolean,
 *   onClose: () => void,
 *   existingRows: object[],
 *   onImport: (payload: { rows: object[], showMake: boolean, showRemarks: boolean, mode: string }) => void,
 *   quotationType?: string,
 * }} props
 */
export default function BoqImportModal({ open, onClose, existingRows = [], onImport, quotationType }) {
  const [step, setStep] = useState('upload');
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiStatusMsg, setAiStatusMsg] = useState('');
  const [aiStatusTone, setAiStatusTone] = useState('info');
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headerRowIndex, setHeaderRowIndex] = useState(-1);
  const [headerLabels, setHeaderLabels] = useState([]);
  const [columnMap, setColumnMap] = useState({});
  const [ambiguousRate, setAmbiguousRate] = useState(false);
  const [ambiguousTarget, setAmbiguousTarget] = useState(null);
  const [reviewRows, setReviewRows] = useState([]);
  const [workbookIssues, setWorkbookIssues] = useState([]);
  const [columnIssues, setColumnIssues] = useState([]);
  const [totalReconciliation, setTotalReconciliation] = useState([]);
  const [filterTab, setFilterTab] = useState('all');
  const [dragOver, setDragOver] = useState(false);
  const [pendingApply, setPendingApply] = useState(null);

  const reset = useCallback(() => {
    setStep('upload');
    setBusy(false);
    setAiBusy(false);
    setAiStatusMsg('');
    setAiStatusTone('info');
    setError('');
    setFileName('');
    setSheets([]);
    setSheetIndex(0);
    setHeaderRowIndex(-1);
    setHeaderLabels([]);
    setColumnMap({});
    setAmbiguousRate(false);
    setAmbiguousTarget(null);
    setReviewRows([]);
    setWorkbookIssues([]);
    setColumnIssues([]);
    setTotalReconciliation([]);
    setFilterTab('all');
    setPendingApply(null);
  }, []);

  const handleClose = () => {
    reset();
    onClose?.();
  };

  const applyClassificationResult = useCallback((result) => {
    setReviewRows(result.rows || []);
    setColumnIssues(result.columnIssues || []);
    setTotalReconciliation(result.totalReconciliation || []);
  }, []);

  const rebuildReview = useCallback(
    (grid, hdrIdx, map, rateTarget, labels = headerLabels, sheetNameOverride = null) => {
      const sheetName = sheetNameOverride || sheets[sheetIndex]?.name || 'Sheet';
      const result = classifyBoqRows({
        grid,
        headerRowIndex: hdrIdx,
        columnMap: map,
        headerLabels: labels,
        sheetName,
        ambiguousRateTarget: rateTarget,
      });
      applyClassificationResult(result);
    },
    [sheets, sheetIndex, headerLabels, applyClassificationResult]
  );

  const applySheetDetection = useCallback(
    (sheetIdx, workbookSheets) => {
      const list = workbookSheets || sheets;
      const sheet = list[sheetIdx];
      if (!sheet) return;
      const det = detectBoqColumns(sheet.grid);
      if (det.headerRowIndex < 0) {
        setError(
          'Could not find a BOQ header row on this sheet (need Description / Qty / Rate columns). Try another sheet.'
        );
        setHeaderRowIndex(-1);
        setHeaderLabels([]);
        setColumnMap({});
        setReviewRows([]);
        setColumnIssues([]);
        setTotalReconciliation([]);
        return;
      }
      setError('');
      setAiStatusMsg('');
      setHeaderRowIndex(det.headerRowIndex);
      setHeaderLabels(det.headerLabels || []);
      setColumnMap(det.columnMap);
      setAmbiguousRate(det.ambiguousRate);
      // Single "Rate" column → default it to the price column of the current quotation type.
      const defaultTarget = det.ambiguousRate ? AMBIGUOUS_TARGET_BY_TYPE[normalizeType(quotationType)] : null;
      setAmbiguousTarget(defaultTarget);
      const result = classifyBoqRows({
        grid: sheet.grid,
        headerRowIndex: det.headerRowIndex,
        columnMap: det.columnMap,
        headerLabels: det.headerLabels || [],
        sheetName: sheet.name,
        ambiguousRateTarget: defaultTarget,
      });
      applyClassificationResult(result);
      setFilterTab('all');
      setStep('review');
    },
    [sheets, quotationType, applyClassificationResult]
  );

  const onFile = async (file) => {
    if (!file) return;
    setBusy(true);
    setError('');
    setAiStatusMsg('');
    try {
      const wb = await parseBoqWorkbookFile(file);
      setFileName(wb.fileName);
      setSheets(wb.sheets);
      setWorkbookIssues(validateWorkbookStructure(wb.sheets));
      const ranked = rankBoqSheets(wb.sheets);
      const best = ranked.find((s) => s.recommended) || ranked[0];
      if (!best || best.score < 12) {
        setSheetIndex(0);
        setStep('sheet');
        setError(
          'No strong BOQ table detected. Pick a worksheet that contains item rows with Description and rates.'
        );
        return;
      }
      if (ranked.filter((s) => s.recommended).length > 1) {
        setSheetIndex(best.index);
        setStep('sheet');
        return;
      }
      setSheetIndex(best.index);
      applySheetDetection(best.index, wb.sheets);
    } catch (err) {
      setError(err?.message || 'Could not read file.');
      setStep('upload');
    } finally {
      setBusy(false);
    }
  };

  const summary = useMemo(
    () => summarize(reviewRows, totalReconciliation),
    [reviewRows, totalReconciliation]
  );

  const ambiguousCount = useMemo(() => findAmbiguousRows(reviewRows).length, [reviewRows]);

  const mappingReady = useMemo(() => {
    const fields = Object.values(columnMap);
    const hasDesc = fields.includes('description');
    if (!hasDesc) return false;
    if (ambiguousRate && !ambiguousTarget) return false;
    return true;
  }, [columnMap, ambiguousRate, ambiguousTarget]);

  const updateMapField = (col, field) => {
    const next = { ...columnMap, [col]: field };
    setColumnMap(next);
    const sheet = sheets[sheetIndex];
    if (!sheet) return;
    const nextAmbiguous =
      Object.values(next).includes('rate') &&
      !Object.values(next).includes('supply_rate') &&
      !Object.values(next).includes('install_rate');
    setAmbiguousRate(nextAmbiguous);
    rebuildReview(sheet.grid, headerRowIndex, next, ambiguousTarget);
  };

  const updateReviewRow = (key, patch) => {
    setReviewRows((prev) => {
      const next = prev.map((r) => (r.key === key ? markRowManualEdit(r, patch) : r));
      const reval = revalidateReviewRows(next);
      setTotalReconciliation(reval.totalReconciliation || []);
      return reval.rows;
    });
  };

  const handleSuggestionDecision = (key, decision) => {
    setReviewRows((prev) => {
      const reval = applySuggestionDecision(prev, key, decision);
      setTotalReconciliation(reval.totalReconciliation || []);
      return reval.rows;
    });
  };

  const handleApproveAllHighConfidence = () => {
    setReviewRows((prev) => {
      const reval = approveHighConfidenceSuggestions(prev);
      setTotalReconciliation(reval.totalReconciliation || []);
      return reval.rows;
    });
  };

  const handleOrganizeRows = () => {
    const res = organizeBoqReviewRows(reviewRows);
    setReviewRows(res.rows || reviewRows);
    setTotalReconciliation(res.totalReconciliation || []);
    setAiStatusTone('info');
    if (res.updatedCount > 0 || res.reordered) {
      setAiStatusMsg(
        `Organized hierarchy and sequentially renumbered ${res.updatedCount} row(s) to close serial gaps.`
      );
    } else {
      setAiStatusMsg('All rows are already organized with sequential numbering (no gaps found).');
    }
  };

  const handleRunAiAssist = async () => {
    setAiBusy(true);
    setAiStatusMsg('');
    setAiStatusTone('info');
    try {
      const res = await requestAiBoqAssist({
        rows: reviewRows,
        sheetName: sheets[sheetIndex]?.name || 'Sheet',
      });
      setReviewRows(res.rows || reviewRows);
      setTotalReconciliation(res.totalReconciliation || []);
      setAiStatusMsg(res.message || '');
      setAiStatusTone(res.available === false ? 'warn' : 'info');
    } finally {
      setAiBusy(false);
    }
  };

  const setAmbiguous = (target) => {
    setAmbiguousTarget(target);
    const sheet = sheets[sheetIndex];
    if (!sheet) return;
    rebuildReview(sheet.grid, headerRowIndex, columnMap, target);
  };

  const parentChoices = useMemo(() => {
    return reviewRows.filter(
      (r) => ['heading', 'item'].includes(r.rowType) && (!r.excluded || r.isInferred)
    );
  }, [reviewRows]);

  const rowByKey = useMemo(() => new Map(reviewRows.map((r) => [r.key, r])), [reviewRows]);

  const filteredRows = useMemo(() => {
    return reviewRows.filter((r) => {
      if (filterTab === 'errors') return !r.excluded && (r.errors?.length || 0) > 0;
      if (filterTab === 'warnings') return !r.excluded && (r.warnings?.length || 0) > 0;
      if (filterTab === 'suggestions') {
        return (
          r.isInferred ||
          r.approvalStatus === APPROVAL_STATUS.PENDING ||
          r.approvalStatus === APPROVAL_STATUS.APPROVED ||
          r.approvalStatus === APPROVAL_STATUS.REJECTED ||
          r.aiSuggested
        );
      }
      if (filterTab === 'totals') return r.rowType === 'total' || r.rowType === 'note';
      return true;
    });
  }, [reviewRows, filterTab]);

  const requestImport = () => {
    if (!mappingReady) {
      setError(
        ambiguousRate && !ambiguousTarget
          ? 'Choose whether the Rate column is Service, Supply, or Installation.'
          : 'Map at least a Description column before importing.'
      );
      return;
    }
    const blockingErrors = reviewRows.filter((r) => !r.excluded && (r.errors?.length || 0) > 0);
    if (blockingErrors.length > 0) {
      setFilterTab('errors');
      setError(
        `${blockingErrors.length} included row(s) have validation errors (e.g. missing description, duplicate serial, or invalid number). Fix or exclude them before importing.`
      );
      return;
    }
    const payload = reviewRowsToMakerRows(reviewRows, { mode: 'replace', quotationType });
    if (!payload.importedCount) {
      setError('No importable rows. Un-exclude items or fix row types.');
      return;
    }
    setError('');
    if (makerHasLineItems(existingRows)) {
      setPendingApply(payload);
      setStep('conflict');
      return;
    }
    finishImport(payload, 'replace');
  };

  const finishImport = (basePayload, mode) => {
    const result =
      mode === 'append'
        ? reviewRowsToMakerRows(reviewRows, { mode: 'append', existingRows, quotationType })
        : basePayload || reviewRowsToMakerRows(reviewRows, { mode: 'replace', quotationType });
    onImport?.({
      rows: result.rows,
      showMake: result.showMake,
      showRemarks: result.showRemarks,
      mode,
      importedCount: result.importedCount,
    });
    handleClose();
  };

  if (!open) return null;

  const sheet = sheets[sheetIndex];
  const hdrLabels = sheet?.grid?.[headerRowIndex] || headerLabels || [];
  const mapCols = Object.keys(columnMap)
    .map(Number)
    .sort((a, b) => a - b);

  return (
    <div className="boq-import-backdrop qm-noprint" role="dialog" aria-modal="true">
      <div className="boq-import-modal boq-import-modal-wide">
        <div className="boq-import-header">
          <h3>Import Client BOQ</h3>
          <button type="button" className="qm-btn" onClick={handleClose}>
            Close
          </button>
        </div>

        <div className="boq-import-body">
          <div className="boq-import-steps">
            {STEPS.filter((s) => s !== 'conflict' || step === 'conflict').map((s) => (
              <span key={s} className={`boq-import-step-pill${step === s ? ' on' : ''}`}>
                {s === 'upload'
                  ? '1. Upload'
                  : s === 'sheet'
                    ? '2. Worksheet'
                    : s === 'review'
                      ? '3. Validation & Review'
                      : '4. Existing items'}
              </span>
            ))}
          </div>

          {error ? <p className="boq-import-error">{error}</p> : null}

          {step === 'upload' ? (
            <div
              className={`boq-import-drop${dragOver ? ' drag' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void onFile(f);
              }}
            >
              {busy ? (
                <Loader2 className="h-8 w-8 animate-spin mx-auto text-slate-400" />
              ) : (
                <>
                  <Upload className="h-8 w-8 mx-auto mb-2 text-slate-400" />
                  <p className="m-0 font-medium text-slate-800">Drop BOQ Excel or CSV here</p>
                  <p className="qm-hint">.xlsx, .xls, or .csv — max 8 MB</p>
                  <label className="qm-btn main" style={{ display: 'inline-block', marginTop: 12 }}>
                    Choose file
                    <input
                      type="file"
                      accept=".xlsx,.xls,.xlsm,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
                      className="sr-only"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void onFile(f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </>
              )}
            </div>
          ) : null}

          {step === 'sheet' ? (
            <div>
              <p className="qm-hint m-0 mb-2">
                File: <strong>{fileName}</strong> — select the worksheet that holds the BOQ lines.
              </p>
              <ul className="boq-import-sheet-list">
                {rankBoqSheets(sheets).map((s) => (
                  <li
                    key={s.index}
                    className={sheetIndex === s.index ? 'sel' : ''}
                    onClick={() => setSheetIndex(s.index)}
                  >
                    <input
                      type="radio"
                      checked={sheetIndex === s.index}
                      onChange={() => setSheetIndex(s.index)}
                    />
                    <span>
                      {s.name}
                      {s.recommended ? ' · recommended' : ''}
                      <span className="qm-hint"> (score {s.score})</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {step === 'review' ? (
            <div>
              <div className="boq-import-summary">
                <span>
                  Sheet: <strong>{sheet?.name}</strong>
                </span>
                <span>
                  Extracted: <strong>{summary.extracted}</strong>
                </span>
                <span className="boq-stat-ok">
                  Valid: <strong>{summary.valid}</strong>
                </span>
                <span className="boq-stat-err">
                  Errors: <strong>{summary.error || 0}</strong>
                </span>
                <span className="boq-stat-warn">
                  Warnings: <strong>{summary.warning}</strong>
                </span>
                <span className="boq-stat-sug">
                  Pending Suggestions: <strong>{summary.pendingSuggestions || 0}</strong>
                </span>
                <span>
                  Excluded: <strong>{summary.excluded}</strong>
                </span>
              </div>

              {(workbookIssues.length > 0 || columnIssues.length > 0) && (
                <div className="boq-import-diagnostics">
                  <strong>Workbook &amp; Column Diagnostics:</strong>
                  <ul>
                    {[...workbookIssues, ...columnIssues].map((iss, idx) => (
                      <li key={`${iss.code}-${idx}`} className={`diag-${iss.severity}`}>
                        {iss.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {totalReconciliation.length > 0 && (
                <div className="boq-import-totals-box">
                  <strong>Section &amp; Grand Total Reconciliation:</strong>
                  <div className="boq-totals-grid">
                    {totalReconciliation.map((rec) => (
                      <div
                        key={rec.key}
                        className={`boq-total-card${rec.hasMismatch ? ' mismatch' : ''}`}
                      >
                        <div className="boq-total-title">
                          Row {rec.sourceRow}: {rec.label} ({rec.sectionTitle})
                        </div>
                        {rec.checks.map((c, idx) => (
                          <div key={idx} className="boq-total-line">
                            {c.column}: Excel <b>{formatNumberOrDash(c.source)}</b> vs Calc{' '}
                            <b>{formatNumberOrDash(c.calculated)}</b>
                            {Math.abs(c.diff) > 0.5 ? (
                              <span className="boq-diff-badge">Diff {formatNumberOrDash(c.diff)}</span>
                            ) : (
                              <span className="boq-match-badge">OK</span>
                            )}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {ambiguousRate ? (
                <div className="boq-import-rate-pick">
                  <span className="font-medium">Ambiguous Rate column maps to:</span>
                  {['service', 'supply', 'installation'].map((t) => (
                    <label key={t} className="qm-check">
                      <input
                        type="radio"
                        name="boq-rate-target"
                        checked={ambiguousTarget === t}
                        onChange={() => setAmbiguous(t)}
                      />
                      {t === 'service' ? 'Service' : t === 'supply' ? 'Supply' : 'Installation'}
                    </label>
                  ))}
                </div>
              ) : null}

              <div className="boq-import-map">
                {mapCols.map((col) => (
                  <label key={col}>
                    Col {col + 1}
                    {hdrLabels[col] ? `: ${String(hdrLabels[col]).slice(0, 28)}` : ''}
                    <select
                      value={columnMap[col] || 'ignore'}
                      onChange={(e) => updateMapField(col, e.target.value)}
                    >
                      {BOQ_FIELD_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>

              <div className="boq-import-toolbar">
                <div className="boq-filter-tabs">
                  {FILTER_TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`boq-filter-pill${filterTab === t.id ? ' on' : ''}`}
                      onClick={() => setFilterTab(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="boq-toolbar-actions">
                  {summary.pendingSuggestions > 0 ? (
                    <button
                      type="button"
                      className="qm-btn"
                      onClick={handleApproveAllHighConfidence}
                    >
                      Approve high-confidence suggestions
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="qm-btn"
                    disabled={aiBusy || reviewRows.length === 0}
                    onClick={handleOrganizeRows}
                    title="Group children under their parents and recount serial numbers per section/group to close any gaps"
                  >
                    <ListOrdered className="h-3.5 w-3.5 inline mr-1" />
                    Organize &amp; Renumber
                  </button>
                  <button
                    type="button"
                    className="qm-btn"
                    disabled={aiBusy || ambiguousCount === 0}
                    onClick={() => void handleRunAiAssist()}
                    title="Optional AI classification for genuinely ambiguous rows only (never changes commercial rates/quantities)"
                  >
                    {aiBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin inline mr-1" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 inline mr-1" />
                    )}
                    AI Assist ({ambiguousCount} ambiguous)
                  </button>
                </div>
              </div>

              {aiStatusMsg ? (
                <p className={`boq-ai-status${aiStatusTone === 'warn' ? ' warn' : ''}`}>
                  {aiStatusMsg}
                </p>
              ) : null}

              <div className="boq-import-tw">
                <table className="boq-import-table">
                  <thead>
                    <tr>
                      <th>Incl</th>
                      <th>Excel Row</th>
                      <th>Orig Sr</th>
                      <th>Sugg / Approved Sr</th>
                      <th>Detected Type</th>
                      <th>Type</th>
                      <th>Parent / Hierarchy</th>
                      <th>Description (Original preserved)</th>
                      <th>Unit</th>
                      <th>Qty</th>
                      <th>Supply Rate</th>
                      <th>Supply Amt</th>
                      <th>Install Rate</th>
                      <th>Service Rate</th>
                      <th>Make</th>
                      <th>Remarks</th>
                      <th>Confidence &amp; Reason</th>
                      <th>Validation</th>
                      <th>Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((r) => {
                      const parentRow = r.parentKey ? rowByKey.get(r.parentKey) : null;
                      const sugParentRow = r.suggestedParentKey
                        ? rowByKey.get(r.suggestedParentKey)
                        : null;
                      const hasSuggestion =
                        r.isInferred ||
                        r.approvalStatus === APPROVAL_STATUS.PENDING ||
                        r.suggestedSr !== r.sourceSr ||
                        r.suggestedRowType !== r.detectedRowType ||
                        r.suggestedParentKey !== r.originalParentKey;
                      const origDesc = r.originalDescription ?? r.original?.description ?? '';
                      const descChanged =
                        origDesc && origDesc.trim() !== String(r.description || '').trim();

                      return (
                        <tr
                          key={r.key}
                          className={
                            r.excluded
                              ? 'excluded'
                              : r.status === 'error'
                                ? 'err-row'
                                : r.status === 'warn'
                                  ? 'warn'
                                  : r.isInferred
                                    ? 'inferred'
                                    : ''
                          }
                        >
                          <td>
                            <input
                              type="checkbox"
                              checked={!r.excluded}
                              onChange={(e) =>
                                updateReviewRow(r.key, {
                                  excluded: !e.target.checked,
                                })
                              }
                            />
                          </td>
                          <td>
                            <div>{r.sheetName}:{r.sourceRow}</div>
                            {r.isInferred ? (
                              <span className="boq-badge-inferred">Inferred</span>
                            ) : null}
                          </td>
                          <td className="boq-mono">{r.originalSr || '—'}</td>
                          <td>
                            <input
                              type="text"
                              value={r.approvedSr ?? r.suggestedSr ?? r.sourceSr ?? ''}
                              onChange={(e) =>
                                updateReviewRow(r.key, {
                                  approvedSr: e.target.value,
                                })
                              }
                              style={{ width: 62 }}
                              aria-label="Approved serial"
                            />
                            {r.suggestedSr && r.suggestedSr !== (r.approvedSr || r.sourceSr) ? (
                              <div className="boq-sub-hint">Sugg: {r.suggestedSr}</div>
                            ) : null}
                          </td>
                          <td>
                            <span className="boq-type-pill">{r.detectedRowType || r.rowType}</span>
                            {r.suggestedRowType && r.suggestedRowType !== r.detectedRowType ? (
                              <div className="boq-sub-hint">Sugg: {r.suggestedRowType}</div>
                            ) : null}
                          </td>
                          <td>
                            <select
                              value={r.rowType}
                              onChange={(e) =>
                                updateReviewRow(r.key, { rowType: e.target.value })
                              }
                            >
                              {ROW_TYPE_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              value={r.parentKey || ''}
                              onChange={(e) =>
                                updateReviewRow(r.key, {
                                  parentKey: e.target.value || null,
                                })
                              }
                              style={{ maxWidth: 150 }}
                              aria-label="Parent row"
                            >
                              <option value="">— Top Level —</option>
                              {parentChoices
                                .filter((p) => p.key !== r.key)
                                .map((p) => (
                                  <option key={p.key} value={p.key}>
                                    {(p.approvedSr || p.suggestedSr || p.sourceSr || 'Row')} ·{' '}
                                    {String(p.description || '').slice(0, 24)}
                                  </option>
                                ))}
                            </select>
                            {sugParentRow && sugParentRow.key !== parentRow?.key ? (
                              <div className="boq-sub-hint">
                                Sugg parent: {sugParentRow.suggestedSr || sugParentRow.sourceSr}{' '}
                                {String(sugParentRow.description || '').slice(0, 18)}
                              </div>
                            ) : null}
                          </td>
                          <td className="desc">
                            <input
                              type="text"
                              value={r.description}
                              onChange={(e) =>
                                updateReviewRow(r.key, { description: e.target.value })
                              }
                              style={{ width: '100%', minWidth: 200 }}
                            />
                            {descChanged ? (
                              <div className="boq-orig-hint">Orig: {origDesc}</div>
                            ) : null}
                          </td>
                          <td>
                            <input
                              type="text"
                              value={r.unit}
                              onChange={(e) => updateReviewRow(r.key, { unit: e.target.value })}
                              style={{ width: 54 }}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              value={r.qty ?? ''}
                              onChange={(e) =>
                                updateReviewRow(r.key, {
                                  qty: e.target.value === '' ? null : Number(e.target.value),
                                })
                              }
                              style={{ width: 64 }}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              value={r.supply_rate || ''}
                              onChange={(e) =>
                                updateReviewRow(r.key, {
                                  supply_rate: Number(e.target.value) || 0,
                                })
                              }
                              style={{ width: 78 }}
                            />
                          </td>
                          <td className="boq-mono">
                            {formatNumberOrDash(r.supply_amount ?? r.original?.supply_amount)}
                          </td>
                          <td>
                            <input
                              type="number"
                              value={r.install_rate || ''}
                              onChange={(e) =>
                                updateReviewRow(r.key, {
                                  install_rate: Number(e.target.value) || 0,
                                })
                              }
                              style={{ width: 78 }}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              value={r.service_rate || ''}
                              onChange={(e) =>
                                updateReviewRow(r.key, {
                                  service_rate: Number(e.target.value) || 0,
                                })
                              }
                              style={{ width: 78 }}
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              value={r.make}
                              onChange={(e) => updateReviewRow(r.key, { make: e.target.value })}
                              style={{ width: 72 }}
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              value={r.remarks}
                              onChange={(e) => updateReviewRow(r.key, { remarks: e.target.value })}
                              style={{ width: 80 }}
                            />
                          </td>
                          <td className="boq-reason-col">
                            <span className={`boq-conf boq-conf-${r.confidence || 'medium'}`}>
                              {String(r.confidence || 'medium').toUpperCase()}
                            </span>
                            {r.reason ? <div className="boq-reason-text">{r.reason}</div> : null}
                          </td>
                          <td className="boq-val-col">
                            <span className={`boq-status-badge st-${r.status}`}>
                              {r.status}
                            </span>
                            {r.errors?.length ? (
                              <div className="err-text">{r.errors.join('; ')}</div>
                            ) : null}
                            {r.warnings?.length ? (
                              <div className="warn-text">{r.warnings.join('; ')}</div>
                            ) : null}
                          </td>
                          <td>
                            {hasSuggestion ? (
                              <div className="boq-decision-btns">
                                <button
                                  type="button"
                                  className="boq-act-btn ok"
                                  title="Approve suggestion"
                                  onClick={() => handleSuggestionDecision(r.key, 'approve')}
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  className="boq-act-btn rej"
                                  title="Reject suggestion"
                                  onClick={() => handleSuggestionDecision(r.key, 'reject')}
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : null}
                            {r.approvalStatus && r.approvalStatus !== APPROVAL_STATUS.NONE ? (
                              <div className={`boq-approval-tag ap-${r.approvalStatus}`}>
                                {r.approvalStatus}
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {step === 'conflict' ? (
            <div className="boq-import-conflict">
              <p className="m-0 font-medium">This quotation already has line items.</p>
              <p className="qm-hint m-0 mt-1">
                Append keeps your current rows and adds the BOQ below them. Replace removes current
                line items and uses only the imported BOQ. Client details and terms are never
                overwritten.
              </p>
            </div>
          ) : null}
        </div>

        <div className="boq-import-footer">
          {step === 'sheet' ? (
            <>
              <button type="button" className="qm-btn" onClick={() => setStep('upload')}>
                Back
              </button>
              <button
                type="button"
                className="qm-btn main"
                disabled={busy}
                onClick={() => applySheetDetection(sheetIndex)}
              >
                Continue
              </button>
            </>
          ) : null}
          {step === 'review' ? (
            <>
              <button
                type="button"
                className="qm-btn"
                onClick={() => (sheets.length > 1 ? setStep('sheet') : setStep('upload'))}
              >
                Back
              </button>
              <button
                type="button"
                className="qm-btn main"
                disabled={!mappingReady || busy}
                onClick={requestImport}
              >
                Import to Quotation
              </button>
            </>
          ) : null}
          {step === 'conflict' ? (
            <>
              <button
                type="button"
                className="qm-btn"
                onClick={() => {
                  setPendingApply(null);
                  setStep('review');
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="qm-btn"
                onClick={() => finishImport(pendingApply, 'append')}
              >
                Append
              </button>
              <button
                type="button"
                className="qm-btn main"
                onClick={() => finishImport(pendingApply, 'replace')}
              >
                Replace items
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
