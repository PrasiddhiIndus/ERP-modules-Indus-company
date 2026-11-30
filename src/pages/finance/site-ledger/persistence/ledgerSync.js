/**
 * Cross-tab synchronisation for Site Ledger (same browser, same user).
 *
 * Uses the same BroadcastChannel the draft store already posts to ("indus-finance-pl-drafts")
 * and adds the missing listener side, plus two commit events:
 *   ledger:period_saved  { siteCode, periodKey, revision }  — a tab committed a month
 *   ledger:setup_saved   { siteCodes }                       — a tab committed Site Setup
 * Draft events already posted by draftStore.js ("draft:put" / "draft:delete") are delivered too.
 *
 * Events are hints only: correctness never depends on them (the database revision check does).
 * Messages from this tab are ignored. Safe when BroadcastChannel is unavailable.
 */
import { getLedgerTabId } from "./draftSession.js";

export const LEDGER_SYNC_CHANNEL = "indus-finance-pl-drafts";

export function broadcastLedgerEvent(type, detail = {}) {
  try {
    if (typeof BroadcastChannel === "undefined") return false;
    const ch = new BroadcastChannel(LEDGER_SYNC_CHANNEL);
    ch.postMessage({ ...detail, type, tabId: getLedgerTabId(), at: Date.now() });
    ch.close();
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {(event: { type: string, tabId?: string, [k: string]: unknown }) => void} handler
 * @returns {() => void} unsubscribe
 */
export function subscribeLedgerEvents(handler) {
  if (typeof BroadcastChannel === "undefined" || typeof handler !== "function") return () => {};
  let ch;
  try {
    ch = new BroadcastChannel(LEDGER_SYNC_CHANNEL);
  } catch {
    return () => {};
  }
  const own = getLedgerTabId();
  ch.onmessage = (msg) => {
    const ev = msg?.data;
    if (!ev || typeof ev !== "object" || !ev.type) return;
    if (ev.tabId && ev.tabId === own) return;
    try {
      handler(ev);
    } catch {
      /* a listener error must never break the page */
    }
  };
  return () => {
    try {
      ch.onmessage = null;
      ch.close();
    } catch {
      /* ignore */
    }
  };
}
