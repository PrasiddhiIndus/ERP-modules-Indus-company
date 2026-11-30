/**
 * User-facing error text for Finance → P&L. Database / network / migration details are written
 * to the browser console (for support), never shown to the user.
 */

/** Result codes whose messages were written for users by the P&L database functions. */
const BUSINESS_CODES = new Set([
  "INVALID_DATA",
  "CONFIRM_CLEAR",
  "PERMISSION_DENIED",
  "DUPLICATE_REQUEST",
  "MISSING_SITE",
  "MISSING_PERIOD",
  "REVISION_CONFLICT",
  "DEPENDENCY_VIOLATION",
]);

/** Raised database messages that are internal (e.g. "replace_period_entry_lines: expected …"). */
const TECHNICAL_TEXT =
  /^[a-z_]+[:(]|\bsql\b|\brpc\b|migration|\.sql\b|Exposed schemas|Supabase Dashboard|function\s+\S+\(|relation\s+"|column\s+"|syntax error|PGRST|\bRLS\b|row-level security/i;

export function logTechnical(context, error) {
  try {
    console.error(`[Site Ledger] ${context}:`, error?.cause || error);
  } catch {
    /* ignore */
  }
}

/**
 * @param {unknown} error
 * @param {string} [context] e.g. "Figure save", "Save Site Setup"
 * @returns {string}
 */
export function toUserMessage(error, context = "Save") {
  const raw = String(error?.message || (typeof error === "string" ? error : "") || "");
  const code = String(error?.code || "");

  if (BUSINESS_CODES.has(code) && raw && !TECHNICAL_TEXT.test(raw)) return raw;
  if (/Failed to fetch|NetworkError|network|timeout|ECONN|offline/i.test(raw)) {
    return `${context} failed: the connection was interrupted. Your changes are kept — check your connection and try again.`;
  }
  if (code === "42501" || /permission denied|row-level security|\bRLS\b|policy/i.test(raw)) {
    return `${context} failed: you do not have permission for this change, or this page is out of date. Reload Site Ledger (Ctrl+F5); if it continues, ask a Finance admin.`;
  }
  if (/could not find the function|does not exist|PGRST20\d|schema cache/i.test(raw)) {
    return `${context} failed: the database has not been prepared for this version of Site Ledger yet. Your changes are kept; please contact your system administrator.`;
  }
  if (code === "23505" || /duplicate key|unique constraint/i.test(raw)) {
    return `${context} failed: an item with the same name or month already exists. Reload Site Ledger and check.`;
  }
  if (code === "23503" || /foreign key/i.test(raw)) {
    return `${context} failed: a site or cost line it depends on is missing. Save Site Setup, reload and try again.`;
  }
  if (code === "23514" || /check constraint/i.test(raw)) {
    return `${context} failed: some values are not allowed (for example a cost spread with 0 months or a negative total). Check them and save again.`;
  }
  if (code === "P0409" || /out of date/i.test(raw)) {
    return `${context} failed: this page is out of date. Reload Site Ledger (Ctrl+F5) and make the change again.`;
  }
  // A message raised by our own database functions, written for users.
  if ((code === "P0001" || !code) && raw && !TECHNICAL_TEXT.test(raw) && raw.length < 300) {
    return /failed/i.test(raw) ? raw : `${context} failed: ${raw}`;
  }
  return `${context} failed. Your changes are kept. Try again; if it keeps happening, contact your system administrator.`;
}
