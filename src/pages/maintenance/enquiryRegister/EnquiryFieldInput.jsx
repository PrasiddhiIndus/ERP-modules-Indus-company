import React from 'react';
import { MapPin } from 'lucide-react';
import { DateInput } from '../../../components/DateInput';
import { peInput } from './enquiryConstants';
import { resolveDropdownKindKey } from './maintenanceEnquiryApi';
import {
  ASSIGNEE_KIND_KEY,
  assigneeSelectSourceOptions,
  buildAssigneeSelectOptions,
  isAssigneeField,
} from './enquiryAssignee';
import AssigneePersonPicker from './AssigneePersonPicker';

export default function EnquiryFieldInput({
  field,
  value,
  onChange,
  disabled,
  valuesForKindKey,
  valuesForKindId,
  optionsByKindKey,
  assigneeCandidates,
  className = peInput,
}) {
  const kindKey = resolveDropdownKindKey(field);
  const dropdownValues = kindKey
    ? valuesForKindKey?.(kindKey) || []
    : field.dropdown_kind_id
      ? valuesForKindId?.(field.dropdown_kind_id) || []
      : [];

  if (field.field_type === 'dropdown') {
    // Assigned Person: search-by-name picker; stores employee_code, shows name.
    if (isAssigneeField(field, kindKey)) {
      const assigneeOptions = buildAssigneeSelectOptions(
        assigneeSelectSourceOptions(
          assigneeCandidates || [],
          optionsByKindKey?.[ASSIGNEE_KIND_KEY] || []
        ),
        assigneeCandidates || [],
        value
      );
      return (
        <AssigneePersonPicker
          value={value || ''}
          onChange={onChange}
          options={assigneeOptions}
          candidates={assigneeCandidates || []}
          disabled={disabled || field.read_only}
          className={className}
        />
      );
    }

    const current = String(value || '');
    const options =
      current.trim() && !dropdownValues.includes(current) ? [current, ...dropdownValues] : dropdownValues;
    return (
      <select
        className={className}
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled || field.read_only}
      >
        <option value="">Select…</option>
        {options.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    );
  }

  if (field.field_type === 'date') {
    return (
      <DateInput
        className={className}
        value={value ? String(value).slice(0, 10) : ''}
        onChange={onChange}
        disabled={disabled || field.read_only}
        readOnly={field.read_only}
        placeholder="dd/mm/yyyy"
      />
    );
  }

  if (field.field_type === 'textarea') {
    return (
      <textarea
        rows={field.field_key === 'scope_of_work' ? 4 : 2}
        className={className}
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled || field.read_only}
      />
    );
  }

  if (field.field_key === 'location') {
    return (
      <div className="relative">
        <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
        <input
          type="text"
          className={`${className} pl-9`}
          value={value || ''}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled || field.read_only}
        />
      </div>
    );
  }

  const inputType =
    field.field_key === 'email_address' ? 'email' : field.field_key === 'phone_number' ? 'tel' : 'text';

  return (
    <input
      type={inputType}
      className={className}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled || field.read_only}
    />
  );
}
