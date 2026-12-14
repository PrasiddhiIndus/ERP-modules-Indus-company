/**
 * Read-only P&L API for the testing phase.
 *
 * The screens get only this object: it exposes the read functions of createPnlApi and nothing
 * else, so no screen can reach a write RPC (pnl_save_*, pnl_create_*, pnl_set_*, …) through it.
 * Error reporting to finance.pnl_client_errors is switched off as well, because that is an
 * insert into the database. Reads are table/view selects (RLS decides the rows) and the
 * pnl_has_module_access / pnl_is_administrator / pnl_can_create_sites / pnl_site_type_scope /
 * pnl_can_edit_site / pnl_month_totals / pnl_list_access functions, which only read.
 */
import { createPnlApi } from "./pnlApi";

/** The only database functions the read-only API may call. Anything else is a write or not needed. */
export const READ_RPCS = Object.freeze([
  "pnl_has_module_access",
  "pnl_is_administrator",
  "pnl_can_create_sites",
  "pnl_site_type_scope",
  "pnl_can_edit_site",
  "pnl_month_totals",
  "pnl_list_access",
]);

const pick = (obj, keys) => Object.freeze(Object.fromEntries(keys.map((k) => [k, obj[k]])));

export function createPnlReadApi(supabase, clientOptions = {}) {
  const api = createPnlApi(supabase, { ...clientOptions, reportErrors: false });
  return Object.freeze({
    readOnly: true,
    access: pick(api.access, ["me", "canEditSite", "siteAccessRows", "list"]),
    settings: pick(api.settings, ["get"]),
    sites: pick(api.sites, ["list"]),
    library: pick(api.library, ["list"]),
    contracts: pick(api.contracts, ["list"]),
    components: pick(api.components, ["list", "listAll"]),
    budgets: pick(api.budgets, ["list", "listAll"]),
    amortization: pick(api.amortization, ["list", "installments", "listAll"]),
    figures: pick(api.figures, ["get", "listAll", "totals"]),
    reports: pick(api.reports, ["monthSummary", "componentMonth"]),
  });
}

/**
 * Everything the screens show, in one pass. Returns raw rows; liveModel.toViewModel shapes them.
 * Users without P&L access get { access } only — no table is read for them.
 * withEditRights: also ask the backend, site by site, whether the user may edit it (only needed
 * when writes are switched on). Administrators also get the access list then.
 */
export async function loadPnlSnapshot(readApi, { withEditRights = false } = {}) {
  const access = await readApi.access.me();
  if (!access.hasAccess) return { access };
  const [settings, sites, contracts, library, components, budgets, amortization, figures, monthSummary] = await Promise.all([
    readApi.settings.get(),
    readApi.sites.list(),
    readApi.contracts.list(),
    readApi.library.list(),
    readApi.components.listAll(),
    readApi.budgets.listAll(),
    readApi.amortization.listAll(),
    readApi.figures.listAll(),
    readApi.reports.monthSummary(),
  ]);
  let canEdit = null;
  let accessList = null;
  if (withEditRights) {
    canEdit = await editRights(readApi, access, sites);
    if (access.isAdmin) accessList = await readApi.access.list();
  }
  return { access, settings, sites, contracts, library, components, budgets, amortization, figures, monthSummary, canEdit, accessList, loadedAt: new Date().toISOString() };
}

/**
 * Which visible sites the user may edit, with as few calls as possible. Mirrors
 * finance.pnl_can_edit_site: administrators edit every site; an all-sites edit grant (the same
 * condition as pnl_can_create_sites for non-administrators) edits every site the user can see
 * (visibility already applies the Fire / Safety scope); anyone else is asked of the database for
 * each site where they hold an "edit" row. The database checks again on every save.
 */
async function editRights(readApi, access, sites) {
  if (access.isAdmin || access.canCreateSites) return Object.fromEntries(sites.map((s) => [s.id, true]));
  const rows = await readApi.access.siteAccessRows();
  const candidates = sites.filter((s) => rows.some((r) => r.site_id === s.id && r.access_level === "edit"));
  const flags = await Promise.all(candidates.map((s) => readApi.access.canEditSite(s.id)));
  const yes = new Set(candidates.filter((_, i) => flags[i]).map((s) => s.id));
  return Object.fromEntries(sites.map((s) => [s.id, yes.has(s.id)]));
}
