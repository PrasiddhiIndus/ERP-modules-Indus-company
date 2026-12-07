import React, { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Calculator,
  CalendarPlus,
  ExternalLink,
  FilePlus2,
  FileSignature,
  Mail,
  MapPin,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Phone,
  PhoneCall,
  RotateCcw,
  Send,
  SkipForward,
  Upload,
  UserCheck,
  UserX,
  XCircle,
} from "lucide-react";
import { toast } from "../../../lib/toast";
import {
  CALL_OUTCOMES,
  CLOSE_OUTCOMES,
  SCREENING_RESULTS,
  STAGE_INDEX,
  appointmentStatusMeta,
  candidateStatusMeta,
  deliveryStatusMeta,
  interviewStatusMeta,
  offerMeta,
  offerStatusMeta,
  outcomeMeta,
  recommendationMeta,
} from "./recruitmentConfig";
import {
  addCandidateNote,
  bypassInterview,
  cancelAppointment,
  closeCandidate,
  getCandidateWorkspace,
  listRequisitions,
  markJoiningNoShow,
  moveCandidateStage,
  prepareOfferLetter,
  reopenCandidate,
  retryCommunication,
  setCandidateResume,
  updateCandidate,
  updateJoining,
  isRecruitmentConflict,
  withdrawOffer,
  attachRecruitmentCtcToEmployeeMaster,
} from "./recruitmentService";

const CANDIDATE_CONFLICT_MESSAGE =
  "This candidate was updated elsewhere. The latest data has been loaded. Please review and save again.";
import {
  ActionModal,
  AsyncBoundary,
  Avatar,
  Card,
  DetailGrid,
  EmptyState,
  Field,
  FileButton,
  FilePicker,
  ReadinessIndicator,
  ReasonModal,
  SegmentedToggle,
  StatusPill,
  Tabs,
  btn,
  fmtDate,
  fmtDateTime,
  fmtMoney,
  inputClass,
  hideRecruitmentBusy,
  runAction,
  runBusyAction,
  showRecruitmentBusy,
  textareaClass,
  useCapabilities,
  useRecruitmentData,
} from "./RecruitmentUi";
import { hasOfferSignedCopy, isConvertible, journeySteps, letterAction, nextAction } from "./recruitmentFlow";
import AppointmentLetterSection, { appointmentActions, liveAppointment } from "./AppointmentLetterSection";
import ActivityTimeline from "./ActivityTimeline";
import InterviewDetailDrawer from "./InterviewDetailDrawer";
import ScheduleInterviewModal from "./ScheduleInterviewModal";
import {
  AppointmentModal,
  ConvertModal,
  DocumentChecklist,
  MarkJoinedModal,
  OfferModal,
  OfferResponseModal,
  ScreeningModal,
  SendEmailModal,
  UploadModal,
} from "./RecruitmentForms";
import { Modal } from "../components/AdminUi";
import CtcCalculator from "../salaryAdmin/CtcCalculator";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "screening", label: "Screening" },
  { key: "interviews", label: "Interviews" },
  { key: "offers", label: "Offer" },
  { key: "appointment", label: "Appointment letter" },
  { key: "documents", label: "Documents" },
  { key: "activity", label: "Activity" },
];

export default function Candidate360Page() {
  const { candidateId } = useParams();
  const { data, loading, error, reload } = useRecruitmentData(() => getCandidateWorkspace(candidateId), [candidateId]);

  return (
    <div className="space-y-3">
      <Link to=".." relative="path" className="inline-flex items-center gap-1 text-xs font-medium text-ink-secondary hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" /> All candidates
      </Link>
      <AsyncBoundary loading={loading} error={error} onRetry={reload} rows={6}>
        {data ? <Workspace data={data} onReload={reload} /> : null}
      </AsyncBoundary>
    </div>
  );
}

function StageTracker({ candidate }) {
  const steps = journeySteps(candidate);
  return (
    <ol className="flex min-w-max items-center" aria-label="Recruitment journey">
      {steps.map((s, i) => (
        <li key={s.key} className="flex items-center" aria-current={s.state === "active" ? "step" : undefined}>
          <span className="flex flex-col items-center gap-1 px-1">
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-semibold ${
                s.state === "done"
                  ? "border-success bg-success text-white"
                  : s.state === "stopped"
                    ? "border-critical bg-critical text-white"
                    : s.state === "active"
                      ? "border-accent bg-accent text-white"
                      : "border-border bg-surface text-ink-muted"
              }`}
            >
              {s.state === "done" ? "✓" : s.state === "stopped" ? "✕" : i + 1}
            </span>
            <span className={`whitespace-nowrap text-[10px] ${s.state === "active" ? "font-semibold text-ink" : "text-ink-muted"}`}>{s.label}</span>
          </span>
          {i < steps.length - 1 ? <span className={`mb-4 h-px w-6 ${s.state === "done" ? "bg-success" : "bg-border"}`} aria-hidden /> : null}
        </li>
      ))}
    </ol>
  );
}

/** Date of joining and conversion, from an accepted or skipped offer. */
function JoiningConversion({ candidate: c, caps, open }) {
  const [date, setDate] = useState(c.expectedJoining || "");
  const [saving, setSaving] = useState(false);
  useEffect(() => setDate(c.expectedJoining || ""), [c.id, c.expectedJoining]);
  const changed = Boolean(date) && date !== (c.expectedJoining || "");
  const canPlan = caps.joining && changed && date >= new Date().toLocaleDateString("en-CA");
  return (
    <div className="flex w-full flex-wrap items-end gap-2 rounded-md border border-border bg-surface px-3 py-2.5">
      <Field label="Date of joining" className="w-44">
        <input type="date" className={inputClass} value={date} onChange={(e) => setDate(e.target.value)} disabled={!caps.joining || saving} />
      </Field>
      {canPlan ? (
        <button
          type="button"
          className={btn.secondary}
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            await runAction(() => updateJoining(c.id, date, null, c.version), "Date of joining saved");
            setSaving(false);
          }}
        >
          Save date
        </button>
      ) : null}
      {caps.conversion && caps.joining ? (
        <button type="button" className={btn.primary} onClick={() => open("convert", { joiningDate: date })}>
          <UserCheck className="h-3.5 w-3.5" /> Convert to Employee Master
        </button>
      ) : (
        <p className="text-[11px] text-ink-muted">Converting needs Recruitment joining and conversion access.</p>
      )}
      <Link to={`/app/admin/employee/onboarding?candidate=${c.id}`} className={btn.secondary}>
        <ExternalLink className="h-3.5 w-3.5" /> Employee details
      </Link>
    </div>
  );
}

function EditProfileModal({ open, candidate, onClose, onReload }) {
  const [form, setForm] = useState({});
  const [requisitions, setRequisitions] = useState([]);
  const canChangeRequisition = candidate && STAGE_INDEX[candidate.stage] < STAGE_INDEX.offer;
  // Seed form when the modal opens (or candidate id changes). Do not reset on version
  // refresh after a conflict — keep the user's unsaved edits for review.
  useEffect(() => {
    if (!open || !candidate) return;
    setForm({
      fullName: candidate.name,
      phone: candidate.phone,
      email: candidate.email,
      alternatePhone: candidate.alternatePhone,
      qualification: candidate.qualification,
      experienceYears: candidate.experienceYears ?? "",
      currentCompany: candidate.currentCompany,
      currentDesignation: candidate.currentDesignation,
      currentLocation: candidate.currentLocation,
      homeTown: candidate.homeTown,
      expectedCtc: candidate.expectedSalary ?? "",
      noticePeriodDays: candidate.noticePeriodDays ?? "",
      skills: candidate.skills,
      requisitionId: candidate.requisitionId || "",
    });
    const canLink = STAGE_INDEX[candidate.stage] < STAGE_INDEX.offer;
    if (canLink) {
      listRequisitions()
        .then((reqs) => setRequisitions(reqs.filter((r) => ["approved", "open"].includes(r.status))))
        .catch(() => setRequisitions([]));
    } else {
      setRequisitions([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally omit candidate.version
  }, [open, candidate?.id]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const fields = [
    ["fullName", "Full name"],
    ["phone", "Mobile number"],
    ["email", "Email"],
    ["alternatePhone", "Alternate phone"],
    ["qualification", "Qualification"],
    ["experienceYears", "Experience (years)", "number"],
    ["currentCompany", "Current company"],
    ["currentDesignation", "Current designation"],
    ["currentLocation", "Current location"],
    ["homeTown", "Home town"],
    ["expectedCtc", "Expected salary (monthly)", "number"],
    ["noticePeriodDays", "Notice period (days)", "number"],
  ];
  const mustKeepRequisition = canChangeRequisition && STAGE_INDEX[candidate.stage] >= STAGE_INDEX.interview;
  return (
    <ActionModal
      open={open}
      title="Edit profile"
      onClose={onClose}
      widthClass="max-w-2xl"
      canSubmit={!mustKeepRequisition || Boolean(form.requisitionId)}
      onSubmit={async () => {
        try {
          await updateCandidate(candidate.id, form, candidate.version);
          toast.success("Profile updated");
          onClose();
          await onReload?.();
        } catch (err) {
          if (isRecruitmentConflict(err)) {
            await onReload?.();
            toast.warning("Update conflict", CANDIDATE_CONFLICT_MESSAGE);
            throw new Error(CANDIDATE_CONFLICT_MESSAGE);
          }
          throw err;
        }
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {canChangeRequisition ? (
          <Field label={mustKeepRequisition ? "Requisition *" : "Requisition"} className="sm:col-span-2">
            <select className={inputClass} value={form.requisitionId ?? ""} onChange={set("requisitionId")}>
              {!mustKeepRequisition ? <option value="">Not linked yet</option> : null}
              {requisitions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.requisitionNo} · {r.designation}
                </option>
              ))}
            </select>
            {!candidate.requisitionId ? (
              <p className="mt-1.5 text-[11px] text-ink-muted">Link an approved opening before scheduling an interview.</p>
            ) : null}
          </Field>
        ) : null}
        {fields.map(([k, label, type]) => (
          <Field key={k} label={label}>
            <input type={type || "text"} className={inputClass} value={form[k] ?? ""} onChange={set(k)} />
          </Field>
        ))}
        <Field label="Skills" className="sm:col-span-2">
          <input className={inputClass} value={form.skills ?? ""} onChange={set("skills")} />
        </Field>
      </div>
    </ActionModal>
  );
}

function CloseCandidateModal({ open, candidate, onClose }) {
  const [outcome, setOutcome] = useState("rejected");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (open) {
      setOutcome("rejected");
      setReason("");
    }
  }, [open]);
  return (
    <ActionModal
      open={open}
      title={`Close candidate · ${candidate?.name || ""}`}
      description="Open interviews, offers and letters are cancelled. The record stays in history and can be reopened."
      onClose={onClose}
      tone="danger"
      submitLabel="Close candidate"
      canSubmit={reason.trim().length > 0}
      onSubmit={async () => {
        await closeCandidate(candidate.id, outcome, reason.trim(), candidate.version);
        toast.success(`Candidate marked ${outcomeMeta(outcome).label.toLowerCase()}`);
        onClose();
      }}
    >
      <Field label="Outcome">
        <select className={inputClass} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          {CLOSE_OUTCOMES.map((k) => (
            <option key={k} value={k}>
              {outcomeMeta(k).label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Reason *">
        <textarea className={textareaClass} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </ActionModal>
  );
}

function NoteModal({ open, candidate, onClose }) {
  const [note, setNote] = useState("");
  useEffect(() => {
    if (open) setNote("");
  }, [open]);
  return (
    <ActionModal
      open={open}
      title="Add note"
      onClose={onClose}
      submitLabel="Add note"
      canSubmit={note.trim().length > 0}
      onSubmit={async () => {
        await addCandidateNote(candidate.id, note.trim());
        toast.success("Note added to timeline");
        onClose();
      }}
    >
      <Field label="Note">
        <textarea className={textareaClass} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
      </Field>
    </ActionModal>
  );
}

function ResumeModal({ open, candidate, onClose }) {
  const [file, setFile] = useState(null);
  useEffect(() => {
    if (open) setFile(null);
  }, [open]);
  return (
    <ActionModal
      open={open}
      title="Upload resume"
      onClose={onClose}
      submitLabel="Upload"
      canSubmit={Boolean(file)}
      onSubmit={async () => {
        await setCandidateResume(candidate.id, file);
        toast.success("Resume uploaded");
        onClose();
      }}
    >
      <FilePicker label="Resume" onChange={setFile} />
    </ActionModal>
  );
}

/** The single most relevant action for the candidate's current stage. */
function NextStep({ data, caps, open, showTab }) {
  const { candidate: c, interviews, offers, appointments, screenings } = data;
  const offer = offers.find((o) => ["draft", "generated", "sent", "viewed", "accepted"].includes(o.status));
  const appt = liveAppointment(appointments);
  // Reschedule keeps the old row (status=rescheduled) with its original date. Interviews are
  // ordered by scheduled_at, so that superseded row can sort above the new/attended one and
  // block "Record evaluation" / further process — ignore cancelled & rescheduled here.
  const liveInterviews = interviews.filter((i) => !["rescheduled", "cancelled"].includes(i.status));
  const scheduled = liveInterviews.find((i) => i.status === "scheduled");
  const latest = liveInterviews[0] || null;
  const passed = screenings.some((s) => s.kind === "screening" && s.result === "pass");

  let title = "";
  let hint = "";
  const actions = [];
  const add = (cap, label, onClick, Icon, primary = false, extra = {}) => {
    if (caps[cap]) actions.push({ label, onClick, Icon, primary, ...extra });
  };

  if (c.outcome) {
    title = `Closed — ${outcomeMeta(c.outcome).label}`;
    hint = c.outcomeReason;
    add("candidates", "Reopen", () => open("reopen"), RotateCcw, true);
  } else {
    switch (c.stage) {
      case "new":
        title = "Contact the candidate";
        hint = "Log the call and start screening.";
        add("candidates", "Log call / screening", () => open("screening"), PhoneCall, true);
        add("candidates", "Move to Screening", () => runAction(() => moveCandidateStage(c.id, "screening", null, c.version), "Moved to Screening"), ArrowRight);
        break;
      case "screening":
        title = passed ? "Screening passed — shortlist the candidate" : "Complete screening";
        hint = passed ? "" : "Record a passed screening to shortlist.";
        add("candidates", "Log call / screening", () => open("screening"), PhoneCall, !passed);
        if (passed) add("candidates", "Shortlist", () => runAction(() => moveCandidateStage(c.id, "shortlisted", null, c.version), "Shortlisted"), ArrowRight, true);
        break;
      case "shortlisted":
        title = "Schedule the interview";
        hint = c.requisitionId
          ? "Or skip interview and prepare the offer directly."
          : "Link an approved requisition before scheduling or preparing an offer.";
        add("interviews", "Schedule interview", () => open("schedule"), CalendarPlus, true);
        if (caps.candidates && caps.offers) {
          actions.push({
            label: "Bypass interview & prepare offer",
            onClick: () => open("bypassInterview"),
            Icon: SkipForward,
            primary: false,
          });
        }
        if (!c.requisitionId) add("candidates", "Link requisition", () => open("edit"), Pencil);
        break;
      case "interview":
        if (scheduled) {
          title = `Interview on ${fmtDateTime(scheduled.scheduledAt)}`;
          hint = scheduled.inviteSentAt ? "Invitation sent." : "Invitation not sent yet.";
          add("interviews", "Open interview", () => open("interview", scheduled), CalendarPlus, true);
        } else if (latest?.status === "evaluated" && ["hire", "strong_hire"].includes(latest.recommendation)) {
          title = `Recommended: ${recommendationMeta(latest.recommendation).label}`;
          add("candidates", "Select candidate", () => runAction(() => moveCandidateStage(c.id, "selected", null, c.version), "Candidate selected"), UserCheck, true);
          add("interviews", "Schedule another round", () => open("schedule"), CalendarPlus);
        } else if (latest?.status === "attended") {
          title = "Record the interview evaluation";
          add("interviews", "Record evaluation", () => open("interview", latest), Pencil, true);
        } else {
          title = latest ? `Last interview: ${interviewStatusMeta(latest.status).label}` : "Interview";
          if (latest) add("interviews", "Open interview", () => open("interview", latest), CalendarPlus, true);
          add("interviews", "Schedule another round", () => open("schedule"), CalendarPlus);
        }
        if (caps.candidates && caps.offers) {
          actions.push({
            label: "Bypass interview & prepare offer",
            onClick: () => open("bypassInterview"),
            Icon: SkipForward,
            primary: false,
          });
        }
        break;
      case "selected":
        title = offer ? "Finish and generate the offer" : "Prepare the offer";
        hint = "Or skip the offer letter and go straight to the date of joining and conversion.";
        add("offers", offer ? "Edit & generate offer" : "Prepare offer", () => open("offer", offer || null), FilePlus2, true);
        if (caps.joining && caps.conversion) {
          add("offers", "Skip offer letter", () => open("convert", { skipOffer: true }), SkipForward);
        }
        break;
      case "offer":
        if (offer && !offer.generatedDoc) {
          title = "Offer letter document pending";
          add(
            "offers",
            "Prepare letter",
            () => runBusyAction(() => prepareOfferLetter(offer.id), "Offer letter ready", undefined, "Generating offer letter…"),
            FileSignature,
            true
          );
        } else if (offer?.status === "generated") {
          title = `Send offer ${offer.offerNo}`;
          hint = `Valid until ${fmtDate(offer.validUntil)}.`;
          add("offers", "Send offer", () => open("email", { templateKey: "offer_letter", relatedId: offer.id }), Send, true);
          add("offers", "Edit & regenerate letter", () => open("offer", offer), Pencil);
          if (offer.generatedDoc) {
            add(
              "offers",
              "Regenerate letter",
              () => runBusyAction(() => prepareOfferLetter(offer.id), "Offer letter regenerated", undefined, "Regenerating offer letter…"),
              FileSignature
            );
          }
        } else if (offer) {
          title = `Awaiting response · ${offerStatusMeta(offer.status).label}`;
          hint = `Valid until ${fmtDate(offer.validUntil)}. The candidate can respond from the secure link.`;
          add("offers", "Record response", () => open("offerResponse", offer), FileSignature, true);
          add("offers", "Resend offer", () => open("email", { templateKey: "offer_letter", relatedId: offer.id }), Send);
          if (["sent", "viewed"].includes(offer.status)) {
            add("offers", "Edit & regenerate letter", () => open("offer", offer), Pencil);
          }
          if (offer.generatedDoc) {
            add(
              "offers",
              "Regenerate letter",
              () => runBusyAction(() => prepareOfferLetter(offer.id), "Offer letter regenerated", undefined, "Regenerating offer letter…"),
              FileSignature
            );
          }
        }
        if (offer) add("offers", "Withdraw offer", () => open("withdrawOffer", offer), XCircle);
        break;
      case "offer_accepted":
        title = nextAction(c);
        hint = `${c.offerSkipped ? "Offer letter skipped." : "Offer accepted."} The appointment letter is generated after conversion.`;
        if (offer && !offer.skipped) add("offers", "Edit & regenerate letter", () => open("offer", offer), Pencil);
        add("joining", "Did not join", () => open("noShow"), UserX);
        break;
      case "appointment":
        title = nextAction(c);
        hint = `Appointment letter ${appt?.letterNo || ""} is ${appointmentStatusMeta(appt?.status).label.toLowerCase()}. It can be finished before or after conversion.`;
        if (appt) actions.push({ label: "Open appointment letter", Icon: FileSignature, onClick: () => showTab("appointment") });
        break;
      case "documents":
        title = nextAction(c);
        hint = `Documents ${c.documents.verified}/${c.documents.total} verified${
          c.documents.requiredTotal
            ? ` (${c.documents.requiredVerified}/${c.documents.requiredTotal} mandatory)`
            : ""
        }${c.documents.toReview ? `, ${c.documents.toReview} waiting for review` : ""}. The rest can be completed in Employee Master after conversion.`;
        add("documents", "Request documents", () => open("email", { templateKey: "document_request" }), Send);
        break;
      case "ready_to_join":
        title = nextAction(c);
        hint = "Appointment letter signed and mandatory documents verified.";
        add("joining", "Mark joined only", () => open("joined"), UserCheck);
        add("joining", "Send joining reminder", () => open("email", { templateKey: "joining_reminder" }), Send);
        add("joining", "Did not join", () => open("noShow"), UserX);
        break;
      case "joined":
        title = "Convert to Employee Master";
        hint = `Joined ${fmtDate(c.actualJoining)}. Mandatory employee details must be complete in Onboarding.`;
        add("conversion", "Convert to Employee Master", () => open("convert"), UserCheck, true);
        actions.push({ label: "Employee details", href: `/app/admin/employee/onboarding?candidate=${c.id}`, Icon: ExternalLink });
        break;
      case "employee_created":
        title = letterAction(appt?.status) || "All steps complete";
        hint = `Converted to Employee Master${c.employeeCode ? ` · employee code ${c.employeeCode}` : ""}${c.convertedAt ? ` · ${fmtDate(c.convertedAt)}` : ""}${c.convertedBy ? ` by ${c.convertedBy}` : ""}.`;
        if (caps.offers) {
          // The rest (regenerate, cancel) is in the Appointment letter section.
          actions.push(...appointmentActions({ candidate: c, appointments, open }).slice(0, 2).filter((a) => a.label !== "Cancel letter"));
        }
        if (c.employeeMasterId) {
          actions.push({ label: "Open in Employee Master", href: `/app/admin/employee/master/${c.employeeMasterId}`, Icon: ExternalLink });
        }
        if (c.employeeMasterId && (c.expectedSalary > 0 || c.expectedCtcBreakup)) {
          add(
            "conversion",
            "Sync CTC to Employee Master",
            async () => {
              showRecruitmentBusy("Syncing recruitment CTC…");
              try {
                const out = await attachRecruitmentCtcToEmployeeMaster(c.id, c.employeeMasterId);
                if (out?.status === "saved") {
                  toast.success(
                    "CTC saved on Employee Master",
                    out.ctcMonthly
                      ? `₹${Number(out.ctcMonthly).toLocaleString("en-IN")} / month · ${out.employeeName || c.name || "employee"}`
                      : undefined
                  );
                  return;
                }
                if (out?.status === "skipped") {
                  toast.error(
                    "CTC not updated",
                    out.reason === "ctc_exists"
                      ? "This employee already has a CTC profile in Salary Admin — recruitment CTC was not overwritten."
                      : out.message || "CTC was not updated."
                  );
                  return;
                }
                toast.error("Could not sync CTC", out?.message || "Please try again.");
              } catch (err) {
                toast.error("Could not sync CTC", err?.message || "Please try again.");
              } finally {
                hideRecruitmentBusy();
              }
            },
            Calculator
          );
        }
        break;
      default:
        break;
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-divider bg-surface-sunken/50 px-4 py-3">
      <div className="self-start border-r border-divider pr-4">
        <p className="type-mono-caption">Current stage</p>
        <p className="text-sm font-semibold text-ink">{candidateStatusMeta(c).label}</p>
      </div>
      <div className="min-w-0 flex-1">
        <p className="type-mono-caption">Next step</p>
        <p className="text-sm font-semibold text-ink">{title}</p>
        {hint ? <p className="text-[11px] text-ink-secondary">{hint}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {actions.map((a) =>
          a.href ? (
            <Link key={a.label} to={a.href} className={a.primary ? btn.primary : btn.secondary}>
              <a.Icon className="h-3.5 w-3.5" /> {a.label}
            </Link>
          ) : (
            <button key={a.label} type="button" className={a.primary ? btn.primary : btn.secondary} onClick={a.onClick}>
              <a.Icon className="h-3.5 w-3.5" /> {a.label}
            </button>
          )
        )}
      </div>
      {isConvertible(c) && c.stage !== "joined" ? <JoiningConversion candidate={c} caps={caps} open={open} /> : null}
    </div>
  );
}

function Workspace({ data, onReload }) {
  const caps = useCapabilities();
  const { candidate: c, requisition, screenings, interviews, offers, appointments, documents, communications, activity } = data;
  const [params] = useSearchParams();
  const [tab, setTab] = useState(() => (TABS.some((t) => t.key === params.get("tab")) ? params.get("tab") : "overview"));
  const [activityView, setActivityView] = useState("timeline");
  const [modal, setModal] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Track the latest known version so a successful save updates it before follow-ups.
  const [candidateVersion, setCandidateVersion] = useState(c.version);
  useEffect(() => {
    setCandidateVersion(c.version);
  }, [c.id, c.version]);
  const open = (name, payload = null) => {
    setMenuOpen(false);
    setModal({ name, payload });
  };
  const close = () => setModal(null);
  const is = (name) => modal?.name === name;
  // Before conversion the linked record is only an onboarding draft: CTC stays on the candidate.
  const salaryEmployeeId = c.stage === "employee_created" ? c.employeeMasterId : null;

  const saveCandidateCtc = async ({ ctc, display }) => {
    if (ctc == null || !Number.isFinite(Number(ctc)) || Number(ctc) <= 0) {
      toast.error("Calculate a valid CTC before saving.");
      return;
    }
    if (!display || typeof display !== "object" || !(Number(display.ctc) > 0)) {
      toast.error("Calculate a valid CTC breakup before saving.");
      return;
    }
    try {
      // Persist exact calculator annexure components (offer/appointment letters read this snapshot).
      const { validation: _validation, ...raw } = display;
      const breakup = Object.fromEntries(
        Object.entries(raw).map(([k, v]) => {
          if (typeof v === "number" && Number.isFinite(v)) return [k, Math.round(v)];
          return [k, v];
        })
      );
      showRecruitmentBusy(
        salaryEmployeeId ? "Saving CTC to Employee Master…" : "Saving candidate CTC…",
        salaryEmployeeId
          ? `${c.name || "Employee"}${c.employeeCode ? ` · ${c.employeeCode}` : ""}`
          : "Used on offer letters; applied to Employee Master when the employee is created."
      );
      const saved = await updateCandidate(
        c.id,
        { expectedCtc: Number(ctc), expectedCtcBreakup: breakup },
        candidateVersion
      );
      if (saved?.version != null) setCandidateVersion(saved.version);

      const openOffer = (offers || []).find((o) =>
        ["generated", "sent", "viewed", "accepted"].includes(o.status)
      );
      if (openOffer?.id) {
        try {
          await prepareOfferLetter(openOffer.id);
        } catch {
          /* letter can be regenerated before send */
        }
      }

      // When already linked/converted, push the same calculator breakup onto that Employee Master id
      // so Salary Processing / Annexure CTC see it under the employee name & code.
      let ctcAttach = null;
      if (salaryEmployeeId) {
        ctcAttach = await attachRecruitmentCtcToEmployeeMaster(c.id, salaryEmployeeId);
      }

      hideRecruitmentBusy();

      const amount = `₹${Number(ctc).toLocaleString("en-IN")} / month`;
      if (ctcAttach?.status === "saved") {
        toast.success(
          "CTC saved on Employee Master",
          `${amount} · ${ctcAttach.employeeName || c.name || "employee"}${
            ctcAttach.employeeCode || c.employeeCode
              ? ` (${ctcAttach.employeeCode || c.employeeCode})`
              : ""
          } — ready for Salary Processing`
        );
      } else if (ctcAttach?.status === "skipped" && ctcAttach.reason === "ctc_exists") {
        toast.success(
          "CTC saved on candidate",
          `${amount}. ${ctcAttach.employeeName || c.name || "This employee"} already has a CTC in Salary Admin — open Employee Master to revise it.`
        );
      } else if (ctcAttach?.status === "error" || ctcAttach?.status === "missing_ctc") {
        toast.warning(
          "CTC saved on candidate only",
          ctcAttach.message || "Could not write Employee Master CTC. Use Sync CTC or Salary Admin."
        );
      } else if (salaryEmployeeId) {
        toast.success("CTC saved", `${amount} on candidate${ctcAttach?.message ? ` — ${ctcAttach.message}` : ""}`);
      } else {
        toast.success(
          "CTC saved on candidate",
          `${amount} — used on offer & appointment letters. It will hit Employee Master when you create/link the employee.`
        );
      }
      close();
      await onReload?.();
    } catch (err) {
      hideRecruitmentBusy();
      if (isRecruitmentConflict(err)) {
        await onReload?.();
        toast.warning("Update conflict", CANDIDATE_CONFLICT_MESSAGE);
        return;
      }
      toast.error("Could not save CTC", err?.message || "Please try again.");
    }
  };

  const tabs = TABS.map((t) => ({
    ...t,
    count: { interviews: interviews.length, offers: offers.length || undefined, appointment: appointments.length || undefined, documents: documents.length || undefined, activity: activity.length || undefined }[t.key],
  }));

  return (
    <div className="space-y-3">
      <section className="rounded-card border border-border bg-surface shadow-card">
        <div className="flex flex-wrap items-start gap-4 p-4">
          <Avatar name={c.name} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-ink">{c.name}</h2>
              <StatusPill meta={candidateStatusMeta(c)} />
              <span className="font-mono text-[11px] text-ink-muted">{c.candidateNo}</span>
            </div>
            <p className="mt-0.5 text-xs text-ink-secondary">
              {[c.designation, c.requisitionNo, c.source ? `Source: ${c.source}` : null, c.referredByName ? `Referred by ${c.referredByName}` : null].filter(Boolean).join(" · ")}
            </p>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-secondary">
              {c.phone ? (
                <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 hover:text-ink">
                  <Phone className="h-3 w-3" /> {c.phone}
                </a>
              ) : null}
              {c.email ? (
                <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1 hover:text-ink">
                  <Mail className="h-3 w-3" /> {c.email}
                </a>
              ) : null}
              {c.site ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3 w-3" /> {c.site}
                </span>
              ) : null}
            </div>
          </div>
          <div className="relative flex flex-wrap items-center gap-2">
            {c.email ? (
              <button type="button" className={btn.secondary} onClick={() => open("email", { templateKey: "general" })}>
                <Mail className="h-3.5 w-3.5" /> Email
              </button>
            ) : null}
            <button type="button" className={btn.secondary} onClick={() => open("ctc")}>
              <Calculator className="h-3.5 w-3.5" /> CTC calculator
            </button>
            <button type="button" className={btn.secondary} onClick={() => open("note")}>
              <MessageSquarePlus className="h-3.5 w-3.5" /> Note
            </button>
            {caps.candidates && c.stage !== "employee_created" ? (
              <>
                <button type="button" className={btn.secondary} onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen} aria-label="More actions">
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
                {menuOpen ? (
                  <div className="absolute right-0 top-9 z-20 w-48 rounded-md border border-border bg-surface py-1 shadow-card">
                    <button type="button" className="block w-full px-3 py-1.5 text-left text-xs hover:bg-surface-sunken" onClick={() => open("edit")}>
                      Edit profile
                    </button>
                    <button type="button" className="block w-full px-3 py-1.5 text-left text-xs hover:bg-surface-sunken" onClick={() => open("resume")}>
                      {c.resume ? "Replace resume" : "Upload resume"}
                    </button>
                    {c.live && STAGE_INDEX[c.stage] < STAGE_INDEX.joined ? (
                      <button type="button" className="block w-full px-3 py-1.5 text-left text-xs text-critical hover:bg-critical-soft" onClick={() => open("close")}>
                        Close candidate
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
        <div className="overflow-x-auto border-t border-divider px-4 py-3">
          <StageTracker candidate={c} />
        </div>
        <NextStep data={data} caps={caps} open={open} showTab={setTab} />
      </section>

      <section className="rounded-card border border-border bg-surface shadow-card">
        <div className="px-4 pt-1">
          <Tabs tabs={tabs} value={tab} onChange={setTab} ariaLabel="Candidate sections" />
        </div>
        <div className="p-4">
          {tab === "overview" ? (
            <div className={`grid grid-cols-1 gap-4 ${STAGE_INDEX[c.stage] >= STAGE_INDEX.offer_accepted ? "lg:grid-cols-3" : ""}`}>
              <Card title="Profile" className={STAGE_INDEX[c.stage] >= STAGE_INDEX.offer_accepted ? "lg:col-span-2" : ""}>
                <DetailGrid
                  items={[
                    ["Qualification", c.qualification],
                    ["Experience", c.experienceYears != null ? `${c.experienceYears} yrs` : ""],
                    ["Notice period", c.noticePeriodDays != null ? `${c.noticePeriodDays} days` : ""],
                    ["Current company", c.currentCompany],
                    ["Current designation", c.currentDesignation],
                    ["Current location", c.currentLocation],
                    ["Expected salary (monthly)", c.expectedSalary != null ? fmtMoney(c.expectedSalary) : ""],
                    ["Recruiter", c.recruiter],
                    ["Resume", c.resume ? <FileButton candidateId={c.id} category="resume" file={c.resume} /> : "Not uploaded"],
                    ...(requisition ? [] : [["Requisition", "Not linked"]]),
                  ]}
                />
              </Card>
              {STAGE_INDEX[c.stage] >= STAGE_INDEX.offer_accepted ? (
                <Card title="Joining progress">
                  <ReadinessIndicator readiness={c.readiness} />
                  {c.live ? (
                    <Link
                      to={`/app/admin/employee/onboarding?candidate=${c.id}`}
                      className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                    >
                      <ExternalLink className="h-3 w-3" /> Employee details in Onboarding
                    </Link>
                  ) : null}
                </Card>
              ) : null}
            </div>
          ) : null}

          {tab === "screening" ? (
            <div className="space-y-3">
              {caps.candidates && c.live ? (
                <button type="button" className={btn.secondary} onClick={() => open("screening")}>
                  <PhoneCall className="h-3.5 w-3.5" /> Log call / screening
                </button>
              ) : null}
              {screenings.length ? (
                <ul className="divide-y divide-divider rounded-lg border border-border">
                  {screenings.map((s) => (
                    <li key={s.id} className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-ink">
                          {s.kind === "call" ? `Call · ${CALL_OUTCOMES.find((o) => o.key === s.callOutcome)?.label || "—"}` : "Screening"}
                        </span>
                        <span className="flex items-center gap-2">
                          {s.result ? <StatusPill meta={SCREENING_RESULTS.find((r) => r.key === s.result)} size="xs" /> : null}
                          <span className="text-[11px] tabular-nums text-ink-muted">{fmtDateTime(s.at)}</span>
                        </span>
                      </div>
                      <p className="text-[11px] text-ink-secondary">by {s.by || "—"}{s.followUpAt ? ` · follow up ${fmtDateTime(s.followUpAt)}` : ""}</p>
                      {s.notes ? <p className="mt-1 whitespace-pre-wrap text-[11px] text-ink">{s.notes}</p> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="No calls or screening yet" />
              )}
            </div>
          ) : null}

          {tab === "interviews" ? (
            interviews.length ? (
              <ul className="divide-y divide-divider rounded-lg border border-border">
                {interviews.map((i) => (
                  <li key={i.id}>
                    <button type="button" onClick={() => open("interview", i)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-row-hover focus:outline-none focus-visible:bg-accent-soft">
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-medium text-ink">{i.round} · {i.mode}</span>
                        <span className="block text-[11px] text-ink-muted">{fmtDateTime(i.scheduledAt)} · {i.interviewer || "—"}</span>
                      </span>
                      {i.overallRating != null ? <span className="text-[11px] text-ink-secondary">★ {i.overallRating}</span> : null}
                      {i.recommendation ? <StatusPill meta={recommendationMeta(i.recommendation)} size="xs" /> : null}
                      <StatusPill meta={interviewStatusMeta(i.status)} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No interviews yet" message="Interviews are scheduled once the candidate is shortlisted." />
            )
          ) : null}

          {tab === "offers" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-border px-4 py-3 text-xs">
                <span>
                  <span className="text-ink-muted">Expected salary (monthly) </span>
                  <span className="font-medium text-ink">{c.expectedSalary != null ? fmtMoney(c.expectedSalary) : "—"}</span>
                </span>
                <span>
                  <span className="text-ink-muted">Expected joining </span>
                  <span className="font-medium text-ink">{fmtDate(c.expectedJoining)}</span>
                </span>
                <button type="button" className={`${btn.secondary} ml-auto`} onClick={() => open("ctc")}>
                  <Calculator className="h-3.5 w-3.5" /> CTC calculator
                </button>
              </div>
              <Card title="Offers">
                {offers.length ? (
                  <ul className="divide-y divide-divider">
                    {offers.map((o) => (
                      <li key={o.id} className="flex flex-wrap items-center gap-3 py-2.5">
                        <span className="min-w-0 flex-1">
                          <span className="block font-mono text-[11px] text-ink">{o.offerNo || "Draft"}</span>
                          <span className="block text-[11px] text-ink-muted">
                            {o.position} · {o.monthlyGross != null ? `${fmtMoney(o.monthlyGross)} / month` : "Salary not set"} · Joining {fmtDate(o.joiningDate)}
                            {o.validUntil ? ` · valid until ${fmtDate(o.validUntil)}` : ""}
                          </span>
                          {o.responseNote || o.closedReason ? <span className="block text-[11px] text-ink-secondary">{o.responseNote || o.closedReason}</span> : null}
                        </span>
                        <StatusPill meta={offerMeta(o)} />
                        {o.generatedDoc?.objectKey ? (
                          <FileButton candidateId={c.id} category="offer" file={o.generatedDoc} label="Letter" />
                        ) : null}
                        {hasOfferSignedCopy(o) ? (
                          <FileButton candidateId={c.id} category="offer" file={o.signedDoc} label="Signed copy" />
                        ) : null}
                        {caps.offers && !o.skipped && ["generated", "sent", "viewed", "accepted"].includes(o.status) ? (
                          <button type="button" className={btn.secondary} onClick={() => open("offer", o)}>
                            <Pencil className="h-3.5 w-3.5" /> Edit & regenerate letter
                          </button>
                        ) : null}
                        {caps.offers && !o.skipped && o.status === "accepted" && !hasOfferSignedCopy(o) ? (
                          <button type="button" className={btn.ghost} onClick={() => open("upload", { kind: "offer_signed", offer: o })}>
                            <Upload className="h-3.5 w-3.5" /> Signed copy
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="No offer yet" message="Offers are prepared once the candidate is Selected." />
                )}
              </Card>
            </div>
          ) : null}

          {tab === "appointment" ? (
            <AppointmentLetterSection candidate={c} appointments={appointments} canManage={Boolean(caps.offers)} open={open} />
          ) : null}

          {tab === "documents" ? (
            documents.length ? (
              <DocumentChecklist candidate={c} documents={documents} canManage={Boolean(caps.documents)} />
            ) : (
              <EmptyState title="No documents here yet" message="Joining documents are collected with the employee details in Onboarding." />
            )
          ) : null}

          {tab === "activity" ? (
            <div className="mb-3">
              <SegmentedToggle
                ariaLabel="Activity type"
                value={activityView}
                onChange={setActivityView}
                options={[
                  { value: "timeline", label: `Timeline · ${activity.length}` },
                  { value: "emails", label: `Emails · ${communications.length}` },
                ]}
              />
            </div>
          ) : null}

          {tab === "activity" && activityView === "emails" ? (
            communications.length ? (
              <ul className="divide-y divide-divider rounded-lg border border-border">
                {communications.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                    <Mail className="h-4 w-4 text-ink-muted" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-ink">{m.subject}</span>
                      <span className="block text-[11px] text-ink-muted">
                        {fmtDateTime(m.sentAt)} · {m.templateName}{m.sentBy ? ` · ${m.sentBy}` : ""}{m.relatedDocument ? ` · ${m.relatedDocument}` : ""}
                      </span>
                      {m.deliveryStatus === "failed" && m.error ? <span className="block text-[11px] text-critical">{m.error}</span> : null}
                    </span>
                    <StatusPill meta={deliveryStatusMeta(m.deliveryStatus)} />
                    {m.deliveryStatus === "failed" ? (
                      <button type="button" className={btn.ghost} onClick={() => runAction(() => retryCommunication(m.id), "Email resent")}>
                        <RotateCcw className="h-3.5 w-3.5" /> Retry
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={Mail} title="No emails sent yet" />
            )
          ) : null}

          {tab === "activity" && activityView === "timeline" ? <ActivityTimeline items={activity} /> : null}
        </div>
      </section>

      <ScreeningModal open={is("screening")} candidate={c} onClose={close} />
      <ScheduleInterviewModal open={is("schedule")} candidate={c} onClose={close} />
      {is("interview") ? <InterviewDetailDrawer interview={interviews.find((i) => i.id === modal.payload?.id) || modal.payload} candidate={c} onClose={close} /> : null}
      <OfferModal
        open={is("offer")}
        candidate={c}
        offer={modal?.payload}
        onClose={() => {
          close();
          onReload?.();
        }}
      />
      <ReasonModal
        open={is("bypassInterview")}
        title="Bypass interview"
        description="Skip interviews for this candidate and move them to Selected so you can prepare and generate the offer letter."
        label="Reason (optional)"
        submitLabel="Skip interview & prepare offer"
        tone="primary"
        required={false}
        onClose={close}
        onSubmit={async (reason) => {
          await bypassInterview(c.id, reason || null, c.version);
          toast.success("Interview skipped", "Candidate selected — prepare the offer letter.");
          close();
          await onReload?.();
          open("offer", null);
        }}
      />
      <OfferResponseModal open={is("offerResponse")} offer={modal?.payload} onClose={close} />
      <AppointmentModal
        open={is("appointment")}
        candidate={c}
        onClose={close}
        onGenerated={(appt) => {
          if (appt?.id) open("email", { templateKey: "appointment_letter", relatedId: appt.id });
        }}
      />
      <UploadModal open={is("upload")} kind={modal?.payload?.kind} offer={modal?.payload?.offer} appointment={modal?.payload?.appointment} candidateId={c.id} onClose={close} />
      <MarkJoinedModal open={is("joined")} candidate={c} onClose={close} />
      <ConvertModal
        open={is("convert")}
        candidate={c}
        skipOffer={Boolean(modal?.payload?.skipOffer) && c.stage === "selected"}
        joiningDate={modal?.payload?.joiningDate}
        onClose={close}
        onConverted={() => setTab("appointment")}
      />
      <SendEmailModal
        open={is("email")}
        candidate={c}
        templateKey={modal?.payload?.templateKey}
        relatedId={modal?.payload?.relatedId}
        defaultValidUntil={
          modal?.payload?.templateKey === "offer_letter"
            ? (
                offers.find((o) => o.id === modal?.payload?.relatedId) ||
                offers.find((o) => ["generated", "sent", "viewed"].includes(o.status))
              )?.validUntil || ""
            : ""
        }
        onClose={close}
      />
      <EditProfileModal
        open={is("edit")}
        candidate={{ ...c, version: candidateVersion }}
        onClose={close}
        onReload={onReload}
      />
      <ResumeModal open={is("resume")} candidate={c} onClose={close} />
      <NoteModal open={is("note")} candidate={c} onClose={close} />
      <CloseCandidateModal open={is("close")} candidate={c} onClose={close} />
      <Modal
        open={is("ctc")}
        title="CTC Calculator"
        onClose={close}
        widthClass="max-w-5xl"
      >
        {salaryEmployeeId ? (
          <div className="mb-3 rounded-md border border-accent-border/50 bg-accent-soft/40 px-3 py-2 text-[12px] text-ink">
            <p className="font-medium text-ink-strong">Linked Employee Master</p>
            <p className="mt-0.5 text-ink-secondary">
              {c.name || "—"}
              {c.employeeCode ? ` · code ${c.employeeCode}` : ""}
              {c.employeeSystemId ? ` · id ${c.employeeSystemId}` : ""}
              {" · "}
              master #{salaryEmployeeId}
            </p>
            <p className="mt-1 text-[11px] text-ink-muted">
              Save writes this calculator breakup onto that employee so Salary Processing can use it.
            </p>
          </div>
        ) : STAGE_INDEX[c.stage] >= STAGE_INDEX.offer_accepted ? (
          <div className="mb-3 rounded-md border border-border bg-surface-sunken/60 px-3 py-2 text-[12px] text-ink-secondary">
            Offer accepted — CTC is stored on this candidate for letters. After{" "}
            <span className="font-medium text-ink">Convert to Employee Master</span>, the same CTC is applied to
            Employee Master (name &amp; code) for salary.
          </div>
        ) : null}
        <CtcCalculator
          embedded
          initialCtc={c.expectedSalary ?? ""}
          saveLabel={
            salaryEmployeeId ? "Save CTC to Employee Master" : "Save CTC"
          }
          onSave={caps.candidates ? saveCandidateCtc : null}
        />
      </Modal>
      <ReasonModal
        open={is("reopen")}
        title="Reopen candidate"
        submitLabel="Reopen"
        tone="primary"
        onClose={close}
        onSubmit={async (reason) => {
          await reopenCandidate(c.id, reason, c.version);
          toast.success("Candidate reopened");
          close();
        }}
      />
      <ReasonModal
        open={is("withdrawOffer")}
        title="Withdraw offer"
        description="The candidate returns to Selected so a revised offer can be prepared."
        submitLabel="Withdraw offer"
        onClose={close}
        onSubmit={async (reason) => {
          await withdrawOffer(modal.payload.id, reason, modal.payload.version);
          toast.success("Offer withdrawn");
          close();
        }}
      />
      <ReasonModal
        open={is("cancelAppointment")}
        title="Cancel appointment letter"
        submitLabel="Cancel letter"
        onClose={close}
        onSubmit={async (reason) => {
          await cancelAppointment(modal.payload.id, reason, modal.payload.version);
          toast.success("Appointment letter cancelled");
          close();
        }}
      />
      <ReasonModal
        open={is("noShow")}
        title="Candidate did not join"
        description="Closes the candidate as No-show."
        submitLabel="Record no-show"
        onClose={close}
        onSubmit={async (reason) => {
          await markJoiningNoShow(c.id, reason, c.version);
          toast.success("No-show recorded");
          close();
        }}
      />
    </div>
  );
}
