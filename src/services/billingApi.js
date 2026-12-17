/**
 * Billing module – Supabase connection to billing schema.
 * Tables: billing.po_wo, billing.po_rate_category, billing.po_contact_log,
 * billing.invoice, billing.invoice_line_item, billing.invoice_attachment,
 * billing.credit_debit_note, billing.payment_advice.
 * RLS ensures only admin/billing (or no profile) can access.
 * In Supabase Dashboard → Settings → API → Exposed schemas, add: billing
 */

import { supabase } from '../lib/supabase';
import { isStagingSupabaseProject } from '../lib/stagingProject';
import { uploadCommercialPoFileToR2 } from '../lib/commercialPoR2';
import { requireFreshSessionForWrite } from '../lib/authSessionUtils';
import {
  COMMERCIAL_MODULE_PROJECTS,
  getCommercialModuleTypeFromUpdateHistory,
  getCommercialPoModuleType,
  withCommercialModuleMarker,
} from '../constants/commercialModuleType';
import { normalizeGstSupplyType } from '../utils/invoiceRound';
import { isGeneratedWithoutPoWoNumber } from '../constants/poBasis';
import { deriveApprovalActorsFromHistory } from '../utils/commercialPoApproval';
import { resolvePoHsnSac } from '../utils/billingPoInvoiceFields';
import {
  PO_ENTRY_FIELD_ACL_META,
  applyPoEntryFieldAclToDbPayload,
  stripPoEntryFieldAclMeta,
} from '../utils/poEntryFieldPermissions';
import { newUuid } from '../utils/newUuid';
import { isMaintenanceObjectMissing, maintenanceTable } from './maintenanceApi';
import { poReimbursementHasOther, serializePoReimbursementTypes } from '../utils/poReimbursement';

const BILLING_SCHEMA = 'billing';
const MODULE_CONTEXT = {
  MANPOWER_TRAINING: 'manpower_training',
  RM_MM_AMC_IEV: 'rm_mm_amc_iev',
};
const MANPOWER_PO_TYPES = new Set(['Per Day', 'Monthly', 'Lump Sum', 'Custom', 'Custom Calculator']);
const RM_PO_TYPES = new Set(['Supply', 'Service']);
/** Default OC vertical segment for Manpower/Training PO rows in billing.po_wo (replaces legacy BILL). */
const DEFAULT_PO_VERTICAL_DB = 'MANP';

/** Persist: never send legacy BILL; map Manpower label to MANP; empty → MANP. */
function normalizePoVerticalForPersist(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return DEFAULT_PO_VERTICAL_DB;
  const u = s.toUpperCase();
  if (u === 'BILL') return DEFAULT_PO_VERTICAL_DB;
  if (s.toLowerCase() === 'manpower') return DEFAULT_PO_VERTICAL_DB;
  if (s.toLowerCase() === 'training') return 'Training';
  if (s.toLowerCase() === 'fire tender with crew' || s.toLowerCase() === 'firetenderwithcrew') return 'Fire Tender with Crew';
  if (s.toLowerCase() === 'fire tender' || u === 'FT') return 'Fire Tender';
  return s;
}

/** Read: normalize legacy BILL and expose canonical MANP for OC segment / filters. */
function normalizePoVerticalFromDb(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return DEFAULT_PO_VERTICAL_DB;
  if (s.toUpperCase() === 'BILL') return DEFAULT_PO_VERTICAL_DB;
  if (s.toLowerCase() === 'fire tender with crew' || s.toLowerCase() === 'firetenderwithcrew') return 'Fire Tender with Crew';
  if (s.toLowerCase() === 'fire tender' || s.toUpperCase() === 'FT') return 'Fire Tender';
  if (s.toLowerCase() === 'training' || s.toUpperCase() === 'TRNG') return 'Training';
  return s;
}

function table(name) {
  return supabase.schema(BILLING_SCHEMA).from(name);
}

/**
 * Where PO/WO header rows are read and written.
 *   'billing'     — billing.po_wo (default; every module except Maintenance).
 *   'maintenance' — maintenance.po_wo, a live view of the M&M rows of billing.po_wo
 *                   (migration 20261207130000). Same rows, no copy; rate categories, contacts,
 *                   invoices and everything else stay on billing.*.
 */
export const PO_SOURCE_BILLING = 'billing';
export const PO_SOURCE_MAINTENANCE = 'maintenance';

/** Set once the Maintenance view is found missing, so later calls go straight to billing. */
let maintenancePoWoUnavailable = false;

/**
 * Run a PO/WO header query against the chosen source. If the Maintenance view is not deployed
 * (schema not exposed / migration not applied — nothing was read or written) it falls back to
 * billing.po_wo, which holds the same rows.
 */
async function runPoWoQuery(poSource, build) {
  if (poSource === PO_SOURCE_MAINTENANCE && !maintenancePoWoUnavailable) {
    const res = await build(maintenanceTable('po_wo'));
    if (!res?.error || !isMaintenanceObjectMissing(res.error)) return res;
    maintenancePoWoUnavailable = true;
    console.warn('maintenance.po_wo is not available yet — using billing.po_wo.', res.error);
  }
  return build(table('po_wo'));
}

function toModuleContext(moduleType) {
  if (
    moduleType === 'rm'
    || moduleType === 'rm-mm-amc-iev'
    || moduleType === COMMERCIAL_MODULE_PROJECTS
  ) {
    return MODULE_CONTEXT.RM_MM_AMC_IEV;
  }
  return MODULE_CONTEXT.MANPOWER_TRAINING;
}

/** Map legacy / alternate labels to canonical manpower PO types before persisting. */
function canonicalManpowerPoTypeForPersist(raw) {
  const value = String(raw || '').trim();
  if (MANPOWER_PO_TYPES.has(value)) return value;
  const lower = value.toLowerCase();
  if (lower === 'daily' || lower === 'per day' || lower === 'day' || lower === 'day rate') {
    return 'Per Day';
  }
  if (lower === 'monthly') return 'Monthly';
  if (lower === 'lump sum') return 'Lump Sum';
  if (lower === 'custom calculator') return 'Custom Calculator';
  if (lower === 'custom') return 'Custom';
  return null;
}

function normalizePoTypeForModule(rawPoType, moduleContext) {
  const value = String(rawPoType || '').trim();
  if (moduleContext === MODULE_CONTEXT.RM_MM_AMC_IEV) {
    if (RM_PO_TYPES.has(value)) return value;
    return 'Service';
  }
  const mp = canonicalManpowerPoTypeForPersist(value);
  if (mp) return mp;
  return 'Monthly';
}

/** Rebuild payment_terms-style label from structured RM columns when present (vertical-agnostic read path). */
function inferRmPaymentTermsLabelFromRow(raw) {
  if (!raw || (raw.payment_term_mode == null && raw.advance_percent == null && raw.payment_term_days == null)) {
    return null;
  }
  const mode = raw.payment_term_mode;
  const days = raw.payment_term_days;
  const adv = raw.advance_percent;
  if (mode === 'immediate') return 'Immediate';
  if (mode === 'days' && days != null) return `${days} Days`;
  if (mode === 'advance' && adv === 50) return 'Advance (50% with PO)';
  if (mode === 'advance' && adv === 100) return 'Advance (100% with PO)';
  if (mode === 'advance') return 'Advance (Custom % with PO)';
  return null;
}

/** Every camelCase key we expose to PO Entry / Billing so all verticals share one client shape; missing DB columns read as null. */
const UNIFIED_PO_CLIENT_DEFAULTS = {
  poReceivedDate: null,
  paymentTermMode: null,
  paymentTermDays: null,
  advancePercent: null,
  contactEmail: null,
  panNumber: null,
  monthlyDutyQtyMode: null,
  lumpSumBillingMode: null,
  totalContractMonth: null,
  monthlyContractValue: null,
  monthlyValue: null,
  dutyPattern: null,
  customDutyPattern: null,
  withFireTender: false,
  relieverScope: null,
  accommodationScope: null,
  transportationScope: null,
  manpowerDetails: [],
  poCopyFiles: [],
  scopeOfWorkFiles: [],
  penaltyClauseFiles: [],
  customPaymentTermsPercent: null,
  poType: null,
  billingWithoutPo: false,
  actualMobilizationDate: null,
  poEffectiveDate: null,
  priceEscalationEnabled: false,
  rateEscalationCount: null,
};

function normalizePoDocumentFiles(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((f, i) => ({
      key: f?.key || f?.path || `doc-${i}-${f?.name || ''}`,
      name: String(f?.name || ''),
      size: Number(f?.size) || 0,
      type: String(f?.type || ''),
      path: f?.path ? String(f.path) : null,
      storage: f?.storage ? String(f.storage) : null,
    }))
    .filter((f) => f.name || f.path);
}

/**
 * Document entries that may be written with the PO row itself: everything except files
 * still waiting for upload (a File blob and no stored path). Those are added only after
 * their R2 upload succeeds, so a failed upload never leaves a path-less attachment.
 */
function storedPoDocumentFiles(raw) {
  if (!Array.isArray(raw)) return [];
  return normalizePoDocumentFiles(raw.filter((f) => !(f?.file && !f?.path)));
}

/**
 * A later save can arrive with the file name but without the path assigned after upload.
 * Keep the stored path for that same file. Files the user removed stay removed.
 * A newly chosen File blob is left unchanged so it can be uploaded.
 */
export function retainStoredPoDocumentPaths(incoming, existing) {
  const previous = normalizePoDocumentFiles(existing);
  if (!Array.isArray(incoming)) return previous;
  return incoming.map((file) => {
    if (file?.path || file?.file instanceof File) return file;
    const name = String(file?.name || '').trim();
    if (!name) return file;
    const size = Number(file?.size) || 0;
    const match = previous.find((prev) => {
      if (!prev.path || prev.name !== name) return false;
      if (size && prev.size && size !== prev.size) return false;
      return true;
    });
    if (!match) return file;
    return {
      ...file,
      path: match.path,
      storage: file?.storage || match.storage || 'r2',
    };
  });
}

function withRetainedPoDocumentPaths(po, existingRow) {
  if (!existingRow) return po;
  return {
    ...po,
    poCopyFiles: retainStoredPoDocumentPaths(po?.poCopyFiles, existingRow.po_copy_files),
    scopeOfWorkFiles: retainStoredPoDocumentPaths(po?.scopeOfWorkFiles, existingRow.scope_of_work_files),
    penaltyClauseFiles: retainStoredPoDocumentPaths(po?.penaltyClauseFiles, existingRow.penalty_clause_files),
  };
}

/** The PO/WO row was saved, but rate lines, contacts, or documents were not. Retrying the save is safe. */
export class PoSaveIncompleteError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PoSaveIncompleteError';
    this.code = 'PO_SAVE_INCOMPLETE';
    this.poSaved = true;
    Object.assign(this, details);
  }
}

function throwPoSaveIncomplete(error, context) {
  const detail = error instanceof Error && !error?.code ? error.message : billingErrorMsg(error, context);
  throw new PoSaveIncompleteError(
    `${detail} The PO/WO header was saved. Save again to finish the remaining lines and documents.`
  );
}

function normalizeManpowerDetails(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((row) => ({
    designation: String(row?.designation || ''),
    noOfManpower:
      row?.noOfManpower != null && String(row.noOfManpower).trim() !== ''
        ? String(row.noOfManpower)
        : row?.no_of_manpower != null && String(row.no_of_manpower).trim() !== ''
          ? String(row.no_of_manpower)
          : '',
    dutyPattern: String(row?.dutyPattern || row?.duty_pattern || ''),
    customDutyPattern: String(row?.customDutyPattern || row?.custom_duty_pattern || ''),
    itemType: String(row?.itemType || row?.item_type || '').trim() || undefined,
  }));
}

function mapPoWoRowToClient(po, ratesByPo, contactsByPo) {
  const raw = po;
  const c = toCamelCase(po);
  const inferredTerms = inferRmPaymentTermsLabelFromRow(raw);
  const billingTypeMerged =
    raw.billing_type != null && String(raw.billing_type).trim() !== ''
      ? String(raw.billing_type).trim()
      : raw.po_type != null && String(raw.po_type).trim() !== ''
        ? String(raw.po_type).trim()
        : '';
  const billingTypeCanonical = billingTypeMerged
    ? canonicalManpowerPoTypeForPersist(billingTypeMerged) || billingTypeMerged
    : null;
  const approvalActors = deriveApprovalActorsFromHistory(
    Array.isArray(raw.update_history) ? raw.update_history : []
  );
  const clientRow = {
    ...UNIFIED_PO_CLIENT_DEFAULTS,
    ...c,
    approvedByName: c.approvedByName ?? approvalActors.approvedByName ?? null,
    rejectedByName: c.rejectedByName ?? approvalActors.rejectedByName ?? null,
    billingType: billingTypeCanonical ?? c.billingType ?? null,
    billingFrequency:
      raw.billing_frequency === 'monthly' || raw.billing_frequency === 'quarterly'
        ? raw.billing_frequency
        : normalizePoVerticalFromDb(raw.vertical) === 'M&M' && raw.billing_frequency
          ? String(raw.billing_frequency).trim().toLowerCase()
          : Number(raw.billing_cycle) >= 75
            ? 'quarterly'
            : Number(raw.billing_cycle) > 0
              ? 'monthly'
              : c.billingFrequency ?? null,
    remarks: raw.remarks ?? null,
    paymentTerms:
      inferredTerms ??
      raw.payment_terms ??
      (raw.billing_cycle != null ? `${Number(raw.billing_cycle) || 30} Days` : null),
    poDate: raw.po_date ?? null,
    pincode: raw.pincode ?? null,
    shipToPincode: raw.ship_to_pincode ?? null,
    materialCodeRequired: !!raw.material_code_required,
    customPaymentTermsPercent: raw.custom_advance_percent ?? null,
    poReceivedDate: raw.po_received_date ?? null,
    paymentTermMode: raw.payment_term_mode ?? null,
    paymentTermDays: raw.payment_term_days != null ? Number(raw.payment_term_days) : null,
    advancePercent: raw.advance_percent != null ? Number(raw.advance_percent) : null,
    monthlyDutyQtyMode: raw.monthly_duty_qty_mode ?? null,
    lumpSumBillingMode: raw.lump_sum_billing_mode ?? null,
    totalContractMonth: raw.total_contract_month != null ? Number(raw.total_contract_month) : null,
    monthlyContractValue: raw.monthly_contract_value != null ? Number(raw.monthly_contract_value) : null,
    monthlyValue: raw.monthly_value != null ? Number(raw.monthly_value) : null,
    dutyPattern: raw.duty_pattern ?? null,
    customDutyPattern: raw.custom_duty_pattern ?? null,
    withFireTender: !!raw.with_fire_tender,
    relieverScope: raw.reliever_scope ?? null,
    accommodationScope: raw.accommodation_scope ?? null,
    transportationScope: raw.transportation_scope ?? null,
    manpowerDetails: normalizeManpowerDetails(raw.manpower_details),
    poCopyFiles: normalizePoDocumentFiles(raw.po_copy_files),
    scopeOfWorkFiles: normalizePoDocumentFiles(raw.scope_of_work_files),
    penaltyClauseFiles: normalizePoDocumentFiles(raw.penalty_clause_files),
    actualMobilizationDate: raw.actual_mobilization_date ?? null,
    panNumber: raw.pan_number ?? null,
    poEffectiveDate: raw.po_effective_date ?? null,
    reimbursementType: raw.reimbursement_type ?? null,
    reimbursementOther: raw.reimbursement_other ?? null,
    priceEscalationEnabled: raw.price_escalation_enabled === true,
    rateEscalationCount:
      raw.rate_escalation_count != null && Number.isFinite(Number(raw.rate_escalation_count))
        ? Math.min(4, Math.max(1, Math.round(Number(raw.rate_escalation_count))))
        : null,
    contactEmail: raw.contact_email ?? null,
    poType: raw.po_type ?? raw.billing_type ?? null,
    serviceDescription:
      raw.service_description != null && String(raw.service_description).trim() !== ''
        ? String(raw.service_description).trim()
        : c.serviceDescription != null && String(c.serviceDescription).trim() !== ''
          ? String(c.serviceDescription).trim()
          : null,
    ratePerCategory: ratesByPo[po.id] || [],
    contactHistoryLog: contactsByPo[po.id] || [],
    updateHistory: Array.isArray(raw.update_history) ? raw.update_history : [],
    isSupplementary: !!raw.is_supplementary,
    supplementaryParentPoId: raw.supplementary_parent_po_id,
    supplementaryRequestStatus: raw.supplementary_request_status,
    supplementaryReason: raw.supplementary_reason,
    supplementaryRequestedAt: raw.supplementary_requested_at,
    supplementaryApprovedAt: raw.supplementary_approved_at,
    renewedPoWoNumber: raw.renewed_po_wo_number,
    renewedTotalContractValue:
      raw.renewed_total_contract_value != null ? Number(raw.renewed_total_contract_value) : null,
    renewedStartDate: raw.renewed_start_date,
    renewedEndDate: raw.renewed_end_date,
    renewalCycles: Array.isArray(raw.renewal_cycles) ? raw.renewal_cycles : [],
    vertical: normalizePoVerticalFromDb(raw.vertical),
    id: raw.id,
    moduleType: getCommercialModuleTypeFromUpdateHistory(
      Array.isArray(raw.update_history) ? raw.update_history : []
    ),
    billingWithoutPo:
      raw.billing_without_po === true ||
      isGeneratedWithoutPoWoNumber(raw.po_wo_number),
  };
  const poHsn = resolvePoHsnSac(clientRow);
  if (poHsn) {
    clientRow.hsnSac = poHsn;
    clientRow.hsn_sac = poHsn;
    if (!clientRow.hsnCode && !clientRow.hsn_code) clientRow.hsnCode = poHsn;
    if (!clientRow.sacCode && !clientRow.sac_code) clientRow.sacCode = poHsn;
  }
  return clientRow;
}

function deriveRmPaymentTermFields(po = {}) {
  const term = String(po.paymentTerms || '').trim();
  if (!term) {
    return { payment_term_mode: null, payment_term_days: null, advance_percent: null };
  }
  if (term === 'Immediate') {
    return { payment_term_mode: 'immediate', payment_term_days: null, advance_percent: null };
  }
  const daysMatch = term.match(/^(\d+)\s*Days$/i);
  if (daysMatch) {
    return {
      payment_term_mode: 'days',
      payment_term_days: Number(daysMatch[1]) || null,
      advance_percent: null,
    };
  }
  if (term === 'Advance (50% with PO)') {
    return { payment_term_mode: 'advance', payment_term_days: null, advance_percent: 50 };
  }
  if (term === 'Advance (100% with PO)') {
    return { payment_term_mode: 'advance', payment_term_days: null, advance_percent: 100 };
  }
  if (term === 'Advance (Custom % with PO)') {
    const parsed = Number(po.customPaymentTermsPercent);
    return {
      payment_term_mode: 'advance',
      payment_term_days: null,
      advance_percent: Number.isFinite(parsed) ? parsed : null,
    };
  }
  return { payment_term_mode: null, payment_term_days: null, advance_percent: null };
}

function toCamelCase(obj) {
  if (obj == null) return obj;
  if (Array.isArray(obj)) return obj.map(toCamelCase);
  if (typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const camel = k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    out[camel] = toCamelCase(v);
  }
  return out;
}

/** Lenient: Postgres/uuid types accept standard 8-4-4-4-12 hex (any version nibble). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidString(v) {
  return typeof v === 'string' && UUID_RE.test(v.trim());
}

/** PO/invoice FK columns are uuid; local numeric ids must not be sent to PostgREST. */
function uuidOrNullForFk(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  return isUuidString(s) ? s : null;
}

function normalizePgDateOnly(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return raw.trim();
  const d = raw instanceof Date ? raw : new Date(raw);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function requireInvoiceDate(raw) {
  return normalizePgDateOnly(raw) || new Date().toISOString().slice(0, 10);
}

function normalizeTimestamptzOrNull(raw) {
  if (raw == null || raw === '') return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toISOString();
}

function normalizeInvoiceKindDb(raw) {
  const v = String(raw ?? 'tax').trim().toLowerCase();
  if (v === 'proforma' || v === 'draft' || v === 'tax') return v;
  return 'tax';
}

function normalizeCnDnStatusDb(raw) {
  if (raw == null || raw === '') return null;
  const v = String(raw).trim().toLowerCase();
  if (v === 'pending' || v === 'approved' || v === 'rejected') return v;
  return null;
}

function firstNumber(source, keys, fallback = 0) {
  if (!source) return fallback;
  for (const key of keys) {
    const value = source[key];
    if (value === undefined || value === null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function normalizeCnDnNoteTypeDb(raw) {
  if (raw == null || raw === '') return null;
  const v = String(raw).trim().toLowerCase();
  if (v === 'credit' || v === 'debit') return v;
  return null;
}

/** DB NOT NULL + unique index on tax_invoice_number — never omit or null. */
function taxInvoiceNumberForPayload(inv, resolvedInvoiceId) {
  const s = String(inv.taxInvoiceNumber ?? inv.tax_invoice_number ?? '').trim();
  if (s) return s;
  if (resolvedInvoiceId && isUuidString(String(resolvedInvoiceId))) {
    const compact = String(resolvedInvoiceId).replace(/-/g, '');
    return `TIN-${compact.slice(0, 12)}`;
  }
  return `TIN-PENDING-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function siteIdForPayload(v) {
  if (v == null || v === '') return null;
  return String(v);
}

function stripUndefined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, val]) => val !== undefined));
}

/** billing.invoice buyer_* columns are text; numbers from UI must be coerced. */
function textColumnOrNull(v) {
  if (v == null || v === '') return null;
  return String(v);
}

/** Invoice rows may predate migration adding buyer_* / ship-to pin — PostgREST schema-cache errors. */
const OPTIONAL_INVOICE_BUYER_KEYS = [
  'buyer_pin',
  'buyer_pincode',
  'buyer_state_code',
  'client_ship_to_pincode',
];
// Optional cancellation columns (may not exist in older DBs).
const OPTIONAL_INVOICE_CANCEL_KEYS = ['is_cancelled', 'cancelled_at', 'cancel_reason'];
const OPTIONAL_INVOICE_GEOMETRY_KEYS = ['monthly_duty_qty_mode', 'lump_sum_billing_mode'];
const OPTIONAL_INVOICE_ENHANCEMENT_KEYS = [
  'po_date',
  'pre_gst_deduction',
  'pre_gst_addition',
  'pre_gst_supplementary_rows',
];
const OPTIONAL_INVOICE_DSC_KEYS = [
  'dsc_signed_version',
  'dsc_signed_at',
  'dsc_thumbprint',
  'dsc_region',
];
const OPTIONAL_LINE_ENHANCEMENT_KEYS = ['material_code', 'uom'];

function stripOptionalBuyerInvoiceColumns(payload) {
  const next = { ...payload };
  for (const k of OPTIONAL_INVOICE_BUYER_KEYS) delete next[k];
  return next;
}

function stripOptionalCancelInvoiceColumns(payload) {
  const next = { ...payload };
  for (const k of OPTIONAL_INVOICE_CANCEL_KEYS) delete next[k];
  return next;
}

function stripOptionalGeometryInvoiceColumns(payload) {
  const next = { ...payload };
  for (const k of OPTIONAL_INVOICE_GEOMETRY_KEYS) delete next[k];
  return next;
}

function stripOptionalEnhancementInvoiceColumns(payload) {
  const next = { ...payload };
  for (const k of OPTIONAL_INVOICE_ENHANCEMENT_KEYS) delete next[k];
  return next;
}

function stripOptionalDscInvoiceColumns(payload) {
  const next = { ...payload };
  for (const k of OPTIONAL_INVOICE_DSC_KEYS) delete next[k];
  return next;
}

function isEnhancementInvoiceColumnsMissingError(err) {
  const s = supabaseErrBlob(err);
  if (!s) return false;
  if (!/po_date|pre_gst_deduction|pre_gst_addition|pre_gst_supplementary_rows/i.test(s)) return false;
  return /could not find|schema cache|column of 'invoice'|PGRST204|undefined column/i.test(s);
}

function isDscInvoiceColumnsMissingError(err) {
  const s = supabaseErrBlob(err);
  if (!s) return false;
  if (!/dsc_signed_version|dsc_signed_at|dsc_thumbprint|dsc_region/i.test(s)) return false;
  return /could not find|schema cache|column of 'invoice'|PGRST204|undefined column/i.test(s);
}

function isLineEnhancementColumnsMissingError(err) {
  const s = supabaseErrBlob(err);
  if (!s) return false;
  if (!/material_code|\buom\b/i.test(s)) return false;
  return /could not find|schema cache|column of 'invoice_line_item'|PGRST204|undefined column/i.test(s);
}

function supabaseErrBlob(err) {
  if (!err) return '';
  return [err.message, err.details, err.hint, String(err.code ?? '')].filter(Boolean).join(' ');
}

function isBuyerInvoiceColumnsMissingError(err) {
  const s = supabaseErrBlob(err);
  if (!s) return false;
  if (!/buyer_pin|buyer_pincode|buyer_state_code|client_ship_to_pincode/i.test(s)) return false;
  return /could not find|schema cache|column of 'invoice'|PGRST204|undefined column/i.test(s);
}

function isCancelInvoiceColumnsMissingError(err) {
  const s = supabaseErrBlob(err);
  if (!s) return false;
  if (!/is_cancelled|cancelled_at|cancel_reason/i.test(s)) return false;
  return /could not find|schema cache|column of 'invoice'|PGRST204|undefined column/i.test(s);
}

function isGeometryInvoiceColumnsMissingError(err) {
  const s = supabaseErrBlob(err);
  if (!s) return false;
  if (!/monthly_duty_qty_mode|lump_sum_billing_mode/i.test(s)) return false;
  return /could not find|schema cache|column of 'invoice'|PGRST204|undefined column/i.test(s);
}

function isLineNumberOfMonthsMissingError(err) {
  const s = supabaseErrBlob(err);
  if (!s) return false;
  if (!/number_of_months/i.test(s)) return false;
  return /could not find|schema cache|column of 'invoice_line_item'|PGRST204|undefined column/i.test(s);
}

/** Check if billing DB is available (billing schema + RLS). */
export async function isBillingDbAvailable() {
  try {
    const { error } = await table('po_wo').select('id').limit(1);
    return !error;
  } catch {
    return false;
  }
}

// -----------------------------------------------------------------------------
// PO/WO + rate category + contact log
// -----------------------------------------------------------------------------

/**
 * Fetch POs with rate categories and contact log (paginated).
 * @param {{ moduleType?: string, limit?: number, offset?: number, includeChildren?: boolean } | string} [options]
 *   `includeChildren: false` skips po_rate_category / po_contact_log (enough for contract-book KPIs).
 */
export async function fetchCommercialPOs(options) {
  // Staging: skip billing REST until staging_billing_minimal.sql + API "billing" schema exposed.
  // Set VITE_STAGING_BILLING_ENABLED=true in .env.staging after that setup.
  if (isStagingSupabaseProject() && import.meta.env.VITE_STAGING_BILLING_ENABLED !== 'true') {
    return [];
  }

  const moduleType =
    typeof options === 'string'
      ? options
      : options && typeof options === 'object'
        ? options.moduleType
        : undefined;
  const limit = Math.min(Math.max(1, Number(options?.limit) || 200), 500);
  const offset = Math.max(0, Number(options?.offset) || 0);
  const from = offset;
  const to = from + limit - 1;
  const moduleContext =
    options && typeof options === 'object'
      ? options.moduleContext
      : undefined;
  void moduleContext;
  const poSource = options && typeof options === 'object' ? options.poSource : undefined;

  const ids = Array.isArray(options?.ids)
    ? [...new Set(options.ids.map((id) => String(id || '').trim()).filter(Boolean))]
    : [];
  const { data: rows, error } = await runPoWoQuery(poSource, (src) => {
    const query = src.select('*').order('created_at', { ascending: false });
    return ids.length ? query.in('id', ids) : query.range(from, to);
  });
  if (error) {
    const msg = String(error.message || '').toLowerCase();
    if (msg.includes('invalid schema') && msg.includes('billing')) return [];
    throw error;
  }

  const poIds = (rows || []).map((r) => r.id).filter(Boolean);
  if (poIds.length === 0) return [];

  // Executive / summary callers can skip child tables (avoids huge IN URLs + auth noise).
  const includeChildren =
    !(options && typeof options === 'object' && options.includeChildren === false);

  let ratesByPo = {};
  let contactsByPo = {};

  if (includeChildren) {
    const loaded = await fetchPoChildrenByPoIds(poIds);
    ratesByPo = loaded.ratesByPo;
    contactsByPo = loaded.contactsByPo;
  }

  const mapped = (rows || []).map((po) => mapPoWoRowToClient(po, ratesByPo, contactsByPo));

  if (moduleType) {
    return mapped.filter((po) => getCommercialPoModuleType(po) === moduleType);
  }
  return mapped;
}

/** PostgREST rejects / proxies often choke on giant `in.(uuid,…)` URLs — batch them. */
const PO_CHILD_IN_CHUNK = 40;

async function fetchPoChildrenByPoIds(poIds) {
  const ratesByPo = {};
  const contactsByPo = {};
  const ids = [...new Set((poIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return { ratesByPo, contactsByPo };

  for (let i = 0; i < ids.length; i += PO_CHILD_IN_CHUNK) {
    const chunk = ids.slice(i, i + PO_CHILD_IN_CHUNK);
    const [ratesRes, contactsRes] = await Promise.all([
      table('po_rate_category').select('*').in('po_id', chunk),
      table('po_contact_log').select('*').in('po_id', chunk),
    ]);

    if (ratesRes.error) {
      const msg = String(ratesRes.error.message || ratesRes.error || '');
      if (import.meta.env.DEV) {
        console.warn('[billing] po_rate_category load skipped:', msg);
      }
      if (/permission denied for schema billing/i.test(msg)) break;
    } else {
      const sortedRates = [...(ratesRes.data || [])].sort((a, b) => {
        const ao = Number(a.sort_order) || 0;
        const bo = Number(b.sort_order) || 0;
        return ao - bo;
      });
      const seenRateKeys = new Set();
      sortedRates.forEach((r) => {
        const hsnSac = String(r.hsn_sac || r.sac_hsn || '').trim();
        const materialCode = r.material_code != null ? String(r.material_code).trim() : '';
        const dedupeKey = `${r.po_id}::${(r.description || '').trim().toLowerCase()}::${hsnSac.toLowerCase()}::${materialCode.toLowerCase()}::${Number(r.qty) || 0}::${Number(r.rate) || 0}::${Number(r.category_penalty) || 0}::${Number(r.sort_order) || 0}`;
        if (seenRateKeys.has(dedupeKey)) return;
        seenRateKeys.add(dedupeKey);
        if (!ratesByPo[r.po_id]) ratesByPo[r.po_id] = [];
        ratesByPo[r.po_id].push({
          description: r.description,
          hsnSac,
          hsn_sac: hsnSac,
          sacHsn: hsnSac,
          materialCode: r.material_code != null ? String(r.material_code).trim() : '',
          material_code: r.material_code != null ? String(r.material_code).trim() : '',
          qty: firstNumber(r, ['qty', 'quantity', 'po_qty', 'poQuantity', 'po_quantity'], 0),
          rate: firstNumber(r, ['rate', 'po_rate', 'poReferenceRate', 'po_reference_rate'], 0),
          penalty: r.category_penalty != null ? Number(r.category_penalty) : 0,
          rateEscalation1: r.rate_escalation_1 != null ? Number(r.rate_escalation_1) : null,
          rateEscalation2: r.rate_escalation_2 != null ? Number(r.rate_escalation_2) : null,
          rateEscalation3: r.rate_escalation_3 != null ? Number(r.rate_escalation_3) : null,
          rateEscalation4: r.rate_escalation_4 != null ? Number(r.rate_escalation_4) : null,
        });
      });
    }

    if (contactsRes.error) {
      const msg = String(contactsRes.error.message || contactsRes.error || '');
      if (import.meta.env.DEV) {
        console.warn('[billing] po_contact_log load skipped:', msg);
      }
      if (/permission denied for schema billing/i.test(msg)) break;
    } else {
      (contactsRes.data || []).forEach((c) => {
        if (!contactsByPo[c.po_id]) contactsByPo[c.po_id] = [];
        contactsByPo[c.po_id].push({
          name: c.contact_name,
          number: c.contact_number,
          email: c.contact_email,
          from: c.from_date,
          to: c.to_date,
        });
      });
    }
  }

  return { ratesByPo, contactsByPo };
}

/** True when PostgREST rejected the request because `billing` is not in Exposed schemas. */
export function isBillingSchemaError(error) {
  const msg = String(error?.message || error || '');
  const code = String(error?.code || '');
  return (
    code === 'PGRST106' ||
    /PGRST106/i.test(msg) ||
    /schema must be one of/i.test(msg) ||
    (/invalid schema/i.test(msg) && /billing/i.test(msg)) ||
    (/not exposed/i.test(msg) && /billing|schema/i.test(msg))
  );
}

/** Build a clear error message for billing DB failures (schema, RLS, etc.). */
export function billingErrorMsg(error, context = 'Save') {
  const msg = error?.message || String(error);
  const code = error?.code;

  // Do NOT match bare "schema" — PostgREST column-cache errors say "schema cache"
  // and were incorrectly shown as "Billing schema not exposed".
  if (isBillingSchemaError(error)) {
    return `${context} failed: Billing schema not exposed. In Supabase Dashboard → Settings → API → Exposed schemas, add "billing".`;
  }
  // Expired / missing JWT: PostgREST PGRST301/PGRST303, or the request ran as anon.
  if (
    code === 'PGRST301' ||
    code === 'PGRST303' ||
    /JWT expired|invalid JWT|JWSError|no authorization/i.test(msg) ||
    error?.code === 'AUTH_SESSION_EXPIRED'
  ) {
    return `${context} failed: your sign-in session has expired. Sign in again, then save. (${code || 'auth'})`;
  }
  if (/permission denied for schema billing/i.test(msg)) {
    return `${context} failed: Billing schema not granted. Run migration 20260624120000_billing_schema_grants_ensure.sql and expose schema "billing" in Supabase API settings.`;
  }
  if (code === '42501' || /row-level security|RLS|policy/i.test(msg)) {
    return `${context} failed: permission denied by row-level security for this PO line. Ask an admin to confirm your Commercial PO Entry access (module Commercial MT / Contract Management) and that migration 20261214250000_commercial_po_writer_rls.sql is applied. (${code || 'RLS'}: ${msg})`;
  }
  if (code === '23502' || code === '23514' || code === '22P02' || code === '22007' || code === '23503') {
    const detail = [msg, error?.details].filter(Boolean).join(' — ');
    return `${context} failed: a field value was rejected by the database (${code}): ${detail}`;
  }
  if (
    code === 'PGRST204' ||
    /schema cache/i.test(msg) ||
    /could not find the .* column/i.test(msg) ||
    /column .* does not exist/i.test(msg)
  ) {
    return `${context} failed: ${msg}. Apply pending billing migrations (e.g. rate escalation columns), then in Supabase run NOTIFY pgrst, 'reload schema'; or restart the API.`;
  }
  return msg || `${context} failed.`;
}

/** Text / config columns that must not be cleared when a partial in-memory PO row is upserted. */
const PO_WO_PRESERVE_ON_PARTIAL_UPDATE = [
  'service_description',
  'remarks',
  'invoice_terms_text',
  'shipping_address',
  'billing_address',
  'location_name',
  'legal_name',
  'gstin',
  'pan_number',
  'oc_number',
  'po_wo_number',
  'po_date',
  'pincode',
  'ship_to_pincode',
  'place_of_supply',
  'hsn_code',
  'sac_code',
  'payment_terms',
  'monthly_duty_qty_mode',
  'lump_sum_billing_mode',
  'duty_pattern',
  'custom_duty_pattern',
  'reliever_scope',
  'accommodation_scope',
  'transportation_scope',
  'actual_mobilization_date',
];

function isBlankPersistedText(v) {
  return v == null || String(v).trim() === '';
}

async function loadExistingPoWoRow(poId, poSource) {
  const id = String(poId || '').trim();
  if (!isUuidString(id)) return null;
  const { data, error } = await runPoWoQuery(poSource, (src) => src.select('*').eq('id', id).maybeSingle());
  if (error) throw error;
  return data || null;
}

/** Keep existing DB values when the client payload would overwrite them with null/empty. */
function preservePoWoRowOnUpdate(payload, existingRow) {
  if (!existingRow || typeof existingRow !== 'object') return payload;
  const next = { ...payload };
  for (const key of PO_WO_PRESERVE_ON_PARTIAL_UPDATE) {
    if (isBlankPersistedText(next[key]) && !isBlankPersistedText(existingRow[key])) {
      next[key] = existingRow[key];
    }
  }
  return next;
}

/**
 * Single billing.po_wo row shape for all verticals: columns not used by the active module are explicitly null.
 */
function buildPoWoSavePayload(po, poIdInput, moduleContext, updateHistoryStamped) {
  const poType = normalizePoTypeForModule(po.billingType ?? po.poType, moduleContext);
  const rmTerms = deriveRmPaymentTermFields(po);
  const isMp = moduleContext === MODULE_CONTEXT.MANPOWER_TRAINING;
  const isRm = moduleContext === MODULE_CONTEXT.RM_MM_AMC_IEV;
  const totalContractValueVal = Number(po.totalContractValue) || 0;

  const billingCycleRaw = po.billingCycle ?? po.billing_cycle;
  const billingFrequencyRaw = String(po.billingFrequency ?? po.billing_frequency ?? '')
    .trim()
    .toLowerCase();
  const verticalPersisted = normalizePoVerticalForPersist(po.vertical);
  const isMmVertical = verticalPersisted === 'M&M';
  const mmKnownBillingFrequencies = new Set([
    'monthly',
    'quarterly',
    'one_time',
    'half_yearly',
    'annually',
  ]);
  const billingFrequencyVal =
    billingFrequencyRaw === 'monthly' || billingFrequencyRaw === 'quarterly'
      ? billingFrequencyRaw
      : isMmVertical && billingFrequencyRaw
        ? mmKnownBillingFrequencies.has(billingFrequencyRaw)
          ? billingFrequencyRaw
          : billingFrequencyRaw.slice(0, 100)
        : null;
  // Persist day count when frequency is set (AMC/RM previously forced null and broke quarterly detection).
  const billingCycleVal = (() => {
    if (billingFrequencyVal === 'quarterly') return 90;
    if (billingFrequencyVal === 'monthly') return 30;
    if (isMmVertical) {
      if (billingFrequencyVal === 'half_yearly') return 180;
      if (billingFrequencyVal === 'annually') return 365;
      if (billingFrequencyVal === 'one_time') return null;
      if (billingFrequencyVal && !mmKnownBillingFrequencies.has(billingFrequencyVal)) return null;
    }
    if (isMp && billingCycleRaw != null && billingCycleRaw !== '') {
      return Number(billingCycleRaw) || null;
    }
    if (!isMp && billingCycleRaw != null && billingCycleRaw !== '') {
      return Number(billingCycleRaw) || null;
    }
    return null;
  })();
  const paymentTermsVal = isMp ? String(po.paymentTerms ?? po.payment_terms ?? '').trim() || null : null;
  const monthlyDutyVal =
    isMp && po.monthlyDutyQtyMode && String(po.monthlyDutyQtyMode).trim()
      ? String(po.monthlyDutyQtyMode).trim()
      : null;
  const lumpSumModeVal =
    isMp && po.lumpSumBillingMode && String(po.lumpSumBillingMode).trim()
      ? String(po.lumpSumBillingMode).trim()
      : null;
  const totalContractMonthVal =
    isMp && poType === 'Lump Sum' && po.totalContractMonth != null && String(po.totalContractMonth).trim()
      ? Number(po.totalContractMonth) || null
      : null;
  const monthlyContractValueVal =
    isMp && poType === 'Lump Sum'
      ? Number(po.monthlyContractValue) ||
        (totalContractMonthVal && totalContractMonthVal > 0
          ? Math.round((totalContractValueVal / totalContractMonthVal) * 100) / 100
          : null)
      : null;
  const monthlyValueVal = (() => {
    if (!isMp || po.monthlyValue == null || String(po.monthlyValue).trim() === '') return null;
    const n = Number(po.monthlyValue);
    return Number.isFinite(n) ? n : null;
  })();
  const dutyPatternVal =
    isMp && po.dutyPattern != null && String(po.dutyPattern).trim()
      ? String(po.dutyPattern).trim()
      : null;
  const customDutyPatternVal =
    isMp && po.customDutyPattern != null && String(po.customDutyPattern).trim()
      ? String(po.customDutyPattern).trim()
      : null;
  const relieverScopeVal =
    isMp && po.relieverScope != null && String(po.relieverScope).trim()
      ? String(po.relieverScope).trim()
      : null;
  const accommodationScopeVal =
    isMp && po.accommodationScope != null && String(po.accommodationScope).trim()
      ? String(po.accommodationScope).trim()
      : null;
  const transportationScopeVal =
    isMp && po.transportationScope != null && String(po.transportationScope).trim()
      ? String(po.transportationScope).trim()
      : null;
  const manpowerDetailsVal = isMp
    ? normalizeManpowerDetails(po.manpowerDetails).filter(
        (row) => row.designation || row.noOfManpower || row.dutyPattern || row.customDutyPattern
      )
    : [];

  const poReceivedVal =
    isRm && po.poReceivedDate && String(po.poReceivedDate).trim() ? po.poReceivedDate : null;
  const customAdvVal =
    isRm && po.customPaymentTermsPercent != null && String(po.customPaymentTermsPercent).trim()
      ? String(po.customPaymentTermsPercent).trim()
      : null;

  return stripUndefined({
    ...(poIdInput ? { id: poIdInput } : {}),
    site_id: po.siteId != null && String(po.siteId).trim() ? String(po.siteId).trim() : '',
    location_name: po.locationName || null,
    legal_name: po.legalName != null && String(po.legalName).trim() ? String(po.legalName).trim() : '',
    billing_address: po.billingAddress || null,
    gstin: po.gstin || null,
    pan_number: po.panNumber || null,
    current_coordinator: po.currentCoordinator || null,
    contact_number: po.contactNumber || null,
    contact_email: po.contactEmail || null,
    oc_number: po.ocNumber || null,
    oc_series: po.ocSeries || null,
    vertical: normalizePoVerticalForPersist(po.vertical),
    po_wo_number: po.poWoNumber || null,
    po_date: po.poDate && String(po.poDate).trim() ? po.poDate : null,
    po_effective_date:
      isMp && po.poEffectiveDate && String(po.poEffectiveDate).trim()
        ? String(po.poEffectiveDate).trim()
        : null,
    // Multi-select: comma-separated option codes in the existing text column (see utils/poReimbursement.js).
    reimbursement_type: isMp
      ? serializePoReimbursementTypes(po.reimbursementType ?? po.reimbursement_type)
      : null,
    reimbursement_other: isMp
      ? poReimbursementHasOther(po.reimbursementType ?? po.reimbursement_type)
        ? String(po.reimbursementOther || po.reimbursement_other || '').trim() || null
        : null
      : null,
    price_escalation_enabled: isMp ? po.priceEscalationEnabled === true : false,
    rate_escalation_count: isMp
      ? po.priceEscalationEnabled === true &&
        po.rateEscalationCount != null &&
        Number.isFinite(Number(po.rateEscalationCount))
        ? Math.min(4, Math.max(1, Math.round(Number(po.rateEscalationCount))))
        : null
      : null,
    pincode: po.pincode && String(po.pincode).trim() ? String(po.pincode).trim() : null,
    ship_to_pincode:
      po.shipToPincode && String(po.shipToPincode).trim() ? String(po.shipToPincode).trim() : null,
    material_code_required: !!po.materialCodeRequired,
    po_quantity: firstNumber(po, ['poQuantity', 'po_quantity', 'poQty', 'po_qty', 'quantity', 'qty'], 0),
    total_contract_value: totalContractValueVal,
    total_contract_month: totalContractMonthVal,
    monthly_contract_value: monthlyContractValueVal,
    monthly_value: Number.isFinite(monthlyValueVal) ? monthlyValueVal : null,
    duty_pattern: dutyPatternVal,
    custom_duty_pattern: customDutyPatternVal,
    with_fire_tender: isMp ? !!po.withFireTender : false,
    reliever_scope: relieverScopeVal,
    accommodation_scope: accommodationScopeVal,
    transportation_scope: transportationScopeVal,
    manpower_details: manpowerDetailsVal,
    po_copy_files: isMp ? storedPoDocumentFiles(po.poCopyFiles) : [],
    scope_of_work_files: isMp ? storedPoDocumentFiles(po.scopeOfWorkFiles) : [],
    penalty_clause_files: isMp ? storedPoDocumentFiles(po.penaltyClauseFiles) : [],
    sac_code: po.sacCode || null,
    hsn_code: po.hsnCode || null,
    service_description: po.serviceDescription || null,
    start_date: po.startDate && String(po.startDate).trim() ? po.startDate : null,
    end_date: po.endDate && String(po.endDate).trim() ? po.endDate : null,
    actual_mobilization_date:
      isMp && po.actualMobilizationDate && String(po.actualMobilizationDate).trim()
        ? po.actualMobilizationDate
        : null,
    po_type: poType,
    billing_type: poType,
    billing_cycle: billingCycleVal,
    billing_frequency: billingFrequencyVal,
    payment_terms: paymentTermsVal,
    po_received_date: poReceivedVal,
    payment_term_mode: isRm
      ? rmTerms.payment_term_mode
      : isMp
        ? po.paymentTermMode ?? po.payment_term_mode ?? null
        : null,
    payment_term_days: (() => {
      if (isRm) return rmTerms.payment_term_days;
      if (!isMp) return null;
      const raw = po.paymentTermDays ?? po.payment_term_days;
      if (raw == null || String(raw).trim() === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    })(),
    advance_percent: isRm ? rmTerms.advance_percent : null,
    custom_advance_percent: customAdvVal,
    remarks: po.remarks || null,
    revised_po: !!po.revisedPO,
    renewal_pending: !!po.renewalPending,
    status: po.status || 'active',
    approval_status: po.approvalStatus || 'draft',
    approval_sent_at: po.approvalSentAt || null,
    vendor_code: po.vendorCode || null,
    gst_supply_type: po.gstSupplyType || 'intra',
    update_history: updateHistoryStamped,
    shipping_address: po.shippingAddress || null,
    invoice_terms_text: po.invoiceTermsText || null,
    seller_cin: po.sellerCin || null,
    seller_pan: po.sellerPan || null,
    msme_registration_no: po.msmeRegistrationNo || null,
    msme_clause: po.msmeClause || null,
    place_of_supply: po.placeOfSupply || null,
    is_supplementary: !!po.isSupplementary,
    supplementary_parent_po_id: uuidOrNullForFk(
      po.supplementaryParentPoId ?? po.supplementary_parent_po_id
    ),
    supplementary_request_status: po.supplementaryRequestStatus || null,
    supplementary_reason: po.supplementaryReason || null,
    supplementary_requested_at: po.supplementaryRequestedAt || null,
    supplementary_approved_at: po.supplementaryApprovedAt || null,
    renewed_po_wo_number: po.renewedPoWoNumber || null,
    renewed_total_contract_value:
      po.renewedTotalContractValue != null ? Number(po.renewedTotalContractValue) : null,
    renewed_start_date: po.renewedStartDate && String(po.renewedStartDate).trim() ? po.renewedStartDate : null,
    renewed_end_date: po.renewedEndDate && String(po.renewedEndDate).trim() ? po.renewedEndDate : null,
    renewal_cycles: Array.isArray(po.renewalCycles) ? po.renewalCycles : [],
    monthly_duty_qty_mode: monthlyDutyVal,
    lump_sum_billing_mode: lumpSumModeVal,
    billing_without_po: !!po.billingWithoutPo,
  });
}

function isMissingPoWoColumnError(err) {
  const msg = supabaseErrBlob(err);
  if (!msg) return false;
  // Only a real missing-column response. A bare "column" match also hits
  // not-null errors and was causing the save to insert the PO again.
  return /PGRST204|schema cache|could not find the ['"].+['"] column|column ['"].+['"] of .+ does not exist|column .+ does not exist/i.test(msg);
}

/** Same PO number + OC already stored: update that row instead of inserting another. */
async function findExistingPoWoId(po, poSource) {
  const num = String(po?.poWoNumber || po?.po_wo_number || '').trim();
  const oc = String(po?.ocNumber || po?.oc_number || '').trim();
  if (!num || !oc) return null;
  const { data, error } = await runPoWoQuery(poSource, (src) =>
    src
      .select('id, oc_number, site_id, created_at')
      .eq('po_wo_number', num)
      .limit(30)
  );
  if (error || !data?.length) return null;
  const ocKey = oc.toLowerCase();
  const siteKey = String(po?.siteId || po?.site_id || '').trim().toLowerCase();
  let matches = data.filter((row) => String(row.oc_number || '').trim().toLowerCase() === ocKey);
  if (siteKey) {
    const onSite = matches.filter((row) => String(row.site_id || '').trim().toLowerCase() === siteKey);
    if (onSite.length) matches = onSite;
  }
  if (!matches.length) return null;
  matches.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  return matches[0].id || null;
}

function columnNameFromPoWoError(err) {
  const msg = String(err?.message || '');
  // Prefer PostgREST PGRST204 wording: Could not find the 'col' column of 'table'
  // (do not use /column (\w+)/ — it falsely captures "of" from "column of 'po_wo'").
  const m =
    msg.match(/Could not find the ['"]([\w.]+)['"] column/i) ||
    msg.match(/['"]([\w.]+)['"]\s+column of\s+['"][\w.]+['"]/i) ||
    msg.match(/column\s+['"]([\w.]+)['"]\s+of\s+/i) ||
    msg.match(/column\s+([\w.]+)\s+does not exist/i);
  const raw = m?.[1] || null;
  if (!raw) return null;
  // Sometimes PostgREST returns schema.table.column or table.column
  const parts = String(raw).split('.');
  return parts[parts.length - 1] || null;
}

/** Upload new File blobs to Cloudflare R2 (indus-erp-uploads / commercial-po/); keep existing paths. */
async function resolveAndUploadPoDocumentFiles(poId, folder, files, failures = []) {
  const list = Array.isArray(files) ? files : [];
  const out = [];
  for (const item of list) {
    const name = String(item?.name || item?.file?.name || '').trim();
    const size = Number(item?.size ?? item?.file?.size) || 0;
    const type = String(item?.type || item?.file?.type || '');
    const existingPath = item?.path ? String(item.path) : null;
    const fileBlob = item?.file instanceof File ? item.file : null;

    if (existingPath && !fileBlob) {
      out.push({ name, size, type, path: existingPath, storage: item?.storage || 'r2' });
      continue;
    }
    if (fileBlob) {
      try {
        const objectKey = await uploadCommercialPoFileToR2({
          file: fileBlob,
          poId,
          folder,
        });
        out.push({
          name: name || fileBlob.name,
          size: size || fileBlob.size,
          type: type || fileBlob.type || '',
          path: objectKey,
          storage: 'r2',
        });
      } catch (uploadErr) {
        console.warn(`PO document upload failed (${folder}/${name || fileBlob.name}):`, uploadErr);
        // Not stored: leave it out of the row (no path-less attachment) and report it.
        failures.push({
          folder,
          name: name || fileBlob.name,
          message: uploadErr?.message || String(uploadErr),
          status: uploadErr?.status ?? null,
        });
      }
      continue;
    }
    if (name) out.push({ name, size, type, path: existingPath, storage: item?.storage || null });
  }
  return out;
}

async function persistPoWoDocumentColumns(poId, docs) {
  if (!poId || !docs) return;
  const patch = {
    po_copy_files: docs.poCopyFiles,
    scope_of_work_files: docs.scopeOfWorkFiles,
    penalty_clause_files: docs.penaltyClauseFiles,
  };
  let current = { ...patch };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { error } = await table('po_wo').update(current).eq('id', poId);
    if (!error) return;
    if (!isMissingPoWoColumnError(error)) {
      throw new Error(billingErrorMsg(error, 'PO document save'));
    }
    const col = columnNameFromPoWoError(error);
    if (!col || !(col in current)) {
      throw new Error(billingErrorMsg(error, 'PO document save'));
    }
    const next = { ...current };
    delete next[col];
    current = next;
    if (!Object.keys(current).length) return;
  }
}

/** Upsert one billing.po_wo row. Retries never insert a second id. */
async function persistPoWoRow(payload, poIdInput, poSource) {
  const id = isUuidString(poIdInput)
    ? String(poIdInput).trim()
    : isUuidString(payload?.id)
      ? String(payload.id).trim()
      : newUuid();
  let current = { ...payload, id };
  const strippedPoTypeBundle = new Set();

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const row = current;
    const { data: saved, error: poError } = await runPoWoQuery(poSource, (src) =>
      src
        .upsert(row, { onConflict: 'id' })
        .select('id')
        .maybeSingle()
    );
    if (!poError) return { data: saved || { id }, error: null };

    const msg = String(poError?.message || '');
    // Only a missing-column error may drop optional columns. A not-null / check / RLS
    // error that merely names one of them used to strip manpower details and documents
    // and save the PO without them.
    if (
      isMissingPoWoColumnError(poError) &&
      !strippedPoTypeBundle.has('bundle') &&
      /po_type|payment_term_mode|payment_term_days|advance_percent|total_contract_month|monthly_contract_value|monthly_value|billing_without_po|duty_pattern|with_fire_tender|reliever_scope|accommodation_scope|transportation_scope|manpower_details|po_copy_files|scope_of_work_files|penalty_clause_files/i.test(
        msg
      )
    ) {
      strippedPoTypeBundle.add('bundle');
      const {
        po_type,
        payment_term_mode,
        payment_term_days,
        advance_percent,
        total_contract_month,
        monthly_contract_value,
        monthly_value,
        billing_without_po,
        duty_pattern,
        custom_duty_pattern,
        with_fire_tender,
        reliever_scope,
        accommodation_scope,
        transportation_scope,
        manpower_details,
        po_copy_files,
        scope_of_work_files,
        penalty_clause_files,
        ...fallbackPayload
      } = current;
      current = fallbackPayload;
      continue;
    }

    if (!isMissingPoWoColumnError(poError)) {
      return { data: null, error: poError };
    }

    const col = columnNameFromPoWoError(poError);
    // Never drop the primary key. A retry without id inserts another PO row.
    if (!col || col === 'id' || !(col in current)) {
      return { data: null, error: poError };
    }
    const next = { ...current };
    delete next[col];
    current = next;
  }

  return { data: null, error: new Error('PO/WO save failed after column compatibility retries') };
}

/** Save full list of POs (upsert), rate categories and contact log. Returns id remaps. */
export async function saveCommercialPOs(list, options = {}) {
  if (!Array.isArray(list) || list.length === 0) return [];
  // Start only on a session that will outlive the save (rows + rate categories + uploads).
  // An expired session used to send the first writes as anon (401) after some had landed.
  if (typeof window !== 'undefined' && options?.skipSessionCheck !== true) {
    await requireFreshSessionForWrite(600);
  }
  const forcedModuleContext = options?.moduleContext;
  const poSource = options?.poSource;
  const idRemap = [];
  const documentFailures = [];
  const seenIds = new Set();
  const uniqueList = [];
  for (const row of list) {
    const id = row?.id == null ? '' : String(row.id);
    if (id && seenIds.has(id)) continue;
    if (id) seenIds.add(id);
    uniqueList.push(row);
  }

  for (const rawPo of uniqueList) {
    const fieldAcl = rawPo?.[PO_ENTRY_FIELD_ACL_META] || null;
    const po = stripPoEntryFieldAclMeta(rawPo);
    const moduleType = getCommercialPoModuleType(po);
    const poModuleContext = toModuleContext(moduleType);
    const moduleContext =
      forcedModuleContext && forcedModuleContext === poModuleContext
        ? forcedModuleContext
        : poModuleContext;
    const updateHistoryStamped = withCommercialModuleMarker(po.updateHistory, moduleType);
    const requestedId = isUuidString(po.id) ? String(po.id).trim() : newUuid();
    const matchedId = await findExistingPoWoId(po, poSource);
    const poIdInput = matchedId || requestedId;
    idRemap.push({ from: String(po.id || requestedId), to: String(poIdInput) });
    let existingRow = null;
    if (poIdInput) {
      existingRow = await loadExistingPoWoRow(poIdInput, poSource);
    }
    const poForSave = withRetainedPoDocumentPaths({ ...po, id: poIdInput }, existingRow);
    let payload = buildPoWoSavePayload(poForSave, poIdInput, moduleContext, updateHistoryStamped);
    if (existingRow) {
      payload = preservePoWoRowOnUpdate(payload, existingRow);
      if (fieldAcl) {
        payload = applyPoEntryFieldAclToDbPayload(payload, existingRow, fieldAcl);
      }
    }

    const { data: saved, error: poError } = await persistPoWoRow(payload, poIdInput, poSource);
    if (poError) throw new Error(billingErrorMsg(poError, 'PO/WO save'));
    const savedPoId = saved?.id ?? po.id;

    if (moduleContext === MODULE_CONTEXT.MANPOWER_TRAINING && savedPoId) {
      const canPoCopy = !fieldAcl || fieldAcl.canUploadPoCopy !== false;
      const canSow = !fieldAcl || fieldAcl.canUploadScopeOfWork !== false;
      const canPenalty = !fieldAcl || fieldAcl.canUploadPenaltyClause !== false;
      if (canPoCopy || canSow || canPenalty) {
        const poDocFailures = [];
        try {
          const [poCopyFiles, scopeOfWorkFiles, penaltyClauseFiles] = await Promise.all([
            canPoCopy
              ? resolveAndUploadPoDocumentFiles(savedPoId, 'po-copy', poForSave.poCopyFiles, poDocFailures)
              : Promise.resolve(existingRow?.po_copy_files || poForSave.poCopyFiles || []),
            canSow
              ? resolveAndUploadPoDocumentFiles(savedPoId, 'scope-of-work', poForSave.scopeOfWorkFiles, poDocFailures)
              : Promise.resolve(existingRow?.scope_of_work_files || poForSave.scopeOfWorkFiles || []),
            canPenalty
              ? resolveAndUploadPoDocumentFiles(savedPoId, 'penalty-clause', poForSave.penaltyClauseFiles, poDocFailures)
              : Promise.resolve(existingRow?.penalty_clause_files || poForSave.penaltyClauseFiles || []),
          ]);
          await persistPoWoDocumentColumns(savedPoId, {
            poCopyFiles: canPoCopy ? poCopyFiles : existingRow?.po_copy_files ?? poCopyFiles,
            scopeOfWorkFiles: canSow ? scopeOfWorkFiles : existingRow?.scope_of_work_files ?? scopeOfWorkFiles,
            penaltyClauseFiles: canPenalty
              ? penaltyClauseFiles
              : existingRow?.penalty_clause_files ?? penaltyClauseFiles,
          });
        } catch (docErr) {
          // PO row already saved — keep it; report the document step as incomplete.
          console.warn('PO document list save failed:', docErr);
          poDocFailures.push({ folder: 'all', name: '', message: docErr?.message || String(docErr) });
        }
        poDocFailures.forEach((f) => documentFailures.push({ ...f, poId: String(savedPoId) }));
      }
    }

    const rateRows = (po.ratePerCategory || []).map((r, i) => ({
      po_id: savedPoId,
      description: r.description ?? r.designation ?? '',
      hsn_sac: String(r.hsnSac ?? r.hsn_sac ?? r.sacHsn ?? r.sac_hsn ?? '').trim() || null,
      material_code: String(r.materialCode ?? r.material_code ?? '').trim() || null,
      qty: firstNumber(r, ['qty', 'quantity', 'poQty', 'po_qty', 'poQuantity', 'po_quantity'], 0),
      rate: firstNumber(r, ['rate', 'poRate', 'po_rate', 'poReferenceRate', 'po_reference_rate'], 0),
      category_penalty: firstNumber(r, ['penalty', 'category_penalty', 'poLinePenalty', 'po_line_penalty'], 0),
      rate_escalation_1:
        r.rateEscalation1 != null && r.rateEscalation1 !== '' && Number.isFinite(Number(r.rateEscalation1))
          ? Number(r.rateEscalation1)
          : null,
      rate_escalation_2:
        r.rateEscalation2 != null && r.rateEscalation2 !== '' && Number.isFinite(Number(r.rateEscalation2))
          ? Number(r.rateEscalation2)
          : null,
      rate_escalation_3:
        r.rateEscalation3 != null && r.rateEscalation3 !== '' && Number.isFinite(Number(r.rateEscalation3))
          ? Number(r.rateEscalation3)
          : null,
      rate_escalation_4:
        r.rateEscalation4 != null && r.rateEscalation4 !== '' && Number.isFinite(Number(r.rateEscalation4))
          ? Number(r.rateEscalation4)
          : null,
      sort_order: i,
    }));
    // Partial PO updates (e.g. approval status) must not wipe categories saved from PO Entry.
    // Department field ACL: skip rate replace when caller cannot edit PO/Financials.
    const aclAllowsRates = !fieldAcl || fieldAcl.canReplaceRateCategories !== false;
    const shouldReplaceRateCategories = aclAllowsRates && (!poIdInput || rateRows.length > 0);
    // Upsert first (unique po_id + sort_order), then prune rows past the new list. The old
    // delete-then-insert left the PO with no rate categories when the insert failed
    // (expired session, RLS, missing column).
    let rateRowsWrittenBySortOrder = false;
    if (rateRows.length) {
      const tryUpsertRateRows = async (rows, useSortOrderConflict = true) =>
        table('po_rate_category').upsert(
          rows,
          useSortOrderConflict ? { onConflict: 'po_id,sort_order' } : undefined
        );

      let currentRows = rateRows.map((row) => ({ ...row }));
      let useSortOrderConflict = true;
      let legacyCleared = false;
      let rateErr = null;

      // Try a few compatibility passes for old schemas.
      for (let attempt = 0; attempt < 8; attempt += 1) {
        // Legacy schema without the (po_id, sort_order) index: plain insert, so clear first.
        if (!useSortOrderConflict && shouldReplaceRateCategories && !legacyCleared) {
          const { error: clearErr } = await table('po_rate_category').delete().eq('po_id', savedPoId);
          if (clearErr) throwPoSaveIncomplete(clearErr, 'Rate category save');
          legacyCleared = true;
        }
        ({ error: rateErr } = await tryUpsertRateRows(currentRows, useSortOrderConflict));
        if (!rateErr) {
          rateRowsWrittenBySortOrder = useSortOrderConflict;
          break;
        }
        // Auth / RLS failures are not schema differences: stop instead of mutating the payload.
        if (rateErr?.code === '42501' || /row-level security|JWT|permission denied/i.test(String(rateErr?.message || ''))) {
          break;
        }

        const msg = String(rateErr?.message || '').toLowerCase();
        let changed = false;

        // Older DBs use sac_hsn instead of hsn_sac.
        if (msg.includes('hsn_sac')) {
          currentRows = currentRows.map((row) => {
            const next = { ...row };
            if ('hsn_sac' in next) {
              next.sac_hsn = next.hsn_sac;
              delete next.hsn_sac;
            }
            return next;
          });
          changed = true;
        }

        // Drop optional columns not present in old DBs.
        if (msg.includes('material_code')) {
          currentRows = currentRows.map((row) => {
            const next = { ...row };
            delete next.material_code;
            return next;
          });
          changed = true;
        }
        if (msg.includes('category_penalty')) {
          currentRows = currentRows.map((row) => {
            const next = { ...row };
            delete next.category_penalty;
            return next;
          });
          changed = true;
        }
        if (msg.includes('rate_escalation')) {
          currentRows = currentRows.map((row) => {
            const next = { ...row };
            delete next.rate_escalation_1;
            delete next.rate_escalation_2;
            delete next.rate_escalation_3;
            delete next.rate_escalation_4;
            delete next.rate_escalation_5;
            return next;
          });
          changed = true;
        }
        if (msg.includes('sac_hsn')) {
          currentRows = currentRows.map((row) => {
            const next = { ...row };
            delete next.sac_hsn;
            return next;
          });
          changed = true;
        }

        // Some environments don't have sort_order or matching unique constraint.
        if (msg.includes('sort_order') || msg.includes('on_conflict') || msg.includes('constraint') || msg.includes('unique')) {
          currentRows = currentRows.map((row) => {
            const next = { ...row };
            delete next.sort_order;
            return next;
          });
          useSortOrderConflict = false;
          changed = true;
        }

        if (!changed) break;
      }

      if (rateErr) throwPoSaveIncomplete(rateErr, 'Rate category save');
    }
    if (shouldReplaceRateCategories && rateRowsWrittenBySortOrder) {
      const { error: pruneErr } = await table('po_rate_category')
        .delete()
        .eq('po_id', savedPoId)
        .or(`sort_order.is.null,sort_order.gte.${rateRows.length}`);
      if (pruneErr) throwPoSaveIncomplete(pruneErr, 'Rate category save');
    }

    const contactRows = (po.contactHistoryLog || []).map((c) => ({
      po_id: savedPoId,
      // contact_name is NOT NULL; dates must be valid or null (an empty string is a 400).
      contact_name: String(c?.name ?? '').trim(),
      contact_number: c?.number != null && String(c.number).trim() ? String(c.number).trim() : null,
      contact_email: c?.email || null,
      from_date: normalizePgDateOnly(c?.from),
      to_date: normalizePgDateOnly(c?.to),
    }));
    const aclAllowsContactLog = !fieldAcl || fieldAcl.canUpdateContactLog !== false;
    const shouldReplaceContactLog = aclAllowsContactLog && (!poIdInput || contactRows.length > 0);
    if (shouldReplaceContactLog) {
      // Insert the new log, then remove the old rows: a failed insert keeps the old log.
      let keepIds = [];
      if (contactRows.length) {
        const { data: insertedContacts, error: contactErr } = await table('po_contact_log')
          .insert(contactRows)
          .select('id');
        if (contactErr) throwPoSaveIncomplete(contactErr, 'Contact log save');
        keepIds = (insertedContacts || []).map((r) => r?.id).filter(isUuidString);
      }
      if (!contactRows.length || keepIds.length === contactRows.length) {
        let removeOld = table('po_contact_log').delete().eq('po_id', savedPoId);
        if (keepIds.length) removeOld = removeOld.not('id', 'in', `(${keepIds.join(',')})`);
        const { error: removeErr } = await removeOld;
        if (removeErr) throwPoSaveIncomplete(removeErr, 'Contact log save');
      }
    }
  }
  if (documentFailures.length) {
    const names = documentFailures
      .map((f) => (f.name ? `${f.name} (${f.folder})` : f.folder))
      .join(', ');
    const authFailed = documentFailures.some((f) => f.status === 401);
    throw new PoSaveIncompleteError(
      `PO/WO saved, but ${documentFailures.length} document(s) were not uploaded: ${names}. ` +
        (authFailed
          ? 'Your session expired during the upload: sign in again, then save once more to upload them.'
          : `Save again to retry the upload. (${documentFailures[0].message})`),
      { idRemap, documentFailures }
    );
  }
  return idRemap;
}

/**
 * Delete one or more POs and their dependent billing rows.
 * Accepts a single PO id or an array of PO ids.
 */
export async function deleteCommercialPOs(ids, options = {}) {
  const poIds = Array.isArray(ids) ? ids : [ids];
  const cleanPoIds = poIds
    .map((id) => (id == null ? '' : String(id).trim()))
    .filter(isUuidString);
  if (cleanPoIds.length === 0) return;

  const { data: invoices, error: invoiceFetchErr } = await table('invoice')
    .select('id')
    .in('po_id', cleanPoIds);
  if (invoiceFetchErr) throw invoiceFetchErr;

  const invoiceIds = (invoices || []).map((row) => row.id).filter(Boolean);
  if (invoiceIds.length) {
    const { error: lineErr } = await table('invoice_line_item').delete().in('invoice_id', invoiceIds);
    if (lineErr) throw lineErr;

    const { error: attErr } = await table('invoice_attachment').delete().in('invoice_id', invoiceIds);
    if (attErr) throw attErr;

    const { error: paErr } = await table('payment_advice').delete().in('invoice_id', invoiceIds);
    if (paErr) throw paErr;

    const { error: addOnErr } = await table('add_on_invoice').delete().in('invoice_id', invoiceIds);
    if (addOnErr) throw addOnErr;

    const { error: invErr } = await table('invoice').delete().in('id', invoiceIds);
    if (invErr) throw invErr;
  }

  const { error: noteErr } = await table('credit_debit_note').delete().in('parent_invoice_id', invoiceIds);
  if (noteErr) throw noteErr;

  const { error: rateErr } = await table('po_rate_category').delete().in('po_id', cleanPoIds);
  if (rateErr) throw rateErr;

  const { error: contactErr } = await table('po_contact_log').delete().in('po_id', cleanPoIds);
  if (contactErr) throw contactErr;

  const { error: poErr } = await runPoWoQuery(options?.poSource, (src) => src.delete().in('id', cleanPoIds));
  if (poErr) throw poErr;
}

/**
 * Delete invoice(s) from the billing schema (dependents first).
 * Skips the API call for non-UUID ids (legacy local-only rows that were never persisted).
 */
export async function deleteInvoicesById(ids) {
  const raw = Array.isArray(ids) ? ids : [ids];
  const invoiceIds = [...new Set(raw.map((id) => String(id ?? '').trim()).filter(isUuidString))];
  if (invoiceIds.length === 0) return;

  const { error: noteErr } = await table('credit_debit_note').delete().in('parent_invoice_id', invoiceIds);
  if (noteErr) throw noteErr;

  const { error: lineErr } = await table('invoice_line_item').delete().in('invoice_id', invoiceIds);
  if (lineErr) throw lineErr;

  const { error: attErr } = await table('invoice_attachment').delete().in('invoice_id', invoiceIds);
  if (attErr) throw attErr;

  const { error: paErr } = await table('payment_advice').delete().in('invoice_id', invoiceIds);
  if (paErr) throw paErr;

  const { error: addOnErr } = await table('add_on_invoice').delete().in('invoice_id', invoiceIds);
  if (addOnErr) throw addOnErr;

  const { error: invErr } = await table('invoice').delete().in('id', invoiceIds);
  if (invErr) throw invErr;
}

// -----------------------------------------------------------------------------
// Invoices + line items + attachments
// -----------------------------------------------------------------------------

/** Fetch all invoices with line items and attachments. */
export async function fetchInvoices() {
  const { data: rows, error } = await table('invoice')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;

  const ids = (rows || []).map((r) => r.id);
  if (ids.length === 0) return [];

  const [linesRes, attsRes] = await Promise.all([
    table('invoice_line_item').select('*').in('invoice_id', ids).order('line_order'),
    table('invoice_attachment').select('*').in('invoice_id', ids),
  ]);

  const linesByInv = {};
  (linesRes.data || []).forEach((l) => {
    if (!linesByInv[l.invoice_id]) linesByInv[l.invoice_id] = [];
    linesByInv[l.invoice_id].push({
      description: l.description,
      hsnSac: l.hsn_sac,
      quantity: Number(l.quantity),
      rate: Number(l.rate),
      amount: Number(l.amount),
      poQty: l.po_qty != null ? Number(l.po_qty) : undefined,
      actualDuty: l.actual_duty != null ? Number(l.actual_duty) : undefined,
      authorizedDuty: l.authorized_duty != null ? Number(l.authorized_duty) : undefined,
      numberOfMonths: l.number_of_months != null ? Number(l.number_of_months) : undefined,
      penalty: l.line_penalty != null ? Number(l.line_penalty) : 0,
      poReferenceRate: l.po_reference_rate != null ? Number(l.po_reference_rate) : undefined,
      isTruckLine: !!l.is_truck_line,
      materialCode: l.material_code || '',
      uom: l.uom != null ? String(l.uom).trim() : '',
    });
  });
  const attsByInv = {};
  (attsRes.data || []).forEach((a) => {
    if (!attsByInv[a.invoice_id]) attsByInv[a.invoice_id] = [];
    attsByInv[a.invoice_id].push({ name: a.name, type: a.attachment_type, url: a.url });
  });

  return (rows || []).map((inv) => {
    const c = toCamelCase(inv);
    c.poId = inv.po_id;
    c.siteId = inv.site_id;
    c.taxInvoiceNumber = inv.tax_invoice_number;
    c.invoiceDate = inv.invoice_date;
    c.clientLegalName = inv.client_legal_name;
    c.clientAddress = inv.client_address;
    c.ocNumber = inv.oc_number;
    c.poWoNumber = inv.po_wo_number;
    c.billingType = inv.billing_type;
    c.monthlyDutyQtyMode = inv.monthly_duty_qty_mode || null;
    c.lumpSumBillingMode = inv.lump_sum_billing_mode || null;
    c.hsnSac = inv.hsn_sac;
    c.taxableValue = inv.taxable_value;
    c.cgstRate = inv.cgst_rate;
    c.sgstRate = inv.sgst_rate;
    c.cgstAmt = inv.cgst_amt;
    c.sgstAmt = inv.sgst_amt;
    c.calculatedInvoiceAmount = inv.calculated_invoice_amount;
    c.totalAmount = inv.total_amount;
    c.paStatus = inv.pa_status;
    c.paymentStatus = inv.payment_status;
    c.pendingAmount = inv.pending_amount;
    c.paymentTerms = inv.payment_terms;
    c.e_invoice_irn = inv.e_invoice_irn;
    c.e_invoice_ack_no = inv.e_invoice_ack_no;
    c.e_invoice_ack_dt = inv.e_invoice_ack_dt;
    c.e_invoice_signed_qr = inv.e_invoice_signed_qr;
    c.lessMoreBilling = inv.less_more_billing;
    c.billNumber = inv.bill_number;
    c.billingMonth = inv.billing_month;
    c.sellerCin = inv.seller_cin;
    c.sellerPan = inv.seller_pan;
    c.msmeRegistrationNo = inv.msme_registration_no;
    c.msmeClause = inv.msme_clause;
    c.billingDurationFrom = inv.billing_duration_from;
    c.billingDurationTo = inv.billing_duration_to;
    c.invoiceHeaderRemarks = inv.invoice_header_remarks;
    c.invoiceQuantityFooterNote = inv.invoice_quantity_footer_note ?? null;
    c.termsTemplateKey = inv.terms_template_key;
    c.termsCustomText = inv.terms_custom_text;
    c.clientShippingAddress = inv.client_shipping_address;
    c.clientShipToPincode = inv.client_ship_to_pincode ?? null;
    c.placeOfSupply = inv.place_of_supply;
    c.buyerPin = inv.buyer_pin ?? null;
    c.buyerPincode = inv.buyer_pincode ?? null;
    c.buyerStateCode = inv.buyer_state_code ?? null;
    c.invoiceKind = inv.invoice_kind || 'tax';
    c.isAddOn = !!inv.is_add_on;
    c.addOnType = inv.add_on_type || null;
    c.isPostContractBuffer = !!inv.is_post_contract_buffer;
    c.cnDnRequestStatus = inv.cn_dn_request_status || null;
    c.cnDnRequestNoteType = inv.cn_dn_request_note_type || null;
    c.cnDnRequestReason = inv.cn_dn_request_reason || null;
    c.cnDnRequestedAt = inv.cn_dn_requested_at || null;
    c.cnDnApprovedAt = inv.cn_dn_approved_at || null;
    c.gstSupplyType = inv.gst_supply_type || 'intra';
    c.igstRate = inv.igst_rate != null ? Number(inv.igst_rate) : 0;
    c.igstAmt = inv.igst_amt != null ? Number(inv.igst_amt) : 0;
    c.digitalSignatureDataUrl = inv.digital_signature_data_url;
    c.dscSignedVersion =
      inv.dsc_signed_version != null && inv.dsc_signed_version !== ''
        ? Number(inv.dsc_signed_version)
        : 1;
    c.dsc_signed_version = c.dscSignedVersion;
    c.dscSignedAt = inv.dsc_signed_at || null;
    c.dsc_signed_at = c.dscSignedAt;
    c.dscThumbprint = inv.dsc_thumbprint || null;
    c.dsc_thumbprint = c.dscThumbprint;
    c.dscRegion = inv.dsc_region || null;
    c.dsc_region = c.dscRegion;
    c.isCancelled = !!inv.is_cancelled;
    c.cancelledAt = inv.cancelled_at || null;
    c.cancelReason = inv.cancel_reason || null;
    c.poDate = inv.po_date || null;
    c.preGstDeduction = inv.pre_gst_deduction != null ? Number(inv.pre_gst_deduction) : 0;
    c.preGstAddition = inv.pre_gst_addition != null ? Number(inv.pre_gst_addition) : 0;
    c.preGstSupplementaryRows = Array.isArray(inv.pre_gst_supplementary_rows)
      ? inv.pre_gst_supplementary_rows
      : [];
    c.pre_gst_supplementary_rows = c.preGstSupplementaryRows;
    c.created_at = inv.created_at;
    c.updated_at = inv.updated_at;
    c.items = linesByInv[inv.id] || [];
    c.attachments = attsByInv[inv.id] || [];
    c.id = inv.id;
    return c;
  });
}

/** Save a single invoice (upsert) with line items and attachments. Never mutates billing.po_wo. */
export async function saveInvoice(inv) {
  let invId = isUuidString(inv.id) ? String(inv.id).trim() : undefined;
  const taxTrimmed = String(inv.taxInvoiceNumber ?? inv.tax_invoice_number ?? '').trim();

  /** Unique index on tax_invoice_number — resolve canonical row before upsert to avoid 409 duplicate key. */
  let existingIdForTax = null;
  if (taxTrimmed) {
    const { data: byTax, error: lookupTaxErr } = await table('invoice')
      .select('id')
      .eq('tax_invoice_number', taxTrimmed)
      .maybeSingle();
    if (lookupTaxErr) throw lookupTaxErr;
    if (byTax?.id) existingIdForTax = String(byTax.id);
  }

  if (existingIdForTax) {
    if (!invId) {
      invId = existingIdForTax;
    } else if (invId !== existingIdForTax) {
      const { data: rowForClientId, error: rowLookupErr } = await table('invoice')
        .select('id')
        .eq('id', invId)
        .maybeSingle();
      if (rowLookupErr) throw rowLookupErr;
      if (!rowForClientId) {
        invId = existingIdForTax;
      } else {
        const err = new Error(
          `Tax invoice number "${taxTrimmed}" is already used by another invoice. Change the number or edit that invoice.`
        );
        err.code = 'DUPLICATE_TAX_INVOICE_NUMBER';
        throw err;
      }
    }
  }

  let poIdFk = uuidOrNullForFk(inv.poId);
  // Backward-compat fallback: some legacy client rows may carry non-UUID poId.
  // Resolve FK by PO/WO number so invoices remain linked and survive refresh filters.
  if (!poIdFk) {
    const poWo = String(inv.poWoNumber ?? inv.po_wo_number ?? '').trim();
    if (poWo) {
      const { data: poRows, error: poLookupErr } = await table('po_wo')
        .select('id')
        .eq('po_wo_number', poWo)
        .order('created_at', { ascending: false })
        .limit(1);
      if (poLookupErr) throw poLookupErr;
      if (Array.isArray(poRows) && poRows[0]?.id) {
        poIdFk = String(poRows[0].id);
      }
    }
  }
  const taxInvoiceNumber = taxInvoiceNumberForPayload(inv, invId);
  const gstSupply = normalizeGstSupplyType(inv.gstSupplyType ?? inv.gst_supply_type);
  const payload = stripUndefined({
    ...(invId ? { id: invId } : {}),
    po_id: poIdFk,
    site_id: siteIdForPayload(inv.siteId),
    tax_invoice_number: taxInvoiceNumber,
    invoice_date: requireInvoiceDate(inv.invoiceDate ?? inv.invoice_date),
    client_legal_name: inv.clientLegalName ?? null,
    client_address: inv.clientAddress ?? null,
    gstin: inv.gstin ?? null,
    oc_number: inv.ocNumber ?? null,
    po_wo_number: inv.poWoNumber ?? null,
    billing_type: inv.billingType ?? null,
    monthly_duty_qty_mode: inv.monthlyDutyQtyMode ?? inv.monthly_duty_qty_mode ?? null,
    lump_sum_billing_mode: inv.lumpSumBillingMode ?? inv.lump_sum_billing_mode ?? null,
    hsn_sac: inv.hsnSac ?? null,
    taxable_value: inv.taxableValue ?? 0,
    cgst_rate: inv.cgstRate ?? 9,
    sgst_rate: inv.sgstRate ?? 9,
    cgst_amt: inv.cgstAmt ?? 0,
    sgst_amt: inv.sgstAmt ?? 0,
    calculated_invoice_amount: inv.calculatedInvoiceAmount ?? 0,
    total_amount: inv.totalAmount ?? 0,
    pa_status: inv.paStatus ?? 'Pending',
    payment_status: !!inv.paymentStatus,
    pending_amount: inv.pendingAmount != null ? Number(inv.pendingAmount) : null,
    payment_terms: inv.paymentTerms ?? null,
    e_invoice_irn: inv.e_invoice_irn ?? inv.eInvoiceIrn ?? null,
    e_invoice_ack_no: inv.e_invoice_ack_no ?? inv.eInvoiceAckNo ?? null,
    e_invoice_ack_dt: inv.e_invoice_ack_dt ?? inv.eInvoiceAckDt ?? null,
    e_invoice_signed_qr: inv.e_invoice_signed_qr ?? inv.eInvoiceSignedQr ?? null,
    less_more_billing: inv.lessMoreBilling != null ? Number(inv.lessMoreBilling) : null,
    bill_number: inv.billNumber || null,
    billing_month: inv.billingMonth || null,
    seller_cin: inv.sellerCin || null,
    seller_pan: inv.sellerPan || null,
    msme_registration_no: inv.msmeRegistrationNo || null,
    msme_clause: inv.msmeClause || null,
    billing_duration_from: normalizePgDateOnly(inv.billingDurationFrom ?? inv.billing_duration_from),
    billing_duration_to: normalizePgDateOnly(inv.billingDurationTo ?? inv.billing_duration_to),
    invoice_header_remarks: inv.invoiceHeaderRemarks || null,
    invoice_quantity_footer_note: inv.invoiceQuantityFooterNote ?? inv.invoice_quantity_footer_note ?? null,
    terms_template_key: inv.termsTemplateKey || null,
    terms_custom_text: inv.termsCustomText || inv.termsText || null,
    client_shipping_address: inv.clientShippingAddress || null,
    client_ship_to_pincode: textColumnOrNull(inv.client_ship_to_pincode ?? inv.clientShipToPincode),
    place_of_supply: inv.placeOfSupply || null,
    buyer_pin: textColumnOrNull(inv.buyerPin ?? inv.buyer_pin ?? inv.clientPincode ?? inv.client_pincode),
    buyer_pincode: textColumnOrNull(inv.buyerPincode ?? inv.buyer_pincode ?? inv.clientPincode ?? inv.client_pincode),
    buyer_state_code: textColumnOrNull(inv.buyerStateCode ?? inv.buyer_state_code),
    invoice_kind: normalizeInvoiceKindDb(inv.invoiceKind ?? inv.invoice_kind),
    is_add_on: !!inv.isAddOn,
    add_on_type: inv.addOnType || (inv.isAddOn ? 'Other' : null),
    is_post_contract_buffer: !!inv.isPostContractBuffer,
    cn_dn_request_status: normalizeCnDnStatusDb(inv.cnDnRequestStatus ?? inv.cn_dn_request_status),
    cn_dn_request_note_type: normalizeCnDnNoteTypeDb(inv.cnDnRequestNoteType ?? inv.cn_dn_request_note_type),
    cn_dn_request_reason: inv.cnDnRequestReason ?? inv.cn_dn_request_reason ?? null,
    cn_dn_requested_at: normalizeTimestamptzOrNull(inv.cnDnRequestedAt ?? inv.cn_dn_requested_at),
    cn_dn_approved_at: normalizeTimestamptzOrNull(inv.cnDnApprovedAt ?? inv.cn_dn_approved_at),
    gst_supply_type: gstSupply,
    igst_rate: Number(inv.igstRate) || 0,
    igst_amt: Number(inv.igstAmt) || 0,
    digital_signature_data_url: inv.digitalSignatureDataUrl || inv.digital_signature_data_url || null,
    dsc_signed_version: Math.max(
      1,
      Number(inv.dscSignedVersion ?? inv.dsc_signed_version) || 1
    ),
    dsc_signed_at: normalizeTimestamptzOrNull(inv.dscSignedAt ?? inv.dsc_signed_at),
    dsc_thumbprint: textColumnOrNull(inv.dscThumbprint ?? inv.dsc_thumbprint),
    dsc_region:
      inv.dscRegion && typeof inv.dscRegion === 'object'
        ? inv.dscRegion
        : inv.dsc_region && typeof inv.dsc_region === 'object'
          ? inv.dsc_region
          : null,
    is_cancelled: !!(inv.isCancelled ?? inv.is_cancelled),
    cancelled_at: normalizeTimestamptzOrNull(inv.cancelledAt ?? inv.cancelled_at),
    cancel_reason: inv.cancelReason ?? inv.cancel_reason ?? null,
    po_date: normalizePgDateOnly(inv.poDate ?? inv.po_date) || null,
    pre_gst_deduction: Number(inv.preGstDeduction ?? inv.pre_gst_deduction) || 0,
    pre_gst_addition: Number(inv.preGstAddition ?? inv.pre_gst_addition) || 0,
    pre_gst_supplementary_rows: Array.isArray(inv.preGstSupplementaryRows)
      ? inv.preGstSupplementaryRows
      : Array.isArray(inv.pre_gst_supplementary_rows)
        ? inv.pre_gst_supplementary_rows
        : [],
  });

  /** New row: insert without id. Existing row: upsert with id in body (onConflict=id). Avoid PATCH/update — RLS/PostgREST often returns errors on PATCH for billing.invoice. */
  const persistInvoiceRow = async (p) => {
    if (!invId) {
      return table('invoice').insert(p).select('id').single();
    }
    if (!p.id || String(p.id) !== String(invId)) {
      return {
        data: null,
        error: Object.assign(new Error('Invoice save: id mismatch'), { code: 'INVOICE_ID_MISMATCH' }),
      };
    }
    return table('invoice').upsert(p, { onConflict: 'id' }).select('id').single();
  };

  let saved;
  let invError;
  let invoicePayload = payload;
  ({ data: saved, error: invError } = await persistInvoiceRow(invoicePayload));
  if (invError && isBuyerInvoiceColumnsMissingError(invError)) {
    invoicePayload = stripOptionalBuyerInvoiceColumns(invoicePayload);
    ({ data: saved, error: invError } = await persistInvoiceRow(invoicePayload));
  }
  if (invError && isCancelInvoiceColumnsMissingError(invError)) {
    invoicePayload = stripOptionalCancelInvoiceColumns(invoicePayload);
    ({ data: saved, error: invError } = await persistInvoiceRow(invoicePayload));
  }
  if (invError && isGeometryInvoiceColumnsMissingError(invError)) {
    invoicePayload = stripOptionalGeometryInvoiceColumns(invoicePayload);
    ({ data: saved, error: invError } = await persistInvoiceRow(invoicePayload));
  }
  if (invError && isEnhancementInvoiceColumnsMissingError(invError)) {
    invoicePayload = stripOptionalEnhancementInvoiceColumns(invoicePayload);
    ({ data: saved, error: invError } = await persistInvoiceRow(invoicePayload));
  }
  if (invError && isDscInvoiceColumnsMissingError(invError)) {
    invoicePayload = stripOptionalDscInvoiceColumns(invoicePayload);
    ({ data: saved, error: invError } = await persistInvoiceRow(invoicePayload));
  }
  if (invError) throw invError;
  const invoiceId = saved?.id ?? invId ?? inv.id;

  await table('invoice_line_item').delete().eq('invoice_id', invoiceId);
  const lineRows = (inv.items || []).map((it, i) => ({
    invoice_id: invoiceId,
    line_order: i,
    description: String(it.description ?? it.designation ?? '').trim() || '—',
    hsn_sac: it.hsnSac,
    quantity: Number(it.quantity) || 0,
    rate: Number(it.rate) || 0,
    amount: Number(it.amount) || 0,
    po_qty: it.poQty != null ? Number(it.poQty) : null,
    actual_duty: it.actualDuty != null ? Number(it.actualDuty) : null,
    authorized_duty: it.authorizedDuty != null ? Number(it.authorizedDuty) : null,
    number_of_months: it.numberOfMonths != null ? Number(it.numberOfMonths) : null,
    line_penalty: it.penalty != null ? Number(it.penalty) : 0,
    po_reference_rate: it.poReferenceRate != null ? Number(it.poReferenceRate) : null,
    is_truck_line: !!it.isTruckLine,
    material_code: it.materialCode ? String(it.materialCode).trim() : null,
    uom: it.uom != null && String(it.uom).trim() !== '' ? String(it.uom).trim() : null,
  }));
  if (lineRows.length) {
    let compatibleLineRows = lineRows;
    let { error: lineErr } = await table('invoice_line_item').insert(compatibleLineRows);
    if (lineErr && isLineNumberOfMonthsMissingError(lineErr)) {
      compatibleLineRows = compatibleLineRows.map((row) => {
        const next = { ...row };
        delete next.number_of_months;
        return next;
      });
      ({ error: lineErr } = await table('invoice_line_item').insert(compatibleLineRows));
    }
    if (lineErr && isLineEnhancementColumnsMissingError(lineErr)) {
      compatibleLineRows = compatibleLineRows.map((row) => {
        const next = { ...row };
        for (const k of OPTIONAL_LINE_ENHANCEMENT_KEYS) delete next[k];
        return next;
      });
      ({ error: lineErr } = await table('invoice_line_item').insert(compatibleLineRows));
    }
    if (lineErr) throw lineErr;
  }

  await table('invoice_attachment').delete().eq('invoice_id', invoiceId);
  const attRows = (inv.attachments || []).map((a) => ({
    invoice_id: invoiceId,
    attachment_type: a.type || 'attendance',
    name: a.name,
    url: a.url,
  }));
  if (attRows.length) {
    const { error: attErr } = await table('invoice_attachment').insert(attRows);
    if (attErr) throw attErr;
  }

  // Keep add-on metadata in a dedicated table as well.
  if (inv.isAddOn) {
    const addOnPayload = {
      invoice_id: invoiceId,
      po_id: poIdFk,
      oc_number: inv.ocNumber || null,
      client_name: inv.clientLegalName || null,
      location_name: inv.locationName || null,
      add_on_type: inv.addOnType || 'Other',
      remarks: inv.invoiceHeaderRemarks || null,
      updated_at: new Date().toISOString(),
    };
    const { error: addOnErr } = await table('add_on_invoice').upsert(addOnPayload, { onConflict: 'invoice_id' });
    if (addOnErr) throw addOnErr;
  } else {
    await table('add_on_invoice').delete().eq('invoice_id', invoiceId);
  }

  return invoiceId;
}

/** Save full invoice list (replace all in DB from list). */
export async function saveInvoices(list) {
  if (!Array.isArray(list)) return;
  for (const inv of list) {
    await saveInvoice(inv);
  }
}

// -----------------------------------------------------------------------------
// Credit / Debit notes
// -----------------------------------------------------------------------------

export async function fetchCreditDebitNotes() {
  const { data: rows, error } = await table('credit_debit_note').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  return (rows || []).map((r) => ({
    id: r.id,
    parentInvoiceId: r.parent_invoice_id,
    parentTaxInvoiceNumber: r.parent_tax_invoice_number,
    type: r.note_type,
    amount: Number(r.amount),
    reason: r.reason,
    e_invoice_irn: r.e_invoice_irn,
    created_at: r.created_at,
    noteTaxInvoiceNumber: r.note_tax_invoice_number || null,
    invoiceSnapshot: r.invoice_snapshot || null,
  }));
}

export async function saveCreditDebitNotes(list) {
  if (!Array.isArray(list)) return;
  const { data: existing } = await table('credit_debit_note').select('id');
  if (existing?.length) {
    const { error: delErr } = await table('credit_debit_note').delete().in('id', existing.map((r) => r.id));
    if (delErr) throw delErr;
  }
  if (list.length === 0) return;
  const rows = list.map((n) => {
    const idOk = isUuidString(n.id);
    return {
      ...(idOk ? { id: n.id } : {}),
      parent_invoice_id: n.parentInvoiceId,
      parent_tax_invoice_number: n.parentTaxInvoiceNumber,
      note_type: n.type,
      amount: Number(n.amount) || 0,
      reason: n.reason,
      e_invoice_irn: n.e_invoice_irn || null,
      note_tax_invoice_number: n.noteTaxInvoiceNumber || null,
      invoice_snapshot: n.invoiceSnapshot || null,
    };
  });
  const { error } = await table('credit_debit_note').insert(rows);
  if (error) throw error;
}

// -----------------------------------------------------------------------------
// Payment advice (keyed by invoice_id)
// -----------------------------------------------------------------------------

export async function fetchPaymentAdvice() {
  const { data: rows, error } = await table('payment_advice').select('*');
  if (error) throw error;
  const byInvoiceId = {};
  (rows || []).forEach((r) => {
    byInvoiceId[r.invoice_id] = {
      paReceivedDate: r.pa_received_date,
      paFileUrl: r.pa_file_url,
      penaltyDeductionAmount: Number(r.penalty_deduction_amount) || 0,
      deductionRemarks: r.deduction_remarks,
    };
  });
  return byInvoiceId;
}

export async function savePaymentAdvice(byInvoiceId) {
  if (!byInvoiceId || typeof byInvoiceId !== 'object') return;
  const entries = Object.entries(byInvoiceId);
  for (const [invoiceId, pa] of entries) {
    const payload = {
      invoice_id: invoiceId,
      pa_received_date: pa.paReceivedDate,
      pa_file_url: pa.paFileUrl,
      penalty_deduction_amount: Number(pa.penaltyDeductionAmount) || 0,
      deduction_remarks: pa.deductionRemarks,
    };
    await table('payment_advice').upsert(payload, { onConflict: 'invoice_id' });
  }
}
