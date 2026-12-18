import { useCallback, useEffect, useMemo, useState } from 'react';
import { projectsErrorMsg, projectsTable } from '../../../services/projectsApi';

export function useEnquiryFieldDefinitions() {
  const [fields, setFields] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchFields = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data, error: e } = await projectsTable('enquiry_field_definitions')
        .select(
          `
          *,
          enquiry_dropdown_kinds ( id, kind_key, label )
        `
        )
        .order('sort_order', { ascending: true });
      if (e) throw e;
      setFields(data || []);
    } catch (err) {
      setError(projectsErrorMsg(err, 'Load enquiry fields'));
      setFields([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchFields();
  }, [fetchFields]);

  // Completed Date is Edit-only. Current Status is on Add so Regret can be chosen there.
  // Reason is entered only when status is Regret, and it is not a register column.
  const entryFields = useMemo(
    () =>
      fields.filter(
        (f) =>
          f.field_key !== 'serial_number' &&
          f.field_key !== 'completed_on' &&
          f.field_key !== 'regret_reason' &&
          (f.show_in_entry || f.field_key === 'current_status')
      ),
    [fields]
  );

  const databaseFields = useMemo(
    () => fields.filter((f) => f.show_in_database && f.field_key !== 'regret_reason'),
    [fields]
  );

  const fieldsBySection = useMemo(() => {
    const groups = {};
    for (const f of entryFields) {
      const sec = f.section || 'main';
      if (!groups[sec]) groups[sec] = [];
      groups[sec].push(f);
    }
    return groups;
  }, [entryFields]);

  return {
    fields,
    entryFields,
    databaseFields,
    fieldsBySection,
    loading,
    error,
    fetchFields,
  };
}
