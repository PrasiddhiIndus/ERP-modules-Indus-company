import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { readCommercialDashboardView } from '../commercial/commercialDashboardNav';
import { Plus, Search, Pencil, Trash2, History, ChevronLeft, ChevronRight, Paperclip, Eye, Share2, Link2, Download } from 'lucide-react';
import { useBilling } from '../../contexts/BillingContext';
import { useAuth } from '../../contexts/AuthContext';
import { formatDateDdMmYyyy, formatDateTimeDdMmYyyy, normalizeToIsoDate } from "../../utils/dateDisplay";
import { isValidDateInputValue, normalizeDateInputValue } from '../../utils/dateInput';
import {
  COMMERCIAL_MODULE_MANPOWER_TRAINING,
  isCommercialModuleMarker,
} from '../../constants/commercialModuleType';
import {
  PO_BASIS_WITH_PO,
  PO_BASIS_WITHOUT_PO,
  buildWithoutPoDummyIds,
  resolveBillingPoBasis,
  isPoWithoutPoBilling,
} from '../../constants/poBasis';
import { buildCommercialClientProfiles } from '../../utils/commercialClientProfiles';
import { newUuid } from '../../utils/newUuid';
import {
  buildRenewalCyclesForNewSiteOcPo,
  collectSiteOcPoNumberHistory,
  COMMERCIAL_PO_STATUS_SUPERSEDED,
  findCommercialPoSaveConflict,
  getLatestPoForSiteOc,
  getPosForSiteOc,
} from '../../utils/commercialPoSaveValidation';
import {
  buildContactHistoryLogForSave,
} from '../../utils/commercialContactHistory';
import ClientLegalNameAutocomplete from '../../components/commercial/ClientLegalNameAutocomplete';
import PoClientPincodeFields from '../../components/PoClientPincodeFields';
import FormDateInput from "../../components/FormDateInput";
import {
  COMMERCIAL_PO_LINES,
  CREW_ITEM_MANPOWER,
  CREW_ITEM_TENDER,
  commercialPoDepartmentLabel,
  commercialPoLineFromOcSegment,
  crewItemType,
  crewRowTotal,
  isFireTenderWithCrewLine,
  commercialPoManpowerRowsHaveContent,
  commercialPoRateSaveFields,
  commercialPoRatesAreBlankPlaceholder,
  fetchRateRowsFromDetailRows,
  loadManpowerDetailRow,
  persistManpowerDetailRows,
  restorePoLineItemsForEdit,
} from '../../utils/poManpowerTenderDetails';
import FinanceOcDetailsFields, {
  financeOcNote,
  financeOcValues,
  resolveCommercialOcNo,
  useFinanceOcDetails,
  useFinanceOcDetailsMap,
} from '../../components/commercial/FinanceOcDetails';
import PoWoSignaturePanel from './poWorkflow/PoWoSignaturePanel';
import { CommercialOcNoCell } from './poWorkflow/CommercialOcNoCell';
import ReimbursementMultiSelect from '../../components/commercial/ReimbursementMultiSelect';
import {
  parsePoReimbursementTypes,
  poReimbursementHasOther,
  poReimbursementLabel,
  serializePoReimbursementTypes,
} from '../../utils/poReimbursement';
import { listPoWfStatus, poWfErrorMessage, submitPoWf } from './poWorkflow/poWfApi';

import {
  deriveBillToShipToPinSameForPoEntry,
  normalizePoPincode,
  shipToPincodeForPoSave,
} from '../../utils/poPincodeFields';
import {
  getCommercialPoActorDisplayName,
  PO_APPROVAL_STATUS as APPROVAL_STATUS,
} from '../../utils/commercialPoApproval';
import {
  canContinueCommercialPoDraft,
  commercialPoListStatusKey,
  draftSaveHistoryEntry,
  isCommercialPoDraft,
} from '../../utils/commercialPoDraft';
import { createCommercialPoShareLink, viewCommercialPoR2File, downloadCommercialPoR2File } from '../../lib/commercialPoR2';
import {
  PO_ENTRY_FIELD,
  canEditPoEntryField,
  applyPoEntryFieldAclOnSave,
  filterClientSnapshotByPoEntryAcl,
  poEntryAclDepartmentLabel,
} from '../../utils/poEntryFieldPermissions';

import { toast } from "../../lib/toast";
import { PageTaskHeader, PageShell, PrimaryButton } from "../../components/erpUi";
import { confirmDialog, promptDialog } from "../../lib/dialog";

/** Add/Edit PO/WO modal — 12-column grid; size fields by span, not leftover stretch. */
const PO_FORM_SECTION = 'bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm';
const PO_FORM_SECTION_TITLE = 'text-sm font-semibold text-gray-900 mb-3';
const PO_FORM_GRID = 'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-12 gap-x-4 gap-y-3.5';
const PO_SPAN = {
  full: 'sm:col-span-2 xl:col-span-12',
  half: 'sm:col-span-1 xl:col-span-6',
  third: 'sm:col-span-1 xl:col-span-4',
  quarter: 'sm:col-span-1 xl:col-span-3',
  sixth: 'sm:col-span-1 xl:col-span-2',
  /** Legal name / medium text */
  mid: 'sm:col-span-1 xl:col-span-3',
  /** Billing address */
  address: 'sm:col-span-2 xl:col-span-4',
  /** Pincode / SEZ / qty-like */
  narrow: 'sm:col-span-1 xl:col-span-2',
  /** Location beside pincode */
  location: 'sm:col-span-1 xl:col-span-3',
};
const PO_FORM_HINT = 'text-[11px] text-gray-500 mt-1 leading-snug';
const PO_INPUT = 'w-full border border-gray-300 rounded-lg px-3 py-2 bg-white';
const PO_INPUT_MUTED = 'w-full border border-gray-200 rounded-lg px-3 py-2 bg-gray-100 text-gray-600 cursor-not-allowed';
const PO_TABLE_NUM = 'border border-gray-300 rounded px-2 py-1 w-full';
const PO_TABLE_RATE = 'border border-gray-300 rounded px-2 py-1 w-full';

function formatPoCurrency(value) {
  if (value === '' || value == null || Number.isNaN(Number(value))) return '–';
  return `₹${Number(value).toLocaleString('en-IN')}`;
}

function normalizeDutyPatternValue(raw) {
  const s = String(raw || '').trim();
  return DUTY_PATTERN_LEGACY_ALIASES[s] || s;
}

function resolvePoDutyPatternLabel(po) {
  const custom = String(po?.customDutyPattern || po?.custom_duty_pattern || '').trim();
  const pattern = normalizeDutyPatternValue(po?.dutyPattern || po?.duty_pattern || '');
  if (custom) return custom;
  return pattern || '–';
}

function PoViewField({ label, value, className = 'text-sm font-medium text-gray-900', wide = false }) {
  return (
    <div className={wide ? 'sm:col-span-2 lg:col-span-3' : undefined}>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{label}</dt>
      <dd className={`mt-1 leading-snug break-words ${className}`}>
        {value != null && String(value).trim() !== '' ? value : '–'}
      </dd>
    </div>
  );
}

function PoViewSection({ title, children }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
      <div className="border-b border-gray-100 bg-slate-50/80 px-4 py-2.5 sm:px-5">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600">{title}</h4>
      </div>
      <div className="px-4 py-3.5 sm:px-5 sm:py-4">{children}</div>
    </section>
  );
}

function PoViewDocumentList({ title, files }) {
  const list = Array.isArray(files) ? files.filter((f) => f?.name || f?.path) : [];
  const [busyKey, setBusyKey] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  const resolveShareUrl = async (file) => {
    if (!file?.path) throw new Error('File path missing.');
    return createCommercialPoShareLink(file.path);
  };

  const viewFile = async (file, key) => {
    if (!file?.path) return;
    setBusyKey(key);
    try {
      await viewCommercialPoR2File(file.path);
    } catch (err) {
      toast.warning(err?.message || 'Could not open file.');
    } finally {
      setBusyKey('');
    }
  };

  const downloadFile = async (file, key) => {
    if (!file?.path) return;
    setBusyKey(key);
    try {
      await downloadCommercialPoR2File(file.path, file.name);
    } catch (err) {
      toast.warning(err?.message || 'Could not download file.');
    } finally {
      setBusyKey('');
    }
  };

  const copyLink = async (file, key) => {
    if (!file?.path) return;
    setBusyKey(key);
    try {
      const url = await resolveShareUrl(file);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = document.createElement('textarea');
        ta.value = url;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2000);
    } catch (err) {
      toast.warning(err?.message || 'Could not copy link.');
    } finally {
      setBusyKey('');
    }
  };

  const shareLink = async (file, key) => {
    if (!file?.path) return;
    setBusyKey(key);
    try {
      const url = await resolveShareUrl(file);
      const name = file.name || 'PO document';
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: name, text: name, url });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2000);
      } else {
        await promptDialog({ title: 'Copy link', label: 'Copy this link:', defaultValue: url, readOnly: true, confirmLabel: 'Done' });
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      toast.warning(err?.message || 'Could not share link.');
    } finally {
      setBusyKey('');
    }
  };

  return (
    <div className="min-w-0 rounded-lg border border-gray-200 bg-slate-50/60 p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-600 mb-2">{title}</p>
      {list.length === 0 ? (
        <p className="text-sm text-gray-400">No files attached.</p>
      ) : (
        <ul className="space-y-2">
          {list.map((file, i) => {
            const key = file.key || file.path || `${title}-${i}`;
            const busy = busyKey === key;
            const copied = copiedKey === key;
            return (
              <li
                key={key}
                className="min-w-0 rounded-lg border border-gray-200 bg-white px-2.5 py-2 shadow-sm"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-gray-500 mt-0.5" />
                  <p className="min-w-0 flex-1 text-sm text-gray-800 break-all leading-snug" title={file.name}>
                    {file.name || 'Attachment'}
                  </p>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => viewFile(file, key)}
                    disabled={!file.path || busy}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                    title="View file"
                  >
                    <Eye className="h-3 w-3" />
                    View
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadFile(file, key)}
                    disabled={!file.path || busy}
                    className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                    title="Download file"
                  >
                    <Download className="h-3 w-3" />
                    Download
                  </button>
                  <button
                    type="button"
                    onClick={() => copyLink(file, key)}
                    disabled={!file.path || busy}
                    className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-gray-50 px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"
                    title="Copy short link (valid 24 hours)"
                  >
                    <Link2 className="h-3 w-3" />
                    {copied ? 'Copied' : 'Copy link'}
                  </button>
                  <button
                    type="button"
                    onClick={() => shareLink(file, key)}
                    disabled={!file.path || busy}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                    title="Share short link (valid 24 hours)"
                  >
                    <Share2 className="h-3 w-3" />
                    Share
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const VERTICALS = COMMERCIAL_PO_LINES;
const DUTY_PATTERN_CUSTOM = 'Custom';
const DUTY_PATTERN_OPTIONS = [
  '8 hr -30/31',
  '8 hr-26/27',
  '12 hr -30/31',
  '12 hr 26/27',
  '8 hr - 30/31 (G-Shift)',
  '8 hr - 26/27 (G-Shift)',
  '12 hr- 30/31 (G-Shift)',
  '12 hr - 26/27 (G-Shift)',
  DUTY_PATTERN_CUSTOM,
];
const DUTY_PATTERN_LEGACY_ALIASES = {
  '8 hr - 27/27 (G-Shift)': '8 hr - 26/27 (G-Shift)',
  '12 hr - 27/27 (G-Shift)': '12 hr - 26/27 (G-Shift)',
};
const RELIEVER_SCOPE_OPTIONS = [
  'In IFSPL scope',
  'Inclusive In-Strength',
];
const ACCOMMODATION_TRANSPORT_SCOPE_OPTIONS = [
  'In IFSPL Scope',
  'In Client Scope',
  'Not Applicable',
];

function normalizeRelieverScopeValue(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/inclusive\s*in[\s-]*strength/i.test(s)) return 'Inclusive In-Strength';
  return s;
}

function normalizeAccommodationTransportScopeValue(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^in\s+ifspl\s+scope$/i.test(s)) return 'In IFSPL Scope';
  if (/^in\s+client\s+scope$/i.test(s)) return 'In Client Scope';
  if (/^not\s+applicable$/i.test(s)) return 'Not Applicable';
  // Legacy value removed from Accommodation / Transportation.
  if (/inclusive\s*in[\s-]*strength/i.test(s)) return '';
  return s;
}
const emptyManpowerDetailRow = () => ({
  designation: '',
  noOfManpower: '',
  dutyPattern: '',
  customDutyPattern: '',
  itemType: CREW_ITEM_MANPOWER,
});
const emptyRateCategoryRow = () => ({
  description: '',
  hsnSac: '',
  materialCode: '',
  qty: '',
  rate: '',
  penalty: '',
  rateEscalation1: '',
  rateEscalation2: '',
  rateEscalation3: '',
  rateEscalation4: '',
});

// Reimbursement options on Manpower PO / Financials (multi-select): src/utils/poReimbursement.js.

/** Max Rate Escalation columns shown in PO Entry when Price Escalation = Yes. */
const RATE_ESCALATION_MAX = 4;

function clampRateEscalationCount(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 1;
  return Math.min(RATE_ESCALATION_MAX, Math.max(1, Math.round(n)));
}

function optionalEscalationAmount(raw) {
  if (raw === '' || raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function readRateEscalationField(row, index) {
  const camel = row?.[`rateEscalation${index}`];
  if (camel !== undefined && camel !== null && camel !== '') return camel;
  const snake = row?.[`rate_escalation_${index}`];
  if (snake !== undefined && snake !== null && snake !== '') return snake;
  return '';
}

/** Fetch Rate per Category Description and Qty from Manpower or Manpower/Tender details. Other rate fields stay editable. */
function syncRateRowsFromDetails(ratePerCategory, manpowerDetails) {
  return fetchRateRowsFromDetailRows(ratePerCategory, manpowerDetails, emptyRateCategoryRow);
}
const BILLING_TYPES = ['Per Day', 'Monthly', 'Lump Sum', 'Custom Calculator'];
const MANPOWER_BILLING_TYPE_FILTERS = [
  { value: 'Per Day', label: 'Daily' },
  { value: 'Monthly', label: 'Monthly' },
  { value: 'Lump Sum', label: 'Lump Sum' },
  { value: 'Custom Calculator', label: 'Custom Calculator' },
];
const ALLOWED_MANPOWER_PO_TYPES = new Set(BILLING_TYPES);
const MT_PAYMENT_TERMS_OPTIONS = ['Immediate', '15 Days', '30 Days', '45 Days', '60 Days'];
const CUSTOM_MT_PAYMENT_TERM = 'Other (manual)';
const PAGE_SIZE = 10;

/**
 * Add calendar months, clamping to the last day of the target month
 * (e.g. 31 Jan + 1 month → 28/29 Feb; 29 Feb + 12 months → 28 Feb).
 */
function addCalendarMonths(date, months) {
  const monthIndex = date.getMonth() + months;
  const lastDay = new Date(date.getFullYear(), monthIndex + 1, 0).getDate();
  return new Date(date.getFullYear(), monthIndex, Math.min(date.getDate(), lastDay));
}

/** Parse PO date fields to a local calendar Date (avoids UTC/ISO datetime parse bugs). */
function parsePoLocalDate(value) {
  const iso = normalizeToIsoDate(value);
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

/**
 * Exact calendar-month count from `from` to `to` when `to` is an N-month
 * anniversary of `from`. Returns null when not an exact anniversary.
 */
function exactCalendarMonths(from, to) {
  const rough =
    (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
  for (const months of [rough, rough - 1, rough + 1]) {
    if (months < 0) continue;
    if (addCalendarMonths(from, months).getTime() === to.getTime()) return months;
  }
  return null;
}

/**
 * Inclusive [start, end] duration in fractional calendar months, measured to
 * end-exclusive (end date + 1 day) so month lengths and leap years are respected.
 */
function fractionalCalendarMonthsInclusive(start, end) {
  const endExclusive = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
  let months = 0;
  while (months < 1200) {
    const next = addCalendarMonths(start, months + 1);
    if (next.getTime() === endExclusive.getTime()) return months + 1;
    if (next > endExclusive) break;
    months += 1;
  }
  const cursor = addCalendarMonths(start, months);
  const nextAnchor = addCalendarMonths(start, months + 1);
  const monthMs = nextAnchor.getTime() - cursor.getTime();
  if (monthMs <= 0) return months > 0 ? months : null;
  const frac = (endExclusive.getTime() - cursor.getTime()) / monthMs;
  if (frac < 0) return months > 0 ? months : null;
  return months + frac;
}

/**
 * Contract duration in calendar months (inclusive start→end).
 * FY-style spans count cleanly: 01/04/2024 → 31/03/2027 = 36 months
 * (end+1 day = 01/04/2027 anniversary).
 */
function contractDurationMonths(startDate, endDate) {
  const s = parsePoLocalDate(startDate);
  const e = parsePoLocalDate(endDate);
  if (!s || !e || e < s) return null;

  // Inclusive span ending the day before the anniversary
  // (e.g. 01/04/2026 → 31/03/2027; end+1 = 01/04/2027 = 12 months).
  const endExclusive = new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1);
  const monthsOnExclusive = exactCalendarMonths(s, endExclusive);
  if (monthsOnExclusive != null && monthsOnExclusive > 0) return monthsOnExclusive;

  // Same calendar day N months later (e.g. 01/04/2026 → 01/04/2027 = 12 months).
  const monthsOnEnd = exactCalendarMonths(s, e);
  if (monthsOnEnd != null && monthsOnEnd > 0) return monthsOnEnd;

  // Start on 1st + end on last day of a month → whole months to the next 1st.
  if (s.getDate() === 1) {
    const lastDayOfEndMonth = new Date(e.getFullYear(), e.getMonth() + 1, 0).getDate();
    if (e.getDate() === lastDayOfEndMonth && endExclusive.getDate() === 1) {
      const whole =
        (endExclusive.getFullYear() - s.getFullYear()) * 12 +
        (endExclusive.getMonth() - s.getMonth());
      if (whole > 0) return whole;
    }
  }

  const months = fractionalCalendarMonthsInclusive(s, e);
  if (months == null || months <= 0) return null;
  const rounded = Math.round(months);
  // Snap near-whole months so leap/month-length noise does not skew monthly value.
  if (Math.abs(months - rounded) < 0.02) return rounded;
  return months;
}

/** Monthly Value = Total Contract Value ÷ Contract Duration (months). */
function computeMonthlyValueFromContract(totalContractValue, startDate, endDate) {
  const months = contractDurationMonths(startDate, endDate);
  if (!months || months <= 0) return '';
  const total = Number(totalContractValue);
  if (!Number.isFinite(total)) return '';
  return Math.round((total / months) * 100) / 100;
}

function resolveDutyPatternForForm(saved, customSaved = '') {
  const custom = String(customSaved || '').trim();
  const s = normalizeDutyPatternValue(saved);
  if (custom) return { dutyPattern: DUTY_PATTERN_CUSTOM, customDutyPattern: custom };
  if (!s) return { dutyPattern: '', customDutyPattern: '' };
  if (s === DUTY_PATTERN_CUSTOM) return { dutyPattern: DUTY_PATTERN_CUSTOM, customDutyPattern: '' };
  if (DUTY_PATTERN_OPTIONS.includes(s)) return { dutyPattern: s, customDutyPattern: '' };
  return { dutyPattern: DUTY_PATTERN_CUSTOM, customDutyPattern: s };
}

function fileMetaFromFileList(fileList) {
  return Array.from(fileList || []).map((file) => ({
    key: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 8)}`,
    name: file.name,
    size: file.size,
    type: file.type || '',
    file,
  }));
}

function fileMetaForPersist(files) {
  return (Array.isArray(files) ? files : []).map(({ name, size, type, path, file, storage }) => ({
    name: String(name || ''),
    size: Number(size) || 0,
    type: String(type || ''),
    path: path || null,
    storage: storage || null,
    ...(file instanceof File ? { file } : {}),
  }));
}

function PoDocumentUploadField({ id, label, files, onChange }) {
  const inputRef = useRef(null);
  const list = Array.isArray(files) ? files : [];
  const [busyKey, setBusyKey] = useState('');

  const openLocalFile = (fileMeta, mode) => {
    const blob = fileMeta?.file instanceof File ? fileMeta.file : null;
    if (!blob) return;
    const objectUrl = URL.createObjectURL(blob);
    if (mode === 'download') {
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = fileMeta.name || blob.name || 'download';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else {
      window.open(objectUrl, '_blank', 'noopener,noreferrer');
    }
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  };

  const viewFile = async (fileMeta, key) => {
    setBusyKey(key);
    try {
      if (fileMeta?.path) {
        await viewCommercialPoR2File(fileMeta.path);
      } else if (fileMeta?.file instanceof File) {
        openLocalFile(fileMeta, 'view');
      } else {
        toast.warning('File is not available yet. Save the PO first.');
      }
    } catch (err) {
      toast.warning(err?.message || 'Could not open file.');
    } finally {
      setBusyKey('');
    }
  };

  const downloadFile = async (fileMeta, key) => {
    setBusyKey(key);
    try {
      if (fileMeta?.path) {
        await downloadCommercialPoR2File(fileMeta.path, fileMeta.name);
      } else if (fileMeta?.file instanceof File) {
        openLocalFile(fileMeta, 'download');
      } else {
        toast.warning('File is not available yet. Save the PO first.');
      }
    } catch (err) {
      toast.warning(err?.message || 'Could not download file.');
    } finally {
      setBusyKey('');
    }
  };

  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor={id}>
        {label}
      </label>
      <div className="space-y-2">
        {list.map((file, index) => {
          const key = file.key || `${file.name}-${index}`;
          const busy = busyKey === key;
          const canOpen = Boolean(file.path || file.file instanceof File);
          return (
            <div
              key={key}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2"
            >
              <div className="min-w-0 flex items-center gap-2 text-sm text-gray-700">
                <Paperclip className="h-4 w-4 shrink-0 text-gray-500" />
                <span className="truncate" title={file.name}>
                  {file.name}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => viewFile(file, key)}
                  disabled={!canOpen || busy}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                  title="View"
                >
                  <Eye className="h-3.5 w-3.5" />
                  View
                </button>
                <button
                  type="button"
                  onClick={() => downloadFile(file, key)}
                  disabled={!canOpen || busy}
                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                  title="Download"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={() => onChange(list.filter((_, i) => i !== index))}
                  className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:text-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              </div>
            </div>
          );
        })}
        <input
          ref={inputRef}
          id={id}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const added = fileMetaFromFileList(e.target.files);
            if (added.length) onChange([...list, ...added]);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100"
        >
          <Plus className="h-4 w-4" />
          Add files
        </button>
      </div>
    </div>
  );
}

function resolveMtPaymentTermsForForm(savedTerms) {
  const saved = String(savedTerms || '').trim();
  if (!saved) return { paymentTerms: '30 Days', customPaymentTerms: '' };
  if (MT_PAYMENT_TERMS_OPTIONS.includes(saved)) return { paymentTerms: saved, customPaymentTerms: '' };
  return { paymentTerms: CUSTOM_MT_PAYMENT_TERM, customPaymentTerms: saved };
}

function deriveMtPaymentTermPayload(paymentTerms, customPaymentTerms) {
  const selected = String(paymentTerms || '').trim();
  const term =
    selected === CUSTOM_MT_PAYMENT_TERM
      ? String(customPaymentTerms || '').trim()
      : selected;
  if (!term) return { paymentTerms: '', paymentTermMode: null, paymentTermDays: null };
  if (term.toLowerCase() === 'immediate') {
    return { paymentTerms: 'Immediate', paymentTermMode: 'immediate', paymentTermDays: null };
  }
  const daysMatch = /^(\d+)\s*days?$/i.exec(term);
  if (daysMatch) {
    const days = Number(daysMatch[1]);
    return {
      paymentTerms: `${days} Days`,
      paymentTermMode: 'days',
      paymentTermDays: Number.isFinite(days) ? days : null,
    };
  }
  return { paymentTerms: term, paymentTermMode: null, paymentTermDays: null };
}
const DEFAULT_SAC = '';
function poRowDomId(id) {
  return `po-row-${String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

/** Calendar days from today to contract end (end − today). Null if end date missing/invalid. */
function renewalDaysLeftFromEnd(endDate) {
  const raw = String(endDate || '').trim();
  if (!raw) return null;
  const end = new Date(raw);
  if (Number.isNaN(end.getTime())) return null;
  const today = new Date();
  const endDay = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  const todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((endDay - todayDay) / 86400000);
}

const RENEWAL_DAYS_ALERT_THRESHOLD = 30;

const SUPPLEMENTARY_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
};

function getFinancialYear() {
  const d = new Date();
  const y = d.getFullYear();
  const m = d.getMonth();
  return m >= 3 ? `${y.toString().slice(2)}/${(y + 1).toString().slice(2)}` : `${(y - 1).toString().slice(2)}/${y.toString().slice(2)}`;
}

function parseStructuredOcMt(ocNumber) {
  const s = String(ocNumber || '').trim();
  const m = s.match(/^IFSPL-(.+)-OC-(\d{2}\/\d{2})-(\d{5})$/i);
  if (!m) return null;
  return { segment: m[1], fy: m[2], vendorPadded: m[3] };
}

function mtVerticalFromOcSegment(seg) {
  const x = String(seg || '').trim();
  if (x === 'MANP' || x === 'BILL' || x === 'Manpower') return 'Manpower';
  if (x === 'TRNG' || x === 'Training') return 'Training';
  const fromSegment = commercialPoLineFromOcSegment(x);
  if (fromSegment) return fromSegment;
  return 'Manpower';
}

/** Department filter label — matches VERTICALS; OC may use Manpower/Training/Fire Tender or legacy MANP/BILL */
function poDepartmentLabel(p) {
  return commercialPoDepartmentLabel(p);
}

function dateTimeValue(value) {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

function latestHistoryTime(po) {
  const rows = Array.isArray(po?.updateHistory) ? po.updateHistory : [];
  return rows.reduce((max, row) => Math.max(max, dateTimeValue(row?.at)), 0);
}

function poCreatedTime(po) {
  return dateTimeValue(po?.created_at || po?.createdAt || po?.created || po?.startDate);
}

function poModifiedTime(po) {
  return Math.max(
    dateTimeValue(po?.updated_at || po?.updatedAt || po?.modified_at || po?.modifiedAt),
    dateTimeValue(po?.approvalSentAt || po?.approval_sent_at),
    dateTimeValue(po?.supplementaryRequestedAt || po?.supplementary_requested_at),
    dateTimeValue(po?.supplementaryApprovedAt || po?.supplementary_approved_at),
    latestHistoryTime(po),
    poCreatedTime(po)
  );
}

function isAfterContractEnd(endDate) {
  if (!endDate) return false;
  const end = new Date(String(endDate));
  if (Number.isNaN(end.getTime())) return false;
  // consider contract ended only after end date (not on same day)
  const today = new Date();
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  const todayDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return todayDay.getTime() > endDay.getTime();
}

function isTrainingVertical(value) {
  return String(value || '').trim().toLowerCase() === 'training';
}

function ymd(d) {
  return d && String(d).trim() ? String(d).trim() : '';
}

function normalizeContactNumber(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 10);
}

const CONTACT_PERSONS_HISTORY_EVENT = '__contact_persons__';
const RATES_HISTORY_EVENT = '__rates__';

function emptyContactPerson() {
  return { name: '', designation: '', contactNumber: '', email: '' };
}

function normalizeContactPersonRow(row = {}) {
  return {
    name: String(row.name ?? row.currentCoordinator ?? '').trim(),
    designation: String(row.designation ?? row.contactDesignation ?? '').trim(),
    contactNumber: normalizeContactNumber(row.contactNumber ?? row.number ?? ''),
    email: String(row.email ?? row.contactEmail ?? '').trim(),
  };
}

function normalizeContactPersonsList(list, fallback = {}) {
  if (Array.isArray(list) && list.length > 0) {
    const rows = list.map(normalizeContactPersonRow);
    return rows.length ? rows : [emptyContactPerson()];
  }
  const primary = normalizeContactPersonRow({
    name: fallback.currentCoordinator,
    designation: fallback.contactDesignation ?? fallback.designation,
    contactNumber: fallback.contactNumber,
    email: fallback.contactEmail ?? fallback.email,
  });
  if (primary.name || primary.designation || primary.contactNumber || primary.email) {
    return [primary];
  }
  return [emptyContactPerson()];
}

function readContactPersonsFromHistory(updateHistory) {
  const rows = Array.isArray(updateHistory) ? updateHistory : [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const entry = rows[i];
    if (entry && typeof entry === 'object' && entry.event === CONTACT_PERSONS_HISTORY_EVENT) {
      if (Array.isArray(entry.contactPersons)) return entry.contactPersons;
    }
  }
  return null;
}

function withContactPersonsHistorySnapshot(updateHistory, contactPersons) {
  const cleaned = (Array.isArray(updateHistory) ? updateHistory : []).filter(
    (entry) => !(entry && typeof entry === 'object' && entry.event === CONTACT_PERSONS_HISTORY_EVENT)
  );
  cleaned.push({
    event: CONTACT_PERSONS_HISTORY_EVENT,
    at: new Date().toISOString(),
    contactPersons: normalizeContactPersonsList(contactPersons),
  });
  return cleaned;
}

function normalizeRateRowsForHistory(rows) {
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    description: String(r?.description ?? r?.designation ?? '').trim(),
    hsnSac: String(r?.hsnSac ?? r?.hsn_sac ?? r?.sacHsn ?? r?.sac_hsn ?? '').trim(),
    materialCode: String(r?.materialCode ?? r?.material_code ?? '').trim(),
    qty: r?.qty ?? r?.quantity ?? '',
    rate: r?.rate ?? '',
    penalty: r?.penalty ?? '',
    rateEscalation1: readRateEscalationField(r, 1),
    rateEscalation2: readRateEscalationField(r, 2),
    rateEscalation3: readRateEscalationField(r, 3),
    rateEscalation4: readRateEscalationField(r, 4),
  }));
}

function ratesHistoryFingerprint(rows) {
  return JSON.stringify(normalizeRateRowsForHistory(rows));
}

function formatRateHistoryCell(value) {
  if (value === '' || value == null) return '–';
  const n = Number(value);
  if (Number.isFinite(n) && String(value).trim() !== '' && !Number.isNaN(n)) {
    return n.toLocaleString('en-IN');
  }
  return String(value);
}

const RATE_HISTORY_COMPARE_FIELDS = [
  { key: 'description', label: 'Description' },
  { key: 'hsnSac', label: 'SAC/HSN' },
  { key: 'materialCode', label: 'Material code' },
  { key: 'qty', label: 'Qty' },
  { key: 'rate', label: 'Rate (₹)' },
  { key: 'penalty', label: 'Penalty (₹)' },
  { key: 'rateEscalation1', label: 'Rate Escalation 1 (₹)' },
  { key: 'rateEscalation2', label: 'Rate Escalation 2 (₹)' },
  { key: 'rateEscalation3', label: 'Rate Escalation 3 (₹)' },
  { key: 'rateEscalation4', label: 'Rate Escalation 4 (₹)' },
];

function rateHistoryValuesEqual(a, b) {
  const sa = a === '' || a == null ? '' : String(a).trim();
  const sb = b === '' || b == null ? '' : String(b).trim();
  if (sa === sb) return true;
  const na = Number(sa);
  const nb = Number(sb);
  if (sa !== '' && sb !== '' && Number.isFinite(na) && Number.isFinite(nb)) {
    return na === nb;
  }
  return false;
}

function rateRowMatchKey(row, index) {
  const desc = String(row?.description || '').trim().toLowerCase();
  return desc ? `d:${desc}` : `i:${index}`;
}

/** Diff two rate snapshots → row-level old/new rate + field-level change list. */
function diffRateCategorySnapshots(prevRows, nextRows) {
  const prev = normalizeRateRowsForHistory(prevRows);
  const next = normalizeRateRowsForHistory(nextRows);
  const prevByKey = new Map();
  prev.forEach((row, i) => {
    const key = rateRowMatchKey(row, i);
    if (!prevByKey.has(key)) prevByKey.set(key, { row, index: i });
  });
  const usedPrev = new Set();
  const lineDiffs = [];

  next.forEach((newRow, i) => {
    const key = rateRowMatchKey(newRow, i);
    let oldEntry = prevByKey.get(key);
    if (oldEntry && usedPrev.has(key)) {
      oldEntry = prev[i] ? { row: prev[i], index: i } : null;
    } else if (!oldEntry && prev[i]) {
      oldEntry = { row: prev[i], index: i };
    }
    if (oldEntry) usedPrev.add(rateRowMatchKey(oldEntry.row, oldEntry.index));

    const oldRow = oldEntry?.row || null;
    if (!oldRow) {
      lineDiffs.push({
        kind: 'added',
        description: newRow.description || `Row ${i + 1}`,
        oldRate: '',
        newRate: newRow.rate,
        fieldChanges: [{ label: 'Line', from: '—', to: 'Added' }],
      });
      return;
    }

    const fieldChanges = [];
    RATE_HISTORY_COMPARE_FIELDS.forEach(({ key: fk, label }) => {
      if (rateHistoryValuesEqual(oldRow[fk], newRow[fk])) return;
      fieldChanges.push({
        label,
        from: formatRateHistoryCell(oldRow[fk]),
        to: formatRateHistoryCell(newRow[fk]),
      });
    });
    if (!fieldChanges.length) return;
    lineDiffs.push({
      kind: 'changed',
      description: newRow.description || oldRow.description || `Row ${i + 1}`,
      oldRate: oldRow.rate,
      newRate: newRow.rate,
      fieldChanges,
    });
  });

  prev.forEach((oldRow, i) => {
    const key = rateRowMatchKey(oldRow, i);
    if (usedPrev.has(key)) return;
    const stillPresent = next.some((n, ni) => rateRowMatchKey(n, ni) === key);
    if (stillPresent) return;
    lineDiffs.push({
      kind: 'removed',
      description: oldRow.description || `Row ${i + 1}`,
      oldRate: oldRow.rate,
      newRate: '',
      fieldChanges: [{ label: 'Line', from: 'Present', to: 'Removed' }],
    });
  });

  return lineDiffs;
}

function summarizeRateHistoryChanges(lineDiffs) {
  if (!lineDiffs.length) return 'No field differences detected';
  const parts = [];
  lineDiffs.forEach((line) => {
    if (line.kind === 'added') {
      parts.push(`Added “${line.description}”`);
      return;
    }
    if (line.kind === 'removed') {
      parts.push(`Removed “${line.description}”`);
      return;
    }
    const fields = line.fieldChanges.map((c) => c.label).join(', ');
    parts.push(`“${line.description}”: ${fields}`);
  });
  return parts.join(' · ');
}

/** Append a rates snapshot when rates change (kept for History modal; hidden from update log). */
function appendRatesHistoryIfChanged(updateHistory, nextRates, prevRates, at) {
  const rows = Array.isArray(updateHistory) ? [...updateHistory] : [];
  const nextNorm = normalizeRateRowsForHistory(nextRates);
  if (!nextNorm.length) return rows;
  const prevNorm = prevRates != null ? normalizeRateRowsForHistory(prevRates) : null;
  if (prevNorm != null && ratesHistoryFingerprint(prevNorm) === ratesHistoryFingerprint(nextNorm)) {
    return rows;
  }
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const entry = rows[i];
    if (entry && typeof entry === 'object' && entry.event === RATES_HISTORY_EVENT) {
      if (ratesHistoryFingerprint(entry.ratePerCategory) === ratesHistoryFingerprint(nextNorm)) {
        return rows;
      }
      break;
    }
  }
  const lineDiffs = prevNorm != null ? diffRateCategorySnapshots(prevNorm, nextNorm) : [];
  rows.push({
    event: RATES_HISTORY_EVENT,
    at: at || new Date().toISOString(),
    ratePerCategory: nextNorm,
    previousRatePerCategory: prevNorm,
    changesSummary: summarizeRateHistoryChanges(lineDiffs),
    lineDiffs,
  });
  return rows;
}

function collectRatesHistorySnapshots(po) {
  const events = (Array.isArray(po?.updateHistory) ? po.updateHistory : []).filter(
    (entry) => entry && typeof entry === 'object' && entry.event === RATES_HISTORY_EVENT
  );
  return events
    .map((entry, idx) => {
      const rates = normalizeRateRowsForHistory(entry.ratePerCategory);
      if (!rates.length) return null;
      const storedPrev =
        entry.previousRatePerCategory != null
          ? normalizeRateRowsForHistory(entry.previousRatePerCategory)
          : null;
      // Legacy entries: infer previous from the prior rates snapshot in history.
      const inferredPrev =
        storedPrev == null && idx > 0
          ? normalizeRateRowsForHistory(events[idx - 1].ratePerCategory)
          : null;
      const previousRates = storedPrev || inferredPrev;
      const lineDiffs =
        Array.isArray(entry.lineDiffs) && entry.lineDiffs.length
          ? entry.lineDiffs
          : previousRates != null
            ? diffRateCategorySnapshots(previousRates, rates)
            : [];
      return {
        at: entry.at || null,
        rates,
        previousRates,
        lineDiffs,
        changesSummary:
          entry.changesSummary ||
          (lineDiffs.length ? summarizeRateHistoryChanges(lineDiffs) : 'Initial rates snapshot'),
      };
    })
    .filter(Boolean);
}

function isHiddenPoHistoryEntry(entry) {
  return (
    isCommercialModuleMarker(entry) ||
    (entry && typeof entry === 'object' && entry.event === CONTACT_PERSONS_HISTORY_EVENT) ||
    (entry && typeof entry === 'object' && entry.event === RATES_HISTORY_EVENT)
  );
}

function syncPrimaryContactFields(contactPersons) {
  const primary = normalizeContactPersonRow((contactPersons || [])[0] || emptyContactPerson());
  return {
    currentCoordinator: primary.name,
    contactDesignation: primary.designation,
    contactNumber: primary.contactNumber,
    contactEmail: primary.email,
  };
}

function makeCycle({ poWoNumber, totalContractValue, startDate, endDate, approvedAt } = {}) {
  return {
    po_wo_number: String(poWoNumber || '').trim(),
    total_contract_value: totalContractValue === '' || totalContractValue == null ? null : Number(totalContractValue) || 0,
    start_date: ymd(startDate),
    end_date: ymd(endDate),
    approved_at: approvedAt || null,
  };
}

function normalizePoApprovalStatus(po) {
  return String(po?.approvalStatus ?? po?.approval_status ?? APPROVAL_STATUS.DRAFT).toLowerCase();
}

function preservePoApprovalFieldsFromPrevious(prevPo) {
  return {
    approvalStatus: normalizePoApprovalStatus(prevPo),
    approvalSentAt: prevPo?.approvalSentAt ?? prevPo?.approval_sent_at ?? null,
    approvedByUserId: prevPo?.approvedByUserId ?? prevPo?.approved_by_user_id ?? null,
    approvedByName: prevPo?.approvedByName ?? prevPo?.approved_by_name ?? null,
    approvedAt: prevPo?.approvedAt ?? prevPo?.approved_at ?? null,
    rejectedByUserId: prevPo?.rejectedByUserId ?? prevPo?.rejected_by_user_id ?? null,
    rejectedByName: prevPo?.rejectedByName ?? prevPo?.rejected_by_name ?? null,
    rejectedAt: prevPo?.rejectedAt ?? prevPo?.rejected_at ?? null,
  };
}

function clearedPoApprovalFields() {
  return {
    approvalStatus: APPROVAL_STATUS.DRAFT,
    approvalSentAt: null,
    approvedByUserId: null,
    approvedByName: null,
    approvedAt: null,
    rejectedByUserId: null,
    rejectedByName: null,
    rejectedAt: null,
  };
}

function validateGSTIN(value) {
  if (!value || value.length !== 15) return false;
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(value.toUpperCase());
}

/** GSTIN chars 3–12 (1-based) embed the 10-character PAN, e.g. 27ABCDE1234F2Z5 → ABCDE1234F */
function extractPanFromGstin(gstin) {
  const g = String(gstin || '').trim().toUpperCase();
  if (g.length < 12) return '';
  return g.slice(2, 12);
}

function extractStateGuess(placeOfSupply, billingAddress) {
  const raw = String(placeOfSupply || '').trim() || String(billingAddress || '').trim();
  if (!raw) return '';
  // naive: take last comma-separated token as state-ish
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return (parts[parts.length - 1] || '').toLowerCase();
}

function isGujaratSupply(placeOfSupply, billingAddress) {
  const s = extractStateGuess(placeOfSupply, billingAddress);
  if (!s) return true; // don't block when state is unknown
  return s.includes('gujarat') || s === 'gj';
}

function validateGstSupplyTypeForState(placeOfSupply, billingAddress, gstSupplyType) {
  const st = String(gstSupplyType || 'intra').trim().toLowerCase();
  const stateGuess = extractStateGuess(placeOfSupply, billingAddress);
  if (!stateGuess) return 'Select Place of supply before choosing GST type.';
  const isGuj = stateGuess.includes('gujarat') || stateGuess === 'gj';

  // SEZ 0% is allowed regardless of state.
  if (st === 'sez_zero') return '';

  // Gujarat => intra only. Outside Gujarat => inter only.
  if (isGuj && st === 'inter') {
    return 'Place of supply is Gujarat. Select CGST+SGST (same state) instead of IGST.';
  }
  if (!isGuj && st === 'intra') {
    return 'Client supply state is outside Gujarat. Select IGST (other state) or 0% GST (SEZ) instead of CGST+SGST.';
  }
  return '';
}

const INDIA_STATES_UT = [
  'Andaman and Nicobar Islands',
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chandigarh',
  'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jammu and Kashmir',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Ladakh',
  'Lakshadweep',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Puducherry',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
];

function resolveGstSupplyTypeFromForm({ isSez, placeOfSupply }) {
  if (String(isSez || '').trim().toLowerCase() === 'yes') return 'sez_zero';
  return String(placeOfSupply || '').trim() === 'Gujarat' ? 'intra' : 'inter';
}

function gstSupplyTypeDisplayLabel(gstSupplyType) {
  const st = String(gstSupplyType || '').trim().toLowerCase();
  if (st === 'sez_zero') return '0% GST (SEZ)';
  if (st === 'intra') return 'CGST + SGST';
  if (st === 'inter') return 'IGST';
  return '—';
}

function PlaceOfSupplySearchSelect({ value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef(null);
  const filteredOptions = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (!clean) return options;
    return options.filter((option) => option.toLowerCase().includes(clean));
  }, [options, query]);

  useEffect(() => {
    const onMouseDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, []);

  const selectedLabel = value || '';

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-left"
      >
        <span className={selectedLabel ? 'text-gray-900' : 'text-gray-400'}>
          {selectedLabel || 'Select state/UT…'}
        </span>
        <span className="text-xs text-gray-400">v</span>
      </button>
      {open ? (
        <div className="absolute z-30 mt-1 w-full overflow-hidden rounded-lg border border-gray-200 bg-white shadow-lg">
          <div className="relative border-b border-gray-100">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoFocus
              placeholder="Search state/UT..."
              className="w-full px-9 py-2 text-sm outline-none"
            />
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {filteredOptions.length ? (
              filteredOptions.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => {
                    onChange(option);
                    setOpen(false);
                    setQuery('');
                  }}
                  className={`block w-full px-3 py-2 text-left text-sm hover:bg-blue-50 ${
                    option === value ? 'bg-blue-50 font-semibold text-blue-700' : 'text-gray-700'
                  }`}
                >
                  {option}
                </button>
              ))
            ) : (
              <p className="px-3 py-3 text-sm text-gray-500">No state/UT found.</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function normalizeLumpSumBillingModeForForm(raw) {
  const m = String(raw || 'normal').trim().toLowerCase();
  if (m === 'fire_tender' || m === 'truck_cumulated') return 'truck';
  if (m === 'penalty' || m === 'truck' || m === 'months_geometry' || m === 'normal') return m;
  return 'normal';
}

function isTruckCumulateMode(raw) {
  return String(raw || '').trim().toLowerCase() === 'truck_cumulated';
}

const initialForm = {
  siteId: '', locationName: '', legalName: '', billingAddress: '', shippingAddress: '', placeOfSupply: '', gstin: '', panNumber: '',
  currentCoordinator: '', contactDesignation: '', contactNumber: '', contactEmail: '',
  contactPersons: [emptyContactPerson()],
  ocNumber: '', vertical: 'Manpower', ocSeries: '1',
  vendorCodeDigits: '',
  ocFyEdit: null,
  vendorCode: '',
  poWoNumber: '', poDate: '', pincode: '', shipToPincode: '', billToShipToPinSame: true,
  materialCodeRequired: false, paymentTerms: '30 Days', customPaymentTerms: '',
  ratePerCategory: [emptyRateCategoryRow()],
  manpowerDetails: [emptyManpowerDetailRow()],
  totalContractValue: '', sacCode: DEFAULT_SAC, hsnCode: '', serviceDescription: '',
  renewalCycles: [],
  newCyclePoWoNumber: '', newCycleTotalContractValue: '',
  totalContractMonth: '',
  startDate: '', actualMobilizationDate: '', endDate: '', billingType: 'Per Day', remarks: '',
  dutyPattern: '',
  customDutyPattern: '',
  relieverScope: '',
  accommodationScope: '',
  transportationScope: '',
  monthlyValue: '',
  monthlyValueManual: false,
  withFireTender: false,
  poCopyFiles: [],
  scopeOfWorkFiles: [],
  penaltyClauseFiles: [],
  monthlyDutyQtyMode: '',
  lumpSumBillingMode: '',
  lumpSumTruckCumulateFinalInvoiceLines: false,
  invoiceTermsText: '',
  sellerCin: '', sellerPan: '', msmeRegistrationNo: '', msmeClause: '',
  gstSupplyType: 'intra',
  isSez: 'no',
  revisedPO: false, renewalPending: false,
  poBasis: PO_BASIS_WITH_PO,
  poEffectiveDate: '',
  reimbursementType: [],
  reimbursementOther: '',
  priceEscalationEnabled: false,
  rateEscalationCount: 1,
};

const POEntry = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { commercialPOs, setCommercialPOs, setInvoices, billingError, clearBillingError } = useBilling();
  const { user, userProfile } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [listPoBasisFilter, setListPoBasisFilter] = useState('');
  const [listApprovalFilter, setListApprovalFilter] = useState('');
  const [manpowerBillingTypeFilter, setManpowerBillingTypeFilter] = useState('');
  const [dashboardView, setDashboardView] = useState(() => readCommercialDashboardView(location.state));
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState(null);
  const [formData, setFormData] = useState(initialForm);
  const [viewHistoryPoId, setViewHistoryPoId] = useState(null);
  const [viewPoId, setViewPoId] = useState(null);
  const [gstinError, setGstinError] = useState('');
  const [contactError, setContactError] = useState('');
  const [gstTypeError, setGstTypeError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [savingPo, setSavingPo] = useState(false);
  // PO/WO approval workflow (Creator → Commercial Manager → Commercial HOD → Finance).
  const [formWfState, setFormWfState] = useState(null);
  const submitAfterSaveRef = useRef(false);
  const draftSaveRef = useRef(false);
  const formWfLocked = Boolean(editId && formWfState?.in_workflow && formWfState.status === 'pending');
  const [siteOcSaveConfirmOpen, setSiteOcSaveConfirmOpen] = useState(false);
  const skipSiteOcConfirmRef = useRef(false);
  const pendingCreateIdRef = useRef(null);
  const renewalAlertShownRef = useRef(false);
  const [sortConfig, setSortConfig] = useState({ key: 'modified', direction: 'desc' });


  const currentActorName = getCommercialPoActorDisplayName(userProfile, user);
  const poFieldAclLabel = poEntryAclDepartmentLabel(userProfile);
  const canPoField = (field) => canEditPoEntryField(userProfile, field);
  const canBillingBasic = canPoField(PO_ENTRY_FIELD.BILLING_BASIC);
  const canPoDate = canPoField(PO_ENTRY_FIELD.PO_DATE);
  const canLegalName = canPoField(PO_ENTRY_FIELD.LEGAL_NAME);
  const canBillingAddress = canPoField(PO_ENTRY_FIELD.BILLING_ADDRESS);
  const canPincodeBillTo = canPoField(PO_ENTRY_FIELD.PINCODE_BILL_TO);
  const canShippingAddress = canPoField(PO_ENTRY_FIELD.SHIPPING_ADDRESS);
  const canPincodeShipTo = canPoField(PO_ENTRY_FIELD.PINCODE_SHIP_TO);
  const canLocationName = canPoField(PO_ENTRY_FIELD.LOCATION_NAME);
  const canGstin = canPoField(PO_ENTRY_FIELD.GSTIN);
  const canPanNumber = canPoField(PO_ENTRY_FIELD.PAN_NUMBER);
  const canPlaceOfSupply = canPoField(PO_ENTRY_FIELD.PLACE_OF_SUPPLY);
  const canContactPoc = canPoField(PO_ENTRY_FIELD.CONTACT_POC);
  const canOcNumber = canPoField(PO_ENTRY_FIELD.OC_NUMBER);
  const canPoFinancials = canPoField(PO_ENTRY_FIELD.PO_FINANCIALS);
  const canTaxInvoicePrint = canPoField(PO_ENTRY_FIELD.TAX_INVOICE_PRINT);
  const canTaxService = canPoField(PO_ENTRY_FIELD.TAX_SERVICE);
  const canStartDate = canPoField(PO_ENTRY_FIELD.START_DATE);
  const canActualMobilizationDate = canPoField(PO_ENTRY_FIELD.ACTUAL_MOBILIZATION_DATE);
  const canEndDate = canPoField(PO_ENTRY_FIELD.END_DATE);
  const canBillingType = canPoField(PO_ENTRY_FIELD.BILLING_TYPE);
  const canPaymentTerms = canPoField(PO_ENTRY_FIELD.PAYMENT_TERMS);
  const canRemarks = canPoField(PO_ENTRY_FIELD.REMARKS);
  const canManpowerDetails = canPoField(PO_ENTRY_FIELD.MANPOWER_DETAILS);
  const canRelieverScope = canPoField(PO_ENTRY_FIELD.RELIEVER_SCOPE);
  const canAccommodationScope = canPoField(PO_ENTRY_FIELD.ACCOMMODATION_SCOPE);
  const canTransportationScope = canPoField(PO_ENTRY_FIELD.TRANSPORTATION_SCOPE);
  const canPoCopy = canPoField(PO_ENTRY_FIELD.PO_COPY);
  const canScopeOfWork = canPoField(PO_ENTRY_FIELD.SCOPE_OF_WORK);
  const canPenaltyClause = canPoField(PO_ENTRY_FIELD.PENALTY_CLAUSE);
  const canMaterialCodeRequired = canPoField(PO_ENTRY_FIELD.MATERIAL_CODE_REQUIRED);
  const canWithFireTender = canPoField(PO_ENTRY_FIELD.WITH_FIRE_TENDER);
  const canRevisedPoFlags = canPoField(PO_ENTRY_FIELD.REVISED_PO_FLAGS);
  const showClientIdentitySection =
    canLegalName ||
    canBillingAddress ||
    canPincodeBillTo ||
    canLocationName ||
    canShippingAddress ||
    canPincodeShipTo ||
    canGstin ||
    canPanNumber ||
    canPlaceOfSupply;
  const showPoFinancialsSection =
    canOcNumber ||
    canPoFinancials ||
    canBillingBasic ||
    canPoDate ||
    canActualMobilizationDate ||
    canStartDate ||
    canEndDate ||
    canPaymentTerms ||
    canManpowerDetails ||
    canRelieverScope ||
    canAccommodationScope ||
    canTransportationScope;
  const showTimelinesSection =
    canBillingType ||
    canPoFinancials ||
    canTaxInvoicePrint ||
    canPaymentTerms ||
    canRemarks ||
    canWithFireTender ||
    canMaterialCodeRequired ||
    canRevisedPoFlags;
  const showDocumentsSection = canPoCopy || canScopeOfWork || canPenaltyClause;
  const billAddressSameAsShip = formData.billToShipToPinSame !== false;
  const showSameAsShipControls = canPincodeBillTo && canPincodeShipTo;
  const showShipToAddressFields =
    canShippingAddress && (!showSameAsShipControls || !billAddressSameAsShip);
  const highlightedPoId = useMemo(
    () => new URLSearchParams(location.search).get('highlightPoId') || '',
    [location.search]
  );

  const clientProfilesFromPOs = useMemo(
    () =>
      buildCommercialClientProfiles(commercialPOs, COMMERCIAL_MODULE_MANPOWER_TRAINING, 'manpower', {
        excludePoId: editId,
      }),
    [commercialPOs, editId]
  );

  const latestPriorPoForForm = useMemo(() => {
    if (editId) return null;
    return getLatestPoForSiteOc(commercialPOs, formData.siteId, formData.ocNumber);
  }, [commercialPOs, editId, formData.siteId, formData.ocNumber]);

  const siteOcPoNumberHistory = useMemo(
    () =>
      collectSiteOcPoNumberHistory(commercialPOs, formData.siteId, formData.ocNumber, {
        excludePoId: editId,
      }),
    [commercialPOs, editId, formData.siteId, formData.ocNumber]
  );

  const showSiteOcPoHistory = !editId && siteOcPoNumberHistory.length > 0;
  const showPriorPoNumberField = Boolean(editId || latestPriorPoForForm);

  useEffect(() => {
    if (!showForm || editId || !latestPriorPoForForm || !canPoFinancials) return;
    const oldNum = String(latestPriorPoForForm.poWoNumber || latestPriorPoForForm.po_wo_number || '').trim();
    if (!oldNum) return;
    setFormData((prev) => (prev.poWoNumber === oldNum ? prev : { ...prev, poWoNumber: oldNum }));
  }, [showForm, editId, latestPriorPoForForm, canPoFinancials]);

  const handleApplyClientSnapshot = (snapshot) => {
    const allowedSnapshot = filterClientSnapshotByPoEntryAcl(snapshot, userProfile);
    setFormData((prev) => {
      const next = { ...prev, ...allowedSnapshot };
      const contactPersons = canEditPoEntryField(userProfile, PO_ENTRY_FIELD.CONTACT_POC)
        ? normalizeContactPersonsList(allowedSnapshot.contactPersons, {
            currentCoordinator: allowedSnapshot.currentCoordinator ?? next.currentCoordinator,
            contactNumber: allowedSnapshot.contactNumber ?? next.contactNumber,
            contactEmail: allowedSnapshot.contactEmail ?? next.contactEmail,
            contactDesignation: allowedSnapshot.contactDesignation ?? next.contactDesignation,
          })
        : normalizeContactPersonsList(prev.contactPersons, prev);
      return {
        ...next,
        contactPersons,
        ...syncPrimaryContactFields(contactPersons),
      };
    });
    setGstinError('');
    setContactError('');
    if (allowedSnapshot.gstin && !validateGSTIN(allowedSnapshot.gstin)) {
      setGstinError('GSTIN must be 15-digit alphanumeric (e.g. 27AABCU9603R1ZM)');
    }
    if (allowedSnapshot.contactNumber && normalizeContactNumber(allowedSnapshot.contactNumber).length !== 10) {
      setContactError('Contact Number must be exactly 10 digits.');
    }
    if (
      canEditPoEntryField(userProfile, PO_ENTRY_FIELD.PLACE_OF_SUPPLY) ||
      canEditPoEntryField(userProfile, PO_ENTRY_FIELD.BILLING_ADDRESS)
    ) {
      const nextIsSez =
        allowedSnapshot.isSez ??
        (String(allowedSnapshot.gstSupplyType ?? formData.gstSupplyType ?? '').toLowerCase() === 'sez_zero'
          ? 'yes'
          : formData.isSez);
      const nextPlace = allowedSnapshot.placeOfSupply ?? formData.placeOfSupply;
      const resolvedGst = resolveGstSupplyTypeFromForm({ isSez: nextIsSez, placeOfSupply: nextPlace });
      const msg = validateGstSupplyTypeForState(
        nextPlace,
        allowedSnapshot.billingAddress ?? formData.billingAddress,
        resolvedGst
      );
      setGstTypeError(msg);
    }
  };

  const requestSupplementaryBill = async (po) => {
    if (!po) return;
    if (!isAfterContractEnd(po.endDate || po.end_date)) {
      toast.success('Post-contract billing can be requested only after the contract end date.');
      return;
    }
    const reason = await promptDialog({ title: "Request post-contract billing", label: "Reason for post-contract billing (optional):", defaultValue: po.supplementaryReason || '', confirmLabel: "Submit request" }) ?? '';
    const nowIso = new Date().toISOString();
    setCommercialPOs((prev) =>
      prev.map((p) =>
        p.id === po.id
          ? {
              ...p,
              supplementaryRequestStatus: SUPPLEMENTARY_STATUS.PENDING,
              supplementaryReason: String(reason || '').trim() || null,
              supplementaryRequestedAt: nowIso,
              updateHistory: Array.isArray(p.updateHistory)
                ? [...p.updateHistory, { at: nowIso, summary: 'Post-contract billing requested' }]
                : [{ at: nowIso, summary: 'Post-contract billing requested' }],
            }
          : p
      )
    );
  };

  const TextCell = ({ value, className = '' }) => {
    const display = value ?? '';
    return (
      <span className={`block min-w-0 truncate ${className}`} title={typeof display === 'string' ? display : String(display)}>
        {display || '–'}
      </span>
    );
  };

  const cleanCellText = (value) => String(value ?? '').replaceAll('|', '').trim();
  const renderSortIndicator = (key) => {
    const active = sortConfig.key === key;
    const ascActive = active && sortConfig.direction === 'asc';
    const descActive = active && sortConfig.direction === 'desc';
    return (
      <span className="inline-flex items-center gap-0.5 ml-1 text-[10px] align-middle">
        <span className={ascActive ? 'text-emerald-400' : 'text-slate-300'}>▲</span>
        <span className={descActive ? 'text-rose-400' : 'text-slate-300'}>▼</span>
      </span>
    );
  };
  const toggleSort = (key) => {
    setSortConfig((prev) =>
      prev.key === key
        ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'desc' }
    );
  };

  useEffect(() => {
    const next = readCommercialDashboardView(location.state);
    if (next) setDashboardView(next);
  }, [location.state]);

  const clearDashboardView = () => {
    setDashboardView(null);
    navigate(location.pathname, { replace: true, state: null });
  };

  // Single OC No. shown in Contract Management: Finance-owned (cm_oc_master) first, stored PO value for history.
  const financeOcMap = useFinanceOcDetailsMap(useMemo(() => commercialPOs.map((p) => p.id), [commercialPOs]));
  const displayOcNo = useCallback(
    (po) => resolveCommercialOcNo(po, financeOcMap[po?.id]).value,
    [financeOcMap]
  );

  const [poWfStatusMap, setPoWfStatusMap] = useState({});
  const poWfIdsKey = useMemo(() => commercialPOs.map((p) => p.id).filter(Boolean).sort().join(','), [commercialPOs]);
  useEffect(() => {
    let alive = true;
    listPoWfStatus(poWfIdsKey ? poWfIdsKey.split(',') : [])
      .then((m) => alive && setPoWfStatusMap(m))
      .catch(() => alive && setPoWfStatusMap({}));
    return () => {
      alive = false;
    };
  }, [poWfIdsKey, showForm, viewPoId]);

  const filteredList = useMemo(() => {
    // Hide supplementary/mock POs from PO Entry UI — only manage the parent PO here.
    const base = commercialPOs.filter((p) => !p.isSupplementary);
    let list = base;
    if (dashboardView?.idSet?.size) {
      list = list.filter((p) => dashboardView.idSet.has(String(p.id)));
    }
    if (departmentFilter) {
      list = list.filter((p) => poDepartmentLabel(p) === departmentFilter);
    }
    if (departmentFilter === 'Manpower' && manpowerBillingTypeFilter) {
      list = list.filter((p) => String(p.billingType || p.poType || '').trim() === manpowerBillingTypeFilter);
    }
    if (listPoBasisFilter === 'with_po') {
      list = list.filter((p) => resolveBillingPoBasis(p) === PO_BASIS_WITH_PO);
    } else if (listPoBasisFilter === 'without_po') {
      list = list.filter((p) => resolveBillingPoBasis(p) === PO_BASIS_WITHOUT_PO);
    }
    if (listApprovalFilter) {
      list = list.filter((p) => commercialPoListStatusKey(p, poWfStatusMap[p.id]) === listApprovalFilter);
    }
    if (!searchTerm.trim()) return list;
    const s = searchTerm.toLowerCase();
    return list.filter(
      (p) =>
        displayOcNo(p).toLowerCase().includes(s) ||
        p.poWoNumber?.toLowerCase().includes(s) ||
        p.legalName?.toLowerCase().includes(s) ||
        p.locationName?.toLowerCase().includes(s) ||
        p.siteId?.toLowerCase().includes(s) ||
        (isCommercialPoDraft(p, poWfStatusMap[p.id]) && 'draft'.includes(s))
    );
  }, [commercialPOs, searchTerm, departmentFilter, manpowerBillingTypeFilter, listPoBasisFilter, listApprovalFilter, poWfStatusMap, dashboardView, displayOcNo]);

  const sortedFilteredList = useMemo(() => {
    const dir = sortConfig.direction === 'asc' ? 1 : -1;
    return [...filteredList].sort((a, b) => {
      const getValue = (po) => {
        switch (sortConfig.key) {
          case 'ocNumber': return displayOcNo(po).toLowerCase();
          case 'siteLocation': return String(po.locationName || '').toLowerCase();
          case 'client': return String(po.legalName || '').toLowerCase();
          case 'poWo': return String(po.poWoNumber || '').toLowerCase();
          case 'startDate': return new Date(po.startDate || po.start_date || 0).getTime() || 0;
          case 'endDate': return new Date(po.endDate || po.end_date || 0).getTime() || 0;
          case 'renewalDaysLeft': {
            const days = renewalDaysLeftFromEnd(po.endDate || po.end_date);
            return days == null ? Number.POSITIVE_INFINITY : days;
          }
          case 'created': return poCreatedTime(po);
          case 'modified':
          default: return poModifiedTime(po);
        }
      };
      const av = getValue(a);
      const bv = getValue(b);
      let result = 0;
      if (typeof av === 'number' && typeof bv === 'number') result = av - bv;
      else result = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
      if (result === 0) result = String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true });
      return result * dir;
    });
  }, [filteredList, sortConfig]);

  const renewalDueSoonList = useMemo(
    () =>
      filteredList.filter((po) => {
        const days = renewalDaysLeftFromEnd(po.endDate || po.end_date);
        return days != null && days >= 0 && days <= RENEWAL_DAYS_ALERT_THRESHOLD;
      }),
    [filteredList]
  );

  useEffect(() => {
    if (renewalAlertShownRef.current) return;
    if (!renewalDueSoonList.length) return;
    renewalAlertShownRef.current = true;
    const count = renewalDueSoonList.length;
    const preview = renewalDueSoonList
      .slice(0, 3)
      .map((po) => {
        const days = renewalDaysLeftFromEnd(po.endDate || po.end_date);
        const oc = displayOcNo(po) || 'PO/WO';
        return `${oc} (${days}d)`;
      })
      .join(', ');
    toast.warning(
      `Renewal due within ${RENEWAL_DAYS_ALERT_THRESHOLD} days`,
      count === 1
        ? preview
        : `${count} contracts need renewal soon: ${preview}${count > 3 ? '…' : ''}`
    );
  }, [renewalDueSoonList]);

  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [searchTerm, departmentFilter, manpowerBillingTypeFilter, listPoBasisFilter, listApprovalFilter, sortConfig]);
  useEffect(() => {
    if (departmentFilter !== 'Manpower') setManpowerBillingTypeFilter('');
  }, [departmentFilter]);
  const totalPages = Math.max(1, Math.ceil(sortedFilteredList.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * PAGE_SIZE;
  const paginatedList = sortedFilteredList.slice(start, start + PAGE_SIZE);
  const goToPage = (p) => setPage(Math.min(Math.max(1, p), totalPages));

  useEffect(() => {
    if (!highlightedPoId) return;
    if (!commercialPOs.some((po) => String(po.id) === String(highlightedPoId))) return;
    setSearchTerm('');
    setDepartmentFilter('');
    setManpowerBillingTypeFilter('');
    setListPoBasisFilter('');
    setSortConfig({ key: 'modified', direction: 'desc' });
  }, [commercialPOs, highlightedPoId]);

  useEffect(() => {
    if (!highlightedPoId || !sortedFilteredList.length) return;
    const idx = sortedFilteredList.findIndex((po) => String(po.id) === String(highlightedPoId));
    if (idx < 0) return;
    setPage(Math.floor(idx / PAGE_SIZE) + 1);
    window.setTimeout(() => {
      document.getElementById(poRowDomId(highlightedPoId))?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 120);
  }, [highlightedPoId, sortedFilteredList]);

  const nextId = useMemo(() => Math.max(0, ...commercialPOs.map((p) => p.id), 0) + 1, [commercialPOs]);
  const nextSeries = useMemo(() => {
    const fy = getFinancialYear();
    const sameFy = commercialPOs.filter((p) => p.ocNumber && p.ocNumber.includes(fy));
    const nums = sameFy.map((p) => parseInt(p.ocNumber?.split('-').pop() || '0', 10));
    // New POs no longer carry an OC entered here, so Without-PO WOPO-<fy>-NNNNN serials keep the sequence unique.
    const wopoPrefix = `WOPO-${fy.replace(/\//g, '-')}-`.toLowerCase();
    commercialPOs.forEach((p) => {
      const wo = String(p.poWoNumber || p.po_wo_number || '').trim().toLowerCase();
      if (wo.startsWith(wopoPrefix)) nums.push(parseInt(wo.slice(wopoPrefix.length), 10) || 0);
    });
    return (Math.max(0, ...nums.filter(Number.isFinite)) + 1).toString().padStart(5, '0');
  }, [commercialPOs]);

  const handleOpenAdd = () => {
    const nextVertical = departmentFilter || 'Manpower';
    const useWithout = listPoBasisFilter === 'without_po';
    const dummies = useWithout
      ? buildWithoutPoDummyIds({ verticalLabel: nextVertical, ocSeries: nextSeries })
      : { ocNumber: '', poWoNumber: '' };
    setEditId(null);
    pendingCreateIdRef.current = null;
    skipSiteOcConfirmRef.current = false;
    setSiteOcSaveConfirmOpen(false);
    setFormData({
      ...initialForm,
      vertical: nextVertical,
      ocSeries: nextSeries,
      ocFyEdit: null,
      vendorCodeDigits: '',
      ocNumber: '',
      poWoNumber: dummies.poWoNumber,
      poBasis: useWithout ? PO_BASIS_WITHOUT_PO : PO_BASIS_WITH_PO,
    });
    setGstinError('');
    setContactError('');
    setGstTypeError('');
    setSaveError('');
    setShowForm(true);
  };

  const handleOpenEdit = (po) => {
    if (!canContinueCommercialPoDraft({ po, userId: user?.id, canManagePo: true })) {
      toast.warning('This draft can be continued by its creator or an authorized user.');
      return;
    }
    setEditId(po.id);
    pendingCreateIdRef.current = null;
    const cycles = Array.isArray(po.renewalCycles) ? po.renewalCycles : [];
    const rawLumpSumBillingMode = po.lumpSumBillingMode || po.lump_sum_billing_mode || 'normal';
    const parsed = parseStructuredOcMt(po.ocNumber);
    const fyLive = getFinancialYear();
    let vendorDigits = '';
    let ocFyEdit = fyLive;
    let verticalResolved =
      po.vertical === 'MANP' || po.vertical === 'BILL'
        ? 'Manpower'
        : po.vertical || (po.ocNumber && po.ocNumber.split('-')[1]) || 'Manpower';
    if (parsed) {
      vendorDigits = parsed.vendorPadded;
      ocFyEdit = parsed.fy;
      verticalResolved = mtVerticalFromOcSegment(parsed.segment);
    } else {
      vendorDigits =
        String(po.vendorCode ?? po.vendor_code ?? po.ocSeries ?? '').trim() ||
        String((po.ocNumber || '').split('-').pop() || '').trim() ||
        '';
    }
    setFormData({
      siteId: po.siteId || '', locationName: po.locationName || '', legalName: po.legalName || '',
      billingAddress: po.billingAddress || '', shippingAddress: po.shippingAddress || '', placeOfSupply: po.placeOfSupply || '',
      gstin: po.gstin || '', panNumber: po.panNumber || '',
      ...(() => {
        const contactPersons = normalizeContactPersonsList(
          po.contactPersons || readContactPersonsFromHistory(po.updateHistory),
          {
            currentCoordinator: po.currentCoordinator || '',
            contactNumber: po.contactNumber || '',
            contactEmail: po.contactEmail || '',
            contactDesignation: po.contactDesignation || '',
          }
        );
        return {
          contactPersons,
          ...syncPrimaryContactFields(contactPersons),
        };
      })(),
      ocNumber: po.ocNumber || '',
      vertical: verticalResolved,
      ocSeries: vendorDigits || (po.ocNumber && po.ocNumber.split('-').pop()) || '1',
      vendorCodeDigits: vendorDigits,
      ocFyEdit,
      poWoNumber: po.poWoNumber || '',
      renewalCycles: cycles,
      newCyclePoWoNumber: '',
      newCycleTotalContractValue: '',
      totalContractMonth: po.totalContractMonth ?? po.total_contract_month ?? '',
      vendorCode: po.vendorCode || po.vendor_code || '',
      ...(() => {
        const restored = restorePoLineItemsForEdit({
          manpowerDetails: po.manpowerDetails,
          ratePerCategory: po.ratePerCategory,
          emptyManpowerRow: emptyManpowerDetailRow,
          emptyRateRow: emptyRateCategoryRow,
          mapRateRow: (r) => ({
            description: r.description || r.designation || '',
            hsnSac: r.hsnSac ?? r.hsn_sac ?? r.sacHsn ?? r.sac_hsn ?? '',
            materialCode: r.materialCode ?? r.material_code ?? '',
            qty: r.qty ?? r.quantity ?? r.poQty ?? r.po_qty ?? '',
            rate: r.rate ?? '',
            penalty: r.penalty ?? r.category_penalty ?? '',
            rateEscalation1: readRateEscalationField(r, 1),
            rateEscalation2: readRateEscalationField(r, 2),
            rateEscalation3: readRateEscalationField(r, 3),
            rateEscalation4: readRateEscalationField(r, 4),
          }),
        });
        return {
          manpowerDetails: restored.manpowerDetails.map((row) => ({
            ...row,
            dutyPattern: normalizeDutyPatternValue(row.dutyPattern),
          })),
          ratePerCategory: restored.ratePerCategory,
        };
      })(),
      totalContractValue: po.totalContractValue ?? '', sacCode: po.sacCode || DEFAULT_SAC, hsnCode: po.hsnCode || '',
      serviceDescription: po.serviceDescription || '', startDate: po.startDate || '',
      actualMobilizationDate: po.actualMobilizationDate || po.actual_mobilization_date || '',
      endDate: po.endDate || '',
      billingType: po.billingType || po.poType || 'Monthly',
      remarks: po.remarks || '',
      ...resolveMtPaymentTermsForForm(po.paymentTerms || ''),
      poDate: po.poDate || '',
      poEffectiveDate: po.poEffectiveDate || po.po_effective_date || po.startDate || po.start_date || '',
      reimbursementType: parsePoReimbursementTypes(po.reimbursementType ?? po.reimbursement_type),
      reimbursementOther: po.reimbursementOther || po.reimbursement_other || '',
      priceEscalationEnabled: po.priceEscalationEnabled === true || po.price_escalation_enabled === true,
      rateEscalationCount: clampRateEscalationCount(
        po.rateEscalationCount ?? po.rate_escalation_count ?? 1
      ),
      pincode: normalizePoPincode(po.pincode),
      shipToPincode: normalizePoPincode(po.shipToPincode ?? po.ship_to_pincode),
      billToShipToPinSame: deriveBillToShipToPinSameForPoEntry(po),
      materialCodeRequired: !!po.materialCodeRequired,
      ...(() => {
        const duty = resolveDutyPatternForForm(
          po.dutyPattern || po.duty_pattern || '',
          po.customDutyPattern || po.custom_duty_pattern || ''
        );
        const startDate = po.startDate || po.start_date || '';
        const endDate = po.endDate || po.end_date || '';
        const totalContractValue = po.totalContractValue ?? po.total_contract_value ?? '';
        const savedMonthly =
          po.monthlyValue ?? po.monthly_value ?? null;
        const calc = computeMonthlyValueFromContract(totalContractValue, startDate, endDate);
        const hasSavedMonthly = savedMonthly !== '' && savedMonthly != null;
        // Keep the saved monthly value on Edit. Recalculate only when nothing was stored.
        const monthlyValue = hasSavedMonthly
          ? String(savedMonthly)
          : calc !== ''
            ? String(calc)
            : '';
        return {
          ...duty,
          relieverScope: normalizeRelieverScopeValue(po.relieverScope || po.reliever_scope || ''),
          accommodationScope: normalizeAccommodationTransportScopeValue(
            po.accommodationScope || po.accommodation_scope || ''
          ),
          transportationScope: normalizeAccommodationTransportScopeValue(
            po.transportationScope || po.transportation_scope || ''
          ),
          monthlyValue,
          monthlyValueManual: hasSavedMonthly,
        };
      })(),
      withFireTender: isFireTenderWithCrewLine(verticalResolved) || !!(po.withFireTender ?? po.with_fire_tender),
      poCopyFiles: Array.isArray(po.poCopyFiles || po.po_copy_files)
        ? (po.poCopyFiles || po.po_copy_files).map((f, i) => ({
            key: f.key || f.path || `po-copy-${i}-${f.name || ''}`,
            name: f.name || '',
            size: f.size || 0,
            type: f.type || '',
            path: f.path || null,
            storage: f.storage || null,
          }))
        : [],
      scopeOfWorkFiles: Array.isArray(po.scopeOfWorkFiles || po.scope_of_work_files)
        ? (po.scopeOfWorkFiles || po.scope_of_work_files).map((f, i) => ({
            key: f.key || f.path || `sow-${i}-${f.name || ''}`,
            name: f.name || '',
            size: f.size || 0,
            type: f.type || '',
            path: f.path || null,
            storage: f.storage || null,
          }))
        : [],
      penaltyClauseFiles: Array.isArray(po.penaltyClauseFiles || po.penalty_clause_files)
        ? (po.penaltyClauseFiles || po.penalty_clause_files).map((f, i) => ({
            key: f.key || f.path || `penalty-${i}-${f.name || ''}`,
            name: f.name || '',
            size: f.size || 0,
            type: f.type || '',
            path: f.path || null,
            storage: f.storage || null,
          }))
        : [],
      monthlyDutyQtyMode:
        (po.billingType || po.poType) === 'Monthly'
          ? (po.monthlyDutyQtyMode || po.monthly_duty_qty_mode || 'po_geometry')
          : '',
      lumpSumBillingMode:
        (po.billingType || po.poType) === 'Lump Sum'
          ? normalizeLumpSumBillingModeForForm(rawLumpSumBillingMode)
          : '',
      lumpSumTruckCumulateFinalInvoiceLines:
        (po.billingType || po.poType) === 'Lump Sum' && isTruckCumulateMode(rawLumpSumBillingMode),
      invoiceTermsText: po.invoiceTermsText || '',
      sellerCin: po.sellerCin || '',
      sellerPan: po.sellerPan || '',
      msmeRegistrationNo: po.msmeRegistrationNo || '',
      msmeClause: po.msmeClause || '',
      gstSupplyType: po.gstSupplyType || 'intra',
      isSez: String(po.gstSupplyType || '').trim().toLowerCase() === 'sez_zero' ? 'yes' : 'no',
      revisedPO: !!po.revisedPO, renewalPending: !!po.renewalPending,
      approvalStatus: po.approvalStatus || APPROVAL_STATUS.DRAFT,
      poBasis: resolveBillingPoBasis(po) === PO_BASIS_WITHOUT_PO ? PO_BASIS_WITHOUT_PO : PO_BASIS_WITH_PO,
    });
    setGstinError('');
    setContactError('');
    setGstTypeError('');
    setSaveError('');
    skipSiteOcConfirmRef.current = false;
    setSiteOcSaveConfirmOpen(false);
    setShowForm(true);
  };

  const handleGstinBlur = () => {
    if (formData.gstin && !validateGSTIN(formData.gstin)) setGstinError('GSTIN must be 15-digit alphanumeric (e.g. 27AABCU9603R1ZM)');
    else setGstinError('');
  };

  const addRateRow = () =>
    setFormData((prev) => ({
      ...prev,
      ratePerCategory: [...prev.ratePerCategory, emptyRateCategoryRow()],
    }));
  const updateRateRow = (idx, field, value) =>
    setFormData((prev) => {
      const rates = Array.isArray(prev.ratePerCategory) ? [...prev.ratePerCategory] : [];
      while (rates.length <= idx) rates.push(emptyRateCategoryRow());
      return { ...prev, ratePerCategory: rates.map((r, i) => (i === idx ? { ...r, [field]: value } : r)) };
    });
  const removeRateRow = (idx) => {
    if (formData.ratePerCategory.length <= 1) return;
    setFormData((prev) => ({ ...prev, ratePerCategory: prev.ratePerCategory.filter((_, i) => i !== idx) }));
  };
  const addManpowerDetailRow = () =>
    setFormData((prev) => {
      const nextManpower = [...(prev.manpowerDetails || []), emptyManpowerDetailRow()];
      return {
        ...prev,
        manpowerDetails: nextManpower,
        ratePerCategory: syncRateRowsFromDetails(prev.ratePerCategory, nextManpower),
      };
    });
  const updateManpowerDetailRow = (idx, field, value) =>
    setFormData((prev) => {
      const nextManpower = (prev.manpowerDetails || []).map((row, i) =>
        i === idx
          ? {
              ...row,
              [field]: value,
              ...(field === 'itemType' && value === CREW_ITEM_TENDER
                ? { dutyPattern: '', customDutyPattern: '' }
                : {}),
              ...(field === 'dutyPattern' && value !== DUTY_PATTERN_CUSTOM
                ? { customDutyPattern: '' }
                : {}),
            }
          : row
      );
      const next =
        field === 'designation' || field === 'noOfManpower' || field === 'itemType'
          ? {
              ...prev,
              manpowerDetails: nextManpower,
              ratePerCategory: syncRateRowsFromDetails(prev.ratePerCategory, nextManpower),
            }
          : { ...prev, manpowerDetails: nextManpower };
      return next;
    });
  const removeManpowerDetailRow = (idx) => {
    if ((formData.manpowerDetails || []).length <= 1) return;
    setFormData((prev) => {
      const nextManpower = (prev.manpowerDetails || []).filter((_, i) => i !== idx);
      const rates = Array.isArray(prev.ratePerCategory) ? [...prev.ratePerCategory] : [];
      // Drop the aligned rate row when removing a manpower line (keep at least one rate row).
      const nextRates =
        rates.length > 1 && idx < rates.length
          ? rates.filter((_, i) => i !== idx)
          : rates.length
            ? rates
            : [emptyRateCategoryRow()];
      return {
        ...prev,
        manpowerDetails: nextManpower,
        ratePerCategory: nextRates.length ? nextRates : [emptyRateCategoryRow()],
      };
    });
  };
  const handleDateInputChange = (field, value) => {
    if (!isValidDateInputValue(value)) return;
    setFormData((prev) => {
      const next = {
        ...prev,
        [field]: normalizeDateInputValue(value),
        monthlyValueManual: false,
      };
      const total =
        editId && String(next.newCycleTotalContractValue || '').trim() !== ''
          ? next.newCycleTotalContractValue
          : next.totalContractValue;
      const calc = computeMonthlyValueFromContract(total, next.startDate, next.endDate);
      return { ...next, monthlyValue: calc === '' ? '' : String(calc) };
    });
  };

  const handleContractValueChange = (value) => {
    setFormData((prev) => {
      const next = { ...prev, totalContractValue: value, monthlyValueManual: false };
      const calc = computeMonthlyValueFromContract(next.totalContractValue, next.startDate, next.endDate);
      return { ...next, monthlyValue: calc === '' ? '' : String(calc) };
    });
  };

  const handleNewCycleContractValueChange = (value) => {
    setFormData((prev) => ({ ...prev, newCycleTotalContractValue: value }));
  };

  const savePO = async (options = {}) => {
    if (savingPo) return;
    const asDraft = options?.draft === true || draftSaveRef.current;
    if (options?.draft === true) draftSaveRef.current = true;
    if (asDraft) submitAfterSaveRef.current = false;
    if (formWfLocked) {
      submitAfterSaveRef.current = false;
      draftSaveRef.current = false;
      toast.warning('This PO/WO is waiting for approval and cannot be changed until it is approved or returned.');
      return;
    }
    const draftTarget = editId ? commercialPOs.find((p) => p.id === editId) : null;
    if (asDraft && draftTarget && !isCommercialPoDraft(draftTarget, formWfState)) {
      draftSaveRef.current = false;
      toast.warning('Only a draft can be saved as draft. Use Update for a PO/WO that is already in approval.');
      return;
    }
    if (canGstin && formData.gstin && !validateGSTIN(formData.gstin)) {
      setGstinError('Fix GSTIN before saving');
      toast.warning('Fix GSTIN before saving.');
      return;
    }
    const contactPersons = normalizeContactPersonsList(formData.contactPersons, formData);
    const primaryContact = syncPrimaryContactFields(contactPersons);
    if (canContactPoc) {
      const invalidContactNumber = contactPersons.find(
        (row) => row.contactNumber && normalizeContactNumber(row.contactNumber).length !== 10
      );
      if (invalidContactNumber) {
        setContactError('Contact Number must be exactly 10 digits.');
        toast.warning('Contact Number must be exactly 10 digits.');
        return;
      }
    }
    // Validate GST type (derived from place of supply + SEZ) against state
    if (!asDraft && (canPlaceOfSupply || canBillingAddress)) {
      const resolvedGst = resolveGstSupplyTypeFromForm({
        isSez: formData.isSez,
        placeOfSupply: formData.placeOfSupply,
      });
      const gstErr = validateGstSupplyTypeForState(formData.placeOfSupply, formData.billingAddress, resolvedGst);
      if (gstErr) {
        setGstTypeError(gstErr);
        toast.warning(gstErr);
        return;
      }
    }
    setGstTypeError('');
    setSaveError('');
    if (typeof clearBillingError === 'function') clearBillingError();

    const isWithoutPo = formData.poBasis === PO_BASIS_WITHOUT_PO;
    const dummies = buildWithoutPoDummyIds({
      verticalLabel: formData.vertical || 'Manpower',
      ocSeries: formData.ocSeries || nextSeries,
    });
    // OC No. is Finance-owned (Finance → Master PO At Glance). Commercial never enters or changes it:
    // a new PO/WO saves none, an existing one keeps exactly the billing.po_wo.oc_number it already has.
    const storedPoForOc = editId ? commercialPOs.find((p) => p.id === editId) : null;
    const ocNum = String(storedPoForOc?.ocNumber ?? storedPoForOc?.oc_number ?? '').trim();
    const paddedVendorForSave = !isWithoutPo ? String(formData.vendorCodeDigits ?? '').trim() : '';
    // A failed/partial save leaves this new PO in the list under its pending id. A retry must
    // not treat that row as a conflicting or prior PO (it would block the retry, or blank the
    // PO/WO number as if renewing itself).
    const selfPoId = editId ?? pendingCreateIdRef.current ?? null;
    const posExceptSelf = selfPoId
      ? commercialPOs.filter((p) => String(p.id) !== String(selfPoId))
      : commercialPOs;
    const priorActivePo =
      !editId ? getLatestPoForSiteOc(posExceptSelf, formData.siteId.trim(), ocNum) : null;
    const newPoWo = String(formData.newCyclePoWoNumber || '').trim();
    const legacyPoWo = String(formData.poWoNumber || '').trim();
    const trimmedPoWoNumber =
      newPoWo ||
      (editId ? legacyPoWo : priorActivePo ? '' : legacyPoWo) ||
      (isWithoutPo ? dummies.poWoNumber : '');
    const prevPo = editId ? commercialPOs.find((p) => p.id === editId) : null;
    const siteIdForSave = formData.siteId.trim() || prevPo?.siteId || prevPo?.site_id || '';
    const conflictStart = canStartDate ? (formData.startDate || '') : (prevPo?.startDate || prevPo?.start_date || formData.startDate || '');
    const conflictEnd = canEndDate ? (formData.endDate || '') : (prevPo?.endDate || prevPo?.end_date || formData.endDate || '');
    const conflictPoWo = canPoFinancials
      ? trimmedPoWoNumber
      : (prevPo?.poWoNumber || prevPo?.po_wo_number || trimmedPoWoNumber);
    const conflictOc = ocNum;
    if (canPoFinancials || canOcNumber || canStartDate || canEndDate || !editId) {
      const poSaveConflict = findCommercialPoSaveConflict(
        commercialPOs,
        {
          siteId: siteIdForSave,
          ocNumber: conflictOc,
          poWoNumber: conflictPoWo,
          startDate: conflictStart,
          endDate: conflictEnd,
        },
        { excludePoId: selfPoId }
      );
      if (poSaveConflict) {
        setSaveError(poSaveConflict.message);
        toast.warning(poSaveConflict.message);
        return;
      }
    }
    const primaryTotalEmpty =
      formData.totalContractValue === '' || formData.totalContractValue == null;
    if (!asDraft && canPaymentTerms && formData.paymentTerms === CUSTOM_MT_PAYMENT_TERM && !String(formData.customPaymentTerms || '').trim()) {
      setSaveError('Enter payment terms or choose a preset.');
      toast.warning('Enter payment terms or choose a preset.');
      return;
    }
    if (!asDraft && canPoFinancials && !isWithoutPo && !trimmedPoWoNumber) {
      const msg = !editId && priorActivePo
        ? 'Enter the new active PO/WO number.'
        : 'Enter PO/WO number.';
      setSaveError(msg);
      toast.warning(msg);
      return;
    }
    if (!asDraft && canPoFinancials && isWithoutPo && !trimmedPoWoNumber) {
      setSaveError('Could not assign dummy PO/WO identifier.');
      toast.warning('Could not assign dummy PO/WO identifier.');
      return;
    }
    const trainingSelected = isTrainingVertical(formData.vertical);
    // Training invoices use straight Quantity × Rate math; avoid monthly duty-geometry modes.
    const poType = trainingSelected
      ? 'Per Day'
      : (ALLOWED_MANPOWER_PO_TYPES.has(formData.billingType) ? formData.billingType : 'Monthly');
    const syncedRateRows = syncRateRowsFromDetails(formData.ratePerCategory, formData.manpowerDetails);
    const rateRowsForSave =
      editId &&
      prevPo &&
      commercialPoRatesAreBlankPlaceholder(syncedRateRows) &&
      !commercialPoRatesAreBlankPlaceholder(prevPo.ratePerCategory)
        ? prevPo.ratePerCategory
        : syncedRateRows;
    const rates = rateRowsForSave.map((r) => {
      const enabled = formData.priceEscalationEnabled === true;
      const count = enabled ? clampRateEscalationCount(formData.rateEscalationCount) : 0;
      const savedFields = commercialPoRateSaveFields(r);
      return {
        description: savedFields.description,
        hsnSac: savedFields.hsnSac,
        materialCode: savedFields.materialCode,
        qty: savedFields.qty,
        rate: Number(r.rate) || 0,
        penalty:
          formData.billingType === 'Lump Sum'
            ? Math.max(0, Number(r.penalty) || 0)
            : 0,
        rateEscalation1: enabled && count >= 1 ? optionalEscalationAmount(r.rateEscalation1) : null,
        rateEscalation2: enabled && count >= 2 ? optionalEscalationAmount(r.rateEscalation2) : null,
        rateEscalation3: enabled && count >= 3 ? optionalEscalationAmount(r.rateEscalation3) : null,
        rateEscalation4: enabled && count >= 4 ? optionalEscalationAmount(r.rateEscalation4) : null,
      };
    });
    const primaryTotalNum = primaryTotalEmpty
      ? (formData.newCycleTotalContractValue !== '' && formData.newCycleTotalContractValue != null
          ? Number(formData.newCycleTotalContractValue) || 0
          : 0)
      : Number(formData.totalContractValue) || 0;

    const totalVal = primaryTotalNum;
    const totalContractMonthVal =
      poType === 'Lump Sum'
        ? Number(formData.totalContractMonth) || null
        : null;
    const monthlyContractValueVal =
      totalContractMonthVal && totalContractMonthVal > 0
        ? Math.round((totalVal / totalContractMonthVal) * 100) / 100
        : null;
    const mtPayment = deriveMtPaymentTermPayload(formData.paymentTerms, formData.customPaymentTerms);
    const canAddNewCycle = isAfterContractEnd(formData.endDate);
    const hasNewCycle =
      String(formData.newCyclePoWoNumber || '').trim() &&
      formData.newCycleTotalContractValue !== '' &&
      formData.newCycleTotalContractValue != null;
    // Renewal cycle is optional until contract end; ignore new-cycle fields until then.
    const addingRenewalCycle = Boolean(canPoFinancials && editId && canAddNewCycle && hasNewCycle);
    const newId =
      editId ??
      pendingCreateIdRef.current ??
      newUuid();
    if (!editId) pendingCreateIdRef.current = newId;
    const nowIso = new Date().toISOString();
    const historyPrev = Array.isArray(prevPo?.updateHistory) ? [...prevPo.updateHistory] : [];
    const approvalFields = editId
      ? preservePoApprovalFieldsFromPrevious(prevPo)
      : clearedPoApprovalFields();
    if (asDraft) {
      historyPrev.push(draftSaveHistoryEntry({ at: nowIso, userId: user?.id, previousHistory: historyPrev }));
    } else if (editId && prevPo) {
      historyPrev.push({
        at: nowIso,
        summary: 'PO/WO updated',
      });
    }
    const contactHistorySourcePo = editId ? prevPo : priorActivePo;
    const contactHistoryLog = buildContactHistoryLogForSave({
      prevLog: contactHistorySourcePo?.contactHistoryLog || [],
      prevCoordinator: contactHistorySourcePo?.currentCoordinator || '',
      prevContactNumber: contactHistorySourcePo?.contactNumber || '',
      currentCoordinator: primaryContact.currentCoordinator,
      contactNumber: primaryContact.contactNumber,
      startDate: formData.startDate || nowIso.slice(0, 10),
      asOfDate: nowIso.slice(0, 10),
    }).map((row, idx, arr) =>
      idx === arr.length - 1 && !row.to
        ? {
            ...row,
            email: primaryContact.contactEmail || row.email || '',
            designation: primaryContact.contactDesignation || row.designation || '',
          }
        : row
    );
    const historyWithContacts = withContactPersonsHistorySnapshot(historyPrev, contactPersons);
    const historyWithRates = appendRatesHistoryIfChanged(
      historyWithContacts,
      rates,
      editId ? prevPo?.ratePerCategory : null,
      nowIso
    );
    const historyFinal = historyWithRates;
    const monthlyValueNum = (() => {
      if (!formData.monthlyValueManual) {
        const recalc = computeMonthlyValueFromContract(totalVal, formData.startDate, formData.endDate);
        if (recalc !== '') {
          const n = Number(recalc);
          return Number.isFinite(n) ? n : null;
        }
      }
      if (formData.monthlyValue === '' || formData.monthlyValue == null) return null;
      const n = Number(formData.monthlyValue);
      return Number.isFinite(n) ? n : null;
    })();
    const po = {
      id: newId, siteId: formData.siteId.trim() || `SITE-${String(newId).slice(0, 8)}`,
      locationName: formData.locationName.trim() || formData.legalName.trim() || '',
      legalName: formData.legalName.trim(),
      billingAddress: formData.billingAddress.trim(),
      shippingAddress:
        showSameAsShipControls && formData.billToShipToPinSame !== false
          ? ''
          : formData.shippingAddress.trim(),
      placeOfSupply: formData.placeOfSupply.trim(),
      gstin: formData.gstin.trim().toUpperCase(),
      panNumber: (formData.panNumber || '').trim().toUpperCase(),
      currentCoordinator: primaryContact.currentCoordinator,
      contactDesignation: primaryContact.contactDesignation,
      contactNumber: primaryContact.contactNumber,
      contactEmail: primaryContact.contactEmail,
      contactPersons,
      vendorCode: isWithoutPo
        ? (formData.vendorCode || '').trim()
        : paddedVendorForSave || parseStructuredOcMt(ocNum)?.vendorPadded || '',
      gstSupplyType: resolveGstSupplyTypeFromForm({
        isSez: formData.isSez,
        placeOfSupply: formData.placeOfSupply,
      }),
      contactHistoryLog,
      ocNumber: ocNum,
      ocSeries: isWithoutPo
        ? formData.ocSeries || nextSeries
        : parseStructuredOcMt(ocNum)?.vendorPadded || paddedVendorForSave || '',
      // Prefer explicitly selected vertical; OC segment can be stale if user edits OC manually.
      vertical:
        formData.vertical ||
        (formData.ocNumber && formData.ocNumber.split('-')[1]) ||
        'Manpower',
      poWoNumber: trimmedPoWoNumber,
      renewalCycles:
        priorActivePo && !editId
          ? buildRenewalCyclesForNewSiteOcPo(priorActivePo)
          : Array.isArray(formData.renewalCycles)
            ? formData.renewalCycles
            : [],
      ratePerCategory: rates.length ? rates : [{ description: 'Other', hsnSac: '', materialCode: '', qty: 0, rate: 0, penalty: 0 }], totalContractValue: totalVal,
      totalContractMonth: totalContractMonthVal,
      monthlyContractValue: monthlyContractValueVal,
      sacCode: String(formData.sacCode || formData.hsnCode || '').trim(),
      hsnCode: String(formData.hsnCode || formData.sacCode || '').trim(),
      serviceDescription: formData.serviceDescription.trim(),
      startDate: formData.startDate || '',
      actualMobilizationDate: formData.actualMobilizationDate || '',
      endDate: formData.endDate || '', billingType: poType,
      billingCycle: null,
      remarks: formData.remarks.trim(),
      paymentTerms: mtPayment.paymentTerms || formData.paymentTerms.trim() || null,
      poDate: formData.poDate || null,
      poEffectiveDate:
        (formData.poEffectiveDate && String(formData.poEffectiveDate).trim()) ||
        formData.startDate ||
        null,
      reimbursementType: serializePoReimbursementTypes(formData.reimbursementType),
      reimbursementOther: poReimbursementHasOther(formData.reimbursementType)
        ? String(formData.reimbursementOther || '').trim() || null
        : null,
      priceEscalationEnabled: formData.priceEscalationEnabled === true,
      rateEscalationCount:
        formData.priceEscalationEnabled === true
          ? clampRateEscalationCount(formData.rateEscalationCount)
          : null,
      pincode: String(formData.pincode || '').trim() || null,
      shipToPincode:
        canPincodeShipTo && !canPincodeBillTo
          ? (String(formData.shipToPincode || '').trim() || null)
          : shipToPincodeForPoSave(formData),
      materialCodeRequired: !!formData.materialCodeRequired,
      poReceivedDate: null,
      paymentTermMode: mtPayment.paymentTermMode,
      paymentTermDays: mtPayment.paymentTermDays,
      advancePercent: null,
      dutyPattern: null,
      customDutyPattern: null,
      relieverScope: normalizeRelieverScopeValue(formData.relieverScope) || null,
      accommodationScope: normalizeAccommodationTransportScopeValue(formData.accommodationScope) || null,
      transportationScope: normalizeAccommodationTransportScopeValue(formData.transportationScope) || null,
      manpowerDetails: (() => {
        const crewLine = isFireTenderWithCrewLine(formData.vertical);
        const persisted = persistManpowerDetailRows(formData.manpowerDetails, {
          crewLine,
          rateRows: rateRowsForSave,
        });
        if (
          editId &&
          prevPo &&
          persisted.length === 0 &&
          commercialPoManpowerRowsHaveContent(prevPo.manpowerDetails)
        ) {
          return persistManpowerDetailRows(prevPo.manpowerDetails, {
            crewLine,
            rateRows: prevPo.ratePerCategory,
          });
        }
        return persisted;
      })(),
      monthlyValue: Number.isFinite(monthlyValueNum) ? monthlyValueNum : null,
      withFireTender: isFireTenderWithCrewLine(formData.vertical) || !!formData.withFireTender,
      poCopyFiles: fileMetaForPersist(formData.poCopyFiles),
      scopeOfWorkFiles: fileMetaForPersist(formData.scopeOfWorkFiles),
      penaltyClauseFiles: fileMetaForPersist(formData.penaltyClauseFiles),
      monthlyDutyQtyMode: null,
      lumpSumBillingMode: null,
      invoiceTermsText: formData.invoiceTermsText.trim(),
      sellerCin: (formData.sellerCin || '').trim(),
      sellerPan: (formData.sellerPan || '').trim(),
      msmeRegistrationNo: (formData.msmeRegistrationNo || '').trim(),
      msmeClause: (formData.msmeClause || '').trim(),
      revisedPO: formData.revisedPO, renewalPending: formData.renewalPending,
      status: formData.endDate && new Date(formData.endDate) < new Date() ? 'expired' : 'active',
      ...approvalFields,
      updateHistory: historyFinal,
      created_at: prevPo?.created_at || prevPo?.createdAt || nowIso,
      createdAt: prevPo?.createdAt || prevPo?.created_at || nowIso,
      updated_at: nowIso,
      updatedAt: nowIso,
      // Preserve supplementary workflow fields on edit
      isSupplementary: !!prevPo?.isSupplementary,
      supplementaryParentPoId: prevPo?.supplementaryParentPoId || null,
      supplementarySeq: prevPo?.supplementarySeq || null,
      supplementaryRequestStatus: prevPo?.supplementaryRequestStatus || null,
      supplementaryReason: prevPo?.supplementaryReason || null,
      supplementaryRequestedAt: prevPo?.supplementaryRequestedAt || null,
      supplementaryApprovedAt: prevPo?.supplementaryApprovedAt || null,
      billingWithoutPo: isWithoutPo,
      moduleType: COMMERCIAL_MODULE_MANPOWER_TRAINING,
    };

    if (addingRenewalCycle) {
      po.renewalCycles = [
        ...(po.renewalCycles || []),
        makeCycle({
          poWoNumber: formData.newCyclePoWoNumber,
          totalContractValue: formData.newCycleTotalContractValue,
          startDate: formData.startDate,
          endDate: formData.endDate,
          approvedAt: null,
        }),
      ];
    }
    const poToSave = applyPoEntryFieldAclOnSave({
      nextPo: po,
      prevPo,
      userProfile,
    });

    // Soft confirm only: another PO/WO already exists for this Site + OC (hard rules unchanged).
    const existingForSiteOc = getPosForSiteOc(commercialPOs, siteIdForSave, conflictOc, {
      excludePoId: selfPoId,
    });
    if (existingForSiteOc.length > 0 && !skipSiteOcConfirmRef.current) {
      setSiteOcSaveConfirmOpen(true);
      return;
    }
    skipSiteOcConfirmRef.current = false;
    setSiteOcSaveConfirmOpen(false);
    const savingDraft = draftSaveRef.current;

    setSavingPo(true);
    try {
      if (editId) {
        await setCommercialPOs((prev) => prev.map((p) => (p.id === editId ? poToSave : p)));
      } else {
        const supersedeId = savingDraft ? null : priorActivePo?.id;
        await setCommercialPOs((prev) => {
          const withoutSelf = (prev || []).filter((p) => String(p.id) !== String(poToSave.id));
          const next = supersedeId
            ? withoutSelf.map((p) =>
                p.id === supersedeId
                  ? {
                      ...p,
                      status: COMMERCIAL_PO_STATUS_SUPERSEDED,
                      updated_at: nowIso,
                      updatedAt: nowIso,
                    }
                  : p
              )
            : withoutSelf;
          return [...next, poToSave];
        });
      }
      setSaveError('');
      pendingCreateIdRef.current = null;
      setShowForm(false);
      setEditId(null);
      setFormData(initialForm);
      draftSaveRef.current = false;
      toast.success(savingDraft ? (editId ? 'Draft updated.' : 'Draft saved.') : editId ? 'PO/WO updated.' : 'PO/WO saved.');
      if (!savingDraft && submitAfterSaveRef.current) {
        submitAfterSaveRef.current = false;
        try {
          await submitPoWf(poToSave.id);
          toast.success('Submitted to the Commercial Manager for approval.');
        } catch (wfErr) {
          toast.warning(`Saved, but not submitted: ${poWfErrorMessage(wfErr)}`);
        }
      }
    } catch (err) {
      submitAfterSaveRef.current = false;
      draftSaveRef.current = false;
      const msg = err?.message || 'Could not save PO/WO to the database.';
      setSaveError(msg);
      toast.warning(msg);
    } finally {
      setSavingPo(false);
    }
  };

  const deletePO = async (id) => { if (await confirmDialog({ title: "Delete PO", message: 'Delete this PO? Billing may be affected.', confirmLabel: "Delete", tone: "danger" })) setCommercialPOs((prev) => prev.filter((p) => p.id !== id)); };
  const poForHistory = viewHistoryPoId ? commercialPOs.find((p) => p.id === viewHistoryPoId) : null;
  const poForView = viewPoId ? commercialPOs.find((p) => p.id === viewPoId) : null;
  /** Finance-owned OC details for the PO being viewed (read-only; see FinanceOcDetails). */
  const financeOcForView = useFinanceOcDetails(poForView?.id);
  const financeOcViewValues = financeOcValues(financeOcForView.details);
  const poForViewOcNo = poForView ? resolveCommercialOcNo(poForView, financeOcForView.details).value : '';
  const poRatesHistorySnapshots = useMemo(() => {
    if (!poForHistory) return [];
    const snapshots = collectRatesHistorySnapshots(poForHistory);
    if (!snapshots.length) return [];
    const currentFp = ratesHistoryFingerprint(poForHistory.ratePerCategory);
    const last = snapshots[snapshots.length - 1];
    // Drop a trailing snapshot that only duplicates current rates with no prior/diff.
    // Keep it when it stores old→new (the change that produced current rates).
    if (last && ratesHistoryFingerprint(last.rates) === currentFp) {
      const hasTransition =
        (Array.isArray(last.previousRates) && last.previousRates.length > 0) ||
        (Array.isArray(last.lineDiffs) && last.lineDiffs.length > 0);
      if (!hasTransition) return snapshots.slice(0, -1);
    }
    return snapshots;
  }, [poForHistory]);
  const poNumberHistoryRows = useMemo(() => {
    if (!poForHistory) return [];
    const siteId = poForHistory.siteId || poForHistory.site_id || '';
    const ocNumber = poForHistory.ocNumber || poForHistory.oc_number || '';
    if (siteId && ocNumber) {
      return collectSiteOcPoNumberHistory(commercialPOs, siteId, ocNumber);
    }
    const rows = (poForHistory.renewalCycles || poForHistory.renewal_cycles || []).map((c) => ({
      poWoNumber: c.po_wo_number,
      startDate: c.start_date,
      endDate: c.end_date,
      isCurrentOnRow: false,
    }));
    rows.push({
      poWoNumber: poForHistory.poWoNumber || poForHistory.po_wo_number,
      startDate: poForHistory.startDate || poForHistory.start_date,
      endDate: poForHistory.endDate || poForHistory.end_date,
      isCurrentOnRow: true,
    });
    return rows.filter((r) => String(r.poWoNumber || '').trim());
  }, [poForHistory, commercialPOs]);
  const isLumpSumMode = formData.billingType === 'Lump Sum';
  const isLumpSumPenaltyMode = formData.billingType === 'Lump Sum';
  const visibleRateEscalationCount =
    formData.priceEscalationEnabled === true
      ? clampRateEscalationCount(formData.rateEscalationCount)
      : 0;
  const monthlyContractValue =
    isLumpSumMode && Number(formData.totalContractMonth) > 0
      ? Math.round(
          ((editId && String(formData.newCycleTotalContractValue || '').trim() !== ''
            ? Number(formData.newCycleTotalContractValue) || 0
            : Number(formData.totalContractValue) || 0) /
            Number(formData.totalContractMonth)) *
            100
        ) / 100
      : '';

  return (
    <PageShell className="w-full overflow-y-auto p-4 sm:p-6">
      <PageTaskHeader title="PO / WO Management" subtitle="Create and maintain commercial purchase and work orders.">
        <PrimaryButton type="button" onClick={handleOpenAdd} icon={Plus}>
          Add PO/WO
        </PrimaryButton>
      </PageTaskHeader>
      {billingError ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <p className="min-w-0">{billingError}</p>
          {typeof clearBillingError === 'function' ? (
            <button
              type="button"
              onClick={clearBillingError}
              className="shrink-0 text-amber-800 font-medium underline"
            >
              Dismiss
            </button>
          ) : null}
        </div>
      ) : null}
      {dashboardView ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <p className="min-w-0">
            Showing <strong>{dashboardView.label}</strong> from Commercial Dashboard
            {dashboardView.ids?.length ? ` · ${dashboardView.ids.length} record(s)` : ""}.
          </p>
          <button
            type="button"
            onClick={clearDashboardView}
            className="shrink-0 text-sky-800 font-medium underline"
          >
            Clear filter
          </button>
        </div>
      ) : null}
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm text-emerald-950">
        <p className="min-w-0 leading-snug">
          <span className="font-semibold">Next — Billing:</span> After saving the PO/WO, open{' '}
          <strong>Billing</strong>, choose the <strong>same vertical</strong> (team-wise dropdown), then{' '}
          <strong>Create Invoice</strong>.
        </p>
        <Link
          to="/app/billing/create-invoice"
          className="shrink-0 inline-flex items-center justify-center rounded-lg bg-emerald-600 text-white px-4 py-2.5 text-sm font-semibold hover:bg-emerald-700 shadow-sm"
        >
          Go to Billing → Create Invoice
        </Link>
      </div>
      <div className="flex flex-col sm:flex-row gap-3 sm:items-stretch sm:gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
          <input
            type="text"
            placeholder="Search by OC, PO number, client, location..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            aria-label="Search POs"
          />
        </div>
        <div className="shrink-0 w-full sm:w-52">
          <label htmlFor="sales-po-entry-department-filter" className="sr-only">
            Department
          </label>
          <select
            id="sales-po-entry-department-filter"
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="">All departments</option>
            {VERTICALS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
        {departmentFilter === 'Manpower' ? (
          <div className="shrink-0 w-full sm:w-52">
            <label htmlFor="sales-po-entry-billing-type-filter" className="sr-only">
              Billing type
            </label>
            <select
              id="sales-po-entry-billing-type-filter"
              value={manpowerBillingTypeFilter}
              onChange={(e) => setManpowerBillingTypeFilter(e.target.value)}
              className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              <option value="">All billing types</option>
              {MANPOWER_BILLING_TYPE_FILTERS.map((type) => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="shrink-0 w-full sm:w-40">
          <label htmlFor="sales-po-list-approval-filter" className="sr-only">
            Approval status
          </label>
          <select
            id="sales-po-list-approval-filter"
            value={listApprovalFilter}
            onChange={(e) => setListApprovalFilter(e.target.value)}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="">All statuses</option>
            <option value="draft">Draft</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>
        <div className="shrink-0 w-full sm:w-48">
          <label htmlFor="sales-po-list-po-basis-filter" className="sr-only">
            PO basis
          </label>
          <select
            id="sales-po-list-po-basis-filter"
            value={listPoBasisFilter}
            onChange={(e) => setListPoBasisFilter(e.target.value)}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="">All — With / Without PO</option>
            <option value="with_po">With PO only</option>
            <option value="without_po">Without PO only</option>
          </select>
        </div>
        <div className="shrink-0 w-full sm:w-44">
          <label htmlFor="sales-po-list-sort-key" className="sr-only">
            Sort by
          </label>
          <select
            id="sales-po-list-sort-key"
            value={sortConfig.key}
            onChange={(e) => setSortConfig((prev) => ({ ...prev, key: e.target.value }))}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="modified">Last modified</option>
            <option value="created">Last created</option>
            <option value="ocNumber">OC No.</option>
            <option value="client">Client</option>
            <option value="siteLocation">Location</option>
            <option value="poWo">PO/WO</option>
            <option value="startDate">Start date</option>
            <option value="endDate">End date</option>
            <option value="renewalDaysLeft">Renewal days left</option>
          </select>
        </div>
        <div className="shrink-0 w-full sm:w-36">
          <label htmlFor="sales-po-list-sort-direction" className="sr-only">
            Sort direction
          </label>
          <select
            id="sales-po-list-sort-direction"
            value={sortConfig.direction}
            onChange={(e) => setSortConfig((prev) => ({ ...prev, direction: e.target.value }))}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="desc">Descending</option>
            <option value="asc">Ascending</option>
          </select>
        </div>
      </div>
      <div className="rounded-xl border border-gray-300 overflow-hidden bg-info-soft">
        <div className="p-2">
          <div className="bg-white rounded-lg overflow-hidden">
            <div className="w-full max-w-full min-w-0 overflow-x-hidden">
              <table className="w-full min-w-0 max-w-full table-fixed border-collapse">
                <thead>
                  <tr>
                    <th className="px-1 py-2 text-center text-[9px] sm:text-[10px] font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[5%] md:w-[4%]">
                      Sr.
                    </th>
                    <th className="px-1 sm:px-1 py-2 text-center text-[9px] sm:text-[10px] font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[8%] md:w-[7%]">
                      PO?
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[20%] md:w-[13%] lg:w-[12%]">
                      <button type="button" onClick={() => toggleSort('ocNumber')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        OC No. {renderSortIndicator('ocNumber')}
                      </button>
                    </th>
                    <th className="hidden lg:table-cell px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[17%]">
                      <button type="button" onClick={() => toggleSort('client')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        Client Name {renderSortIndicator('client')}
                      </button>
                    </th>
                    <th className="hidden md:table-cell px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[14%] lg:w-[13%]">
                      <button type="button" onClick={() => toggleSort('siteLocation')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        Location {renderSortIndicator('siteLocation')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[14%] md:w-[12%] lg:w-[10%]">
                      <button type="button" onClick={() => toggleSort('poWo')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        PO/WO {renderSortIndicator('poWo')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[10%] md:w-[9%] lg:w-[8%]">
                      <button type="button" onClick={() => toggleSort('startDate')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        Start {renderSortIndicator('startDate')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[10%] md:w-[9%] lg:w-[8%]">
                      <button type="button" onClick={() => toggleSort('endDate')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        End {renderSortIndicator('endDate')}
                      </button>
                    </th>
                    <th className="px-1 sm:px-1.5 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[11%] md:w-[10%] lg:w-[9%]">
                      <button type="button" onClick={() => toggleSort('renewalDaysLeft')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black leading-tight">
                        Renewal days left {renderSortIndicator('renewalDaysLeft')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[16%] md:w-[16%] lg:w-[12%]">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {paginatedList.map((po, rowIdx) => {
                    const locationOnly = String(po.locationName || po.location_name || '').trim();
                    const isHighlighted = highlightedPoId && String(po.id) === String(highlightedPoId);
                    const startDateFmt =
                      formatDateDdMmYyyy(cleanCellText(po.startDate || po.start_date)) || '–';
                    const endDateFmt = formatDateDdMmYyyy(cleanCellText(po.endDate || po.end_date)) || '–';
                    const daysLeft = renewalDaysLeftFromEnd(po.endDate || po.end_date);
                    const renewalUrgent =
                      daysLeft != null &&
                      (daysLeft < 0 || daysLeft <= RENEWAL_DAYS_ALERT_THRESHOLD);
                    return (
                      <tr
                        id={poRowDomId(po.id)}
                        key={po.id}
                        className={[
                          'hover:bg-gray-50 align-top transition-colors',
                          isHighlighted ? 'bg-amber-50 ring-2 ring-inset ring-amber-400' : '',
                        ].join(' ')}
                      >
                        <td className="px-1 py-2 text-[9px] sm:text-[10px] text-center align-middle font-semibold text-gray-700">
                          {start + rowIdx + 1}
                        </td>
                        <td className="px-1 py-2 text-[9px] sm:text-[10px] text-center align-middle">
                          <span
                            className={`inline-flex px-1 py-0.5 rounded font-semibold ${
                              isPoWithoutPoBilling(po) ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'
                            }`}
                            title={isPoWithoutPoBilling(po) ? 'Billed without customer PO' : 'With PO'}
                          >
                            {isPoWithoutPoBilling(po) ? 'No' : 'Yes'}
                          </span>
                        </td>
                        <td className="px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-900 min-w-0 text-center">
                          <CommercialOcNoCell
                            ocNo={displayOcNo(po)}
                            wf={poWfStatusMap[po.id]}
                            approvalStatus={po.approvalStatus ?? po.approval_status}
                          />
                        </td>
                        <td className="hidden lg:table-cell px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 min-w-0 text-center">
                          <TextCell value={po.legalName || (isCommercialPoDraft(po, poWfStatusMap[po.id]) ? 'Draft' : '')} className="text-center" />
                        </td>
                        <td className="hidden md:table-cell px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 min-w-0 text-center">
                          <TextCell value={locationOnly} className="text-center" />
                        </td>
                        <td className="px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 text-center">
                          <TextCell value={po.poWoNumber} className="text-center" />
                        </td>
                        <td className="px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 text-center">
                          <span
                            className="font-mono tabular-nums tracking-tight truncate max-w-full block"
                            title={po.startDate || po.start_date ? formatDateDdMmYyyy(cleanCellText(po.startDate || po.start_date)) || String(po.startDate || po.start_date) : ''}
                          >
                            {startDateFmt}
                          </span>
                        </td>
                        <td className="px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 text-center">
                          <span
                            className="font-mono tabular-nums tracking-tight truncate max-w-full block"
                            title={po.endDate || po.end_date ? formatDateDdMmYyyy(cleanCellText(po.endDate || po.end_date)) || String(po.endDate || po.end_date) : ''}
                          >
                            {endDateFmt}
                          </span>
                        </td>
                        <td
                          className="px-1 sm:px-1.5 py-2 text-[10px] sm:text-xs text-center align-middle text-gray-700"
                          title={
                            daysLeft == null
                              ? 'No end date'
                              : daysLeft < 0
                                ? `Expired ${Math.abs(daysLeft)} day(s) ago`
                                : `${daysLeft} day(s) left until renewal / contract end`
                          }
                        >
                          {daysLeft == null ? (
                            <span className="text-gray-400">–</span>
                          ) : renewalUrgent ? (
                            <span className="inline-flex items-center justify-center min-w-[2.5rem] px-2 py-1 rounded-md border border-red-300 bg-red-100 text-red-800 font-bold font-mono tabular-nums shadow-sm">
                              {daysLeft}
                            </span>
                          ) : (
                            <span className="font-mono tabular-nums text-gray-700">
                              {daysLeft}
                            </span>
                          )}
                        </td>
                        <td className="px-1 sm:px-2 py-1.5 text-center min-w-0">
                          <div className="flex items-center justify-center gap-1 flex-wrap">
                            {!po.isSupplementary && (
                              <>
                                {po.supplementaryRequestStatus === SUPPLEMENTARY_STATUS.PENDING ? (
                                  <button
                                    type="button"
                                    disabled
                                    className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-700 opacity-80 cursor-not-allowed"
                                    title="Post-contract billing request pending"
                                  >
                                    S
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => requestSupplementaryBill(po)}
                                    disabled={!isAfterContractEnd(po.endDate || po.end_date)}
                                    className={[
                                      'inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border',
                                      isAfterContractEnd(po.endDate || po.end_date)
                                        ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                        : 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed',
                                    ].join(' ')}
                                    title={
                                      isAfterContractEnd(po.endDate || po.end_date)
                                        ? 'Request post-contract billing (after contract end)'
                                        : 'Available only after contract end date'
                                    }
                                  >
                                    S
                                  </button>
                                )}
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => setViewPoId(po.id)}
                              className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100"
                              title="View PO/WO"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button type="button" onClick={() => setViewHistoryPoId(po.id)} className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100" title="View History"><History className="w-4 h-4" /></button>
                            <button type="button" onClick={() => handleOpenEdit(po)} className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-600 hover:bg-blue-100" title={isCommercialPoDraft(po, poWfStatusMap[po.id]) ? 'Continue draft' : 'Edit'}><Pencil className="w-4 h-4" /></button>
                            <button type="button" onClick={() => deletePO(po.id)} className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-red-200 bg-red-50 text-red-600 hover:bg-red-100" title="Delete"><Trash2 className="w-4 h-4" /></button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filteredList.length === 0 && <div className="p-8 text-center text-gray-500">No PO/WO found. Add one to start.</div>}
          </div>
        </div>
      </div>

      {filteredList.length > 0 && (
        <div className="px-4 py-3 border border-gray-300 border-t-0 rounded-b-xl bg-gray-50 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-gray-600">
            Showing <span className="font-medium">{start + 1}</span>–
            <span className="font-medium">{Math.min(start + PAGE_SIZE, filteredList.length)}</span> of{' '}
            <span className="font-medium">{filteredList.length}</span> PO{filteredList.length !== 1 ? 's' : ''}
          </p>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => goToPage(safePage - 1)}
              disabled={safePage <= 1}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              aria-label="Previous page"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <span className="px-3 py-1.5 text-sm text-gray-700">
              Page <span className="font-medium">{safePage}</span> of <span className="font-medium">{totalPages}</span>
            </span>
            <button
              type="button"
              onClick={() => goToPage(safePage + 1)}
              disabled={safePage >= totalPages}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              aria-label="Next page"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}
      {showForm && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 flex items-start justify-center p-3 sm:p-4 lg:left-64">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-[min(96rem,100%)] my-6 sm:my-8 max-h-[90vh] overflow-y-auto border border-gray-200">
            <div className="px-6 py-4 border-b border-gray-200 sticky top-0 bg-white/95 backdrop-blur flex items-center justify-between">
              <div>
                <h3 className="text-lg font-semibold text-gray-900 leading-tight">{editId ? (isCommercialPoDraft(commercialPOs.find((p) => p.id === editId), formWfState) ? 'Edit draft' : 'Edit PO/WO') : 'Add PO/WO'}</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  {poFieldAclLabel
                    ? `Fields available for ${poFieldAclLabel} department.`
                    : 'Fill in the client, PO details, and billing rules.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  pendingCreateIdRef.current = null;
                  setSaveError('');
                  setShowForm(false);
                }}
                className="p-2 rounded-lg text-gray-500 hover:bg-gray-100"
                aria-label="Close"
                title="Close"
              >
                ×
              </button>
            </div>
            <div className="p-4 sm:p-6 space-y-5 bg-gray-50 [&_label]:text-[13px] [&_input]:text-sm [&_select]:text-sm [&_textarea]:text-sm">
              {showClientIdentitySection ? (
              <section className={PO_FORM_SECTION}>
                <div className="flex items-center justify-between gap-3 mb-4">
                  <h4 className="text-sm font-semibold text-gray-900">1. Client Identity</h4>
                </div>
                <div className={PO_FORM_GRID}>
                  {canLegalName ? (
                  <div className={PO_SPAN.mid}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-legal-name">
                      Client Name (for GST)
                    </label>
                    <ClientLegalNameAutocomplete
                      id="sales-po-legal-name"
                      value={formData.legalName}
                      onChange={(v) => setFormData((p) => ({ ...p, legalName: v }))}
                      profiles={clientProfilesFromPOs}
                      onApplySnapshot={handleApplyClientSnapshot}
                      placeholder="Type name or pick a saved client"
                    />
                  </div>
                  ) : null}
                  {canBillingAddress ? (
                  <div className={PO_SPAN.address}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Billing Address (with State)</label>
                    <input type="text" value={formData.billingAddress} onChange={(e) => { const v = e.target.value; setFormData((p) => ({ ...p, billingAddress: v })); if (canPlaceOfSupply) { const msg = validateGstSupplyTypeForState(formData.placeOfSupply, v, resolveGstSupplyTypeFromForm({ isSez: formData.isSez, placeOfSupply: formData.placeOfSupply })); setGstTypeError(msg); } }} className={PO_INPUT} placeholder="Full address including State" />
                  </div>
                  ) : null}
                  {(canPincodeBillTo || canLocationName || canPincodeShipTo || showShipToAddressFields) ? (
                  <PoClientPincodeFields
                    formData={formData}
                    setFormData={setFormData}
                    billToInputId="sales-po-pincode-bill"
                    shipToInputId="sales-po-pincode-ship"
                    sameCheckboxId="sales-po-pincode-same"
                    showBillTo={canPincodeBillTo}
                    showShipTo={canPincodeShipTo}
                    sameAsLabel="Bill address is same as ship address"
                    clearShippingAddressOnSame
                    billToBeside={
                      canLocationName && canPincodeBillTo ? (
                        <>
                          <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-location">
                            Location
                          </label>
                          <input
                            id="sales-po-location"
                            type="text"
                            value={formData.locationName}
                            onChange={(e) => setFormData((p) => ({ ...p, locationName: e.target.value }))}
                            className={PO_INPUT}
                            placeholder="Location (shown in PO / WO Management)"
                          />
                        </>
                      ) : null
                    }
                    shipToAddressBeside={
                      showShipToAddressFields ? (
                        <>
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            Consignee / Ship-to address
                          </label>
                          <textarea
                            value={formData.shippingAddress}
                            onChange={(e) =>
                              setFormData((p) => ({ ...p, shippingAddress: e.target.value }))
                            }
                            rows={2}
                            className={PO_INPUT}
                            placeholder="Ship-to / consignee address"
                          />
                          <p className={PO_FORM_HINT}>
                            Invoice will show separate BILL TO and SHIP TO blocks.
                          </p>
                        </>
                      ) : null
                    }
                  />
                  ) : null}
                  {canLocationName && !canPincodeBillTo ? (
                  <div className={PO_SPAN.location}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-location-only">
                      Location
                    </label>
                    <input
                      id="sales-po-location-only"
                      type="text"
                      value={formData.locationName}
                      onChange={(e) => setFormData((p) => ({ ...p, locationName: e.target.value }))}
                      className={PO_INPUT}
                      placeholder="Location (shown in PO / WO Management)"
                    />
                  </div>
                  ) : null}
                  {canGstin ? (
                  <div className={PO_SPAN.quarter}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">GSTIN (15-digit)</label>
                    <input type="text" value={formData.gstin} onChange={(e) => { const gstin = e.target.value.toUpperCase(); const panFromGstin = extractPanFromGstin(gstin); setFormData((p) => ({ ...p, gstin, ...(panFromGstin && canPanNumber ? { panNumber: panFromGstin } : {}) })); setGstinError(''); }} onBlur={handleGstinBlur} maxLength={15} className={`${PO_INPUT} ${gstinError ? 'border-red-500' : 'border-gray-300'}`} placeholder="e.g. 27AABCU9603R1ZM" />
                    {gstinError && <p className="text-red-600 text-xs mt-1 leading-snug">{gstinError}</p>}
                  </div>
                  ) : null}
                  {canPanNumber ? (
                  <div className={PO_SPAN.quarter}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">PAN Number</label>
                    <input type="text" value={formData.panNumber} onChange={(e) => setFormData((p) => ({ ...p, panNumber: e.target.value.toUpperCase() }))} maxLength={10} className={PO_INPUT} placeholder="e.g. AABCU9603R" />
                  </div>
                  ) : null}
                  {canPlaceOfSupply ? (
                  <div className={PO_SPAN.quarter}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Place of supply (invoice)</label>
                    <PlaceOfSupplySearchSelect
                      value={formData.placeOfSupply}
                      options={INDIA_STATES_UT}
                      onChange={(nextState) => {
                        setFormData((p) => {
                          const gstSupplyType = resolveGstSupplyTypeFromForm({
                            isSez: p.isSez,
                            placeOfSupply: nextState,
                          });
                          return { ...p, placeOfSupply: nextState, gstSupplyType };
                        });
                        const msg = validateGstSupplyTypeForState(
                          nextState,
                          formData.billingAddress,
                          resolveGstSupplyTypeFromForm({ isSez: formData.isSez, placeOfSupply: nextState })
                        );
                        setGstTypeError(msg);
                        if (msg) toast.success(msg);
                      }}
                    />
                    <p className={PO_FORM_HINT}>
                      Tax: {gstSupplyTypeDisplayLabel(resolveGstSupplyTypeFromForm({
                        isSez: formData.isSez,
                        placeOfSupply: formData.placeOfSupply,
                      }))}
                      {formData.isSez !== 'yes' ? ' — Gujarat → CGST + SGST; other states → IGST' : ''}
                    </p>
                    {gstTypeError ? <p className="text-red-600 text-xs mt-1 leading-snug">{gstTypeError}</p> : null}
                  </div>
                  ) : null}
                  {canPlaceOfSupply ? (
                  <div className={PO_SPAN.quarter}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-is-sez">
                      Is it SEZ?
                    </label>
                    <select
                      id="sales-po-is-sez"
                      value={formData.isSez === 'yes' ? 'yes' : 'no'}
                      onChange={(e) => {
                        const isSez = e.target.value;
                        setFormData((p) => {
                          const gstSupplyType = resolveGstSupplyTypeFromForm({
                            isSez,
                            placeOfSupply: p.placeOfSupply,
                          });
                          return { ...p, isSez, gstSupplyType };
                        });
                        const msg = validateGstSupplyTypeForState(
                          formData.placeOfSupply,
                          formData.billingAddress,
                          resolveGstSupplyTypeFromForm({ isSez, placeOfSupply: formData.placeOfSupply })
                        );
                        setGstTypeError(msg);
                      }}
                      className={PO_INPUT}
                    >
                      <option value="no">No</option>
                      <option value="yes">Yes</option>
                    </select>
                  </div>
                  ) : null}
                </div>
              </section>
              ) : null}
              {canContactPoc ? (
              <section className={PO_FORM_SECTION}>
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-semibold text-gray-900">2. Contact (POC)</h4>
                    <p className="text-xs text-gray-500 mt-1 leading-snug">
                      Add one or more contact persons. When you pick a saved client under <strong>Client Name</strong>,
                      the first contact is filled from that PO (edit if needed).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setFormData((prev) => ({
                        ...prev,
                        contactPersons: [...(prev.contactPersons || []), emptyContactPerson()],
                      }))
                    }
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 text-xs font-medium hover:bg-blue-100"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add contact person
                  </button>
                </div>
                <div className="space-y-4">
                  {(formData.contactPersons?.length ? formData.contactPersons : [emptyContactPerson()]).map((row, index) => (
                    <div
                      key={`contact-person-${index}`}
                      className="rounded-lg border border-gray-200 bg-gray-50/60 p-3 sm:p-4"
                    >
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-gray-700">
                          Contact person {index + 1}
                          {index === 0 ? <span className="ml-1 font-normal text-gray-500">(primary)</span> : null}
                        </p>
                        {(formData.contactPersons || []).length > 1 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setFormData((prev) => {
                                const nextPersons = (prev.contactPersons || []).filter((_, i) => i !== index);
                                const normalized = normalizeContactPersonsList(nextPersons);
                                return {
                                  ...prev,
                                  contactPersons: normalized,
                                  ...syncPrimaryContactFields(normalized),
                                };
                              })
                            }
                            className="text-xs text-red-600 hover:underline"
                          >
                            Remove
                          </button>
                        ) : null}
                      </div>
                      <div className={PO_FORM_GRID}>
                        <div className={PO_SPAN.quarter}>
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            {index === 0 ? 'Current Coordinator' : 'Contact Name'}
                          </label>
                          <input
                            type="text"
                            value={row.name || ''}
                            onChange={(e) => {
                              const value = e.target.value;
                              setFormData((prev) => {
                                const nextPersons = [...(prev.contactPersons || [emptyContactPerson()])];
                                nextPersons[index] = { ...nextPersons[index], name: value };
                                return {
                                  ...prev,
                                  contactPersons: nextPersons,
                                  ...syncPrimaryContactFields(nextPersons),
                                };
                              });
                            }}
                            className={PO_INPUT}
                            placeholder="Name"
                          />
                        </div>
                        <div className={PO_SPAN.quarter}>
                          <label className="block text-sm font-medium text-gray-700 mb-1">Designation</label>
                          <input
                            type="text"
                            value={row.designation || ''}
                            onChange={(e) => {
                              const value = e.target.value;
                              setFormData((prev) => {
                                const nextPersons = [...(prev.contactPersons || [emptyContactPerson()])];
                                nextPersons[index] = { ...nextPersons[index], designation: value };
                                return {
                                  ...prev,
                                  contactPersons: nextPersons,
                                  ...syncPrimaryContactFields(nextPersons),
                                };
                              });
                            }}
                            className={PO_INPUT}
                            placeholder="e.g. Site In-charge"
                          />
                        </div>
                        <div className={PO_SPAN.quarter}>
                          <label className="block text-sm font-medium text-gray-700 mb-1">Contact Number</label>
                          <input
                            type="text"
                            value={row.contactNumber || ''}
                            onChange={(e) => {
                              const next = normalizeContactNumber(e.target.value);
                              setContactError('');
                              setFormData((prev) => {
                                const nextPersons = [...(prev.contactPersons || [emptyContactPerson()])];
                                nextPersons[index] = { ...nextPersons[index], contactNumber: next };
                                return {
                                  ...prev,
                                  contactPersons: nextPersons,
                                  ...syncPrimaryContactFields(nextPersons),
                                };
                              });
                            }}
                            maxLength={10}
                            className={PO_INPUT}
                            placeholder="10-digit mobile"
                          />
                        </div>
                        <div className={PO_SPAN.quarter}>
                          <label className="block text-sm font-medium text-gray-700 mb-1">Email ID</label>
                          <input
                            type="email"
                            value={row.email || ''}
                            onChange={(e) => {
                              const value = e.target.value;
                              setFormData((prev) => {
                                const nextPersons = [...(prev.contactPersons || [emptyContactPerson()])];
                                nextPersons[index] = { ...nextPersons[index], email: value };
                                return {
                                  ...prev,
                                  contactPersons: nextPersons,
                                  ...syncPrimaryContactFields(nextPersons),
                                };
                              });
                            }}
                            className={PO_INPUT}
                            placeholder="e.g. poc@company.com"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                  {contactError ? <p className="text-red-600 text-xs leading-snug">{contactError}</p> : null}
                </div>
              </section>
              ) : null}
              {showPoFinancialsSection ? (
              <section className={PO_FORM_SECTION}>
                <h4 className={PO_FORM_SECTION_TITLE}>
                  {canPoFinancials || canBillingBasic || canPoDate ? '3. PO / Financials' : '3. OC Details'}
                </h4>
                <div className={PO_FORM_GRID}>
                {/* Finance-owned OC details (Master PO At Glance) — read-only, never saved from this form. */}
                <FinanceOcDetailsFields
                  poId={editId || undefined}
                  storedOcNo={editId ? formData.ocNumber : ''}
                  spanClass={PO_SPAN.third}
                  inputClass={PO_INPUT_MUTED}
                  hintClass={PO_FORM_HINT}
                />
                {canBillingBasic ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-billing-basis">
                      Billing basis
                    </label>
                    <select
                      id="sales-po-billing-basis"
                      value={formData.poBasis}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === PO_BASIS_WITHOUT_PO) {
                          const d = buildWithoutPoDummyIds({
                            verticalLabel: formData.vertical || 'Manpower',
                            ocSeries: formData.ocSeries || nextSeries,
                          });
                          setFormData((p) => ({
                            ...p,
                            poBasis: v,
                            poWoNumber: canPoFinancials ? (p.poWoNumber?.trim() || d.poWoNumber) : p.poWoNumber,
                          }));
                        } else {
                          setFormData((p) => ({ ...p, poBasis: v }));
                        }
                      }}
                      className={PO_INPUT}
                    >
                      <option value={PO_BASIS_WITH_PO}>With PO</option>
                      <option value={PO_BASIS_WITHOUT_PO}>Without PO</option>
                    </select>
                    <p className={PO_FORM_HINT}>
                      Without PO: a WOPO identifier is prefilled for tracking (editable). The OC No. comes from Finance.
                    </p>
                  </div>
                ) : null}
                  {canOcNumber && formData.poBasis === PO_BASIS_WITHOUT_PO ? (
                    <>
                      <div className={PO_SPAN.third}>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Line</label>
                        <div className="flex gap-2 min-w-0">
                          <select
                            value={formData.vertical}
                            onChange={(e) => {
                              const nv = e.target.value;
                              setFormData((p) => {
                                const d = buildWithoutPoDummyIds({
                                  verticalLabel: nv,
                                  ocSeries: p.ocSeries || nextSeries,
                                });
                                return {
                                  ...p,
                                  vertical: nv,
                                  ...(canPoFinancials ? { poWoNumber: d.poWoNumber } : {}),
                                };
                              });
                            }}
                            className={`${PO_INPUT} text-sm`}
                            aria-label="Line (Manpower, Training, or Fire Tender)"
                          >
                            {VERTICALS.map((v) => (
                              <option key={v} value={v}>
                                {v}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className={PO_SPAN.sixth}>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Vendor Code</label>
                        <input
                          type="text"
                          value={formData.vendorCode}
                          onChange={(e) => setFormData((p) => ({ ...p, vendorCode: e.target.value }))}
                          className={PO_INPUT}
                          placeholder="Optional"
                        />
                      </div>
                    </>
                  ) : null}
                  {canOcNumber && formData.poBasis !== PO_BASIS_WITHOUT_PO ? (
                    <>
                      <div className={PO_SPAN.third}>
                        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-oc-line">
                          Line
                        </label>
                        <div className="flex gap-2 items-stretch min-w-0">
                          <select
                            id="sales-po-oc-line"
                            value={formData.vertical}
                            onChange={(e) => {
                              const line = e.target.value;
                              setFormData((p) => ({
                                ...p,
                                vertical: line,
                                withFireTender: isFireTenderWithCrewLine(line) ? true : p.withFireTender,
                                ratePerCategory: syncRateRowsFromDetails(p.ratePerCategory, p.manpowerDetails),
                                vendorCodeDigits: p.vendorCodeDigits,
                              }));
                            }}
                            className={`${PO_INPUT} text-sm`}
                            aria-label="Manpower, Training, or Fire Tender"
                          >
                            {VERTICALS.map((line) => (
                              <option key={line} value={line}>
                                {line}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className={PO_SPAN.sixth}>
                        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-vendor-serial">
                          Vendor Code
                        </label>
                        <input
                          id="sales-po-vendor-serial"
                          type="text"
                          autoComplete="off"
                          value={formData.vendorCodeDigits}
                          onChange={(e) =>
                            setFormData((p) => ({
                              ...p,
                              vendorCodeDigits: e.target.value,
                            }))
                          }
                          className={`${PO_INPUT} font-mono text-sm`}
                          placeholder="Optional reference"
                          aria-label="Vendor serial for OC line"
                        />
                        <p className={PO_FORM_HINT}>
                          Optional. The OC No. is entered by Finance in Master PO At Glance.
                        </p>
                      </div>
                    </>
                  ) : null}
                  {canPoFinancials && showPriorPoNumberField && !editId ? (
                    <div className={PO_SPAN.sixth}>
                      <label className="block text-sm font-medium text-gray-500 mb-1">
                        PO Number (OLD){' '}
                        <span className="text-gray-400 font-normal">({formatDateDdMmYyyy(formData.startDate) || '—'} to {formatDateDdMmYyyy(formData.endDate) || '—'})</span>
                      </label>
                      <input
                        type="text"
                        readOnly
                        tabIndex={-1}
                        value={formData.poWoNumber}
                        className={PO_INPUT_MUTED}
                      />
                      <p className="text-[11px] text-gray-400 mt-1 leading-snug">
                        Previous active PO number for this Site and OC — moved to history when you save the new PO.
                      </p>
                    </div>
                  ) : null}
                  {canPoFinancials ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {!editId && showPriorPoNumberField ? 'New PO Number' : 'PO / WO Number'}{' '}
                      <span className="text-gray-500 font-normal">({formatDateDdMmYyyy(formData.startDate) || '—'} to {formatDateDdMmYyyy(formData.endDate) || '—'})</span>
                    </label>
                    {!editId && showPriorPoNumberField ? (
                      <p className={`${PO_FORM_HINT} mb-1.5`}>
                        Enter the new active PO/WO number for this period
                      </p>
                    ) : null}
                    <input
                      type="text"
                      value={!editId && showPriorPoNumberField ? formData.newCyclePoWoNumber : formData.poWoNumber}
                      onChange={(e) =>
                        setFormData((p) =>
                          !editId && showPriorPoNumberField
                            ? { ...p, newCyclePoWoNumber: e.target.value }
                            : { ...p, poWoNumber: e.target.value }
                        )
                      }
                      className={PO_INPUT}
                      placeholder="Enter PO/WO number"
                    />
                  </div>
                  ) : null}
                  {canPoFinancials && editId ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      New PO Number{' '}
                      <span className="text-gray-500 font-normal">({formatDateDdMmYyyy(formData.startDate) || '—'} to {formatDateDdMmYyyy(formData.endDate) || '—'})</span>
                    </label>
                    <p className={`${PO_FORM_HINT} mb-1.5`}>
                      Leave blank to keep the current PO/WO number. Fill this only when adding a renewal.
                    </p>
                    <input
                      type="text"
                      value={formData.newCyclePoWoNumber}
                      onChange={(e) => setFormData((p) => ({ ...p, newCyclePoWoNumber: e.target.value }))}
                      className={PO_INPUT}
                      placeholder="Renewal PO/WO number"
                    />
                  </div>
                  ) : null}
                  {canPoDate ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-date">
                      PO Date
                    </label>
                    <FormDateInput
                      id="sales-po-date"
                      value={formData.poDate}
                      onChange={(e) => setFormData((p) => ({ ...p, poDate: e.target.value }))}
                      className={PO_INPUT}
                    />
                    <p className={PO_FORM_HINT}>Date the PO was issued/received.</p>
                  </div>
                  ) : null}
                  {canStartDate ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">PO Start Date</label>
                    <FormDateInput
                      value={formData.startDate}
                      onChange={(e) => handleDateInputChange('startDate', e.target.value)}
                      className={PO_INPUT}
                    />
                  </div>
                  ) : null}
                  {canEndDate ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">PO End Date</label>
                    <FormDateInput
                      value={formData.endDate}
                      onChange={(e) => handleDateInputChange('endDate', e.target.value)}
                      className={PO_INPUT}
                    />
                  </div>
                  ) : null}
                  {canPoFinancials ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Total contract value (₹){' '}
                      <span className="text-gray-500 font-normal">({formatDateDdMmYyyy(formData.startDate) || '—'} to {formatDateDdMmYyyy(formData.endDate) || '—'})</span>
                    </label>
                    <input
                      type="number"
                      value={formData.totalContractValue}
                      onChange={(e) => handleContractValueChange(e.target.value)}
                      className={PO_INPUT}
                      min="0"
                      placeholder="Enter total contract value"
                    />
                  </div>
                  ) : null}
                  {canPoFinancials && editId ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      New Total contract value (₹){' '}
                      <span className="text-gray-500 font-normal">({formatDateDdMmYyyy(formData.startDate) || '—'} to {formatDateDdMmYyyy(formData.endDate) || '—'})</span>
                    </label>
                    <input
                      type="number"
                      value={formData.newCycleTotalContractValue}
                      onChange={(e) => handleNewCycleContractValueChange(e.target.value)}
                      className={PO_INPUT}
                      min="0"
                      placeholder="Renewal contract value"
                    />
                    <p className={PO_FORM_HINT}>
                      Leave blank to keep the current contract value. After Commercial approves renewal, buffer-period tax invoices are aligned to the new PO/WO number and contract dates.
                    </p>
                    {!isAfterContractEnd(formData.endDate) ? (
                      <p className="text-[11px] text-amber-700 mt-1 leading-snug">
                        Adding a renewal cycle is allowed only after the contract end date.
                      </p>
                    ) : null}
                  </div>
                  ) : null}
                  {canPoFinancials ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-monthly-value">
                      Monthly value (₹)
                    </label>
                    <input
                      id="sales-po-monthly-value"
                      type="number"
                      value={formData.monthlyValue}
                      onChange={(e) =>
                        setFormData((p) => ({
                          ...p,
                          monthlyValue: e.target.value,
                          monthlyValueManual: true,
                        }))
                      }
                      className={PO_INPUT}
                      min="0"
                      step="0.01"
                      placeholder="Total ÷ contract months"
                    />
                    <p className={PO_FORM_HINT}>
                      Auto-calculated as total contract value ÷ contract duration in months (e.g. 01/04/2024–31/03/2027 = 36). Editable if needed.
                    </p>
                  </div>
                  ) : null}
                  {canPoFinancials ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-reimbursement">
                      Reimbursement
                    </label>
                    <ReimbursementMultiSelect
                      id="sales-po-reimbursement"
                      value={formData.reimbursementType}
                      onChange={(next) =>
                        setFormData((p) => ({
                          ...p,
                          reimbursementType: next,
                          reimbursementOther: poReimbursementHasOther(next) ? p.reimbursementOther : '',
                        }))
                      }
                    />
                    {poReimbursementHasOther(formData.reimbursementType) ? (
                      <input
                        type="text"
                        value={formData.reimbursementOther || ''}
                        onChange={(e) =>
                          setFormData((p) => ({ ...p, reimbursementOther: e.target.value }))
                        }
                        className={`${PO_INPUT} mt-2`}
                        placeholder="Specify other reimbursement"
                      />
                    ) : null}
                  </div>
                  ) : null}
                  {canPoFinancials ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-price-escalation">
                      Price Escalation
                    </label>
                    <select
                      id="sales-po-price-escalation"
                      value={formData.priceEscalationEnabled ? 'yes' : 'no'}
                      onChange={(e) => {
                        const enabled = e.target.value === 'yes';
                        setFormData((p) => ({
                          ...p,
                          priceEscalationEnabled: enabled,
                          rateEscalationCount: enabled
                            ? clampRateEscalationCount(p.rateEscalationCount || 1)
                            : p.rateEscalationCount || 1,
                        }));
                      }}
                      className={PO_INPUT}
                    >
                      <option value="no">No</option>
                      <option value="yes">Yes</option>
                    </select>
                  </div>
                  ) : null}
                  {canPoFinancials && formData.priceEscalationEnabled ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-rate-escalation-count">
                      No. of Rate Escalations
                    </label>
                    <select
                      id="sales-po-rate-escalation-count"
                      value={clampRateEscalationCount(formData.rateEscalationCount)}
                      onChange={(e) =>
                        setFormData((p) => ({
                          ...p,
                          rateEscalationCount: clampRateEscalationCount(e.target.value),
                        }))
                      }
                      className={PO_INPUT}
                    >
                      {[1, 2, 3, 4].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                  ) : null}
                  {canPaymentTerms && canPoFinancials ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Payment terms</label>
                    <select
                      value={formData.paymentTerms}
                      onChange={(e) => {
                        const selectedTerm = e.target.value;
                        setFormData((p) => ({
                          ...p,
                          paymentTerms: selectedTerm,
                          customPaymentTerms:
                            selectedTerm === CUSTOM_MT_PAYMENT_TERM ? p.customPaymentTerms : '',
                        }));
                      }}
                      className={PO_INPUT}
                    >
                      {MT_PAYMENT_TERMS_OPTIONS.map((term) => (
                        <option key={term} value={term}>{term}</option>
                      ))}
                      <option value={CUSTOM_MT_PAYMENT_TERM}>{CUSTOM_MT_PAYMENT_TERM}</option>
                    </select>
                  </div>
                  ) : null}
                  {canActualMobilizationDate ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-actual-mobilization-date">
                      Actual mobilization date
                    </label>
                    <FormDateInput
                      id="sales-po-actual-mobilization-date"
                      value={formData.actualMobilizationDate}
                      onChange={(e) =>
                        setFormData((p) => ({
                          ...p,
                          actualMobilizationDate: e.target.value,
                        }))
                      }
                      className={PO_INPUT}
                    />
                  </div>
                  ) : null}
                  {(canTaxService || canPoFinancials) ? (
                  <div className={PO_SPAN.half}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-description-of-work">
                      Description of work
                    </label>
                    <textarea
                      id="sales-po-description-of-work"
                      value={formData.serviceDescription}
                      onChange={(e) => setFormData((p) => ({ ...p, serviceDescription: e.target.value }))}
                      rows={2}
                      className={PO_INPUT}
                      placeholder="Describe the scope / nature of work"
                    />
                  </div>
                  ) : null}
                  {canPaymentTerms && canPoFinancials && formData.paymentTerms === CUSTOM_MT_PAYMENT_TERM ? (
                    <div className={PO_SPAN.third}>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Manual payment terms</label>
                      <input
                        type="text"
                        value={formData.customPaymentTerms}
                        onChange={(e) => setFormData((p) => ({ ...p, customPaymentTerms: e.target.value }))}
                        className={PO_INPUT}
                        placeholder="e.g. Net 7, 50% advance"
                      />
                    </div>
                  ) : null}
                  {isLumpSumMode ? (
                    <>
                      <div className={PO_SPAN.sixth}>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Total contract month</label>
                        <input
                          type="number"
                          value={formData.totalContractMonth}
                          onChange={(e) => setFormData((p) => ({ ...p, totalContractMonth: e.target.value }))}
                          className={PO_INPUT}
                          min="0"
                          step="1"
                          placeholder="Months"
                        />
                      </div>
                      <div className={PO_SPAN.sixth}>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Monthly contract value (₹)
                        </label>
                        <input
                          type="number"
                          readOnly
                          tabIndex={-1}
                          value={monthlyContractValue}
                          className={PO_INPUT_MUTED}
                          placeholder="Total contract value ÷ total contract month"
                        />
                        <p className={PO_FORM_HINT}>
                          Calculated as total contract value ÷ total contract month.
                        </p>
                      </div>
                    </>
                  ) : null}
                </div>

                {canPoFinancials ? (
                <>
                {showSiteOcPoHistory ? (
                  <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-3">
                    <p className="text-xs font-semibold text-gray-800 mb-2">PO Number History</p>
                    <div className="space-y-1.5 text-xs text-gray-700">
                      {siteOcPoNumberHistory.map((entry, i) => (
                        <div key={`${entry.poWoNumber}-${i}`} className="flex flex-wrap gap-x-3 gap-y-1">
                          <span className="font-mono font-medium">{entry.poWoNumber}</span>
                          {entry.totalContractValue != null && entry.totalContractValue !== '' ? (
                            <span>₹{Number(entry.totalContractValue || 0).toLocaleString('en-IN')}</span>
                          ) : null}
                          <span className="text-gray-500">
                            ({formatDateDdMmYyyy(entry.startDate) || '—'} to {formatDateDdMmYyyy(entry.endDate) || '—'})
                          </span>
                          {entry.isCurrentOnRow ? (
                            <span className="text-amber-700 font-medium">current on file</span>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
                {Array.isArray(formData.renewalCycles) && formData.renewalCycles.length > 0 ? (
                  <div className="mt-4">
                    <p className="text-xs font-semibold text-gray-700 mb-2">Previous renewal cycles</p>
                    <div className="space-y-1 text-xs text-gray-600">
                      {formData.renewalCycles.map((c, i) => (
                        <div key={i} className="flex flex-wrap gap-x-3 gap-y-1">
                          <span className="font-mono">{c.po_wo_number || '—'}</span>
                          <span>₹{Number(c.total_contract_value || 0).toLocaleString('en-IN')}</span>
                          <span>({c.start_date || '—'} to {c.end_date || '—'})</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
                </>
                ) : null}
                {canPaymentTerms && !canPoFinancials ? (
                <div className={`${PO_FORM_GRID} mt-4`}>
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Payment terms</label>
                    <select
                      value={formData.paymentTerms}
                      onChange={(e) => {
                        const selectedTerm = e.target.value;
                        setFormData((p) => ({
                          ...p,
                          paymentTerms: selectedTerm,
                          customPaymentTerms:
                            selectedTerm === CUSTOM_MT_PAYMENT_TERM ? p.customPaymentTerms : '',
                        }));
                      }}
                      className={PO_INPUT}
                    >
                      {MT_PAYMENT_TERMS_OPTIONS.map((term) => (
                        <option key={term} value={term}>{term}</option>
                      ))}
                      <option value={CUSTOM_MT_PAYMENT_TERM}>{CUSTOM_MT_PAYMENT_TERM}</option>
                    </select>
                  </div>
                  {formData.paymentTerms === CUSTOM_MT_PAYMENT_TERM ? (
                    <div className={PO_SPAN.third}>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Manual payment terms</label>
                      <input
                        type="text"
                        value={formData.customPaymentTerms}
                        onChange={(e) => setFormData((p) => ({ ...p, customPaymentTerms: e.target.value }))}
                        className={PO_INPUT}
                        placeholder="e.g. Net 7, 50% advance"
                      />
                    </div>
                  ) : null}
                </div>
                ) : null}
                {canManpowerDetails ? (
                <div className="mt-4">
                  <div className="flex justify-between items-center mb-2">
                    <h4 className="text-sm font-semibold text-gray-900">
                      {isFireTenderWithCrewLine(formData.vertical) ? '4. Manpower/Tender details' : '4. Manpower details'}
                    </h4>
                    <button type="button" onClick={addManpowerDetailRow} className="text-sm text-blue-600 hover:underline">
                      + Add row
                    </button>
                  </div>
                  {isFireTenderWithCrewLine(formData.vertical) ? (
                  <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
                    <table className="min-w-[40rem] w-full table-fixed border-collapse">
                      <colgroup>
                        <col className="w-[18%]" />
                        <col className="w-[32%]" />
                        <col className="w-[14%]" />
                        <col className="w-[30%]" />
                        <col className="w-[6%]" />
                      </colgroup>
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Item</th>
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Description</th>
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Qty</th>
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Duty pattern</th>
                          <th className="w-10" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {(formData.manpowerDetails?.length
                          ? formData.manpowerDetails
                          : [emptyManpowerDetailRow()]
                        ).map((row, idx) => {
                          const isTender = crewItemType(row) === CREW_ITEM_TENDER;
                          return (
                          <tr key={`mp-tender-detail-${idx}`}>
                            <td className="px-3 py-2">
                              <select
                                value={crewItemType(row)}
                                onChange={(e) => updateManpowerDetailRow(idx, 'itemType', e.target.value)}
                                className="border border-gray-300 rounded px-2 py-1 w-full bg-white"
                                aria-label={`Item type for row ${idx + 1}`}
                              >
                                <option value={CREW_ITEM_MANPOWER}>Manpower</option>
                                <option value={CREW_ITEM_TENDER}>Fire Tender</option>
                              </select>
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="text"
                                value={row.designation || ''}
                                onChange={(e) => updateManpowerDetailRow(idx, 'designation', e.target.value)}
                                className="border border-gray-300 rounded px-2 py-1 w-full"
                                placeholder={isTender ? 'Fire tender description' : 'Designation'}
                              />
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                value={row.noOfManpower || ''}
                                onChange={(e) =>
                                  updateManpowerDetailRow(
                                    idx,
                                    'noOfManpower',
                                    String(e.target.value || '').replace(/\D/g, '')
                                  )
                                }
                                className={PO_TABLE_NUM}
                                placeholder="Qty"
                              />
                            </td>
                            <td className="px-3 py-2">
                              {isTender ? (
                                <span className="text-sm text-gray-400">—</span>
                              ) : (
                                <>
                                  <select
                                    value={row.dutyPattern || ''}
                                    onChange={(e) => updateManpowerDetailRow(idx, 'dutyPattern', e.target.value)}
                                    className="border border-gray-300 rounded px-2 py-1 w-full bg-white"
                                  >
                                    <option value="">Select duty pattern</option>
                                    {DUTY_PATTERN_OPTIONS.map((opt) => (
                                      <option key={opt} value={opt}>{opt}</option>
                                    ))}
                                  </select>
                                  {row.dutyPattern === DUTY_PATTERN_CUSTOM ? (
                                    <input
                                      type="text"
                                      value={row.customDutyPattern || ''}
                                      onChange={(e) =>
                                        updateManpowerDetailRow(idx, 'customDutyPattern', e.target.value)
                                      }
                                      className="mt-1 border border-gray-300 rounded px-2 py-1 w-full"
                                      placeholder="Custom duty pattern"
                                    />
                                  ) : null}
                                </>
                              )}
                            </td>
                            <td className="px-2 py-1">
                              <button
                                type="button"
                                onClick={() => removeManpowerDetailRow(idx)}
                                className="text-red-600 hover:bg-red-50 rounded p-1"
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  ) : (
                  <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
                    <table className="min-w-[36rem] w-full table-fixed border-collapse">
                      <colgroup>
                        <col className="w-[50%]" />
                        <col className="w-[15%]" />
                        <col className="w-[30%]" />
                        <col className="w-[5%]" />
                      </colgroup>
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Designation</th>
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">No. of manpower</th>
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Duty pattern</th>
                          <th className="w-10" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {(formData.manpowerDetails?.length
                          ? formData.manpowerDetails
                          : [emptyManpowerDetailRow()]
                        ).map((row, idx) => (
                          <tr key={`mp-detail-${idx}`}>
                            <td className="px-3 py-2">
                              <input
                                type="text"
                                value={row.designation || ''}
                                onChange={(e) => updateManpowerDetailRow(idx, 'designation', e.target.value)}
                                className="border border-gray-300 rounded px-2 py-1 w-full"
                                placeholder="Designation"
                              />
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                value={row.noOfManpower || ''}
                                onChange={(e) =>
                                  updateManpowerDetailRow(
                                    idx,
                                    'noOfManpower',
                                    String(e.target.value || '').replace(/\D/g, '')
                                  )
                                }
                                className={PO_TABLE_NUM}
                                placeholder="Qty"
                              />
                            </td>
                            <td className="px-3 py-2">
                              <select
                                value={row.dutyPattern || ''}
                                onChange={(e) => updateManpowerDetailRow(idx, 'dutyPattern', e.target.value)}
                                className="border border-gray-300 rounded px-2 py-1 w-full bg-white"
                              >
                                <option value="">Select duty pattern</option>
                                {DUTY_PATTERN_OPTIONS.map((opt) => (
                                  <option key={opt} value={opt}>{opt}</option>
                                ))}
                              </select>
                              {row.dutyPattern === DUTY_PATTERN_CUSTOM ? (
                                <input
                                  type="text"
                                  value={row.customDutyPattern || ''}
                                  onChange={(e) =>
                                    updateManpowerDetailRow(idx, 'customDutyPattern', e.target.value)
                                  }
                                  className="mt-1 border border-gray-300 rounded px-2 py-1 w-full"
                                  placeholder="Custom duty pattern"
                                />
                              ) : null}
                            </td>
                            <td className="px-2 py-1">
                              <button
                                type="button"
                                onClick={() => removeManpowerDetailRow(idx)}
                                className="text-red-600 hover:bg-red-50 rounded p-1"
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  )}
                </div>
                ) : null}
                {(canRelieverScope || canAccommodationScope || canTransportationScope) ? (
                <div className={`${PO_FORM_GRID} mt-4`}>
                  {canRelieverScope ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-reliever-scope">
                      Reliever scope
                    </label>
                    <select
                      id="sales-po-reliever-scope"
                      value={formData.relieverScope}
                      onChange={(e) => setFormData((p) => ({ ...p, relieverScope: e.target.value }))}
                      className={PO_INPUT}
                    >
                      <option value="">Select reliever scope</option>
                      {RELIEVER_SCOPE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>
                  ) : null}
                  {canAccommodationScope ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-accommodation-scope">
                      Accommodation
                    </label>
                    <select
                      id="sales-po-accommodation-scope"
                      value={formData.accommodationScope}
                      onChange={(e) => setFormData((p) => ({ ...p, accommodationScope: e.target.value }))}
                      className={PO_INPUT}
                    >
                      <option value="">Select accommodation</option>
                      {ACCOMMODATION_TRANSPORT_SCOPE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>
                  ) : null}
                  {canTransportationScope ? (
                  <div className={PO_SPAN.sixth}>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="sales-po-transportation-scope">
                      Transportation
                    </label>
                    <select
                      id="sales-po-transportation-scope"
                      value={formData.transportationScope}
                      onChange={(e) => setFormData((p) => ({ ...p, transportationScope: e.target.value }))}
                      className={PO_INPUT}
                    >
                      <option value="">Select transportation</option>
                      {ACCOMMODATION_TRANSPORT_SCOPE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>
                  ) : null}
                </div>
                ) : null}
              </section>
              ) : null}
              {showTimelinesSection ? (
              <section className={PO_FORM_SECTION}>
                <h4 className={PO_FORM_SECTION_TITLE}>5. Billing Configuration &amp; Terms</h4>
                <div className={PO_FORM_GRID}>
                  {canBillingType && String(formData.vertical || '').trim().toLowerCase() !== 'training' ? (
                    <div className={PO_SPAN.sixth}>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Billing Type</label>
                      <select
                        value={formData.billingType}
                        onChange={(e) => {
                          const bt = e.target.value;
                          setFormData((p) => ({
                            ...p,
                            billingType: bt,
                            monthlyDutyQtyMode:
                              bt === 'Monthly' ? (p.monthlyDutyQtyMode || 'po_geometry') : '',
                            lumpSumBillingMode:
                              bt === 'Lump Sum' ? (p.lumpSumBillingMode || 'normal') : '',
                            lumpSumTruckCumulateFinalInvoiceLines:
                              bt === 'Lump Sum' ? !!p.lumpSumTruckCumulateFinalInvoiceLines : false,
                            totalContractMonth: bt === 'Lump Sum' ? p.totalContractMonth : '',
                          }));
                        }}
                        className={PO_INPUT}
                      >
                        {BILLING_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                </div>
                {canPoFinancials ? (
                <div className="mt-4">
                  <div className="flex justify-between items-center mb-2">
                    <label className="text-sm font-medium text-gray-700">Rate per Category</label>
                    <button type="button" onClick={addRateRow} className="text-sm text-blue-600 hover:underline">+ Add row</button>
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
                  <table
                    className="w-full table-fixed border-collapse"
                    style={{
                      minWidth: `${60 + visibleRateEscalationCount * 12 + (isLumpSumPenaltyMode ? 9 : 0)}rem`,
                    }}
                  >
                    <colgroup>
                      <col />
                      <col className="w-[7.5rem]" />
                      <col className="w-[5.5rem]" />
                      <col className="w-[7.5rem]" />
                      <col className="w-[8.5rem]" />
                      {Array.from({ length: visibleRateEscalationCount }, (_, i) => (
                        <col key={`esc-col-${i + 1}`} className="w-[12rem]" />
                      ))}
                      {isLumpSumPenaltyMode ? <col className="w-[9rem]" /> : null}
                      <col className="w-10" />
                    </colgroup>
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Description</th>
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 whitespace-nowrap">
                          {formData.materialCodeRequired ? 'Material code' : 'SAC/HSN'}
                        </th>
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 whitespace-nowrap">Qty</th>
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 whitespace-nowrap">Rate (₹)</th>
                        <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 whitespace-nowrap">Total (₹)</th>
                        {Array.from({ length: visibleRateEscalationCount }, (_, i) => (
                          <th key={`esc-h-${i + 1}`} className="px-3 py-2 text-left text-xs font-medium text-gray-500 whitespace-nowrap">
                            Rate Escalation {i + 1} (₹)
                          </th>
                        ))}
                        {isLumpSumPenaltyMode ? (
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 whitespace-nowrap">Penalty rate (₹)</th>
                        ) : null}
                        <th className="w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {formData.ratePerCategory.map((r, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              value={r.description}
                              onChange={(e) => updateRateRow(idx, 'description', e.target.value)}
                              className="border border-gray-300 rounded px-2 py-1 w-full"
                              placeholder=""
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              value={formData.materialCodeRequired ? (r.materialCode || '') : (r.hsnSac || '')}
                              onChange={(e) =>
                                updateRateRow(
                                  idx,
                                  formData.materialCodeRequired ? 'materialCode' : 'hsnSac',
                                  e.target.value
                                )
                              }
                              className="border border-gray-300 rounded px-2 py-1 w-full"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              value={r.qty}
                              onChange={(e) => updateRateRow(idx, 'qty', e.target.value)}
                              className={PO_TABLE_NUM}
                              min="0"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              value={r.rate}
                              onChange={(e) => updateRateRow(idx, 'rate', e.target.value)}
                              className={PO_TABLE_RATE}
                              min="0"
                            />
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-sm font-medium text-gray-900">
                            {crewRowTotal(r.qty, r.rate).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          {Array.from({ length: visibleRateEscalationCount }, (_, i) => {
                            const field = `rateEscalation${i + 1}`;
                            return (
                              <td key={`esc-c-${idx}-${i + 1}`} className="px-3 py-2">
                                <input
                                  type="number"
                                  value={r[field] ?? ''}
                                  onChange={(e) => updateRateRow(idx, field, e.target.value)}
                                  className="border border-gray-300 rounded px-2 py-1 w-full"
                                  min="0"
                                  step="0.01"
                                />
                              </td>
                            );
                          })}
                          {isLumpSumPenaltyMode ? (
                            <td className="px-3 py-2">
                              <input
                                type="number"
                                value={r.penalty ?? ''}
                                onChange={(e) => updateRateRow(idx, 'penalty', e.target.value)}
                                className={PO_TABLE_RATE}
                                min="0"
                                step="0.01"
                              />
                            </td>
                          ) : null}
                          <td className="px-2 py-1">
                            <button type="button" onClick={() => removeRateRow(idx)} className="text-red-600 hover:bg-red-50 rounded p-1">×</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                  {formData.materialCodeRequired ? (
                    <div className="mt-3 max-w-md">
                      <label className="block text-xs font-medium text-gray-600 mb-1">SAC/HSN code (combined)</label>
                      <input
                        type="text"
                        value={formData.hsnCode || formData.sacCode || ''}
                        onChange={(e) =>
                          setFormData((p) => ({
                            ...p,
                            hsnCode: e.target.value,
                            sacCode: e.target.value,
                          }))
                        }
                        className={PO_INPUT}
                        placeholder="Enter SAC/HSN code"
                      />
                    </div>
                  ) : null}
                </div>
                ) : null}
                <div className={`${PO_FORM_GRID} mt-4`}>
                  {canRemarks ? (
                  <div className={PO_SPAN.half}><label className="block text-sm font-medium text-gray-700 mb-1">Remarks (internal)</label><input type="text" value={formData.remarks} onChange={(e) => setFormData((p) => ({ ...p, remarks: e.target.value }))} className={PO_INPUT} placeholder="Internal only — not printed on tax invoice" /></div>
                  ) : null}
                  {(canWithFireTender || canMaterialCodeRequired) ? (
                  <div className={`${PO_SPAN.full} flex flex-wrap items-center gap-x-6 gap-y-3`}>
                    {canWithFireTender ? (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        id="withFireTender"
                        checked={!!formData.withFireTender}
                        onChange={(e) => setFormData((p) => ({ ...p, withFireTender: e.target.checked }))}
                        className="rounded border-gray-300"
                      />
                      <span className="text-sm text-gray-700">With fire tender</span>
                    </label>
                    ) : null}
                    {canMaterialCodeRequired ? (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        id="materialCodeRequired"
                        checked={!!formData.materialCodeRequired}
                        onChange={(e) => setFormData((p) => ({ ...p, materialCodeRequired: e.target.checked }))}
                        className="rounded border-gray-300"
                      />
                      <span className="text-sm text-gray-700">Material code required on invoice line items</span>
                    </label>
                    ) : null}
                  </div>
                  ) : null}
                  {canRevisedPoFlags ? (
                  <>
                  <p className={`${PO_SPAN.full} text-xs font-semibold text-gray-700`}>
                    Select to enable PO updates and Renewal reminders
                  </p>
                  <div className={`${PO_SPAN.full} flex flex-wrap gap-6`}><label className="flex items-center gap-2"><input type="checkbox" checked={formData.revisedPO} onChange={(e) => setFormData((p) => ({ ...p, revisedPO: e.target.checked }))} className="rounded border-gray-300" /><span className="text-sm text-gray-700">PO Updated</span></label><label className="flex items-center gap-2"><input type="checkbox" checked={formData.renewalPending} onChange={(e) => setFormData((p) => ({ ...p, renewalPending: e.target.checked }))} className="rounded border-gray-300" /><span className="text-sm text-gray-700">Renewal Due</span></label></div>
                  </>
                  ) : null}
                </div>
              </section>
              ) : null}
              {showDocumentsSection ? (
              <section className={PO_FORM_SECTION}>
                <h4 className="text-sm font-semibold text-gray-900 mb-1">6. Documents</h4>
                <p className={`${PO_FORM_HINT} mb-4`}>
                  Attach PO copy, scope of work, and penalty clause (multiple files allowed; max 100 MB each).
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-x-5 gap-y-4">
                  {canPoCopy ? (
                  <PoDocumentUploadField
                    id="sales-po-copy-files"
                    label="PO copy"
                    files={formData.poCopyFiles}
                    onChange={(next) => setFormData((p) => ({ ...p, poCopyFiles: next }))}
                  />
                  ) : null}
                  {canScopeOfWork ? (
                  <PoDocumentUploadField
                    id="sales-po-sow-files"
                    label="Scope of work"
                    files={formData.scopeOfWorkFiles}
                    onChange={(next) => setFormData((p) => ({ ...p, scopeOfWorkFiles: next }))}
                  />
                  ) : null}
                  {canPenaltyClause ? (
                  <PoDocumentUploadField
                    id="sales-po-penalty-files"
                    label="Penalty clause"
                    files={formData.penaltyClauseFiles}
                    onChange={(next) => setFormData((p) => ({ ...p, penaltyClauseFiles: next }))}
                  />
                  ) : null}
                </div>
              </section>
              ) : null}
              <PoWoSignaturePanel
                key={editId || 'new'}
                poId={editId || undefined}
                isNew={!editId}
                onStateChange={setFormWfState}
                onSaveAndSubmit={() => {
                  submitAfterSaveRef.current = true;
                  savePO();
                }}
                saving={savingPo}
              />
            </div>
            <div className="px-6 py-4 border-t border-gray-200 flex justify-end gap-2 bg-white sticky bottom-0">
              {formWfLocked ? (
                <p className="text-sm text-amber-700 mr-auto self-center max-w-[55%]">
                  Waiting for approval — this PO/WO is locked until it is approved or returned.
                </p>
              ) : null}
              {(saveError || billingError) && (
                <p className="text-sm text-red-600 mr-auto self-center max-w-[55%]">
                  {saveError || billingError}
                </p>
              )}
              <button
                type="button"
                onClick={() => {
                  pendingCreateIdRef.current = null;
                  skipSiteOcConfirmRef.current = false;
                  draftSaveRef.current = false;
                  submitAfterSaveRef.current = false;
                  setSiteOcSaveConfirmOpen(false);
                  setSaveError('');
                  setShowForm(false);
                }}
                disabled={savingPo}
                className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              {(!editId || isCommercialPoDraft(commercialPOs.find((p) => p.id === editId), formWfState)) ? (
              <button
                type="button"
                onClick={() => savePO({ draft: true })}
                disabled={savingPo || formWfLocked}
                className="px-4 py-2 border border-slate-300 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {savingPo ? 'Saving…' : 'Save as Draft'}
              </button>
              ) : null}
              <button
                type="button"
                onClick={() => savePO()}
                disabled={savingPo || formWfLocked}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {savingPo ? 'Saving…' : editId ? 'Update' : 'Save'} PO/WO
              </button>
            </div>
          </div>
        </div>
      )}
      {siteOcSaveConfirmOpen ? (
        <div className="fixed inset-0 z-[60] overflow-y-auto bg-black/50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sales-po-site-oc-confirm-title"
            className="bg-white rounded-xl shadow-xl max-w-md w-full p-5"
          >
            <h3 id="sales-po-site-oc-confirm-title" className="text-lg font-semibold text-gray-900 mb-2">
              Existing PO/WO found
            </h3>
            <p className="text-sm text-gray-700 mb-5">
              A PO/WO already exists for this Site and OC No. Do you want to continue?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  skipSiteOcConfirmRef.current = false;
                  draftSaveRef.current = false;
                  setSiteOcSaveConfirmOpen(false);
                }}
                disabled={savingPo}
                className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  skipSiteOcConfirmRef.current = true;
                  setSiteOcSaveConfirmOpen(false);
                  void savePO();
                }}
                disabled={savingPo}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {viewPoId && poForView && (
        <div className="fixed inset-0 z-50 flex items-stretch justify-center p-2 sm:items-center sm:p-4 bg-black/50">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sales-po-view-title"
            className="bg-slate-50 rounded-xl sm:rounded-2xl shadow-2xl border border-slate-200/80 w-full max-w-6xl max-h-[96vh] sm:max-h-[92vh] flex flex-col overflow-hidden"
          >
            <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3.5 sm:px-6 sm:py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 id="sales-po-view-title" className="text-lg sm:text-xl font-semibold text-slate-900 tracking-tight">
                    View PO/WO
                  </h3>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="inline-flex max-w-full items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs sm:text-sm text-slate-800 truncate" title={poForViewOcNo || ''}>
                      {poForViewOcNo || '–'}
                    </span>
                    {canPoFinancials ? (
                      <span className="inline-flex max-w-full items-center rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 font-mono text-xs sm:text-sm text-blue-900 truncate" title={poForView.poWoNumber || poForView.po_wo_number || ''}>
                        {poForView.poWoNumber || poForView.po_wo_number || '–'}
                      </span>
                    ) : null}
                    {(canBillingBasic || canRemarks) ? (
                      <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                        {poForView.status || '–'}
                      </span>
                    ) : null}
                    {canBillingBasic ? (
                      <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                        {isPoWithoutPoBilling(poForView) ? 'Without PO' : 'With PO'}
                      </span>
                    ) : null}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewPoId(null)}
                  className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 shrink-0"
                  aria-label="Close"
                >
                  ×
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-4 space-y-3 sm:space-y-3.5">
              <PoWoSignaturePanel key={`view-${poForView.id}`} poId={poForView.id} />
              {(canLegalName || canGstin || canPlaceOfSupply || canBillingAddress || canShippingAddress) ? (
              <PoViewSection title="Client & site">
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-3.5">
                  {canLegalName ? <PoViewField label="Client name (for GST)" value={poForView.legalName} /> : null}
                  {canLegalName ? <PoViewField label="Site ID" value={poForView.siteId} className="text-sm font-mono font-medium text-gray-900" /> : null}
                  {canLocationName ? <PoViewField label="Location" value={poForView.locationName || poForView.location_name} /> : null}
                  {canGstin ? <PoViewField label="GSTIN" value={poForView.gstin} className="text-sm font-mono font-medium text-gray-900" /> : null}
                  {canPlaceOfSupply ? <PoViewField label="Place of supply" value={poForView.placeOfSupply} /> : null}
                  {canPlaceOfSupply ? (
                    <PoViewField
                      label="SEZ"
                      value={String(poForView.gstSupplyType || '').toLowerCase() === 'sez_zero' ? 'Yes' : 'No'}
                    />
                  ) : null}
                  {canPlaceOfSupply ? (
                    <PoViewField
                      label="Tax on supply"
                      value={gstSupplyTypeDisplayLabel(poForView.gstSupplyType)}
                    />
                  ) : null}
                  {canBillingAddress ? <PoViewField label="Billing address" value={poForView.billingAddress} wide /> : null}
                  {canShippingAddress ? <PoViewField label="Ship-to address" value={poForView.shippingAddress} wide /> : null}
                </dl>
              </PoViewSection>
              ) : null}

              {(canOcNumber || canPoFinancials || canPoDate || canManpowerDetails || canRelieverScope || canAccommodationScope || canTransportationScope || canWithFireTender || canBillingType || canPaymentTerms || canTaxInvoicePrint) ? (
              <PoViewSection title="PO / financials">
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-3.5">
                  <PoViewField label="OC No. Date" value={financeOcViewValues.ocDate} />
                  <PoViewField label="OC No." value={poForViewOcNo} className="text-sm font-mono font-medium text-gray-900" />
                  <PoViewField label="Cost Center in Tally" value={financeOcViewValues.costCenter} />
                  <p className="sm:col-span-2 lg:col-span-3 -mt-1 text-[11px] text-gray-500">
                    {financeOcNote(poForView.id, financeOcForView, { storedOcNo: poForView.ocNumber || poForView.oc_number })}
                  </p>
                  {canOcNumber ? <PoViewField label="Line" value={poDepartmentLabel(poForView)} /> : null}
                  {canPoFinancials ? <PoViewField label="PO / WO number" value={poForView.poWoNumber || poForView.po_wo_number} className="text-sm font-mono font-medium text-gray-900" /> : null}
                  {canOcNumber ? <PoViewField label="Vendor code" value={poForView.vendorCode || poForView.vendor_code} /> : null}
                  {canPoDate ? <PoViewField label="PO date" value={formatDateDdMmYyyy(poForView.poDate || poForView.po_date)} /> : null}
                  {canPoFinancials ? (
                    <PoViewField
                      label="Reimbursement"
                      value={poReimbursementLabel(
                        poForView.reimbursementType || poForView.reimbursement_type,
                        poForView.reimbursementOther || poForView.reimbursement_other
                      )}
                    />
                  ) : null}
                  {canPoFinancials ? (
                    <PoViewField
                      label="Price escalation"
                      value={
                        poForView.priceEscalationEnabled || poForView.price_escalation_enabled
                          ? 'Yes'
                          : 'No'
                      }
                    />
                  ) : null}
                  {canPoFinancials &&
                  (poForView.priceEscalationEnabled || poForView.price_escalation_enabled) ? (
                    <PoViewField
                      label="No. of rate escalations"
                      value={clampRateEscalationCount(
                        poForView.rateEscalationCount ?? poForView.rate_escalation_count ?? 1
                      )}
                    />
                  ) : null}
                  {canActualMobilizationDate ? (
                    <PoViewField
                      label="Actual mobilization date"
                      value={formatDateDdMmYyyy(poForView.actualMobilizationDate || poForView.actual_mobilization_date) || '—'}
                    />
                  ) : null}
                  {canPlaceOfSupply ? (
                    <PoViewField
                      label="SEZ"
                      value={String(poForView.gstSupplyType || '').toLowerCase() === 'sez_zero' ? 'Yes' : 'No'}
                    />
                  ) : null}
                  {(canStartDate || canEndDate) ? (
                    <PoViewField
                      label="PO period"
                      value={`${formatDateDdMmYyyy(poForView.startDate || poForView.start_date) || '—'} to ${formatDateDdMmYyyy(poForView.endDate || poForView.end_date) || '—'}`}
                      wide
                    />
                  ) : null}
                  {canPoFinancials ? (
                    <PoViewField
                      label="Total contract value"
                      value={formatPoCurrency(poForView.totalContractValue ?? poForView.total_contract_value)}
                      className="text-base font-semibold tabular-nums text-slate-900"
                    />
                  ) : null}
                  {canPoFinancials ? (
                    <PoViewField
                      label="Monthly value"
                      value={formatPoCurrency(
                        (() => {
                          const calc = computeMonthlyValueFromContract(
                            poForView.totalContractValue ?? poForView.total_contract_value,
                            poForView.startDate || poForView.start_date,
                            poForView.endDate || poForView.end_date
                          );
                          if (calc !== '') return calc;
                          return poForView.monthlyValue ?? poForView.monthly_value;
                        })()
                      )}
                      className="text-sm font-semibold tabular-nums text-slate-900"
                    />
                  ) : null}
                  {canBillingType ? <PoViewField label="Billing type" value={poForView.billingType || poForView.poType || poForView.po_type} /> : null}
                  {canPaymentTerms ? <PoViewField label="Payment terms" value={poForView.paymentTerms || poForView.payment_terms} /> : null}
                  {(canTaxService || canPoFinancials) ? (
                    <PoViewField
                      label="Description of work"
                      value={poForView.serviceDescription || poForView.service_description}
                      wide
                    />
                  ) : null}
                  {(canPoFinancials || canTaxInvoicePrint) ? (
                    <PoViewField label="Invoice payment terms" value={poForView.invoiceTermsText} wide />
                  ) : null}
                  {canRelieverScope ? (
                    <PoViewField
                      label="Reliever scope"
                      value={normalizeRelieverScopeValue(poForView.relieverScope || poForView.reliever_scope)}
                    />
                  ) : null}
                  {canAccommodationScope ? (
                    <PoViewField
                      label="Accommodation"
                      value={normalizeAccommodationTransportScopeValue(
                        poForView.accommodationScope || poForView.accommodation_scope
                      )}
                    />
                  ) : null}
                  {canTransportationScope ? (
                    <PoViewField
                      label="Transportation"
                      value={normalizeAccommodationTransportScopeValue(
                        poForView.transportationScope || poForView.transportation_scope
                      )}
                    />
                  ) : null}
                  {canWithFireTender ? (
                  <PoViewField
                    label="With fire tender"
                    value={(poForView.withFireTender ?? poForView.with_fire_tender) ? 'Yes' : 'No'}
                  />
                  ) : null}
                </dl>
              </PoViewSection>
              ) : null}

              {(canBillingBasic || canRemarks) ? (
              <PoViewSection title="Contract status">
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-3.5">
                  <PoViewField label="Contract status" value={poForView.status || '–'} />
                  {canBillingBasic ? (
                  <PoViewField
                    label="Billing basis"
                    value={isPoWithoutPoBilling(poForView) ? 'Without PO' : 'With PO'}
                  />
                  ) : null}
                  {canRemarks ? <PoViewField label="Remarks" value={poForView.remarks} wide /> : null}
                </dl>
              </PoViewSection>
              ) : null}

              {canManpowerDetails && isFireTenderWithCrewLine(poDepartmentLabel(poForView)) ? (
                <PoViewSection title="Manpower/Tender details">
                  <div className="overflow-x-auto rounded-lg border border-gray-200">
                    <table className="min-w-full bg-white text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Item</th>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Description</th>
                          <th className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-20">Qty</th>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Duty pattern</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {(Array.isArray(poForView.manpowerDetails) ? poForView.manpowerDetails : []).map((row, i) => {
                          const loaded = loadManpowerDetailRow(row);
                          const dutyPattern = normalizeDutyPatternValue(loaded.dutyPattern);
                          const duty = loaded.itemType === CREW_ITEM_TENDER
                            ? '—'
                            : (dutyPattern === DUTY_PATTERN_CUSTOM
                              ? (loaded.customDutyPattern || 'Custom')
                              : (dutyPattern || '–'));
                          return (
                            <tr key={`view-crew-${i}`} className="hover:bg-slate-50/80">
                              <td className="px-3 py-2.5 text-gray-900">{loaded.itemType === CREW_ITEM_TENDER ? 'Fire Tender' : 'Manpower'}</td>
                              <td className="px-3 py-2.5 text-gray-900">{loaded.designation || '–'}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-gray-800">{loaded.noOfManpower || '–'}</td>
                              <td className="px-3 py-2.5 text-gray-800">{duty}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </PoViewSection>
              ) : null}

              {canPoFinancials && Array.isArray(poForView.ratePerCategory) && poForView.ratePerCategory.length > 0 ? (
                <PoViewSection title="Rates">
                  <div className="overflow-x-auto rounded-lg border border-gray-200">
                    <table className="min-w-full bg-white text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Description</th>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">SAC/HSN</th>
                          <th className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-24">Qty</th>
                          <th className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-36">Rate (₹)</th>
                          <th className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-36">Total (₹)</th>
                          {Array.from(
                            {
                              length:
                                poForView.priceEscalationEnabled || poForView.price_escalation_enabled
                                  ? clampRateEscalationCount(
                                      poForView.rateEscalationCount ?? poForView.rate_escalation_count ?? 1
                                    )
                                  : 0,
                            },
                            (_, i) => (
                              <th
                                key={`view-esc-h-${i + 1}`}
                                className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 whitespace-nowrap"
                              >
                                Rate Escalation {i + 1} (₹)
                              </th>
                            )
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {poForView.ratePerCategory.map((row, i) => (
                          <tr key={i} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2.5 text-gray-900">{row.description || row.designation || '–'}</td>
                            <td className="px-3 py-2.5 font-mono text-xs text-gray-700">{row.materialCode || row.material_code || row.hsnSac || row.hsn_sac || '–'}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-gray-800">{row.qty ?? row.quantity ?? '–'}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums font-medium text-gray-900">{row.rate != null ? Number(row.rate).toLocaleString('en-IN') : '–'}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums font-medium text-gray-900">
                              {crewRowTotal(row.qty ?? row.quantity, row.rate).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            {Array.from(
                              {
                                length:
                                  poForView.priceEscalationEnabled || poForView.price_escalation_enabled
                                    ? clampRateEscalationCount(
                                        poForView.rateEscalationCount ?? poForView.rate_escalation_count ?? 1
                                      )
                                    : 0,
                              },
                              (_, escIdx) => {
                                const val = readRateEscalationField(row, escIdx + 1);
                                return (
                                  <td
                                    key={`view-esc-c-${i}-${escIdx + 1}`}
                                    className="px-3 py-2.5 text-right tabular-nums text-gray-800"
                                  >
                                    {val !== '' && val != null && Number.isFinite(Number(val))
                                      ? Number(val).toLocaleString('en-IN')
                                      : '–'}
                                  </td>
                                );
                              }
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </PoViewSection>
              ) : null}

              {showDocumentsSection ? (
              <PoViewSection title="Documents">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 min-w-0">
                  {canPoCopy ? <PoViewDocumentList title="PO copy" files={poForView.poCopyFiles || poForView.po_copy_files} /> : null}
                  {canScopeOfWork ? <PoViewDocumentList title="Scope of work" files={poForView.scopeOfWorkFiles || poForView.scope_of_work_files} /> : null}
                  {canPenaltyClause ? <PoViewDocumentList title="Penalty clause" files={poForView.penaltyClauseFiles || poForView.penalty_clause_files} /> : null}
                </div>
              </PoViewSection>
              ) : null}
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 sm:px-6 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setViewPoId(null);
                  handleOpenEdit(poForView);
                }}
                className="px-4 py-2 border border-blue-200 bg-blue-50 text-blue-700 rounded-lg hover:bg-blue-100 text-sm font-medium"
              >
                Edit PO/WO
              </button>
              <button
                type="button"
                onClick={() => setViewPoId(null)}
                className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-sm font-medium text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {viewHistoryPoId && poForHistory && (
        <div className="fixed inset-0 z-50 flex items-stretch justify-center p-2 sm:items-center sm:p-4 bg-black/50">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sales-po-history-title"
            className="bg-slate-50 rounded-xl sm:rounded-2xl shadow-2xl border border-slate-200/80 w-full max-w-5xl max-h-[96vh] sm:max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3.5 sm:px-6 sm:py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 id="sales-po-history-title" className="text-lg sm:text-xl font-semibold text-slate-900 tracking-tight">
                    History
                  </h3>
                  <p className="mt-1 font-mono text-xs sm:text-sm text-slate-600 truncate" title={displayOcNo(poForHistory) || ''}>
                    {displayOcNo(poForHistory) || '–'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewHistoryPoId(null)}
                  className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 shrink-0"
                  aria-label="Close"
                >
                  ×
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-4 space-y-3.5">
              <PoViewSection title="Current PO on file">
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-3.5">
                  <PoViewField
                    label="PO / WO number"
                    value={poForHistory.poWoNumber || poForHistory.po_wo_number}
                    className="text-sm font-mono font-medium text-gray-900"
                  />
                  <PoViewField
                    label="Service period"
                    value={`${formatDateDdMmYyyy(poForHistory.startDate || poForHistory.start_date) || '—'} to ${formatDateDdMmYyyy(poForHistory.endDate || poForHistory.end_date) || '—'}`}
                    wide
                  />
                  <PoViewField
                    label="Total contract value"
                    value={formatPoCurrency(poForHistory.totalContractValue ?? poForHistory.total_contract_value)}
                    className="text-sm font-semibold tabular-nums text-slate-900"
                  />
                  <PoViewField
                    label="Billing type"
                    value={poForHistory.billingType || poForHistory.poType || poForHistory.po_type}
                  />
                </dl>
              </PoViewSection>

              {poNumberHistoryRows.length > 0 ? (
                <PoViewSection title="PO number history">
                  <div className="overflow-x-auto rounded-lg border border-gray-200">
                    <table className="min-w-full bg-white text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">PO / WO number</th>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Start date</th>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">End date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {poNumberHistoryRows.map((entry, i) => (
                          <tr key={`${entry.poWoNumber}-${i}`} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2.5 font-mono text-gray-900">
                              {entry.poWoNumber || '–'}
                              {entry.isCurrentOnRow ? (
                                <span className="ml-2 inline-flex align-middle rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-sans font-medium text-amber-800">
                                  current
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-2.5 text-gray-800">{formatDateDdMmYyyy(entry.startDate) || '–'}</td>
                            <td className="px-3 py-2.5 text-gray-800">{formatDateDdMmYyyy(entry.endDate) || '–'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </PoViewSection>
              ) : null}

              {canPoFinancials ? (
              <>
              <PoViewSection title="Rates (current)">
                {Array.isArray(poForHistory.ratePerCategory) && poForHistory.ratePerCategory.length > 0 ? (
                  <div className="overflow-x-auto rounded-lg border border-gray-200">
                    <table className="min-w-full bg-white text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Description</th>
                          <th className="px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">SAC/HSN</th>
                          <th className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-24">Qty</th>
                          <th className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-32">Rate (₹)</th>
                          <th className="px-3 py-2.5 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-32">Penalty (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {normalizeRateRowsForHistory(poForHistory.ratePerCategory).map((row, i) => (
                          <tr key={`cur-rate-${i}`} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2.5 text-gray-900">{row.description || '–'}</td>
                            <td className="px-3 py-2.5 font-mono text-xs text-gray-700">{row.materialCode || row.hsnSac || '–'}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-gray-800">{row.qty !== '' && row.qty != null ? row.qty : '–'}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums font-medium text-gray-900">
                              {row.rate !== '' && row.rate != null ? Number(row.rate).toLocaleString('en-IN') : '–'}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-gray-800">
                              {row.penalty !== '' && row.penalty != null && Number(row.penalty) !== 0
                                ? Number(row.penalty).toLocaleString('en-IN')
                                : '–'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-sm text-gray-400">No rates on file.</p>
                )}
              </PoViewSection>

              <PoViewSection title="Rates history">
                {poRatesHistorySnapshots.length === 0 ? (
                  <p className="text-sm text-gray-400">No prior rate changes recorded yet.</p>
                ) : (
                  <div className="space-y-4">
                    {[...poRatesHistorySnapshots].reverse().map((snap, idx) => (
                      <div key={`rate-hist-${snap.at || idx}-${idx}`} className="rounded-lg border border-gray-200 overflow-hidden">
                        <div className="bg-slate-50 px-3 py-2 border-b border-gray-200 flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                              Change {poRatesHistorySnapshots.length - idx}
                            </p>
                            <p className="text-xs text-slate-600 mt-0.5 leading-snug">
                              {snap.changesSummary || 'Rates updated'}
                            </p>
                          </div>
                          <p className="text-xs font-mono text-slate-500 shrink-0">
                            {snap.at ? formatDateTimeDdMmYyyy(snap.at) : '–'}
                          </p>
                        </div>

                        {Array.isArray(snap.lineDiffs) && snap.lineDiffs.length > 0 ? (
                          <div className="px-3 py-2.5 border-b border-gray-100 bg-white">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-2">
                              Where changes were done
                            </p>
                            <ul className="space-y-2">
                              {snap.lineDiffs.map((line, li) => (
                                <li key={`chg-${idx}-${li}`} className="text-sm text-gray-800">
                                  <span className="font-medium text-gray-900">{line.description || 'Line'}</span>
                                  {line.kind === 'added' ? (
                                    <span className="ml-2 inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                                      added
                                    </span>
                                  ) : null}
                                  {line.kind === 'removed' ? (
                                    <span className="ml-2 inline-flex rounded-full border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                                      removed
                                    </span>
                                  ) : null}
                                  <ul className="mt-1 ml-3 space-y-0.5 text-xs text-gray-600">
                                    {(line.fieldChanges || []).map((fc, fi) => (
                                      <li key={`fc-${idx}-${li}-${fi}`}>
                                        <span className="font-medium text-gray-700">{fc.label}:</span>{' '}
                                        <span className="tabular-nums text-slate-500">{fc.from}</span>
                                        <span className="mx-1 text-slate-400">→</span>
                                        <span className="tabular-nums font-medium text-slate-900">{fc.to}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}

                        <div className="overflow-x-auto">
                          <table className="min-w-full bg-white text-sm">
                            <thead className="bg-white">
                              <tr>
                                <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Description</th>
                                <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-28">Old rate (₹)</th>
                                <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500 w-28">New rate (₹)</th>
                                <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">Changed fields</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                              {(Array.isArray(snap.lineDiffs) && snap.lineDiffs.length
                                ? snap.lineDiffs
                                : (snap.rates || []).map((row) => ({
                                    kind: 'changed',
                                    description: row.description,
                                    oldRate: '',
                                    newRate: row.rate,
                                    fieldChanges: [],
                                  }))
                              ).map((line, i) => {
                                const rateChanged = !rateHistoryValuesEqual(line.oldRate, line.newRate);
                                return (
                                  <tr key={`snap-rate-${idx}-${i}`} className="hover:bg-slate-50/80">
                                    <td className="px-3 py-2 text-gray-900">{line.description || '–'}</td>
                                    <td className={`px-3 py-2 text-right tabular-nums ${rateChanged ? 'text-slate-500' : 'text-gray-800'}`}>
                                      {formatRateHistoryCell(line.oldRate)}
                                    </td>
                                    <td className={`px-3 py-2 text-right tabular-nums font-medium ${rateChanged ? 'text-emerald-800' : 'text-gray-900'}`}>
                                      {formatRateHistoryCell(line.newRate)}
                                    </td>
                                    <td className="px-3 py-2 text-xs text-gray-600">
                                      {(line.fieldChanges || []).length
                                        ? line.fieldChanges.map((fc) => fc.label).join(', ')
                                        : line.kind === 'added'
                                          ? 'Line added'
                                          : line.kind === 'removed'
                                            ? 'Line removed'
                                            : '–'}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </PoViewSection>
              </>
              ) : null}

              <PoViewSection title="PO update log">
                <ul className="text-sm text-gray-700 space-y-2">
                  {(poForHistory.updateHistory || []).filter((h) => !isHiddenPoHistoryEntry(h)).length === 0 ? (
                    <li className="text-gray-400">No PO updates recorded yet.</li>
                  ) : (
                    (poForHistory.updateHistory || [])
                      .filter((h) => !isHiddenPoHistoryEntry(h))
                      .map((h, i) => (
                        <li key={i} className="flex flex-wrap gap-x-2 gap-y-0.5 border-b border-gray-100 pb-2 last:border-0 last:pb-0">
                          <span className="font-mono text-xs text-slate-500 shrink-0">
                            {h.at ? formatDateTimeDdMmYyyy(h.at) : '–'}
                          </span>
                          <span className="text-slate-800">{h.summary || '—'}</span>
                        </li>
                      ))
                  )}
                </ul>
              </PoViewSection>
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 sm:px-6 flex justify-end">
              <button
                type="button"
                onClick={() => setViewHistoryPoId(null)}
                className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-sm font-medium text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
};

export default POEntry;
