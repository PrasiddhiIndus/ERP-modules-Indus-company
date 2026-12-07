import { useCallback, useEffect, useMemo, useState } from 'react';
import { FIELD_DEFINITIONS_SELECT, mtEnqErrorMsg, mtEnqTable } from './maintenanceEnquiryApi';

export function useEnquiryFieldDefinitions() {
  const [fields, setFields] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchFields = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data, error: e } = await mtEnqTable('enquiry_field_definitions')
        .select(FIELD_DEFINITIONS_SELECT)
        .order('sort_order', { ascending: true });
      if (e) throw e;
      setFields(data || []);
    } catch (err) {
      setError(mtEnqErrorMsg(err, 'Load enquiry fields'));
      setFields([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchFields();
  }, [fetchFields]);

  // Completed Date is Edit-only — never show it on Add Enquiry.
  const entryFields = useMemo(
    () =>
      fields.filter(
        (f) => f.show_in_entry && f.field_key !== 'serial_number' && f.field_key !== 'completed_on'
      ),
    [fields]
  );

  const databaseFields = useMemo(
    () => fields.filter((f) => f.show_in_database),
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
