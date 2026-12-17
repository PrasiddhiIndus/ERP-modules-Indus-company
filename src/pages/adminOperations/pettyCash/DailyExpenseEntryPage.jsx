import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { Download, Eye, FileText, FolderOpen, Pencil, Plus, RotateCcw, Send, Trash2, X } from "lucide-react";
import FormDateInput from "../../../components/FormDateInput";
import {
  DenseTable,
  Drawer,
  EmptyState,
  FilterBar,
  FormField,
  InlineAlert,
  LoadingBlock,
  Modal,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  StatusChip,
  TinyInput,
  TinySelect,
} from "../../../components/erpUi";
import { confirmDialog } from "../../../lib/dialog";
import toast from "../../../lib/toast";
import { PETTY_CASH_APP_PATH } from "../../../config/roles";
import {
  fileLabelFromPettyCashAttachment,
  PETTY_CASH_ATTACHMENT_ACCEPT,
  PETTY_CASH_ATTACHMENT_MAX_BYTES,
  PETTY_CASH_ATTACHMENT_MAX_FILES,
  presignPettyCashR2Get,
} from "../../../lib/pettyCashR2";
import { usePettyCashAccess } from "./pettyCashAccess";
import {
  activeVendors,
  createVoucher,
  formatDate,
  formatInr,
  listExpenseEntries,
  PAYMENT_MODES,
  paymentBySelectOptions,
  removeVoucherAttachment,
  todayIst,
  updateVoucher,
  usePettyCashMasters,
} from "./pettyCashApi";
import { PC_BTN, PC_INPUT, PC_INPUT_ERROR } from "./pettyCashUi";

const PAGE_SIZES = [25, 50, 100];

const blankForm = () => ({
  expenseDate: todayIst(),
  paymentMode: "",
  paymentBy: "",
  overheadCategoryId: "",
  expenseCategoryName: "",
  description: "",
  amount: "",
  paidTo: "",
  remarks: "",
});

function formFromVoucher(v) {
  if (!v) return blankForm();
  return {
    expenseDate: v.expense_date || todayIst(),
    paymentMode: v.payment_mode || "",
    paymentBy: v.payment_by || "",
    overheadCategoryId: v.overhead_category_id != null ? String(v.overhead_category_id) : "",
    expenseCategoryName: v.expense_category_name || "",
    description: v.description || "",
    amount: v.amount != null ? String(v.amount) : "",
    paidTo: v.paid_to || "",
    remarks: v.remarks || "",
  };
}

function DetailField({ label, children }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{label}</p>
      <div className="mt-0.5 text-[13px] text-ink-strong">{children || "—"}</div>
    </div>
  );
}

function validate(f) {
  const e = {};
  if (!f.expenseDate) e.expenseDate = "Expense date is required";
  else if (f.expenseDate > todayIst()) e.expenseDate = "Expense date cannot be in the future";
  if (!f.paymentMode) e.paymentMode = "Select a payment mode";
  if (!f.paymentBy) e.paymentBy = "Select Payment By";
  if (!f.overheadCategoryId) e.overheadCategoryId = "Select an overhead category";
  if (!String(f.expenseCategoryName || "").trim()) e.expenseCategoryName = "Expense category is required";
  if (String(f.description).trim().length < 5) e.description = "Description must be at least 5 characters";
  const amt = Number(f.amount);
  if (!f.amount || !Number.isFinite(amt) || amt <= 0) e.amount = "Enter a valid amount greater than 0";
  else if (!/^\d+(\.\d{1,2})?$/.test(String(f.amount).trim())) e.amount = "Use at most 2 decimal places";
  if (!String(f.paidTo).trim()) e.paidTo = "Select a vendor";
  return e;
}

function monthStart(isoDay = todayIst()) {
  return `${String(isoDay).slice(0, 7)}-01`;
}

/** FormDateInput emits a change event; keep the filter as YYYY-MM-DD, never the event object. */
function isoFromDateChange(next) {
  const raw = next && typeof next === "object" ? (next.target?.value ?? next.currentTarget?.value ?? "") : next;
  return String(raw ?? "").trim().slice(0, 10);
}

function StepLabel({ n, children }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent text-[11px] font-bold text-white">
        {n}
      </span>
      {children}
    </span>
  );
}

function isBrowserPreviewableFile(file) {
  const type = String(file?.type || "").toLowerCase();
  if (type.startsWith("image/") || type === "application/pdf") return true;
  const name = String(file?.name || "").toLowerCase();
  return /\.(pdf|png|jpe?g|webp|gif)$/i.test(name);
}

function filePickerKey(file) {
  return `${file.name}-${file.size}-${file.lastModified}`;
}

/** Same-page preview for a local upload (above the New Expense modal). Close at top. */
function LocalAttachmentPreview({ file, url, onClose }) {
  if (!file || !url) return null;
  const isImage = String(file.type || "").startsWith("image/");
  const isPdf =
    String(file.type || "").toLowerCase() === "application/pdf" ||
    /\.pdf$/i.test(String(file.name || ""));
  const body = (
    <div className="fixed inset-0 z-[130] flex items-center justify-center p-4 erp-overlay-enter">
      <button type="button" className="absolute inset-0 bg-scrim" aria-label="Close preview" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={file.name}
        className="relative z-[131] flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-card border border-border bg-surface shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-[14px] font-semibold text-ink-strong" title={file.name}>
              {file.name}
            </p>
            <p className="text-[11px] text-ink-muted">
              {(file.size / 1024).toFixed(file.size > 1024 * 100 ? 0 : 1)} KB
              {file.type ? ` · ${file.type}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-border text-ink-muted hover:bg-surface-sunken hover:text-ink"
            aria-label="Close"
            title="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-surface-sunken/50 p-3">
          {isImage ? (
            <img src={url} alt={file.name} className="mx-auto max-h-[72vh] max-w-full rounded-control object-contain" />
          ) : isPdf ? (
            <iframe title={file.name} src={url} className="h-[72vh] w-full rounded-control border border-border bg-white" />
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <FileText className="h-10 w-10 text-ink-muted" />
              <p className="text-[13px] text-ink">Preview is not available for this file type.</p>
              <a
                href={url}
                download={file.name}
                className="erp-btn-secondary inline-flex h-9 items-center gap-1.5 rounded-control px-3 text-[13px] font-medium"
              >
                <Download className="h-4 w-4" />
                Download file
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
  return typeof document !== "undefined" ? createPortal(body, document.body) : body;
}

/** Local files on New / Edit expense — View opens on this page; × removes before save. */
function AttachmentPicker({ files, onChange, disabled }) {
  const inputRef = useRef(null);
  const previewUrlsRef = useRef(new Map());
  const [previewFile, setPreviewFile] = useState(null);
  const total = files.length;

  useEffect(() => {
    const map = previewUrlsRef.current;
    const keep = new Set();
    for (const file of files || []) {
      const key = filePickerKey(file);
      keep.add(key);
      if (!map.has(key)) map.set(key, URL.createObjectURL(file));
    }
    for (const [key, url] of map.entries()) {
      if (!keep.has(key)) {
        URL.revokeObjectURL(url);
        map.delete(key);
      }
    }
  }, [files]);

  useEffect(
    () => () => {
      for (const url of previewUrlsRef.current.values()) URL.revokeObjectURL(url);
      previewUrlsRef.current.clear();
    },
    []
  );

  useEffect(() => {
    if (!previewFile) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setPreviewFile(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewFile]);

  const addFiles = (list) => {
    if (!list?.length) return;
    const incoming = Array.from(list);
    const next = [...files];
    for (const file of incoming) {
      if (next.length >= PETTY_CASH_ATTACHMENT_MAX_FILES) break;
      if (file.size > PETTY_CASH_ATTACHMENT_MAX_BYTES) {
        toast.warning(`“${file.name}” is too large (max 25 MB).`);
        continue;
      }
      const dup = next.some(
        (f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified
      );
      if (!dup) next.push(file);
    }
    onChange(next);
  };

  const urlFor = (file) => {
    const key = filePickerKey(file);
    let url = previewUrlsRef.current.get(key);
    if (!url) {
      url = URL.createObjectURL(file);
      previewUrlsRef.current.set(key, url);
    }
    return url;
  };

  const viewFile = (file) => {
    urlFor(file);
    setPreviewFile(file);
    if (!isBrowserPreviewableFile(file)) {
      toast.info("This file type cannot be previewed here — use Download in the preview.");
    }
  };

  const removeFile = (idx) => {
    const removed = files[idx];
    if (removed && previewFile && filePickerKey(removed) === filePickerKey(previewFile)) {
      setPreviewFile(null);
    }
    onChange(files.filter((_, i) => i !== idx));
  };

  const previewUrl = previewFile ? urlFor(previewFile) : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={PETTY_CASH_ATTACHMENT_ACCEPT}
          className="hidden"
          disabled={disabled || total >= PETTY_CASH_ATTACHMENT_MAX_FILES}
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          disabled={disabled || total >= PETTY_CASH_ATTACHMENT_MAX_FILES}
          onClick={() => inputRef.current?.click()}
          className="erp-btn-secondary inline-flex h-9 items-center gap-1.5 rounded-control px-3 text-[13px] font-medium disabled:opacity-50"
        >
          <FolderOpen className="h-4 w-4" />
          Upload files
        </button>
        <span className="text-[12px] text-ink-muted">
          {total} / {PETTY_CASH_ATTACHMENT_MAX_FILES} · PDF, JPG, PNG, DOC (max 25 MB each)
        </span>
      </div>
      {files.length ? (
        <ul className="divide-y divide-divider rounded-card border border-border bg-surface-sunken/40">
          {files.map((file, idx) => {
            const key = filePickerKey(file);
            const previewUrlThumb = previewUrlsRef.current.get(key);
            const imagePreview = String(file.type || "").startsWith("image/") && previewUrlThumb;
            return (
              <li key={key} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="flex min-w-0 flex-1 items-center gap-2 text-[13px] text-ink">
                  {imagePreview ? (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => viewFile(file)}
                      className="h-10 w-10 shrink-0 overflow-hidden rounded-control border border-border bg-surface disabled:opacity-50"
                      title={`View ${file.name}`}
                    >
                      <img src={previewUrlThumb} alt="" className="h-full w-full object-cover" />
                    </button>
                  ) : (
                    <FileText className="h-4 w-4 shrink-0 text-ink-muted" />
                  )}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => viewFile(file)}
                    className="min-w-0 truncate text-left font-medium text-accent hover:underline disabled:opacity-50"
                    title={`View ${file.name}`}
                  >
                    {file.name}
                  </button>
                  <span className="shrink-0 text-[11px] text-ink-muted">
                    {(file.size / 1024).toFixed(file.size > 1024 * 100 ? 0 : 1)} KB
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => viewFile(file)}
                    className="inline-flex h-8 items-center gap-1 rounded-control border border-border bg-surface px-2.5 text-[12px] font-medium text-ink hover:bg-surface-sunken disabled:opacity-50"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    View
                  </button>
                  <button
                    type="button"
                    title={`Remove ${file.name}`}
                    aria-label={`Remove ${file.name}`}
                    disabled={disabled}
                    onClick={() => removeFile(idx)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-control border border-critical-border bg-critical-soft text-critical hover:bg-critical hover:text-white disabled:opacity-50"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <LocalAttachmentPreview
        file={previewFile}
        url={previewUrl}
        onClose={() => setPreviewFile(null)}
      />
    </div>
  );
}

export default function DailyExpenseEntryPage() {
  const { canManageMasters } = usePettyCashAccess();
  const {
    overheads,
    vendors,
    paymentByPeople,
    loaded: mastersLoaded,
    error: mastersError,
  } = usePettyCashMasters();
  const vendorOptions = useMemo(() => activeVendors(vendors), [vendors]);
  const paymentByOptions = useMemo(() => paymentBySelectOptions(paymentByPeople), [paymentByPeople]);
  const ohName = useCallback(
    (id) => overheads.find((o) => o.id === id)?.name || "—",
    [overheads]
  );

  const today = todayIst();
  const [fromDate, setFromDate] = useState(() => monthStart(today));
  const [toDate, setToDate] = useState(today);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [rows, setRows] = useState(null);
  const [listError, setListError] = useState("");
  const [listLoading, setListLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [detail, setDetail] = useState(null);

  const loadList = useCallback(async () => {
    setListLoading(true);
    try {
      const data = await listExpenseEntries({
        fromIso: fromDate || undefined,
        toIso: toDate || undefined,
      });
      setRows(data);
      setListError("");
    } catch (e) {
      setListError(e.message || "Could not load expenses.");
      setRows([]);
    } finally {
      setListLoading(false);
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    setPage(1);
  }, [search, fromDate, toDate, pageSize]);

  const filtered = useMemo(() => {
    const list = rows || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((v) => {
      const hay = [
        v.voucher_no,
        v.paid_to,
        v.expense_category_name,
        v.description,
        v.payment_mode,
        v.payment_by,
        v.remarks,
        ohName(v.overhead_category_id),
        formatInr(v.amount),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [rows, search, ohName]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, safePage, pageSize]);

  const pageTotal = useMemo(
    () => pageRows.reduce((a, v) => a + (Number(v.amount) || 0), 0),
    [pageRows]
  );

  const columns = useMemo(
    () => [
      {
        key: "voucher_no",
        label: "Voucher",
        render: (row) => <span className="font-mono font-semibold text-accent">{row.voucher_no}</span>,
      },
      {
        key: "expense_date",
        label: "Expense date",
        render: (row) => formatDate(row.expense_date),
      },
      {
        key: "overhead",
        label: "Overhead",
        render: (row) => ohName(row.overhead_category_id),
      },
      {
        key: "expense_category_name",
        label: "Category",
        render: (row) => row.expense_category_name || "—",
      },
      {
        key: "paid_to",
        label: "Vendor",
        render: (row) => row.paid_to || "—",
      },
      {
        key: "payment_mode",
        label: "Payment Mode",
        render: (row) => row.payment_mode || "—",
      },
      {
        key: "payment_by",
        label: "Payment By",
        render: (row) => row.payment_by || "—",
      },
      {
        key: "amount",
        label: "Amount",
        headerClassName: "text-right",
        cellClassName: "text-right",
        render: (row) => (
          <span className="font-semibold tabular-nums text-ink-strong">{formatInr(row.amount)}</span>
        ),
      },
      {
        key: "status",
        label: "Status",
        render: () => <StatusChip label="Submitted" severity="info" />,
      },
    ],
    [ohName]
  );

  const openNew = () => setModalOpen(true);
  const closeNew = () => setModalOpen(false);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink-strong">Petty cash expenses</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-muted">
            Click a row for details. Master managers can edit submitted vouchers.
          </p>
        </div>
        <PrimaryButton icon={Plus} className={PC_BTN} onClick={openNew}>
          New Petty Cash Expense
        </PrimaryButton>
      </div>

      <FilterBar>
        <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-[11px] font-medium text-ink-muted">
          Search
          <TinyInput
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Voucher, vendor, category…"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-muted">
          From
          <FormDateInput
            value={fromDate}
            max={toDate || today}
            onChange={(next) => setFromDate(isoFromDateChange(next))}
            className="h-9 w-[148px]"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-muted">
          To
          <FormDateInput
            value={toDate}
            min={fromDate || undefined}
            max={today}
            onChange={(next) => setToDate(isoFromDateChange(next))}
            className="h-9 w-[148px]"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-muted">
          Rows
          <TinySelect value={String(pageSize)} onChange={(e) => setPageSize(Number(e.target.value))}>
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </TinySelect>
        </label>
        <SecondaryButton
          className={PC_BTN}
          onClick={() => {
            setFromDate(monthStart(today));
            setToDate(today);
            setSearch("");
          }}
        >
          This month
        </SecondaryButton>
      </FilterBar>

      <SectionCard
        title="Expense register"
        right={
          rows ? (
            <span className="text-[12px] tabular-nums text-ink-muted">
              {filtered.length} shown · page total {formatInr(pageTotal)}
            </span>
          ) : null
        }
      >
        {listError ? <InlineAlert tone="error">{listError}</InlineAlert> : null}
        {listLoading && rows === null ? (
          <LoadingBlock rows={6} />
        ) : !filtered.length ? (
          <EmptyState
            title="No expenses in this range"
            message="Adjust the date filters or record a new petty cash expense."
            action={
              <PrimaryButton icon={Plus} className={PC_BTN} onClick={openNew}>
                New Petty Cash Expense
              </PrimaryButton>
            }
          />
        ) : (
          <>
            <DenseTable
              columns={columns}
              rows={pageRows}
              rowKey="id"
              stickyHeader
              showSerialNumber
              serialOffset={(safePage - 1) * pageSize}
              density="comfortable"
              activeRowId={detail?.id ?? null}
              onRowClick={(row) => setDetail(row)}
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-secondary">
              <span>
                Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filtered.length)} of{" "}
                {filtered.length}
              </span>
              <div className="flex items-center gap-2">
                <SecondaryButton
                  className="!h-8 !px-3 !text-xs"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </SecondaryButton>
                <span className="tabular-nums">
                  Page {safePage} / {totalPages}
                </span>
                <SecondaryButton
                  className="!h-8 !px-3 !text-xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </SecondaryButton>
              </div>
            </div>
          </>
        )}
      </SectionCard>

      <NewExpenseModal
        open={modalOpen}
        onClose={closeNew}
        canManageMasters={canManageMasters}
        overheads={overheads}
        vendorOptions={vendorOptions}
        paymentByOptions={paymentByOptions}
        mastersLoaded={mastersLoaded}
        mastersError={mastersError}
        onSubmitted={async () => {
          closeNew();
          await loadList();
        }}
      />

      <ExpenseDetailDrawer
        voucher={detail}
        onClose={() => setDetail(null)}
        canEdit={canManageMasters}
        overheads={overheads}
        vendorOptions={vendorOptions}
        paymentByPeople={paymentByPeople}
        ohName={ohName}
        onSaved={(updated) => {
          if (!updated?.id) return;
          setDetail(updated);
          // Patch the open register in place — avoid a full re-fetch after every edit.
          setRows((prev) => {
            if (!prev) return prev;
            const idx = prev.findIndex((r) => r.id === updated.id);
            if (idx < 0) return [updated, ...prev];
            const next = prev.slice();
            next[idx] = { ...prev[idx], ...updated };
            return next;
          });
        }}
      />
    </div>
  );
}

function NewExpenseModal({
  open,
  onClose,
  canManageMasters,
  overheads,
  vendorOptions,
  paymentByOptions,
  mastersLoaded,
  mastersError,
  onSubmitted,
}) {
  const [form, setForm] = useState(blankForm);
  const [files, setFiles] = useState([]);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const today = todayIst();
  const noOverheads = mastersLoaded && !overheads.length;
  const noVendors = mastersLoaded && !vendorOptions.length;
  const noPaymentByPeople = mastersLoaded && !paymentByOptions.length;

  useEffect(() => {
    if (!open) return;
    setForm(blankForm());
    setFiles([]);
    setErrors({});
    setSaving(false);
  }, [open]);

  useEffect(() => {
    if (!open || !mastersLoaded) return;
    setForm((f) => {
      let next = f;
      if (f.overheadCategoryId && !overheads.some((o) => String(o.id) === f.overheadCategoryId)) {
        next = { ...next, overheadCategoryId: "" };
      }
      if (f.paidTo && !vendorOptions.some((v) => v.name === f.paidTo)) {
        next = { ...next, paidTo: "" };
      }
      if (f.paymentBy && !paymentByOptions.some((m) => m.name === f.paymentBy)) {
        next = { ...next, paymentBy: "" };
      }
      return next;
    });
  }, [open, mastersLoaded, overheads, vendorOptions, paymentByOptions]);

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((p) => ({ ...p, [key]: "" }));
  };

  const input = (key) => `${PC_INPUT} ${errors[key] ? PC_INPUT_ERROR : ""}`;

  const resetForm = () => {
    setForm(blankForm());
    setFiles([]);
    setErrors({});
  };

  const submit = async (e) => {
    e?.preventDefault();
    const next = validate(form);
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const row = await createVoucher({
        ...form,
        overheadCategoryId: Number(form.overheadCategoryId),
        expenseCategoryName: form.expenseCategoryName,
        amount: Number(form.amount),
        files,
      });
      toast.success("Expense submitted", `${row?.voucher_no || "Voucher"} · ${formatInr(form.amount)}`);
      if (row?.attachmentWarning) toast.warning(row.attachmentWarning);
      resetForm();
      await onSubmitted?.();
    } catch (ex) {
      toast.error("Could not submit expense", ex.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New Petty Cash Expense"
      widthClass="max-w-3xl"
      footer={
        noOverheads ? (
          <div className="flex justify-end">
            <SecondaryButton className={PC_BTN} onClick={onClose}>
              Close
            </SecondaryButton>
          </div>
        ) : (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <SecondaryButton className={PC_BTN} onClick={resetForm} disabled={saving}>
              <RotateCcw className="h-4 w-4" /> Reset
            </SecondaryButton>
            <SecondaryButton className={PC_BTN} onClick={onClose} disabled={saving}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="button" icon={Send} disabled={saving || !mastersLoaded} className={PC_BTN} onClick={submit}>
              {saving ? "Submitting…" : "Submit Expense"}
            </PrimaryButton>
          </div>
        )
      }
    >
      {mastersError ? <InlineAlert tone="error" className="mb-3">{mastersError}</InlineAlert> : null}
      {!mastersLoaded ? (
        <LoadingBlock rows={4} />
      ) : noOverheads ? (
        <EmptyState
          title="No overhead categories yet"
          message="Expenses are recorded against an overhead category. Set them up in Overhead & Vendor Master first."
          action={
            canManageMasters ? (
              <Link
                to={`${PETTY_CASH_APP_PATH}/masters`}
                className="erp-btn-primary inline-flex h-9 items-center rounded-control px-4 text-[13px] font-medium"
                onClick={onClose}
              >
                Open Overhead & Vendor Master
              </Link>
            ) : (
              <p className="text-[13px] text-ink-muted">Ask a Petty Cash master manager to add them.</p>
            )
          }
        />
      ) : (
        <form onSubmit={submit} noValidate className="space-y-4 text-[13px]">
          <p className="text-[12px] text-ink-muted">
            Fields marked <span className="text-critical">*</span> are required. Submitted vouchers are locked.
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label={<StepLabel n={1}>Expense Date</StepLabel>} required error={errors.expenseDate} htmlFor="pc-date">
              <FormDateInput
                id="pc-date"
                value={form.expenseDate}
                max={today}
                onChange={set("expenseDate")}
                className={`h-10 w-full ${errors.expenseDate ? PC_INPUT_ERROR : ""}`}
              />
            </FormField>
            <FormField label="Payment Mode" required error={errors.paymentMode} htmlFor="pc-mode">
              <select
                id="pc-mode"
                value={form.paymentMode}
                onChange={set("paymentMode")}
                className={input("paymentMode")}
              >
                <option value="">Select mode</option>
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField
              label="Payment By"
              required
              error={errors.paymentBy}
              hint={
                noPaymentByPeople
                  ? "Add people in Payment By Master"
                  : "From Payment By Master (active people only)"
              }
              htmlFor="pc-payment-by"
            >
              <select
                id="pc-payment-by"
                value={form.paymentBy}
                onChange={set("paymentBy")}
                disabled={noPaymentByPeople}
                className={input("paymentBy")}
              >
                <option value="">{noPaymentByPeople ? "No people yet" : "Select Payment By"}</option>
                {paymentByOptions.map((m) => (
                  <option key={m.id} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField
              label={<StepLabel n={2}>Overhead Category</StepLabel>}
              required
              error={errors.overheadCategoryId}
              htmlFor="pc-oh"
            >
              <select
                id="pc-oh"
                value={form.overheadCategoryId}
                onChange={set("overheadCategoryId")}
                className={input("overheadCategoryId")}
              >
                <option value="">Select overhead category</option>
                {overheads.map((o) => (
                  <option key={o.id} value={String(o.id)}>
                    {o.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField
              label={<StepLabel n={3}>Expense Category</StepLabel>}
              required
              error={errors.expenseCategoryName}
              hint="Type the expense category for this voucher"
              htmlFor="pc-ec"
            >
              <input
                id="pc-ec"
                value={form.expenseCategoryName}
                maxLength={80}
                onChange={set("expenseCategoryName")}
                placeholder="e.g. Tea & Refreshments"
                className={input("expenseCategoryName")}
              />
            </FormField>
          </div>
          <FormField label="Expense Description / Purpose" required error={errors.description} htmlFor="pc-desc">
            <input
              id="pc-desc"
              value={form.description}
              maxLength={140}
              onChange={set("description")}
              placeholder="e.g. Tea and snacks for client visit"
              className={input("description")}
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="Amount (₹)" required error={errors.amount} htmlFor="pc-amt">
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-semibold text-ink-muted">
                  ₹
                </span>
                <input
                  id="pc-amt"
                  inputMode="decimal"
                  value={form.amount}
                  onChange={set("amount")}
                  placeholder="0.00"
                  className={`${input("amount")} !pl-7 tabular-nums`}
                />
              </div>
            </FormField>
            <FormField
              label="Paid To / Vendor Name"
              required
              error={errors.paidTo}
              hint={noVendors ? "Add vendors in Overhead & Vendor Master" : "From Overhead & Vendor Master"}
              htmlFor="pc-vendor"
            >
              <select
                id="pc-vendor"
                value={form.paidTo}
                onChange={set("paidTo")}
                disabled={noVendors}
                className={input("paidTo")}
              >
                <option value="">{noVendors ? "No vendors yet" : "Select vendor"}</option>
                {vendorOptions.map((v) => (
                  <option key={v.id} value={v.name}>
                    {v.name}
                  </option>
                ))}
              </select>
            </FormField>
          </div>
          <FormField label="Remarks" htmlFor="pc-remarks">
            <textarea
              id="pc-remarks"
              value={form.remarks}
              maxLength={500}
              onChange={set("remarks")}
              rows={3}
              placeholder="Optional internal note"
              className="erp-input w-full px-3 py-2 text-[13px]"
            />
          </FormField>
          <FormField label="Attachments" hint="Optional receipts or bills" htmlFor="pc-files">
            <AttachmentPicker files={files} onChange={setFiles} disabled={saving} />
          </FormField>
        </form>
      )}
    </Modal>
  );
}

/** Existing bill/receipt actions. View opens inline; Download uses Content-Disposition attachment. */
function AttachmentLinks({
  attachments,
  allowDownload = false,
  allowRemove = false,
  voucherId = null,
  disabled = false,
  onRemoved,
}) {
  const list = Array.isArray(attachments) ? attachments : [];
  const [busyKey, setBusyKey] = useState(null);
  if (!list.length) return <span className="text-ink-muted">None</span>;

  const actionsLocked = disabled || Boolean(busyKey);

  const openAttachment = async (att, { download }) => {
    const label = fileLabelFromPettyCashAttachment(att);
    const objectKey = typeof att === "string" ? att : att.objectKey;
    const busy = `${objectKey || label}:${download ? "dl" : "view"}`;
    setBusyKey(busy);
    try {
      const url = await presignPettyCashR2Get(objectKey, { download, fileName: label });
      if (download) {
        const a = document.createElement("a");
        a.href = url;
        a.rel = "noopener noreferrer";
        a.download = label;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      toast.error(download ? "Could not download file" : "Could not open file", err.message);
    } finally {
      setBusyKey(null);
    }
  };

  const removeAttachment = async (att) => {
    if (!allowRemove || !voucherId || disabled) return;
    const label = fileLabelFromPettyCashAttachment(att);
    const objectKey = typeof att === "string" ? att : att.objectKey;
    const ok = await confirmDialog({
      title: "Remove attachment?",
      message: `"${label}" will be removed from this expense only. This cannot be undone.`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    const busy = `${objectKey || label}:rm`;
    setBusyKey(busy);
    try {
      const updated = await removeVoucherAttachment(voucherId, objectKey);
      toast.success("Attachment removed", label);
      onRemoved?.(updated);
    } catch (err) {
      toast.error("Could not remove attachment", err.message);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <ul className="divide-y divide-divider rounded-lg border border-border">
      {list.map((att, i) => {
        const label = fileLabelFromPettyCashAttachment(att);
        const objectKey = typeof att === "string" ? att : att.objectKey || label;
        const viewBusy = busyKey === `${objectKey}:view`;
        const dlBusy = busyKey === `${objectKey}:dl`;
        const rmBusy = busyKey === `${objectKey}:rm`;
        return (
          <li key={`${objectKey}-${i}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-ink">
              <FileText className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
              <span className="truncate" title={label}>
                {label}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={actionsLocked}
                onClick={() => openAttachment(att, { download: false })}
                className="inline-flex h-7 items-center gap-1 rounded-control border border-border bg-surface px-2 text-[11.5px] font-medium text-ink hover:bg-surface-sunken disabled:opacity-50"
              >
                <Eye className="h-3.5 w-3.5" />
                {viewBusy ? "Opening…" : "View"}
              </button>
              {allowDownload ? (
                <button
                  type="button"
                  disabled={actionsLocked}
                  onClick={() => openAttachment(att, { download: true })}
                  className="inline-flex h-7 items-center gap-1 rounded-control border border-border bg-surface px-2 text-[11.5px] font-medium text-ink hover:bg-surface-sunken disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  {dlBusy ? "…" : "Download"}
                </button>
              ) : null}
              {allowRemove ? (
                <button
                  type="button"
                  disabled={actionsLocked}
                  onClick={() => removeAttachment(att)}
                  className="inline-flex h-7 items-center gap-1 rounded-control border border-critical-border bg-critical-soft px-2 text-[11.5px] font-medium text-critical hover:bg-critical hover:text-white disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {rmBusy ? "Removing…" : "Remove"}
                </button>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function ExpenseDetailDrawer({
  voucher,
  onClose,
  canEdit,
  overheads,
  vendorOptions,
  paymentByPeople,
  ohName,
  onSaved,
}) {
  const open = Boolean(voucher);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(blankForm);
  const [files, setFiles] = useState([]);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const today = todayIst();

  // Reset edit state when opening a different expense — not when the same row is patched
  // (e.g. after removing an attachment), so the user stays in Edit mode.
  useEffect(() => {
    if (!voucher) {
      setEditing(false);
      setForm(blankForm());
      setFiles([]);
      setErrors({});
      setSaving(false);
      return;
    }
    setEditing(false);
    setForm(formFromVoucher(voucher));
    setFiles([]);
    setErrors({});
  }, [voucher?.id]);

  const vendorSelectOptions = useMemo(() => {
    const list = [...(vendorOptions || [])];
    if (form.paidTo && !list.some((v) => v.name === form.paidTo)) {
      list.unshift({ id: `legacy:${form.paidTo}`, name: form.paidTo });
    }
    return list;
  }, [vendorOptions, form.paidTo]);

  const paymentSelectOptions = useMemo(
    () => paymentBySelectOptions(paymentByPeople, form.paymentBy),
    [paymentByPeople, form.paymentBy]
  );

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((p) => ({ ...p, [key]: "" }));
  };
  const input = (key) => `${PC_INPUT} ${errors[key] ? PC_INPUT_ERROR : ""}`;

  const cancelEdit = () => {
    setForm(formFromVoucher(voucher));
    setFiles([]);
    setErrors({});
    setEditing(false);
  };

  const save = async (e) => {
    e?.preventDefault();
    if (!voucher?.id || !canEdit) return;
    const next = validate(form);
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const updated = await updateVoucher(voucher.id, {
        ...form,
        overheadCategoryId: Number(form.overheadCategoryId),
        expenseCategoryName: form.expenseCategoryName,
        amount: Number(form.amount),
        files,
      });
      toast.success("Expense updated", updated?.voucher_no || voucher.voucher_no);
      if (updated?.attachmentWarning) toast.warning(updated.attachmentWarning);
      setEditing(false);
      setFiles([]);
      onSaved?.(updated);
    } catch (ex) {
      toast.error("Could not update expense", ex.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={voucher ? `Expense · ${voucher.voucher_no}` : "Expense"}
      widthClass="max-w-xl"
    >
      {!voucher ? null : editing ? (
        <form onSubmit={save} noValidate className="space-y-4 pb-6 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusChip label="Submitted" severity="info" />
            <p className="text-[12px] text-ink-muted">Voucher number stays the same when you save.</p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="Expense Date" required error={errors.expenseDate} htmlFor="pc-edit-date">
              <FormDateInput
                id="pc-edit-date"
                value={form.expenseDate}
                max={today}
                onChange={set("expenseDate")}
                className={`h-10 w-full ${errors.expenseDate ? PC_INPUT_ERROR : ""}`}
              />
            </FormField>
            <FormField label="Payment Mode" required error={errors.paymentMode} htmlFor="pc-edit-mode">
              <select
                id="pc-edit-mode"
                value={form.paymentMode}
                onChange={set("paymentMode")}
                className={input("paymentMode")}
              >
                <option value="">Select mode</option>
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Payment By" required error={errors.paymentBy} htmlFor="pc-edit-payment-by">
              <select
                id="pc-edit-payment-by"
                value={form.paymentBy}
                onChange={set("paymentBy")}
                className={input("paymentBy")}
              >
                <option value="">Select Payment By</option>
                {paymentSelectOptions.map((m) => (
                  <option key={m.id} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Overhead Category" required error={errors.overheadCategoryId} htmlFor="pc-edit-oh">
              <select
                id="pc-edit-oh"
                value={form.overheadCategoryId}
                onChange={set("overheadCategoryId")}
                className={input("overheadCategoryId")}
              >
                <option value="">Select overhead</option>
                {overheads.map((o) => (
                  <option key={o.id} value={String(o.id)}>
                    {o.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Expense Category" required error={errors.expenseCategoryName} htmlFor="pc-edit-ec">
              <input
                id="pc-edit-ec"
                value={form.expenseCategoryName}
                maxLength={80}
                onChange={set("expenseCategoryName")}
                className={input("expenseCategoryName")}
              />
            </FormField>
          </div>
          <FormField label="Description / Purpose" required error={errors.description} htmlFor="pc-edit-desc">
            <input
              id="pc-edit-desc"
              value={form.description}
              maxLength={140}
              onChange={set("description")}
              className={input("description")}
            />
          </FormField>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="Amount (₹)" required error={errors.amount} htmlFor="pc-edit-amt">
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-semibold text-ink-muted">
                  ₹
                </span>
                <input
                  id="pc-edit-amt"
                  inputMode="decimal"
                  value={form.amount}
                  onChange={set("amount")}
                  className={`${input("amount")} !pl-7 tabular-nums`}
                />
              </div>
            </FormField>
            <FormField label="Paid To / Vendor Name" required error={errors.paidTo} htmlFor="pc-edit-vendor">
              <select
                id="pc-edit-vendor"
                value={form.paidTo}
                onChange={set("paidTo")}
                className={input("paidTo")}
              >
                <option value="">Select vendor</option>
                {vendorSelectOptions.map((v) => (
                  <option key={v.id} value={v.name}>
                    {v.name}
                  </option>
                ))}
              </select>
            </FormField>
          </div>
          <FormField label="Remarks" htmlFor="pc-edit-remarks">
            <textarea
              id="pc-edit-remarks"
              value={form.remarks}
              maxLength={500}
              onChange={set("remarks")}
              rows={3}
              className="erp-input w-full px-3 py-2 text-[13px]"
            />
          </FormField>
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Existing attachments</p>
            <AttachmentLinks
              attachments={voucher.attachments}
              allowDownload={false}
              allowRemove
              voucherId={voucher.id}
              disabled={saving}
              onRemoved={(updated) => onSaved?.(updated)}
            />
          </div>
          <FormField label="Add attachments" hint="Optional — new files are added to this expense" htmlFor="pc-edit-files">
            <AttachmentPicker files={files} onChange={setFiles} disabled={saving} />
          </FormField>
          <div className="flex flex-col-reverse gap-2 border-t border-divider pt-4 sm:flex-row sm:justify-end">
            <SecondaryButton type="button" className={PC_BTN} onClick={cancelEdit} disabled={saving}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="submit" className={PC_BTN} disabled={saving}>
              {saving ? "Saving…" : "Save changes"}
            </PrimaryButton>
          </div>
        </form>
      ) : (
        <div className="space-y-4 pb-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusChip label="Submitted" severity="info" />
            {canEdit ? (
              <PrimaryButton icon={Pencil} className={PC_BTN} onClick={() => setEditing(true)}>
                Edit
              </PrimaryButton>
            ) : (
              <p className="text-[12px] text-ink-muted">Only Petty Cash master managers can edit.</p>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <DetailField label="Voucher">{voucher.voucher_no}</DetailField>
            <DetailField label="Expense date">{formatDate(voucher.expense_date)}</DetailField>
            <DetailField label="Overhead">{ohName(voucher.overhead_category_id)}</DetailField>
            <DetailField label="Expense category">{voucher.expense_category_name}</DetailField>
            <DetailField label="Vendor / Paid to">{voucher.paid_to}</DetailField>
            <DetailField label="Payment Mode">{voucher.payment_mode}</DetailField>
            <DetailField label="Payment By">{voucher.payment_by || "—"}</DetailField>
            <DetailField label="Amount">
              <span className="font-semibold tabular-nums">{formatInr(voucher.amount)}</span>
            </DetailField>
            <DetailField label="Entered on">
              {voucher.created_at
                ? new Date(voucher.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })
                : "—"}
            </DetailField>
            <DetailField label="Added By">{voucher.added_by_name || "—"}</DetailField>
          </div>
          <DetailField label="Description / purpose">{voucher.description}</DetailField>
          <DetailField label="Remarks">{voucher.remarks || "—"}</DetailField>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Attachments</p>
            <div className="mt-1">
              <AttachmentLinks attachments={voucher.attachments} allowDownload />
            </div>
          </div>
        </div>
      )}
    </Drawer>
  );
}
