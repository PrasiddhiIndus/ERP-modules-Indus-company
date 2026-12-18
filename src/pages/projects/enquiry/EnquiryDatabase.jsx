import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, Download, LayoutDashboard, Loader2, Pencil, Plus, RefreshCw, Search, Send, Trash2, X } from 'lucide-react';
import {
  flattenEnquiryRow,
  getEnquiryFieldValue,
  packEnquiryUpdate,
  projectsErrorMsg,
  projectsTable,
} from '../../../services/projectsApi';
import { formatDateDdMmYyyy, normalizeToIsoDate } from '../../../utils/dateDisplay';
import EnquiryExportModal from './EnquiryExportModal';
import {
  ACTIONS_COLUMN_WIDTH,
  DAYS_LEFT_COLUMN_WIDTH,
  displayTableCellValue,
  exportEnquiryDatabaseCsv,
  getEnquiryTableWidth,
  getTableColumnLayout,
  isCompactTableColumn,
  isTableColumnLeftAligned,
} from './enquiryDatabaseExport';
import EnquiryImportPanel from './EnquiryImportPanel';
import { getRowStatusValue, getStatusBg, getStatusRank, STATUS_LEGEND } from './enquiryStatusStyles';
import { useEnquiryFieldDefinitions } from './useEnquiryFieldDefinitions';
import { useProjectsEnquiryDropdowns } from './useProjectsEnquiryDropdowns';
import EnquiryFieldInput from './EnquiryFieldInput';
import EnquiryEntry from './EnquiryEntry';
import EnquiryDeletionRequests from './EnquiryDeletionRequests';
import EnquiryEditRequests from './EnquiryEditRequests';
import EnquiryChangeHistory from './EnquiryChangeHistory';
import { deletionErrorMessage, listPendingDeletionRequests, requestEnquiryDeletion } from './enquiryDeletionApi';
import {
  POST_SAVE_EDITABLE_KEYS,
  applyEnquiryCompleted,
  applyEnquiryProgress,
  applyCompletedDateRule,
  enquiryHasPriorCompletion,
  diffEnquiryFields,
  editErrorMessage,
  enquiryEditSaveMode,
  syncCompletedDateForStatus,
  enquiryPrimaryActionLabel,
  enquiryPrimaryActionSendsForL1,
  listPendingEditRequests,
  REGRET_REASON_FIELD,
  REGRET_REASON_KEY,
  regretReasonMissing,
  requestEnquiryEdit,
  withCompletedStatusForDirectApply,
} from './enquiryEditApi';
import { isEnquiryAdmin, isEnquiryApprover } from './enquiryRoles';
import { loadLocalDraft, readFormOpenFlag, setFormOpenFlag } from './enquiryDraftStore';
import { isProjectsEnquiryViewOnly } from '../../../config/roles';
import { useAuth } from '../../../contexts/AuthContext';
import { Modal } from '../../../components/erpUi';
import {
  daysLeftBadge,
  orderAssignmentFields,
  RECEIPT_DATE_KEY,
  TARGET_BASIS_KEY,
  withAutoTargetDate,
  getDaysLeft,
  isClosedRow,
  isCompletedStatus,
  isOrderLostStatus,
  isRegretStatus,
  startOfToday,
} from './enquiryDeadlines';
import { confirmDialog } from "../../../lib/dialog";

const DAYS_LEFT_KEY = '__days_left';

const inputCls =
  'w-full min-h-[42px] py-2.5 px-3 border border-gray-300 rounded-lg text-sm text-gray-900 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500';

function SortIndicator({ fieldKey, sortConfig }) {
  const active = sortConfig.key === fieldKey;
  return (
    <span className="inline-flex items-center gap-0.5 ml-1 text-[10px] align-middle">
      <span style={{ color: active && sortConfig.dir === 'asc' ? 'var(--success-text)' : 'var(--border-strong)' }}>▲</span>
      <span style={{ color: active && sortConfig.dir === 'desc' ? 'var(--critical-text)' : 'var(--border-strong)' }}>▼</span>
    </span>
  );
}

export default function EnquiryDatabase() {
  const location = useLocation();
  const navigate = useNavigate();
  const dashboardView = location.state?.dashboardView || null;
  const dashboardIds = useMemo(
    () => (Array.isArray(dashboardView?.ids) ? new Set(dashboardView.ids) : null),
    [dashboardView]
  );
  const clearDashboardView = () => navigate(location.pathname, { replace: true, state: null });
  const { user, userProfile } = useAuth();
  const userId = user?.id || null;
  // Reopen Add Enquiry after a refresh / module switch if the user left it open.
  const [addOpen, setAddOpen] = useState(
    () => Boolean(location.state?.openAddEnquiry) || readFormOpenFlag(userId)
  );
  const [savedNotice, setSavedNotice] = useState('');
  const canApproveEdits = isEnquiryApprover(userProfile);
  const canSaveRegretDirectly = isEnquiryAdmin(userProfile);
  // View-only access (User Management): read records; L1 keeps Approve / Reject on requests.
  const viewOnly = isProjectsEnquiryViewOnly(userProfile);
  const canDeleteDirectly = canApproveEdits;
  const [deletionRequests, setDeletionRequests] = useState([]);
  const [editRequests, setEditRequests] = useState([]);
  const [deleteAsk, setDeleteAsk] = useState(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const { fields, databaseFields, loading: fieldsLoading, error: fieldsError } = useEnquiryFieldDefinitions();
  const { valuesForKindKey, valuesForKindId } = useProjectsEnquiryDropdowns();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortConfig, setSortConfig] = useState({ key: 'serial_number', dir: 'desc' });
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [previouslyCompleted, setPreviouslyCompleted] = useState(false);
  const [reopenedInEdit, setReopenedInEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  /** All enquiry fields for the edit panel; only POST_SAVE_EDITABLE_KEYS stay writable. */
  const editPanelFields = useMemo(
    () => orderAssignmentFields(databaseFields.filter((f) => f.field_key !== 'serial_number')),
    [databaseFields]
  );
  const postSaveEditable = useMemo(() => new Set(POST_SAVE_EDITABLE_KEYS), []);
  const diffFields = useMemo(() => [...databaseFields, REGRET_REASON_FIELD], [databaseFields]);
  const hasTargetColumn = useMemo(
    () => databaseFields.some((f) => f.field_key === 'target_date'),
    [databaseFields]
  );

  const fetchRows = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data, error: e } = await projectsTable('enquiries')
        .select('id, serial_number, data, created_at, updated_at')
        .order('serial_number', { ascending: false });
      if (e) throw e;
      setRows(data || []);
    } catch (err) {
      setError(projectsErrorMsg(err, 'Load enquiries'));
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchDeletionRequests = useCallback(async () => {
    setDeletionRequests(await listPendingDeletionRequests());
  }, []);

  const fetchEditRequests = useCallback(async () => {
    setEditRequests(await listPendingEditRequests());
  }, []);

  useEffect(() => { fetchRows(); }, [fetchRows]);
  useEffect(() => { fetchDeletionRequests(); }, [fetchDeletionRequests]);
  useEffect(() => { fetchEditRequests(); }, [fetchEditRequests]);

  const pendingDeletionIds = useMemo(
    () => new Set(deletionRequests.map((r) => r.enquiry_id).filter(Boolean)),
    [deletionRequests]
  );
  const pendingEditByEnquiryId = useMemo(() => {
    const map = new Map();
    for (const req of editRequests) {
      if (req.enquiry_id) map.set(req.enquiry_id, req);
    }
    return map;
  }, [editRequests]);
  const serialById = useMemo(() => new Map(rows.map((r) => [r.id, r.serial_number])), [rows]);
  const rowsById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const deletionApprovals = useMemo(
    () =>
      deletionRequests.filter(
        (req) => canSaveRegretDirectly || String(req.requested_by || '') !== String(userId || '')
      ),
    [deletionRequests, canSaveRegretDirectly, userId]
  );

  useEffect(() => {
    if (location.state?.openAddEnquiry) setAddOpen(true);
  }, [location.state]);

  // Session user can arrive after first render — reopen the form if it was left open.
  useEffect(() => {
    if (userId && readFormOpenFlag(userId)) setAddOpen(true);
  }, [userId]);

  const openAdd = useCallback(() => {
    setSavedNotice('');
    setAddOpen(true);
    setFormOpenFlag(userId, true);
  }, [userId]);

  useEffect(() => {
    if (addOpen && !viewOnly) setFormOpenFlag(userId, true);
  }, [addOpen, viewOnly, userId]);

  const hasEnquiryDraft = useMemo(() => {
    if (addOpen || !userId) return false;
    const draft = loadLocalDraft(userId);
    return Boolean(draft && Object.values(draft.form || {}).some((v) => v != null && String(v).trim() !== ''));
  }, [addOpen, userId]);

  const closeAdd = useCallback(() => {
    setAddOpen(false);
    setFormOpenFlag(userId, false);
    if (location.state?.openAddEnquiry) navigate(location.pathname, { replace: true, state: null });
  }, [location.pathname, location.state, navigate, userId]);

  const handleEnquirySaved = useCallback(
    (saved) => {
      closeAdd();
      setSavedNotice(
        saved?.notice ||
          (saved?.serial_number ? `Enquiry #${saved.serial_number} saved.` : 'Enquiry saved.')
      );
      Promise.all([fetchRows(), saved?.datesPendingL1 ? fetchEditRequests() : Promise.resolve()]);
    },
    [closeAdd, fetchRows, fetchEditRequests]
  );

  const toggleSort = (key) => {
    setSortConfig((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'desc' }
    );
  };

  const sortedFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = rows;

    if (dashboardIds) {
      list = list.filter((row) => dashboardIds.has(row.id));
    }

    if (q) {
      list = list.filter((row) => {
        const flat = flattenEnquiryRow(row);
        return Object.values(flat).some((v) => v != null && String(v).toLowerCase().includes(q));
      });
    }

    if (statusFilter) {
      list = list.filter((row) =>
        String(getRowStatusValue(row)).toLowerCase() === statusFilter.toLowerCase()
      );
    }

    const dir = sortConfig.dir === 'asc' ? 1 : -1;
    const rankOf = (row) => getStatusRank(getRowStatusValue(row));
    const serialNum = (row) => {
      const n = Number(row?.serial_number);
      return Number.isFinite(n) ? n : 0;
    };
    if (sortConfig.key === 'current_status') {
      // First click (desc) keeps Not Started on top; the other direction puts Completed first.
      return [...list].sort((a, b) => (rankOf(a) - rankOf(b)) * -dir || serialNum(b) - serialNum(a));
    }
    // Serial Number: pure numeric order (do not group by status first).
    if (sortConfig.key === 'serial_number') {
      return [...list].sort((a, b) => (serialNum(a) - serialNum(b)) * dir);
    }
    if (sortConfig.key === DAYS_LEFT_KEY) {
      const today = startOfToday();
      return [...list].sort((a, b) => {
        const da = isClosedRow(a) ? null : getDaysLeft(a, today);
        const db = isClosedRow(b) ? null : getDaysLeft(b, today);
        if (da == null && db == null) return serialNum(b) - serialNum(a);
        if (da == null) return 1;
        if (db == null) return -1;
        return (da - db) * dir || serialNum(b) - serialNum(a);
      });
    }
    const compare = (a, b) => {
      let av, bv;
      if (sortConfig.key === 'created_at') {
        av = a.created_at ?? '';
        bv = b.created_at ?? '';
      } else {
        const col = databaseFields.find((f) => f.field_key === sortConfig.key);
        const rawA = getEnquiryFieldValue(a, sortConfig.key);
        const rawB = getEnquiryFieldValue(b, sortConfig.key);
        if (col?.field_type === 'date') {
          av = normalizeToIsoDate(rawA) || '';
          bv = normalizeToIsoDate(rawB) || '';
        } else {
          av = String(rawA ?? '').toLowerCase();
          bv = String(rawB ?? '').toLowerCase();
        }
      }
      return av < bv ? -dir : av > bv ? dir : 0;
    };
    return [...list].sort((a, b) => rankOf(a) - rankOf(b) || compare(a, b) || serialNum(b) - serialNum(a));
  }, [rows, search, statusFilter, sortConfig, databaseFields, dashboardIds]);

  const startEdit = (row) => {
    if (viewOnly) return;
    const flat = flattenEnquiryRow(row);
    for (const f of databaseFields) {
      if (f.field_type === 'date' && flat[f.field_key]) {
        const iso = normalizeToIsoDate(flat[f.field_key]);
        if (iso) flat[f.field_key] = iso;
      }
    }
    setEditingId(row.id);
    setEditDraft(flat);
    setPreviouslyCompleted(
      isCompletedStatus(flat.current_status) || Boolean(String(flat.completed_on || '').trim())
    );
    setReopenedInEdit(false);
    enquiryHasPriorCompletion(row.id, row.data || flat).then((prior) => {
      setPreviouslyCompleted(Boolean(prior));
    });
  };
  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft(null);
    setPreviouslyCompleted(false);
    setReopenedInEdit(false);
  };

  const saveEdit = async () => {
    if (!editDraft?.id) return;
    setSaving(true);
    setError('');
    try {
      const original = rows.find((r) => r.id === editDraft.id);
      const packed = packEnquiryUpdate(editDraft, databaseFields);
      const data = applyCompletedDateRule(packed.data, original?.data || {}, { reopened: reopenedInEdit });
      const lockedAssignedOn = getEnquiryFieldValue(original, TARGET_BASIS_KEY);
      if (lockedAssignedOn) data[TARGET_BASIS_KEY] = lockedAssignedOn;
      const lockedReceipt = getEnquiryFieldValue(original, RECEIPT_DATE_KEY);
      if (lockedReceipt) data[RECEIPT_DATE_KEY] = lockedReceipt;

      if (regretReasonMissing(data)) {
        setError('Reason is required when Current Status is Regret.');
        return;
      }
      const changes = diffEnquiryFields(original?.data || {}, data, diffFields);
      if (!changes.length) {
        setSavedNotice('No changes to save.');
        cancelEdit();
        return;
      }

      const regretNeedsL1 =
        isRegretStatus(data.current_status) &&
        !isRegretStatus(original?.data?.current_status) &&
        !canSaveRegretDirectly;
      if (canApproveEdits && !regretNeedsL1) {
        const { error: e } = await projectsTable('enquiries').update({ data }).eq('id', editDraft.id);
        if (e) throw e;
        setSavedNotice(
          isCompletedStatus(data.current_status)
            ? `Enquiry #${editDraft.serial_number} marked Completed.`
            : isRegretStatus(data.current_status)
              ? `Enquiry #${editDraft.serial_number} marked Regret.`
              : `Enquiry #${editDraft.serial_number} updated.`
        );
        await Promise.all([fetchRows(), fetchEditRequests()]);
        cancelEdit();
        return;
      }

      // Non-managers: status/remarks on open enquiries apply now.
      // Any Target Date / Completed Date change, Regret, Order Lost → L1 (live row unchanged).
      const mode = enquiryEditSaveMode(changes, data, { previouslyCompleted, reopened: reopenedInEdit });
      if (mode === 'progress') {
        await applyEnquiryProgress(editDraft.id, data);
        setSavedNotice(`Enquiry #${editDraft.serial_number} updated.`);
        await fetchRows();
        cancelEdit();
        return;
      }
      if (mode === 'completed') {
        await applyEnquiryCompleted(editDraft.id, withCompletedStatusForDirectApply(data));
        setSavedNotice(
          `Enquiry #${editDraft.serial_number} marked Completed. Projects team will see a notification.`
        );
        await fetchRows();
        cancelEdit();
        return;
      }

      await requestEnquiryEdit(
        editDraft.id,
        data,
        isRegretStatus(data.current_status) ? String(data[REGRET_REASON_KEY] || '').trim() || null : null
      );
      setSavedNotice(
        mode === 'regret' || isRegretStatus(data.current_status)
          ? `Regret for enquiry #${editDraft.serial_number} sent for L1 approval.`
          : isOrderLostStatus(data.current_status)
            ? `Order Lost for enquiry #${editDraft.serial_number} sent for L1 approval.`
            : reopenedInEdit
              ? `Status change for enquiry #${editDraft.serial_number} sent for L1 approval. Existing values stay until approved.`
              : mode === 'l1'
                ? `Date changes for enquiry #${editDraft.serial_number} sent for L1 approval. Existing values stay until approved.`
                : `Changes to enquiry #${editDraft.serial_number} sent for L1 approval.`
      );
      await fetchEditRequests();
      cancelEdit();
    } catch (err) {
      setError(editErrorMessage(err, projectsErrorMsg(err, 'Update enquiry')));
    } finally {
      setSaving(false);
    }
  };

  const deleteRow = async (row) => {
    if (viewOnly) return;
    if (!canDeleteDirectly) {
      setDeleteReason('');
      setDeleteAsk(row);
      return;
    }
    if (!(await confirmDialog({ title: "Delete enquiry record", message: 'Delete this enquiry record?', confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      const { error: e } = await projectsTable('enquiries').delete().eq('id', row.id);
      if (e) throw e;
      await Promise.all([fetchRows(), fetchDeletionRequests()]);
    } catch (err) {
      setError(projectsErrorMsg(err, 'Delete enquiry'));
    }
  };

  const submitDeletionRequest = async () => {
    if (!deleteAsk) return;
    setDeleteBusy(true);
    try {
      await requestEnquiryDeletion(deleteAsk.id, deleteReason.trim());
      setSavedNotice(`Deletion of enquiry #${deleteAsk.serial_number} sent to your L1 manager for approval.`);
      setDeleteAsk(null);
      await fetchDeletionRequests();
    } catch (err) {
      setError(deletionErrorMessage(err, 'Could not send the deletion request. Please try again.'));
      setDeleteAsk(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleDeletionDecided = async (message) => {
    setSavedNotice(message);
    await Promise.all([fetchRows(), fetchDeletionRequests()]);
  };

  const handleEditDecided = async (message) => {
    setSavedNotice(message);
    await Promise.all([fetchRows(), fetchEditRequests()]);
  };

  const handleExport = (selectedKeys) => {
    exportEnquiryDatabaseCsv(
      sortedFiltered,
      databaseFields,
      selectedKeys,
      `projects-enquiry-database-${formatDateDdMmYyyy(new Date()).replace(/\//g, '-')}.csv`
    );
  };

  const tableLoading = loading || fieldsLoading;
  const today = startOfToday();
  const editingRow = editingId ? rows.find((r) => r.id === editingId) : null;
  const savedAssignedOn = editingRow ? getEnquiryFieldValue(editingRow, TARGET_BASIS_KEY) : '';
  const savedReceiptDate = editingRow ? getEnquiryFieldValue(editingRow, RECEIPT_DATE_KEY) : '';
  /** How a non-manager save will be treated for the current draft. */
  const draftSaveMode = useMemo(() => {
    if (!editDraft || !editingRow) return 'direct';
    const regretNeedsL1 =
      isRegretStatus(editDraft.current_status) &&
      !isRegretStatus(getEnquiryFieldValue(editingRow, 'current_status')) &&
      !canSaveRegretDirectly;
    if (canApproveEdits && !regretNeedsL1) return 'direct';
    const packed = packEnquiryUpdate(editDraft, databaseFields);
    const data = applyCompletedDateRule(packed.data, editingRow.data || {}, { reopened: reopenedInEdit });
    const lockedAssignedOn = getEnquiryFieldValue(editingRow, TARGET_BASIS_KEY);
    if (lockedAssignedOn) data[TARGET_BASIS_KEY] = lockedAssignedOn;
    const lockedReceipt = getEnquiryFieldValue(editingRow, RECEIPT_DATE_KEY);
    if (lockedReceipt) data[RECEIPT_DATE_KEY] = lockedReceipt;
    const changes = diffEnquiryFields(editingRow.data || {}, data, diffFields);
    return enquiryEditSaveMode(changes, data, { previouslyCompleted, reopened: reopenedInEdit });
  }, [editDraft, editingRow, databaseFields, diffFields, canApproveEdits, canSaveRegretDirectly, previouslyCompleted, reopenedInEdit]);

  const editCanApproveDirectly =
    draftSaveMode === 'regret' ? canSaveRegretDirectly : canApproveEdits;
  const editSendsForL1 = enquiryPrimaryActionSendsForL1(draftSaveMode, editCanApproveDirectly);
  const editPrimaryLabel = enquiryPrimaryActionLabel(draftSaveMode, {
    saving,
    canApprove: editCanApproveDirectly,
  });

  const showEditRequests = canApproveEdits || editRequests.length > 0;

  if (addOpen && !viewOnly) {
    return (
      <div className="p-4 sm:p-6">
        <EnquiryEntry onSaved={handleEnquirySaved} onClose={closeAdd} />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6">
      {(error || fieldsError) && (
        <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error || fieldsError}
        </div>
      )}

      {showEditRequests && (
        <EnquiryEditRequests
          requests={editRequests}
          serialById={serialById}
          onDecided={handleEditDecided}
        />
      )}

      {deletionApprovals.length > 0 && (
        <EnquiryDeletionRequests
          requests={deletionApprovals}
          serialById={serialById}
          rowsById={rowsById}
          onDecided={handleDeletionDecided}
        />
      )}

      <Modal
        open={Boolean(deleteAsk)}
        title={`Request deletion of enquiry #${deleteAsk?.serial_number ?? ''}`}
        onClose={() => !deleteBusy && setDeleteAsk(null)}
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={deleteBusy}
              onClick={() => setDeleteAsk(null)}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleteBusy}
              onClick={submitDeletionRequest}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {deleteBusy && <Loader2 className="h-4 w-4 animate-spin" />}
              Send for approval
            </button>
          </div>
        }
      >
        <p className="mb-3 text-gray-700">
          Your L1 manager must approve before this enquiry is deleted. It stays in the list until then.
        </p>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-gray-600">Reason (optional)</span>
          <textarea
            rows={3}
            value={deleteReason}
            onChange={(e) => setDeleteReason(e.target.value)}
            className={inputCls}
            placeholder="e.g. Duplicate entry"
          />
        </label>
      </Modal>

      {viewOnly ? (
        <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
          You have view-only access to Enquiry Master. You can view records but not add, edit, import or delete them.
          {canApproveEdits ? ' You can still approve or reject requests sent to you.' : ''}
        </div>
      ) : (
        <EnquiryImportPanel
          databaseFields={databaseFields}
          allFields={fields}
          onImported={fetchRows}
          onError={setError}
        />
      )}

      {/* Status legend */}
      <div className="flex flex-wrap items-center gap-3 mb-3 px-0.5">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">STATUS COLORS</span>
        {STATUS_LEGEND.map((item) => (
          <span key={item.status} className="inline-flex items-center gap-1.5 text-xs text-gray-700">
            <span
              className="inline-block h-3.5 w-7 rounded-sm border border-black/10"
              style={{ background: item.bg }}
            />
            {item.label}
          </span>
        ))}
      </div>

      {/* Filters + sort bar — same style as POEntry */}
      <div className="flex flex-wrap gap-2 mb-3">
        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            type="search"
            placeholder="Search enquiries…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${inputCls} pl-9`}
          />
        </div>

        <div className="shrink-0 w-44">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={inputCls}
          >
            <option value="">All status</option>
            {STATUS_LEGEND.map((s) => (
              <option key={s.status} value={s.status}>{s.label}</option>
            ))}
          </select>
        </div>

        <div className="shrink-0 w-44">
          <select
            value={sortConfig.key}
            onChange={(e) => setSortConfig((prev) => ({ ...prev, key: e.target.value }))}
            className={inputCls}
          >
            <option value="serial_number">Last created</option>
            <option value="created_at">Date added</option>
            <option value="enquiry_receipt_date">Receipt date</option>
            <option value="client_name">Client name</option>
            <option value="assigned_to_person">Assigned to</option>
            <option value="target_date">Target date</option>
            <option value={DAYS_LEFT_KEY}>Days left</option>
            <option value="current_status">Status</option>
            <option value="priority">Priority</option>
          </select>
        </div>

        <div className="shrink-0 w-36">
          <select
            value={sortConfig.dir}
            onChange={(e) => setSortConfig((prev) => ({ ...prev, dir: e.target.value }))}
            className={inputCls}
          >
            <option value="desc">Descending</option>
            <option value="asc">Ascending</option>
          </select>
        </div>

        <div className="flex gap-2 ml-auto">
          {!viewOnly && (
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 shadow-sm"
          >
            <Plus className="h-4 w-4" />
            {hasEnquiryDraft ? 'Add Enquiry · Resume draft' : 'Add Enquiry'}
          </button>
          )}
          <button
            type="button"
            onClick={fetchRows}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white hover:bg-gray-50"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            disabled={!sortedFiltered.length || !databaseFields.length}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </button>
        </div>
      </div>

      {savedNotice && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{savedNotice}</span>
          <button
            type="button"
            onClick={() => setSavedNotice('')}
            className="ml-auto p-1 rounded hover:bg-emerald-100"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {dashboardView && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
          <LayoutDashboard className="h-4 w-4 shrink-0" />
          <span>
            Showing <strong>{dashboardView.label}</strong> enquiries from the dashboard
            {dashboardIds ? ` (${dashboardIds.size})` : ''}
          </span>
          <button
            type="button"
            onClick={clearDashboardView}
            className="ml-auto inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-xs font-medium text-blue-700 border border-blue-200 hover:bg-blue-100"
          >
            <X className="h-3 w-3" />
            Show all enquiries
          </button>
        </div>
      )}

      <EnquiryExportModal
        open={exportOpen}
        databaseFields={databaseFields}
        onClose={() => setExportOpen(false)}
        onExport={handleExport}
      />

      {/* Edit panel */}
      {editingId && editDraft && !viewOnly && (
        <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50/50 p-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-semibold text-gray-900">Editing serial #{editDraft.serial_number}</h3>
              {draftSaveMode !== 'none' && draftSaveMode !== 'direct' && (
                <p className="mt-0.5 text-[11px] text-amber-800">
                  {draftSaveMode === 'progress'
                    ? 'Not Started and Work in Progress (status and remarks) save immediately. Target Date and Completed Date changes need L1 approval.'
                      : draftSaveMode === 'completed'
                      ? 'Completed status submits now (no L1). Completed Date is set to today. Projects team will be notified.'
                      : draftSaveMode === 'regret'
                        ? 'Regret is sent to your L1 manager for approval before it applies.'
                        : isOrderLostStatus(editDraft.current_status)
                          ? 'Order Lost is sent to your L1 manager for approval before it applies.'
                          : reopenedInEdit
                          ? 'Changing status on a completed enquiry clears Completed Date and is sent to your L1 manager for approval.'
                          : 'Target Date and Completed Date changes are sent to your L1 manager for approval before they apply'}
                  {draftSaveMode !== 'progress' &&
                  draftSaveMode !== 'completed' &&
                  pendingEditByEnquiryId.has(editingId)
                    ? ' (replaces the pending request)'
                    : draftSaveMode === 'l1' || draftSaveMode === 'regret'
                      ? '.'
                      : ''}
                </p>
              )}
              <p className="mt-0.5 text-[11px] text-gray-600">
                All details are shown. Only Target Date, Current Status, and Remarks can be changed. Completed Date is set automatically. Reason is required when Current Status is Regret.
              </p>
            </div>
            <button type="button" onClick={cancelEdit} className="p-1 rounded hover:bg-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[40vh] overflow-y-auto pr-1">
            {editPanelFields.map((field) => {
              const locked =
                field.read_only ||
                !postSaveEditable.has(field.field_key) ||
                field.field_key === 'completed_on' ||
                (field.field_key === TARGET_BASIS_KEY && Boolean(savedAssignedOn)) ||
                (field.field_key === RECEIPT_DATE_KEY && Boolean(savedReceiptDate));
              return (
                <label key={field.id} className="text-xs">
                  <span className="font-medium text-gray-600">{field.label}</span>
                  <div className="mt-1">
                    <EnquiryFieldInput
                      field={locked ? { ...field, read_only: true } : field}
                      value={editDraft[field.field_key]}
                      onChange={(v) => {
                        if (locked) return;
                        const savedCompleted = isCompletedStatus(
                          getEnquiryFieldValue(editingRow, 'current_status')
                        );
                        const inReopenSession =
                          reopenedInEdit ||
                          (savedCompleted && !isCompletedStatus(editDraft.current_status));
                        const leavingCompleted =
                          field.field_key === 'current_status' &&
                          savedCompleted &&
                          !isCompletedStatus(v);
                        if (leavingCompleted) setReopenedInEdit(true);
                        setEditDraft((prev) => {
                          const next = { ...prev, [field.field_key]: v };
                          if (leavingCompleted || (inReopenSession && field.field_key === 'current_status')) {
                            // Clear immediately and keep it cleared until save or submit.
                            next.completed_on = '';
                          } else if (field.field_key === 'current_status' && isCompletedStatus(v)) {
                            next.completed_on = syncCompletedDateForStatus({
                              status: v,
                              previousStatus: getEnquiryFieldValue(editingRow, 'current_status'),
                              previousCompletedOn: getEnquiryFieldValue(editingRow, 'completed_on'),
                            });
                          }
                          return field.field_key === TARGET_BASIS_KEY ? withAutoTargetDate(next) : next;
                        });
                      }}
                      valuesForKindKey={valuesForKindKey}
                      valuesForKindId={valuesForKindId}
                      className={`w-full min-w-[8rem] px-2 py-1.5 text-xs border border-gray-200 rounded-md ${
                        locked ? 'bg-gray-100 text-gray-600 cursor-not-allowed' : 'bg-white'
                      }`}
                    />
                  </div>
                  {locked && (field.field_key === 'completed_on' || postSaveEditable.has(field.field_key)) && (
                    <p className="mt-0.5 text-[10px] text-gray-500">
                      {field.field_key === 'completed_on'
                        ? 'Set automatically from Current Status'
                        : 'Locked after it was saved'}
                    </p>
                  )}
                  {!locked && field.field_key === 'target_date' && !canApproveEdits && (
                    <p className="mt-0.5 text-[10px] text-amber-800">
                      Changing Target Date sends it for L1 approval — the live enquiry keeps the current date until approved.
                    </p>
                  )}
                  {field.field_key === 'completed_on' && !canApproveEdits && (
                    <p className="mt-0.5 text-[10px] text-amber-800">
                      {previouslyCompleted
                        ? 'Completing this enquiry again sets Completed Date to today and sends it for L1 approval.'
                        : 'Completing this enquiry sets Completed Date to today and submits directly.'}
                    </p>
                  )}
                </label>
              );
            })}
            {isRegretStatus(editDraft.current_status) && (
              <label className="text-xs sm:col-span-2 lg:col-span-3">
                <span className="font-medium text-gray-600">
                  Reason <span className="text-red-500">*</span>
                </span>
                <textarea
                  rows={3}
                  className="mt-1 w-full px-2 py-1.5 text-xs border border-gray-200 rounded-md bg-white"
                  value={editDraft[REGRET_REASON_KEY] || ''}
                  onChange={(e) =>
                    setEditDraft((prev) => ({ ...prev, [REGRET_REASON_KEY]: e.target.value }))
                  }
                />
                <p className="mt-0.5 text-[10px] text-amber-800">
                  Required for Regret. This reason is sent with the L1 approval request and saved on the enquiry.
                </p>
              </label>
            )}
          </div>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={saveEdit}
              disabled={saving}
              title={
                editSendsForL1 && draftSaveMode === 'l1'
                  ? isOrderLostStatus(editDraft.current_status)
                    ? 'Order Lost — sent to your L1 manager for approval'
                    : 'Target Date / Completed Date changes — sent to your L1 manager for approval'
                  : undefined
              }
              className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white rounded-lg disabled:opacity-60 ${
                editSendsForL1 ? 'bg-amber-600 hover:bg-amber-700' : 'bg-blue-600 hover:bg-blue-700'
              }`}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : editSendsForL1 ? (
                <Send className="h-4 w-4" />
              ) : null}
              {editPrimaryLabel}
            </button>
            <button type="button" onClick={cancelEdit} className="px-4 py-2 text-sm border border-gray-200 rounded-lg">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Table — same outer wrapper as POEntry */}
      <div className="rounded-xl border border-gray-300 overflow-hidden bg-info-soft">
        <div className="p-2">
          <div className="bg-white rounded-lg overflow-hidden">
            {tableLoading ? (
              <div className="p-12 flex justify-center text-gray-400">
                <Loader2 className="h-8 w-8 animate-spin" />
              </div>
            ) : !databaseFields.length ? (
              <div className="p-12 text-center text-gray-500 text-sm">No field definitions configured.</div>
            ) : sortedFiltered.length === 0 ? (
              <div className="p-12 text-center text-gray-500 text-sm">No enquiry records found.</div>
            ) : (
              <div className="overflow-auto max-h-[75vh]">
                {/*
                  erp-table-exempt + border-separate: shell border-collapse makes sticky
                  Actions drift/overlap while scrolling horizontally.
                */}
                <table
                  className="erp-table-exempt text-xs border-separate border-spacing-0 enquiry-database-table"
                  style={{ tableLayout: 'fixed', width: getEnquiryTableWidth(databaseFields, { withDaysLeft: hasTargetColumn }) }}
                >
                  {/* Sticky is on each th (not thead) so Actions can stick top+right together. */}
                  <thead>
                    <tr>
                      {databaseFields.map((col) => {
                        const layout = getTableColumnLayout(col);
                        const leftHeader = isTableColumnLeftAligned(col) && !layout.compact && !layout.wrapContent;
                        const nowrapHeader = Boolean(layout.nowrapHeader);
                        return (
                          <React.Fragment key={col.id}>
                            <th
                              style={layout.style}
                              className={`sticky top-0 z-10 font-bold text-black border-b border-r border-gray-200 bg-info-soft ${layout.headerClass} ${
                                leftHeader ? 'text-left' : 'text-center'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => toggleSort(col.field_key)}
                                className={`w-full font-bold text-black text-[11px] leading-[1.2] flex items-center gap-1 ${
                                  nowrapHeader ? 'whitespace-nowrap' : 'whitespace-normal break-words'
                                } ${leftHeader ? 'justify-start text-left' : 'justify-center text-center'}`}
                              >
                                <span className={nowrapHeader ? 'shrink-0' : undefined}>{col.label}</span>
                                <SortIndicator fieldKey={col.field_key} sortConfig={sortConfig} />
                              </button>
                            </th>
                            {col.field_key === 'target_date' && (
                              <th
                                style={{
                                  width: DAYS_LEFT_COLUMN_WIDTH,
                                  minWidth: DAYS_LEFT_COLUMN_WIDTH,
                                  maxWidth: DAYS_LEFT_COLUMN_WIDTH,
                                }}
                                className="sticky top-0 z-10 font-bold text-black border-b border-r border-gray-200 bg-info-soft whitespace-normal leading-[1.15] text-center px-1.5 py-2.5 align-middle"
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleSort(DAYS_LEFT_KEY)}
                                  className="w-full font-bold text-black text-[11px] leading-[1.2] flex items-center justify-center gap-1"
                                  title="Days from today to the target date"
                                >
                                  <span>Days Left</span>
                                  <SortIndicator fieldKey={DAYS_LEFT_KEY} sortConfig={sortConfig} />
                                </button>
                              </th>
                            )}
                          </React.Fragment>
                        );
                      })}
                      <th
                        style={{
                          width: ACTIONS_COLUMN_WIDTH,
                          minWidth: ACTIONS_COLUMN_WIDTH,
                          maxWidth: ACTIONS_COLUMN_WIDTH,
                          backgroundColor: 'var(--info-soft, #e8f2ff)',
                          boxShadow: '-6px 0 8px -6px rgba(15, 23, 42, 0.18), inset 1px 0 0 var(--border)',
                        }}
                        className="enquiry-actions-col sticky top-0 right-0 z-30 font-bold text-black border-b border-gray-200 whitespace-nowrap leading-[1.15] text-center px-1.5 py-2 align-middle"
                      >
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedFiltered.map((row) => {
                      const bg = getStatusBg(getRowStatusValue(row));
                      const daysLeft = daysLeftBadge(row, today);
                      const pendingEdit = pendingEditByEnquiryId.get(row.id);
                      return (
                        <tr
                          key={row.id}
                          style={{ backgroundColor: bg }}
                          className="border-b border-black/5 transition-colors"
                        >
                          {databaseFields.map((col) => {
                            const left = isTableColumnLeftAligned(col);
                            const layout = getTableColumnLayout(col);
                            const value = displayTableCellValue(col, row);
                            const compact = isCompactTableColumn(col);
                            const wrapContent = layout.wrapContent;
                            return (
                              <React.Fragment key={col.id}>
                              <td
                                style={{ ...layout.style, backgroundColor: bg, maxWidth: layout.style?.maxWidth ?? layout.style?.width }}
                                className={`py-2 align-top text-gray-800 border-r border-black/5 overflow-hidden ${layout.cellClass} ${
                                  (left && !compact) || wrapContent ? 'text-left' : 'text-center'
                                }`}
                              >
                                {col.field_type === 'textarea' ? (
                                  <span
                                    className="line-clamp-3 block whitespace-normal break-words"
                                    title={String(getEnquiryFieldValue(row, col.field_key) || '')}
                                  >
                                    {value}
                                  </span>
                                ) : wrapContent ? (
                                  <span className="block break-all whitespace-normal">{value}</span>
                                ) : (
                                  <span
                                    className={`block ${
                                      compact || col.field_type === 'date' || col.field_key === 'serial_number'
                                        ? 'truncate whitespace-nowrap'
                                        : 'whitespace-normal break-words'
                                    }`}
                                    title={String(getEnquiryFieldValue(row, col.field_key) || '')}
                                  >
                                    {value}
                                  </span>
                                )}
                              </td>
                              {col.field_key === 'target_date' && (
                                <td
                                  style={{
                                    width: DAYS_LEFT_COLUMN_WIDTH,
                                    minWidth: DAYS_LEFT_COLUMN_WIDTH,
                                    maxWidth: DAYS_LEFT_COLUMN_WIDTH,
                                    backgroundColor: bg,
                                  }}
                                  className="py-2 px-1.5 align-middle border-r border-black/5"
                                >
                                  <span
                                    className={`flex w-full items-center justify-center rounded-full px-1.5 py-1 text-[11px] font-semibold leading-tight text-center ${daysLeft.className}`}
                                    title={daysLeft.title}
                                  >
                                    {daysLeft.label}
                                  </span>
                                </td>
                              )}
                              </React.Fragment>
                            );
                          })}
                          <td
                            className="enquiry-actions-col sticky right-0 z-20 py-2 whitespace-nowrap text-center border-l border-black/5 px-1.5 align-middle"
                            style={{
                              backgroundColor: bg,
                              width: ACTIONS_COLUMN_WIDTH,
                              minWidth: ACTIONS_COLUMN_WIDTH,
                              maxWidth: ACTIONS_COLUMN_WIDTH,
                              boxShadow: '-6px 0 8px -6px rgba(15, 23, 42, 0.14), inset 1px 0 0 var(--divider, rgba(0,0,0,0.08))',
                            }}
                          >
                            <div className="inline-flex w-full items-center justify-center gap-0.5">
                              <EnquiryChangeHistory
                                enquiryId={row.id}
                                serialNumber={row.serial_number}
                                pendingChanges={pendingEdit?.changes}
                                hasHistoryHint={Boolean(pendingEdit)}
                              />
                              {!viewOnly && (<>
                              <button
                                type="button"
                                onClick={() => startEdit(row)}
                                className="p-1 rounded text-blue-700 hover:bg-blue-100 shrink-0"
                                title={
                                  pendingEdit && !canApproveEdits
                                    ? 'Edit (pending request will be replaced)'
                                    : 'Edit'
                                }
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteRow(row)}
                                disabled={!canDeleteDirectly && pendingDeletionIds.has(row.id)}
                                className="p-1 rounded text-rose-700 hover:bg-rose-100 shrink-0 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                                title={
                                  pendingDeletionIds.has(row.id)
                                    ? 'Deletion waiting for L1 approval'
                                    : canDeleteDirectly
                                      ? 'Delete'
                                      : 'Request deletion (needs L1 approval)'
                                }
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                              </>)}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      <p className="mt-2 text-xs text-gray-500">{sortedFiltered.length} record(s)</p>
    </div>
  );
}
