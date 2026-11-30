/**
 * Per-browser-tab identity for multi-tab draft coordination and cross-tab events.
 *
 * One id per page load, kept in memory. It is deliberately NOT stored in sessionStorage:
 * "Duplicate tab" copies sessionStorage, which gave two live tabs the same id — each then ignored
 * the other's cross-tab events as if they were its own.
 */

function randomId() {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  } catch {
    /* ignore */
  }
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

let tabId = null;

/**
 * @returns {string}
 */
export function getLedgerTabId() {
  if (!tabId) tabId = randomId();
  return tabId;
}

export function __resetLedgerTabIdForTests() {
  tabId = null;
}
