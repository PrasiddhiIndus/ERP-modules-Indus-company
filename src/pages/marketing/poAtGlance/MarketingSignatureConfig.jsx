import React from "react";
import { useAuth } from "../../../contexts/AuthContext";
import { OcSignoffAssignmentPanel } from "../../projects/configurationTender/OcSignoffAssignmentPage";
import { MARKETING_OC_DEPARTMENT, mkOcCanConfigure } from "./mkOcDepartment";
import MarketingPoAtGlanceShell from "./MarketingPoAtGlanceShell";

/** Marketing → PO At Glance Sign-off Assignment: who signs each Product Trading box (separate from every other department). */
export default function MarketingSignatureConfig() {
  const { userProfile, accessibleModules } = useAuth();
  return (
    <MarketingPoAtGlanceShell>
      <OcSignoffAssignmentPanel
        department={MARKETING_OC_DEPARTMENT}
        canConfigure={mkOcCanConfigure(userProfile, accessibleModules)}
      />
    </MarketingPoAtGlanceShell>
  );
}
