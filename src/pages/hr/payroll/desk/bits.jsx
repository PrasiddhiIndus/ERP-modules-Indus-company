import React from "react";
import { Modal, PrimaryButton, SecondaryButton } from "../../../../components/erpUi";

const TONE = {
  Locked: "bg-success-soft text-success border-success-border",
  Processed: "bg-info-soft text-info border-info-border",
  Ready: "bg-warning-soft text-warning border-warning-border",
  "On hold": "bg-critical-soft text-critical border-critical-border",
  "Attendance pending": "bg-critical-soft text-critical border-critical-border",
};

export function StatusPill({ label }) {
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${TONE[label] || "bg-surface-sunken text-ink-secondary border-border"}`}>
      {label}
    </span>
  );
}

export function Money({ value, strong }) {
  return <span className={`tabular-nums ${strong ? "font-semibold text-ink-strong" : ""}`}>{value}</span>;
}

export function ScrollTable({ children, maxHeight = "540px" }) {
  return (
    <div className="overflow-auto rounded-control border border-border" style={{ maxHeight }}>
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  );
}

export function Th({ children, num, className = "" }) {
  return (
    <th className={`sticky top-0 z-[1] bg-surface-sunken px-2.5 py-2 text-left text-[11px] font-semibold text-ink-secondary border-b border-border ${num ? "text-right tabular-nums" : ""} ${className}`}>
      {children}
    </th>
  );
}

export function Td({ children, num, className = "" }) {
  return (
    <td className={`px-2.5 py-2 border-b border-divider align-middle text-ink ${num ? "text-right tabular-nums" : ""} ${className}`}>
      {children}
    </td>
  );
}

export function Field({ label, children }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] text-ink-secondary min-w-[140px]">
      {label}
      {children}
    </label>
  );
}

export function inputClass() {
  return "h-9 rounded-control border border-border bg-surface px-2.5 text-xs text-ink";
}

export function HoldDialog({ open, title, onClose, onSave }) {
  const [reason, setReason] = React.useState("Attendance not confirmed");
  const [note, setNote] = React.useState("");
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
          <PrimaryButton
            onClick={() => {
              onSave(note.trim() ? `${reason} · ${note.trim()}` : reason);
              setNote("");
            }}
          >
            Hold salary
          </PrimaryButton>
        </div>
      }
    >
      <div className="space-y-3">
        <Field label="Reason">
          <select className={inputClass()} value={reason} onChange={(e) => setReason(e.target.value)}>
            {["Attendance not confirmed", "Bank details pending", "Documents pending", "Under reconciliation", "Client approval pending", "Other"].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </Field>
        <Field label="Note (optional)">
          <input className={inputClass()} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
