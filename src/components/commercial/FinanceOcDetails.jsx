/**
 * Commercial → PO/WO Management (Add / Edit / View PO/WO, list, Contact Log): OC No. Date, OC No. and
 * Cost Center in Tally as entered by Finance.
 *
 * Source (cm_po_wf_oc_details, migration 20261214200000), by PO/WO id:
 *   * PO/WOs in the approval workflow: what Finance entered when signing (OC No. = billing.po_wo.oc_number).
 *   * Older PO/WOs: the Commercial PO At Glance record with the same PO/WO No. (historical, read-only).
 * Always read-only here: never part of the PO/WO save payload, and the database lets only Finance set them.
 */
import React, { useEffect, useMemo, useState } from "react";
import { Lock } from "lucide-react";
import { poWfOcDetails } from "../../pages/sales/poWorkflow/poWfApi";
import { formatDateDdMmYyyy } from "../../utils/dateDisplay";

/** Finance OC details for one saved PO/WO: { loading, details } (details null when none found). */
export function useFinanceOcDetails(poId) {
  const key = String(poId || "").trim();
  const [state, setState] = useState({ key: "", loading: false, details: null });
  useEffect(() => {
    if (!key) {
      setState({ key: "", loading: false, details: null });
      return undefined;
    }
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    poWfOcDetails([key])
      .then((map) => alive && setState({ key, loading: false, details: map[key] || null }))
      .catch(() => alive && setState({ key, loading: false, details: null }));
    return () => {
      alive = false;
    };
  }, [key]);
  return state.key === key ? state : { key, loading: Boolean(key), details: null };
}

/** Finance OC details for many PO/WOs at once, keyed by PO/WO id. */
export function useFinanceOcDetailsMap(poIds) {
  const signature = useMemo(
    () => [...new Set((poIds || []).map((v) => String(v || "").trim()).filter(Boolean))].sort().join(","),
    [poIds]
  );
  const [map, setMap] = useState({});
  useEffect(() => {
    const list = signature ? signature.split(",") : [];
    if (!list.length) {
      setMap({});
      return undefined;
    }
    let alive = true;
    poWfOcDetails(list)
      .then((m) => alive && setMap(m || {}))
      .catch(() => alive && setMap({}));
    return () => {
      alive = false;
    };
  }, [signature]);
  return map;
}

/**
 * The single OC No. shown in Commercial. Finance's OC No. wins; a PO/WO saved before Finance owned the OC
 * keeps showing its stored billing.po_wo.oc_number so history is not lost.
 * @returns {{ value: string, source: "finance" | "stored" | "" }}
 */
export function resolveCommercialOcNo(po, details) {
  const fin = String(details?.oc_no || "").trim();
  if (fin) return { value: fin, source: "finance" };
  const stored = String(po?.ocNumber ?? po?.oc_number ?? "").trim();
  if (stored) return { value: stored, source: "stored" };
  return { value: "", source: "" };
}

/** The three values as display strings (empty when Finance has not entered them). */
export function financeOcValues(details) {
  return {
    ocDate: details?.oc_date ? formatDateDdMmYyyy(details.oc_date) : "",
    ocNo: details?.oc_no || "",
    costCenter: details?.cost_center_tally || "",
  };
}

const STORED_OC_NOTE =
  " OC No. shown is the one saved on this PO/WO before Finance took ownership; Finance's OC No. replaces it once entered.";

const WF_TEXT = {
  approved: "Approved — entered by Finance.",
  pending: "In approval — Finance enters these when signing.",
  returned: "Returned for correction — Finance enters these after approval.",
  not_submitted: "Finance enters these when it signs the PO/WO.",
};

export function financeOcNote(poId, { loading, details }, { storedOcNo = "" } = {}) {
  const stored = String(storedOcNo || "").trim() && !String(details?.oc_no || "").trim() ? STORED_OC_NOTE : "";
  if (!String(poId || "").trim()) return "Finance enters these when it signs the PO/WO after approval.";
  if (loading) return "Looking up Finance OC details…";
  if (!details || details.source === "none") return `${WF_TEXT.not_submitted} Maintained only by Finance.${stored}`;
  if (details.source === "po_at_glance") {
    const several = details.match_count > 1 ? " Several PO At Glance records share this PO/WO No.; the latest is shown." : "";
    return `From the earlier Commercial PO At Glance record (read-only).${several}${stored}`;
  }
  return `${WF_TEXT[details.wf_status] || WF_TEXT.not_submitted} Maintained only by Finance.${stored}`;
}

/**
 * Read-only fields for the Add / Edit PO/WO form. This is the only OC No. on the form.
 * `storedOcNo` is the PO/WO's existing billing.po_wo.oc_number, shown only while Finance has none.
 * @param {{ poId?: string, storedOcNo?: string, spanClass?: string, inputClass?: string, hintClass?: string }} props
 */
export default function FinanceOcDetailsFields({ poId, storedOcNo = "", spanClass = "", inputClass = "", hintClass = "" }) {
  const lookup = useFinanceOcDetails(poId);
  const v = financeOcValues(lookup.details);
  const ocNo = resolveCommercialOcNo({ ocNumber: storedOcNo }, lookup.details).value;
  const fields = [
    { id: "finance-oc-date", label: "OC No. Date", value: v.ocDate },
    { id: "finance-oc-no", label: "OC No.", value: ocNo, mono: true },
    { id: "finance-oc-cost-center", label: "Cost Center in Tally", value: v.costCenter },
  ];
  return (
    <>
      {fields.map((f) => (
        <div key={f.id} className={spanClass}>
          <label className="mb-1 flex items-center gap-1 text-sm font-medium text-gray-700" htmlFor={f.id}>
            <Lock className="h-3.5 w-3.5 text-gray-400" aria-hidden /> {f.label}
          </label>
          <input
            id={f.id}
            type="text"
            value={f.value}
            readOnly
            disabled
            aria-readonly="true"
            placeholder="Entered by Finance"
            className={`${inputClass} cursor-not-allowed bg-gray-100 text-gray-700 ${f.mono ? "font-mono text-sm" : ""}`}
          />
        </div>
      ))}
      <p className={`${hintClass} col-span-full`}>{financeOcNote(poId, lookup, { storedOcNo })}</p>
    </>
  );
}
