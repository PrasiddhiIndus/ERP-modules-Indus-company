/**
 * Safe delete / detach for expense parent & child heads (FK-aware).
 *
 * Since 2026-11-30 nothing here deletes figures, budgets or spreads. Removing a cost head goes
 * through finance.retire_expense_child_head, which:
 *   - only DEACTIVATES a head that has figures, budgets or spreads anywhere (data is kept), and
 *   - removes a head from site structures only when the caller confirms how many sites use it.
 */
import { supabase } from "../../../lib/supabase";

const SCHEMA = "finance";

function t(name) {
  return supabase.schema(SCHEMA).from(name);
}

export function isFkConflict(error) {
  const code = String(error?.code || "");
  const msg = String(error?.message || "");
  return code === "23503" || /foreign key|violates|409|conflict/i.test(msg);
}

export async function getFallbackParentId() {
  const { data } = await t("expense_parent_heads")
    .select("id, code")
    .eq("is_active", true)
    .order("sort_order");
  const rows = data || [];
  const admin = rows.find((r) => r.code === "admin");
  return admin?.id || rows[0]?.id || null;
}

/** Thrown when a head is still assigned to sites and the caller has not confirmed the impact. */
export class HeadInUseError extends Error {
  constructor(message, impact) {
    super(message);
    this.name = "HeadInUseError";
    this.code = "DEPENDENCY_VIOLATION";
    this.impact = impact || null;
  }
}

/**
 * Parent groups: one server-side transaction (finance.retire_expense_parent_head). Refused while
 * any site structure uses the group; its cost lines move to the fallback group; then the group is
 * deleted (or deactivated if still referenced). Never touches any site's figures.
 */
export async function detachParentHead(parentId, fallbackParentId) {
  if (!parentId) return { action: "none" };
  const { data, error } = await supabase.schema(SCHEMA).rpc("retire_expense_parent_head", {
    p_parent_id: parentId,
    p_fallback_parent_id: fallbackParentId || null,
  });
  if (error) throw error;
  if (!data?.ok) {
    if (data?.code === "DEPENDENCY_VIOLATION") throw new HeadInUseError(data.message, data.impact);
    throw Object.assign(new Error(data?.message || "Could not remove cost group"), { code: data?.code });
  }
  return { action: data.action || "none" };
}

/**
 * Child heads: server-side, all-or-nothing. Never deletes figures, budgets or spreads.
 * @param {string} childId
 * @param {{ confirmSiteCount?: number|null }} [opts] number of sites the user confirmed
 * @returns {Promise<{ action: "deleted"|"deactivated"|"none", impact?: object }>}
 */
export async function detachChildHead(childId, opts = {}) {
  if (!childId) return { action: "none" };
  const { data, error } = await supabase.schema(SCHEMA).rpc("retire_expense_child_head", {
    p_child_id: childId,
    p_confirm_site_count: opts.confirmSiteCount ?? null,
  });
  if (error) throw error;
  if (!data?.ok) {
    if (data?.code === "DEPENDENCY_VIOLATION") throw new HeadInUseError(data.message, data.impact);
    throw Object.assign(new Error(data?.message || "Could not remove cost head"), { code: data?.code });
  }
  return { action: data.action || "none", impact: data.impact || null };
}

export async function removeParentHeadRow(row, fallbackParentId) {
  return detachParentHead(row.id, fallbackParentId);
}

export async function removeChildHeadRow(row, opts = {}) {
  return detachChildHead(row.id, opts);
}

export async function safeDeleteParentHead(id) {
  const fallbackParentId = await getFallbackParentId();
  await removeParentHeadRow({ id }, fallbackParentId);
}

export async function safeDeleteChildHead(id, opts = {}) {
  return removeChildHeadRow({ id }, opts);
}
