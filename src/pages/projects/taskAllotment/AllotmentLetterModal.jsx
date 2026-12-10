import React, { useRef } from "react";
import { Printer } from "lucide-react";
import { Modal, PrimaryButton, SecondaryButton } from "../../../components/erpUi";
import { fmtDate, fmtDateTime } from "./taskLogic";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Printable allotment letter for one task. */
export default function AllotmentLetterModal({ task, onClose }) {
  const paperRef = useRef(null);
  if (!task) return null;

  const print = () => {
    const w = window.open("", "_blank", "width=820,height=1000");
    if (!w) return;
    w.document.write(
      `<!doctype html><html><head><meta charset="utf-8"><title>${esc(task.letterNo)}</title><style>
      body{font-family:"IBM Plex Sans",system-ui,sans-serif;color:#12151A;margin:40px;font-size:13px;line-height:1.55}
      table{border-collapse:collapse;width:100%;margin:12px 0}td,th{border:1px solid #C5CED9;padding:6px 8px;text-align:left;vertical-align:top}
      th{background:#E8EEF5;width:32%;font-weight:600}h2{font-size:17px;margin:0 0 4px}
      </style></head><body>${paperRef.current?.innerHTML || ""}</body></html>`
    );
    w.document.close();
    w.focus();
    w.print();
  };

  const rows = [
    ["Client Name", task.client],
    ["Site Location", task.site],
    ["Task Type", task.type],
    ["Task Description", task.desc],
    ["Task Received Date", fmtDate(task.recv)],
    ["Assigned Date", fmtDate(task.asg)],
    ["Target Date", fmtDate(task.tgt)],
    ["Priority", task.prio],
  ];
  const acked = task.assignees.filter((a) => a.acknowledgedAt);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Allotment Letter · ${task.letterNo}`}
      widthClass="max-w-3xl"
      footer={
        <div className="flex flex-wrap justify-end gap-2 w-full">
          <SecondaryButton onClick={onClose}>Close</SecondaryButton>
          <PrimaryButton icon={Printer} onClick={print}>Print</PrimaryButton>
        </div>
      }
    >
      <div className="erp-paper rounded-card border border-border bg-white p-6 text-[13px] leading-relaxed text-ink">
        <div ref={paperRef}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2 style={{ fontSize: 17, fontWeight: 600, margin: 0 }}>Task Allotment</h2>
              <div className="text-ink-secondary">Projects Department</div>
            </div>
            <div style={{ textAlign: "right", fontFamily: "IBM Plex Mono, monospace", fontSize: 11 }}>
              <div>Ref: {task.letterNo}</div>
              <div>Date: {fmtDate(task.asg)}</div>
            </div>
          </div>

          <p style={{ marginTop: 18 }}>
            To,
            <br />
            {task.assignees.map((a) => (
              <React.Fragment key={a.code}>
                <strong>{a.name}</strong>
                {a.designation ? `, ${a.designation}` : ""} ({a.code})
                <br />
              </React.Fragment>
            ))}
          </p>

          <p style={{ marginTop: 12 }}>
            <strong>Subject:</strong> Allotment of task — {task.type} for {task.client}
          </p>
          <p style={{ marginTop: 12 }}>
            You are hereby allotted the following task. Please plan your work to complete it on or before the target date
            and keep the task status and comments updated in the Task Allotment register.
          </p>

          <table style={{ borderCollapse: "collapse", width: "100%", margin: "12px 0" }}>
            <tbody>
              {rows.map(([k, v]) => (
                <tr key={k}>
                  <th className="border border-border bg-surface-sunken px-2 py-1.5 text-left font-semibold w-[34%] align-top">{k}</th>
                  <td className="border border-border px-2 py-1.5 align-top whitespace-pre-wrap">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <p>Kindly acknowledge receipt of this letter.</p>

          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 40, gap: 24, flexWrap: "wrap" }}>
            <div>
              <div style={{ borderTop: "1px solid currentColor", paddingTop: 4, minWidth: 180 }}>{task.createdByName || "Projects Department"}</div>
              <div className="text-ink-muted" style={{ fontSize: 11 }}>Allotted by</div>
            </div>
            <div>
              <div style={{ borderTop: "1px solid currentColor", paddingTop: 4, minWidth: 180 }}>
                {acked.length
                  ? acked.map((a) => `${a.name} (${fmtDateTime(a.acknowledgedAt)})`).join(", ")
                  : "Pending acknowledgement"}
              </div>
              <div className="text-ink-muted" style={{ fontSize: 11 }}>Received by</div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
