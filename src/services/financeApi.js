/**
 * Finance module — Supabase `finance` schema.
 * Ops (not users): expose `finance` under API → Exposed schemas after finance migrations.
 */
import { supabase } from "../lib/supabase";
import { isSupabaseEnvConfigured } from "../lib/supabaseConfig";
import { enrichFinanceDataset } from "../pages/finance/api/financeEnrichment";
import { safeDeleteChildHead, safeDeleteParentHead } from "../pages/finance/api/financeHeadSync";
import { logTechnical, toUserMessage } from "../pages/finance/site-ledger/persistence/userErrors";
import { slug } from "../pages/finance/lib/formatters";
import { TOKENS } from "../theme/tokens";

const FINANCE_SCHEMA = "finance";
const CACHE_TTL_MS = 30_000;
let cache = null;
let cacheAt = 0;

function assertFinanceSupabaseEnv() {
  if (isSupabaseEnvConfigured()) return;
  throw new Error(
    "Finance is not available yet. Please contact your system administrator."
  );
}

/** @deprecated Prefer financeErrorMsg — kept for callers that check the constant name. */
export const FINANCE_SCHEMA_SETUP_HINT =
  "Finance is not available yet. Please contact your system administrator.";

export function isFinanceSchemaError(error) {
  const msg = String(error?.message || error || "");
  const code = String(error?.code || "");
  return (
    code === "PGRST106" ||
    /schema must be one of/i.test(msg) ||
    /invalid schema/i.test(msg) ||
    /not exposed/i.test(msg) ||
    /406/i.test(msg)
  );
}

/** User-facing message for finance DB failures. Technical detail goes to the console only. */
export function financeErrorMsg(error, context = "Finance request") {
  logTechnical(context, error);
  if (isFinanceSchemaError(error)) {
    return `${context} failed: Finance is not available yet. Please contact your system administrator.`;
  }
  return toUserMessage(error && typeof error === "object" ? error : { message: error }, context);
}

function table(name) {
  return supabase.schema(FINANCE_SCHEMA).from(name);
}

export function collectFinanceSchemaError(responses) {
  for (const res of responses) {
    if (res?.error && isFinanceSchemaError(res.error)) {
      return res.error;
    }
  }
  return null;
}

async function fetchRows(name, options = {}) {
  try {
    let q = table(name).select(options.select || "*");
    if (options.order) {
      const [col, opts] = options.order;
      q = q.order(col, opts);
    }
    if (options.eq) {
      Object.entries(options.eq).forEach(([k, v]) => {
        q = q.eq(k, v);
      });
    }
    return await q;
  } catch (e) {
    return { data: null, error: e };
  }
}

const financeRefreshListeners = new Set();

/** Subscribe to finance data changes (cache invalidation / saves). */
export function subscribeFinanceRefresh(listener) {
  financeRefreshListeners.add(listener);
  return () => financeRefreshListeners.delete(listener);
}

export function invalidateFinanceCache({ notify = true } = {}) {
  cache = null;
  cacheAt = 0;
  if (!notify) return;
  financeRefreshListeners.forEach((fn) => {
    try { fn(); } catch { /* ignore listener errors */ }
  });
}

const FETCH_PAGE_SIZE = 1000;

/** Paginate past PostgREST default row cap so period figures are not silently truncated. */
async function fetchAllRows(name, options = {}) {
  const rows = [];
  let from = 0;
  while (true) {
    let q = table(name).select(options.select || "*");
    if (options.order) {
      const [col, opts] = options.order;
      q = q.order(col, opts);
    }
    if (options.eq) {
      Object.entries(options.eq).forEach(([k, v]) => {
        q = q.eq(k, v);
      });
    }
    const { data, error } = await q.range(from, from + FETCH_PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const page = data || [];
    rows.push(...page);
    if (page.length < FETCH_PAGE_SIZE) break;
    from += FETCH_PAGE_SIZE;
  }
  return { data: rows, error: null };
}

export async function fetchFinanceModuleData({ force = false } = {}) {
  assertFinanceSupabaseEnv();
  if (!force && cache && Date.now() - cacheAt < CACHE_TTL_MS) {
    return cache;
  }

  const [
    settingsRes,
    sitesRes,
    revenueHeadsRes,
    parentHeadsRes,
    childHeadsRes,
    structureRes,
    budgetsRes,
    budgetRevRes,
    budgetExpRes,
    periodEntriesRes,
    revLinesRes,
    expLinesRes,
    allocationsRes,
    siteAccessRes,
    importLogsRes,
  ] = await Promise.all([
    fetchRows("settings", { order: ["setting_key", { ascending: true }] }),
    fetchRows("sites", { order: ["sort_order", { ascending: true }] }),
    fetchRows("revenue_heads", { order: ["sort_order", { ascending: true }] }),
    fetchRows("expense_parent_heads", { order: ["sort_order", { ascending: true }] }),
    fetchRows("expense_child_heads", { order: ["sort_order", { ascending: true }] }),
    fetchRows("site_expense_structure", { order: ["sort_order", { ascending: true }] }),
    fetchRows("budget_versions", { order: ["effective_from", { ascending: true }] }),
    fetchRows("budget_revenue_lines"),
    fetchRows("budget_expense_lines"),
    fetchAllRows("period_entries", { order: ["period_key", { ascending: true }] }),
    fetchAllRows("revenue_entry_lines"),
    fetchAllRows("expense_entry_lines"),
    fetchRows("cost_allocations", { order: ["start_period", { ascending: true }] }),
    fetchRows("user_site_access"),
    fetchRows("import_export_logs", {
      order: ["created_at", { ascending: false }],
      select: "*",
    }),
  ]);

  const allResponses = [
    settingsRes, sitesRes, revenueHeadsRes, parentHeadsRes, childHeadsRes,
    structureRes, budgetsRes, budgetRevRes, budgetExpRes, periodEntriesRes,
    revLinesRes, expLinesRes, allocationsRes, siteAccessRes, importLogsRes,
  ];
  const schemaError = collectFinanceSchemaError(allResponses);
  if (schemaError) {
    throw new Error(financeErrorMsg(schemaError, "Load finance data"));
  }

  const errors = [
    settingsRes, sitesRes, revenueHeadsRes, parentHeadsRes, childHeadsRes,
    structureRes, budgetsRes, periodEntriesRes, allocationsRes,
  ].filter((r) => r.error);

  const raw = {
    settings: settingsRes.data || [],
    sites: sitesRes.data || [],
    revenueHeads: revenueHeadsRes.data || [],
    expenseParentHeads: parentHeadsRes.data || [],
    expenseChildHeads: childHeadsRes.data || [],
    siteStructure: structureRes.data || [],
    budgetVersions: budgetsRes.data || [],
    budgetRevenueLines: budgetRevRes.data || [],
    budgetExpenseLines: budgetExpRes.data || [],
    periodEntries: periodEntriesRes.data || [],
    revenueEntryLines: revLinesRes.data || [],
    expenseEntryLines: expLinesRes.data || [],
    costAllocations: allocationsRes.data || [],
    userSiteAccess: siteAccessRes.data || [],
    importExportLogs: (importLogsRes.data || []).slice(0, 50),
    loadErrors: errors.map((r) => r.error?.message).filter(Boolean),
  };

  const enriched = enrichFinanceDataset(raw);
  cache = enriched;
  cacheAt = Date.now();
  return enriched;
}

/** Lightweight load for Site Ledger — margins only (avoids full period_entries pull). */
export async function fetchFinanceMarginsOnly({ force = false } = {}) {
  assertFinanceSupabaseEnv();
  if (!force && cache && Date.now() - cacheAt < CACHE_TTL_MS) {
    return {
      targetMargin: cache.targetMargin ?? 12,
      warnMargin: cache.warnMargin ?? 8,
      settings: cache.settings || [],
      settingsMap: cache.settingsMap || {},
    };
  }

  const settingsRes = await fetchRows("settings", { order: ["setting_key", { ascending: true }] });
  if (settingsRes.error) {
    throw new Error(financeErrorMsg(settingsRes.error, "Load finance settings"));
  }

  const settings = settingsRes.data || [];
  const settingsMap = {};
  settings.forEach((r) => {
    settingsMap[r.setting_key] = r.setting_value || {};
  });
  const marginSettings = settingsMap.margin_targets || {};
  return {
    targetMargin: Number(marginSettings.target_margin) || 12,
    warnMargin: Number(marginSettings.warn_margin) || 8,
    settings,
    settingsMap,
  };
}

function periodFromDateValue(val) {
  if (!val) return null;
  const s = String(val);
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 7);
  return null;
}

/*
 * Site and cost-head writes from the old Finance pages (SitesMaster / RevenueHeads / ExpenseHeads,
 * none of them routed) are retired: they bypassed Site Setup's revision checks and history.
 * Sites and heads are managed in Finance → P&L (Site Ledger) → Site Setup. Removing a cost head
 * stays available below through the safe server-side retire (never deletes figures).
 */
export async function upsertSite() {
  return retiredWrite("upsertSite");
}

export async function deleteSite() {
  return retiredWrite("deleteSite");
}

export async function upsertRevenueHead() {
  return retiredWrite("upsertRevenueHead");
}

export async function deleteRevenueHead() {
  return retiredWrite("deleteRevenueHead");
}

export async function upsertExpenseParentHead() {
  return retiredWrite("upsertExpenseParentHead");
}

export async function deleteExpenseParentHead() {
  return retiredWrite("deleteExpenseParentHead");
}

export async function upsertExpenseChildHead() {
  return retiredWrite("upsertExpenseChildHead");
}

export async function deleteExpenseChildHead(id) {
  try {
    await safeDeleteChildHead(id);
  } catch (error) {
    throw new Error(financeErrorMsg(error, "Delete expense child head"));
  }
  invalidateFinanceCache();
}

/**
 * Retired 2026-11-30: these wrote figures / budgets / site structure with delete-all + insert and
 * no revision check (silent overwrite between users). Finance → P&L (Site Ledger) saves through
 * save_period_entry_atomic / apply_site_setup_diff instead, and the database no longer accepts
 * direct writes from the browser (migration 20261130141000). Kept as named exports so an old
 * import fails loudly instead of writing.
 */
function retiredWrite(name) {
  throw new Error(
    `${name} is retired: P&L figures, budgets and site structure are saved from Finance → P&L (Site Ledger) only.`,
  );
}

export async function saveSiteStructure() {
  return retiredWrite("saveSiteStructure");
}

export async function upsertBudgetVersion() {
  return retiredWrite("upsertBudgetVersion");
}

export async function deleteBudgetVersion() {
  return retiredWrite("deleteBudgetVersion");
}

export async function savePeriodEntry() {
  return retiredWrite("savePeriodEntry");
}

export async function upsertCostAllocation() {
  return retiredWrite("upsertCostAllocation");
}

export async function deleteCostAllocation() {
  return retiredWrite("deleteCostAllocation");
}

export async function updateSettings(key, value) {
  const { data, error } = await table("settings")
    .upsert({ setting_key: key, setting_value: value }, { onConflict: "setting_key" })
    .select()
    .single();
  if (error) throw error;
  invalidateFinanceCache();
  return data;
}

export async function logImportExport(entry) {
  const { data, error } = await table("import_export_logs").insert({
    operation: entry.operation,
    file_name: entry.file_name || null,
    record_count: entry.record_count ?? 0,
    status: entry.status || "completed",
    error_message: entry.error_message || null,
    metadata: entry.metadata || {},
  }).select().single();
  if (error) throw error;
  invalidateFinanceCache();
  return data;
}

export async function exportFinanceBackup() {
  const data = await fetchFinanceModuleData({ force: true });
  return {
    exportedAt: new Date().toISOString(),
    sites: data.sites,
    revenueHeads: data.revenueHeads,
    expenseParentHeads: data.expenseParentHeads,
    expenseChildHeads: data.expenseChildHeads,
    siteStructure: data.siteStructure,
    budgetVersions: data.budgetVersions,
    budgetRevenueLines: data.budgetRevenueLines,
    budgetExpenseLines: data.budgetExpenseLines,
    periodEntries: data.periodEntries,
    revenueEntryLines: data.revenueEntryLines,
    expenseEntryLines: data.expenseEntryLines,
    costAllocations: data.costAllocations,
    settings: data.settings,
  };
}
