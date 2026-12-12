/**
 * Approval timeline for a probation review — newest first, 5 per page.
 */
import React, { useMemo, useState } from "react";
import { t } from "./probationStrings";

const PAGE_SIZE = 5;

const EVENT_LABEL = {
  opened: "Opened",
  draft_saved: "Draft saved",
  l1_submitted: "L1 submitted",
  l2_approved: "L2 approved & signed",
  l2_returned: "Returned by L2",
  hr_approved: "HR approved & signed",
  hr_returned: "Returned by HR",
  fields_edited: "Form edited",
  edit_reapproval: "Edited — approvals restarted",
  overdue_reminder: "Overdue reminder",
  cancelled: "Cancelled",
  reassigned: "Reassigned",
};

function formatWhen(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

function eventTitle(h) {
  return EVENT_LABEL[h.event_type] || h.event_type || "Update";
}

export default function ProbationApprovalTimeline({ history }) {
  const sorted = useMemo(() => {
    const rows = Array.isArray(history) ? [...history] : [];
    rows.sort((a, b) => {
      const ta = new Date(a.created_at || 0).getTime();
      const tb = new Date(b.created_at || 0).getTime();
      if (tb !== ta) return tb - ta;
      return Number(b.id || 0) - Number(a.id || 0);
    });
    return rows;
  }, [history]);

  const [page, setPage] = useState(1);
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), totalPages);
  const slice = sorted.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const from = total === 0 ? 0 : (current - 1) * PAGE_SIZE + 1;
  const to = Math.min(current * PAGE_SIZE, total);

  if (!total) {
    return (
      <section className="io-panel p-4 sm:p-5">
        <h2 className="io-text mb-2 text-base font-semibold">{t("probation.timeline")}</h2>
        <p className="io-text-muted text-sm">{t("probation.timelineEmpty")}</p>
      </section>
    );
  }

  return (
    <section className="io-panel p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="io-text text-base font-semibold">{t("probation.timeline")}</h2>
        <span className="io-text-muted text-xs">
          {t("probation.timelinePage", { from: String(from), to: String(to), total: String(total) })}
        </span>
      </div>

      <ol className="relative m-0 list-none space-y-0 border-l-2 border-[var(--border-subtle)] pl-4">
        {slice.map((h, idx) => {
          const who = [h.actor_name, h.actor_code].filter(Boolean).join(" · ");
          const statusBit = h.to_status ? `→ ${h.to_status.replace(/_/g, " ")}` : "";
          const isLatest = current === 1 && idx === 0;
          return (
            <li key={h.id || `${h.created_at}_${idx}`} className="relative pb-4 last:pb-0">
              <span
                className={[
                  "absolute -left-[1.3rem] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white",
                  isLatest ? "bg-[var(--accent-primary)]" : "bg-slate-300",
                ].join(" ")}
                aria-hidden
              />
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="io-text text-sm font-semibold leading-snug">{eventTitle(h)}</p>
                  <p className="io-text-muted mt-0.5 text-xs leading-relaxed">
                    {[who, statusBit].filter(Boolean).join(" · ") || "—"}
                  </p>
                </div>
                <time className="io-text-muted shrink-0 text-[11px] tabular-nums">
                  {formatWhen(h.created_at)}
                </time>
              </div>
            </li>
          );
        })}
      </ol>

      {totalPages > 1 ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
          <span className="io-text-muted text-xs tabular-nums">
            {current} / {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="io-btn-secondary io-btn-sm disabled:opacity-40"
              disabled={current <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              {t("probation.timelineNewer")}
            </button>
            <button
              type="button"
              className="io-btn-secondary io-btn-sm disabled:opacity-40"
              disabled={current >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              {t("probation.timelineOlder")}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
