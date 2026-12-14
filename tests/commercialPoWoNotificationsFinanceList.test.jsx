/**
 * Regression tests:
 *  - Notification recipients: Commercial PO/WO approval notifications are not shown to a Super Admin /
 *    approver role from approval_status (only the workflow's creator + assigned approvers get them);
 *    other departments' PO bell items are unchanged.
 *  - Finance → Master PO At Glance: Commercial PO/WOs are rows of the same department-wise list
 *    (no separate tab), with the same filters/search/status columns, and open the Commercial OC review.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/supabase", () => ({ supabase: { rpc } }));
vi.mock("../src/lib/apiBase", () => ({ fetchApiWithAuth: vi.fn(async () => ({ ok: true, data: {} })) }));
vi.mock("../src/contexts/AuthContext", () => ({ useAuth: () => ({}) }));

const { buildNotifications, isCommercialPoWoWorkflowPo, cmWorkflowRoute } = await import("../src/components/PoApprovalBell.jsx");
const { ROLES } = await import("../src/config/roles.js");
const { COMMERCIAL_MODULE_RM, COMMERCIAL_MODULE_PROJECTS } = await import("../src/constants/commercialModuleType.js");
const { commercialPoWfToFinanceRow, listFinancePosAllDepartments } = await import("../src/pages/finance/poAtGlance/financePoApi.js");
const { FINANCE_PO_DEPARTMENTS, financePoDepartment, COMMERCIAL_FINANCE_DEPARTMENT } = await import(
  "../src/pages/finance/poAtGlance/financePoDepartments.js"
);

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const mtPo = (id, status) => ({ id, vertical: "MANP", approvalStatus: status, poWoNumber: `PO-${id}`, legalName: "Acme" });
const rmPo = (id, status) => ({ id, moduleType: COMMERCIAL_MODULE_RM, vertical: "R&M", approvalStatus: status, poWoNumber: `RM-${id}` });
const pjPo = (id, status) => ({ id, moduleType: COMMERCIAL_MODULE_PROJECTS, approvalStatus: status, poWoNumber: `PJ-${id}` });

const superAdmin = { role: ROLES.SUPER_ADMIN };
const superAdminPro = { role: ROLES.SUPER_ADMIN_PRO };
const modules = new Set(["commercialMt.po-entry", "commercialRm.po-entry", "projects.po-entry"]);

describe("PO/WO notification recipients (bell)", () => {
  it("Commercial PO/WO Management POs are recognised; R&M / Projects are not", () => {
    expect(isCommercialPoWoWorkflowPo(mtPo(1))).toBe(true);
    expect(isCommercialPoWoWorkflowPo({ id: 2, vertical: "Training" })).toBe(true);
    expect(isCommercialPoWoWorkflowPo(rmPo(3))).toBe(false);
    expect(isCommercialPoWoWorkflowPo(pjPo(4))).toBe(false);
  });

  it("a Super Admin gets no 'PO rejected' item for Commercial PO/WOs (returned or approved in the workflow)", () => {
    for (const profile of [superAdmin, superAdminPro]) {
      const out = buildNotifications([mtPo(1, "rejected"), mtPo(2, "approved"), mtPo(3, "sent_for_approval")], { id: "sa" }, profile, modules);
      expect(out).toEqual([]);
    }
  });

  it("managers / admins / executives get no approval_status items for Commercial PO/WOs either (no duplicates)", () => {
    for (const role of [ROLES.MANAGER, ROLES.ADMIN, ROLES.EXECUTIVE]) {
      const out = buildNotifications([mtPo(1, "rejected"), mtPo(2, "approved")], { id: "u" }, { role }, modules);
      expect(out, role).toEqual([]);
    }
  });

  it("other departments' PO notifications are unchanged", () => {
    const out = buildNotifications([rmPo(5, "rejected"), pjPo(6, "rejected"), mtPo(7, "rejected")], { id: "sa" }, superAdmin, modules);
    expect(out.map((n) => n.key.split(":")[1]).sort()).toEqual(["5", "6"]);
    expect(out.every((n) => n.title === "PO rejected")).toBe(true);
  });

  it("the Finance notification opens that PO/WO in the shared department list", () => {
    expect(cmWorkflowRoute({ kind: "action_required", title: "PO/WO waiting for Finance: enter OC details and sign", po_id: "p-1" }))
      .toBe("/app/accounts-finance/po-at-glance?department=commercial&open=p-1");
    expect(cmWorkflowRoute({ kind: "approved", title: "Commercial Manager signed your PO/WO", po_id: "p-1" }))
      .toBe("/app/commercial/manpower-training/po-entry?highlightPoId=p-1");
  });

  it("workflow notifications are read only for the signed-in user (server filters by auth.uid())", () => {
    const bell = read("src/components/PoApprovalBell.jsx");
    expect(bell).toContain("supabase.rpc('cm_po_wf_my_notifications'");
    const sql = read("supabase/migrations/20261214200000_commercial_po_oc_approval_workflow.sql");
    const fn = sql.slice(sql.indexOf("FUNCTION public.cm_po_wf_my_notifications("));
    expect(fn.slice(0, 900)).toMatch(/user_id = auth\.uid\(\)/);
  });
});

const CM_PENDING = {
  po_id: "cm-1", po_wo_number: "PO-77", legal_name: "Acme Ltd", location_name: "Mumbai", vertical: "MANP",
  total_contract_value: 125000, start_date: "2026-12-01", end_date: "2027-11-30", po_date: "2026-11-28",
  status: "pending", current_stage: "FINANCE", round: 1, submitted_by_name: "Ravi", oc_no: null, oc_date: null,
  cost_center_tally: null, signed_slots: ["COMMERCIAL_HOD", "COMMERCIAL_MANAGER", "CREATOR"],
};
const CM_APPROVED = {
  ...CM_PENDING, po_id: "cm-2", po_wo_number: "PO-88", status: "approved", current_stage: null,
  oc_no: "IFSPL-MANP-OC-26/27-00077", oc_date: "2026-12-14", cost_center_tally: "CC-MUM",
  signed_slots: ["COMMERCIAL_HOD", "COMMERCIAL_MANAGER", "CREATOR", "FINANCE"],
};
const IEV_ROW = { department: "iev", id: "iev-1", po_wo_no: "IEV-1", po_date: "2026-11-01", client_name: "X", signed_slots: [], total_slots: 4, oc_no: "" };

describe("Finance → Master PO At Glance: Commercial in the department-wise list", () => {
  beforeEach(() => rpc.mockReset());

  it("Commercial is one of the departments (same filter, badge and approval stages)", () => {
    expect(FINANCE_PO_DEPARTMENTS.map((d) => d.key)).toEqual(["iev", "maintenance", "projects", "rm", "commercial"]);
    const d = financePoDepartment(COMMERCIAL_FINANCE_DEPARTMENT);
    expect(d.label).toBe("Commercial");
    expect(d.slots.map((s) => s.slot)).toEqual(["CREATOR", "COMMERCIAL_MANAGER", "COMMERCIAL_HOD", "FINANCE"]);
  });

  it("maps a Commercial PO/WO to the shared row shape and keeps OC No., OC No. Date and Cost Center in Tally", () => {
    expect(commercialPoWfToFinanceRow(CM_APPROVED)).toMatchObject({
      department: "commercial", id: "cm-2", po_wo_no: "PO-88", po_date: "2026-11-28", client_name: "Acme Ltd",
      contract_value: 125000, currency: "INR", total_slots: 4, oc_no: "IFSPL-MANP-OC-26/27-00077",
      oc_date: "2026-12-14", cost_center_tally: "CC-MUM", wf_status: "approved",
    });
    const pending = commercialPoWfToFinanceRow(CM_PENDING);
    expect(pending).toMatchObject({ oc_no: "", signed_slots: ["COMMERCIAL_HOD", "COMMERCIAL_MANAGER", "CREATOR"], wf_stage: "FINANCE" });
  });

  it("loads every department and Commercial into one list, without duplicates", async () => {
    rpc.mockImplementation(async (name) => {
      if (name === "finance_po_glance_list") return { data: [IEV_ROW], error: null };
      if (name === "cm_po_wf_finance_list") return { data: [CM_PENDING, CM_APPROVED, CM_PENDING], error: null };
      return { data: null, error: { code: "PGRST202" } };
    });
    const { rows, warning } = await listFinancePosAllDepartments();
    expect(warning).toBe("");
    expect(rows.map((r) => `${r.department}:${r.id}`)).toEqual(["iev:iev-1", "commercial:cm-1", "commercial:cm-2"]);
  });

  it("other departments still load when the Commercial workflow is not installed or fails", async () => {
    rpc.mockImplementation(async (name) =>
      name === "finance_po_glance_list" ? { data: [IEV_ROW], error: null } : { data: null, error: { code: "PGRST202" } });
    let res = await listFinancePosAllDepartments();
    expect(res.rows).toHaveLength(1);
    expect(res.warning).toBe("");
    rpc.mockImplementation(async (name) =>
      name === "finance_po_glance_list" ? { data: [IEV_ROW], error: null } : { data: null, error: { code: "42501", message: "denied" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    res = await listFinancePosAllDepartments();
    expect(res.rows).toHaveLength(1);
    expect(res.warning).toMatch(/Commercial PO\/WOs could not be loaded/);
  });

  it("the page has no separate Commercial tab and opens Commercial rows in the Commercial OC review", () => {
    const page = read("src/pages/finance/poAtGlance/MasterPoAtGlance.jsx");
    expect(page).not.toMatch(/CommercialOcFinanceTab|role="tablist"|Commercial OC approvals|view === "commercial"/);
    expect(page).toContain("listFinancePosAllDepartments()");
    expect(page).toMatch(/preview\?\.department === COMMERCIAL_FINANCE_DEPARTMENT[\s\S]{0,200}<CommercialOcFinanceReview/);
    // Same filters / search for every department; Commercial creator is searchable too.
    expect(page).toMatch(/FINANCE_PO_DEPARTMENTS\.map\(\(d\) => \(\s*<option/);
    expect(page).toContain("r.cost_center_tally, r.submitted_by_name");
    expect(() => read("src/pages/finance/poAtGlance/CommercialOcFinanceTab.jsx")).toThrow();
  });

  it("Finance processes the Commercial PO/WO through the workflow RPC (OC No., date, Cost Center, signature)", () => {
    const review = read("src/pages/finance/poAtGlance/CommercialOcFinanceReview.jsx");
    expect(review).toContain("financeApprovePoWf");
    expect(review).toContain("returnPoWf");
    expect(review).toMatch(/Cost Center in Tally/);
    expect(review).toMatch(/OC No\. Date/);
  });
});
