import React, { useEffect, useMemo, useRef, useState } from "react";
import { Building2, CreditCard, Layers, Pencil, Plus, Trash2, Users } from "lucide-react";
import {
  EmptyState,
  FormField,
  InlineAlert,
  LoadingBlock,
  Modal,
  PrimaryButton,
  SecondaryButton,
} from "../../../components/erpUi";
import toast from "../../../lib/toast";
import { alertDialog, confirmDialog } from "../../../lib/dialog";
import { usePettyCashAccess } from "./pettyCashAccess";
import {
  createOverheadCategory,
  createPaymentByPerson,
  createVendor,
  deleteOverheadCategory,
  deletePaymentByPerson,
  deleteVendor,
  formatInr,
  previewNextOverheadCode,
  searchEmployeeNamesForPaymentBy,
  updateOverheadCategory,
  updatePaymentByPerson,
  updateVendor,
  usePettyCashMasters,
} from "./pettyCashApi";
import {
  IconButton,
  PC_BTN,
  PC_INPUT,
  PC_INPUT_ERROR,
  Panel,
  SearchInput,
  SegmentedToggle,
  StatTile,
} from "./pettyCashUi";

const norm = (s) => String(s || "").toLowerCase().trim();
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function CountBadge({ count, active, title }) {
  return (
    <span
      className={`inline-flex h-5 min-w-[1.25rem] shrink-0 items-center justify-center rounded-full border px-1.5 text-[11px] font-semibold tabular-nums ${
        active ? "border-accent bg-accent text-white" : "border-border bg-surface-sunken text-ink-secondary"
      }`}
      title={title}
    >
      {count}
    </span>
  );
}

export default function OverheadExpenseMasterPage() {
  const { canManageMasters } = usePettyCashAccess();
  const { overheads, vendors, paymentByPeople, usage, loading, loaded, error } = usePettyCashMasters();
  const [masterTab, setMasterTab] = useState("overheads");

  const [selectedId, setSelectedId] = useState(null);
  const [ohSearch, setOhSearch] = useState("");
  const [ohModal, setOhModal] = useState(null);

  const [vendorSearch, setVendorSearch] = useState("");
  const [vendorModal, setVendorModal] = useState(null);

  const [paymentBySearch, setPaymentBySearch] = useState("");
  const [paymentByModal, setPaymentByModal] = useState(null);

  const usageFor = (id) => usage[id] || { vouchers: 0, spentThisMonth: 0 };

  useEffect(() => {
    if (!overheads.length) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!overheads.some((o) => o.id === selectedId)) setSelectedId(overheads[0].id);
  }, [overheads, selectedId]);

  const selected = overheads.find((o) => o.id === selectedId) || null;

  const filteredOverheads = useMemo(() => {
    const q = norm(ohSearch);
    if (!q) return overheads;
    return overheads.filter((o) => norm(o.name).includes(q) || norm(o.code).includes(q));
  }, [overheads, ohSearch]);

  const filteredVendors = useMemo(() => {
    const q = norm(vendorSearch);
    if (!q) return vendors;
    return vendors.filter(
      (v) => norm(v.name).includes(q) || norm(v.contact_num).includes(q)
    );
  }, [vendors, vendorSearch]);

  const filteredPaymentByPeople = useMemo(() => {
    const q = norm(paymentBySearch);
    if (!q) return paymentByPeople;
    return paymentByPeople.filter((m) => norm(m.name).includes(q));
  }, [paymentByPeople, paymentBySearch]);

  const activeVendorCount = useMemo(
    () => vendors.filter((v) => v.is_active !== false).length,
    [vendors]
  );

  const activePaymentByCount = useMemo(
    () => paymentByPeople.filter((m) => m.is_active !== false).length,
    [paymentByPeople]
  );

  const paymentByExcludeIds = useMemo(
    () => paymentByPeople.map((p) => p.employee_master_id).filter((id) => id != null),
    [paymentByPeople]
  );

  const paymentByExistingNames = useMemo(
    () => paymentByPeople.map((p) => p.name).filter(Boolean),
    [paymentByPeople]
  );

  const totalVouchers = useMemo(
    () => overheads.reduce((sum, o) => sum + (usageFor(o.id).vouchers || 0), 0),
    [overheads, usage]
  );

  const openAddOverhead = () => setOhModal({ name: "" });
  const openEditOverhead = (o) => setOhModal({ id: o.id, name: o.name, code: o.code });

  const handleDeleteOverhead = async (o) => {
    const vouchers = usageFor(o.id).vouchers;
    if (vouchers > 0) {
      await alertDialog({
        title: "Cannot delete overhead category",
        message: `"${o.name}" is used on ${plural(vouchers, "voucher", "vouchers")}, so it cannot be deleted.`,
      });
      return;
    }
    const ok = await confirmDialog({
      title: "Delete overhead category?",
      message: `"${o.name}" (${o.code}) will be removed permanently.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteOverheadCategory(o.id);
      toast.success("Overhead category deleted", o.name);
    } catch (e) {
      toast.error("Could not delete overhead category", e.message);
    }
  };

  const openAddVendor = () => setVendorModal({ name: "", contact_num: "", is_active: true });
  const openEditVendor = (v) =>
    setVendorModal({
      id: v.id,
      name: v.name,
      contact_num: v.contact_num || "",
      is_active: v.is_active !== false,
    });

  const handleDeleteVendor = async (v) => {
    const ok = await confirmDialog({
      title: "Delete vendor?",
      message: `"${v.name}" will be removed from the master list. Existing expenses that used this name keep their Paid To value.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteVendor(v.id);
      toast.success("Vendor deleted", v.name);
    } catch (e) {
      toast.error("Could not delete vendor", e.message);
    }
  };

  const openAddPaymentByPerson = () =>
    setPaymentByModal({ name: "", employee_master_id: null, is_active: true });

  const openEditPaymentByPerson = (m) =>
    setPaymentByModal({
      id: m.id,
      name: m.name,
      employee_master_id: m.employee_master_id ?? null,
      is_active: m.is_active !== false,
    });

  const handleDeletePaymentByPerson = async (m) => {
    const ok = await confirmDialog({
      title: "Remove from Payment By Master?",
      message: `"${m.name}" will be removed from Payment By Master. Existing expenses that used this name keep their Payment By value.`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deletePaymentByPerson(m.id);
      toast.success("Removed from Payment By Master", m.name);
    } catch (e) {
      toast.error("Could not remove person", e.message);
    }
  };

  if (!loaded && loading) return <LoadingBlock rows={6} />;

  return (
    <div className="space-y-5">
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedToggle
          ariaLabel="Master type"
          value={masterTab}
          onChange={setMasterTab}
          options={[
            ["overheads", "Overheads"],
            ["vendors", "Vendors"],
            ["payments", "Payment By Master"],
          ]}
        />
      </div>

      {masterTab === "overheads" ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <StatTile icon={Layers} label="Overhead categories" value={overheads.length} hint="Groups for daily expenses" />
            <StatTile icon={Layers} label="Linked vouchers" value={totalVouchers} hint="Across all overheads" />
          </div>

          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(240px,300px)_minmax(0,1fr)]">
            <Panel
              title="Overhead categories"
              subtitle="Select one to review usage"
              right={
                canManageMasters ? (
                  <PrimaryButton icon={Plus} onClick={openAddOverhead} className={PC_BTN}>
                    Add Overhead
                  </PrimaryButton>
                ) : null
              }
              className="md:sticky md:top-4"
              bodyClassName="!p-0"
            >
              <div className="border-b border-divider px-3 py-2.5">
                <SearchInput value={ohSearch} onChange={setOhSearch} placeholder="Search overhead" />
              </div>
              <div className="max-h-[420px] space-y-1 overflow-y-auto overscroll-contain p-2.5 md:max-h-[calc(100vh-280px)] md:min-h-[280px]">
                {!overheads.length ? (
                  <EmptyState
                    icon={Layers}
                    title="No overhead categories yet"
                    message="Overheads group petty cash expenses, e.g. Office Administration or Travel."
                    action={
                      canManageMasters ? (
                        <PrimaryButton icon={Plus} onClick={openAddOverhead} className={PC_BTN}>
                          Add Overhead Category
                        </PrimaryButton>
                      ) : null
                    }
                  />
                ) : !filteredOverheads.length ? (
                  <p className="py-8 text-center text-[13px] text-ink-muted">No overhead categories match your search.</p>
                ) : (
                  filteredOverheads.map((o) => {
                    const u = usageFor(o.id);
                    const active = o.id === selectedId;
                    return (
                      <div
                        key={o.id}
                        role="button"
                        tabIndex={0}
                        aria-pressed={active}
                        onClick={() => setSelectedId(o.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedId(o.id);
                          }
                        }}
                        className={`group relative cursor-pointer rounded-lg border px-2.5 py-2 outline-none transition-colors focus-visible:shadow-focus ${
                          active
                            ? "border-accent bg-accent-soft/50 shadow-sm"
                            : "border-border bg-surface hover:border-accent-border hover:bg-surface-sunken/60"
                        }`}
                      >
                        {active ? <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-r bg-accent" aria-hidden /> : null}
                        <div className="flex items-center gap-1.5">
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span className="type-truncate text-[13px] font-semibold leading-tight text-ink-strong" title={o.name}>
                              {o.name}
                            </span>
                            <CountBadge
                              count={u.vouchers}
                              active={active}
                              title={plural(u.vouchers, "voucher", "vouchers")}
                            />
                          </div>
                          {canManageMasters ? (
                            <div className="-mr-0.5 flex shrink-0 items-center">
                              <IconButton title={`Edit ${o.name}`} onClick={() => openEditOverhead(o)}>
                                <Pencil className="h-3.5 w-3.5" />
                              </IconButton>
                              <IconButton title={`Delete ${o.name}`} tone="danger" onClick={() => handleDeleteOverhead(o)}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </IconButton>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </Panel>

            <Panel title="Selected overhead" subtitle="Usage this month and all time">
              {!selected ? (
                <EmptyState
                  icon={Layers}
                  title="Select an overhead category"
                  message="Pick an overhead on the left to see how it is used on vouchers."
                />
              ) : (
                <div className="space-y-4 text-[13px]">
                  <div>
                    <p className="text-[11.5px] font-semibold uppercase tracking-wider text-ink-muted">Overhead</p>
                    <h2 className="mt-1 text-[17px] font-semibold text-ink-strong">{selected.name}</h2>
                    <p className="mt-1 font-mono text-[12px] text-ink-muted">{selected.code}</p>
                  </div>
                  <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="rounded-card border border-border bg-surface-sunken/60 px-3 py-2.5">
                      <dt className="text-[12px] text-ink-muted">Vouchers</dt>
                      <dd className="mt-0.5 text-[15px] font-semibold tabular-nums text-ink-strong">
                        {usageFor(selected.id).vouchers}
                      </dd>
                    </div>
                    <div className="rounded-card border border-border bg-surface-sunken/60 px-3 py-2.5">
                      <dt className="text-[12px] text-ink-muted">Spent this month</dt>
                      <dd className="mt-0.5 text-[15px] font-semibold tabular-nums text-ink-strong">
                        {formatInr(usageFor(selected.id).spentThisMonth)}
                      </dd>
                    </div>
                  </dl>
                  <p className="text-[12.5px] leading-relaxed text-ink-secondary">
                    Expense category is entered as free text on Daily Expense Entry. Vendors for Paid To and people for
                    Payment By are managed under their own tabs.
                  </p>
                </div>
              )}
            </Panel>
          </div>
        </>
      ) : masterTab === "vendors" ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <StatTile icon={Users} label="Vendors" value={vendors.length} hint="Payees for Daily Expense Entry" />
            <StatTile icon={Building2} label="Active for entry" value={activeVendorCount} hint="Shown in Paid To dropdown" />
          </div>

          <Panel
            title="Vendors"
            subtitle="Managed separately from overhead categories"
            right={
              canManageMasters ? (
                <PrimaryButton icon={Plus} onClick={openAddVendor} className={PC_BTN}>
                  Add Vendor
                </PrimaryButton>
              ) : null
            }
            bodyClassName="!p-0"
          >
            <div className="border-b border-divider px-3 py-2.5">
              <SearchInput value={vendorSearch} onChange={setVendorSearch} placeholder="Search vendor or contact" />
            </div>
            {!vendors.length ? (
              <div className="p-4">
                <EmptyState
                  icon={Users}
                  title="No vendors yet"
                  message="Add vendors here so Daily Expense Entry can pick them for Paid To / Vendor Name."
                  action={
                    canManageMasters ? (
                      <PrimaryButton icon={Plus} onClick={openAddVendor} className={PC_BTN}>
                        Add Vendor
                      </PrimaryButton>
                    ) : null
                  }
                />
              </div>
            ) : !filteredVendors.length ? (
              <p className="py-8 text-center text-[13px] text-ink-muted">No vendors match your search.</p>
            ) : (
              <ul className="divide-y divide-divider">
                {filteredVendors.map((v) => {
                  const active = v.is_active !== false;
                  const contact = String(v.contact_num || "").trim();
                  return (
                    <li key={v.id} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-semibold text-ink-strong">{v.name}</p>
                        <p className="text-[11.5px] text-ink-muted">
                          {contact ? (
                            <span className="tabular-nums">{contact}</span>
                          ) : null}
                          {contact ? " · " : null}
                          {active ? "Active · available in Daily Expense Entry" : "Inactive · hidden from entry"}
                        </p>
                      </div>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                          active
                            ? "border-success-border bg-success-soft text-success"
                            : "border-border bg-surface-sunken text-ink-muted"
                        }`}
                      >
                        {active ? "Active" : "Inactive"}
                      </span>
                      {canManageMasters ? (
                        <div className="flex shrink-0 items-center">
                          <IconButton title={`Edit ${v.name}`} onClick={() => openEditVendor(v)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </IconButton>
                          <IconButton title={`Delete ${v.name}`} tone="danger" onClick={() => handleDeleteVendor(v)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </IconButton>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <StatTile
              icon={CreditCard}
              label="Payment By people"
              value={paymentByPeople.length}
              hint="Employees or custom names"
            />
            <StatTile
              icon={CreditCard}
              label="Active for entry"
              value={activePaymentByCount}
              hint="Shown in Payment By dropdown"
            />
          </div>

          <Panel
            title="Payment By Master"
            subtitle="Pick an employee from Employee Master, or type any custom name. Names only — not vendors or Payment Mode."
            right={
              canManageMasters ? (
                <PrimaryButton icon={Plus} onClick={openAddPaymentByPerson} className={PC_BTN}>
                  Add Payment By
                </PrimaryButton>
              ) : null
            }
            bodyClassName="!p-0"
          >
            <div className="border-b border-divider px-3 py-2.5">
              <SearchInput
                value={paymentBySearch}
                onChange={setPaymentBySearch}
                placeholder="Filter by name"
              />
            </div>
            {!paymentByPeople.length ? (
              <div className="p-4">
                <EmptyState
                  icon={CreditCard}
                  title="No Payment By people yet"
                  message={
                    canManageMasters
                      ? "Add an employee from Employee Master, or type any custom name, so Daily Expense Entry can use it."
                      : "Ask a Petty Cash master manager to add Payment By names."
                  }
                  action={
                    canManageMasters ? (
                      <PrimaryButton icon={Plus} onClick={openAddPaymentByPerson} className={PC_BTN}>
                        Add Payment By
                      </PrimaryButton>
                    ) : null
                  }
                />
              </div>
            ) : !filteredPaymentByPeople.length ? (
              <p className="py-8 text-center text-[13px] text-ink-muted">No people match your filter.</p>
            ) : (
              <ul className="divide-y divide-divider">
                {filteredPaymentByPeople.map((m) => {
                  const active = m.is_active !== false;
                  return (
                    <li key={m.id} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-semibold text-ink-strong">{m.name}</p>
                        <p className="text-[11.5px] text-ink-muted">
                          {active ? "Active · available in Daily Expense Entry" : "Inactive · hidden from entry"}
                        </p>
                      </div>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                          active
                            ? "border-success-border bg-success-soft text-success"
                            : "border-border bg-surface-sunken text-ink-muted"
                        }`}
                      >
                        {active ? "Active" : "Inactive"}
                      </span>
                      {canManageMasters ? (
                        <div className="flex shrink-0 items-center">
                          <IconButton title={`Edit ${m.name}`} onClick={() => openEditPaymentByPerson(m)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </IconButton>
                          <IconButton
                            title={`Remove ${m.name}`}
                            tone="danger"
                            onClick={() => handleDeletePaymentByPerson(m)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </IconButton>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </>
      )}

      {ohModal && canManageMasters ? (
        <OverheadModal
          initial={ohModal}
          overheads={overheads}
          onClose={() => setOhModal(null)}
          onSaved={(row, isNew) => {
            setOhModal(null);
            if (isNew && row?.id) setSelectedId(row.id);
          }}
        />
      ) : null}

      {vendorModal && canManageMasters ? (
        <VendorModal
          initial={vendorModal}
          vendors={vendors}
          onClose={() => setVendorModal(null)}
          onSaved={() => setVendorModal(null)}
        />
      ) : null}

      {paymentByModal && canManageMasters ? (
        <PaymentByPersonModal
          initial={paymentByModal}
          people={paymentByPeople}
          excludeEmployeeMasterIds={paymentByExcludeIds}
          existingNames={paymentByExistingNames}
          onClose={() => setPaymentByModal(null)}
          onSaved={() => {
            setPaymentByModal(null);
            setPaymentBySearch("");
          }}
        />
      ) : null}
    </div>
  );
}

function OverheadModal({ initial, overheads, onClose, onSaved }) {
  const isEdit = Boolean(initial.id);
  const [name, setName] = useState(initial.name || "");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const code = isEdit ? initial.code : previewNextOverheadCode(overheads);

  const submit = async (e) => {
    e?.preventDefault();
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) return setErr("Overhead category name is required");
    if (overheads.some((o) => o.id !== initial.id && norm(o.name) === norm(clean))) {
      return setErr("An overhead category with this name already exists");
    }
    setSaving(true);
    try {
      const row = isEdit ? await updateOverheadCategory(initial.id, clean) : await createOverheadCategory(clean);
      toast.success(isEdit ? "Overhead category updated" : "Overhead category added", clean);
      onSaved(row, !isEdit);
    } catch (ex) {
      setErr(ex.message);
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={isEdit ? "Edit Overhead Category" : "Add Overhead Category"}
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <SecondaryButton onClick={onClose} className={PC_BTN}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={submit} disabled={saving} className={PC_BTN}>
            {saving ? "Saving…" : "Save"}
          </PrimaryButton>
        </div>
      }
    >
      <form onSubmit={submit} noValidate className="space-y-4 text-[13px]">
        <FormField label="Overhead Category Name" required error={err} htmlFor="pc-oh-name">
          <input
            id="pc-oh-name"
            autoFocus
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
              setErr("");
            }}
            placeholder="e.g. Courier & Postage"
            className={`${PC_INPUT} ${err ? PC_INPUT_ERROR : ""}`}
          />
        </FormField>
        <FormField label="Code" hint={isEdit ? "Codes do not change." : "Generated automatically when you save."} htmlFor="pc-oh-code">
          <input id="pc-oh-code" value={code} readOnly className={`${PC_INPUT} bg-surface-sunken font-mono`} />
        </FormField>
      </form>
    </Modal>
  );
}

function VendorModal({ initial, vendors, onClose, onSaved }) {
  const isEdit = Boolean(initial.id);
  const [name, setName] = useState(initial.name || "");
  const [contactNum, setContactNum] = useState(initial.contact_num || "");
  const [isActive, setIsActive] = useState(initial.is_active !== false);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e) => {
    e?.preventDefault();
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) return setErr("Vendor name is required");
    if (vendors.some((v) => v.id !== initial.id && norm(v.name) === norm(clean))) {
      return setErr("A vendor with this name already exists");
    }
    setSaving(true);
    try {
      if (isEdit) {
        await updateVendor(initial.id, { name: clean, contactNum, isActive });
        toast.success("Vendor updated", clean);
      } else {
        await createVendor({ name: clean, contactNum });
        toast.success("Vendor added", clean);
      }
      onSaved();
    } catch (ex) {
      setErr(ex.message);
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={isEdit ? "Edit Vendor" : "Add Vendor"}
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <SecondaryButton onClick={onClose} className={PC_BTN}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={submit} disabled={saving} className={PC_BTN}>
            {saving ? "Saving…" : "Save"}
          </PrimaryButton>
        </div>
      }
    >
      <form onSubmit={submit} noValidate className="space-y-4 text-[13px]">
        <FormField label="Vendor Name" required error={err} htmlFor="pc-vendor-name">
          <input
            id="pc-vendor-name"
            autoFocus
            value={name}
            maxLength={120}
            onChange={(e) => {
              setName(e.target.value);
              setErr("");
            }}
            placeholder="e.g. ABC Stationery"
            className={`${PC_INPUT} ${err ? PC_INPUT_ERROR : ""}`}
          />
        </FormField>
        <FormField label="Contact Number" htmlFor="pc-vendor-contact">
          <input
            id="pc-vendor-contact"
            type="tel"
            inputMode="tel"
            value={contactNum}
            maxLength={20}
            onChange={(e) => setContactNum(e.target.value)}
            placeholder="e.g. 98765 43210"
            className={PC_INPUT}
          />
        </FormField>
        {isEdit ? (
          <label className="flex items-center gap-2 text-[13px] text-ink">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            Active (available in Daily Expense Entry)
          </label>
        ) : (
          <p className="text-[12px] text-ink-muted">New vendors are active immediately in Daily Expense Entry.</p>
        )}
      </form>
    </Modal>
  );
}

/** Autocomplete against Employee Master; typed text can also be saved as a custom name. */
function PaymentByNameField({
  id,
  value,
  onTyped,
  onSelectEmployee,
  excludeEmployeeMasterIds,
  excludeNames,
  autoFocus,
  error,
}) {
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const [hint, setHint] = useState("Type a name. Employee Master suggestions appear as you type.");
  const timer = useRef(null);
  const wrapRef = useRef(null);
  const pickedNameRef = useRef(null);
  const excludedNames = useMemo(
    () => new Set((excludeNames || []).map((n) => norm(n)).filter(Boolean)),
    [excludeNames]
  );

  useEffect(() => {
    if (!touched) return undefined;
    if (pickedNameRef.current != null && String(value || "") === pickedNameRef.current) {
      pickedNameRef.current = null;
      return undefined;
    }
    pickedNameRef.current = null;
    clearTimeout(timer.current);
    const q = String(value || "").trim();
    if (q.length < 2) {
      setResults([]);
      setSearching(false);
      setOpen(false);
      setHint(
        q.length === 1
          ? "Keep typing for Employee Master suggestions. You can also save this as a custom name."
          : "Type a name. Employee Master suggestions appear as you type."
      );
      return undefined;
    }
    setSearching(true);
    setHint("Select an employee, or save the typed name.");
    timer.current = setTimeout(async () => {
      try {
        const rows = await searchEmployeeNamesForPaymentBy(q, {
          excludeEmployeeMasterIds,
        });
        const available = rows.filter((r) => !excludedNames.has(norm(r.name)));
        setResults(available);
        setOpen(available.length > 0);
      } catch {
        setResults([]);
        setOpen(false);
      } finally {
        setSearching(false);
      }
    }, 250);
    return () => clearTimeout(timer.current);
  }, [value, excludeEmployeeMasterIds, excludedNames, touched]);

  useEffect(() => {
    const onDoc = (e) => {
      if (!wrapRef.current?.contains(e.target)) {
        setResults([]);
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  return (
    <div ref={wrapRef} className="relative">
      <input
        id={id}
        autoFocus={autoFocus}
        value={value}
        maxLength={120}
        autoComplete="off"
        onChange={(e) => {
          setTouched(true);
          onTyped?.(e.target.value);
        }}
        onFocus={() => {
          if (results.length) setOpen(true);
        }}
        placeholder="Type a name or pick an employee"
        className={`${PC_INPUT} ${error ? PC_INPUT_ERROR : ""}`}
      />
      {touched && (hint || searching) ? (
        <p className="mt-1.5 text-[11px] text-ink-muted">
          {searching ? "Searching Employee Master…" : hint}
        </p>
      ) : null}
      {open && results.length > 0 ? (
        <ul className="absolute z-30 mt-1 max-h-48 w-full overflow-y-auto rounded-md border border-border bg-surface shadow-card">
          {results.map((r) => (
            <li key={r.employeeMasterId}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-[13px] font-medium text-ink-strong hover:bg-surface-sunken"
                onClick={() => {
                  pickedNameRef.current = r.name;
                  onSelectEmployee?.(r);
                  setResults([]);
                  setOpen(false);
                }}
              >
                {r.name}
              </button>
            </li>
          ))}
        </ul>
      ) : touched && String(value || "").trim().length >= 2 && !searching ? (
        <p className="mt-1.5 text-[11px] text-ink-muted">
          No matching employee name. You can still save this custom name.
        </p>
      ) : null}
    </div>
  );
}

/** Add or edit a Payment By person — employee suggestion or custom text. */
function PaymentByPersonModal({
  initial,
  people,
  excludeEmployeeMasterIds,
  existingNames,
  onClose,
  onSaved,
}) {
  const isEdit = Boolean(initial.id);
  const [name, setName] = useState(initial.name || "");
  const [employeeMasterId, setEmployeeMasterId] = useState(initial.employee_master_id ?? null);
  const [linkedName, setLinkedName] = useState(
    initial.employee_master_id != null ? initial.name || "" : ""
  );
  const [isActive, setIsActive] = useState(initial.is_active !== false);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const suggestionExcludeIds = useMemo(() => {
    const currentId = initial.employee_master_id;
    return (excludeEmployeeMasterIds || []).filter((id) => String(id) !== String(currentId ?? ""));
  }, [excludeEmployeeMasterIds, initial.employee_master_id]);

  const suggestionExcludeNames = useMemo(() => {
    const current = norm(initial.name);
    return (existingNames || []).filter((n) => !isEdit || norm(n) !== current);
  }, [existingNames, initial.name, isEdit]);

  const handleTyped = (next) => {
    setName(next);
    setErr("");
    if (employeeMasterId != null && linkedName && norm(next) === norm(linkedName)) {
      setEmployeeMasterId(employeeMasterId);
      return;
    }
    if (isEdit && initial.employee_master_id != null && norm(next) === norm(initial.name)) {
      setEmployeeMasterId(initial.employee_master_id);
      setLinkedName(initial.name || "");
      return;
    }
    setEmployeeMasterId(null);
  };

  const handleSelectEmployee = (employee) => {
    setName(employee.name);
    setEmployeeMasterId(employee.employeeMasterId);
    setLinkedName(employee.name);
    setErr("");
  };

  const submit = async (e) => {
    e?.preventDefault();
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) return setErr("Payment By name is required");
    if ((people || []).some((p) => p.id !== initial.id && norm(p.name) === norm(clean))) {
      return setErr("A person with this Payment By name already exists");
    }
    const linkId =
      employeeMasterId != null && linkedName && norm(clean) === norm(linkedName)
        ? employeeMasterId
        : isEdit && initial.employee_master_id != null && norm(clean) === norm(initial.name)
          ? initial.employee_master_id
          : null;
    setSaving(true);
    try {
      if (isEdit) {
        await updatePaymentByPerson(initial.id, {
          name: clean,
          employeeMasterId: linkId,
          isActive,
        });
        toast.success("Payment By person updated", clean);
      } else {
        await createPaymentByPerson({
          name: clean,
          employeeMasterId: linkId,
        });
        toast.success("Added to Payment By Master", clean);
      }
      onSaved();
    } catch (ex) {
      setErr(ex.message);
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={isEdit ? "Edit Payment By Person" : "Add Payment By Person"}
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <SecondaryButton onClick={onClose} className={PC_BTN}>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={submit} disabled={saving} className={PC_BTN}>
            {saving ? "Saving…" : "Save"}
          </PrimaryButton>
        </div>
      }
    >
      <form onSubmit={submit} noValidate className="space-y-4 text-[13px]">
        <FormField
          label="Payment By name"
          required
          error={err}
          hint={isEdit ? undefined : "Pick a suggested employee, or type any custom name."}
          htmlFor="pc-payment-by-name"
        >
          <PaymentByNameField
            id="pc-payment-by-name"
            autoFocus
            value={name}
            error={Boolean(err)}
            excludeEmployeeMasterIds={suggestionExcludeIds}
            excludeNames={suggestionExcludeNames}
            onTyped={handleTyped}
            onSelectEmployee={handleSelectEmployee}
          />
        </FormField>
        {isEdit ? (
          <label className="flex items-center gap-2 text-[13px] text-ink">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            Active (available in Daily Expense Entry)
          </label>
        ) : (
          <p className="text-[12px] text-ink-muted">New names are active immediately in Daily Expense Entry.</p>
        )}
        {isEdit ? (
          <p className="text-[12px] text-ink-muted">
            Deactivating hides this name from new expenses without changing past vouchers.
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
