/**
 * Safe restore of an unsaved Site Setup draft (IndexedDB) on top of the current database state.
 *
 * A draft stores the whole Site Setup it was made on (sites + shared cost-head library + parent
 * groups). Restoring it as-is would also write back its copy of the SHARED library and parents,
 * undoing renames / moves other users made since. So:
 *   - sites come from the draft, but only if every site it changes is still at the same revision
 *     (setup revision and each budget version's revision);
 *   - the library and parent groups always come from the database; only heads / groups that are
 *     NEW in the draft and actually used by its sites are added;
 *   - the draft's edits to existing heads / groups are dropped and listed, so the user can redo them;
 *   - a draft whose sites use a head or group that exists neither now nor in the draft is not restorable.
 */

function sameDetails(a, b, fields) {
  return fields.every((f) => (a?.[f] ?? null) === (b?.[f] ?? null));
}

function referencedHeads(site) {
  const keys = new Set();
  for (const g of site?.structure || []) for (const k of g?.children || []) if (k) keys.add(k);
  for (const sp of site?.spreads || []) if (sp?.head) keys.add(sp.head);
  for (const e of site?.estimates || []) for (const k of Object.keys(e?.expenses || {})) keys.add(k);
  return keys;
}

/**
 * @param {{ sites?: object[], library?: object[], parents?: object[] }} draft
 * @param {{ sites?: object[], library?: object[], parents?: object[] }} baseline current database copy
 */
export function buildSetupDraftRestore(draft, baseline) {
  const curSites = new Map((baseline?.sites || []).map((s) => [s.id, s]));
  const curLib = baseline?.library || [];
  const curPar = baseline?.parents || [];
  const curLibByKey = new Map(curLib.map((h) => [h.key, h]));
  const curParByKey = new Map(curPar.map((p) => [p.key, p]));
  const draftLibByKey = new Map((draft?.library || []).map((h) => [h.key, h]));
  const draftParByKey = new Map((draft?.parents || []).map((p) => [p.key, p]));

  const fail = (reason, message) => ({
    restorable: false, reason, message, state: null, droppedLibraryEdits: [], droppedParentEdits: [],
  });

  // 1. Sites must not have changed since the draft was made.
  for (const ds of draft?.sites || []) {
    const cur = curSites.get(ds.id);
    if (!cur) continue; // a new site in the draft
    if (Number(ds.setupRevision ?? 1) !== Number(cur.setupRevision ?? 1)) {
      return fail("site_changed", `Site Setup of ${cur.name || ds.id} was changed since this draft was made.`);
    }
    const curEst = new Map((cur.estimates || []).map((e) => [String(e.id), Number(e.revision ?? 1)]));
    for (const e of ds.estimates || []) {
      if (curEst.has(String(e.id)) && curEst.get(String(e.id)) !== Number(e.revision ?? 1)) {
        return fail("budget_changed", `A budget of ${cur.name || ds.id} was changed since this draft was made.`);
      }
    }
  }

  // 2. Heads and groups the draft's sites use must exist now, or be new in the draft.
  const newHeads = [];
  const newParents = [];
  const used = new Set();
  for (const ds of draft?.sites || []) for (const k of referencedHeads(ds)) used.add(k);
  for (const key of used) {
    if (curLibByKey.has(key)) continue;
    const h = draftLibByKey.get(key);
    if (!h) return fail("missing_head", `A cost line used by this draft ("${key}") no longer exists.`);
    newHeads.push(h);
  }
  const usedParents = new Set();
  for (const ds of draft?.sites || []) for (const g of ds?.structure || []) if (g?.parent) usedParents.add(g.parent);
  for (const h of newHeads) if (h.parent) usedParents.add(h.parent);
  for (const key of usedParents) {
    if (curParByKey.has(key)) continue;
    const p = draftParByKey.get(key);
    if (!p) return fail("missing_parent", `A cost group used by this draft ("${key}") no longer exists.`);
    if (!newParents.some((x) => x.key === key)) newParents.push(p);
  }

  // 3. Edits to existing shared heads / groups are not restored (they may undo other users' work).
  const droppedLibraryEdits = (draft?.library || [])
    .filter((h) => curLibByKey.has(h.key) && !sameDetails(h, curLibByKey.get(h.key), ["label", "parent"]))
    .map((h) => h.key);
  const droppedParentEdits = (draft?.parents || [])
    .filter((p) => curParByKey.has(p.key) && !sameDetails(p, curParByKey.get(p.key), ["label", "color"]))
    .map((p) => p.key);

  return {
    restorable: true,
    reason: null,
    message: droppedLibraryEdits.length || droppedParentEdits.length
      ? "Renames or moves of shared cost lines / groups in this draft were not restored; redo them if still needed."
      : null,
    state: {
      sites: draft?.sites || [],
      library: [...curLib, ...newHeads],
      parents: [...curPar, ...newParents],
    },
    droppedLibraryEdits,
    droppedParentEdits,
  };
}
