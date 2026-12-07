import React from "react";
import { FileSignature, Send, Upload, XCircle } from "lucide-react";
import { appointmentStatusMeta } from "./recruitmentConfig";
import { isConvertible, isConverted, letterAction } from "./recruitmentFlow";
import { prepareAppointmentLetter } from "./recruitmentService";
import { Card, EmptyState, FileButton, StatusPill, btn, fmtDate, runBusyAction } from "./RecruitmentUi";

const LIVE = ["generated", "sent", "viewed", "signed"];

export const liveAppointment = (appointments = []) => appointments.find((a) => LIVE.includes(a.status)) || null;

/** What can be done with the appointment letter now, most useful first. */
export function appointmentActions({ candidate, appointments, open }) {
  const letter = liveAppointment(appointments);
  if (candidate.outcome) return [];
  if (!letter) {
    return isConverted(candidate)
      ? [{ label: "Generate appointment letter", Icon: FileSignature, primary: true, onClick: () => open("appointment") }]
      : [];
  }
  const prepare = (label, primary) => ({
    label,
    Icon: FileSignature,
    primary,
    onClick: () => runBusyAction(() => prepareAppointmentLetter(letter.id), "Appointment letter ready", undefined, "Preparing appointment letter…"),
  });
  if (letter.status === "signed") return letter.generatedDoc ? [] : [prepare("Prepare letter", false)];
  if (!letter.generatedDoc) {
    return [prepare("Prepare letter", true), { label: "Cancel letter", Icon: XCircle, onClick: () => open("cancelAppointment", letter) }];
  }
  const sent = letter.status !== "generated";
  return [
    {
      label: sent ? "Resend letter" : "Send letter",
      Icon: Send,
      primary: !sent,
      onClick: () => open("email", { templateKey: "appointment_letter", relatedId: letter.id }),
    },
    {
      label: "Upload signed copy",
      Icon: Upload,
      primary: sent,
      onClick: () => open("upload", { kind: "appointment_signed", appointment: letter }),
    },
    prepare("Regenerate letter", false),
    { label: "Cancel letter", Icon: XCircle, onClick: () => open("cancelAppointment", letter) },
  ].sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));
}

/** The appointment letter of one candidate / employee: current status, actions and every letter issued. */
export default function AppointmentLetterSection({ candidate, appointments, canManage, open }) {
  const letter = liveAppointment(appointments);
  const actions = canManage ? appointmentActions({ candidate, appointments, open }) : [];
  if (!appointments.length && !isConverted(candidate)) {
    return (
      <EmptyState
        title="No appointment letter yet"
        message={isConvertible(candidate) ? "Convert to Employee Master first, then generate the letter here." : "The letter is generated here once the candidate is in Employee Master."}
      />
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">{letterAction(letter?.status) || "Signed appointment letter received"}</p>
          <p className="text-[11px] text-ink-secondary">
            {isConverted(candidate)
              ? `For employee ${[candidate.employeeCode, candidate.name].filter(Boolean).join(" · ")}. Position and joining date come from Employee Master.`
              : "Issued before conversion. It stays valid after the candidate is converted."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.map((a) => (
            <button key={a.label} type="button" className={a.primary ? btn.primary : btn.secondary} onClick={a.onClick}>
              <a.Icon className="h-3.5 w-3.5" /> {a.label}
            </button>
          ))}
        </div>
      </div>
      {appointments.length ? (
        <Card title="Letters issued">
          <ul className="divide-y divide-divider">
            {appointments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-[11px] text-ink">{a.letterNo}</span>
                  <span className="block text-[11px] text-ink-muted">
                    Joining {fmtDate(a.joiningDate)}
                    {a.reportingTo ? ` · reports to ${a.reportingTo}` : ""}
                    {a.generatedOn ? ` · generated ${fmtDate(a.generatedOn)}` : ""}
                    {a.sentOn ? ` · sent ${fmtDate(a.sentOn)}` : ""}
                    {a.signedOn ? ` · signed ${fmtDate(a.signedOn)}` : ""}
                  </span>
                  {a.closedReason ? <span className="block text-[11px] text-ink-secondary">{a.closedReason}</span> : null}
                </span>
                <StatusPill meta={appointmentStatusMeta(a.status)} />
                {a.generatedDoc?.objectKey ? (
                  <FileButton candidateId={candidate.id} category="appointment" file={a.generatedDoc} label="Letter" />
                ) : null}
                {a.signedDoc?.objectKey ? (
                  <FileButton candidateId={candidate.id} category="appointment" file={a.signedDoc} label="Signed copy" />
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
