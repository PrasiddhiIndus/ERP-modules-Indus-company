/**
 * Commercial → PO/WO Management → Sign-off Assignment.
 * Who signs the Commercial Manager, Commercial HOD and Finance boxes of the PO/WO approval workflow.
 *
 * Uses the existing Commercial assignment records (cm_oc_signoff_assignees) and Employee Master options
 * through the shared OcSignoffAssignmentPanel: only boxes an administrator changes are saved, so existing
 * assignments stay as they are. Who may change them is enforced by the database
 * (cm_oc_current_user_can_configure) and mirrored here by cmOcCanConfigure.
 */
import React from "react";
import { useAuth } from "../../../contexts/AuthContext";
import { OcSignoffAssignmentPanel } from "../../projects/configurationTender/OcSignoffAssignmentPage";
import { COMMERCIAL_OC_DEPARTMENT, cmOcCanConfigure } from "../../commercial/poAtGlance/cmOcDepartment";
import { PO_WF_ASSIGNABLE_SLOTS } from "./poWfApi";

/** Same records and rules as the Commercial department profile; only the three approval boxes are shown. */
export const PO_WF_ASSIGNMENT_DEPARTMENT = {
  ...COMMERCIAL_OC_DEPARTMENT,
  slots: PO_WF_ASSIGNABLE_SLOTS.map(({ slot, label }) => ({ slot, label })),
  autoCreatorSlot: null,
};

export default function PoWoSignoffAssignmentTab() {
  const { userProfile, accessibleModules } = useAuth();
  const canConfigure = cmOcCanConfigure(userProfile, accessibleModules);
  return (
    <div className="space-y-3 p-4 sm:p-6">
      {!canConfigure ? (
        <p className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs text-slate-600">
          View only. Commercial managers / administrators can change these assignments.
        </p>
      ) : null}
      <OcSignoffAssignmentPanel
        department={PO_WF_ASSIGNMENT_DEPARTMENT}
        canConfigure={canConfigure}
        title="PO/WO Sign-off Assignment"
        description={
          "Choose who signs each approval box on Add / View PO/WO. The PO Creator is whoever submits the PO/WO and is not "
          + "assigned here. A box opens only when the PO/WO reaches that stage, only the assigned person can sign it, and a "
          + "box with no one assigned cannot be signed. Finance signs in Finance → Master PO At Glance after entering the OC details."
        }
      />
    </div>
  );
}
