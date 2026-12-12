/**
 * PERFORMANCE APPRAISAL FORM [PROBATION REVIEW] — ported from Indus One
 * `components/probation/ProbationAppraisalDocument.tsx`. Same layout, fields, rubric,
 * scoring, recommendations, remarks, signatures and actions; keep the two in step.
 *
 * Only difference: Indus One links "My signature" / "Change signature" to its Profile page.
 * The ERP has no such page, so those links open the same signature panel on this page
 * (`onOpenSignature`), which saves to the same shared signature store.
 */
import React, { forwardRef } from "react";
import { Check, Loader2, SquarePen, X } from "lucide-react";
import {
  PROBATION_RECOMMENDATIONS,
  PROBATION_WORKFLOW_STEPS,
  activeProbationCompetencies,
  scoredCompetencyCount,
} from "./probationReviewForm";
import SignatureSection from "./SignatureSection";
import { t } from "./probationStrings";
import "./probationReview.css";

function isoDateValue(iso) {
  if (!iso) return "";
  const d = String(iso).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : "";
}

const STEP_LABEL = {
  awaiting_l1: "Awaiting L1",
  in_progress_l1: "L1 filling",
  awaiting_l2: "L2 approval",
  awaiting_hr: "HR sign",
  awaiting_md: "Finalized", // legacy status — MD step removed
  finalized: "Finalized",
};

const ROLE_LABEL = {
  l1: "Reporting Manager (L1)",
  l2: "L2 Approver",
  hr: "HR Manager",
};

function formatDate(iso) {
  if (!iso) return "—";
  const d = iso.length === 10 ? iso : iso.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split("-").map(Number);
    return new Date(y, m - 1, day).toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function formatDateTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const ProbationAppraisalDocument = forwardRef(function ProbationAppraisalDocument(
  {
    review,
    scores,
    recommendation,
    l1Remarks,
    l2Remarks,
    hrRemarks = "",
    returnComments,
    canEditL1,
    canEditHeader = false,
    canStartEdit = false,
    isEditing = false,
    onStartEdit,
    onSaveEdit,
    onCancelEdit,
    canEditL2Remarks,
    canEditHrRemarks = false,
    showReturnComments,
    activeSigRole,
    signatureUrls,
    signatureLoadState = {},
    mySignaturePreviewUrl,
    mySignatureIsForRole,
    hasMySignature,
    signFormLabel,
    onSignForm,
    onOpenSignature,
    busy,
    actionMessage,
    actions,
    onHeaderChange,
    onScoreChange,
    onRecommendationChange,
    onL1RemarksChange,
    onL2RemarksChange,
    onHrRemarksChange,
    onReturnCommentsChange,
  },
  ref
) {
  const comps = activeProbationCompetencies(review.is_work_level_2);
  const summary = scoredCompetencyCount(scores, review.is_work_level_2);
  const stage = review.status === "awaiting_md" ? "finalized" : review.status;
  const stepIdx = PROBATION_WORKFLOW_STEPS.indexOf(stage === "correction_required" ? "in_progress_l1" : stage);

  const statusChip =
    stage === "finalized"
      ? { cls: "pr-chip-fin", label: "Finalized" }
      : stage === "correction_required"
        ? { cls: "pr-chip-corr", label: "Correction required" }
        : stage === "cancelled"
          ? { cls: "pr-chip-corr", label: "Cancelled" }
          : {
              cls: "pr-chip-l1",
              label: `Current: ${STEP_LABEL[stage] || stage}${
                review.is_overdue || review.display_status === "overdue" ? " · Overdue" : ""
              }`,
            };

  const sigMeta = [
    { role: "l1", name: review.l1_name, code: review.l1_signer_code || review.l1_code, at: review.l1_submitted_at },
    { role: "l2", name: review.l2_name, code: review.l2_signer_code || review.l2_code, at: review.l2_signed_at },
    { role: "hr", name: review.hr_name, code: review.hr_signer_code || review.hr_code, at: review.hr_signed_at },
  ];

  const signatureLink = (label, className) => (
    <button type="button" className={className} onClick={() => onOpenSignature?.()}>
      {label}
    </button>
  );

  return (
    <div className="pr-sheet erp-paper" ref={ref}>
      <header className="pr-doc-head" data-pdf-block>
        <div className="pr-doc-title-row">
          <h1>PERFORMANCE APPRAISAL FORM [PROBATION REVIEW]</h1>
          <div className="pr-doc-actions pr-no-print">
            {canStartEdit && !isEditing ? (
              <button
                type="button"
                className="pr-btn pr-edit-btn"
                disabled={busy}
                onClick={() => onStartEdit?.()}
                title={t("probation.editHint")}
              >
                <SquarePen className="pr-action-icon" strokeWidth={2.25} aria-hidden />
                {t("probation.editForm")}
              </button>
            ) : null}
            {canStartEdit && isEditing ? (
              <>
                <button
                  type="button"
                  className="pr-btn pr-cancel-btn"
                  disabled={busy}
                  onClick={() => onCancelEdit?.()}
                >
                  <X className="pr-action-icon" strokeWidth={2.25} aria-hidden />
                  {t("probation.cancelEdit")}
                </button>
                <button
                  type="button"
                  className="pr-btn pr-btn-pri pr-save-btn"
                  disabled={busy}
                  onClick={() => onSaveEdit?.()}
                >
                  {busy ? (
                    <Loader2 className="pr-action-icon animate-spin" strokeWidth={2.25} aria-hidden />
                  ) : (
                    <Check className="pr-action-icon" strokeWidth={2.25} aria-hidden />
                  )}
                  {busy ? t("probation.saving") : t("probation.saveChanges")}
                </button>
              </>
            ) : null}
            <span className={`pr-chip ${statusChip.cls}`}>{statusChip.label}</span>
          </div>
        </div>
        {isEditing ? <p className="pr-edit-banner pr-no-print">{t("probation.editingBanner")}</p> : null}
        <div className="pr-stripe" />
        <div className="pr-fields">
          <div className="pr-fld">
            <label>Name</label>
            <input
              readOnly={!canEditHeader}
              value={review.employee_name || ""}
              placeholder="Employee full name"
              onChange={(e) => onHeaderChange?.("employee_name", e.target.value)}
            />
          </div>
          <div className="pr-fld">
            <label>Employee No</label>
            <input
              readOnly={!canEditHeader}
              value={review.employee_code || ""}
              placeholder="e.g. IFS-0000"
              onChange={(e) => onHeaderChange?.("employee_code", e.target.value)}
            />
          </div>
          <div className="pr-fld">
            <label>Designation</label>
            <input
              readOnly={!canEditHeader}
              value={review.designation || ""}
              placeholder="Designation"
              onChange={(e) => onHeaderChange?.("designation", e.target.value)}
            />
          </div>
          <div className="pr-fld">
            <label>Department</label>
            <input
              readOnly={!canEditHeader}
              value={review.department || ""}
              placeholder="Department"
              onChange={(e) => onHeaderChange?.("department", e.target.value)}
            />
          </div>
          <div className="pr-fld">
            <label>Date of Joining</label>
            {canEditHeader ? (
              <input
                type="date"
                value={isoDateValue(review.date_of_joining)}
                onChange={(e) => onHeaderChange?.("date_of_joining", e.target.value)}
              />
            ) : (
              <input readOnly value={formatDate(review.date_of_joining)} />
            )}
          </div>
          <div className="pr-fld">
            <label>Probation Completion Date</label>
            {canEditHeader ? (
              <input
                type="date"
                value={isoDateValue(review.probation_completion_date)}
                onChange={(e) => onHeaderChange?.("probation_completion_date", e.target.value)}
              />
            ) : (
              <input readOnly value={formatDate(review.probation_completion_date)} />
            )}
          </div>
          <div className="pr-fld">
            <label>Work Level</label>
            <input
              readOnly
              value={review.is_work_level_2 ? "Work Level 2 (includes Supervisory)" : "Work Level 1"}
            />
          </div>
          <div className="pr-fld">
            <label>Review Deadline</label>
            {canEditHeader ? (
              <input
                type="date"
                value={isoDateValue(review.deadline_date)}
                onChange={(e) => onHeaderChange?.("deadline_date", e.target.value)}
                className={
                  review.is_overdue || review.display_status === "overdue" ? "text-[var(--pr-bad,#b3261e)]" : undefined
                }
              />
            ) : (
              <input
                readOnly
                value={formatDate(review.deadline_date)}
                className={
                  review.is_overdue || review.display_status === "overdue" ? "text-[var(--pr-bad,#b3261e)]" : undefined
                }
              />
            )}
          </div>
        </div>
        {review.correction_comments ? (
          <div className="pr-banner">
            <strong>{t("probation.correctionBanner")}</strong>
            <p className="m-0 whitespace-pre-wrap">{review.correction_comments}</p>
          </div>
        ) : null}
      </header>

      <section className="pr-section" data-pdf-block>
        <div className="pr-stage">
          {PROBATION_WORKFLOW_STEPS.map((s, i) => {
            let cls = "pr-step";
            if (stage === "correction_required") {
              if (s === "in_progress_l1") cls += " pr-step-corr";
            } else if (stepIdx >= 0) {
              if (i < stepIdx) cls += " pr-step-done";
              else if (i === stepIdx) cls += " pr-step-cur";
            }
            return (
              <React.Fragment key={s}>
                <span className={cls}>{STEP_LABEL[s]}</span>
                {i < PROBATION_WORKFLOW_STEPS.length - 1 ? <span className="pr-arrow">›</span> : null}
              </React.Fragment>
            );
          })}
          {stage === "correction_required" ? (
            <span className="pr-step pr-step-corr">Correction required: returned to L1</span>
          ) : null}
        </div>
      </section>

      <section className="pr-section">
        <div className="pr-summary" data-pdf-block>
          <span>
            Competencies scored:{" "}
            <b>
              {summary.scored} / {summary.total}
            </b>
          </span>
          <span>
            Average score: <b>{summary.average != null ? summary.average.toFixed(2) : "–"}</b>
          </span>
          <span style={{ color: "var(--pr-mut)" }}>
            Score 1 = significantly below expectations · Score 5 = exceptional
          </span>
        </div>

        {comps.map((cp) => (
          <div key={cp.key} className="pr-comp-block" data-pdf-block>
            <div className="pr-comp-head" data-pdf-keep>
              <h2 className="pr-comp">
                COMPETENCY {cp.n}: {cp.title.toUpperCase()}
              </h2>
              <div className="pr-comp-sub">({cp.subtitle})</div>
            </div>
            <table className="pr-rub">
              <tbody>
                {cp.levels.map((level, i) => {
                  const n = i + 1;
                  const sel = scores[cp.key] === n;
                  return (
                    <tr key={n} className={sel ? "pr-sel" : undefined} data-pdf-row>
                      <td className="pr-sc">
                        <label className={canEditL1 ? undefined : "pr-ro"}>
                          <input
                            type="radio"
                            name={cp.key}
                            value={n}
                            checked={sel}
                            disabled={!canEditL1 || busy}
                            onChange={() => onScoreChange(cp.key, n)}
                          />
                          <span>
                            <span className="pr-n">Score {n}</span>
                          </span>
                        </label>
                      </td>
                      <td>
                        <ul>
                          {level.bullets.map((b) => (
                            <li key={b} className={level.placeholder ? "pr-ph" : undefined}>
                              {b}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}
      </section>

      <section className="pr-section" data-pdf-block>
        <div className="pr-comp-head" data-pdf-keep>
          <h2 className="pr-comp">RECOMMENDATION</h2>
          <div className="pr-recs" data-pdf-row>
            {PROBATION_RECOMMENDATIONS.map((opt) => {
              const checked = recommendation === opt.value;
              return (
                <label
                  key={opt.value}
                  className={[checked ? "pr-checked" : "", canEditL1 ? "" : "pr-ro"].filter(Boolean).join(" ")}
                >
                  <input
                    type="radio"
                    name="recommendation"
                    value={opt.value}
                    checked={checked}
                    disabled={!canEditL1 || busy}
                    onChange={() => onRecommendationChange(opt.value)}
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="pr-rem">
          <div data-pdf-row>
            <label>L1 Remarks</label>
            <span className="pr-filled-by">
              {t("probation.remarksFilledBy", {
                name: [review.l1_name, review.l1_code].filter(Boolean).join(" · ") || "—",
              })}
            </span>
            <textarea
              value={l1Remarks}
              disabled={!canEditL1 || busy}
              onChange={(e) => onL1RemarksChange(e.target.value)}
              placeholder="Remarks by reporting manager"
            />
          </div>
          <div data-pdf-row>
            <label>L2 Remarks</label>
            <span className="pr-filled-by">
              {t("probation.remarksFilledBy", {
                name: [review.l2_name, review.l2_code].filter(Boolean).join(" · ") || "—",
              })}
            </span>
            <textarea
              value={l2Remarks}
              disabled={!canEditL2Remarks || busy}
              onChange={(e) => onL2RemarksChange(e.target.value)}
              placeholder={canEditL2Remarks ? "Remarks at approval" : t("probation.l2RemarksPending")}
            />
          </div>
          <div data-pdf-row>
            <label>{t("probation.hrRemarks")}</label>
            <span className="pr-filled-by">
              {t("probation.remarksFilledBy", {
                name: [review.hr_name, review.hr_code].filter(Boolean).join(" · ") || "—",
              })}
            </span>
            <textarea
              value={hrRemarks}
              disabled={!canEditHrRemarks || busy}
              onChange={(e) => onHrRemarksChange?.(e.target.value)}
              placeholder={canEditHrRemarks ? "Remarks by HR" : t("probation.hrRemarksPending")}
            />
          </div>
        </div>

        {showReturnComments ? (
          <div className="mt-3.5">
            <label className="pr-ret-label">Return comments (required when returning)</label>
            <textarea
              style={{ minHeight: 60, marginTop: 4 }}
              value={returnComments}
              disabled={busy}
              onChange={(e) => onReturnCommentsChange(e.target.value)}
              placeholder="What needs to be corrected"
            />
          </div>
        ) : null}
      </section>

      <section className="pr-section" data-pdf-block>
        <div className="pr-comp-head" data-pdf-keep>
          <h2 className="pr-comp">APPROVAL &amp; SIGNATURES</h2>
        </div>
        <p className="pr-comp-sub pr-no-print" style={{ marginTop: 8 }}>
          {t("probation.signHint")} {signatureLink(t("probation.mySignature"), "io-link font-medium")}
        </p>
        <div className="pr-sigs">
          {sigMeta.map(({ role, name, code, at }) => {
            const active = activeSigRole === role;
            const signed = Boolean(at);
            const loadState = signatureLoadState[role] || (signed ? "loading" : "idle");
            // Prefer the persisted image for this stage's signer. Own preview is only a
            // stand-in for the caller's role (active unsigned slot or just-signed own stage).
            const imgUrl =
              signatureUrls[role] ||
              ((active || mySignatureIsForRole === role) && mySignaturePreviewUrl
                ? mySignaturePreviewUrl
                : null) ||
              null;
            return (
              <div
                key={role}
                className={`pr-sig ${active ? "pr-sig-active" : ""}`}
                data-pdf-row
                data-sig-role={role}
                data-sig-name={[name, code].filter(Boolean).join(" · ")}
                data-sig-label={ROLE_LABEL[role]}
                data-sig-signer={name || ""}
                data-sig-code={code || ""}
                data-sig-signed-at={signed ? formatDateTime(at) : ""}
                data-sig-status={
                  signed ? `Signed ${formatDateTime(at)}` : active ? "Awaiting your signature" : "Pending"
                }
                {...(imgUrl && String(imgUrl).startsWith("data:")
                  ? { "data-sig-image": imgUrl }
                  : {})}
              >
                <div className="pr-hd">
                  <b>
                    {ROLE_LABEL[role]}
                    {name || code ? (
                      <span className="pr-filled-by" style={{ marginTop: 2 }}>
                        {[name, code].filter(Boolean).join(" · ")}
                      </span>
                    ) : null}
                  </b>
                  {signed ? (
                    <span className="pr-st pr-st-ok">Signed {formatDateTime(at)}</span>
                  ) : active ? (
                    <span className="pr-st pr-st-active">Your signature</span>
                  ) : (
                    <span className="pr-st pr-st-p">Pending</span>
                  )}
                </div>
                {active && !signed ? (
                  hasMySignature && mySignaturePreviewUrl ? (
                    <div className="pr-box pr-box-sign pr-no-print">
                      <img
                        className="pr-sigimg"
                        src={mySignaturePreviewUrl}
                        alt={t("probation.mySignature")}
                      />
                      <div className="pr-sign-tools">
                        <button
                          type="button"
                          className="pr-btn pr-btn-pri"
                          disabled={busy || !onSignForm}
                          onClick={() => onSignForm?.()}
                        >
                          {signFormLabel || t("probation.signForm")}
                        </button>
                        {signatureLink(t("probation.changeSignature"), "io-link text-xs font-medium")}
                      </div>
                    </div>
                  ) : (
                    <div className="pr-box pr-box-missing pr-no-print">
                      <p className="m-0 text-sm text-[var(--pr-bad,#b3261e)]">{t("probation.signatureRequired")}</p>
                      <SignatureSection enabled />
                      <button
                        type="button"
                        className="pr-btn pr-btn-pri"
                        disabled
                        title={t("probation.signatureRequired")}
                      >
                        {signFormLabel || t("probation.signForm")}
                      </button>
                    </div>
                  )
                ) : (
                  <div className="pr-box">
                    {imgUrl ? (
                      <img
                        className="pr-sigimg"
                        src={imgUrl}
                        alt={`${ROLE_LABEL[role]} signature`}
                      />
                    ) : signed && loadState === "loading" ? (
                      <span className="pr-st pr-st-p inline-flex items-center gap-1.5">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                        {t("probation.signatureLoading")}
                      </span>
                    ) : signed ? (
                      <span className="pr-st pr-st-p">{t("probation.signatureUnavailable")}</span>
                    ) : (
                      <span>Signature will appear here</span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <div className="pr-acts pr-no-print">
        <div className={`pr-msg ${actionMessage ? (actionMessage.ok ? "pr-msg-ok" : "pr-msg-err") : ""}`}>
          {actionMessage?.text || ""}
        </div>
        <div className="pr-acts-r">{actions}</div>
      </div>

      <div className="pr-foot">
        Approval chain: L1 → L2 → HR (code 10935). Returns send the review back to L1 with a new document version.
        Document version {review.document_version}
        {review.finalized_at ? ` · Finalized ${formatDateTime(review.finalized_at)}` : ""}.
      </div>
    </div>
  );
});

export default ProbationAppraisalDocument;
