/**
 * P&L write actions: the only place the screens change data. Each action is one user step and
 * calls the finance.pnl_* RPCs through api/pnlApi.js, so every change is:
 *   - authorised by the database (pnl_can_edit_site / pnl_is_administrator, Fire/Safety scope),
 *   - idempotent (one request id per action; a network retry reuses it and cannot write twice),
 *   - version-checked (expected row_version from the loaded model; a stale one fails as "conflict"),
 *   - audited and transactional (inside the RPC).
 * Actions take records from liveModel.js and return the RPC result; errors are PnlError.
 * Pass { requestId } in opts to retry the same user action after a failure.
 *
 * Writes are only reachable when the screens were built with writes enabled (config.js);
 * otherwise the app never creates this object.
 */
import { onlyChanged } from "./forms.js";
import { budgetDraftPayload, monthlyFiguresPayload } from "./validation";
import { PnlError, ERROR_KINDS } from "./api/client";

const invalid = (errors, message = "Please correct the highlighted fields.") =>
  new PnlError({ kind: ERROR_KINDS.validation, code: "CLIENT", message, detail: { errors } });

/** Child components that belong on the budget form (every child still shown for the contract). */
export const formChildIds = (rec) => rec.components.filter((c) => c.parentId && !c.removed).map((c) => c.id);

/**
 * Child components a month save may send: active children, plus retired children that already have
 * a saved line in that month (so it can be corrected or cleared). The backend refuses any other
 * retired component. savedLineIds: component ids of the month's saved expense lines.
 */
export const monthChildIds = (rec, savedLineIds = []) => {
  const saved = new Set(savedLineIds);
  return rec.components.filter((c) => c.parentId && !c.removed && (!c.retired || saved.has(c.id))).map((c) => c.id);
};

export function createPnlActions(api) {
  if (!api || api.readOnly) throw new Error("createPnlActions needs the full P&L API (writes enabled).");

  return {
    /* ── sites ── */
    createSite: (data, opts) => api.sites.create(data, opts),
    updateSite: (site, data, opts) => api.sites.update(site.id, site.rowVersion, data, opts),
    setSiteActive: (site, active, opts) => api.sites.setActive(site.id, site.rowVersion, active, opts),

    /* ── contracts ── */
    createContract: (siteId, data, opts) => api.contracts.create(siteId, data, opts),
    updateContract: (rec, data, opts) => api.contracts.update(rec.id, rec.rowVersion, data, opts),
    renewContract: (rec, data, opts) => api.contracts.renew(rec.id, rec.rowVersion, data, opts),

    /* ── components ── */
    /** { parentId?, libraryComponentId? | name } — a child when parentId is given. */
    addComponent: (rec, { parentId = null, libraryComponentId = null, name = null }, opts) =>
      api.components.add(rec.id, rec.rowVersion, {
        ...(parentId ? { parent_id: parentId } : {}),
        ...(libraryComponentId ? { library_component_id: libraryComponentId } : { name }),
      }, opts),
    /** Renames the shared library entry (every contract using it shows the new name). Administrators only. */
    renameLibraryComponent: (lib, name, opts) => api.library.update(lib.id, lib.rowVersion, { name }, opts),
    /** Adds a library entry (kind parent | child; a child may name its usual parent). Site editors and administrators. */
    createLibraryComponent: (kind, name, defaultParentId, opts) => api.library.create(kind, name, defaultParentId || null, opts),
    /** Hides an entry from "add from library" lists (contracts using it keep it), or shows it again. Administrators only. */
    setLibraryActive: (lib, active, opts) => api.library.update(lib.id, lib.rowVersion, { isActive: active }, opts),
    /** orderedIds: every component of one sibling group, in the new order. */
    reorderComponents: (rec, orderedIds, opts) => api.components.reorder(rec.id, rec.rowVersion, orderedIds, opts),
    retireComponent: (rec, compId, opts) => api.components.setStatus(compId, rec.rowVersion, "retired", opts),
    restoreComponent: (rec, compId, opts) => api.components.setStatus(compId, rec.rowVersion, "active", opts),

    /* ── budget versions ── */
    /** draft: see validation.budgetDraftPayload. Saves (or starts) the contract's draft. */
    /**
     * draft: forms.budgetFormOf(rec) as edited. It saves with the draft version the form was opened
     * at (draft.baseVersion), so a draft changed by someone else since is a conflict, and it sends
     * only the items the form shows (lines of other items stay as they are).
     */
    saveBudgetDraft(rec, draft, opts) {
      const shown = new Set(Object.keys(draft.expenses || {}));
      const { payload, errors } = budgetDraftPayload(draft, formChildIds(rec).filter((id) => shown.has(id)));
      if (!payload) return Promise.reject(invalid(errors));
      const version = "baseVersion" in draft ? draft.baseVersion : rec.budgetDraft?.rowVersion ?? 0;
      return api.budgets.saveDraft(rec.id, version, payload, opts);
    },
    /** Publishes the draft the form was opened at (form.baseDraftId / baseVersion) — never a newer one the user has not seen. */
    publishBudgetDraft(rec, form, opts) {
      const ref = form ? { id: form.baseDraftId, rowVersion: form.baseVersion } : rec.budgetDraft;
      if (!ref?.id) return Promise.reject(invalid({ effective_from_month: "Save the draft first." }));
      return api.budgets.publish(ref.id, ref.rowVersion, opts);
    },
    /** Discards the draft the form was opened at (form.baseDraftId / baseVersion); a newer draft is a conflict. */
    discardBudgetDraft(rec, form, opts) {
      const ref = form?.baseDraftId ? { id: form.baseDraftId, rowVersion: form.baseVersion } : rec.budgetDraft;
      return api.budgets.discardDraft(ref.id, ref.rowVersion, opts);
    },

    /* ── spreads (amortization) ── */
    /** spread: null for a new one. data: { component_id, description, total_amount, start_month, months, mode } */
    saveSpread: (rec, spread, data, opts) => api.amortization.save(rec.id, spread?.id ?? null, spread?.rowVersion ?? null, data, opts),
    /** status: active | paused | cancelled; fromMonth "YYYY-MM" for paused / cancelled. */
    setSpreadStatus: (spread, status, fromMonth, opts) => api.amortization.setStatus(spread.id, spread.rowVersion, status, fromMonth, opts),

    /* ── monthly figures ── */
    /**
     * fig: the month form (validation.monthlyFiguresPayload) plus savedLineIds (ids of lines already
     * saved for the month); revision: row_version it was loaded at (0 = never saved).
     */
    saveMonth(rec, month, fig, revision, opts) {
      const { payload, errors } = monthlyFiguresPayload(fig, monthChildIds(rec, fig.savedLineIds));
      if (!payload) return Promise.reject(invalid(errors));
      // Only the fields this user changed (forms.monthSavePayload); other users' values stay.
      return api.figures.save(rec.id, month, revision || 0, onlyChanged(payload, fig.changes), opts);
    },
    closeMonth: (rec, month, revision, reason, opts) => api.figures.setStatus(rec.id, month, revision || 0, "closed", reason || null, opts),
    reopenMonth: (rec, month, revision, reason, opts) => api.figures.setStatus(rec.id, month, revision, "open", reason, opts),

    /* ── settings and access (administrators) ── */
    updateMargins: (rowVersion, target, warning, opts) =>
      api.settings.update(rowVersion, { target_margin_pct: Number(target), warning_margin_pct: Number(warning) }, opts),
    /** scope: all_sites_view | all_sites_edit | administer | null (remove). */
    setAccessGrant: (userId, scope, note, opts) => api.access.setGrant(userId, scope, note, opts),
    /** level: view | edit | null (remove). */
    setSiteAccess: (userId, siteId, level, opts) => api.access.setSiteAccess(userId, siteId, level, opts),
  };
}
