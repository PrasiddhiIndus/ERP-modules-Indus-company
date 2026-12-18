/**
 * Match Leave / LWP / WFH approval rows to Employee Master people who are Active.
 * Prefer employee_master_id, then user_id, then employee_code so a reused code
 * does not bring back a leaver's request.
 */
import { supabase as defaultClient } from "./supabase";
import { EMPLOYEE_MASTER_TABLE, normalizeAttendanceEmpCode } from "./attendanceDaily";

const PAGE = 1000;

function addMasterId(set, id) {
  if (id == null || id === "") return;
  set.add(id);
  set.add(String(id));
  const n = Number(id);
  if (Number.isFinite(n)) set.add(n);
}

let inflight = null;

export async function fetchActiveEmployeeRequestKeys(client = defaultClient) {
  if (client === defaultClient && inflight) return inflight;

  const load = (async () => {
    const masterIds = new Set();
    const userIds = new Set();
    const employeeCodes = new Set();
    let from = 0;
    while (true) {
      const { data, error } = await client
        .from(EMPLOYEE_MASTER_TABLE)
        .select("id, user_id, employee_code, employee_id")
        .eq("status", "Active")
        .range(from, from + PAGE - 1);
      if (error) throw error;
      const rows = data || [];
      for (const row of rows) {
        addMasterId(masterIds, row.id);
        if (row.user_id) userIds.add(row.user_id);
        for (const raw of [row.employee_code, row.employee_id]) {
          const code = normalizeAttendanceEmpCode(raw);
          if (code) employeeCodes.add(code);
        }
      }
      if (rows.length < PAGE) break;
      from += PAGE;
    }
    return { masterIds, userIds, employeeCodes };
  })();

  if (client !== defaultClient) return load;

  inflight = load.finally(() => {
    inflight = null;
  });
  return inflight;
}

export function requestBelongsToActiveEmployee(row, keys) {
  if (!row || !keys) return false;
  if (row.employee_master_id != null && row.employee_master_id !== "") {
    return keys.masterIds.has(row.employee_master_id);
  }
  if (row.user_id) return keys.userIds.has(row.user_id);
  const code = normalizeAttendanceEmpCode(row.employee_code);
  return Boolean(code && keys.employeeCodes.has(code));
}

export function filterRequestsToActiveEmployees(rows, keys) {
  return (rows || []).filter((row) => requestBelongsToActiveEmployee(row, keys));
}
