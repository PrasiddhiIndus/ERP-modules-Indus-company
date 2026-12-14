/**
 * Finance → Master PO At Glance → a Commercial row in the department list → one PO/WO.
 * Every PO/WO field is read-only here. At the Finance stage, the assigned Finance signer enters OC No.,
 * OC No. Date and Cost Center in Tally and signs (completing the approval), or returns the PO/WO with
 * remarks. OC No. is written to billing.po_wo.oc_number (the field Billing reads); Commercial shows all three.
 */
import React, { useCallback, useEffect, useState } from "react";
import { ArrowLeft, CheckCircle2, CornerUpLeft, Loader2, Lock } from "lucide-react";
import { toast } from "../../../lib/toast";
import { formatDateDdMmYyyy } from "../../../utils/dateDisplay";
import {
  PO_WF_STAGES, financeApprovePoWf, getPoWfFinanceDetail, poWfErrorMessage, poWfStageLabel, returnPoWf,
} from "../../sales/poWorkflow/poWfApi";
import { PoWfAuditTrail, PoWfStatusChip, formatPoWfTime } from "../../sales/poWorkflow/PoWoSignaturePanel";

const inputCls =
  "w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 focus:border-red-400 focus:outline-none focus:ring-2 focus:ring-red-100 disabled:bg-slate-100 disabled:text-slate-500";
const btn = "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const text = (v) => (v === null || v === undefined || String(v).trim() === "" ? "—" : String(v));
const inr = (v) => (v == null || v === "" ? "—" : `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);

function Row({ label, children }) {
  return (
    <div className="grid grid-cols-1 border-b border-slate-200 sm:grid-cols-[minmax(10rem,28%)_1fr]">
      <div className="bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-600">{label}</div>
      <div className="whitespace-pre-wrap px-3 py-1.5 text-sm text-slate-900">{children}</div>
    </div>
  );
}

export default function CommercialOcFinanceReview({ poId, onBack }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [ocNo, setOcNo] = useState("");
  const [ocDate, setOcDate] = useState("");
  const [costCenter, setCostCenter] = useState("");
  const [remarks, setRemarks] = useState("");
  const [returnTo, setReturnTo] = useState("CREATOR");

  const apply = useCallback((d) => {
    setData(d);
    const oc = d?.workflow?.oc || {};
    setOcNo(oc.oc_no || "");
    setOcDate(oc.oc_date || "");
    setCostCenter(oc.cost_center_tally || "");
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      apply(await getPoWfFinanceDetail(poId));
    } catch (e) {
      toast.error(poWfErrorMessage(e, "Could not load this PO/WO."));
    } finally {
      setLoading(false);
    }
  }, [poId, apply]);

  useEffect(() => {
    load();
  }, [load]);

  const po = data?.po || {};
  const state = data?.workflow || null;
  const financeStage = state?.status === "pending" && state?.current_stage === "FINANCE";
  const iAmFinanceSigner = Boolean(state?.assignees?.FINANCE?.is_me);
  const canAct = financeStage && iAmFinanceSigner && state?.is_finance_user;
  const complete = ocNo.trim() && ocDate && costCenter.trim();
  const returnOptions = PO_WF_STAGES.filter((s) => s.slot !== "FINANCE");

  const onApprove = async () => {
    if (!complete) {
      toast.warning("Enter OC No., OC No. Date and Cost Center in Tally before signing.");
      return;
    }
    setBusy("approve");
    try {
      await financeApprovePoWf({ poId, round: state.round, ocNo: ocNo.trim(), ocDate, costCenter: costCenter.trim(), remarks });
      toast.success("Signed. The PO/WO is approved and the OC details now show in Commercial.");
      await load();
      setRemarks("");
    } catch (e) {
      toast.error(poWfErrorMessage(e, "Could not sign."));
      load();
    } finally {
      setBusy("");
    }
  };

  const onReturn = async () => {
    if (!remarks.trim()) {
      toast.warning("Enter remarks explaining what must be corrected.");
      return;
    }
    setBusy("return");
    try {
      await returnPoWf({ poId, stage: "FINANCE", round: state.round, returnTo, remarks });
      toast.success(`Returned to ${poWfStageLabel(returnTo)}.`);
      await load();
      setRemarks("");
    } catch (e) {
      toast.error(poWfErrorMessage(e, "Could not return the PO/WO."));
      load();
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto rounded-lg border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
        <button type="button" onClick={onBack} className={`${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`}>
          <ArrowLeft className="h-3.5 w-3.5" /> Back to list
        </button>
        {state ? <PoWfStatusChip status={state.status} stage={state.current_stage} /> : null}
      </div>

      {loading ? (
        <div className="flex items-center justify-center p-12 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…</div>
      ) : !data ? (
        <p className="p-12 text-center text-sm text-slate-500">This PO/WO could not be loaded.</p>
      ) : (
        <div className="space-y-4 p-3 sm:p-4">
          <section className="rounded-lg border border-slate-200">
            <h3 className="flex items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-900">
              <Lock className="h-3.5 w-3.5 text-slate-400" /> PO/WO (read-only — maintained by Commercial)
            </h3>
            <Row label="PO/WO No.">{text(po.po_wo_number)}</Row>
            <Row label="Client">{text(po.legal_name)}</Row>
            <Row label="Site / location">{text(po.location_name)}{po.site_id ? ` (${po.site_id})` : ""}</Row>
            <Row label="Line">{text(po.vertical)}</Row>
            <Row label="GSTIN">{text(po.gstin)}</Row>
            <Row label="Billing address">{text(po.billing_address)}</Row>
            <Row label="PO date">{text(formatDateDdMmYyyy(po.po_date))}</Row>
            <Row label="Contract period">{text(formatDateDdMmYyyy(po.start_date))} – {text(formatDateDdMmYyyy(po.end_date))}</Row>
            <Row label="Total contract value">{inr(po.total_contract_value)}</Row>
            <Row label="Billing type / cycle">{text(po.billing_type)}{po.billing_cycle ? ` · ${po.billing_cycle} days` : ""}</Row>
            <Row label="Payment terms">{text(po.payment_terms)}</Row>
            <Row label="Remarks">{text(po.remarks)}</Row>
          </section>

          <section className="rounded-lg border border-slate-200">
            <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-900">
              OC details (Finance)
            </h3>
            <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-3">
              <label className="text-xs font-medium text-slate-700">
                OC No.
                <input value={ocNo} onChange={(e) => setOcNo(e.target.value)} disabled={!canAct} maxLength={80} className={`${inputCls} mt-1 font-mono`} />
              </label>
              <label className="text-xs font-medium text-slate-700">
                OC No. Date
                <input type="date" value={ocDate || ""} onChange={(e) => setOcDate(e.target.value)} disabled={!canAct} className={`${inputCls} mt-1`} />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Cost Center in Tally
                <input value={costCenter} onChange={(e) => setCostCenter(e.target.value)} disabled={!canAct} maxLength={120} className={`${inputCls} mt-1`} />
              </label>
            </div>
            {state?.status === "approved" ? (
              <p className="px-3 pb-3 text-xs text-emerald-800">
                <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                Approved {formatPoWfTime(state.completed_at)}. These values are final and show in Commercial → PO/WO Management.
              </p>
            ) : !financeStage ? (
              <p className="px-3 pb-3 text-xs text-slate-500">This PO/WO is not at the Finance stage.</p>
            ) : !iAmFinanceSigner ? (
              <p className="px-3 pb-3 text-xs text-amber-800">
                Only {state?.assignees?.FINANCE ? `${state.assignees.FINANCE.employee_name} (${state.assignees.FINANCE.employee_code})` : "the assigned Finance signer"} can sign this stage.
              </p>
            ) : null}
            {canAct ? (
              <div className="space-y-2 border-t border-slate-200 p-3">
                <label className="block text-xs font-medium text-slate-700">
                  Remarks (required to return)
                  <textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2} maxLength={1000} className={`${inputCls} mt-1`} />
                </label>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <select value={returnTo} onChange={(e) => setReturnTo(e.target.value)} className="rounded border border-slate-300 px-2 py-1.5 text-xs" aria-label="Return to">
                    {returnOptions.map((s) => (
                      <option key={s.slot} value={s.slot}>
                        Return to {s.slot === "CREATOR" ? "PO Creator (correction)" : `${s.label} (re-review)`}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={onReturn} disabled={Boolean(busy)} className={`${btn} border border-red-200 text-red-700 hover:bg-red-50`}>
                    {busy === "return" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CornerUpLeft className="h-3.5 w-3.5" />} Return
                  </button>
                  <button type="button" onClick={onApprove} disabled={Boolean(busy) || !complete} className={`${btn} bg-red-600 text-white hover:bg-red-700`}>
                    {busy === "approve" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />} Approve &amp; sign
                  </button>
                </div>
              </div>
            ) : null}
          </section>

          <section className="rounded-lg border border-slate-200">
            <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-900">Signatures</h3>
            <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2 lg:grid-cols-4">
              {PO_WF_STAGES.map((s, i) => {
                const sig = state?.signoff?.[s.slot];
                return (
                  <div key={s.slot} className={`rounded-lg border p-2.5 text-xs ${sig ? "border-emerald-200" : "border-slate-200 bg-slate-50"}`}>
                    <p className="font-semibold text-slate-800"><span className="mr-1 text-slate-400">{i + 1}.</span>{s.label}</p>
                    {sig ? (
                      <>
                        <p className="mt-1 font-serif text-sm italic text-slate-900">{sig.signed_by}</p>
                        <p className="text-[11px] text-emerald-800">{formatPoWfTime(sig.signed_at)}</p>
                        {sig.remarks ? <p className="text-[11px] text-slate-600">“{sig.remarks}”</p> : null}
                      </>
                    ) : (
                      <p className="mt-1 text-[11px] text-slate-400">Not signed</p>
                    )}
                  </div>
                );
              })}
            </div>
            <PoWfAuditTrail log={state?.log || []} defaultOpen />
          </section>
        </div>
      )}
    </div>
  );
}
