import React, { createContext, useContext, useEffect, useRef } from "react";
import { fmtPct, marginStatus } from "./calc";

/** Screen context: state, updaters, toasts and modals of the P&L screens. */
export const PlrContext = createContext(null);
export const usePlr = () => useContext(PlrContext);

export const READ_ONLY_NOTICE = "Read-only while P&L is being tested: creating, editing, saving and deleting are switched off.";
/** Tooltip for a disabled write control. */
export const RO_TITLE = "Switched off: P&L is read-only while it is being tested.";
/** True while the screens are read-only (writes switched off in config.js). */
export const useReadOnly = () => !!useContext(PlrContext)?.readOnly;
/** Tooltip for a write control the user's P&L permission does not allow. */
export const NO_EDIT_TITLE = "Your P&L access lets you view this site but not change it.";
/** Tooltip for a control only P&L administrators may use. */
export const ADMIN_ONLY_TITLE = "Only P&L administrators can do this.";

export function MarginChip({ margin }) {
  const { S } = usePlr();
  const st = marginStatus(S.settings, margin);
  return (
    <span className={`plr-margin-chip ${st.cls}`}>
      {fmtPct(margin)} · {st.label}
    </span>
  );
}

const SITE_STATUS_CLS = { Active: "ok", "On Hold": "warn", Completed: "neutral", Draft: "muted" };
export function SiteStatusPill({ status }) {
  return <span className={`plr-pill ${SITE_STATUS_CLS[status] || "muted"}`}>{status}</span>;
}

/** Variance status: positive variance = under budget. */
export function VariancePill({ diff }) {
  if (Math.abs(diff) < 1) return <span className="plr-pill muted">On Budget</span>;
  return diff > 0 ? <span className="plr-pill ok">Under</span> : <span className="plr-pill bad">Over</span>;
}

export function Stat({ label, value, foot, tone, size, highlight, children }) {
  return (
    <div className={`plr-stat ${highlight ? "highlight" : ""}`}>
      <div className="plr-stat-label">{label}</div>
      {children ?? <div className={`plr-stat-value ${tone || ""} ${size || ""}`}>{value}</div>}
      {foot != null && <div className="plr-stat-foot">{foot}</div>}
    </div>
  );
}

export function PageHead({ title, sub, children }) {
  return (
    <div className="plr-page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      <div className="spacer" />
      {children}
    </div>
  );
}

export function Card({ title, desc, actions, children, className = "" }) {
  return (
    <div className={`plr-card ${className}`}>
      {(title || actions) && (
        <div className="plr-card-head">
          <div>
            {title && <h2>{title}</h2>}
            {desc && <div className="desc">{desc}</div>}
          </div>
          <div className="spacer" />
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}

export function InfoNote({ tone = "", icon, children, style }) {
  return (
    <div className={`plr-info-note ${tone}`} style={style}>
      {icon && <span aria-hidden>{icon}</span>}
      <div>{children}</div>
    </div>
  );
}

export function Empty({ title, children }) {
  return (
    <div className="plr-empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** Indented tree label for table cells (ERP table shell forces cell padding, so indent inside). */
export function TreeLabel({ depth, isParent, collapsed, onToggle, children }) {
  return (
    <span className="plr-tree-cell">
      <span className="plr-indent" style={{ width: depth * 24 }} />
      {isParent ? (
        <button type="button" className={`plr-chev ${collapsed ? "closed" : ""}`} onClick={onToggle} aria-label={collapsed ? "Expand" : "Collapse"}>
          ▾
        </button>
      ) : (
        <span className="plr-chev-spacer" />
      )}
      {children}
    </span>
  );
}

export function Modal({ title, children, onClose, footer, size }) {
  const ref = useRef(null);
  useEffect(() => {
    const first = ref.current?.querySelector("input,select,textarea");
    if (first) setTimeout(() => first.focus(), 40);
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="plr-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`plr-modal ${size || ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="plr-modal-head">
          <h3>{title}</h3>
          <button type="button" className="plr-icon-btn plain" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="plr-modal-body">{children}</div>
        <div className="plr-modal-foot">{footer}</div>
      </div>
    </div>
  );
}

/** Standard modal footer: extra buttons, Cancel, primary confirm. */
export function ModalFooter({ onClose, onConfirm, confirmText = "Save", confirmClass = "plr-btn-primary", extra }) {
  return (
    <>
      {extra}
      <button type="button" className="plr-btn" onClick={onClose}>
        Cancel
      </button>
      <button type="button" className={`plr-btn ${confirmClass}`} onClick={onConfirm}>
        {confirmText}
      </button>
    </>
  );
}

export function Toasts({ items }) {
  return (
    <div className="plr-toast-stack" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`plr-toast ${t.type}`} role={t.type === "error" ? "alert" : undefined}>
          <span className="plr-toast-dot" />
          <span>{t.msg}</span>
        </div>
      ))}
    </div>
  );
}

/** Compact in-app confirmation: message, Cancel, and one or more action buttons (Esc / backdrop = cancel). */
export function ConfirmDialog({ title, message, actions, cancelLabel = "Cancel", resolve }) {
  const ref = useRef(null);
  useEffect(() => {
    const btns = ref.current?.querySelectorAll("button[data-k]");
    if (btns?.length) btns[btns.length - 1].focus();
    const onKey = (e) => e.key === "Escape" && resolve(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resolve]);
  return (
    <div className="plr-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && resolve(null)}>
      <div ref={ref} className="plr-dialog" role="alertdialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        {message && <p>{message}</p>}
        <div className="plr-dialog-actions">
          <button type="button" className="plr-btn" onClick={() => resolve(null)}>{cancelLabel}</button>
          {actions.map((a) => (
            <button key={a.key} type="button" data-k={a.key} className={`plr-btn ${a.kind === "danger" ? "plr-btn-danger" : a.kind === "primary" ? "plr-btn-primary" : ""}`} onClick={() => resolve(a.key)}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
