import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, Loader2 } from 'lucide-react';
import { Modal } from '../../../components/erpUi';
import { formatDateDdMmYyyy } from '../../../utils/dateDisplay';
import { listEnquiryChangeHistory } from './enquiryEditApi';

function displayValue(v) {
  if (v == null || v === '') return '—';
  return String(v);
}

function fieldLabel(row) {
  if (row?.field_key === 'regret_reason') return 'Reason';
  return row?.label || row?.field_label || row?.field_key || 'Field';
}

function ChangeValues({ oldValue, newValue }) {
  return (
    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-start">
      <p className="min-w-0 break-words whitespace-pre-wrap text-rose-700 line-through">{displayValue(oldValue)}</p>
      <span className="hidden text-gray-400 sm:inline" aria-hidden="true">
        →
      </span>
      <p className="min-w-0 break-words whitespace-pre-wrap text-emerald-700 sm:text-left">
        <span className="mr-1 text-gray-400 sm:hidden">→</span>
        {displayValue(newValue)}
      </p>
    </div>
  );
}

/** History icon + modal of applied field changes (and optional pending diffs). */
export default function EnquiryChangeHistory({
  enquiryId,
  serialNumber,
  pendingChanges,
  hasHistoryHint = false,
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState([]);

  useEffect(() => {
    if (!open || !enquiryId) return;
    let cancelled = false;
    setLoading(true);
    listEnquiryChangeHistory(enquiryId)
      .then((data) => {
        if (!cancelled) setRows(data);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, enquiryId]);

  const pending = Array.isArray(pendingChanges) ? pendingChanges : [];
  const showDot = hasHistoryHint || pending.length > 0;

  const modal = (
    <Modal
      open={open}
      title={`Change history · #${serialNumber ?? ''}`}
      onClose={() => setOpen(false)}
      widthClass="max-w-2xl"
    >
      <div className="space-y-4 px-1 py-1">
        {pending.length > 0 && (
          <section className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3">
            <p className="text-xs font-semibold text-amber-900">Waiting for L1 approval</p>
            <ul className="mt-3 space-y-2">
              {pending.map((c) => (
                <li key={`p-${c.field_key}`} className="rounded-md border border-amber-100 bg-white px-3 py-2 text-xs">
                  <p className="font-semibold text-gray-900 break-words">{fieldLabel(c)}</p>
                  <ChangeValues oldValue={c.old_value} newValue={c.new_value} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {loading ? (
          <div className="flex justify-center py-8 text-gray-400">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : rows.length === 0 && pending.length === 0 ? (
          <p className="py-6 text-center text-sm text-gray-500">No changes recorded yet.</p>
        ) : (
          <ul className="max-h-[min(60vh,32rem)] space-y-2 overflow-y-auto pr-1">
            {rows.map((r) => (
              <li key={r.id} className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-3 text-xs">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                  <p className="min-w-0 font-semibold text-gray-900 break-words">{fieldLabel(r)}</p>
                  <p className="shrink-0 text-[11px] leading-4 text-gray-500">
                    {formatDateDdMmYyyy(r.changed_at)}
                    {r.changed_by_name ? ` · ${r.changed_by_name}` : ''}
                    {r.source === 'approved_request' ? ' · via approval' : ''}
                  </p>
                </div>
                <ChangeValues oldValue={r.old_value} newValue={r.new_value} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="relative shrink-0 rounded p-1 text-slate-600 hover:bg-slate-100"
        title="Change history"
        aria-label="Change history"
      >
        <History className="h-3.5 w-3.5" />
        {showDot && (
          <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-amber-500" />
        )}
      </button>
      {open && typeof document !== 'undefined' ? createPortal(modal, document.body) : null}
    </>
  );
}
