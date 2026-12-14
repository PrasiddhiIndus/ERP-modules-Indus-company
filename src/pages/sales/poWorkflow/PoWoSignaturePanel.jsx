/**
 * Commercial → PO/WO Management: the four approval signatures on Add / Edit / View PO/WO.
 *   1. PO Creator submits → 2. Commercial Manager → 3. Commercial HOD → 4. Finance.
 * All four boxes are always shown. A box is active only when the PO/WO is at that stage AND the signed-in
 * user is the person assigned to it in Sign-off Assignment; every other box is grey and locked.
 * The server (cm_po_wf_* RPCs) enforces the same rules, so a stale or edited screen cannot sign.
 * Signatures: a signed box shows the signature captured when that stage was signed (the signer's own Indus One
 * signature); the Sign dialog previews the signed-in user's own signature. When none is on file the box says so —
 * it never shows another person's signature or a placeholder.
 */
import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, BadgeCheck, ChevronDown, ChevronRight, Clock, CornerUpLeft, History, Loader2, Lock, PenLine, Send,
} from "lucide-react";
import { toast } from "../../../lib/toast";
import {
  PO_WF_STAGES, approvePoWf, fetchPoWfSignature, financeApprovePoWf, loadPoWfState, poWfErrorMessage, poWfStageLabel,
  returnPoWf, submitPoWf,
} from "./poWfApi";

export function formatPoWfTime(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const STATUS = {
  not_submitted: { label: "Not submitted", cls: "bg-slate-100 text-slate-700" },
  pending: { label: "Pending approval", cls: "bg-amber-100 text-amber-800" },
  returned: { label: "Returned for correction", cls: "bg-red-100 text-red-800" },
  approved: { label: "Approved", cls: "bg-emerald-100 text-emerald-800" },
};

export function PoWfStatusChip({ status, stage, className = "" }) {
  const s = STATUS[status] || STATUS.not_submitted;
  const suffix = status === "pending" && stage ? ` · ${poWfStageLabel(stage)}` : "";
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${s.cls} ${className}`}>
      {s.label}{suffix}
    </span>
  );
}

/** Which stage is open for action right now ('CREATOR' while not submitted / returned). */
function activeStage(state) {
  if (!state) return null;
  if (state.status === "approved") return null;
  if (state.status === "pending") return state.current_stage;
  return "CREATOR";
}

/** What the signed-in user may do on one box. */
export function boxAction(state, slot) {
  if (!state?.eligible || activeStage(state) !== slot) return null;
  if (slot === "CREATOR") {
    if (!state.can_commercial) return null;
    if (state.status === "returned" && !state.is_submitter) return null;
    return "submit";
  }
  if (!state.assignees?.[slot]?.is_me) return null;
  if (slot === "FINANCE") return "finance";
  return state.can_commercial ? "approve" : null;
}

const ACTION_TEXT = {
  submitted: "Submitted for approval",
  resubmitted: "Resubmitted after correction",
  approved: "Approved and signed",
  returned: "Returned",
  finance_details: "Finance entered OC details",
  completed: "Approved by Finance — workflow complete",
};
const CHANGE_LABEL = { oc_no: "OC No.", oc_date: "OC No. Date", cost_center_tally: "Cost Center in Tally" };

export function PoWfAuditTrail({ log = [], defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  if (!log.length) return null;
  return (
    <div className="border-t border-slate-200">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 bg-slate-50 px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <History className="h-3.5 w-3.5" /> Approval history ({log.length})
      </button>
      {open && (
        <ol className="divide-y divide-slate-100">
          {log.map((e) => (
            <li key={e.id} className="px-3 py-2 text-xs">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium text-slate-900">
                  {e.action === "returned" && <CornerUpLeft className="mr-1 inline h-3.5 w-3.5 text-red-600" />}
                  {ACTION_TEXT[e.action] || e.action}
                  {e.stage ? <span className="text-slate-500"> · {poWfStageLabel(e.stage)}</span> : null}
                  {e.return_to ? <span className="text-slate-500"> → back to {poWfStageLabel(e.return_to)}</span> : null}
                </p>
                <p className="text-[11px] text-slate-500">
                  {e.actor_name || "—"} · {formatPoWfTime(e.created_at)}{e.round ? ` · round ${e.round}` : ""}
                </p>
              </div>
              {e.remarks && <p className="mt-0.5 whitespace-pre-wrap text-slate-700">Remarks: {e.remarks}</p>}
              {e.changes && typeof e.changes === "object" && Object.keys(e.changes).length > 0 && (
                <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                  {Object.entries(e.changes).map(([k, v]) => (
                    <li key={k}>
                      <span className="font-medium text-slate-700">{CHANGE_LABEL[k] || k}:</span>{" "}
                      {v?.from ?? "—"} → {v?.to ?? "—"}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * Loads one signature image through the server route. `key` changes whenever the signature to show changes
 * (a new signer, a new round), so a box never keeps showing a previous signer's image.
 */
function useSignatureImage(request, key) {
  const [result, setResult] = useState({ status: request ? "loading" : "idle" });
  useEffect(() => {
    if (!request) {
      setResult({ status: "idle" });
      return undefined;
    }
    let alive = true;
    setResult({ status: "loading" });
    fetchPoWfSignature(request).then((r) => {
      if (alive) setResult(r);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return result;
}

/** The signature image itself, or a clear note when it is not available. Never another person's signature. */
export function SignatureImage({ result, alt, missingText = "No digital signature on file" }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [result?.url]);
  if (!result || result.status === "idle") return null;
  if (result.status === "loading") {
    return (
      <div className="flex h-12 items-center text-[11px] text-slate-400" data-signature="loading">
        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> Loading signature…
      </div>
    );
  }
  if (result.status === "ok" && !broken) {
    return (
      <img
        src={result.url}
        alt={alt}
        onError={() => setBroken(true)}
        className="h-12 max-w-[11rem] object-contain object-left"
        data-signature="image"
      />
    );
  }
  const text = result.status === "none" ? missingText : "Signature image could not be loaded";
  return (
    <p className="flex h-12 items-center gap-1 text-[11px] font-medium text-amber-800" data-signature="missing">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {text}
    </p>
  );
}

export function SignatureBox({ index, stage, state, poId, action, onAct, busy }) {
  const sig = state?.signoff?.[stage.slot];
  const open = activeStage(state) === stage.slot;
  const locked = !action;
  const assignee = state?.assignees?.[stage.slot];
  const who = stage.slot === "CREATOR"
    ? (state?.submitted_by_name ? `Submitted by ${state.submitted_by_name}` : "Whoever creates the PO/WO submits it")
    : assignee
      ? `Assigned to ${assignee.employee_name} (${assignee.employee_code})`
      : "No one assigned — set it in Sign-off Assignment";
  const status = sig ? "Signed" : open && state?.eligible ? "Pending" : "Waiting";
  const chip = { Signed: "bg-emerald-100 text-emerald-800", Pending: "bg-amber-100 text-amber-800", Waiting: "bg-slate-100 text-slate-500" }[status];

  // Signed: the signature captured when this stage was signed. Unsigned: nothing is shown in its place.
  const signedImage = useSignatureImage(
    sig && sig.has_signature !== false ? { poId, slot: stage.slot } : null,
    sig ? `${poId}:${stage.slot}:${sig.round}:${sig.signed_at}:${sig.signed_user_id}` : null,
  );
  const mySignatureMissing = Boolean(action) && state?.my_signature_available === false;

  return (
    <div
      className={`flex min-h-[11rem] flex-col gap-1.5 rounded-lg border p-3 ${
        sig ? "border-emerald-200 bg-white" : action ? "border-amber-300 bg-amber-50/40 ring-1 ring-amber-200" : "border-slate-200 bg-slate-100 text-slate-400 opacity-70"
      }`}
      aria-disabled={locked}
      data-stage={stage.slot}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-800">
          <span className="mr-1 text-slate-400">{index + 1}.</span>{stage.label}
        </p>
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${chip}`}>{status}</span>
      </div>
      <p className="flex items-start gap-1 text-[11px] text-slate-500">
        {locked && !sig ? <Lock className="mt-px h-3 w-3 shrink-0" aria-label="Locked" /> : null}
        <span>{stage.verb}. {who}</span>
      </p>
      {!sig && assignee && assignee.has_signature === false ? (
        <p className="text-[11px] font-medium text-amber-800">
          <AlertTriangle className="mr-1 inline h-3 w-3" />No digital signature on file for {assignee.employee_name}
        </p>
      ) : null}
      {sig ? (
        <div className="mt-auto">
          {sig.has_signature === false ? (
            <SignatureImage result={{ status: "none" }} alt="" missingText="No valid digital signature was on file when signed" />
          ) : (
            <SignatureImage result={signedImage} alt={`Signature of ${sig.signed_by}`} />
          )}
          <p className="text-xs font-medium text-slate-900">{sig.signed_by}{sig.employee_code ? ` (${sig.employee_code})` : ""}</p>
          <p className="flex items-start gap-1 text-[11px] leading-snug text-emerald-800">
            <BadgeCheck className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-600" />
            {stage.slot === "CREATOR" ? "Signed & submitted" : "Signed"} {formatPoWfTime(sig.signed_at)}
          </p>
          {sig.remarks ? <p className="mt-0.5 text-[11px] text-slate-600">“{sig.remarks}”</p> : null}
        </div>
      ) : action ? (
        <div className="mt-auto space-y-1.5">
          {mySignatureMissing ? (
            <p className="rounded bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800 ring-1 ring-amber-200">
              Your digital signature is not on file. Upload it in Indus One, then sign.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={busy || mySignatureMissing}
              onClick={() => onAct(action, stage.slot)}
              className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              data-action="sign"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : action === "submit" ? <Send className="h-3.5 w-3.5" /> : <PenLine className="h-3.5 w-3.5" />}
              {action === "submit" ? (state?.status === "returned" ? "Sign & resubmit" : "Sign & submit") : "Sign"}
            </button>
            {action === "approve" || action === "finance" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => onAct("return", stage.slot)}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                <CornerUpLeft className="h-3.5 w-3.5" /> Return
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="mt-auto flex items-center gap-1 text-[11px] text-slate-400">
          <Clock className="h-3.5 w-3.5" /> {open && state?.eligible ? "Awaiting the assigned approver" : "Locked until the previous stage signs"}
        </p>
      )}
    </div>
  );
}

/** The signed-in user's own saved signature, shown in the Sign dialog before they sign. */
function MySignaturePreview() {
  const result = useSignatureImage({ mine: true }, "mine");
  return (
    <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
      <p className="text-[11px] font-medium text-slate-600">Your signature (applied with your login and the current time)</p>
      <SignatureImage result={result} alt="Your signature" missingText="Your digital signature is not on file — upload it in Indus One first" />
    </div>
  );
}

/**
 * @param {{ poId?: string, isNew?: boolean, onStateChange?: (s: object|null) => void,
 *           onSaveAndSubmit?: () => void, saving?: boolean }} props
 */
export default function PoWoSignaturePanel({ poId, isNew = false, onStateChange, onSaveAndSubmit, saving = false }) {
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(Boolean(poId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState(null); // { kind: 'submit'|'approve'|'return', slot }
  const [remarks, setRemarks] = useState("");
  const [returnTo, setReturnTo] = useState("CREATOR");
  const [oc, setOc] = useState({ ocNo: "", ocDate: "", costCenter: "" });

  const apply = useCallback((s) => {
    setState(s);
    onStateChange?.(s);
  }, [onStateChange]);

  const reload = useCallback(async () => {
    if (!poId) {
      apply(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      apply(await loadPoWfState(poId));
      setError("");
    } catch (e) {
      setError(poWfErrorMessage(e, "Could not load the approval status."));
    } finally {
      setLoading(false);
    }
  }, [poId, apply]);

  useEffect(() => {
    reload();
  }, [reload]);

  const onAct = (kind, slot) => {
    // In Add / Edit PO/WO the form is saved first, so what is submitted is what is on screen.
    if (kind === "submit" && onSaveAndSubmit) {
      onSaveAndSubmit();
      return;
    }
    setRemarks("");
    setReturnTo("CREATOR");
    setOc({
      ocNo: state?.oc?.oc_no || "",
      ocDate: state?.oc?.oc_date || "",
      costCenter: state?.oc?.cost_center_tally || "",
    });
    setDialog({ kind, slot });
  };

  const confirm = async () => {
    if (!dialog || !state) return;
    if (dialog.kind === "return" && !remarks.trim()) {
      toast.warning("Enter remarks explaining what must be corrected.");
      return;
    }
    if (dialog.kind === "finance" && !(oc.ocNo.trim() && oc.ocDate && oc.costCenter.trim())) {
      toast.warning("Enter OC No., OC No. Date and Cost Center in Tally before signing.");
      return;
    }
    setBusy(true);
    try {
      let next;
      if (dialog.kind === "submit") next = await submitPoWf(poId, remarks);
      else if (dialog.kind === "approve") next = await approvePoWf({ poId, stage: dialog.slot, round: state.round, remarks });
      else if (dialog.kind === "finance") {
        next = await financeApprovePoWf({
          poId, round: state.round, ocNo: oc.ocNo.trim(), ocDate: oc.ocDate, costCenter: oc.costCenter.trim(), remarks,
        });
      }
      else next = await returnPoWf({ poId, stage: dialog.slot, round: state.round, returnTo, remarks });
      apply(next?.exists ? next : await loadPoWfState(poId));
      toast.success(
        dialog.kind === "submit"
          ? "Signed and submitted to the Commercial Manager."
          : dialog.kind === "approve"
            ? "Signed."
            : dialog.kind === "finance"
              ? "Signed. The PO/WO is approved."
              : `Returned to ${poWfStageLabel(returnTo)}.`
      );
      setDialog(null);
    } catch (e) {
      toast.error(poWfErrorMessage(e));
      reload();
    } finally {
      setBusy(false);
    }
  };

  const notInstalled = Boolean(poId) && !loading && !state && !error;
  const ineligible = state && !state.eligible;
  const returnTargets = dialog?.kind === "return"
    ? PO_WF_STAGES.slice(0, PO_WF_STAGES.findIndex((s) => s.slot === dialog.slot))
    : [];

  return (
    <section className="rounded-xl border border-slate-200 bg-white" aria-labelledby="po-wf-signatures-title">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5 sm:px-4">
        <div>
          <h4 id="po-wf-signatures-title" className="text-sm font-semibold text-slate-900">Signatures</h4>
          <p className="text-[11px] text-slate-500">PO Creator → Commercial Manager → Commercial HOD → Finance. Each box opens only at its stage.</p>
        </div>
        {state?.in_workflow ? <PoWfStatusChip status={state.status} stage={state.current_stage} /> : null}
      </div>

      {state?.status === "returned" && state.last_remarks ? (
        <p className="mx-3 mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 sm:mx-4">
          <CornerUpLeft className="mr-1 inline h-3.5 w-3.5" /> Returned for correction: {state.last_remarks}
        </p>
      ) : null}
      {state?.status === "approved" ? (
        <p className="mx-3 mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 sm:mx-4">
          Approved by Finance {formatPoWfTime(state.completed_at)}. OC No. {state.oc?.oc_no || "—"} · OC No. Date{" "}
          {state.oc?.oc_date || "—"} · Cost Center in Tally {state.oc?.cost_center_tally || "—"}
        </p>
      ) : null}
      {error ? <p className="mx-3 mt-3 text-xs text-red-700 sm:mx-4">{error}</p> : null}
      {notInstalled ? (
        <p className="mx-3 mt-3 text-xs text-amber-800 sm:mx-4">The approval workflow is not installed on the server yet.</p>
      ) : null}
      {ineligible ? (
        <p className="mx-3 mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600 sm:mx-4">
          {state.ineligible_reason === "existing_po"
            ? "This PO/WO was created before the approval workflow went live. It keeps its existing approval status and is not moved into this workflow."
            : state.ineligible_reason === "not_commercial_mt"
              ? "Only Manpower / Training / Fire Tender / Fire Tender with Crew PO/WOs use this approval workflow."
              : "This PO/WO is not submitted separately."}
        </p>
      ) : null}
      {isNew ? (
        <p className="mx-3 mt-3 text-xs text-slate-600 sm:mx-4">
          Save the PO/WO, or use <strong>Save &amp; submit for approval</strong>, to send it to the Commercial Manager.
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2 sm:p-4 xl:grid-cols-4">
        {loading ? (
          <div className="col-span-full flex items-center justify-center py-6 text-xs text-slate-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading signatures…
          </div>
        ) : (
          PO_WF_STAGES.map((stage, i) => (
            <SignatureBox
              key={stage.slot}
              index={i}
              stage={stage}
              state={state}
              poId={poId}
              action={isNew ? null : boxAction(state, stage.slot)}
              onAct={onAct}
              busy={busy}
            />
          ))
        )}
      </div>

      {isNew && onSaveAndSubmit ? (
        <div className="flex justify-end px-3 pb-3 sm:px-4">
          <button
            type="button"
            onClick={onSaveAndSubmit}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Save &amp; submit for approval
          </button>
        </div>
      ) : null}

      <PoWfAuditTrail log={state?.log || []} />

      {dialog ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl">
            <h5 className="text-sm font-semibold text-slate-900">
              {dialog.kind === "submit"
                ? state?.status === "returned" ? "Resubmit for approval" : "Submit for approval"
                : dialog.kind === "approve" || dialog.kind === "finance" ? `Sign as ${poWfStageLabel(dialog.slot)}` : "Return with remarks"}
            </h5>
            {dialog.kind !== "return" ? <MySignaturePreview /> : null}
            {dialog.kind === "finance" ? (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="text-xs font-medium text-slate-700">
                  OC No.
                  <input value={oc.ocNo} maxLength={80} onChange={(e) => setOc((v) => ({ ...v, ocNo: e.target.value }))}
                    className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 font-mono text-sm" />
                </label>
                <label className="text-xs font-medium text-slate-700">
                  OC No. Date
                  <input type="date" value={oc.ocDate} onChange={(e) => setOc((v) => ({ ...v, ocDate: e.target.value }))}
                    className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
                </label>
                <label className="text-xs font-medium text-slate-700">
                  Cost Center in Tally
                  <input value={oc.costCenter} maxLength={120} onChange={(e) => setOc((v) => ({ ...v, costCenter: e.target.value }))}
                    className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
                </label>
              </div>
            ) : null}
            {dialog.kind === "return" ? (
              <label className="mt-3 block text-xs font-medium text-slate-700">
                Return to
                <select
                  value={returnTo}
                  onChange={(e) => setReturnTo(e.target.value)}
                  className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                >
                  {returnTargets.map((s) => (
                    <option key={s.slot} value={s.slot}>
                      {s.slot === "CREATOR" ? "PO Creator (for correction)" : `${s.label} (re-review)`}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="mt-3 block text-xs font-medium text-slate-700">
              Remarks{dialog.kind === "return" ? " (required)" : " (optional)"}
              <textarea
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                rows={3}
                maxLength={1000}
                className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDialog(null)} disabled={busy} className="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">
                Cancel
              </button>
              <button
                type="button"
                onClick={confirm}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-md bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {dialog.kind === "return" ? "Return" : dialog.kind === "submit" ? "Sign & submit" : "Sign"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
