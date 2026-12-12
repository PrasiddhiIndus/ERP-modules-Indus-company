import React, { useEffect, useMemo, useState } from "react";
import { FormField, InlineAlert, Modal, PrimaryButton, SecondaryButton, TinyInput, TinySelect } from "../../../components/erpUi";
import { PRIORITIES, TASK_TYPES } from "./constants";
import { todayIso } from "./taskLogic";

const blank = () => ({
  enquiryId: "",
  client: "",
  site: "",
  type: TASK_TYPES[0],
  prio: "Medium",
  desc: "",
  recv: todayIso(),
  asg: todayIso(),
  tgt: "",
  empCodes: [],
});

const fromTask = (t) => ({
  enquiryId: t.enquiryId || "",
  client: t.client,
  site: t.site,
  type: t.type,
  prio: t.prio,
  desc: t.desc,
  recv: t.recv,
  asg: t.asg,
  tgt: t.tgt,
  empCodes: [...t.empCodes],
});

const textareaCls =
  "w-full border border-border rounded-control px-2.5 py-2 text-xs bg-surface text-ink shadow-sm focus:border-accent focus:shadow-focus";

export function validateTaskForm(form) {
  const e = {};
  const v = (k) => String(form[k] || "").trim();
  if (!v("client")) e.client = "Required";
  else if (v("client").length > 200) e.client = "200 characters max";
  if (!v("site")) e.site = "Required";
  else if (v("site").length > 200) e.site = "200 characters max";
  if (!v("type")) e.type = "Required";
  if (!v("desc")) e.desc = "Required";
  else if (v("desc").length > 2000) e.desc = "2000 characters max";
  if (!v("recv")) e.recv = "Required";
  if (!v("asg")) e.asg = "Required";
  if (!v("tgt")) e.tgt = "Required";
  if (!form.empCodes.length) e.empCodes = "Select at least one employee";
  else if (form.empCodes.length > 20) e.empCodes = "20 employees max";
  if (v("asg") && v("recv") && v("asg") < v("recv")) e.asg = "Cannot be before the received date";
  if (v("tgt") && v("asg") && v("tgt") < v("asg")) e.tgt = "Cannot be before the assigned date";
  return e;
}

export default function TaskFormModal({ open, task, employees, lookups, busy, onClose, onSubmit }) {
  const editing = Boolean(task);
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [empQuery, setEmpQuery] = useState("");

  useEffect(() => {
    if (open) {
      setForm(task ? fromTask(task) : blank());
      setErrors({});
      setFormError("");
      setEmpQuery("");
    }
  }, [open, task]);

  const clearErr = (k) => setErrors((er) => (er[k] ? { ...er, [k]: undefined } : er));
  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    clearErr(k);
  };
  const toggleEmp = (code) => {
    setForm((f) => ({ ...f, empCodes: f.empCodes.includes(code) ? f.empCodes.filter((x) => x !== code) : [...f.empCodes, code] }));
    clearErr("empCodes");
  };

  const onEnquiry = (e) => {
    const id = e.target.value;
    const enq = lookups.enquiries.find((x) => x.id === id);
    setForm((f) => ({
      ...f,
      enquiryId: id,
      client: enq?.client || f.client,
      site: enq?.location || f.site,
    }));
    if (enq?.client) clearErr("client");
    if (enq?.location) clearErr("site");
  };

  // Assignable people come only from the Employee Workload Master; people already on the task
  // stay listed (and allowed by the database) even if they left it.
  const people = useMemo(() => {
    const list = [...employees];
    (task?.assignees || []).forEach((a) => {
      if (!list.some((e) => e.code === a.code)) list.push({ code: a.code, name: a.name, designation: a.designation });
    });
    const q = empQuery.trim().toLowerCase();
    return q ? list.filter((e) => `${e.name} ${e.designation || ""}`.toLowerCase().includes(q)) : list;
  }, [employees, task, empQuery]);

  const typeOptions = useMemo(() => (TASK_TYPES.includes(form.type) || !form.type ? TASK_TYPES : [form.type, ...TASK_TYPES]), [form.type]);

  const submit = async () => {
    const e = validateTaskForm(form);
    setErrors(e);
    if (Object.keys(e).length) {
      setFormError("Please fix the highlighted fields.");
      return;
    }
    setFormError("");
    const res = await onSubmit({
      ...form,
      client: form.client.trim(),
      site: form.site.trim(),
      desc: form.desc.trim(),
    });
    if (res && !res.ok) setFormError(res.error);
  };

  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title={editing ? `Edit Task · ${task.letterNo}` : "Allot New Task"}
      widthClass="max-w-3xl"
      footer={
        <div className="flex flex-wrap justify-end gap-2 w-full">
          <SecondaryButton onClick={onClose} disabled={busy}>Cancel</SecondaryButton>
          {!editing ? (
            <SecondaryButton
              disabled={busy}
              onClick={() => {
                setForm(blank());
                setErrors({});
                setFormError("");
              }}
            >
              Clear Form
            </SecondaryButton>
          ) : null}
          <PrimaryButton onClick={submit} disabled={busy}>
            {busy ? "Saving…" : editing ? "Save Changes" : "Allot & Issue Letter"}
          </PrimaryButton>
        </div>
      }
    >
      <div className="space-y-3.5">
        <InlineAlert tone="error">{formError}</InlineAlert>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <FormField label="Link to Enquiry (optional)" hint="Fills client and site from Enquiry Master.">
              <TinySelect value={form.enquiryId} onChange={onEnquiry} className="w-full">
                <option value="">Not linked</option>
                {lookups.enquiries.map((q) => (
                  <option key={q.id} value={q.id}>
                    #{q.serial ?? "—"} · {q.client || "No client"}{q.location ? ` · ${q.location}` : ""}
                  </option>
                ))}
              </TinySelect>
            </FormField>
          </div>
          <FormField label="Client Name" required error={errors.client}>
            <TinyInput value={form.client} onChange={set("client")} list="ta-client-list" placeholder="Search or type a client" className="w-full" maxLength={200} />
          </FormField>
          <FormField label="Site Location" required error={errors.site}>
            <TinyInput value={form.site} onChange={set("site")} list="ta-site-list" placeholder="Search or type a site" className="w-full" maxLength={200} />
          </FormField>
          <FormField label="Task Type" required error={errors.type}>
            <TinySelect value={form.type} onChange={set("type")} className="w-full">
              {typeOptions.map((t) => <option key={t}>{t}</option>)}
            </TinySelect>
          </FormField>
          <FormField label="Priority" required>
            <TinySelect value={form.prio} onChange={set("prio")} className="w-full">
              {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
            </TinySelect>
          </FormField>
          <div className="sm:col-span-2">
            <FormField label="Task Description" required error={errors.desc} hint={`${form.desc.length}/2000`}>
              <textarea rows={3} value={form.desc} onChange={set("desc")} className={textareaCls} placeholder="What needs to be done" maxLength={2000} />
            </FormField>
          </div>
        </div>

        <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
          <FormField label="Received Date" required error={errors.recv}>
            <TinyInput type="date" value={form.recv} onChange={set("recv")} className="w-full" />
          </FormField>
          <FormField label="Assigned Date" required error={errors.asg}>
            <TinyInput type="date" value={form.asg} onChange={set("asg")} className="w-full" />
          </FormField>
          <FormField label="Target Date" required error={errors.tgt}>
            <TinyInput type="date" value={form.tgt} onChange={set("tgt")} className="w-full" />
          </FormField>
        </div>

        <fieldset className="rounded-card border border-border p-3">
          <legend className="px-1 text-[11px] font-medium text-ink-secondary">
            Assigned To<span className="text-critical ml-0.5">*</span>
            <span className="text-ink-muted font-normal"> · {form.empCodes.length} selected · from Employee Workload Master</span>
          </legend>
          <TinyInput
            type="search"
            value={empQuery}
            onChange={(e) => setEmpQuery(e.target.value)}
            placeholder="Search Workload Master employees by name"
            className="w-full mb-2"
          />
          {people.length ? (
            <div className="grid gap-1.5 sm:grid-cols-2 max-h-[220px] overflow-y-auto pr-1">
              {people.map((e) => {
                const on = form.empCodes.includes(e.code);
                return (
                  <label
                    key={e.code}
                    className={`flex items-center gap-2 rounded-control border px-2.5 py-1.5 cursor-pointer transition-colors duration-theme ${
                      on ? "border-accent-border bg-accent-soft" : "border-border bg-surface hover:bg-row-hover"
                    }`}
                  >
                    <input type="checkbox" checked={on} onChange={() => toggleEmp(e.code)} className="accent-[var(--accent)]" />
                    <span className="min-w-0">
                      <span className="block text-xs text-ink-strong font-medium truncate">{e.name}</span>
                      <span className="block type-meta text-ink-muted truncate">{e.designation || "—"}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="type-meta text-ink-muted py-2">
              {employees.length
                ? "No employee matches this search."
                : "The Employee Workload Master has no active employees. An L1 user can add them in the Workload Master tab."}
            </p>
          )}
          {errors.empCodes ? <p className="text-[10px] text-critical mt-1">{errors.empCodes}</p> : null}
        </fieldset>

        <datalist id="ta-client-list">
          {lookups.clients.map((c) => <option key={c} value={c} />)}
        </datalist>
        <datalist id="ta-site-list">
          {lookups.sites.map((c) => <option key={c} value={c} />)}
        </datalist>
      </div>
    </Modal>
  );
}
