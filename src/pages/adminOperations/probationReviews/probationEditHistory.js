/**
 * Client-side edit history + field overrides for probation appraisal forms.
 * Records who changed what and when; header/display overrides survive reload.
 */

const HISTORY_PREFIX = "probation_review_edit_history_v1_";
const OVERRIDE_PREFIX = "probation_review_field_overrides_v1_";

function historyKey(reviewId) {
  return `${HISTORY_PREFIX}${String(reviewId || "").trim()}`;
}

function overrideKey(reviewId) {
  return `${OVERRIDE_PREFIX}${String(reviewId || "").trim()}`;
}

export function loadProbationEditHistory(reviewId) {
  const id = String(reviewId || "").trim();
  if (!id) return [];
  try {
    const raw = localStorage.getItem(historyKey(id));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Latest save for list “History — submitted & completed” (who + when). */
export function getLatestProbationEdit(reviewId) {
  const entries = loadProbationEditHistory(reviewId);
  return entries.length ? entries[0] : null;
}

export function saveProbationEditHistory(reviewId, entries) {
  const id = String(reviewId || "").trim();
  if (!id) return;
  try {
    localStorage.setItem(historyKey(id), JSON.stringify(entries || []));
  } catch (err) {
    console.warn("[probation-reviews] edit history save skipped", err);
  }
}

export function loadProbationFieldOverrides(reviewId) {
  const id = String(reviewId || "").trim();
  if (!id) return null;
  try {
    const raw = localStorage.getItem(overrideKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function saveProbationFieldOverrides(reviewId, payload) {
  const id = String(reviewId || "").trim();
  if (!id || !payload) return;
  try {
    localStorage.setItem(
      overrideKey(id),
      JSON.stringify({ ...payload, saved_at: new Date().toISOString() })
    );
  } catch (err) {
    console.warn("[probation-reviews] field override save skipped", err);
  }
}

/** Drop local overrides after a server save that owns the canonical form state. */
export function clearProbationFieldOverrides(reviewId) {
  const id = String(reviewId || "").trim();
  if (!id) return;
  try {
    localStorage.removeItem(overrideKey(id));
  } catch {
    /* ignore */
  }
}

function scoreMap(scores) {
  const out = {};
  if (!scores || typeof scores !== "object") return out;
  for (const [k, v] of Object.entries(scores)) {
    const n = Number(v);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
}

const HEADER_LABELS = {
  employee_name: "Name",
  employee_code: "Employee No",
  designation: "Designation",
  department: "Department",
  date_of_joining: "Date of Joining",
  probation_completion_date: "Probation Completion Date",
  deadline_date: "Review Deadline",
};

/** Human-readable diffs between two form snapshots. */
export function diffProbationFormFields(before, after) {
  const changes = [];
  const a = before || {};
  const b = after || {};

  for (const [key, label] of Object.entries(HEADER_LABELS)) {
    const from = String(a[key] ?? "").trim() || "—";
    const to = String(b[key] ?? "").trim() || "—";
    if (from !== to) changes.push({ field: key, label, from, to });
  }

  const beforeScores = scoreMap(a.scores);
  const afterScores = scoreMap(b.scores);
  const keys = new Set([...Object.keys(beforeScores), ...Object.keys(afterScores)]);
  for (const key of [...keys].sort()) {
    const prev = beforeScores[key];
    const next = afterScores[key];
    if (prev === next) continue;
    changes.push({
      field: `score_${key}`,
      label: `Score · ${key.replace(/_/g, " ")}`,
      from: prev != null ? String(prev) : "—",
      to: next != null ? String(next) : "—",
    });
  }

  const recA = a.recommendation || null;
  const recB = b.recommendation || null;
  if (recA !== recB) {
    changes.push({
      field: "recommendation",
      label: "Recommendation",
      from: recA || "—",
      to: recB || "—",
    });
  }

  const remA = String(a.l1Remarks || "").trim();
  const remB = String(b.l1Remarks || "").trim();
  if (remA !== remB) {
    changes.push({
      field: "l1_remarks",
      label: "L1 remarks",
      from: remA || "—",
      to: remB || "—",
    });
  }

  const l2A = String(a.l2Remarks || "").trim();
  const l2B = String(b.l2Remarks || "").trim();
  if (l2A !== l2B) {
    changes.push({
      field: "l2_remarks",
      label: "L2 remarks",
      from: l2A || "—",
      to: l2B || "—",
    });
  }

  const hrA = String(a.hrRemarks || "").trim();
  const hrB = String(b.hrRemarks || "").trim();
  if (hrA !== hrB) {
    changes.push({
      field: "hr_remarks",
      label: "HR remarks",
      from: hrA || "—",
      to: hrB || "—",
    });
  }

  return changes;
}

/** Append one edit event (newest first). */
export function appendProbationEditHistory(reviewId, entry) {
  const prev = loadProbationEditHistory(reviewId);
  const next = [
    {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
      actor_name: entry?.actor_name || "",
      actor_code: entry?.actor_code || "",
      changes: Array.isArray(entry?.changes) ? entry.changes : [],
      note: entry?.note || "Saved form changes",
    },
    ...prev,
  ].slice(0, 100);
  saveProbationEditHistory(reviewId, next);
  return next;
}

/** Merge server review with local display overrides. */
export function applyProbationFieldOverrides(review, overrides) {
  if (!review) return review;
  if (!overrides || typeof overrides !== "object") return review;
  return {
    ...review,
    employee_name: overrides.employee_name ?? review.employee_name,
    employee_code: overrides.employee_code ?? review.employee_code,
    designation: overrides.designation ?? review.designation,
    department: overrides.department ?? review.department,
    date_of_joining: overrides.date_of_joining ?? review.date_of_joining,
    probation_completion_date:
      overrides.probation_completion_date ?? review.probation_completion_date,
    deadline_date: overrides.deadline_date ?? review.deadline_date,
    scores: overrides.scores ?? review.scores,
    draft_scores: overrides.scores ?? review.draft_scores,
    recommendation: overrides.recommendation ?? review.recommendation,
    draft_recommendation: overrides.recommendation ?? review.draft_recommendation,
    l1_remarks: overrides.l1Remarks ?? review.l1_remarks,
    l2_remarks: overrides.l2Remarks ?? review.l2_remarks,
    hr_remarks: overrides.hrRemarks ?? review.hr_remarks,
  };
}

export function snapshotFromReviewAndForm(review, form) {
  return {
    employee_name: review?.employee_name || "",
    employee_code: review?.employee_code || "",
    designation: review?.designation || "",
    department: review?.department || "",
    date_of_joining: review?.date_of_joining || "",
    probation_completion_date: review?.probation_completion_date || "",
    deadline_date: review?.deadline_date || "",
    scores: form?.scores || {},
    recommendation: form?.recommendation || null,
    l1Remarks: form?.l1Remarks || "",
    l2Remarks: form?.l2Remarks || "",
    hrRemarks: form?.hrRemarks || "",
  };
}
