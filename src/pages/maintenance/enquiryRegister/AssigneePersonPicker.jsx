import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { peInput } from './enquiryConstants';
import {
  codeKey,
  filterAssigneeOptionsByName,
  resolveAssigneeDisplayName,
} from './enquiryAssignee';

function findOption(options, raw) {
  const key = codeKey(raw) || String(raw || '').trim().toLowerCase();
  if (!key) return null;
  return (
    (options || []).find((o) => {
      const v = codeKey(o.value) || String(o.value || '').trim().toLowerCase();
      const c = codeKey(o.employee_code);
      return v === key || (c && c === key);
    }) || null
  );
}

/**
 * Assigned Person: type-to-filter employee names; stores employee_code on select.
 */
export default function AssigneePersonPicker({
  value = '',
  onChange,
  options = [],
  candidates = [],
  disabled = false,
  className = peInput,
}) {
  const listId = useId();
  const rootRef = useRef(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);

  const selectedLabel = useMemo(() => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const fromOpts = findOption(options, raw);
    if (fromOpts?.label) return fromOpts.label;
    return resolveAssigneeDisplayName(raw, [...(candidates || []), ...(options || [])]) || raw;
  }, [value, options, candidates]);

  const selectedCode = useMemo(() => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const fromOpts = findOption(options, raw);
    return fromOpts?.employee_code || (/^\d+$/.test(raw) ? raw : '');
  }, [value, options]);

  const matches = useMemo(
    () => filterAssigneeOptionsByName(options, query),
    [options, query]
  );

  const trimmedQuery = query.trim();
  const showPanel = open && !disabled;

  useEffect(() => {
    const onDoc = (e) => {
      if (!rootRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const pick = (opt) => {
    onChange?.(String(opt.value || '').trim());
    setQuery('');
    setOpen(false);
  };

  const clearSelection = () => {
    onChange?.('');
    setQuery('');
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative">
      {selectedLabel ? (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-slate-900">{selectedLabel}</p>
            {selectedCode ? (
              <p className="truncate text-[11px] text-slate-500">Code {selectedCode}</p>
            ) : null}
          </div>
          {!disabled ? (
            <button
              type="button"
              onClick={clearSelection}
              className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
              title="Clear Assigned Person"
              aria-label="Clear Assigned Person"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      ) : null}

      <label className="relative block">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          autoComplete="off"
          disabled={disabled}
          className={`${className} pl-9`}
          value={query}
          placeholder={selectedLabel ? 'Search to change…' : 'Search employee by name…'}
          aria-autocomplete="list"
          aria-expanded={showPanel}
          aria-controls={listId}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
        />
      </label>

      {showPanel ? (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 z-[60] mt-1 max-h-56 overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
        >
          {!trimmedQuery ? (
            <li className="px-3 py-3 text-center text-sm text-slate-500">
              Type a name to find an employee.
            </li>
          ) : matches.length === 0 ? (
            <li className="px-3 py-3 text-center text-sm text-slate-500">
              No employees match that name.
            </li>
          ) : (
            matches.map((opt) => (
              <li key={opt.value} role="option">
                <button
                  type="button"
                  className="flex w-full flex-col gap-0.5 px-3 py-2 text-left text-sm hover:bg-blue-50"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(opt);
                  }}
                >
                  <span className="font-medium text-slate-900">{opt.label}</span>
                  {opt.employee_code ? (
                    <span className="text-[11px] text-slate-500">Code {opt.employee_code}</span>
                  ) : null}
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
