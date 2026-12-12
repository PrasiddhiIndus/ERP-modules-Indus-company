/**
 * Probation Reviews data access — same security-definer RPCs as Indus One
 * (`src/indus-one/services/probationReviewApi.ts`) on `indus_one.probation_reviews`.
 * The ERP does not read or write the table directly: every workflow rule (eligibility,
 * DOJ + 5 months 15 days trigger, 7-day deadline, L1 → L2 → HR, corrections,
 * notifications) is enforced inside those RPCs, so both apps share one workflow.
 */
import { supabase } from "../../../lib/supabase";
import { getSupabaseAnonKey, getSupabaseUrl } from "../../../lib/supabaseConfig";
import { fetchApiWithAuth } from "../../../lib/apiBase";

export const INDUS_ONE_SCHEMA = "indus_one";

/** Designated probation HR signer (employee master code) — same constant as Indus One. */
export const PROBATION_HR_EMPLOYEE_CODE = "10935";

function indusOneDb() {
  return supabase.schema(INDUS_ONE_SCHEMA);
}

/** Match employee codes (handles 5 vs 0005 style differences) — same rule as Indus One. */
export function empCodesMatch(stored, caller) {
  const a = String(stored || "").trim().toLowerCase();
  const b = String(caller || "").trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) return parseInt(a, 10) === parseInt(b, 10);
  return false;
}

function isRpcNotFound(error) {
  if (!error) return false;
  const msg = String(error.message || "").toLowerCase();
  return (
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    msg.includes("could not find the function") ||
    msg.includes("schema cache")
  );
}

const str = (v) => (v != null ? String(v) : null);

function mapReview(row) {
  if (!row || typeof row !== "object" || !row.id) return null;
  const r = row;
  return {
    id: String(r.id),
    employee_master_id: Number(r.employee_master_id),
    employee_code: String(r.employee_code || ""),
    employee_name: str(r.employee_name),
    department: str(r.department),
    designation: str(r.designation),
    date_of_joining: String(r.date_of_joining || "").slice(0, 10),
    probation_completion_date: String(r.probation_completion_date || "").slice(0, 10),
    trigger_date: String(r.trigger_date || "").slice(0, 10),
    deadline_date: String(r.deadline_date || "").slice(0, 10),
    is_work_level_2: Boolean(r.is_work_level_2),
    status: String(r.status || "awaiting_l1"),
    display_status: String(r.display_status || r.status || "awaiting_l1"),
    l1_code: String(r.l1_code || ""),
    l1_name: str(r.l1_name),
    l2_code: str(r.l2_code),
    l2_name: str(r.l2_name),
    hr_code: String(r.hr_code || PROBATION_HR_EMPLOYEE_CODE),
    hr_name: r.hr_name != null ? String(r.hr_name).trim() || null : null,
    md_code: String(r.md_code || "1"),
    scores: r.scores || null,
    recommendation: r.recommendation || null,
    draft_scores: r.draft_scores || null,
    draft_recommendation: r.draft_recommendation || null,
    l1_remarks: str(r.l1_remarks),
    l2_remarks: str(r.l2_remarks),
    hr_remarks: str(r.hr_remarks),
    document_version: Number(r.document_version || 1),
    l1_submitted_at: str(r.l1_submitted_at),
    l1_signer_code: str(r.l1_signer_code),
    l2_signed_at: str(r.l2_signed_at),
    l2_signer_code: str(r.l2_signer_code),
    hr_signed_at: str(r.hr_signed_at),
    hr_signer_code: str(r.hr_signer_code),
    md_signed_at: str(r.md_signed_at),
    md_signer_code: str(r.md_signer_code),
    correction_comments: str(r.correction_comments),
    correction_by_code: str(r.correction_by_code),
    correction_at: str(r.correction_at),
    finalized_at: str(r.finalized_at),
    pdf_object_key: str(r.pdf_object_key),
    created_at: String(r.created_at || ""),
    updated_at: String(r.updated_at || ""),
    is_overdue: Boolean(r.is_overdue),
    history: Array.isArray(r.history) ? r.history : undefined,
  };
}

function mapList(data) {
  return (Array.isArray(data) ? data : []).map(mapReview).filter(Boolean);
}

function aliasNameKeys(map, code, name) {
  const trimmed = String(code || "").trim();
  if (!trimmed) return;
  map[trimmed] = name;
  map[trimmed.toLowerCase()] = name;
}

function lookupEmployeeName(code, names) {
  if (!code) return undefined;
  const trimmed = String(code).trim();
  if (names[trimmed]) return names[trimmed];
  if (names[trimmed.toLowerCase()]) return names[trimmed.toLowerCase()];
  for (const [key, value] of Object.entries(names)) {
    if (empCodesMatch(key, trimmed)) return value;
  }
  return undefined;
}

/** Display names by employee code — same RPCs Indus One uses (batch, then directory fallback). */
async function employeeNamesByCodes(codes) {
  const unique = [...new Set(codes.map((c) => String(c || "").trim()).filter(Boolean))];
  const map = {};
  if (!unique.length) return map;

  const { data, error } = await supabase.rpc("resolve_employee_display_names", {
    p_user_ids: null,
    p_master_ids: null,
    p_codes: unique,
  });
  if (!error && data && typeof data === "object" && data.by_code) {
    for (const [code, name] of Object.entries(data.by_code)) {
      const n = String(name || "").trim();
      if (code && n) aliasNameKeys(map, code, n);
    }
  }

  const missing = unique.filter((code) => !lookupEmployeeName(code, map));
  await Promise.all(
    missing.map(async (code) => {
      const { data: dir, error: dirError } = await supabase.rpc("lookup_employee_directory_entry", {
        p_code: code,
      });
      if (dirError || !dir || typeof dir !== "object") return;
      const name = dir.full_name != null ? String(dir.full_name).trim() : "";
      if (!name) return;
      aliasNameKeys(map, code, name);
      if (dir.employee_code) aliasNameKeys(map, dir.employee_code, name);
    })
  );
  return map;
}

/** Resolve HR display name from employee master when RPC did not include it. */
async function withHrNames(rows) {
  if (!rows.length) return rows;
  const codes = [
    ...new Set(
      rows
        .filter((r) => !r.hr_name)
        .map((r) => String(r.hr_signer_code || r.hr_code || "").trim())
        .filter(Boolean)
    ),
  ];
  if (!codes.length) return rows;
  let names = {};
  try {
    names = await employeeNamesByCodes(codes);
  } catch {
    return rows;
  }
  return rows.map((r) => {
    if (r.hr_name) return r;
    const code = String(r.hr_signer_code || r.hr_code || "").trim();
    const name = code ? lookupEmployeeName(code, names) : undefined;
    return name ? { ...r, hr_name: name } : r;
  });
}

export async function fetchMyProbationReviews(includeFinalized = true) {
  const { data, error } = await indusOneDb().rpc("list_my_probation_reviews", {
    p_include_finalized: includeFinalized,
  });
  if (error) {
    if (isRpcNotFound(error)) return [];
    throw error;
  }
  return withHrNames(mapList(data));
}

export async function fetchProbationReview(id) {
  const { data, error } = await indusOneDb().rpc("get_probation_review", { p_id: id });
  if (error) throw error;
  const mapped = mapReview(data);
  if (!mapped) throw new Error("Invalid review response");
  const [enriched] = await withHrNames([mapped]);
  return enriched;
}

export async function saveProbationReviewDraft(id, scores, recommendation, l1Remarks) {
  const { data, error } = await indusOneDb().rpc("save_probation_review_draft", {
    p_id: id,
    p_scores: scores,
    p_recommendation: recommendation,
    p_l1_remarks: l1Remarks ?? null,
  });
  if (error) throw error;
  const mapped = mapReview(data);
  if (!mapped) throw new Error("Invalid draft response");
  return mapped;
}

export async function submitProbationReviewL1(id, scores, recommendation, l1Remarks) {
  const { data, error } = await indusOneDb().rpc("submit_probation_review_l1", {
    p_id: id,
    p_scores: scores,
    p_recommendation: recommendation,
    p_l1_remarks: l1Remarks ?? null,
  });
  if (error) throw error;
  const mapped = mapReview(data);
  if (!mapped) throw new Error("Invalid submit response");
  return mapped;
}

export async function actOnProbationReview(id, stage, action, comments) {
  const { data, error } = await indusOneDb().rpc("act_probation_review", {
    p_id: id,
    p_stage: stage,
    p_action: action,
    p_comments: String(comments || "").trim() || null,
  });
  if (error) throw error;
  const mapped = mapReview(data);
  if (!mapped) throw new Error("Invalid action response");
  return mapped;
}

/**
 * Persist form edits for View All / HR (and participants past L1 draft).
 * Writes server audit history. L1 draft stage should keep using saveProbationReviewDraft.
 */
export async function saveProbationReviewEdit(id, patch = {}) {
  const { data, error } = await indusOneDb().rpc("save_probation_review_edit", {
    p_id: id,
    p_scores: patch.scores ?? null,
    p_recommendation: patch.recommendation ?? null,
    p_l1_remarks: patch.l1Remarks ?? null,
    p_l2_remarks: patch.l2Remarks ?? null,
    p_hr_remarks: patch.hrRemarks ?? null,
    p_employee_name: patch.employee_name ?? null,
    p_employee_code: patch.employee_code ?? null,
    p_designation: patch.designation ?? null,
    p_department: patch.department ?? null,
    p_date_of_joining: patch.date_of_joining ?? null,
    p_probation_completion_date: patch.probation_completion_date ?? null,
    p_deadline_date: patch.deadline_date ?? null,
    p_changes: Array.isArray(patch.changes) ? patch.changes : null,
  });
  if (error) throw error;
  const mapped = mapReview(data);
  if (!mapped) throw new Error("Invalid edit response");
  return mapped;
}

/** Full audit trail for View All users (newest first). */
export async function fetchProbationReviewAuditHistory(id) {
  const { data, error } = await indusOneDb().rpc("list_probation_review_history", { p_id: id });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isImageBytes(buf) {
  if (!buf || buf.byteLength < 3) return false;
  const h = new Uint8Array(buf.slice(0, 8));
  if (h.length >= 8 && PNG_MAGIC.every((b, i) => h[i] === b)) return true;
  // JPEG SOI
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return true;
  return false;
}

function bufferToDataUrl(buf, mime = "image/png") {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(new Blob([buf], { type: mime || "image/png" }));
  });
}

/** Expand numeric employee codes so padded / unpadded variants are tried. */
function signerCodeVariants(signerCode) {
  const code = String(signerCode || "").trim();
  if (!code) return [];
  const out = [code];
  if (/^\d+$/.test(code)) {
    const stripped = code.replace(/^0+/, "") || "0";
    if (stripped !== code) out.push(stripped);
    const padded = stripped.padStart(Math.max(code.length, 5), "0");
    if (!out.includes(padded)) out.push(padded);
  }
  return out;
}

/** Fetch raw image bytes for a probation participant signature (authorized viewers only). */
async function fetchProbationSignerSignatureBytesOnce(reviewId, code) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("Not signed in");

  let res;
  try {
    res = await fetch(`${getSupabaseUrl()}/functions/v1/get-probation-review-signature`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        apikey: getSupabaseAnonKey(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ review_id: reviewId, signer_code: code, disposition: "inline" }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Failed to fetch|NetworkError|CORS|Load failed/i.test(msg)) {
      throw new Error(
        "Could not reach the signature service. Ask an admin to deploy get-probation-review-signature and include this app URL in ALLOWED_ORIGIN."
      );
    }
    throw err instanceof Error ? err : new Error(msg);
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();

  if (res.status === 404) return null;

  if (contentType.includes("application/json")) {
    const data = await res.json().catch(() => ({}));
    if (data && data.has_signature === false) return null;
    if (!res.ok || data?.error) {
      throw new Error(data?.error || `Could not load signature (${res.status})`);
    }
    return null;
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = `Could not load signature (${res.status})`;
    try {
      const j = JSON.parse(text);
      if (j.error) msg = j.error;
    } catch {
      /* keep */
    }
    throw new Error(msg);
  }

  const buf = await res.arrayBuffer();
  // Prefer magic-byte check; if Content-Type is image/* still accept (some gateways strip magic).
  const mime = contentType.startsWith("image/")
    ? contentType.split(";")[0].trim()
    : "image/png";
  if (!isImageBytes(buf) && !contentType.startsWith("image/")) return null;
  if (!buf.byteLength) return null;
  return { buf, mime };
}

async function fetchProbationSignerSignatureBytes(reviewId, signerCode) {
  if (!reviewId) return null;
  const variants = signerCodeVariants(signerCode);
  let lastErr = null;
  for (const code of variants) {
    try {
      const got = await fetchProbationSignerSignatureBytesOnce(reviewId, code);
      if (got) return got;
    } catch (err) {
      lastErr = err;
      // Authorization / origin errors won't change with padding — stop early.
      const msg = String(err?.message || "");
      if (/Not authorized|Origin not allowed|ALLOWED_ORIGIN|Not signed in/i.test(msg)) {
        throw err;
      }
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

/** Blob URL for a participant signature (caller must be authorized for the review). */
export async function fetchProbationSignerSignatureBlob(reviewId, signerCode) {
  const got = await fetchProbationSignerSignatureBytes(reviewId, signerCode);
  if (!got) return null;
  return URL.createObjectURL(new Blob([got.buf], { type: got.mime }));
}

/**
 * Data URL for a participant signature — preferred for on-screen display and PDF capture
 * (survives refresh of other blob URLs and works with html2canvas without CORS taint).
 */
export async function fetchProbationSignerSignatureDataUrl(reviewId, signerCode) {
  const got = await fetchProbationSignerSignatureBytes(reviewId, signerCode);
  if (!got) return null;
  return await bufferToDataUrl(got.buf, got.mime);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Persisted signature of whoever signed `role` on this review, as a data: URL.
 * The ERP server resolves the signer's employee code from the review itself (as the caller,
 * so only reviews they can view) and returns the Indus One signature bytes — the logged-in
 * user's own signature is never substituted for another stage.
 *
 * Falls back to the get-probation-review-signature edge function (by `fallbackCodes`)
 * only when the server route is not deployed yet.
 *
 * @returns {Promise<string|null>} null when the signer has no saved signature
 * @throws when the signature exists but cannot be loaded (auth, network, storage)
 */
export async function fetchProbationStageSignatureDataUrl(reviewId, role, fallbackCodes = []) {
  if (!reviewId || !role) return null;
  const res = await fetchApiWithAuth("/api/probation-reviews/signature-file", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewId, role }),
  });
  if (res.ok) {
    const b64 = String(res.data?.base64 || "");
    if (!b64) return null;
    const bytes = base64ToBytes(b64);
    if (!isImageBytes(bytes.buffer)) {
      throw new Error("Saved signature is not a PNG/JPEG image.");
    }
    const mime = String(res.data?.contentType || "image/png").split(";")[0].trim() || "image/png";
    return await bufferToDataUrl(bytes, mime.startsWith("image/") ? mime : "image/png");
  }
  const code = String(res.data?.code || "");
  if (res.status === 404 && (code === "NO_SIGNATURE" || code === "NOT_SIGNED")) return null;
  // Route missing (server not redeployed) — try the legacy edge function by signer code.
  if (res.status === 404 && !code) {
    let lastErr = null;
    for (const raw of fallbackCodes) {
      const c = raw != null ? String(raw).trim() : "";
      if (!c) continue;
      try {
        const dataUrl = await fetchProbationSignerSignatureDataUrl(reviewId, c);
        if (dataUrl) return dataUrl;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) throw lastErr;
    return null;
  }
  throw new Error(res.error || `Could not load signature (${res.status})`);
}
