/**
 * Restore Employee Master departments wiped to "Staff" (or other PF-sheet labels)
 * using admin_ifsp_employee_master_field_history old_value.
 */

import { supabase } from "./supabase";
import { EMPLOYEE_MASTER_HISTORY_TABLE } from "../pages/admin/employeeMaster/employeeMasterHistory";
import { EMPLOYEE_MASTER_TABLE } from "../modules/payroll/integrations";

/** Labels from the PF/ESIC sheet Column A that are not ERP departments. */
export const PF_SHEET_DEPARTMENT_LABELS = new Set([
  "staff",
  "director",
  "project",
  "maintanence",
  "maintenance",
  "repair and maintanence",
  "repair and maintenance",
  "dahej office",
  "factory onroll",
  "factory ftc",
  "projects ftc",
  "m&m ftc",
]);

function isPfSheetDepartmentLabel(value) {
  const key = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  return Boolean(key) && PF_SHEET_DEPARTMENT_LABELS.has(key);
}

/**
 * Latest history row per employee where department was changed TO a PF-sheet label
 * (e.g. Staff), with a usable previous value.
 */
export async function fetchDepartmentRestoreCandidates({
  wipedLabels = [...PF_SHEET_DEPARTMENT_LABELS],
} = {}) {
  const labelSet = new Set(
    (wipedLabels || []).map((v) => String(v).trim().toLowerCase()).filter(Boolean)
  );
  const byEmp = new Map();
  const page = 1000;

  for (let from = 0; from < 100_000; from += page) {
    const { data, error } = await supabase
      .from(EMPLOYEE_MASTER_HISTORY_TABLE)
      .select("id, employee_master_id, field_key, old_value, new_value, changed_at")
      .eq("field_key", "department")
      .order("changed_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + page - 1);
    if (error) throw error;
    const batch = data || [];
    if (!batch.length) break;

    for (const row of batch) {
      const empId = String(row.employee_master_id ?? "");
      if (!empId || byEmp.has(empId)) continue;
      const next = String(row.new_value ?? "").trim().toLowerCase();
      const prev = String(row.old_value ?? "").trim();
      if (!labelSet.has(next)) continue;
      if (!prev || isPfSheetDepartmentLabel(prev)) continue;
      byEmp.set(empId, {
        employee_master_id: row.employee_master_id,
        old_value: prev,
        new_value: String(row.new_value ?? "").trim(),
        changed_at: row.changed_at,
        history_id: row.id,
      });
    }
    if (batch.length < page) break;
  }

  return [...byEmp.values()];
}

/**
 * Revert department on master rows that still show a PF-sheet label (Staff, …)
 * back to the previous value from field history.
 */
export async function restoreDepartmentsWipedByPfSheetImport(options = {}) {
  const candidates = await fetchDepartmentRestoreCandidates(options);
  if (!candidates.length) {
    return {
      restored: 0,
      skipped: 0,
      failed: [],
      message: "No department history found to restore (nothing changed from Staff / PF labels).",
      candidates: [],
    };
  }

  const ids = candidates.map((c) => c.employee_master_id);
  const currentById = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .select("id, employee_code, department")
      .in("id", chunk);
    if (error) throw error;
    for (const row of data || []) currentById.set(String(row.id), row);
  }

  let restored = 0;
  let skipped = 0;
  const failed = [];
  const sample = [];

  for (const cand of candidates) {
    const cur = currentById.get(String(cand.employee_master_id));
    if (!cur) {
      skipped += 1;
      continue;
    }
    // Only restore if still showing a PF-sheet label (avoid undoing a later manual fix).
    if (!isPfSheetDepartmentLabel(cur.department)) {
      skipped += 1;
      continue;
    }
    if (String(cur.department || "").trim() === cand.old_value) {
      skipped += 1;
      continue;
    }

    const { error } = await supabase
      .from(EMPLOYEE_MASTER_TABLE)
      .update({
        department: cand.old_value,
        updated_at: new Date().toISOString(),
      })
      .eq("id", cand.employee_master_id);

    if (error) {
      failed.push(String(cur.employee_code || cand.employee_master_id));
      continue;
    }
    restored += 1;
    if (sample.length < 8) {
      sample.push(`${cur.employee_code || cand.employee_master_id}: ${cand.new_value} → ${cand.old_value}`);
    }
  }

  const parts = [`${restored} department${restored === 1 ? "" : "s"} restored`];
  if (skipped) parts.push(`${skipped} skipped`);
  if (failed.length) {
    parts.push(
      `${failed.length} failed (${failed.slice(0, 5).join(", ")}${failed.length > 5 ? "…" : ""})`
    );
  }
  if (sample.length) parts.push(`e.g. ${sample.join("; ")}`);

  return {
    restored,
    skipped,
    failed,
    message: parts.join(" · "),
    candidates,
  };
}
