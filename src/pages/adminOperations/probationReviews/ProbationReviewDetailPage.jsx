/**
 * Corporate HR/Admin → Probation Reviews → review form. Ported from Indus One
 * `pages/ProbationReviewDetailPage.tsx`: same RPCs, same permission rules for who may
 * edit (L1) or act (L2 / HR), same confirmations, signature handling and PDF export.
 * The ERP has no react-query, so loads/mutations use local state; behaviour is unchanged.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Download, History, Loader2 } from "lucide-react";
import { useAuth } from "../../../contexts/AuthContext";
import { toast } from "../../../lib/toast";
import { scoresComplete } from "./probationReviewForm";
import {
  actOnProbationReview,
  empCodesMatch,
  fetchProbationReview,
  fetchProbationStageSignatureDataUrl,
  saveProbationReviewDraft,
  saveProbationReviewEdit,
  submitProbationReviewL1,
} from "./probationReviewApi";
import {
  appendProbationEditHistory,
  applyProbationFieldOverrides,
  clearProbationFieldOverrides,
  diffProbationFormFields,
  loadProbationEditHistory,
  loadProbationFieldOverrides,
  saveProbationFieldOverrides,
  snapshotFromReviewAndForm,
} from "./probationEditHistory";
import {
  fetchMySignatureBlobUrlFresh,
  fetchMySignatureMeta as fetchOwnSignatureMeta,
  fetchMySignaturePreviewUrl,
  revokeSignaturePreview,
} from "./probationSignatureApi";
import ProbationAppraisalDocument from "./ProbationAppraisalDocument";
import ProbationApprovalTimeline from "./ProbationApprovalTimeline";
import ProbationAuditHistoryModal from "./ProbationAuditHistoryModal";
import SignatureSection from "./SignatureSection";
import { downloadBlob, exportNodeToPdfBlob } from "./exportProbationPdf";
import { PROBATION_REVIEWS_PATH, useProbationReviewsAccess } from "./probationAccess";
import { t } from "./probationStrings";
import "./probationReview.css";
import "./probationIoTheme.css";
import { confirmDialog } from "../../../lib/dialog";

export default function ProbationReviewDetailPage() {
  const { id = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { userProfile } = useAuth();
  const access = useProbationReviewsAccess();
  const myCode = String(userProfile?.employee_code || "").trim() || access.employeeCode || "";
  const myName = String(userProfile?.full_name || userProfile?.name || "").trim() || myCode;
  const pdfRef = useRef(null);
  const signaturePanelRef = useRef(null);
  const editHistoryRef = useRef(null);

  const [review, setReview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState(null); // 'draft' | 'submit' | 'act' | 'edit'
  const [showSignaturePanel, setShowSignaturePanel] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editHistory, setEditHistory] = useState([]);
  const [baselineSnapshot, setBaselineSnapshot] = useState(null);

  const loadReview = useCallback(
    async ({ silent = false } = {}) => {
      if (!id) return;
      if (!silent) setLoading(true);
      try {
        const next = await fetchProbationReview(id);
        const overrides = loadProbationFieldOverrides(id);
        setReview(applyProbationFieldOverrides(next, overrides));
        setLoadError(false);
      } catch (err) {
        console.error("[probation-reviews] detail", err);
        if (!silent) setLoadError(true);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [id]
  );

  useEffect(() => {
    void loadReview();
  }, [loadReview]);

  const l1EditableStatus = ["awaiting_l1", "in_progress_l1", "correction_required"].includes(
    review?.status
  );
  const canEditL1 =
    !!review &&
    !!myCode &&
    empCodesMatch(review.l1_code, myCode) &&
    l1EditableStatus;

  /** Anyone on this review (L1 / L2 / HR), probation HR, or View All may correct form fields. */
  const canStartEdit = useMemo(() => {
    if (!review || review.status === "cancelled") return false;
    if (access.isProbationHr || access.hasViewAll) return true;
    if (!myCode) return false;
    return (
      empCodesMatch(review.l1_code, myCode) ||
      empCodesMatch(review.l2_code, myCode) ||
      empCodesMatch(review.hr_code, myCode)
    );
  }, [review, myCode, access.isProbationHr, access.hasViewAll]);

  const stageAction = useMemo(() => {
    if (!review) return null;
    if (review.status === "awaiting_l2" && myCode && empCodesMatch(review.l2_code, myCode)) return "l2";
    if (
      review.status === "awaiting_hr" &&
      (access.hasViewAll || (myCode && empCodesMatch(review.hr_code, myCode)))
    ) {
      return "hr";
    }
    return null;
  }, [review, myCode, access.hasViewAll]);

  const activeSigRole = useMemo(() => {
    if (!review) return null;
    if (canEditL1 && myCode) return "l1";
    // HR stage (including View All) needs a caller code to attach a signature.
    if (stageAction && myCode) return stageAction;
    return null;
  }, [review, myCode, canEditL1, stageAction]);

  const [scores, setScores] = useState({});
  const [recommendation, setRecommendation] = useState(null);
  const [l1Remarks, setL1Remarks] = useState("");
  const [l2Remarks, setL2Remarks] = useState("");
  const [hrRemarks, setHrRemarks] = useState("");
  const [comments, setComments] = useState("");
  const [actionMessage, setActionMessage] = useState(null);
  const [sigUrls, setSigUrls] = useState({});
  const [sigLoadState, setSigLoadState] = useState({});
  const [hasMySignature, setHasMySignature] = useState(false);
  const [mySignaturePreviewUrl, setMySignaturePreviewUrl] = useState(null);
  const [showAuditModal, setShowAuditModal] = useState(false);

  useEffect(() => {
    if (!review) return;
    setScores(review.draft_scores || review.scores || {});
    setRecommendation(review.draft_recommendation || review.recommendation || null);
    setL1Remarks(review.l1_remarks || "");
    setL2Remarks(review.l2_remarks || "");
    setHrRemarks(review.hr_remarks || "");
    setActionMessage(null);
    setEditHistory(loadProbationEditHistory(id));
    if (!isEditing) setBaselineSnapshot(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review?.id, review?.updated_at, id]);

  // Open in edit mode when linked with ?edit=1 (list pencil).
  useEffect(() => {
    if (!review || !canStartEdit) return;
    if (searchParams.get("edit") !== "1") return;
    const snap = snapshotFromReviewAndForm(review, {
      scores: review.draft_scores || review.scores || {},
      recommendation: review.draft_recommendation || review.recommendation || null,
      l1Remarks: review.l1_remarks || "",
      l2Remarks: review.l2_remarks || "",
      hrRemarks: review.hr_remarks || "",
    });
    setBaselineSnapshot(snap);
    setIsEditing(true);
    setActionMessage({ text: t("probation.editHint"), ok: true });
    const next = new URLSearchParams(searchParams);
    next.delete("edit");
    setSearchParams(next, { replace: true });
  }, [review, canStartEdit, searchParams, setSearchParams]);

  useEffect(() => {
    // Revoke only on leave — keep blob URL alive after sign so preview stays visible.
    return () => {
      revokeSignaturePreview();
    };
  }, []);

  const iAmSignedL1 = Boolean(
    myCode &&
      review?.l1_submitted_at &&
      (empCodesMatch(review.l1_code, myCode) || empCodesMatch(review.l1_signer_code, myCode))
  );
  const iAmSignedL2 = Boolean(
    myCode &&
      review?.l2_signed_at &&
      (empCodesMatch(review.l2_code, myCode) || empCodesMatch(review.l2_signer_code, myCode))
  );
  const iAmSignedHr = Boolean(
    myCode &&
      review?.hr_signed_at &&
      (empCodesMatch(review.hr_code, myCode) || empCodesMatch(review.hr_signer_code, myCode))
  );
  const needOwnSignatureImage = Boolean(activeSigRole || iAmSignedL1 || iAmSignedL2 || iAmSignedHr);

  const signedRolePairs = useMemo(() => {
    if (!review) return [];
    return [
      ["l1", [review.l1_signer_code, review.l1_code], Boolean(review.l1_submitted_at)],
      ["l2", [review.l2_signer_code, review.l2_code], Boolean(review.l2_signed_at)],
      ["hr", [review.hr_signer_code, review.hr_code], Boolean(review.hr_signed_at)],
    ];
  }, [
    review?.id,
    review?.l1_signer_code,
    review?.l1_code,
    review?.l1_submitted_at,
    review?.l2_signer_code,
    review?.l2_code,
    review?.l2_signed_at,
    review?.hr_signer_code,
    review?.hr_code,
    review?.hr_signed_at,
  ]);

  useEffect(() => {
    let cancelled = false;
    let pollTimer;
    let found = false;

    async function loadMine() {
      if (!needOwnSignatureImage) {
        setHasMySignature(false);
        return;
      }
      try {
        const meta = await fetchOwnSignatureMeta();
        if (cancelled) return;
        setHasMySignature(meta.has_signature);
        if (meta.has_signature) {
          found = true;
          const url = await fetchMySignaturePreviewUrl();
          if (!cancelled) setMySignaturePreviewUrl(url);
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = undefined;
          }
        } else {
          setMySignaturePreviewUrl(null);
        }
      } catch {
        if (!cancelled) {
          setHasMySignature(false);
          setMySignaturePreviewUrl(null);
        }
      }
    }

    void loadMine();
    // After upload via SignatureSection, pick up the new signature without a full page reload.
    if (activeSigRole) {
      pollTimer = setInterval(() => {
        if (!found) void loadMine();
      }, 2500);
    }

    return () => {
      cancelled = true;
      if (pollTimer) clearInterval(pollTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSigRole, needOwnSignatureImage, review?.id, review?.updated_at]);

  /**
   * Load the persisted signature of whoever signed `role` on this review. The server
   * resolves that stage's signer emp code from the review itself — the logged-in user's
   * signature is never substituted for another stage.
   * Returns null only when the signer has no saved signature; throws when it exists but
   * could not be loaded. The caller's own Indus One signature is used only for their own
   * stage, and only if the per-stage fetch failed.
   */
  async function resolveSignerDataUrl(reviewId, role, codes) {
    try {
      return await fetchProbationStageSignatureDataUrl(reviewId, role, codes);
    } catch (err) {
      const isOwnStage = codes.some((raw) => {
        const code = raw != null ? String(raw).trim() : "";
        return code && myCode && empCodesMatch(code, myCode);
      });
      if (!isOwnStage) throw err;
      console.warn("[probation-reviews] stage signature fetch failed; using own signature", role, err?.message || err);
      const blobUrl = await fetchMySignatureBlobUrlFresh();
      if (!blobUrl) return null;
      try {
        const res = await fetch(blobUrl);
        const blob = await res.blob();
        if (!blob || !blob.size) return null;
        return await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }
  }

  useEffect(() => {
    let cancelled = false;

    async function loadSigs() {
      if (!review?.id) {
        setSigUrls({});
        setSigLoadState({});
        return;
      }
      const loading = {};
      for (const [key, , signed] of signedRolePairs) {
        if (signed) loading[key] = "loading";
      }
      setSigLoadState((prev) => ({ ...prev, ...loading }));

      const next = {};
      const states = {};
      await Promise.all(
        signedRolePairs.map(async ([key, codes, signed]) => {
          if (!signed) {
            states[key] = "idle";
            return;
          }
          try {
            const dataUrl = await resolveSignerDataUrl(review.id, key, codes);
            if (cancelled) return;
            if (dataUrl) {
              next[key] = dataUrl;
              states[key] = "ready";
            } else {
              states[key] = "missing";
            }
          } catch (err) {
            console.warn("[probation-reviews] signature load", key, err?.message || err);
            if (!cancelled) states[key] = "missing";
          }
        })
      );
      if (cancelled) return;
      // Replace map for this review so stale roles never linger with a wrong image.
      setSigUrls((prev) => {
        const merged = { ...next };
        // Keep a just-seeded preview if the server reload has not caught up yet.
        for (const [key, , signed] of signedRolePairs) {
          if (signed && !merged[key] && prev[key]) merged[key] = prev[key];
        }
        return merged;
      });
      setSigLoadState((prev) => {
        const out = { ...states };
        for (const [key, , signed] of signedRolePairs) {
          if (signed && out[key] === "missing" && (next[key] || prev[key] === "ready")) {
            out[key] = "ready";
          }
        }
        return out;
      });
    }

    void loadSigs();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review?.id, review?.status, review?.updated_at, signedRolePairs, myCode]);

  /** Keep signature image visible immediately after signing (before server reload finishes). */
  const seedSignedPreview = (role) => {
    void (async () => {
      let dataUrl = null;
      try {
        const blobUrl = await fetchMySignatureBlobUrlFresh();
        if (blobUrl) {
          const res = await fetch(blobUrl);
          const blob = await res.blob();
          URL.revokeObjectURL(blobUrl);
          dataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
          });
        }
      } catch {
        /* ignore */
      }
      if (!dataUrl && mySignaturePreviewUrl) {
        if (String(mySignaturePreviewUrl).startsWith("data:")) {
          dataUrl = mySignaturePreviewUrl;
        } else {
          try {
            const res = await fetch(mySignaturePreviewUrl);
            const blob = await res.blob();
            dataUrl = await new Promise((resolve) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
              reader.onerror = () => resolve(null);
              reader.readAsDataURL(blob);
            });
          } catch {
            dataUrl = mySignaturePreviewUrl;
          }
        }
      }
      if (!dataUrl) return;
      setSigUrls((prev) => ({ ...prev, [role]: dataUrl }));
      setSigLoadState((prev) => ({ ...prev, [role]: "ready" }));
    })();
  };

  /** Run a mutation like Indus One's useMutation: busy flag, success/error messages, refetch. */
  const runMutation = async (kind, fn, onSuccess) => {
    setPending(kind);
    try {
      const result = await fn();
      await onSuccess(result);
      await loadReview({ silent: true });
    } catch (err) {
      if (err?.message === "cancelled") return;
      const text = err?.message || t("errors.generic");
      setActionMessage({ text, ok: false });
      toast.error(text);
    } finally {
      setPending(null);
    }
  };

  const saveDraft = () =>
    runMutation(
      "draft",
      () => saveProbationReviewDraft(id, scores, recommendation, l1Remarks),
      async () => {
        setActionMessage({ text: t("probation.draftSaved"), ok: true });
        toast.success(t("probation.draftSaved"));
      }
    );

  const startEdit = () => {
    if (!review || !canStartEdit) return;
    setBaselineSnapshot(
      snapshotFromReviewAndForm(review, { scores, recommendation, l1Remarks, l2Remarks, hrRemarks })
    );
    setIsEditing(true);
    setActionMessage({ text: t("probation.editHint"), ok: true });
  };

  const cancelEdit = () => {
    if (baselineSnapshot) {
      setScores(baselineSnapshot.scores || {});
      setRecommendation(baselineSnapshot.recommendation || null);
      setL1Remarks(baselineSnapshot.l1Remarks || "");
      setL2Remarks(baselineSnapshot.l2Remarks || "");
      setHrRemarks(baselineSnapshot.hrRemarks || "");
      setReview((prev) =>
        prev
          ? {
              ...prev,
              employee_name: baselineSnapshot.employee_name,
              employee_code: baselineSnapshot.employee_code,
              designation: baselineSnapshot.designation,
              department: baselineSnapshot.department,
              date_of_joining: baselineSnapshot.date_of_joining,
              probation_completion_date: baselineSnapshot.probation_completion_date,
              deadline_date: baselineSnapshot.deadline_date,
            }
          : prev
      );
    }
    setIsEditing(false);
    setBaselineSnapshot(null);
    setActionMessage(null);
  };

  const onHeaderChange = (field, value) => {
    setReview((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const saveFormEdit = () => {
    if (!review || !canStartEdit) return;
    const after = snapshotFromReviewAndForm(review, {
      scores,
      recommendation,
      l1Remarks,
      l2Remarks,
      hrRemarks,
    });
    const before = baselineSnapshot || after;
    const changes = diffProbationFormFields(before, after);
    if (!changes.length) {
      toast.warning(t("probation.noChangesToSave"));
      return;
    }

    const finishEditUi = (serverReview, message) => {
      const nextHistory = appendProbationEditHistory(id, {
        actor_name: myName,
        actor_code: myCode,
        changes,
        note: message,
      });
      setEditHistory(nextHistory);
      if (serverReview) {
        clearProbationFieldOverrides(id);
        setReview(serverReview);
        // Clear stale signature previews when reapproval wiped later signatures.
        setSigUrls({});
        setSigLoadState({});
      } else {
        saveProbationFieldOverrides(id, {
          employee_name: after.employee_name,
          employee_code: after.employee_code,
          designation: after.designation,
          department: after.department,
          date_of_joining: after.date_of_joining,
          probation_completion_date: after.probation_completion_date,
          deadline_date: after.deadline_date,
          scores: after.scores,
          recommendation: after.recommendation,
          l1Remarks: after.l1Remarks,
          l2Remarks: after.l2Remarks,
          hrRemarks: after.hrRemarks,
        });
      }
      setIsEditing(false);
      setBaselineSnapshot(null);
      setActionMessage({ text: message, ok: true });
      toast.success(message);
      requestAnimationFrame(() => {
        editHistoryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    };

    const reapprovalMessage = (saved) => {
      if (!saved) return t("probation.changesSaved");
      const restarted =
        review.l1_submitted_at && !saved.l1_submitted_at
          ? "l1"
          : review.l2_signed_at && !saved.l2_signed_at
            ? "l2"
            : review.hr_signed_at && !saved.hr_signed_at
              ? "hr"
              : review.status !== saved.status &&
                  ["in_progress_l1", "awaiting_l2", "awaiting_hr"].includes(saved.status)
                ? saved.status === "in_progress_l1"
                  ? "l1"
                  : saved.status === "awaiting_l2"
                    ? "l2"
                    : "hr"
                : null;
      if (!restarted) return t("probation.changesSaved");
      return t("probation.reapprovalRequired", {
        stage: t(`probation.reapprovalStage.${restarted}`),
      });
    };

    // L1 draft stage: push scores/remarks to the server draft RPC.
    if (canEditL1 && !access.hasViewAll && !access.isProbationHr) {
      void runMutation(
        "edit",
        () => saveProbationReviewDraft(id, scores, recommendation, l1Remarks),
        async (saved) => {
          finishEditUi(saved || null, t("probation.changesSaved"));
        }
      );
      return;
    }

    // Submitted / approved (or View All / HR): server edit + possible reapproval restart.
    void runMutation(
      "edit",
      () =>
        saveProbationReviewEdit(id, {
          scores,
          recommendation,
          l1Remarks,
          l2Remarks,
          hrRemarks,
          employee_name: after.employee_name,
          employee_code: after.employee_code,
          designation: after.designation,
          department: after.department,
          date_of_joining: after.date_of_joining || null,
          probation_completion_date: after.probation_completion_date || null,
          deadline_date: after.deadline_date || null,
          changes,
        }),
      async (saved) => {
        finishEditUi(saved, reapprovalMessage(saved));
      }
    );
  };

  const submitL1 = () =>
    runMutation(
      "submit",
      async () => {
        if (!recommendation) throw new Error(t("probation.recommendationRequired"));
        if (!review || !scoresComplete(scores, review.is_work_level_2)) {
          throw new Error(t("probation.scoresRequired"));
        }
        const meta = await fetchOwnSignatureMeta();
        if (!meta.has_signature) throw new Error(t("probation.signatureRequired"));
        if (!(await confirmDialog({ title: "Submit review", message: t("probation.submitConfirm"), confirmLabel: "Submit" }))) throw new Error("cancelled");
        return submitProbationReviewL1(id, scores, recommendation, l1Remarks);
      },
      async () => {
        seedSignedPreview("l1");
        setActionMessage({ text: t("probation.submitted"), ok: true });
        toast.success(t("probation.submitted"));
      }
    );

  const act = (action) =>
    runMutation(
      "act",
      async () => {
        if (!stageAction) throw new Error(t("probation.notAuthorized"));
        if (action === "return" && !comments.trim()) throw new Error(t("probation.correctionRequired"));
        if (action === "approve") {
          const meta = await fetchOwnSignatureMeta();
          if (!meta.has_signature) throw new Error(t("probation.signatureRequired"));
          if (!(await confirmDialog({ title: "Approve review", message: t("probation.approveConfirm"), confirmLabel: "Approve" }))) throw new Error("cancelled");
        }
        const note =
          action === "approve" && stageAction === "l2"
            ? l2Remarks
            : action === "approve" && stageAction === "hr"
              ? hrRemarks || comments
              : comments;
        return actOnProbationReview(id, stageAction, action, note);
      },
      async () => {
        if (action === "approve" && stageAction) seedSignedPreview(stageAction);
        const text = action === "approve" ? t("probation.approved") : t("probation.returned");
        setActionMessage({ text, ok: true });
        toast.success(text);
        setComments("");
      }
    );

  /**
   * Fetch every signed stage's persisted signature (by that stage's signer, resolved
   * server-side from the review) as a data: URL for PDF embedding. Throws — naming
   * each stage — when any signed stage's signature cannot be loaded, so the PDF is
   * never produced with a silently missing signature.
   */
  const ensureSignaturesForPdf = async () => {
    /** @type {Record<string, string>} */
    const next = {};
    const states = {};
    /** @type {string[]} */
    const failures = [];
    if (!review?.id) return { dataUrls: next, required: [] };

    const stageLabel = { l1: "L1 (reporting manager)", l2: "L2 (reviewer)", hr: "HR" };
    const nameFor = { l1: review.l1_name, l2: review.l2_name, hr: review.hr_name };
    const required = signedRolePairs.filter(([, , signed]) => signed).map(([role]) => role);

    await Promise.all(
      signedRolePairs.map(async ([role, codes, signed]) => {
        if (!signed) return;
        const who = [nameFor[role], codes.find(Boolean)].filter(Boolean).join(" · ");
        try {
          const dataUrl = await resolveSignerDataUrl(review.id, role, codes);
          if (dataUrl && String(dataUrl).startsWith("data:image/")) {
            next[role] = dataUrl;
            states[role] = "ready";
          } else {
            states[role] = "missing";
            failures.push(`${stageLabel[role] || role}${who ? ` — ${who}` : ""}: no saved signature found`);
          }
        } catch (err) {
          console.warn("[probation-reviews] PDF signature fetch", role, err?.message || err);
          states[role] = "missing";
          failures.push(`${stageLabel[role] || role}${who ? ` — ${who}` : ""}: ${err?.message || "could not load"}`);
        }
      })
    );

    setSigUrls((prev) => ({ ...prev, ...next }));
    setSigLoadState((prev) => ({ ...prev, ...states }));

    if (failures.length) {
      throw new Error(`PDF not created — signature could not be loaded for ${failures.join("; ")}.`);
    }
    return { dataUrls: next, required };
  };

  const exportPdf = async () => {
    if (!pdfRef.current || !review) return;
    try {
      const { dataUrls, required } = await ensureSignaturesForPdf();
      const blob = await exportNodeToPdfBlob(pdfRef.current, {
        signatureDataUrls: dataUrls,
        requiredSignatureRoles: required,
      });
      downloadBlob(blob, `probation-review-${review.employee_code}-v${review.document_version}.pdf`);
      toast.success(t("probation.pdfReady"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    }
  };

  const openSignaturePanel = () => {
    setShowSignaturePanel(true);
    requestAnimationFrame(() => signaturePanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const backLink = (
    <Link to={PROBATION_REVIEWS_PATH} className="io-link inline-flex items-center gap-1 text-sm">
      <ArrowLeft className="h-4 w-4" />
      {t("probation.back")}
    </Link>
  );

  if (loading) {
    return (
      <div className="probation-io space-y-4 p-4 pb-6 sm:p-6">
        <div className="io-panel flex items-center justify-center gap-2 px-5 py-16 text-sm">
          <Loader2 className="io-text-muted h-4 w-4 animate-spin" />
          <span className="io-text-muted">{t("probation.loading")}</span>
        </div>
      </div>
    );
  }

  if (loadError || !review) {
    return (
      <div className="probation-io space-y-4 p-4 pb-6 sm:p-6">
        {backLink}
        <div
          role="alert"
          className="rounded-[14px] border border-[var(--status-danger)]/20 bg-[var(--status-danger-wash)] px-5 py-6 text-sm text-[var(--status-danger)]"
        >
          {t("probation.loadFailed")}
        </div>
      </div>
    );
  }

  const busy = pending != null;

  const signFormLabel = canEditL1
    ? t("probation.signForm")
    : stageAction === "l2"
      ? t("probation.approveSign")
      : stageAction === "hr"
        ? t("probation.signFinalize")
        : t("probation.signForm");

  const onSignForm = () => {
    if (canEditL1) {
      void submitL1();
      return;
    }
    if (stageAction) void act("approve");
  };

  const actions = (() => {
    if (review.status === "finalized") {
      return (
        <span style={{ color: "var(--pr-ok, #1f7a4d)", fontWeight: 600 }}>
          Review finalized. Use Download PDF for the signed copy.
        </span>
      );
    }
    if (canEditL1) {
      return (
        <button type="button" className="pr-btn" disabled={busy} onClick={() => void saveDraft()}>
          {t("probation.saveDraft")}
        </button>
      );
    }
    if (stageAction) {
      return (
        <button type="button" className="pr-btn pr-btn-warn" disabled={busy} onClick={() => void act("return")}>
          {t("probation.returnToL1")}
        </button>
      );
    }
    return null;
  })();

  return (
    <div className="probation-io pr-page space-y-4 p-4 pb-6 sm:p-6">
      <div className="io-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
        {backLink}
        <div className="flex flex-wrap items-center gap-2">
          {access.hasViewAll ? (
            <button
              type="button"
              onClick={() => setShowAuditModal(true)}
              className="io-btn-secondary io-btn-sm inline-flex items-center gap-1.5"
              title={t("probation.auditHistory")}
            >
              <History className="h-3.5 w-3.5" />
              {t("probation.auditHistory")}
            </button>
          ) : null}
          {(review.status === "finalized" || review.l1_submitted_at || canEditL1) && (
            <button
              type="button"
              onClick={() => void exportPdf()}
              className="io-btn-secondary io-btn-sm inline-flex items-center gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              {t("probation.downloadPdf")}
            </button>
          )}
        </div>
      </div>

      <ProbationAppraisalDocument
        ref={pdfRef}
        review={review}
        scores={scores}
        recommendation={recommendation}
        l1Remarks={l1Remarks}
        l2Remarks={l2Remarks}
        hrRemarks={hrRemarks}
        returnComments={comments}
        canEditL1={canEditL1 || isEditing}
        canEditHeader={isEditing}
        canStartEdit={canStartEdit}
        isEditing={isEditing}
        onStartEdit={startEdit}
        onSaveEdit={() => void saveFormEdit()}
        onCancelEdit={cancelEdit}
        canEditL2Remarks={stageAction === "l2" || isEditing}
        canEditHrRemarks={stageAction === "hr" || (isEditing && (access.hasViewAll || access.isProbationHr))}
        showReturnComments={Boolean(stageAction) && !isEditing}
        activeSigRole={isEditing ? null : activeSigRole}
        signatureUrls={sigUrls}
        signatureLoadState={sigLoadState}
        mySignaturePreviewUrl={mySignaturePreviewUrl}
        mySignatureIsForRole={iAmSignedL1 ? "l1" : iAmSignedL2 ? "l2" : iAmSignedHr ? "hr" : null}
        hasMySignature={hasMySignature}
        signFormLabel={signFormLabel}
        onSignForm={onSignForm}
        onOpenSignature={openSignaturePanel}
        busy={busy}
        actionMessage={actionMessage}
        actions={isEditing ? null : actions}
        onHeaderChange={onHeaderChange}
        onScoreChange={(key, n) => setScores((prev) => ({ ...prev, [key]: n }))}
        onRecommendationChange={setRecommendation}
        onL1RemarksChange={setL1Remarks}
        onL2RemarksChange={setL2Remarks}
        onHrRemarksChange={setHrRemarks}
        onReturnCommentsChange={setComments}
      />

      {showSignaturePanel ? (
        <div ref={signaturePanelRef}>
          <SignatureSection enabled />
        </div>
      ) : null}

      {editHistory.length > 0 ? (
        <section ref={editHistoryRef} id="edit-history" className="io-panel p-4 sm:p-5">
          <h2 className="io-text mb-3 text-base font-semibold">{t("probation.editHistoryTitle")}</h2>
          <ol className="space-y-0">
            {editHistory.map((entry) => (
              <li
                key={entry.id}
                className="io-row-divider flex flex-col gap-1.5 py-3 text-sm last:border-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="io-text font-medium">
                    {t("probation.changedBy", {
                      name: [entry.actor_name, entry.actor_code].filter(Boolean).join(" · ") || "—",
                    })}
                  </p>
                  <time className="io-text-muted shrink-0 text-xs">
                    {entry.at
                      ? new Date(entry.at).toLocaleString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : ""}
                  </time>
                </div>
                {entry.changes?.length ? (
                  <ul className="io-text-muted m-0 list-disc space-y-0.5 pl-5 text-xs">
                    {entry.changes.map((c) => (
                      <li key={`${entry.id}_${c.field}`}>
                        <span className="io-text font-medium">{c.label}</span>: {c.from} → {c.to}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="io-text-muted text-xs">{entry.note || t("probation.changesSaved")}</p>
                )}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <ProbationApprovalTimeline history={review.history} />

      {showAuditModal ? (
        <ProbationAuditHistoryModal review={review} onClose={() => setShowAuditModal(false)} />
      ) : null}
    </div>
  );
}
