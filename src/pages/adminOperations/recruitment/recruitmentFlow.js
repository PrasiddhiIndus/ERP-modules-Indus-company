/**
 * Where a candidate is and what comes next, worked out in one place for every recruitment screen.
 *
 * Offer accepted (or offer letter skipped) → date of joining + Convert to Employee Master → appointment letter.
 * Candidates who started the earlier route (letter, documents, joined, then conversion) can finish it or convert from
 * where they are.
 */
import { PIPELINE_STAGES, STAGE_INDEX } from "./recruitmentConfig";

export const CONVERTIBLE_STAGES = ["offer_accepted", "appointment", "documents", "ready_to_join", "joined"];

/** Stages only candidates on the earlier route pass through. */
const EARLIER_ROUTE_STAGES = ["appointment", "documents", "ready_to_join", "joined"];

export const isConvertible = (c) => !c?.outcome && CONVERTIBLE_STAGES.includes(c?.stage);
export const isConverted = (c) => !c?.outcome && c?.stage === "employee_created";

/**
 * A candidate row with what Employee Master says about them. `employee` comes from getConversionStatus: whoever is
 * already an employee counts as converted, whatever stage the row still shows.
 */
export function withEmployee(row, employee) {
  if (!employee || (row.outcome && row.stage !== "employee_created")) return row;
  return {
    ...row,
    stage: "employee_created",
    employee_master_id: employee.employeeMasterId ?? row.employee_master_id,
    employee_system_id: employee.employeeId || row.employee_system_id,
    employee_code: employee.employeeCode || row.employee_code,
  };
}

/** An accepted offer for which no letter was ever generated. */
export const isSkippedOffer = (offer) => offer?.status === "accepted" && !offer.generatedOn && !offer.generatedDoc;

/**
 * Whether Offers UI should show the signed-offer FileButton.
 * Skipped offers never show a signed copy (stale signed_doc is ignored).
 * Non-skipped offers show only offer.signedDoc — never appointment files.
 */
export function hasOfferSignedCopy(offer) {
  if (!offer?.signedDoc?.objectKey) return false;
  if (offer.skipped || isSkippedOffer(offer)) return false;
  return true;
}

/** Converted employees who still need a signed appointment letter. */
export const isLetterDue = (c) => isConverted(c) && c.appointmentStatus !== "signed";

export function letterAction(status) {
  if (status === "signed") return "";
  if (status === "generated") return "Send the appointment letter";
  if (status === "sent" || status === "viewed") return "Awaiting the signed appointment letter";
  return "Generate the appointment letter";
}

/** The next pending action in a few words; empty when nothing is left to do. */
export function nextAction(c) {
  if (!c || c.outcome) return "";
  switch (c.stage) {
    case "new":
      return "Contact the candidate";
    case "screening":
      return "Complete screening";
    case "shortlisted":
      return "Schedule the interview";
    case "interview":
      if (c.interviewStatus === "scheduled") return "Hold the interview";
      if (c.interviewStatus === "attended") return "Record the evaluation";
      return c.interviewStatus === "evaluated" ? "Select or schedule another round" : "Schedule another round";
    case "selected":
      return c.offerStatus === "draft" ? "Finish or skip the offer letter" : "Prepare or skip the offer letter";
    case "offer":
      return c.offerStatus === "generated" ? "Send the offer" : "Awaiting the candidate's response";
    case "employee_created":
      return letterAction(c.appointmentStatus);
    default:
      if (!CONVERTIBLE_STAGES.includes(c.stage)) return "";
      return c.stage === "joined" || c.expectedJoining ? "Convert to Employee Master" : "Set the date of joining";
  }
}

/** Steps shown on the candidate page: state is done, active, stopped or todo. */
export function journeySteps(c) {
  const current = STAGE_INDEX[c.stage] ?? 0;
  const steps = PIPELINE_STAGES.filter(
    (s) => (!EARLIER_ROUTE_STAGES.includes(s.key) || s.key === c.stage) && !(s.key === "offer" && c.offerSkipped)
  ).map((s) => {
    const index = STAGE_INDEX[s.key];
    let state = "todo";
    if (index < current || (index === current && s.key === "employee_created")) state = "done";
    else if (index === current) state = c.outcome ? "stopped" : "active";
    return { key: s.key, label: s.key === "offer_accepted" && c.offerSkipped ? "Offer Skipped" : s.label, state };
  });
  const signed = c.appointmentStatus === "signed";
  steps.push({
    key: "appointment_letter",
    label: "Appointment Letter",
    state: signed ? "done" : isConverted(c) ? "active" : "todo",
  });
  return steps;
}
