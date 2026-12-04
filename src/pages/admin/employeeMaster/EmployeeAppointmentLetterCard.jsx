import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { SectionCard } from "../../../components/erpUi";
import { supabase } from "../../../lib/supabase";
import { formatDateDdMmYyyy } from "../../../utils/dateDisplay";
import { appointmentStatusMeta } from "../../adminOperations/recruitment/recruitmentConfig";
import { letterAction } from "../../adminOperations/recruitment/recruitmentFlow";

/**
 * The recruitment appointment letter of an employee who came through Recruitment. It is generated, sent and signed on
 * the candidate's page; people without Recruitment access, and employees added by hand, do not see this card.
 */
export default function EmployeeAppointmentLetterCard({ employeeId }) {
  const [record, setRecord] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setRecord(null);
    if (!employeeId) return undefined;
    (async () => {
      const { data: candidate } = await supabase
        .from("admin_recruitment_candidates")
        .select("id, candidate_no")
        .eq("employee_master_id", employeeId)
        .eq("stage", "employee_created")
        .maybeSingle();
      if (!candidate || cancelled) return;
      const { data: letters, error } = await supabase
        .from("admin_recruitment_appointments")
        .select("appointment_ref, status, generated_at, sent_at, signed_at")
        .eq("candidate_id", candidate.id)
        .neq("status", "cancelled")
        .order("created_at", { ascending: false })
        .limit(1);
      if (!cancelled && !error) setRecord({ candidate, letter: letters?.[0] || null });
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  if (!record) return null;
  const { candidate, letter } = record;
  const dates = letter
    ? [
        ["Generated", letter.generated_at],
        ["Sent", letter.sent_at],
        ["Signed", letter.signed_at],
      ]
        .filter(([, at]) => at)
        .map(([label, at]) => `${label} ${formatDateDdMmYyyy(at)}`)
    : [];
  return (
    <SectionCard
      title="Appointment letter"
      right={
        <Link
          to={`/app/admin/recruitment/candidates/${candidate.id}?tab=appointment`}
          className="inline-flex h-7 items-center rounded-lg border border-border px-2.5 text-[11px] font-medium hover:bg-row-hover"
        >
          Open in Recruitment
        </Link>
      }
    >
      <p className="text-sm font-medium text-ink">
        {letter ? `${letter.appointment_ref} · ${appointmentStatusMeta(letter.status).label}` : "Not generated yet"}
      </p>
      <p className="mt-0.5 text-xs text-ink-secondary">
        {[letterAction(letter?.status), ...dates, `Candidate ${candidate.candidate_no}`].filter(Boolean).join(" · ")}
      </p>
    </SectionCard>
  );
}
