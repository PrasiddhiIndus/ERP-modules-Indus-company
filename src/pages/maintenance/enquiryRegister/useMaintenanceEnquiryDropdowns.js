import { useCallback, useEffect, useMemo, useState } from 'react';
import { mtEnqErrorMsg, mtEnqRpc, mtEnqTable } from './maintenanceEnquiryApi';
import {
  ASSIGNEE_KIND_KEY,
  assigneeOptionValue,
  codeKey,
  nameKey,
  normalizeAssigneeCandidates,
} from './enquiryAssignee';

export { ASSIGNEE_KIND_KEY };

const ASSIGNEE_RPC_PAGE_SIZE = 1000;

/**
 * Active Maintenance / Maintenance-FTC / M&M employees from Employee Master.
 * Pages through the RPC so PostgREST max_rows cannot silently drop people.
 * Returns null when the RPC is unavailable.
 */
async function fetchAssigneeCandidates() {
  try {
    const all = [];
    let from = 0;
    for (;;) {
      const { data, error } = await mtEnqRpc('enquiry_assignee_names').range(
        from,
        from + ASSIGNEE_RPC_PAGE_SIZE - 1
      );
      if (error) throw error;
      const chunk = Array.isArray(data) ? data : data ? [data] : [];
      all.push(...chunk);
      if (chunk.length < ASSIGNEE_RPC_PAGE_SIZE) break;
      from += ASSIGNEE_RPC_PAGE_SIZE;
    }
    return normalizeAssigneeCandidates(all);
  } catch (err) {
    console.warn('Assigned Person: Employee Master list unavailable.', err);
    return null;
  }
}

export function useMaintenanceEnquiryDropdowns() {
  const [kinds, setKinds] = useState([]);
  const [assigneeCandidates, setAssigneeCandidates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchDropdowns = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data: kindsData, error: kindsErr } = await mtEnqTable('enquiry_dropdown_kinds')
        .select('*')
        .order('sort_order', { ascending: true });
      if (kindsErr) throw kindsErr;

      const { data: optionsData, error: optionsErr } = await mtEnqTable('enquiry_dropdown_options')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('value', { ascending: true });
      if (optionsErr) throw optionsErr;

      const candidates = await fetchAssigneeCandidates();
      if (candidates) setAssigneeCandidates(candidates);

      const optionsByKindId = {};
      for (const opt of optionsData || []) {
        if (!optionsByKindId[opt.kind_id]) optionsByKindId[opt.kind_id] = [];
        optionsByKindId[opt.kind_id].push(opt);
      }

      // Non-assignee forms use checked options. Assigned Person Entry uses full candidates.
      setKinds(
        (kindsData || []).map((k) => ({
          ...k,
          options: optionsByKindId[k.id] || [],
        }))
      );
    } catch (err) {
      setError(mtEnqErrorMsg(err, 'Load enquiry dropdowns'));
      setKinds([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDropdowns();
  }, [fetchDropdowns]);

  const assigneeLookup = useMemo(() => {
    const byCode = new Map();
    const byName = new Map();
    for (const emp of assigneeCandidates || []) {
      if (emp.employee_code) byCode.set(codeKey(emp.employee_code), emp);
      if (emp.full_name) byName.set(nameKey(emp.full_name), emp);
    }
    return { byCode, byName };
  }, [assigneeCandidates]);

  const optionsByKindKey = useMemo(() => {
    const map = {};
    for (const k of kinds) {
      let opts = k.options || [];
      // Assigned Person: only Maintenance-department employees (drop manual leftovers).
      if (k.kind_key === ASSIGNEE_KIND_KEY && (assigneeCandidates || []).length) {
        opts = opts
          .map((o) => {
            const raw = String(o.value || '').trim();
            const emp =
              assigneeLookup.byCode.get(codeKey(raw)) || assigneeLookup.byName.get(nameKey(raw));
            if (!emp) return null;
            return { ...o, value: assigneeOptionValue(emp), employee_code: emp.employee_code, label: emp.full_name };
          })
          .filter(Boolean);
      }
      map[k.kind_key] = opts;
    }
    return map;
  }, [kinds, assigneeCandidates, assigneeLookup]);

  const valuesForKindKey = useCallback(
    (kindKey) => (optionsByKindKey[kindKey] || []).map((o) => o.value),
    [optionsByKindKey]
  );

  const valuesForKindId = useCallback(
    (kindId) => {
      const k = kinds.find((x) => x.id === kindId);
      if (!k) return [];
      return (optionsByKindKey[k.kind_key] || []).map((o) => o.value);
    },
    [kinds, optionsByKindKey]
  );

  return {
    kinds,
    setKinds,
    assigneeCandidates,
    optionsByKindKey,
    valuesForKindKey,
    valuesForKindId,
    loading,
    error,
    fetchDropdowns,
    setError,
  };
}
