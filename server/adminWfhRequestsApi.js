import { createClient } from '@supabase/supabase-js';

const WFH_FETCH_CAP = 2000;
const INDUS_ONE = 'indus_one';

/**
 * Fetch WFH request rows for the ERP Leave/WFH Approvals inbox (bypasses RLS via service_role).
 * Read-only — approve/reject remains in Indus One.
 * Requires GRANT SELECT ON indus_one.wfh_requests TO service_role
 * (see migration 20261202170000_wfh_requests_erp_inbox_select.sql).
 */
export async function fetchAllWfhInboxTables({ getSupabaseUrl, getServiceKey }) {
  const url = typeof getSupabaseUrl === 'function' ? getSupabaseUrl() : getSupabaseUrl;
  const key = typeof getServiceKey === 'function' ? getServiceKey() : getServiceKey;
  if (!url || !key) {
    const err = new Error(
      'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (.env.server). Cannot load WFH requests.'
    );
    err.status = 503;
    throw err;
  }

  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const res = await client
    .schema(INDUS_ONE)
    .from('wfh_requests')
    .select('*')
    .order('submitted_at', { ascending: false })
    .range(0, WFH_FETCH_CAP - 1);

  if (res.error) {
    const err = new Error(
      res.error.message ||
        'Failed to load WFH requests. Grant SELECT on indus_one.wfh_requests to service_role.'
    );
    err.status = 502;
    err.details = res.error;
    throw err;
  }

  return {
    rows: res.data || [],
    warnings: { wfh_requests: null },
  };
}
