/**
 * Who may open Corporate HR/Admin → Probation Reviews in the ERP:
 *   - an L1 manager with at least one active direct reportee, or
 *   - the designated probation HR signer (employee code 10935), or
 *   - anyone granted View All Probation Reviews in User Management.
 *
 * This is independent of Corporate HR/Admin module grants: an Admin user with no
 * reportees does not get it, and granting it does not open any other Admin page.
 * Row-level access (which reviews, which actions) stays inside the Indus One RPCs.
 *
 * Uses the existing security-definer RPC `get_manager_l1_team_roster()`, which returns
 * the caller (is_self) plus their active immediate L1 reportees.
 */
import { useEffect, useState } from "react";
import { supabase } from "../../../lib/supabase";
import { useAuth } from "../../../contexts/AuthContext";
import { hasProbationViewAll, PROBATION_REVIEWS_APP_PATH } from "../../../config/roles";
import { empCodesMatch, INDUS_ONE_SCHEMA, PROBATION_HR_EMPLOYEE_CODE } from "./probationReviewApi";

export const PROBATION_REVIEWS_PATH = PROBATION_REVIEWS_APP_PATH;

const NO_ACCESS = Object.freeze({
  canAccess: false,
  isL1WithReportees: false,
  isProbationHr: false,
  hasViewAll: false,
  reporteeCount: 0,
  employeeCode: null,
});

/** Pure decision from roster rows + caller code + View All flag — exported for tests. */
export function decideProbationAccess(rosterRows, callerCode, { hasViewAll = false } = {}) {
  const rows = Array.isArray(rosterRows) ? rosterRows : [];
  const selfCode = rows.find((r) => r?.is_self)?.employee_code;
  const employeeCode = String(callerCode || selfCode || "").trim() || null;
  const reporteeCount = rows.filter(
    (r) => r && !r.is_self && r.employee_code && !empCodesMatch(r.employee_code, employeeCode)
  ).length;
  const isL1WithReportees = Boolean(employeeCode) && reporteeCount > 0;
  const isProbationHr = empCodesMatch(employeeCode, PROBATION_HR_EMPLOYEE_CODE);
  const viewAll = Boolean(hasViewAll);
  return {
    canAccess: isL1WithReportees || isProbationHr || viewAll,
    isL1WithReportees,
    isProbationHr,
    hasViewAll: viewAll,
    reporteeCount,
    employeeCode,
  };
}

async function loadRoster() {
  const pub = await supabase.rpc("get_manager_l1_team_roster");
  if (!pub.error) return pub.data || [];
  const io = await supabase.schema(INDUS_ONE_SCHEMA).rpc("get_manager_l1_team_roster");
  if (!io.error) return io.data || [];
  throw io.error || pub.error;
}

async function loadCallerCode() {
  const { data, error } = await supabase.schema(INDUS_ONE_SCHEMA).rpc("current_user_emp_code");
  return !error && data ? String(data).trim() || null : null;
}

/** Prefer DB RPC when available; fall back to the profile key already loaded in Auth. */
async function loadHasViewAll(profileFlag) {
  if (profileFlag) return true;
  try {
    const { data, error } = await supabase.rpc("current_user_has_probation_view_all");
    if (!error) return Boolean(data);
  } catch {
    /* RPC may not be applied yet */
  }
  return Boolean(profileFlag);
}

const cache = new Map();

/** Cached per auth user id; `force` re-checks (e.g. after Employee Master hierarchy edits). */
export function fetchProbationReviewsAccess(
  userId,
  profileCode = null,
  { force = false, profileHasViewAll = false } = {}
) {
  if (!userId) return Promise.resolve(NO_ACCESS);
  const cacheKey = `${userId}:${profileHasViewAll ? "1" : "0"}`;
  if (!force && cache.has(cacheKey)) return cache.get(cacheKey);
  const p = (async () => {
    try {
      const [roster, hasViewAll] = await Promise.all([
        loadRoster(),
        loadHasViewAll(profileHasViewAll),
      ]);
      const selfCode = roster.find((r) => r?.is_self)?.employee_code;
      const code = selfCode || profileCode || (await loadCallerCode());
      return decideProbationAccess(roster, code, { hasViewAll });
    } catch (err) {
      console.warn("[probation-reviews] access check failed:", err?.message || err);
      // Roster unavailable: HR signer / View All can still be recognised; L1 access fails closed.
      const code = profileCode || (await loadCallerCode().catch(() => null));
      const hasViewAll = await loadHasViewAll(profileHasViewAll).catch(() => Boolean(profileHasViewAll));
      return decideProbationAccess([], code, { hasViewAll });
    }
  })();
  cache.set(cacheKey, p);
  p.then((res) => {
    // Do not pin a failed/empty lookup for the whole session.
    if (!res.canAccess && cache.get(cacheKey) === p) {
      setTimeout(() => cache.get(cacheKey) === p && cache.delete(cacheKey), 60_000);
    }
  });
  return p;
}

export function useProbationReviewsAccess() {
  const { user, userProfile } = useAuth();
  const userId = user?.id || null;
  const profileCode = String(userProfile?.employee_code || "").trim() || null;
  const profileHasViewAll = hasProbationViewAll(userProfile);
  const [state, setState] = useState({ ...NO_ACCESS, loading: Boolean(userId) });

  useEffect(() => {
    if (!userId) {
      setState({ ...NO_ACCESS, loading: false });
      return undefined;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));
    fetchProbationReviewsAccess(userId, profileCode, { profileHasViewAll }).then((res) => {
      if (!cancelled) setState({ ...res, loading: false });
    });
    return () => {
      cancelled = true;
    };
  }, [userId, profileCode, profileHasViewAll]);

  return state;
}
