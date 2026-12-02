import React from "react";
import OcCreationTab from "../../projects/oc/OcCreationTab";
import { MARKETING_OC_DEPARTMENT } from "./mkOcDepartment";
import MarketingPoAtGlanceShell from "./MarketingPoAtGlanceShell";

/** Marketing → PO At Glance: the shared PO At Glance workflow on Marketing records, exported in the Product Trading format. */
export default function MarketingPoAtGlance() {
  return (
    <MarketingPoAtGlanceShell>
      <OcCreationTab department={MARKETING_OC_DEPARTMENT} />
    </MarketingPoAtGlanceShell>
  );
}
