/**
 * Departments shown on Finance → Master PO At Glance. Each key matches the `department` value returned
 * by finance_po_glance_list (migration 20261102140000). A new department = one entry here plus a branch
 * in the three finance_po_* functions.
 */
import { SIGNOFF_SLOTS } from "../../projects/oc/ocModel";
import { IEV_OC_DEPARTMENT } from "../../projects/oc/ocDepartment";
import { MM_OC_SIGNOFF_SLOTS, MAINTENANCE_OC_DEPARTMENT } from "../../maintenance/poAtGlance/mmOcDepartment";
import { PJ_OC_SIGNOFF_SLOTS, PROJECTS_OC_DEPARTMENT } from "../../projects/poAtGlance/pjOcDepartment";
import { RM_OC_SIGNOFF_SLOTS, RM_OC_DEPARTMENT } from "../../commercial-rm-mm-amc-iev/poAtGlance/rmOcDepartment";
import { PO_WF_STAGES } from "../../sales/poWorkflow/poWfApi";

/**
 * Commercial PO/WOs (Commercial → PO/WO Management approval workflow, billing.po_wo + cm_po_wf).
 * Listed with the other departments, but read from cm_po_wf_finance_list (not finance_po_glance_list)
 * and processed in CommercialOcFinanceReview (OC No., OC No. Date, Cost Center in Tally, Finance signature).
 */
export const COMMERCIAL_FINANCE_DEPARTMENT = "commercial";

export const FINANCE_PO_DEPARTMENTS = [
  { key: "iev", label: "IEV", slots: SIGNOFF_SLOTS, badge: "bg-sky-50 text-sky-700 ring-sky-200", profile: IEV_OC_DEPARTMENT },
  { key: "maintenance", label: "Maintenance", slots: MM_OC_SIGNOFF_SLOTS, badge: "bg-violet-50 text-violet-700 ring-violet-200", profile: MAINTENANCE_OC_DEPARTMENT },
  { key: "projects", label: "Projects", slots: PJ_OC_SIGNOFF_SLOTS, badge: "bg-teal-50 text-teal-700 ring-teal-200", profile: PROJECTS_OC_DEPARTMENT },
  { key: "rm", label: "R&M", slots: RM_OC_SIGNOFF_SLOTS, badge: "bg-amber-50 text-amber-700 ring-amber-200", profile: RM_OC_DEPARTMENT },
  {
    key: COMMERCIAL_FINANCE_DEPARTMENT,
    label: "Commercial",
    slots: PO_WF_STAGES.map(({ slot, label }) => ({ slot, label })),
    badge: "bg-rose-50 text-rose-700 ring-rose-200",
    workflow: "commercial_po_wf",
  },
];

const BY_KEY = Object.fromEntries(FINANCE_PO_DEPARTMENTS.map((d) => [d.key, d]));

export function financePoDepartment(key) {
  return BY_KEY[key] || { key, label: key, slots: [], badge: "bg-slate-50 text-slate-700 ring-slate-200" };
}
