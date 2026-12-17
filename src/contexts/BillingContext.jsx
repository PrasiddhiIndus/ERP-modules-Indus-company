import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import { isSupabaseRealtimeEnabled } from '../lib/supabaseConfig';
import { useAuth } from './AuthContext';
import {
  getCommercialPoModuleType,
  withCommercialModuleMarker,
  COMMERCIAL_MODULE_RM,
  COMMERCIAL_MODULE_RM_MM_AMC_IEV,
  COMMERCIAL_MODULE_PROJECTS,
} from '../constants/commercialModuleType';
import {
  getCommercialPOs,
  setCommercialPOs as saveCommercialPOsLocal,
  getContactHistory,
  setContactHistory as saveContactHistoryLocal,
  getInvoices,
  setInvoices as saveInvoicesLocal,
  getCreditDebitNotes,
  setCreditDebitNotes as saveCreditDebitNotesLocal,
  getPaymentAdvice,
  setPaymentAdvice as savePaymentAdviceLocal,
} from '../data/billingStore';
import {
  BILLING_DRAFT_KEYS,
  BILLING_VERTICAL_STORAGE_KEY,
  clearBillingFormDraft,
  loadBillingFormDraftPayloadWithLegacy,
  saveBillingFormDraft,
} from '../utils/billingFormAutosave';
import {
  isBillingDbAvailable,
  fetchCommercialPOs,
  billingErrorMsg,
  retainStoredPoDocumentPaths,
  saveCommercialPOs as saveCommercialPOsDb,
  deleteCommercialPOs as deleteCommercialPOsDb,
  fetchInvoices,
  saveInvoice as saveInvoiceDb,
  saveInvoices as saveInvoicesDb,
  fetchCreditDebitNotes,
  saveCreditDebitNotes as saveCreditDebitNotesDb,
  fetchPaymentAdvice,
  savePaymentAdvice as savePaymentAdviceDb,
} from '../services/billingApi';
import { PO_BASIS_FILTER_ALL, resolveBillingPoBasis } from '../constants/poBasis';
import { normalizeBillingVerticalKey, resolveBillingVerticalKey } from '../utils/billingPoListFilters';
import {
  BILLING_VERTICAL_CATALOG,
  isBillingVerticalSuperRole,
  resolveBillingVerticalOptionsForUser,
} from '../lib/billingVerticalAccess';

const BillingContext = createContext({
  __missingProvider: true,
  commercialPOs: [],
  commercialPOsAllModules: [],
  setCommercialPOs: () => {},
  contactHistory: {},
  setContactHistory: () => {},
  invoices: [],
  invoicesAll: [],
  setInvoices: () => {},
  creditDebitNotes: [],
  setCreditDebitNotes: () => {},
  paymentAdvice: {},
  setPaymentAdvice: () => {},
  invoiceDraft: null,
  setInvoiceDraft: () => {},
  getCreateInvoiceFormDraft: () => null,
  setCreateInvoiceFormDraft: () => {},
  clearCreateInvoiceFormDraft: () => {},
  getAddOnInvoiceFormDraft: () => null,
  setAddOnInvoiceFormDraft: () => {},
  clearAddOnInvoiceFormDraft: () => {},
  billingVerticalFilter: '',
  setBillingVerticalFilter: () => {},
  billingVerticalOptions: [],
  billingVerticalAccessBlocked: false,
  billingVerticalGrantsReady: false,
  billingPoBasisFilter: PO_BASIS_FILTER_ALL,
  setBillingPoBasisFilter: () => {},
  billingPoBasisOptions: [],
  enableVerticalFilter: false,
  useBillingDb: false,
  billingError: 'Billing context not ready.',
  clearBillingError: () => {},
  refreshBilling: async () => false,
  upsertInvoice: async () => null,
  wopoList: [],
  setWopoList: () => {},
  bills: [],
  setBills: () => {},
  billingHistory: [],
  setBillingHistory: () => {},
  billingAlerts: [],
  setBillingAlerts: () => {},
});
const toModuleContext = (moduleScope) =>
  moduleScope
    ? moduleScope === COMMERCIAL_MODULE_RM
      || moduleScope === COMMERCIAL_MODULE_RM_MM_AMC_IEV
      || moduleScope === COMMERCIAL_MODULE_PROJECTS
      ? 'rm_mm_amc_iev'
      : 'manpower_training'
    : null;

const BILLING_PO_BASIS_STORAGE_KEY = 'billing_po_basis_filter';

// Must match billing.vertical lookup + PO Entry screens.
const BILLING_VERTICAL_LABELS = BILLING_VERTICAL_CATALOG.map((v) => v.label);

const BILLING_PO_BASIS_OPTIONS = [
  { id: PO_BASIS_FILTER_ALL, label: 'All' },
  { id: 'with_po', label: 'With PO' },
  { id: 'without_po', label: 'Without PO' },
];

function normalizeVerticalKey(v) {
  return normalizeBillingVerticalKey(v);
}

function resolvePoVerticalKey(po) {
  return resolveBillingVerticalKey(po);
}

function labelVertical(key) {
  const k = normalizeVerticalKey(key);
  if (!k) return '';
  const known = {
    manpower: 'Manpower',
    training: 'Training',
    rm: 'R&M',
    mm: 'M&M',
    amc: 'AMC',
    iev: 'IEV',
    projects: 'Projects',
  };
  if (known[k]) return known[k];
  // fallback label
  return String(key)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function poBusinessDedupeKey(po) {
  if (po?.isSupplementary || po?.is_supplementary) return '';
  const num = String(po?.poWoNumber || po?.po_wo_number || '').trim().toLowerCase();
  const oc = String(po?.ocNumber || po?.oc_number || '').trim().toLowerCase();
  const site = String(po?.siteId || po?.site_id || '').trim().toLowerCase();
  if (!num || !oc) return '';
  return `${site}||${oc}||${num}`;
}

function poRowTime(po) {
  const updated = new Date(po?.updated_at || po?.updatedAt || 0).getTime();
  const created = new Date(po?.created_at || po?.createdAt || 0).getTime();
  return Math.max(Number.isFinite(updated) ? updated : 0, Number.isFinite(created) ? created : 0);
}

function withDocumentPathsFrom(winner, donor) {
  if (!winner || !donor || winner === donor) return winner;
  return {
    ...winner,
    poCopyFiles: retainStoredPoDocumentPaths(winner.poCopyFiles, donor.poCopyFiles),
    scopeOfWorkFiles: retainStoredPoDocumentPaths(winner.scopeOfWorkFiles, donor.scopeOfWorkFiles),
    penaltyClauseFiles: retainStoredPoDocumentPaths(winner.penaltyClauseFiles, donor.penaltyClauseFiles),
  };
}

function dedupeCommercialPoRows(rows) {
  const byId = new Map();
  for (const row of rows || []) {
    const id = row?.id == null ? '' : String(row.id);
    if (!id) continue;
    const prev = byId.get(id);
    byId.set(id, prev ? withDocumentPathsFrom(row, prev) : row);
  }
  const byBusiness = new Map();
  const kept = [];
  for (const row of byId.values()) {
    const key = poBusinessDedupeKey(row);
    if (!key) {
      kept.push(row);
      continue;
    }
    const prev = byBusiness.get(key);
    if (!prev) {
      byBusiness.set(key, row);
      continue;
    }
    const winner = poRowTime(row) >= poRowTime(prev) ? row : prev;
    const donor = winner === row ? prev : row;
    byBusiness.set(key, withDocumentPathsFrom(winner, donor));
  }
  return [...kept, ...byBusiness.values()];
}

/**
 * poSource: where PO/WO header rows are read and written — 'billing' (default, billing.po_wo) or
 * 'maintenance' (maintenance.po_wo, the live M&M view used by Maintenance → M&M PO Entry).
 */
export const BillingProvider = ({ children, commercialModuleScope = null, enableVerticalFilter = false, poSource = 'billing' }) => {
  const { userProfile } = useAuth();
  /** Full PO list from DB/localStorage (all modules). */
  const [commercialPOsFull, setCommercialPOsFull] = useState([]);
  const [contactHistory, setContactHistoryState] = useState({});
  const [invoicesFull, setInvoicesState] = useState([]);
  const [creditDebitNotes, setCreditDebitNotesState] = useState([]);
  const [paymentAdvice, setPaymentAdviceState] = useState({});
  const [invoiceDraft, setInvoiceDraft] = useState(null);
  const [useDb, setUseDb] = useState(null);
  const [billingError, setBillingError] = useState(null);
  const [billingVerticalFilter, setBillingVerticalFilterState] = useState('');
  const [billingPoBasisFilter, setBillingPoBasisFilterState] = useState(PO_BASIS_FILTER_ALL);

  const createInvoiceFormDraftRef = useRef(
    loadBillingFormDraftPayloadWithLegacy(
      BILLING_DRAFT_KEYS.createInvoice,
      'billing:form:create-invoice:'
    )
  );
  const addOnInvoiceFormDraftRef = useRef(
    loadBillingFormDraftPayloadWithLegacy(BILLING_DRAFT_KEYS.addOnInvoice, 'billing:form:add-on:')
  );

  const getCreateInvoiceFormDraft = useCallback(() => createInvoiceFormDraftRef.current, []);
  const setCreateInvoiceFormDraft = useCallback((payload) => {
    createInvoiceFormDraftRef.current = payload ?? null;
    if (payload) saveBillingFormDraft(BILLING_DRAFT_KEYS.createInvoice, { payload });
  }, []);
  const clearCreateInvoiceFormDraft = useCallback(() => {
    createInvoiceFormDraftRef.current = null;
    clearBillingFormDraft(BILLING_DRAFT_KEYS.createInvoice);
  }, []);

  const getAddOnInvoiceFormDraft = useCallback(() => addOnInvoiceFormDraftRef.current, []);
  const setAddOnInvoiceFormDraft = useCallback((payload) => {
    addOnInvoiceFormDraftRef.current = payload ?? null;
    if (payload) saveBillingFormDraft(BILLING_DRAFT_KEYS.addOnInvoice, { payload });
  }, []);
  const clearAddOnInvoiceFormDraft = useCallback(() => {
    addOnInvoiceFormDraftRef.current = null;
    clearBillingFormDraft(BILLING_DRAFT_KEYS.addOnInvoice);
  }, []);

  const commercialPOs = useMemo(() => {
    if (!commercialModuleScope) return commercialPOsFull;
    return commercialPOsFull.filter((p) => getCommercialPoModuleType(p) === commercialModuleScope);
  }, [commercialPOsFull, commercialModuleScope]);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(BILLING_VERTICAL_STORAGE_KEY);
      if (saved) setBillingVerticalFilterState(saved);
      const savedBasis = window.localStorage.getItem(BILLING_PO_BASIS_STORAGE_KEY);
      if (savedBasis === 'with_po' || savedBasis === 'without_po') setBillingPoBasisFilterState(savedBasis);
    } catch {
      /* ignore */
    }
  }, []);

  const setBillingVerticalFilter = useCallback((next) => {
    const v = normalizeVerticalKey(next);
    setBillingVerticalFilterState(v);
    try {
      if (!v) window.localStorage.removeItem(BILLING_VERTICAL_STORAGE_KEY);
      else window.localStorage.setItem(BILLING_VERTICAL_STORAGE_KEY, v);
    } catch {
      /* ignore */
    }
  }, []);

  const setBillingPoBasisFilter = useCallback((next) => {
    const raw = String(next || '').trim();
    const v =
      raw === 'with_po' || raw === 'without_po' ? raw : PO_BASIS_FILTER_ALL;
    setBillingPoBasisFilterState(v);
    try {
      if (!v) window.localStorage.removeItem(BILLING_PO_BASIS_STORAGE_KEY);
      else window.localStorage.setItem(BILLING_PO_BASIS_STORAGE_KEY, v);
    } catch {
      /* ignore */
    }
  }, []);

  const billingVerticalOptions = useMemo(() => {
    if (!enableVerticalFilter) {
      return BILLING_VERTICAL_LABELS.map((label) => ({
        id: normalizeVerticalKey(label),
        label,
      }));
    }
    return resolveBillingVerticalOptionsForUser({
      role: userProfile?.role,
      grantCodes: userProfile?.billing_vertical_codes || [],
      grantsReady: userProfile?.billing_vertical_grants_ready !== false,
    });
  }, [
    enableVerticalFilter,
    userProfile?.role,
    userProfile?.billing_vertical_codes,
    userProfile?.billing_vertical_grants_ready,
  ]);

  const billingVerticalAccessBlocked = useMemo(() => {
    if (!enableVerticalFilter) return false;
    if (!userProfile) return false;
    if (isBillingVerticalSuperRole(userProfile?.role)) return false;
    if (userProfile?.billing_vertical_grants_ready === false) return false;
    return (billingVerticalOptions || []).length === 0;
  }, [
    enableVerticalFilter,
    userProfile,
    userProfile?.role,
    userProfile?.billing_vertical_grants_ready,
    billingVerticalOptions,
  ]);

  // Keep selected vertical inside granted set; empty = all granted verticals.
  useEffect(() => {
    if (!enableVerticalFilter) return;
    const opts = billingVerticalOptions || [];
    if (!opts.length) {
      if (billingVerticalFilter) setBillingVerticalFilter('');
      return;
    }
    const allowed = new Set(opts.map((o) => o.id));
    if (billingVerticalFilter && !allowed.has(billingVerticalFilter)) {
      setBillingVerticalFilter('');
    }
  }, [enableVerticalFilter, billingVerticalOptions, billingVerticalFilter, setBillingVerticalFilter]);

  const commercialPOsVisible = useMemo(() => {
    if (!enableVerticalFilter) return commercialPOs;
    if (billingVerticalAccessBlocked) return [];
    const allowed = new Set((billingVerticalOptions || []).map((o) => o.id));
    let rows = commercialPOs.filter((p) => allowed.has(resolvePoVerticalKey(p)));
    if (billingVerticalFilter) {
      rows = rows.filter((p) => resolvePoVerticalKey(p) === billingVerticalFilter);
    }
    if (billingPoBasisFilter) {
      rows = rows.filter((p) => resolveBillingPoBasis(p) === billingPoBasisFilter);
    }
    return rows;
  }, [
    commercialPOs,
    billingVerticalFilter,
    billingPoBasisFilter,
    billingVerticalOptions,
    enableVerticalFilter,
    billingVerticalAccessBlocked,
  ]);

  const invoicesVisible = useMemo(() => {
    if (!enableVerticalFilter) return invoicesFull;
    if (billingVerticalAccessBlocked) return [];
    const visibleParents = new Set(commercialPOsVisible.map((p) => String(p.id)));
    const supplementaryChildIdsForVisibleParents = new Set();
    commercialPOsFull.forEach((p) => {
      if (!p?.isSupplementary) return;
      const pid = String(p?.supplementaryParentPoId || p?.supplementary_parent_po_id || '');
      if (pid && visibleParents.has(pid)) supplementaryChildIdsForVisibleParents.add(String(p.id));
    });
    return invoicesFull.filter((inv) => {
      const pid = String(inv.poId || '');
      return visibleParents.has(pid) || supplementaryChildIdsForVisibleParents.has(pid);
    });
  }, [
    invoicesFull,
    commercialPOsVisible,
    commercialPOsFull,
    billingVerticalFilter,
    enableVerticalFilter,
    billingVerticalAccessBlocked,
  ]);

  const creditDebitNotesVisible = useMemo(() => {
    if (!enableVerticalFilter) return creditDebitNotes;
    if (billingVerticalAccessBlocked) return [];
    const visibleInvoiceIds = new Set(invoicesVisible.map((inv) => String(inv.id)));
    return (creditDebitNotes || []).filter((n) => {
      const parentId = String(n.parentInvoiceId || n.parent_invoice_id || '');
      return parentId && visibleInvoiceIds.has(parentId);
    });
  }, [
    creditDebitNotes,
    invoicesVisible,
    enableVerticalFilter,
    billingVerticalAccessBlocked,
    billingVerticalFilter,
  ]);

  const paymentAdviceVisible = useMemo(() => {
    if (!enableVerticalFilter) return paymentAdvice;
    if (billingVerticalAccessBlocked) return {};
    const visibleInvoiceIds = new Set(invoicesVisible.map((inv) => String(inv.id)));
    const next = {};
    Object.entries(paymentAdvice || {}).forEach(([key, val]) => {
      if (visibleInvoiceIds.has(String(key))) next[key] = val;
    });
    return next;
  }, [
    paymentAdvice,
    invoicesVisible,
    enableVerticalFilter,
    billingVerticalAccessBlocked,
    billingVerticalFilter,
  ]);

  const loadFromDb = useCallback(async () => {
    try {
      const available = await isBillingDbAvailable();
      setUseDb(!!available);
      if (!available) {
        setBillingError('Billing DB is not available (schema/RLS). Using localStorage.');
        return false;
      }
      const fetchPos = () =>
        fetchCommercialPOs({
          moduleType: commercialModuleScope || undefined,
          moduleContext: toModuleContext(commercialModuleScope),
          poSource,
        });
      let [pos, invs, notes, pa] = await Promise.all([
        fetchPos(),
        fetchInvoices(),
        fetchCreditDebitNotes(),
        fetchPaymentAdvice(),
      ]);
      // A just-saved PO read can come back empty for this session even though the
      // rows are still in the database. Retry once before treating the list as empty.
      if (!pos.length) {
        const retryPos = await fetchPos();
        if (retryPos.length) pos = retryPos;
      }
      setCommercialPOsFull((prevAll) => {
        const prevScoped = commercialModuleScope
          ? prevAll.filter((p) => getCommercialPoModuleType(p) === commercialModuleScope)
          : prevAll;
        // An empty refresh must not wipe POs already on screen. That empty read is
        // what made the page look blank until a full reload.
        if (!pos.length && prevScoped.length > 0) {
          console.warn('PO/WO refresh returned no rows; keeping the list already on screen.');
          return prevAll;
        }
        if (!commercialModuleScope) return dedupeCommercialPoRows(pos);
        const others = prevAll.filter((p) => getCommercialPoModuleType(p) !== commercialModuleScope);
        return dedupeCommercialPoRows([...others, ...pos]);
      });
      setInvoicesState(invs);
      setCreditDebitNotesState(notes);
      setPaymentAdviceState(pa);
      if (pos.length) contactHistoryFromPOs(pos);
      setBillingError(null);
      return true;
    } catch (e) {
      console.warn('Billing DB load failed, using localStorage:', e);
      setBillingError(billingErrorMsg(e, 'Billing DB load'));
      setUseDb(false);
      return false;
    }
  }, [commercialModuleScope, poSource]);

  function contactHistoryFromPOs(pos) {
    const byPoId = {};
    (pos || []).forEach((po) => {
      if (po.id && (po.contactHistoryLog || []).length) {
        byPoId[po.id] = po.contactHistoryLog;
      }
    });
    setContactHistoryState(byPoId);
  }

  useEffect(() => {
    let mounted = true;
    (async () => {
      const ok = await loadFromDb();
      if (!mounted) return;
      if (!ok) {
        setCommercialPOsFull(commercialModuleScope ? [] : getCommercialPOs());
        setContactHistoryState(getContactHistory());
        setInvoicesState(getInvoices());
        setCreditDebitNotesState(getCreditDebitNotes());
        setPaymentAdviceState(getPaymentAdvice());
      }
    })();
    return () => { mounted = false; };
  }, [loadFromDb]);

  const billingRefreshSkipUntilRef = useRef(0);

  /** Persist one invoice to DB (or local), then reload full billing snapshot so Manage Invoices stays in sync. */
  const upsertInvoice = useCallback(
    async (inv) => {
      if (!inv) return null;
      setBillingError(null);
      billingRefreshSkipUntilRef.current = Date.now() + 1200;
      if (useDb === true) {
        const id = await saveInvoiceDb(inv);
        const [pos, invs, notes, pa] = await Promise.all([
          fetchCommercialPOs({
            moduleType: commercialModuleScope || undefined,
            moduleContext: toModuleContext(commercialModuleScope),
            poSource,
          }),
          fetchInvoices(),
          fetchCreditDebitNotes(),
          fetchPaymentAdvice(),
        ]);
        setCommercialPOsFull((prevAll) => {
          if (!commercialModuleScope) return dedupeCommercialPoRows(pos);
          const others = prevAll.filter((p) => getCommercialPoModuleType(p) !== commercialModuleScope);
          return dedupeCommercialPoRows([...others, ...pos]);
        });
        setInvoicesState(invs);
        setCreditDebitNotesState(notes);
        setPaymentAdviceState(pa);
        contactHistoryFromPOs(pos);
        return id;
      }
      setInvoicesState((prev) => {
        const id = String(inv.id || '');
        const exists = (prev || []).some((p) => String(p.id) === id);
        const next = exists
          ? (prev || []).map((p) => (String(p.id) === id ? { ...p, ...inv } : p))
          : [...(prev || []), inv];
        saveInvoicesLocal(next);
        return next;
      });
      return inv.id;
    },
    [commercialModuleScope, useDb, poSource]
  );

  /** When DB billing is active, refetch on po_wo / invoice changes (debounced). */
  const refreshDebounceRef = useRef(null);
  useEffect(() => {
    if (useDb !== true) return undefined;
    const scheduleRefresh = () => {
      if (Date.now() < billingRefreshSkipUntilRef.current) return;
      if (refreshDebounceRef.current) clearTimeout(refreshDebounceRef.current);
      refreshDebounceRef.current = setTimeout(() => {
        refreshDebounceRef.current = null;
        loadFromDb();
      }, 320);
    };
    const handleFocus = () => {
      if (navigator.onLine !== false) scheduleRefresh();
    };
    const handleOnline = () => scheduleRefresh();
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    let channel = null;
    if (isSupabaseRealtimeEnabled()) {
      channel = supabase
        .channel('billing-workflow-realtime')
        .on(
          'postgres_changes',
          { event: '*', schema: 'billing', table: 'po_wo' },
          () => scheduleRefresh()
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'billing', table: 'invoice' },
          () => scheduleRefresh()
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'billing', table: 'invoice_line_item' },
          () => scheduleRefresh()
        )
        .subscribe();
    }
    return () => {
      if (refreshDebounceRef.current) {
        clearTimeout(refreshDebounceRef.current);
        refreshDebounceRef.current = null;
      }
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      if (channel) supabase.removeChannel(channel);
    };
  }, [useDb, loadFromDb]);

  const setCommercialPOs = useCallback(
    (updater) => {
      // Deferred promise so callers can await DB persist even if React defers the updater.
      let resolvePersist;
      let rejectPersist;
      const persistPromise = new Promise((resolve, reject) => {
        resolvePersist = resolve;
        rejectPersist = reject;
      });
      let persistScheduled = false;
      setCommercialPOsFull((prevAll) => {
        const scoped = commercialModuleScope;
        const sliceForUpdater = scoped
          ? prevAll.filter((p) => getCommercialPoModuleType(p) === scoped)
          : prevAll;
        const nextSlice = typeof updater === 'function' ? updater(sliceForUpdater) : updater;
        const prevIds = new Set((sliceForUpdater || []).map((p) => String(p?.id)));
        const nextIds = new Set((nextSlice || []).map((p) => String(p?.id)));
        const removedIds = [];
        prevIds.forEach((id) => {
          if (id && !nextIds.has(id)) removedIds.push(id);
        });
        const stampedSlice = scoped
          ? (nextSlice || []).map((po) => ({
              ...po,
              moduleType: scoped,
              updateHistory: withCommercialModuleMarker(po.updateHistory, scoped),
            }))
          : nextSlice || [];
        let next;
        if (!scoped) {
          next = stampedSlice;
        } else {
          const others = prevAll.filter((p) => getCommercialPoModuleType(p) !== scoped);
          next = [...others, ...stampedSlice];
        }
        setBillingError(null);
        billingRefreshSkipUntilRef.current = Date.now() + 8000;
        const toPersist = stampedSlice.filter((po) => {
          const id = String(po?.id ?? '');
          const prev = (sliceForUpdater || []).find((p) => String(p.id) === id);
          if (!prev) return true;
          try {
            return JSON.stringify(prev) !== JSON.stringify(po);
          } catch {
            return true;
          }
        });
        // Field-ACL meta is only for the DB save path — never keep it in React state / localStorage.
        const stripAcl = (row) => {
          if (!row || typeof row !== 'object' || !('__poEntryFieldAcl' in row)) return row;
          const { __poEntryFieldAcl: _acl, ...rest } = row;
          return rest;
        };
        // File blobs must stay on toPersist for R2 upload; strip before React/local state.
        const stripFileBlobs = (row) => {
          if (!row || typeof row !== 'object') return row;
          const stripDocs = (files) =>
            (Array.isArray(files) ? files : []).map(({ file: _f, ...meta }) => meta);
          return {
            ...row,
            poCopyFiles: stripDocs(row.poCopyFiles),
            scopeOfWorkFiles: stripDocs(row.scopeOfWorkFiles),
            penaltyClauseFiles: stripDocs(row.penaltyClauseFiles),
          };
        };
        const toPersistWithFiles = (toPersist || []).map(stripAcl);
        next = dedupeCommercialPoRows((next || []).map(stripAcl).map(stripFileBlobs));
        if (!persistScheduled) {
          persistScheduled = true;
        Promise.resolve()
          .then(async () => {
            // Persist deletes first so removed rows don't reappear after realtime refresh.
            if (removedIds.length) await deleteCommercialPOsDb(removedIds, { poSource });
            // Only upsert POs that changed in the active commercial scope.
            let persistedRows = toPersistWithFiles;
            if (toPersistWithFiles.length) {
              const idRemap = await saveCommercialPOsDb(
                toPersistWithFiles,
                scoped ? { moduleContext: toModuleContext(scoped), poSource } : { poSource }
              );
              const remapByFrom = new Map(
                (Array.isArray(idRemap) ? idRemap : [])
                  .filter((row) => row?.from && row?.to)
                  .map((row) => [String(row.from), String(row.to)])
              );
              persistedRows = toPersistWithFiles.map((po) => {
                const to = remapByFrom.get(String(po.id));
                if (!to || to === String(po.id)) return po;
                return { ...stripFileBlobs(po), id: to };
              });
            }
            const reloadOk = await loadFromDb();
            // If fetch/filter lagged (or returned a partial page), keep optimistic scoped rows +
            // freshly saved rows so the list does not collapse to one PO until a full refresh.
            if (reloadOk && scoped) {
              setCommercialPOsFull((prevAllInner) => {
                const scopedRows = prevAllInner.filter(
                  (p) => getCommercialPoModuleType(p) === scoped
                );
                const scopedIds = new Set(scopedRows.map((p) => String(p.id)));
                const restoreFromOptimistic = (stampedSlice || [])
                  .filter((p) => p?.id != null && !scopedIds.has(String(p.id)))
                  .map(stripFileBlobs);
                const missingPersisted = (persistedRows || [])
                  .filter((p) => p?.id != null && !scopedIds.has(String(p.id)))
                  .map(stripFileBlobs);
                const byId = new Map();
                [...restoreFromOptimistic, ...missingPersisted].forEach((row) => {
                  byId.set(String(row.id), row);
                });
                const missing = [...byId.values()];
                if (!missing.length) return dedupeCommercialPoRows(prevAllInner);
                const others = prevAllInner.filter((p) => getCommercialPoModuleType(p) !== scoped);
                return dedupeCommercialPoRows([...others, ...scopedRows, ...missing]);
              });
            }
            // The list reload can miss a just-saved row, and the optimistic row still has the
            // file name without the path assigned during upload. Read the saved rows back so
            // Edit keeps the stored attachment path.
            const savedIds = (persistedRows || []).map((row) => row?.id).filter(Boolean);
            if (savedIds.length) {
              try {
                const freshRows = await fetchCommercialPOs({
                  ids: savedIds,
                  moduleType: scoped || undefined,
                  moduleContext: toModuleContext(scoped),
                  poSource,
                });
                if (freshRows.length) {
                  const freshIds = new Set(freshRows.map((row) => String(row.id)));
                  setCommercialPOsFull((prevAllInner) =>
                    dedupeCommercialPoRows([
                      ...prevAllInner.filter((row) => !freshIds.has(String(row.id))),
                      ...freshRows,
                    ])
                  );
                }
              } catch (refreshErr) {
                console.warn('Saved PO refresh failed:', refreshErr);
              }
            }
            billingRefreshSkipUntilRef.current = Date.now() + 1500;
            return { ok: true, persisted: toPersistWithFiles.length };
          })
          .then((result) => {
            setUseDb(true);
            resolvePersist(result);
            return result;
          })
          .catch(async (e) => {
            console.warn('Billing DB save POs failed:', e);
            // The PO row is in the database (rate lines, contacts, or documents failed), or nothing
            // was written because the session expired: stay on the database, do not switch to local data.
            if (e?.code === 'PO_SAVE_INCOMPLETE' || e?.code === 'AUTH_SESSION_EXPIRED') {
              setBillingError(e.message);
              if (e.code === 'PO_SAVE_INCOMPLETE') await loadFromDb().catch(() => false);
              rejectPersist(e);
              return;
            }
            setBillingError(e?.message || 'Could not save to database. Data saved locally.');
            setUseDb(false);
            saveCommercialPOsLocal(next);
            rejectPersist(
              e instanceof Error ? e : new Error(e?.message || 'Could not save PO to database.')
            );
          });
        }
        setContactHistoryState((byPo) => {
          const nextByPo = {};
          (next || []).forEach((po) => {
            if (po.id && Array.isArray(po.contactHistoryLog) && po.contactHistoryLog.length)
              nextByPo[po.id] = po.contactHistoryLog;
          });
          return nextByPo;
        });
        return next;
      });
      return persistPromise;
    },
    [commercialModuleScope, loadFromDb, poSource]
  );

  const setContactHistory = useCallback((updater) => {
    setContactHistoryState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (useDb !== true) saveContactHistoryLocal(next);
      return next;
    });
  }, [useDb]);

  const setInvoices = useCallback((updater) => {
    setInvoicesState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (useDb === true) {
        const prevById = new Map((prev || []).map((inv) => [String(inv?.id || ''), inv]));
        const changed = (next || []).filter((inv) => {
          const id = String(inv?.id || '');
          const old = prevById.get(id);
          if (!old) return true;
          return (
            String(old.updated_at || old.updatedAt || '') !== String(inv.updated_at || inv.updatedAt || '') ||
            String(old.taxInvoiceNumber || old.tax_invoice_number || '') !== String(inv.taxInvoiceNumber || inv.tax_invoice_number || '') ||
            Number(old.totalAmount || 0) !== Number(inv.totalAmount || 0) ||
            String(old.digitalSignatureDataUrl || old.digital_signature_data_url || '') !==
              String(inv.digitalSignatureDataUrl || inv.digital_signature_data_url || '') ||
            String(old.e_invoice_irn || old.eInvoiceIrn || '') !==
              String(inv.e_invoice_irn || inv.eInvoiceIrn || '') ||
            String(old.e_invoice_ack_no || old.eInvoiceAckNo || '') !==
              String(inv.e_invoice_ack_no || inv.eInvoiceAckNo || '') ||
            String(old.e_invoice_ack_dt || old.eInvoiceAckDt || '') !==
              String(inv.e_invoice_ack_dt || inv.eInvoiceAckDt || '') ||
            String(old.e_invoice_signed_qr || old.eInvoiceSignedQr || '') !==
              String(inv.e_invoice_signed_qr || inv.eInvoiceSignedQr || '')
          );
        });
        const persist = changed.length
          ? Promise.all(changed.map((inv) => saveInvoiceDb(inv)))
          : saveInvoicesDb(next);
        persist.catch((e) => {
          console.warn('Billing DB save invoices failed:', e);
          setBillingError(e?.message || 'Could not save invoices to database. Data saved locally.');
          setUseDb(false);
          saveInvoicesLocal(next);
        });
      } else {
        saveInvoicesLocal(next);
      }
      return next;
    });
  }, [useDb]);

  const setCreditDebitNotes = useCallback((updater) => {
    setCreditDebitNotesState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (useDb === true) {
        saveCreditDebitNotesDb(next).catch((e) => console.warn('Billing DB save credit/debit notes failed:', e));
      } else {
        saveCreditDebitNotesLocal(next);
      }
      return next;
    });
  }, [useDb]);

  const setPaymentAdvice = useCallback((updater) => {
    setPaymentAdviceState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (useDb === true) {
        savePaymentAdviceDb(next).catch((e) => console.warn('Billing DB save payment advice failed:', e));
      } else {
        savePaymentAdviceLocal(next);
      }
      return next;
    });
  }, [useDb]);

  const value = {
    commercialPOs: commercialPOsVisible,
    commercialPOsAllModules: commercialPOsFull,
    setCommercialPOs,
    contactHistory,
    setContactHistory,
    invoices: invoicesVisible,
    invoicesAll: invoicesFull,
    setInvoices,
    creditDebitNotes: creditDebitNotesVisible,
    setCreditDebitNotes,
    paymentAdvice: paymentAdviceVisible,
    setPaymentAdvice,
    invoiceDraft,
    setInvoiceDraft,
    getCreateInvoiceFormDraft,
    setCreateInvoiceFormDraft,
    clearCreateInvoiceFormDraft,
    getAddOnInvoiceFormDraft,
    setAddOnInvoiceFormDraft,
    clearAddOnInvoiceFormDraft,
    billingVerticalFilter,
    setBillingVerticalFilter,
    billingVerticalOptions,
    billingVerticalAccessBlocked,
    billingVerticalGrantsReady: userProfile?.billing_vertical_grants_ready !== false,
    billingPoBasisFilter,
    setBillingPoBasisFilter,
    billingPoBasisOptions: BILLING_PO_BASIS_OPTIONS,
    enableVerticalFilter,
    useBillingDb: !!useDb,
    billingError,
    clearBillingError: () => setBillingError(null),
    refreshBilling: loadFromDb,
    upsertInvoice,
    wopoList: commercialPOsVisible,
    setWopoList: setCommercialPOs,
    bills: invoicesVisible,
    setBills: setInvoices,
    billingHistory: [],
    setBillingHistory: () => {},
    billingAlerts: [],
    setBillingAlerts: () => {},
  };

  return <BillingContext.Provider value={value}>{children}</BillingContext.Provider>;
};

export const useBilling = () => {
  const ctx = useContext(BillingContext);
  if (ctx?.__missingProvider) {
    // eslint-disable-next-line no-console
    console.warn('useBilling used outside BillingProvider');
  }
  return ctx;
};

export default BillingContext;
