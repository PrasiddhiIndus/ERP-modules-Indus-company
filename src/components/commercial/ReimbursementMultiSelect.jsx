/**
 * Commercial → Contract Management → Add / Edit PO → Reimbursement: choose any number of options.
 * Selected options show as chips (click × to remove); the dropdown lists every option with a checkbox.
 * Value is a list of option codes (see src/utils/poReimbursement.js for how it is stored).
 */
import React, { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import {
  PO_REIMBURSEMENT_OPTIONS, poReimbursementLabels, parsePoReimbursementTypes, togglePoReimbursementType,
} from "../../utils/poReimbursement";

export default function ReimbursementMultiSelect({ id, value, onChange, disabled = false, className = "" }) {
  const selected = parsePoReimbursementTypes(value);
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = (code) => onChange?.(togglePoReimbursementType(selected, code));
  const labels = poReimbursementLabels(selected);

  return (
    <div ref={rootRef} className={`relative ${className}`} data-reimbursement-multiselect="">
      <button
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        className="flex min-h-[2.375rem] w-full items-center justify-between gap-2 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-left text-sm text-gray-900 focus:border-red-400 focus:outline-none focus:ring-2 focus:ring-red-100 disabled:bg-gray-100 disabled:text-gray-500"
      >
        <span className={`truncate ${selected.length ? "" : "text-gray-400"}`}>
          {selected.length ? `${selected.length} selected` : "Select"}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-gray-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-multiselectable="true"
          className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-auto rounded-md border border-gray-200 bg-white py-1 shadow-lg"
        >
          {PO_REIMBURSEMENT_OPTIONS.map((opt) => {
            const on = selected.includes(opt.value);
            return (
              <li key={opt.value} role="option" aria-selected={on}>
                <button
                  type="button"
                  onClick={() => toggle(opt.value)}
                  className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm hover:bg-gray-50 ${on ? "font-medium text-gray-900" : "text-gray-700"}`}
                >
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? "border-red-600 bg-red-600 text-white" : "border-gray-300 bg-white"}`}>
                    {on ? <Check className="h-3 w-3" /> : null}
                  </span>
                  {opt.label}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {selected.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Selected reimbursements">
          {selected.map((code, i) => (
            <span
              key={code}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 py-0.5 pl-2 pr-1 text-[11px] font-medium text-slate-700"
            >
              {labels[i]}
              {!disabled ? (
                <button
                  type="button"
                  onClick={() => toggle(code)}
                  className="rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  aria-label={`Remove ${labels[i]}`}
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
