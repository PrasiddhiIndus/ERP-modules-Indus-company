import React, { useMemo } from "react";
import { analyzeConflictMerge } from "../persistence/financeConcurrency.js";
import { describeConflictField } from "../persistence/conflictLabels.js";

/**
 * Shows what changed when someone else saved the same month first: the user's values, the saved
 * values and the values when the month was opened — in business terms (head names, money).
 * Never auto-overwrites the saved version.
 */
export function ConflictResolutionPanel({
  original = {},
  server = {},
  pending = {},
  message = "",
  onReloadServer,
  onKeepEditing,
  onApplyMine,
  originalUnknown = false,
  labelFor = (k) => k,
  busy = false,
}) {
  const analysis = useMemo(
    () => analyzeConflictMerge({ original, server, pending }),
    [original, server, pending],
  );

  const show = (key, v) => describeConflictField(key, v, labelFor).value;
  const name = (key) => describeConflictField(key, null, labelFor).label;

  return (
    <div
      role="alertdialog"
      data-testid="conflict-resolution-panel"
      style={{
        margin: "10px 0 0",
        padding: "12px 14px",
        borderRadius: 8,
        border: "1px solid var(--critical-border, #f1b4b4)",
        background: "var(--critical-soft, #fff1f1)",
        color: "var(--ink, #1f2937)",
        fontSize: 13,
        lineHeight: 1.45,
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 6 }}>Someone else saved this month first</div>
      <div style={{ marginBottom: 8 }}>
        {message || "Your changes are kept on this screen. Nothing has been overwritten."}
      </div>
      <div style={{ marginBottom: 8, opacity: 0.9 }}>
        Changed only by you: <strong>{analysis.safe.length}</strong>
        {" · "}
        Changed by both of you: <strong>{analysis.manual.length}</strong>
      </div>
      {analysis.manual.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Changed by both of you — check these</div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
            {analysis.manual.slice(0, 10).map((row) => (
              <li key={row.key} style={{ marginBottom: 4 }}>
                {name(row.key)}: yours {show(row.key, row.pending)} · saved by the other person {show(row.key, row.server)} · when you opened it {show(row.key, row.original)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {analysis.safe.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Changed only by you (will be kept)</div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
            {analysis.safe.slice(0, 8).map((row) => (
              <li key={row.key} style={{ marginBottom: 4 }}>
                {name(row.key)}: {show(row.key, row.pending)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {originalUnknown && (
        <div style={{ marginBottom: 8 }} data-testid="conflict-original-unknown">
          The figures this draft started from are no longer available, so your changes cannot be told
          apart from older values. Load the latest figures and re-enter only what you changed.
        </div>
      )}
      {onApplyMine && (
        <div style={{ marginBottom: 8, opacity: 0.9 }}>
          <strong>Apply my changes on latest</strong> keeps the other user&apos;s figures and re-applies
          only the fields you changed{analysis.manual.length > 0 ? " — for the fields listed above, your value wins" : ""}.
        </div>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {onApplyMine && (
          <button
            type="button"
            className="primary"
            data-testid="conflict-apply-mine"
            disabled={busy}
            onClick={() => onApplyMine?.()}
          >
            Apply my changes on latest
          </button>
        )}
        <button
          type="button"
          className={onApplyMine ? "ghost-d" : "primary"}
          disabled={busy}
          onClick={() => onKeepEditing?.()}
        >
          Keep my draft
        </button>
        <button type="button" className="ghost-d" disabled={busy} onClick={() => onReloadServer?.()}>
          Load latest from database
        </button>
      </div>
    </div>
  );
}

/**
 * Site Setup variant: the setup save was rejected because the database changed.
 * Same pattern as the figure conflict panel — never overwrites silently.
 *   Keep my draft          → close the panel, edits stay on screen, user may Save again.
 *   Load latest from database → discard the on-screen draft and reload the baseline.
 */
export function SetupConflictPanel({
  message = "",
  onReloadBaseline,
  onKeepDraft,
  busy = false,
}) {
  return (
    <div
      role="alertdialog"
      data-testid="setup-conflict-panel"
      style={{
        margin: "10px 0 12px",
        padding: "12px 14px",
        borderRadius: 8,
        border: "1px solid var(--critical-border, #f1b4b4)",
        background: "var(--critical-soft, #fff1f1)",
        color: "var(--ink, #1f2937)",
        fontSize: 13,
        lineHeight: 1.45,
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 6 }}>Site Setup changed in the database</div>
      <div style={{ marginBottom: 10 }}>
        {message
          || "Someone else saved Site Setup while you were editing. Your edits are still on screen and nothing was overwritten."}
      </div>
      <div style={{ marginBottom: 10, opacity: 0.9 }}>
        <strong>Keep my changes</strong> keeps your edits on screen on top of the latest saved setup;
        your next Save writes only what you changed (where you both changed the same item, yours wins).
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="primary"
          data-testid="setup-keep-mine"
          disabled={busy}
          onClick={() => onKeepDraft?.()}
        >
          Keep my changes
        </button>
        <button type="button" className="ghost-d" disabled={busy} onClick={() => onReloadBaseline?.()}>
          Load latest from database
        </button>
      </div>
    </div>
  );
}
