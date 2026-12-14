/**
 * Unsaved P&L entries kept in this browser tab (sessionStorage) so they survive leaving the page
 * without saving — session expiry and signing in again, the Back button, a reload. They are:
 *  - per tab (sessionStorage) and per signed-in user (another user's entries are deleted, never shown);
 *  - never saved to the database automatically; the user reviews and saves them;
 *  - dropped after 12 hours, and when saved or discarded.
 * Stored: the Monthly Figures draft ({ siteId, month, revision, base, form }) and budget editor
 * forms per contract (forms.budgetFormOf shape, with the draft version they were opened at).
 */
const PREFIX = "pnl.unsaved.v1:";
const MAX_AGE_MS = 12 * 60 * 60 * 1000;

const safeStorage = (storage) => {
  try {
    const s = storage ?? (typeof window !== "undefined" ? window.sessionStorage : null);
    return s && typeof s.getItem === "function" ? s : null;
  } catch {
    return null; // storage blocked (private mode / policy): nothing is kept
  }
};

export function createUnsavedStore(userId, { storage, now = () => Date.now() } = {}) {
  const s = safeStorage(storage);
  if (!s || !userId) return null;
  const key = PREFIX + userId;

  // Entries of any other user in this tab are removed, not shown.
  try {
    for (let i = s.length - 1; i >= 0; i -= 1) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX) && k !== key) s.removeItem(k);
    }
  } catch { /* ignore */ }

  const read = () => {
    try {
      const v = JSON.parse(s.getItem(key) || "null");
      if (!v || typeof v !== "object") return { month: null, budgets: {} };
      const fresh = (e) => e && typeof e.at === "number" && now() - e.at <= MAX_AGE_MS;
      return {
        month: fresh(v.month) ? v.month : null,
        budgets: Object.fromEntries(Object.entries(v.budgets || {}).filter(([, e]) => fresh(e))),
      };
    } catch {
      return { month: null, budgets: {} };
    }
  };
  const write = (v) => {
    try {
      if (!v.month && !Object.keys(v.budgets).length) s.removeItem(key);
      else s.setItem(key, JSON.stringify(v));
    } catch { /* quota / blocked: entries stay only on screen */ }
  };

  return {
    /** { draft, at } or null */
    loadMonth: () => read().month,
    saveMonth: (draft) => { const v = read(); v.month = { draft, at: now() }; write(v); },
    clearMonth: () => { const v = read(); v.month = null; write(v); },
    /** { form, at } or null */
    loadBudget: (contractId) => read().budgets[contractId] || null,
    saveBudget: (contractId, form) => { const v = read(); v.budgets[contractId] = { form, at: now() }; write(v); },
    clearBudget: (contractId) => { const v = read(); delete v.budgets[contractId]; write(v); },
    clearAll: () => { try { s.removeItem(key); } catch { /* ignore */ } },
  };
}
