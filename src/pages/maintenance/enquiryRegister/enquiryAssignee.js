/**
 * Assigned Person: store Employee Master employee_code, display full_name.
 * Legacy rows may still hold a free-text name until remapped by migration.
 */

export const ASSIGNEE_KIND_KEY = 'assigned_to_person';

export function codeKey(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  return /^\d+$/.test(s) ? String(Number(s)) : s.toLowerCase();
}

export function nameKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/** Normalize Employee Master rows from enquiry_assignee_names(). */
export function normalizeAssigneeCandidates(rows = []) {
  const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
  const seen = new Set();
  const out = [];
  for (const row of list) {
    const full_name = String(row?.full_name || '').trim();
    if (!full_name) continue;
    const employee_code = String(row?.employee_code || '').trim();
    const key = employee_code ? codeKey(employee_code) : nameKey(full_name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ full_name, employee_code });
  }
  return out;
}

/**
 * Resolve a stored assigned_to_person value (code or legacy name) to a display name.
 * `candidates` may be Employee Master rows ({ full_name, employee_code }) and/or
 * select options ({ label, value, employee_code }).
 */
export function resolveAssigneeDisplayName(stored, candidates = []) {
  const raw = String(stored || '').trim();
  if (!raw) return '';
  const byCode = codeKey(raw);
  const byName = nameKey(raw);
  for (const emp of candidates || []) {
    const code = String(emp?.employee_code || emp?.value || '').trim();
    const fullName = String(emp?.full_name || emp?.label || '').trim();
    if (code && codeKey(code) === byCode) return fullName || raw;
    if (fullName && nameKey(fullName) === byName) return fullName;
  }
  return raw;
}

/** True when this field is Assigned Person (by field_key or linked dropdown kind). */
export function isAssigneeField(field, kindKey = null) {
  if (field?.field_key === ASSIGNEE_KIND_KEY) return true;
  return kindKey === ASSIGNEE_KIND_KEY;
}

/** Prefer employee_code for storage; fall back to name when code is missing. */
export function assigneeOptionValue(emp) {
  const code = String(emp?.employee_code || '').trim();
  if (code) return code;
  return String(emp?.full_name || '').trim();
}

/**
 * Source rows for the Assigned Person <select>.
 * Prefer the full Employee Master candidate list so Entry is not limited to ticked options.
 * Falls back to saved dropdown options when the RPC is unavailable.
 */
export function assigneeSelectSourceOptions(candidates = [], checkedOptions = []) {
  if ((candidates || []).length) {
    return candidates.map((emp) => ({
      value: assigneeOptionValue(emp),
      label: emp.full_name,
      employee_code: emp.employee_code || '',
    }));
  }
  return checkedOptions || [];
}

/**
 * Build select options for Assigned Person: value = employee_code (or legacy text), label = name.
 * Includes the current stored value when it is no longer in the active list.
 * Pass assigneeSelectSourceOptions(candidates, checked) as `sourceOptions` to list all eligible employees.
 */
export function buildAssigneeSelectOptions(sourceOptions = [], candidates = [], currentValue = '') {
  const byCode = new Map();
  for (const emp of candidates || []) {
    const code = String(emp.employee_code || '').trim();
    if (code) byCode.set(codeKey(code), emp);
    if (emp.full_name) byCode.set(nameKey(emp.full_name), emp);
  }

  const seen = new Set();
  const options = [];

  for (const opt of sourceOptions || []) {
    const value = String(opt.value || opt.employee_code || '').trim();
    if (!value) continue;
    const key = codeKey(value) || nameKey(value) || nameKey(opt.label);
    if (seen.has(key)) continue;
    seen.add(key);
    const emp =
      byCode.get(codeKey(value)) ||
      byCode.get(nameKey(value)) ||
      byCode.get(nameKey(opt.label));
    options.push({
      value: emp ? assigneeOptionValue(emp) : value,
      label:
        emp?.full_name ||
        String(opt.label || '').trim() ||
        resolveAssigneeDisplayName(value, candidates) ||
        value,
      employee_code: emp?.employee_code || (byCode.has(codeKey(value)) ? value : ''),
    });
  }

  const current = String(currentValue || '').trim();
  if (current) {
    const key = codeKey(current) || nameKey(current);
    if (!seen.has(key)) {
      options.unshift({
        value: current,
        label: resolveAssigneeDisplayName(current, candidates) || current,
        employee_code: byCode.get(codeKey(current))?.employee_code || '',
      });
    }
  }

  return options.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}

/**
 * Case-insensitive partial match on employee display name.
 * Empty / whitespace query → no rows (user must type to search).
 */
export function filterAssigneeOptionsByName(options = [], query = '') {
  const q = String(query || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!q) return [];
  return (options || []).filter((opt) => {
    const label = String(opt?.label || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    return label.includes(q);
  });
}
