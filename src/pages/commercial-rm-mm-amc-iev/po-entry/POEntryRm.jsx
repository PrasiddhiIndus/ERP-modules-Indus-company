import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { FileCheck, Plus, Search, Pencil, Trash2, History, Send, CheckCircle, XCircle, ChevronLeft, ChevronRight, Download, ChevronDown } from 'lucide-react';
import { downloadPoEntryExport, poOverlapsDateRange } from './poEntryExport';
import { useAuth } from '../../../contexts/AuthContext';
import {
  COMMERCIAL_RM_APPROVER_MODULE_KEYS,
  userCanApproveInModules,
} from '../../../config/roles';
import { formatDateDdMmYyyy, formatDateTimeDdMmYyyy } from "../../../utils/dateDisplay";
import { isValidDateInputValue, normalizeDateInputValue } from '../../../utils/dateInput';
import {
  COMMERCIAL_MODULE_RM,
  isCommercialModuleMarker,
} from '../../../constants/commercialModuleType';
import { buildCommercialClientProfiles } from '../../../utils/commercialClientProfiles';
import ClientLegalNameAutocomplete from '../../../components/commercial/ClientLegalNameAutocomplete';
import PoClientPincodeFields from '../../../components/PoClientPincodeFields';
import FormDateInput from "../../../components/FormDateInput";
import { readCommercialDashboardView } from '../../commercial/commercialDashboardNav';

import {
  deriveBillToShipToPinSameFromPo,
  normalizePoPincode,
  shipToPincodeForPoSave,
} from '../../../utils/poPincodeFields';
import {
  getApprovalBadge,
  getCommercialPoActorDisplayName,
  PO_APPROVAL_STATUS as APPROVAL_STATUS,
} from '../../../utils/commercialPoApproval';
import {
  PO_BASIS_WITH_PO,
  PO_BASIS_WITHOUT_PO,
  buildWithoutPoDummyIds,
  resolveBillingPoBasis,
  isPoWithoutPoBilling,
} from '../../../constants/poBasis';

import { newUuid } from '../../../utils/newUuid';
import { toast } from "../../../lib/toast";
import { confirmDialog, promptDialog } from "../../../lib/dialog";

/** Client Identity sits on a 2-column grid. Spans must not exceed 2 or the row collapses and fields overlap. */
const PO_FIELD_LABEL = 'block text-sm font-medium text-gray-700 mb-1';
const PO_FIELD_INPUT = 'w-full min-w-0 border border-gray-300 rounded-lg px-3 py-2 bg-white';
const PO_FIELD_HINT = 'text-[11px] text-gray-500 mt-1 leading-snug';

/** Commercial R&M module verticals only. Maintenance / Projects pass fixedVertical instead. */
const VERTICALS = ['R&M'];
const BILLING_TYPES = ['Supply', 'Service'];
const ALLOWED_RM_PO_TYPES = new Set(BILLING_TYPES);
const BILLING_CYCLES = ['30', '45', '60'];
const PAYMENT_TERMS_OPTIONS = [
  'Immediate',
  '15 Days',
  '30 Days',
  '45 Days',
  '60 Days',
  'Advance (50% with PO)',
  'Advance (100% with PO)',
  'Advance (Custom % with PO)',
];
const CUSTOM_PAYMENT_TERM = 'Advance (Custom % with PO)';
const MM_BILLING_FREQUENCY_OPTIONS = [
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'one_time', label: 'One time' },
  { value: 'half_yearly', label: 'Half yearly' },
  { value: 'annually', label: 'Annually' },
  { value: 'other', label: 'Other' },
];
const MM_BILLING_FREQUENCY_VALUES = new Set(
  MM_BILLING_FREQUENCY_OPTIONS.map((o) => o.value).filter((v) => v !== 'other')
);
const CUSTOM_BILLING_FREQUENCY = 'other';

function billingCycleForMmFrequency(freq) {
  switch (freq) {
    case 'quarterly':
      return 90;
    case 'monthly':
      return 30;
    case 'half_yearly':
      return 180;
    case 'annually':
      return 365;
    default:
      return null;
  }
}

function resolveMmBillingFrequencyForForm(po) {
  const raw = String(po.billingFrequency ?? po.billing_frequency ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return { billingFrequency: 'monthly', customBillingFrequency: '' };
  if (MM_BILLING_FREQUENCY_VALUES.has(raw)) {
    return { billingFrequency: raw, customBillingFrequency: '' };
  }
  return {
    billingFrequency: CUSTOM_BILLING_FREQUENCY,
    customBillingFrequency: String(po.billingFrequency ?? po.billing_frequency ?? raw).trim(),
  };
}

function resolveMmBillingFrequencyForSave(formData) {
  if (formData.billingFrequency === CUSTOM_BILLING_FREQUENCY) {
    return String(formData.customBillingFrequency || '').trim();
  }
  return formData.billingFrequency;
}

const PAGE_SIZE = 10;
const DEFAULT_SAC = '';
function poRowDomId(id) {
  return `po-row-${String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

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

function generateOCNumber(vertical, series) {
  const fy = getFinancialYear();
  const seq = String(series).padStart(5, '0');
  return `IFSPL-${vertical}-OC-${fy}-${seq}`;
}

function buildOcBase(vertical, fy) {
  return `IFSPL-${vertical}-OC-${fy}`;
}

function parseStructuredOc(ocNumber) {
  const s = String(ocNumber || '').trim();
  const m = s.match(/^IFSPL-(.+)-OC-(\d{2}\/\d{2})-(\d{5})$/i);
  if (!m) return null;
  return { vertical: m[1], fy: m[2], vendorPadded: m[3] };
}

function extractFyFromOc(ocNumber) {
  const parts = String(ocNumber || '').split('-');
  const hit = parts.find((p) => /^\d{2}\/\d{2}$/.test(p));
  return hit || null;
}

function syncOcVerticalIfStandard(ocNumber, nextVertical) {
  const oc = String(ocNumber || '').trim();
  const v = String(nextVertical || '').trim();
  if (!oc || !v) return oc;
  // Only rewrite standard OC numbers: IFSPL-{VERTICAL}-OC-{FY}-{SEQ}
  if (!oc.startsWith('IFSPL-')) return oc;
  const parts = oc.split('-');
  if (parts.length < 5) return oc;
  if (parts[2] !== 'OC') return oc;
  if (parts[1] === v) return oc;
  const nextParts = [...parts];
  nextParts[1] = v;
  return nextParts.join('-');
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

function ymd(d) {
  return d && String(d).trim() ? String(d).trim() : '';
}

function normalizeContactNumber(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 10);
}

/** OC middle segment (IFSPL-{dept}-OC-…) or stored vertical — matches VERTICALS labels. */
function poDepartmentLabel(p) {
  const oc = String(p?.ocNumber || '').trim();
  if (oc.startsWith('IFSPL-')) {
    const seg = oc.split('-')[1];
    if (seg) return seg;
  }
  return String(p?.vertical || '').trim();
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

function makeCycle({ poWoNumber, totalContractValue, startDate, endDate, approvedAt } = {}) {
  return {
    po_wo_number: String(poWoNumber || '').trim(),
    total_contract_value: totalContractValue === '' || totalContractValue == null ? null : Number(totalContractValue) || 0,
    start_date: ymd(startDate),
    end_date: ymd(endDate),
    approved_at: approvedAt || null,
  };
}

function getLatestCycle(cycles, fallback) {
  const arr = Array.isArray(cycles) ? cycles.filter(Boolean) : [];
  if (arr.length) return arr[arr.length - 1];
  return fallback;
}

/** Optional field: empty / blank is valid. Format is checked only when a full 15-char value is entered. */
function validateGSTIN(value) {
  const v = String(value || '').trim().toUpperCase();
  if (!v) return true;
  if (v.length !== 15) return false;
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(v);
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

function deriveRmPaymentTermPayload(paymentTerms, customPercent) {
  const term = String(paymentTerms || '').trim();
  if (!term) return { paymentTermMode: null, paymentTermDays: null, advancePercent: null };
  if (term === 'Immediate') return { paymentTermMode: 'immediate', paymentTermDays: null, advancePercent: null };
  const daysMatch = term.match(/^(\d+)\s*Days$/i);
  if (daysMatch) return { paymentTermMode: 'days', paymentTermDays: Number(daysMatch[1]) || null, advancePercent: null };
  if (term === 'Advance (50% with PO)') return { paymentTermMode: 'advance', paymentTermDays: null, advancePercent: 50 };
  if (term === 'Advance (100% with PO)') return { paymentTermMode: 'advance', paymentTermDays: null, advancePercent: 100 };
  if (term === CUSTOM_PAYMENT_TERM) {
    const parsed = Number(customPercent);
    return { paymentTermMode: 'advance', paymentTermDays: null, advancePercent: Number.isFinite(parsed) ? parsed : null };
  }
  return { paymentTermMode: null, paymentTermDays: null, advancePercent: null };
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

const GST_SUPPLY_TYPES = [
  { value: 'intra', label: 'CGST + SGST (same state)' },
  { value: 'inter', label: 'IGST (other state)' },
  { value: 'sez_zero', label: '0% GST (SEZ / nil rated)' },
];

const INITIAL_FORM_RM = {
  siteId: '', locationName: '', legalName: '', billingAddress: '', shippingAddress: '', pincode: '', shipToPincode: '',
  billToShipToPinSame: true, placeOfSupply: '', gstin: '', panNumber: '',
  currentCoordinator: '', contactNumber: '', contactEmail: '', ocNumber: '', vertical: 'R&M', ocSeries: '1',
  vendorCodeDigits: '',
  ocFyEdit: null,
  vendorCode: '',
  poWoNumber: '', ratePerCategory: [{ description: '', hsnSac: '', qty: '', rate: '', penalty: '' }],
  totalContractValue: '', sacCode: DEFAULT_SAC, hsnCode: '', serviceDescription: '',
  renewalCycles: [],
  newCyclePoWoNumber: '', newCycleTotalContractValue: '',
  startDate: '', endDate: '', billingType: 'Service', billingCycle: '30', billingFrequency: 'monthly', customBillingFrequency: '', remarks: '',
  poReceivedDate: '',
  paymentTerms: 'Immediate', customPaymentTermsPercent: '',
  monthlyDutyQtyMode: '',
  lumpSumBillingMode: '',
  invoiceTermsText: '',
  sellerCin: '', sellerPan: '', msmeRegistrationNo: '', msmeClause: '',
  gstSupplyType: 'intra',
  revisedPO: false, renewalPending: false,
  poBasis: PO_BASIS_WITH_PO,
};

const POEntry = ({
  commercialPOs = [],
  setCommercialPOs,
  setInvoices,
  fixedVertical = null,
  moduleType = COMMERCIAL_MODULE_RM,
  approverModuleKeys = COMMERCIAL_RM_APPROVER_MODULE_KEYS,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, userProfile, accessibleModules } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const [sortConfig, setSortConfig] = useState({ key: 'modified', direction: 'desc' });
  /** OC segment / vertical — R&M (locked when fixedVertical is set, e.g. M&M from Maintenance) */
  const [departmentFilter, setDepartmentFilter] = useState(() => fixedVertical || '');
  const [listPoBasisFilter, setListPoBasisFilter] = useState('');
  /** Optional contract-period date range (inclusive overlap on start/end). */
  const [listDateFrom, setListDateFrom] = useState('');
  const [listDateTo, setListDateTo] = useState('');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const exportMenuRef = useRef(null);
  const [dashboardView, setDashboardView] = useState(() => readCommercialDashboardView(location.state));
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState(null);
  const freshEmptyForm = useCallback(
    () => ({
      ...INITIAL_FORM_RM,
      vertical: fixedVertical || INITIAL_FORM_RM.vertical,
    }),
    [fixedVertical]
  );
  const [formData, setFormData] = useState(() => ({
    ...INITIAL_FORM_RM,
    vertical: fixedVertical || INITIAL_FORM_RM.vertical,
  }));
  const [viewHistoryPoId, setViewHistoryPoId] = useState(null);
  const [gstinError, setGstinError] = useState('');
  const [contactError, setContactError] = useState('');
  const [gstTypeError, setGstTypeError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [savingPo, setSavingPo] = useState(false);
  const saveLockRef = useRef(false);
  const pendingCreateIdRef = useRef(null);
  const canApproveCommercialPOs = userCanApproveInModules(userProfile, accessibleModules, approverModuleKeys);
  const currentActorName = getCommercialPoActorDisplayName(userProfile, user);
  const highlightedPoId = useMemo(
    () => new URLSearchParams(location.search).get('highlightPoId') || '',
    [location.search]
  );

  const fyForOc = formData.ocFyEdit || getFinancialYear();

  const clientProfilesFromPOs = useMemo(
    () => buildCommercialClientProfiles(commercialPOs, moduleType, 'rm', { excludePoId: editId }),
    [commercialPOs, editId, moduleType]
  );

  const handleApplyClientSnapshot = (snapshot) => {
    setFormData((prev) => ({ ...prev, ...snapshot }));
    setGstinError('');
    setContactError('');
    const snapGstin = String(snapshot.gstin || '').trim();
    if (snapGstin && !validateGSTIN(snapGstin)) {
      setGstinError('GSTIN must be 15-digit alphanumeric (e.g. 27AABCU9603R1ZM), or leave blank');
    }
    if (snapshot.contactNumber && normalizeContactNumber(snapshot.contactNumber).length !== 10) {
      setContactError('Contact Number must be exactly 10 digits.');
    }
    const msg = validateGstSupplyTypeForState(
      snapshot.placeOfSupply,
      snapshot.billingAddress,
      snapshot.gstSupplyType
    );
    setGstTypeError(msg);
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

  const approveSupplementaryBill = (po) => {
    if (!canApproveCommercialPOs || !po) return;
    const nowIso = new Date().toISOString();
    setCommercialPOs((prev) =>
      prev.map((p) =>
        p.id === po.id
          ? {
              ...p,
              supplementaryRequestStatus: SUPPLEMENTARY_STATUS.APPROVED,
              supplementaryApprovedAt: nowIso,
              updateHistory: Array.isArray(p.updateHistory)
                ? [...p.updateHistory, { at: nowIso, summary: 'Post-contract billing approved — bill on this OC using Create Invoice' }]
                : [{ at: nowIso, summary: 'Post-contract billing approved — bill on this OC using Create Invoice' }],
            }
          : p
      )
    );
  };

  const rejectSupplementaryBill = (po) => {
    if (!canApproveCommercialPOs || !po) return;
    const nowIso = new Date().toISOString();
    setCommercialPOs((prev) =>
      prev.map((p) =>
        p.id === po.id
          ? {
              ...p,
              supplementaryRequestStatus: SUPPLEMENTARY_STATUS.REJECTED,
              supplementaryApprovedAt: null,
              updateHistory: Array.isArray(p.updateHistory)
                ? [...p.updateHistory, { at: nowIso, summary: 'Post-contract billing request rejected' }]
                : [{ at: nowIso, summary: 'Post-contract billing request rejected' }],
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

  const MultilineBadgeText = ({ text }) => {
    const t = String(text || '');
    const parts =
      t.includes('Approved by ') ? ['Approved by', t.replace('Approved by ', '')]
      : t.includes('Rejected by ') ? ['Rejected by', t.replace('Rejected by ', '')]
      : t.includes('Pending Commercial Manager approval') ? ['Pending', 'Commercial Manager approval']
      : [t];

    return (
      <span className="block text-center leading-tight whitespace-normal">
        {parts.map((p, i) => (
          <span key={`${p}-${i}`} className="block">
            {p}
          </span>
        ))}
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
    if (next) {
      setDashboardView(next);
      setShowForm(false);
      setEditId(null);
    }
  }, [location.state]);

  const clearDashboardView = () => {
    setDashboardView(null);
    navigate(location.pathname, { replace: true, state: null });
  };

  const filteredList = useMemo(() => {
    // Hide supplementary/mock POs from PO Entry UI — only manage the parent PO here.
    let list = commercialPOs.filter((p) => !p.isSupplementary);
    if (dashboardView?.idSet?.size) {
      list = list.filter((p) => dashboardView.idSet.has(String(p.id)));
    }
    // Commercial R&M: show R&M only. AMC / IEV / M&M are handled in their own modules.
    if (!fixedVertical) {
      list = list.filter((p) => poDepartmentLabel(p) === 'R&M');
    }
    if (departmentFilter) {
      list = list.filter((p) => poDepartmentLabel(p) === departmentFilter);
    }
    if (listPoBasisFilter === 'with_po') {
      list = list.filter((p) => resolveBillingPoBasis(p) === PO_BASIS_WITH_PO);
    } else if (listPoBasisFilter === 'without_po') {
      list = list.filter((p) => resolveBillingPoBasis(p) === PO_BASIS_WITHOUT_PO);
    }
    if (listDateFrom || listDateTo) {
      list = list.filter((p) => poOverlapsDateRange(p, listDateFrom, listDateTo));
    }
    if (!searchTerm.trim()) return list;
    const s = searchTerm.toLowerCase();
    return list.filter(
      (p) =>
        p.ocNumber?.toLowerCase().includes(s) ||
        p.poWoNumber?.toLowerCase().includes(s) ||
        p.legalName?.toLowerCase().includes(s) ||
        p.siteId?.toLowerCase().includes(s)
    );
  }, [
    commercialPOs,
    searchTerm,
    departmentFilter,
    listPoBasisFilter,
    listDateFrom,
    listDateTo,
    fixedVertical,
    dashboardView,
  ]);

  const sortedFilteredList = useMemo(() => {
    const dir = sortConfig.direction === 'asc' ? 1 : -1;
    return [...filteredList].sort((a, b) => {
      const getValue = (po) => {
        switch (sortConfig.key) {
          case 'ocNumber': return String(po.ocNumber || '').toLowerCase();
          case 'siteLocation': return String([po.siteId, po.locationName].filter(Boolean).join(' ') || '').toLowerCase();
          case 'client': return String(po.legalName || '').toLowerCase();
          case 'poWo': return String(po.poWoNumber || '').toLowerCase();
          case 'startEnd': return new Date(po.startDate || po.endDate || 0).getTime() || 0;
          case 'status': return String(po.approvalStatus || '').toLowerCase();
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

  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [searchTerm, departmentFilter, listPoBasisFilter, listDateFrom, listDateTo, sortConfig, dashboardView]);

  useEffect(() => {
    if (!exportMenuOpen) return undefined;
    const onDocClick = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [exportMenuOpen]);

  const handleExportPos = async (format) => {
    setExportMenuOpen(false);
    if (!sortedFilteredList.length) {
      toast.warning('No PO/WO records to export for the current filters.');
      return;
    }
    setExportBusy(true);
    try {
      const prefix = fixedVertical === 'M&M' ? 'mm-po-entry' : 'rm-po-entry';
      const result = downloadPoEntryExport(sortedFilteredList, { format, filenamePrefix: prefix });
      toast.success(
        `Exported ${result.poCount} PO(s) · ${result.lineCount} line item(s) as ${format === 'csv' ? 'CSV' : 'Excel'}.`
      );
    } catch (err) {
      console.error('PO Entry export failed:', err);
      toast.error(err?.message || 'Could not export PO data.');
    } finally {
      setExportBusy(false);
    }
  };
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
    setListPoBasisFilter('');
    setListDateFrom('');
    setListDateTo('');
    setSortConfig({ key: 'modified', direction: 'desc' });
  }, [commercialPOs, highlightedPoId]);

  useEffect(() => {
    if (!highlightedPoId || !sortedFilteredList.length) return;
    const idx = sortedFilteredList.findIndex((po) => String(po.id) === String(highlightedPoId));
    if (idx < 0) return;
    const targetPage = Math.floor(idx / PAGE_SIZE) + 1;
    setPage(targetPage);
    window.setTimeout(() => {
      document.getElementById(poRowDomId(highlightedPoId))?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 120);
  }, [highlightedPoId, sortedFilteredList]);

  const nextId = useMemo(() => Math.max(0, ...commercialPOs.map((p) => p.id), 0) + 1, [commercialPOs]);
  const nextSeries = useMemo(() => {
    const fy = getFinancialYear();
    const sameFy = commercialPOs.filter((p) => p.ocNumber && p.ocNumber.includes(fy));
    const nums = sameFy.map((p) => parseInt(p.ocNumber?.split('-').pop() || '0', 10));
    return (Math.max(0, ...nums) + 1).toString().padStart(5, '0');
  }, [commercialPOs]);

  const handleOpenAdd = () => {
    pendingCreateIdRef.current =
      newUuid();
    setEditId(null);
    const vertForDummy = fixedVertical || departmentFilter || INITIAL_FORM_RM.vertical;
    const useWithout = listPoBasisFilter === 'without_po';
    const dummies = useWithout
      ? buildWithoutPoDummyIds({ verticalLabel: vertForDummy, ocSeries: nextSeries })
      : { ocNumber: '', poWoNumber: '' };
    setFormData({
      ...freshEmptyForm(),
      ocSeries: nextSeries,
      ocFyEdit: null,
      vendorCodeDigits: '',
      ocNumber: useWithout ? dummies.ocNumber : '',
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
    pendingCreateIdRef.current = null;
    setEditId(po.id);
    const cycles = Array.isArray(po.renewalCycles) ? po.renewalCycles : [];
    const parsed = parseStructuredOc(po.ocNumber);
    const fyLive = getFinancialYear();
    let vendorDigits = '';
    let ocFyEdit = fyLive;
    if (parsed) {
      vendorDigits = parsed.vendorPadded;
      ocFyEdit = parsed.fy;
    } else {
      vendorDigits =
        String(po.vendorCode ?? po.vendor_code ?? po.ocSeries ?? '').trim() ||
        String((po.ocNumber || '').split('-').pop() || '').trim() ||
        '';
      ocFyEdit = extractFyFromOc(po.ocNumber) || fyLive;
    }
    setFormData({
      siteId: po.siteId || '', locationName: po.locationName || '', legalName: po.legalName || '',
      billingAddress: po.billingAddress || '', shippingAddress: po.shippingAddress || '',
      pincode: normalizePoPincode(po.pincode),
      shipToPincode: normalizePoPincode(po.shipToPincode ?? po.ship_to_pincode),
      billToShipToPinSame: deriveBillToShipToPinSameFromPo(po),
      placeOfSupply: po.placeOfSupply || '',
      gstin: po.gstin || '', panNumber: po.panNumber || '', currentCoordinator: po.currentCoordinator || '',
      contactNumber: po.contactNumber || '', contactEmail: po.contactEmail || '', ocNumber: po.ocNumber || '',
      vertical: fixedVertical || (parsed ? parsed.vertical : (po.ocNumber && po.ocNumber.split('-')[1])) || po.vertical || INITIAL_FORM_RM.vertical,
      ocSeries: vendorDigits || (po.ocNumber && po.ocNumber.split('-').pop()) || '1',
      vendorCodeDigits: vendorDigits,
      ocFyEdit,
      poWoNumber: po.poWoNumber || '',
      renewalCycles: cycles,
      newCyclePoWoNumber: '',
      newCycleTotalContractValue: '',
      vendorCode: po.vendorCode || po.vendor_code || '',
      ratePerCategory: Array.isArray(po.ratePerCategory) && po.ratePerCategory.length
        ? po.ratePerCategory.map((r) => ({
            description: r.description || r.designation || '',
            hsnSac: r.hsnSac ?? r.hsn_sac ?? r.sacHsn ?? r.sac_hsn ?? '',
            qty: r.qty ?? r.quantity ?? r.poQty ?? r.po_qty ?? '',
            rate: r.rate ?? '',
            penalty: r.penalty ?? r.category_penalty ?? '',
          }))
        : [{ description: '', hsnSac: '', qty: '', rate: '', penalty: '' }],
      totalContractValue: po.totalContractValue ?? '', sacCode: po.sacCode || DEFAULT_SAC, hsnCode: po.hsnCode || '',
      serviceDescription: po.serviceDescription || '', startDate: po.startDate || '', endDate: po.endDate || '',
      poReceivedDate: po.poReceivedDate || '',
      billingType: po.billingType || 'Service',
      ...(fixedVertical === 'M&M'
        ? (() => {
            const mmFreq = resolveMmBillingFrequencyForForm(po);
            const cycle = billingCycleForMmFrequency(mmFreq.billingFrequency);
            return {
              billingFrequency: mmFreq.billingFrequency,
              customBillingFrequency: mmFreq.customBillingFrequency,
              billingCycle: String(po.billingCycle || cycle || ''),
            };
          })()
        : {
            billingCycle: String(po.billingCycle || (po.billingFrequency === 'quarterly' ? '90' : '30')),
            billingFrequency: po.billingFrequency === 'quarterly' ? 'quarterly' : 'monthly',
            customBillingFrequency: '',
          }),
      remarks: po.remarks || po.paymentTerms || '',
      paymentTerms: po.paymentTerms || 'Immediate',
      customPaymentTermsPercent: po.customPaymentTermsPercent || '',
      monthlyDutyQtyMode:
        po.billingType === 'Monthly'
          ? (po.monthlyDutyQtyMode || po.monthly_duty_qty_mode || 'po_geometry')
          : '',
      lumpSumBillingMode:
        po.billingType === 'Lump Sum'
          ? (() => {
              const m = String(po.lumpSumBillingMode || po.lump_sum_billing_mode || 'normal').toLowerCase();
              if (m === 'fire_tender') return 'truck';
              return po.lumpSumBillingMode || po.lump_sum_billing_mode || 'normal';
            })()
          : '',
      invoiceTermsText: po.invoiceTermsText || '',
      sellerCin: po.sellerCin || '',
      sellerPan: po.sellerPan || '',
      msmeRegistrationNo: po.msmeRegistrationNo || '',
      msmeClause: po.msmeClause || '',
      gstSupplyType: po.gstSupplyType || 'intra',
      revisedPO: !!po.revisedPO, renewalPending: !!po.renewalPending,
      approvalStatus: po.approvalStatus || APPROVAL_STATUS.DRAFT,
      poBasis: resolveBillingPoBasis(po) === PO_BASIS_WITHOUT_PO ? PO_BASIS_WITHOUT_PO : PO_BASIS_WITH_PO,
    });
    setGstinError('');
    setContactError('');
    setGstTypeError('');
    setSaveError('');
    setShowForm(true);
  };

  const handleGstinBlur = () => {
    const v = String(formData.gstin || '').trim();
    if (v && !validateGSTIN(v)) {
      setGstinError('GSTIN must be 15-digit alphanumeric (e.g. 27AABCU9603R1ZM), or leave blank');
    } else {
      setGstinError('');
    }
  };

  const addRateRow = () =>
    setFormData((prev) => ({
      ...prev,
      ratePerCategory: [...prev.ratePerCategory, { description: '', hsnSac: '', qty: '', rate: '', penalty: '' }],
    }));
  const updateRateRow = (idx, field, value) =>
    setFormData((prev) => ({ ...prev, ratePerCategory: prev.ratePerCategory.map((r, i) => (i === idx ? { ...r, [field]: value } : r)) }));
  const removeRateRow = (idx) => {
    if (formData.ratePerCategory.length <= 1) return;
    setFormData((prev) => ({ ...prev, ratePerCategory: prev.ratePerCategory.filter((_, i) => i !== idx) }));
  };
  const handleDateInputChange = (field, value) => {
    if (!isValidDateInputValue(value)) return;
    setFormData((prev) => ({ ...prev, [field]: normalizeDateInputValue(value) }));
  };

  const sendToApproval = (id) => {
    const nowIso = new Date().toISOString();
    setCommercialPOs((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              approvalStatus: APPROVAL_STATUS.SENT,
              approvalSentAt: nowIso,
              updateHistory: [
                ...(Array.isArray(p.updateHistory) ? p.updateHistory : []),
                {
                  at: nowIso,
                  event: 'po_sent_for_approval',
                  summary: 'PO sent for approval',
                  actorUserId: user?.id || null,
                  actorName: currentActorName,
                },
              ],
            }
          : p
      )
    );
  };

  const approvePO = (id) => {
    if (!canApproveCommercialPOs) return;
    const nowIso = new Date().toISOString();
    // Functional updater keeps the full scoped list (avoids stale array replace that can drop rows until refresh).
    setCommercialPOs((prev) => {
      const target = prev.find((p) => p.id === id);
      if (!target) return prev;

      const next = prev.map((p) => {
        if (p.id !== id) return p;
        const cycles = Array.isArray(p.renewalCycles) ? [...p.renewalCycles] : [];
        const latestIdx = cycles.length ? cycles.length - 1 : -1;
        const latest = latestIdx >= 0 ? { ...cycles[latestIdx] } : null;
        if (latest && !latest.approved_at) {
          latest.approved_at = nowIso;
          cycles[latestIdx] = latest;
        }
        const hasActiveRenewal = latest && latest.po_wo_number && latest.total_contract_value != null;
        return {
          ...p,
          approvalStatus: APPROVAL_STATUS.APPROVED,
          approvedByUserId: user?.id || null,
          approvedByName: currentActorName,
          approvedAt: nowIso,
          ...(cycles.length ? { renewalCycles: cycles } : {}),
          ...(hasActiveRenewal
            ? {
                poWoNumber: latest.po_wo_number,
                totalContractValue: Number(latest.total_contract_value) || 0,
                startDate: latest.start_date || p.startDate,
                endDate: latest.end_date || p.endDate,
                supplementaryRequestStatus: null,
                supplementaryReason: null,
                supplementaryRequestedAt: null,
                supplementaryApprovedAt: null,
              }
            : {}),
          updateHistory: Array.isArray(p.updateHistory)
            ? [
                ...p.updateHistory,
                {
                  at: nowIso,
                  event: 'po_approved',
                  summary: hasActiveRenewal
                    ? `PO renewed and approved (${latest.po_wo_number})`
                    : `PO approved by ${currentActorName}`,
                  actorUserId: user?.id || null,
                  actorName: currentActorName,
                },
              ]
            : [
                {
                  at: nowIso,
                  event: 'po_approved',
                  summary: hasActiveRenewal
                    ? `PO renewed and approved (${latest?.po_wo_number || ''})`
                    : `PO approved by ${currentActorName}`,
                  actorUserId: user?.id || null,
                  actorName: currentActorName,
                },
              ],
        };
      });

      const latest = getLatestCycle(target?.renewalCycles, null);
      if (!(latest?.po_wo_number && latest?.total_contract_value != null)) return next;

      const legacySupp = prev.find(
        (p) => p.isSupplementary && String(p.supplementaryParentPoId || '') === String(id)
      );
      setInvoices((invs) =>
        invs.map((inv) => {
          const parentMatch = String(inv.poId) === String(id);
          const legacySuppMatch = legacySupp && String(inv.poId) === String(legacySupp.id);
          if (!parentMatch && !legacySuppMatch) return inv;
          const mockPoHit = typeof inv.poWoNumber === 'string' && inv.poWoNumber.includes('-SUPP-');
          const shouldRoll = legacySuppMatch || inv.isPostContractBuffer || (parentMatch && mockPoHit);
          if (!shouldRoll) return inv;
          return {
            ...inv,
            poId: id,
            poWoNumber: latest.po_wo_number,
            billingDurationFrom: latest.start_date || inv.billingDurationFrom,
            billingDurationTo: latest.end_date || inv.billingDurationTo,
            isPostContractBuffer: false,
            updated_at: nowIso,
          };
        })
      );

      return next.map((p) => {
        if (!p.isSupplementary) return p;
        if (String(p.supplementaryParentPoId || '') !== String(id)) return p;
        return {
          ...p,
          poWoNumber: latest.po_wo_number,
          totalContractValue: Number(latest.total_contract_value) || 0,
          startDate: latest.start_date || p.startDate,
          endDate: latest.end_date || p.endDate,
          updateHistory: Array.isArray(p.updateHistory)
            ? [...p.updateHistory, { at: nowIso, summary: `Legacy supplementary row aligned to renewed PO/WO ${latest.po_wo_number}` }]
            : [{ at: nowIso, summary: `Legacy supplementary row aligned to renewed PO/WO ${latest.po_wo_number}` }],
        };
      });
    });
  };

  const rejectPO = (id) => {
    if (!canApproveCommercialPOs) return;
    const nowIso = new Date().toISOString();
    setCommercialPOs((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              approvalStatus: APPROVAL_STATUS.REJECTED,
              rejectedByUserId: user?.id || null,
              rejectedByName: currentActorName,
              rejectedAt: nowIso,
              updateHistory: [
                ...(Array.isArray(p.updateHistory) ? p.updateHistory : []),
                {
                  at: nowIso,
                  event: 'po_rejected',
                  summary: `PO rejected by ${currentActorName}`,
                  actorUserId: user?.id || null,
                  actorName: currentActorName,
                },
              ],
            }
          : p
      )
    );
  };

  const savePO = async () => {
    if (saveLockRef.current || savingPo) return;
    saveLockRef.current = true;
    try {
    // GSTIN is optional — never block save for missing/invalid GSTIN.
    setGstinError('');
    if (formData.contactNumber && normalizeContactNumber(formData.contactNumber).length !== 10) {
      setContactError('Contact Number must be exactly 10 digits.');
      return;
    }
    // Validate GST type selection against state
    const gstErr = validateGstSupplyTypeForState(formData.placeOfSupply, formData.billingAddress, formData.gstSupplyType);
    if (gstErr) {
      setGstTypeError(gstErr);
      return;
    }
    setGstTypeError('');
    if (!String(formData.legalName || '').trim()) {
      setSaveError('Enter the client legal name.');
      return;
    }
    const billPin = String(formData.pincode || '').trim();
    if (billPin && billPin.length !== 6) {
      setSaveError('Bill-to pincode must be 6 digits.');
      return;
    }
    if (formData.billToShipToPinSame === false) {
      const shipPin = String(formData.shipToPincode || '').trim();
      if (shipPin && shipPin.length !== 6) {
        setSaveError('Ship-to pincode must be 6 digits.');
        return;
      }
    }
    const isWithoutPo = formData.poBasis === PO_BASIS_WITHOUT_PO;
    const vertForDummy = fixedVertical || formData.vertical || INITIAL_FORM_RM.vertical;
    const dummies = buildWithoutPoDummyIds({
      verticalLabel: vertForDummy,
      ocSeries: formData.ocSeries || nextSeries,
    });
    const trimmedPoWoNumber =
      (formData.poWoNumber || '').trim() ||
      String(formData.newCyclePoWoNumber || '').trim() ||
      (isWithoutPo ? dummies.poWoNumber : '');

    let ocNum = '';
    let paddedVendorSave = '';

    if (!isWithoutPo) {
      const trimmedManualOc = (formData.ocNumber || '').trim();
      if (!trimmedManualOc) {
        setSaveError('Enter OC number.');
        return;
      }
      ocNum = trimmedManualOc;
      paddedVendorSave = String(formData.vendorCodeDigits ?? '').trim();
    } else {
      const trimmedOcNumber = (formData.ocNumber || '').trim() || dummies.ocNumber;
      const ocVert = vertForDummy;
      const ocBase = trimmedOcNumber || generateOCNumber(ocVert, formData.ocSeries || nextSeries);
      ocNum = syncOcVerticalIfStandard(ocBase, ocVert);
    }

    const primaryTotalEmpty =
      formData.totalContractValue === '' || formData.totalContractValue == null;
    const totalVal = primaryTotalEmpty
      ? (formData.newCycleTotalContractValue !== '' && formData.newCycleTotalContractValue != null
          ? Number(formData.newCycleTotalContractValue) || 0
          : 0)
      : Number(formData.totalContractValue) || 0;
    const hasDuplicatePO = commercialPOs.some((p) => {
      if (editId && p.id === editId) return false;
      const samePoWo = trimmedPoWoNumber && (p.poWoNumber || '').trim().toLowerCase() === trimmedPoWoNumber.toLowerCase();
      if (!samePoWo) return false;
      return true;
    });
    if (hasDuplicatePO) {
      setSaveError('Duplicate PO/WO Number is not allowed.');
      return;
    }
    if (!isWithoutPo && !trimmedPoWoNumber) {
      setSaveError(editId ? 'Enter the renewal PO/WO number.' : 'Enter the PO/WO number.');
      return;
    }
    if (isWithoutPo && !trimmedPoWoNumber) {
      setSaveError('Could not assign dummy PO/WO identifier.');
      return;
    }
    const poType = ALLOWED_RM_PO_TYPES.has(formData.billingType) ? formData.billingType : 'Service';
    const rmPayment = deriveRmPaymentTermPayload(formData.paymentTerms, formData.customPaymentTermsPercent);
    const rates = formData.ratePerCategory.map((r) => ({
      description: (r.description || '').trim() || 'Other',
      hsnSac: String(r.hsnSac ?? r.hsn_sac ?? r.sacHsn ?? r.sac_hsn ?? '').trim(),
      qty: Number(r.qty) || 0,
      rate: Number(r.rate) || 0,
      penalty:
        formData.billingType === 'Lump Sum'
          ? Math.max(0, Number(r.penalty) || 0)
          : 0,
    }));
    const prevPo = editId ? commercialPOs.find((p) => p.id === editId) : null;
    const newId =
      editId ??
      pendingCreateIdRef.current ??
      newUuid();
    if (!editId) pendingCreateIdRef.current = newId;
    const nowIso = new Date().toISOString();
    const historyPrev = Array.isArray(prevPo?.updateHistory) ? [...prevPo.updateHistory] : [];
    if (editId && prevPo) {
      historyPrev.push({
        at: nowIso,
        summary: 'PO/WO updated — requires Commercial approval again',
      });
    }
    const po = {
      id: newId, siteId: formData.siteId.trim() || `SITE-${String(newId).slice(0, 8)}`,
      locationName: formData.locationName.trim() || formData.legalName, legalName: formData.legalName.trim(),
      billingAddress: formData.billingAddress.trim(),
      shippingAddress: formData.shippingAddress.trim(),
      pincode: String(formData.pincode || '').trim() || null,
      shipToPincode: shipToPincodeForPoSave(formData),
      placeOfSupply: formData.placeOfSupply.trim(),
      gstin: formData.gstin.trim().toUpperCase(),
      panNumber: (formData.panNumber || '').trim().toUpperCase(),
      currentCoordinator: formData.currentCoordinator.trim(), contactNumber: formData.contactNumber.trim(),
      contactEmail: formData.contactEmail.trim(),
      vendorCode: isWithoutPo
        ? (formData.vendorCode || '').trim()
        : paddedVendorSave || parseStructuredOc(ocNum)?.vendorPadded || '',
      gstSupplyType: formData.gstSupplyType || 'intra',
      contactHistoryLog: editId ? (commercialPOs.find((p) => p.id === editId)?.contactHistoryLog || [])
        : [{
            name: formData.currentCoordinator.trim(),
            number: formData.contactNumber.trim(),
            email: formData.contactEmail.trim(),
            from: formData.startDate || new Date().toISOString().slice(0, 10),
            to: null,
          }],
      ocNumber: ocNum,
      ocSeries: isWithoutPo
        ? formData.ocSeries || nextSeries
        : parseStructuredOc(ocNum)?.vendorPadded || paddedVendorSave || '',
      vertical:
        (fixedVertical ||
          (ocNum && String(ocNum).includes('-') ? String(ocNum).split('-')[1] : '') ||
          formData.vertical ||
          INITIAL_FORM_RM.vertical),
      poWoNumber: trimmedPoWoNumber,
      renewalCycles: Array.isArray(formData.renewalCycles) ? formData.renewalCycles : [],
      ratePerCategory: rates.length ? rates : [{ description: 'Other', hsnSac: '', qty: 0, rate: 0, penalty: 0 }], totalContractValue: totalVal,
      sacCode: '', hsnCode: '', serviceDescription: formData.serviceDescription.trim(),
      startDate: formData.startDate || '', endDate: formData.endDate || '', poReceivedDate: formData.poReceivedDate || '', billingType: poType,
      billingFrequency:
        fixedVertical === 'M&M'
          ? resolveMmBillingFrequencyForSave(formData)
          : formData.billingFrequency === 'quarterly'
            ? 'quarterly'
            : 'monthly',
      billingCycle:
        fixedVertical === 'M&M'
          ? billingCycleForMmFrequency(formData.billingFrequency)
          : formData.billingFrequency === 'quarterly'
            ? 90
            : 30,
      remarks: formData.remarks.trim(),
      paymentTerms: formData.paymentTerms || 'Immediate',
      customPaymentTermsPercent:
        formData.paymentTerms === CUSTOM_PAYMENT_TERM ? String(formData.customPaymentTermsPercent || '').trim() : '',
      paymentTermMode: rmPayment.paymentTermMode,
      paymentTermDays: rmPayment.paymentTermDays,
      advancePercent: rmPayment.advancePercent,
      monthlyDutyQtyMode: null,
      lumpSumBillingMode: null,
      invoiceTermsText: formData.invoiceTermsText.trim(),
      sellerCin: (formData.sellerCin || '').trim(),
      sellerPan: (formData.sellerPan || '').trim(),
      msmeRegistrationNo: (formData.msmeRegistrationNo || '').trim(),
      msmeClause: (formData.msmeClause || '').trim(),
      revisedPO: formData.revisedPO, renewalPending: formData.renewalPending,
      status: formData.endDate && new Date(formData.endDate) < new Date() ? 'expired' : 'active',
      approvalStatus: editId ? APPROVAL_STATUS.DRAFT : (prevPo?.approvalStatus || APPROVAL_STATUS.DRAFT),
      approvalSentAt: editId ? null : (prevPo?.approvalSentAt || null),
      updateHistory: editId ? historyPrev : [],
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
    };

    // Renewal cycle: only when editing an existing PO and contract has ended (new POs use NEW fields for primary PO via merge above).
    const canAddNewCycle = isAfterContractEnd(formData.endDate);
    const hasNewCycle = String(formData.newCyclePoWoNumber || '').trim() && (formData.newCycleTotalContractValue !== '' && formData.newCycleTotalContractValue != null);
    if (editId && hasNewCycle && !canAddNewCycle) {
      setSaveError('Renewal PO/WO can only be saved after the contract end date. Clear the renewal fields or update the contract dates.');
      return;
    }
    if (canAddNewCycle && hasNewCycle && editId) {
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
    setSavingPo(true);
    try {
      if (editId) await setCommercialPOs((prev) => prev.map((p) => (p.id === editId ? po : p)));
      else {
        await setCommercialPOs((prev) => {
          const list = prev || [];
          const idx = list.findIndex((p) => String(p.id) === String(po.id));
          if (idx >= 0) return list.map((p, i) => (i === idx ? po : p));
          return [...list, po];
        });
      }
      setSaveError('');
      pendingCreateIdRef.current = null;
      setShowForm(false);
      setEditId(null);
      setFormData(freshEmptyForm());
      toast.success(editId ? 'PO/WO updated.' : 'PO/WO saved.');
    } catch (err) {
      const msg = err?.message || 'Could not save PO/WO. Check the details and try again.';
      setSaveError(msg);
      toast.warning(msg);
    } finally {
      setSavingPo(false);
    }
    } finally {
      saveLockRef.current = false;
    }
  };

  const deletePO = async (id) => { if (await confirmDialog({ title: "Delete PO", message: 'Delete this PO? Billing may be affected.', confirmLabel: "Delete", tone: "danger" })) setCommercialPOs((prev) => prev.filter((p) => p.id !== id)); };
  const poForHistory = viewHistoryPoId ? commercialPOs.find((p) => p.id === viewHistoryPoId) : null;

  return (
    <div className="w-full overflow-y-auto p-4 sm:p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div className="bg-blue-100 p-3 rounded-lg shrink-0"><FileCheck className="w-6 h-6 text-blue-600" /></div>
          <div>
            <h2 className="text-xl font-bold text-gray-900">PO / WO Management</h2>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          {fixedVertical !== 'M&M' ? (
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              onClick={() => setExportMenuOpen((open) => !open)}
              disabled={exportBusy || !sortedFilteredList.length}
              className="bg-white text-gray-800 border border-gray-300 px-4 py-2.5 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              title={
                sortedFilteredList.length
                  ? `Export ${sortedFilteredList.length} filtered PO(s)`
                  : 'No filtered POs to export'
              }
            >
              <Download className="h-5 w-5" />
              {exportBusy ? 'Exporting…' : 'Export'}
              <ChevronDown className="h-4 w-4 text-gray-500" />
            </button>
            {exportMenuOpen ? (
              <div
                role="menu"
                className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-gray-200 bg-white py-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-sm text-gray-800 hover:bg-gray-50"
                  onClick={() => handleExportPos('xlsx')}
                >
                  Excel (.xlsx)
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-sm text-gray-800 hover:bg-gray-50"
                  onClick={() => handleExportPos('csv')}
                >
                  CSV (.csv)
                </button>
              </div>
            ) : null}
          </div>
          ) : null}
          <button type="button" onClick={handleOpenAdd} className="bg-blue-600 text-white px-4 py-2.5 rounded-lg hover:bg-blue-700 flex items-center justify-center gap-2">
            <Plus className="h-5 w-5" /> Add PO/WO
          </button>
        </div>
      </div>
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
          <span className="font-semibold">Next — Billing:</span> After you <strong>send for approval</strong> and the PO is{' '}
          <strong>approved</strong>, open <strong>Billing</strong>, choose the <strong>same vertical</strong>
          {fixedVertical ? (
            <> (<strong>{fixedVertical}</strong>)</>
          ) : (
            <> (R&amp;M)</>
          )}
          , then <strong>Create Invoice</strong>.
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
            placeholder="Search by OC, PO number, client, site..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            aria-label="Search POs"
          />
        </div>
        {!fixedVertical ? (
        <div className="shrink-0 w-full sm:w-52">
          <label htmlFor="po-entry-department-filter" className="sr-only">
            Department
          </label>
          <select
            id="po-entry-department-filter"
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
        ) : null}
        <div className="shrink-0 w-full sm:w-48">
          <label htmlFor="rm-po-list-po-basis-filter" className="sr-only">
            PO basis
          </label>
          <select
            id="rm-po-list-po-basis-filter"
            value={listPoBasisFilter}
            onChange={(e) => setListPoBasisFilter(e.target.value)}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="">All — With / Without PO</option>
            <option value="with_po">With PO only</option>
            <option value="without_po">Without PO only</option>
          </select>
        </div>
        <div className="shrink-0 w-full sm:w-40">
          <label htmlFor="rm-po-list-date-from" className="sr-only">
            Contract from date
          </label>
          <input
            id="rm-po-list-date-from"
            type="date"
            value={listDateFrom}
            onChange={(e) => setListDateFrom(e.target.value)}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            title="Contract period from"
            aria-label="Contract period from"
          />
        </div>
        <div className="shrink-0 w-full sm:w-40">
          <label htmlFor="rm-po-list-date-to" className="sr-only">
            Contract to date
          </label>
          <input
            id="rm-po-list-date-to"
            type="date"
            value={listDateTo}
            onChange={(e) => setListDateTo(e.target.value)}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            title="Contract period to"
            aria-label="Contract period to"
          />
        </div>
        <div className="shrink-0 w-full sm:w-44">
          <label htmlFor="rm-po-list-sort-key" className="sr-only">
            Sort by
          </label>
          <select
            id="rm-po-list-sort-key"
            value={sortConfig.key}
            onChange={(e) => setSortConfig((prev) => ({ ...prev, key: e.target.value }))}
            className="w-full h-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="modified">Last modified</option>
            <option value="created">Last created</option>
            <option value="ocNumber">OC number</option>
            <option value="client">Client</option>
            <option value="siteLocation">Site / Location</option>
            <option value="poWo">PO/WO</option>
            <option value="startEnd">Start-End</option>
            <option value="status">Status</option>
          </select>
        </div>
        <div className="shrink-0 w-full sm:w-36">
          <label htmlFor="rm-po-list-sort-direction" className="sr-only">
            Sort direction
          </label>
          <select
            id="rm-po-list-sort-direction"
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
                    <th className="px-1 py-2 text-center text-[9px] sm:text-[10px] font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[8%] md:w-[7%]">
                      PO?
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[19%] md:w-[12%] lg:w-[11%]">
                      <button type="button" onClick={() => toggleSort('ocNumber')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        OC Number {renderSortIndicator('ocNumber')}
                      </button>
                    </th>
                    <th className="hidden lg:table-cell px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[17%]">
                      <button type="button" onClick={() => toggleSort('client')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        Client (Legal Name) {renderSortIndicator('client')}
                      </button>
                    </th>
                    <th className="hidden md:table-cell px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[14%] lg:w-[13%]">
                      <button type="button" onClick={() => toggleSort('siteLocation')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        Site / Location {renderSortIndicator('siteLocation')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[14%] md:w-[12%] lg:w-[10%]">
                      <button type="button" onClick={() => toggleSort('poWo')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        PO/WO {renderSortIndicator('poWo')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[13%] md:w-[11%] lg:w-[11%]">
                      <button type="button" onClick={() => toggleSort('startEnd')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        Start-End {renderSortIndicator('startEnd')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[28%] md:w-[24%] lg:w-[15%]">
                      <button type="button" onClick={() => toggleSort('status')} className="inline-flex items-center text-[10px] sm:text-xs font-bold text-black">
                        Status {renderSortIndicator('status')}
                      </button>
                    </th>
                    <th className="px-1.5 sm:px-2 py-2 sm:py-2.5 text-center text-[10px] sm:text-xs font-bold text-black border-b border-gray-200 bg-info-soft min-w-0 w-[19%] md:w-[19%] lg:w-[13%]">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {paginatedList.map((po, rowIdx) => {
                    const siteLocation = [po.siteId, po.locationName].filter(Boolean).join(' – ');
                    const approval = getApprovalBadge(po.approvalStatus, po);
                    const isHighlighted = highlightedPoId && String(po.id) === String(highlightedPoId);
                    const startDateFmt =
                      formatDateDdMmYyyy(cleanCellText(po.startDate)) || '–';
                    const endDateFmt = formatDateDdMmYyyy(cleanCellText(po.endDate)) || '–';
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
                          <TextCell
                            value={po.ocNumber}
                            className="text-center font-semibold font-mono"
                          />
                        </td>
                        <td className="hidden lg:table-cell px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 min-w-0 text-center">
                          <TextCell value={po.legalName} className="text-center" />
                        </td>
                        <td className="hidden md:table-cell px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 min-w-0 text-center">
                          <TextCell value={siteLocation} className="text-center" />
                        </td>
                        <td className="px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 text-center">
                          <TextCell value={po.poWoNumber} className="text-center" />
                        </td>
                        <td className="px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 text-center">
                          <div className="flex flex-col items-center justify-center gap-0.5 leading-none text-center min-w-0">
                            <span
                              className="font-mono tabular-nums tracking-tight truncate max-w-full"
                              title={po.startDate ? formatDateDdMmYyyy(cleanCellText(po.startDate)) || String(po.startDate) : ''}
                            >
                              {startDateFmt}
                            </span>
                            <span className="text-gray-400 select-none font-mono text-[9px] leading-none">
                              -
                            </span>
                            <span
                              className="font-mono tabular-nums tracking-tight truncate max-w-full"
                              title={po.endDate ? formatDateDdMmYyyy(cleanCellText(po.endDate)) || String(po.endDate) : ''}
                            >
                              {endDateFmt}
                            </span>
                          </div>
                        </td>
                        <td className="px-1.5 sm:px-2 py-2 text-[10px] sm:text-xs text-gray-700 text-center">
                          <div className="flex flex-col items-center justify-center gap-1 min-w-0">
                            <span
                              className={`inline-flex items-center justify-center px-1.5 py-1 text-[9px] sm:text-[10.5px] font-semibold rounded-full ${approval.cls} whitespace-normal text-center leading-tight max-w-full`}
                              title={approval.label}
                            >
                              <MultilineBadgeText text={approval.label} />
                            </span>
                            {(po.revisedPO || po.renewalPending) && (
                              <span
                                className="text-[11px] sm:text-xs leading-tight text-center"
                                title={`${po.revisedPO ? 'PO Updated' : ''}${po.revisedPO && po.renewalPending ? ' · ' : ''}${po.renewalPending ? 'Renewal Due' : ''}`}
                              >
                                {po.revisedPO && <span className="block text-amber-700 font-semibold">PO Updated</span>}
                                {po.renewalPending && <span className="block text-orange-700 font-semibold">Renewal Due</span>}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-1 sm:px-2 py-1.5 text-center min-w-0">
                          <div className="flex items-center justify-center gap-1 flex-wrap">
                            {!po.isSupplementary && (
                              <>
                                {po.supplementaryRequestStatus === SUPPLEMENTARY_STATUS.PENDING ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled
                                      className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-700 opacity-80 cursor-not-allowed"
                                      title="Post-contract billing request pending"
                                    >
                                      S
                                    </button>
                                    {canApproveCommercialPOs ? (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => approveSupplementaryBill(po)}
                                          className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                          title="Approve post-contract billing"
                                        >
                                          <CheckCircle className="w-4 h-4" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => rejectSupplementaryBill(po)}
                                          className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                                          title="Reject post-contract billing request"
                                        >
                                          <XCircle className="w-4 h-4" />
                                        </button>
                                      </>
                                    ) : null}
                                  </>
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
                            {po.approvalStatus === APPROVAL_STATUS.DRAFT && (
                              <button
                                type="button"
                                onClick={() => sendToApproval(po.id)}
                                className="inline-flex items-center justify-center gap-1 px-1.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 text-[10px] font-semibold leading-tight text-indigo-700 hover:bg-indigo-100"
                                title="Send for Approval"
                              >
                                <Send className="w-3.5 h-3.5 shrink-0" />
                                Send for Approval
                              </button>
                            )}
                            {canApproveCommercialPOs && po.approvalStatus === APPROVAL_STATUS.SENT && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => approvePO(po.id)}
                                  className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                  title="Commercial Manager Approve"
                                >
                                  <CheckCircle className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => rejectPO(po.id)}
                                  className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                                  title="Commercial Manager Reject"
                                >
                                  <XCircle className="w-4 h-4" />
                                </button>
                              </>
                            )}
                            <button type="button" onClick={() => setViewHistoryPoId(po.id)} className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100" title="View History"><History className="w-4 h-4" /></button>
                            <button type="button" onClick={() => handleOpenEdit(po)} className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-600 hover:bg-blue-100" title="Edit"><Pencil className="w-4 h-4" /></button>
                            <button type="button" onClick={() => deletePO(po.id)} className="inline-flex items-center justify-center w-6.5 h-6.5 rounded-lg border border-red-200 bg-red-50 text-red-600 hover:bg-red-100" title="Delete"><Trash2 className="w-4 h-4" /></button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {sortedFilteredList.length === 0 && <div className="p-8 text-center text-gray-500">No PO/WO found. Add one to start.</div>}
          </div>
        </div>
      </div>

      {sortedFilteredList.length > 0 && (
        <div className="px-4 py-3 border border-gray-300 border-t-0 rounded-b-xl bg-gray-50 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-gray-600">
            Showing <span className="font-medium">{start + 1}</span>–
            <span className="font-medium">{Math.min(start + PAGE_SIZE, sortedFilteredList.length)}</span> of{' '}
            <span className="font-medium">{sortedFilteredList.length}</span> PO{sortedFilteredList.length !== 1 ? 's' : ''}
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
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 flex items-start justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-6xl w-full my-8 max-h-[90vh] overflow-y-auto border border-gray-200">
            <div className="px-6 py-4 border-b border-gray-200 sticky top-0 bg-white/95 backdrop-blur flex items-center justify-between">
              <div>
                <h3 className="text-lg font-semibold text-gray-900 leading-tight">{editId ? 'Edit PO/WO' : 'Add PO/WO'}</h3>
                <p className="text-xs text-gray-500 mt-0.5">Fill in the client, PO details, and billing rules.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  pendingCreateIdRef.current = null;
                  setShowForm(false);
                }}
                className="p-2 rounded-lg text-gray-500 hover:bg-gray-100"
                aria-label="Close"
                title="Close"
              >
                ×
              </button>
            </div>
            <div className="p-4 sm:p-6 space-y-5 bg-gray-50">
              <section className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm">
                <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="rm-po-billing-basis">
                  Billing basis
                </label>
                <select
                  id="rm-po-billing-basis"
                  value={formData.poBasis}
                  onChange={(e) => {
                    const v = e.target.value;
                    const vl = fixedVertical || formData.vertical || INITIAL_FORM_RM.vertical;
                    if (v === PO_BASIS_WITHOUT_PO) {
                      const d = buildWithoutPoDummyIds({
                        verticalLabel: vl,
                        ocSeries: formData.ocSeries || nextSeries,
                      });
                      setFormData((p) => ({
                        ...p,
                        poBasis: v,
                        ocNumber: p.ocNumber?.trim() || d.ocNumber,
                        poWoNumber: p.poWoNumber?.trim() || d.poWoNumber,
                      }));
                    } else {
                      setFormData((p) => ({ ...p, poBasis: v }));
                    }
                  }}
                  className="w-full max-w-md border border-gray-300 rounded-lg px-3 py-2 bg-white"
                >
                  <option value={PO_BASIS_WITH_PO}>With PO</option>
                  <option value={PO_BASIS_WITHOUT_PO}>Without PO</option>
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Without PO: OC and WOPO identifiers are prefilled (editable). Customer PO/WO number is optional for filing bills.
                </p>
              </section>
              <section className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm">
                <div className="flex items-center justify-between gap-3 mb-4">
                  <h4 className="text-sm font-semibold text-gray-900">1. Client Identity</h4>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-4">
                  <div className="min-w-0">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-legal-name">
                      Legal Name (for GST)
                    </label>
                    <ClientLegalNameAutocomplete
                      id="rm-po-legal-name"
                      value={formData.legalName}
                      onChange={(v) => setFormData((p) => ({ ...p, legalName: v }))}
                      profiles={clientProfilesFromPOs}
                      onApplySnapshot={handleApplyClientSnapshot}
                      placeholder="Type name or pick a saved client"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-billing-address">
                      Billing Address (with State)
                    </label>
                    <input
                      id="rm-po-billing-address"
                      type="text"
                      value={formData.billingAddress}
                      onChange={(e) => {
                        const v = e.target.value;
                        setFormData((p) => ({ ...p, billingAddress: v }));
                        const msg = validateGstSupplyTypeForState(formData.placeOfSupply, v, formData.gstSupplyType);
                        setGstTypeError(msg);
                      }}
                      className={PO_FIELD_INPUT}
                      placeholder="Full address including State"
                    />
                  </div>
                  <PoClientPincodeFields
                    formData={formData}
                    setFormData={setFormData}
                    billToInputId="rm-po-pincode-bill"
                    shipToInputId="rm-po-pincode-ship"
                    sameCheckboxId="rm-po-pincode-same"
                    pinSpanClass="min-w-0"
                    checkboxSpanClass="min-w-0 md:self-end md:pb-2"
                    shipAddressSpanClass="min-w-0 md:col-span-2"
                  />
                  <div className="min-w-0 md:col-span-2">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-ship-address">
                      Consignee / Ship-to address
                    </label>
                    <textarea
                      id="rm-po-ship-address"
                      value={formData.shippingAddress}
                      onChange={(e) => setFormData((p) => ({ ...p, shippingAddress: e.target.value }))}
                      rows={3}
                      className={`${PO_FIELD_INPUT} min-h-[5.5rem]`}
                      placeholder="Leave blank if same as billing address"
                    />
                    <p className={PO_FIELD_HINT}>
                      If different from billing, invoice will show separate BILL TO and SHIP TO blocks.
                    </p>
                  </div>
                  <div className="min-w-0">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-gstin">
                      GSTIN <span className="font-normal text-gray-500">(optional, 15-digit)</span>
                    </label>
                    <input
                      id="rm-po-gstin"
                      type="text"
                      value={formData.gstin}
                      onChange={(e) => {
                        setFormData((p) => ({ ...p, gstin: e.target.value.toUpperCase() }));
                        setGstinError('');
                      }}
                      onBlur={handleGstinBlur}
                      maxLength={15}
                      className={`${PO_FIELD_INPUT} ${gstinError ? 'border-amber-400' : 'border-gray-300'}`}
                      placeholder="Optional — e.g. 27AABCU9603R1ZM"
                    />
                    {gstinError ? <p className="text-amber-700 text-xs mt-1">{gstinError}</p> : null}
                  </div>
                  <div className="min-w-0">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-pan">PAN Number</label>
                    <input
                      id="rm-po-pan"
                      type="text"
                      value={formData.panNumber}
                      onChange={(e) => setFormData((p) => ({ ...p, panNumber: e.target.value.toUpperCase() }))}
                      maxLength={10}
                      className={PO_FIELD_INPUT}
                      placeholder="e.g. AABCU9603R"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-location">Location Name</label>
                    <input
                      id="rm-po-location"
                      type="text"
                      value={formData.locationName}
                      onChange={(e) => setFormData((p) => ({ ...p, locationName: e.target.value }))}
                      className={PO_FIELD_INPUT}
                    />
                  </div>
                  <div className="min-w-0">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-site">Site / Location ID</label>
                    <input
                      id="rm-po-site"
                      type="text"
                      value={formData.siteId}
                      onChange={(e) => setFormData((p) => ({ ...p, siteId: e.target.value }))}
                      className={PO_FIELD_INPUT}
                      placeholder="e.g. SITE-001"
                    />
                  </div>
                  <div className="min-w-0 md:col-span-2">
                    <label className={PO_FIELD_LABEL} htmlFor="rm-po-place-of-supply">Place of supply (invoice)</label>
                    <select
                      id="rm-po-place-of-supply"
                      value={formData.placeOfSupply}
                      onChange={(e) => {
                        const nextState = e.target.value;
                        setFormData((p) => {
                          const next = { ...p, placeOfSupply: nextState };
                          if (next.gstSupplyType !== 'sez_zero') {
                            next.gstSupplyType = nextState === 'Gujarat' ? 'intra' : 'inter';
                          }
                          return next;
                        });
                        const msg = validateGstSupplyTypeForState(nextState, formData.billingAddress, formData.gstSupplyType);
                        setGstTypeError(msg);
                        if (msg) toast.success(msg);
                      }}
                      className={`${PO_FIELD_INPUT} max-w-md`}
                    >
                      <option value="">Select state/UT…</option>
                      {INDIA_STATES_UT.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                    <p className={PO_FIELD_HINT}>
                      Tax type auto-sets to CGST+SGST for Gujarat; IGST for other states (SEZ 0% remains as selected).
                    </p>
                  </div>
                </div>
              </section>
              <section className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm">
                <div className="mb-4">
                  <h4 className="text-sm font-semibold text-gray-900">2. Contact (POC)</h4>
                  <p className="text-xs text-gray-500 mt-1">
                    When you pick a saved client under <strong>Legal Name</strong>, coordinator, contact number, and email are filled from that PO (edit if needed).
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="rm-po-poc-coordinator">
                      Current Coordinator
                    </label>
                    <input
                      id="rm-po-poc-coordinator"
                      type="text"
                      value={formData.currentCoordinator}
                      onChange={(e) => setFormData((p) => ({ ...p, currentCoordinator: e.target.value }))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Contact Number</label>
                    <input
                      type="text"
                      value={formData.contactNumber}
                      onChange={(e) => {
                        const next = normalizeContactNumber(e.target.value);
                        setFormData((p) => ({ ...p, contactNumber: next }));
                        setContactError('');
                      }}
                      maxLength={10}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2"
                    />
                    {contactError ? <p className="text-red-600 text-xs mt-1">{contactError}</p> : null}
                  </div>
                  <div><label className="block text-sm font-medium text-gray-700 mb-1">Email ID</label><input type="email" value={formData.contactEmail} onChange={(e) => setFormData((p) => ({ ...p, contactEmail: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" placeholder="e.g. poc@company.com" /></div>
                </div>
              </section>
              <section className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm">
                <h4 className="text-sm font-semibold text-gray-900 mb-4">3. PO / Financials</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {formData.poBasis === PO_BASIS_WITHOUT_PO ? (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">OC Number</label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={formData.ocNumber}
                            onChange={(e) => setFormData((p) => ({ ...p, ocNumber: e.target.value }))}
                            className="flex-1 border border-gray-300 rounded-lg px-3 py-2 font-mono text-sm"
                          />
                          {fixedVertical ? (
                            <span
                              className="shrink-0 inline-flex items-center border border-gray-200 rounded-lg px-3 py-2 bg-gray-50 text-sm text-gray-800 font-medium"
                              title="Vertical is fixed for this module"
                            >
                              {fixedVertical}
                            </span>
                          ) : (
                            <select
                              value={formData.vertical}
                              onChange={(e) => {
                                const nextVertical = e.target.value;
                                setFormData((p) => {
                                  const d = buildWithoutPoDummyIds({
                                    verticalLabel: nextVertical,
                                    ocSeries: p.ocSeries || nextSeries,
                                  });
                                  return { ...p, vertical: nextVertical, ocNumber: d.ocNumber, poWoNumber: d.poWoNumber };
                                });
                              }}
                              className="border border-gray-300 rounded-lg px-3 py-2"
                            >
                              {VERTICALS.map((v) => (
                                <option key={v} value={v}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Vendor Code</label>
                        <input
                          type="text"
                          value={formData.vendorCode}
                          onChange={(e) => setFormData((p) => ({ ...p, vendorCode: e.target.value }))}
                          className="w-full border border-gray-300 rounded-lg px-3 py-2"
                          placeholder="Optional"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="rm-po-oc-vertical">
                          OC Number
                        </label>
                        <div className="flex gap-2 items-stretch">
                          <input
                            id="rm-po-oc-full"
                            type="text"
                            value={formData.ocNumber}
                            onChange={(e) => setFormData((p) => ({ ...p, ocNumber: e.target.value }))}
                            className="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 font-mono text-sm"
                            placeholder={buildOcBase(
                              fixedVertical || formData.vertical || INITIAL_FORM_RM.vertical,
                              fyForOc
                            )}
                            aria-label="Full OC number"
                          />
                          {!fixedVertical ? (
                            <select
                              id="rm-po-oc-vertical"
                              value={VERTICALS.includes(formData.vertical) ? formData.vertical : formData.vertical || 'R&M'}
                              onChange={(e) => {
                                const nextVertical = e.target.value;
                                setFormData((p) => ({
                                  ...p,
                                  vertical: nextVertical,
                                  ocNumber: editId ? syncOcVerticalIfStandard(p.ocNumber, nextVertical) : p.ocNumber,
                                }));
                              }}
                              className="border border-gray-300 rounded-lg px-3 py-2 shrink-0 bg-white text-sm min-w-[9rem]"
                              aria-label="OC vertical"
                            >
                              {!VERTICALS.includes(formData.vertical) && formData.vertical ? (
                                <option value={formData.vertical}>{formData.vertical} (current)</option>
                              ) : null}
                              {VERTICALS.map((v) => (
                                <option key={v} value={v}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <div
                              className="border border-gray-200 rounded-lg px-3 py-2 shrink-0 bg-gray-50 text-sm font-medium min-w-[9rem] flex items-center"
                              title="Fixed for this screen"
                            >
                              {fixedVertical}
                            </div>
                          )}
                        </div>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="rm-po-vendor-serial">
                          Vendor Code
                        </label>
                        <input
                          id="rm-po-vendor-serial"
                          type="text"
                          autoComplete="off"
                          value={formData.vendorCodeDigits}
                          onChange={(e) =>
                            setFormData((p) => ({
                              ...p,
                              vendorCodeDigits: e.target.value,
                            }))
                          }
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white font-mono text-sm"
                          placeholder="Optional reference"
                          aria-label="Vendor code serial"
                        />
                        <p className="text-xs text-gray-500 mt-1">
                          {editId
                            ? `FY segment stays as saved (${fyForOc}). Vendor digits are optional.`
                            : 'Enter the full OC above. Vendor digits here are optional (for reference or non-standard OC).'}
                        </p>
                        <p className="text-xs text-gray-500 mt-1">
                          Multiple POs may share the same OC number; PO/WO number must stay unique.
                        </p>
                      </div>
                    </>
                  )}
                  {editId ? (
                    <>
                      <div className="min-w-0">
                        <label className="block text-sm font-medium text-gray-500 mb-1">
                          PO Number (current){' '}
                          <span className="text-gray-400 font-normal">({formData.startDate || '—'} to {formData.endDate || '—'})</span>
                        </label>
                        <input
                          type="text"
                          readOnly
                          tabIndex={-1}
                          value={formData.poWoNumber}
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 bg-gray-100 text-gray-600 cursor-not-allowed"
                        />
                        <p className="text-[11px] text-gray-400 mt-1">Current PO on file. Enter a renewal number below.</p>
                      </div>
                      <div className="min-w-0">
                        <label className="block text-sm font-medium text-gray-500 mb-1">
                          Total contract value (current) (₹){' '}
                          <span className="text-gray-400 font-normal">({formData.startDate || '—'} to {formData.endDate || '—'})</span>
                        </label>
                        <input
                          type="number"
                          readOnly
                          tabIndex={-1}
                          value={formData.totalContractValue}
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 bg-gray-100 text-gray-600 cursor-not-allowed"
                          min="0"
                        />
                        <p className="text-[11px] text-gray-400 mt-1">Current value on file.</p>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="min-w-0">
                        <label className={PO_FIELD_LABEL} htmlFor="rm-po-number">
                          PO / WO number
                        </label>
                        <input
                          id="rm-po-number"
                          type="text"
                          value={formData.poWoNumber}
                          onChange={(e) => setFormData((p) => ({ ...p, poWoNumber: e.target.value }))}
                          className={PO_FIELD_INPUT}
                          placeholder="Enter PO/WO number"
                        />
                      </div>
                      <div className="min-w-0">
                        <label className={PO_FIELD_LABEL} htmlFor="rm-po-contract-value">
                          Total contract value (₹)
                        </label>
                        <input
                          id="rm-po-contract-value"
                          type="number"
                          value={formData.totalContractValue}
                          onChange={(e) => setFormData((p) => ({ ...p, totalContractValue: e.target.value }))}
                          className={PO_FIELD_INPUT}
                          min="0"
                          placeholder="Enter total contract value"
                        />
                      </div>
                    </>
                  )}
                </div>

                {editId ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      New PO Number{' '}
                      <span className="text-gray-500 font-normal">({formData.startDate || '—'} to {formData.endDate || '—'})</span>
                    </label>
                    {!fixedVertical ? (
                      <p className="text-xs text-gray-500 mb-1.5">New PO/WO number (renewal)</p>
                    ) : null}
                    <div className="grid grid-cols-1 gap-2">
                      <input
                        type="text"
                        value={formData.newCyclePoWoNumber}
                        onChange={(e) => setFormData((p) => ({ ...p, newCyclePoWoNumber: e.target.value }))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white"
                        placeholder="Enter PO/WO number"
                      />
                    </div>
                    {fixedVertical ? (
                      <p className="text-[11px] text-gray-500 mt-1">New PO/WO number (renewal)</p>
                    ) : null}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      New Total contract value (₹){' '}
                      <span className="text-gray-500 font-normal">({formData.startDate || '—'} to {formData.endDate || '—'})</span>
                    </label>
                    <input
                      type="number"
                      value={formData.newCycleTotalContractValue}
                      onChange={(e) => setFormData((p) => ({ ...p, newCycleTotalContractValue: e.target.value }))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white"
                      min="0"
                      placeholder="Enter total contract value"
                    />
                    <p className="text-[11px] text-gray-500 mt-1">
                      After Commercial approves renewal, buffer-period tax invoices (and any legacy supplementary PO rows) are aligned to this new PO/WO number and contract dates.
                    </p>
                    {!isAfterContractEnd(formData.endDate) ? (
                      <p className="text-[11px] text-amber-700 mt-1">
                        A renewal can be saved only after the contract end date.
                      </p>
                    ) : null}
                  </div>
                </div>
                ) : null}

                {Array.isArray(formData.renewalCycles) && formData.renewalCycles.length > 0 ? (
                  <div className="mt-3">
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
                <div className="mt-3">
                  <div className="flex justify-between items-center mb-2">
                    <label className="text-sm font-medium text-gray-700">Rate per Category</label>
                    <button type="button" onClick={addRateRow} className="text-sm text-blue-600 hover:underline">+ Add row</button>
                  </div>
                  <table className="min-w-full border border-gray-200 rounded-lg overflow-hidden">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Description</th>
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">SAC/HSN</th>
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Qty</th>
                        {formData.billingType === 'Lump Sum' ? (
                          <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Penalty (₹)</th>
                        ) : null}
                        <th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Rate (₹)</th>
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
                              value={r.hsnSac || ''}
                              onChange={(e) => updateRateRow(idx, 'hsnSac', e.target.value)}
                              className="border border-gray-300 rounded px-2 py-1 w-full"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              value={r.qty}
                              onChange={(e) => updateRateRow(idx, 'qty', e.target.value)}
                              className="border border-gray-300 rounded px-2 py-1 w-full"
                              min="0"
                            />
                          </td>
                          {formData.billingType === 'Lump Sum' ? (
                            <td className="px-3 py-2">
                              <input
                                type="number"
                                value={r.penalty ?? ''}
                                onChange={(e) => updateRateRow(idx, 'penalty', e.target.value)}
                                className="border border-gray-300 rounded px-2 py-1 w-full"
                                min="0"
                                step="0.01"
                              />
                            </td>
                          ) : null}
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              value={r.rate}
                              onChange={(e) => updateRateRow(idx, 'rate', e.target.value)}
                              className="border border-gray-300 rounded px-2 py-1 w-full"
                              min="0"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <button type="button" onClick={() => removeRateRow(idx)} className="text-red-600 hover:bg-red-50 rounded p-1">×</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
              <section className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm">
                <h4 className="text-sm font-semibold text-gray-900 mb-4">4. Tax & Service</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-1">GST on supply</label>
                    <select
                      value={formData.gstSupplyType}
                      onChange={(e) => {
                        const nextType = e.target.value;
                        setFormData((p) => ({ ...p, gstSupplyType: nextType }));
                        const msg = validateGstSupplyTypeForState(formData.placeOfSupply, formData.billingAddress, nextType);
                        setGstTypeError(msg);
                        if (msg) toast.success(msg);
                      }}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2"
                    >
                      {GST_SUPPLY_TYPES.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                    {gstTypeError && <p className="text-red-600 text-xs mt-1">{gstTypeError}</p>}
                  </div>
                  <div className="md:col-span-2"><label className="block text-sm font-medium text-gray-700 mb-1">Service Description</label><textarea value={formData.serviceDescription} onChange={(e) => setFormData((p) => ({ ...p, serviceDescription: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" rows={2} /></div>
                </div>
              </section>
              <section className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm">
                <h4 className="text-sm font-semibold text-gray-900 mb-2">4b. Tax invoice print (from this PO only)</h4>
                <p className="text-xs text-gray-500 mb-3">Terms and ship-to are edited here. Seller CIN, PAN, and MSME details are taken from the standard invoice template (not per PO).</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2"><label className="block text-sm font-medium text-gray-700 mb-1">Terms &amp; conditions (printed on invoice)</label><textarea value={formData.invoiceTermsText} onChange={(e) => setFormData((p) => ({ ...p, invoiceTermsText: e.target.value }))} rows={5} className="w-full border border-gray-300 rounded-lg px-3 py-2 font-mono text-sm" placeholder="One line per numbered point, or leave blank to use the default template for the PO vertical (MANP / R&amp;M / …)." /></div>
                </div>
              </section>
              <section className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-sm">
                <h4 className="text-sm font-semibold text-gray-900 mb-4">5. Timelines & Rules</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div><label className="block text-sm font-medium text-gray-700 mb-1">Start Date</label><FormDateInput value={formData.startDate} onChange={(e) => handleDateInputChange('startDate', e.target.value)} className="w-full border border-gray-300 rounded-lg px-3 py-2" /></div>
                  <div><label className="block text-sm font-medium text-gray-700 mb-1">End Date</label><FormDateInput value={formData.endDate} onChange={(e) => handleDateInputChange('endDate', e.target.value)} className="w-full border border-gray-300 rounded-lg px-3 py-2" /></div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">PO Type</label>
                    <select
                      value={formData.billingType}
                      onChange={(e) => {
                        const poType = e.target.value;
                        setFormData((p) => ({
                          ...p,
                          billingType: poType,
                          monthlyDutyQtyMode:
                            poType === 'Monthly' ? (p.monthlyDutyQtyMode || 'po_geometry') : '',
                          lumpSumBillingMode:
                            poType === 'Lump Sum' ? (p.lumpSumBillingMode || 'normal') : '',
                        }));
                      }}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2"
                    >
                      {BILLING_TYPES.map((t) => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </div>
                  {formData.billingType === 'Service' ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Billing frequency
                      </label>
                      {fixedVertical === 'M&M' ? (
                        <>
                          <select
                            value={formData.billingFrequency}
                            onChange={(e) => {
                              const freq = e.target.value;
                              const cycle = billingCycleForMmFrequency(freq);
                              setFormData((p) => ({
                                ...p,
                                billingFrequency: freq,
                                billingCycle: cycle != null ? String(cycle) : '',
                                customBillingFrequency:
                                  freq === CUSTOM_BILLING_FREQUENCY ? p.customBillingFrequency : '',
                              }));
                            }}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2"
                          >
                            {MM_BILLING_FREQUENCY_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>{opt.label}</option>
                            ))}
                          </select>
                          {formData.billingFrequency === CUSTOM_BILLING_FREQUENCY ? (
                            <input
                              type="text"
                              value={formData.customBillingFrequency}
                              onChange={(e) => setFormData((p) => ({ ...p, customBillingFrequency: e.target.value }))}
                              placeholder="Specify billing frequency"
                              className="mt-2 w-full border border-gray-300 rounded-lg px-3 py-2"
                            />
                          ) : null}
                        </>
                      ) : (
                        <>
                          <select
                            value={formData.billingFrequency === 'quarterly' ? 'quarterly' : 'monthly'}
                            onChange={(e) => {
                              const freq = e.target.value === 'quarterly' ? 'quarterly' : 'monthly';
                              setFormData((p) => ({
                                ...p,
                                billingFrequency: freq,
                                billingCycle: freq === 'quarterly' ? '90' : '30',
                              }));
                            }}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2"
                          >
                            <option value="monthly">Monthly</option>
                            <option value="quarterly">Quarterly (Indian FY)</option>
                          </select>
                          <p className="mt-1 text-[11px] text-gray-500">
                            Used by Billing Tracker for cycle due dates. Use quarterly when the contract bills by quarter.
                          </p>
                        </>
                      )}
                    </div>
                  ) : null}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">PO Received Date</label>
                    <FormDateInput value={formData.poReceivedDate} onChange={(e) => handleDateInputChange('poReceivedDate', e.target.value)}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Payment Terms</label>
                    <select
                      value={formData.paymentTerms}
                      onChange={(e) => {
                        const selectedTerm = e.target.value;
                        setFormData((p) => ({
                          ...p,
                          paymentTerms: selectedTerm,
                          customPaymentTermsPercent:
                            selectedTerm === CUSTOM_PAYMENT_TERM ? p.customPaymentTermsPercent : '',
                        }));
                      }}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2"
                    >
                      {PAYMENT_TERMS_OPTIONS.map((term) => (
                        <option key={term} value={term}>{term}</option>
                      ))}
                    </select>
                  </div>
                  {formData.paymentTerms === CUSTOM_PAYMENT_TERM ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Custom Advance %</label>
                      <input
                        type="text"
                        value={formData.customPaymentTermsPercent}
                        onChange={(e) => setFormData((p) => ({ ...p, customPaymentTermsPercent: e.target.value }))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2"
                        placeholder="Enter custom percentage"
                      />
                    </div>
                  ) : null}
                  <div className="md:col-span-2"><label className="block text-sm font-medium text-gray-700 mb-1">Remarks</label><input type="text" value={formData.remarks} onChange={(e) => setFormData((p) => ({ ...p, remarks: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" placeholder="Enter remarks" /></div>
                  <p className="md:col-span-2 text-xs font-semibold text-gray-700">
                    Select to enable PO updates and Renewal reminders
                  </p>
                  <div className="flex flex-wrap gap-6"><label className="flex items-center gap-2"><input type="checkbox" checked={formData.revisedPO} onChange={(e) => setFormData((p) => ({ ...p, revisedPO: e.target.checked }))} className="rounded border-gray-300" /><span className="text-sm text-gray-700">PO Updated</span></label><label className="flex items-center gap-2"><input type="checkbox" checked={formData.renewalPending} onChange={(e) => setFormData((p) => ({ ...p, renewalPending: e.target.checked }))} className="rounded border-gray-300" /><span className="text-sm text-gray-700">Renewal Due</span></label></div>
                </div>
              </section>
            </div>
            <div className="px-6 py-4 border-t border-gray-200 flex justify-end gap-2 bg-white sticky bottom-0">
              {saveError && <p className="text-sm text-red-600 mr-auto self-center">{saveError}</p>}
              <button type="button" onClick={() => { pendingCreateIdRef.current = null; setShowForm(false); }} className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
              <button
                type="button"
                onClick={savePO}
                disabled={savingPo}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {savingPo ? 'Saving…' : editId ? 'Update PO/WO' : 'Save PO/WO'}
              </button>
            </div>
          </div>
        </div>
      )}
      {viewHistoryPoId && poForHistory && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-2xl w-full p-6 max-h-[85vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">History – {poForHistory.ocNumber}</h3>
            <p className="text-sm font-medium text-gray-700 mb-2">PO update log</p>
            <ul className="text-sm text-gray-600 list-disc pl-5 mb-4 space-y-1">
              {(poForHistory.updateHistory || []).filter((h) => !isCommercialModuleMarker(h)).length === 0 && (
                <li className="list-none text-gray-400">No PO updates recorded yet.</li>
              )}
              {(poForHistory.updateHistory || []).filter((h) => !isCommercialModuleMarker(h)).map((h, i) => (
                <li key={i}><span className="font-mono text-xs">{h.at ? formatDateTimeDdMmYyyy(h.at) : '–'}</span> — {h.summary || '—'}</li>
              ))}
            </ul>
            <p className="text-sm font-medium text-gray-700 mb-2">Contact history</p>
            <div className="overflow-x-auto"><table className="min-w-full border border-gray-200"><thead className="bg-gray-50"><tr><th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Name</th><th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Contact Number</th><th className="px-3 py-2 text-left text-xs font-medium text-gray-500">Email ID</th><th className="px-3 py-2 text-left text-xs font-medium text-gray-500">From</th><th className="px-3 py-2 text-left text-xs font-medium text-gray-500">To</th></tr></thead><tbody className="divide-y divide-gray-200">{(poForHistory.contactHistoryLog || []).map((h, i) => (<tr key={i}><td className="px-3 py-2 text-sm">{h.name}</td><td className="px-3 py-2 text-sm">{h.number}</td><td className="px-3 py-2 text-sm">{h.email || '–'}</td><td className="px-3 py-2 text-sm">{h.from || '–'}</td><td className="px-3 py-2 text-sm">{h.to || 'Current'}</td></tr>))}</tbody></table></div>
            <div className="mt-4 flex justify-end"><button type="button" onClick={() => setViewHistoryPoId(null)} className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50">Close</button></div>
          </div>
        </div>
      )}
    </div>
  );
};

export default POEntry;
