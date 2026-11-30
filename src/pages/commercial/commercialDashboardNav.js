/**
 * Commercial dashboard KPI → list page navigation (Projects Enquiry Dashboard pattern).
 * Passes location.state.dashboardView = { label, ids } so the target list shows those records.
 */

export function normalizePoApprovalStatus(po) {
  return String(po?.approvalStatus ?? po?.approval_status ?? "draft")
    .trim()
    .toLowerCase();
}

/** PO / WO ids for dashboard KPI drill-down (parent POs only). */
export function collectPoIdsForDashboardKpi(commercialPOs, kpiKey) {
  const key = String(kpiKey || "").trim();
  const out = [];
  for (const po of commercialPOs || []) {
    if (po?.isSupplementary) continue;
    if (po?.id == null) continue;
    const status = normalizePoApprovalStatus(po);
    let match = false;
    switch (key) {
      case "total":
        match = true;
        break;
      case "approved":
        match = status === "approved";
        break;
      case "rejected":
        match = status === "rejected";
        break;
      case "sent":
        match = status === "sent_for_approval" || status === "sent";
        break;
      case "draft":
        match = status !== "approved" && status !== "rejected" && status !== "sent_for_approval" && status !== "sent";
        break;
      default:
        match = false;
    }
    if (match) out.push(po.id);
  }
  return out;
}

/**
 * Navigate to a Commercial list page with the same dashboardView shape as Projects Enquiry.
 * No-op when there are no matching ids (keeps empty KPIs non-interactive).
 */
export function openCommercialDashboardView(navigate, path, { label, ids } = {}) {
  const list = Array.isArray(ids) ? ids.filter((id) => id != null && id !== "") : [];
  if (!navigate || !path || !list.length) return false;
  navigate(path, { state: { dashboardView: { label: label || "Dashboard", ids: list } } });
  return true;
}

export function readCommercialDashboardView(locationState) {
  const view = locationState?.dashboardView;
  if (!view || !Array.isArray(view.ids) || !view.ids.length) return null;
  return {
    label: String(view.label || "Dashboard").trim() || "Dashboard",
    ids: view.ids,
    idSet: new Set(view.ids.map((id) => String(id))),
  };
}
